# 03 — Modèle CRDT, synchronisation et réseau

## 1. La garantie fondamentale : Convergence Forte Éventuelle (SEC)

Pour que deux appareils déconnectés pendant des heures puissent fusionner leurs modifications sans serveur arbitre et sans jamais diverger, toute structure `shared` de Weave repose sur un **CRDT basé sur l'état / deltas** (*Delta-State CRDT*).

Toute fonction de fusion `merge(A, B)` respecte mathématiquement trois lois :
1. **Commutative** : `merge(A, B) == merge(B, A)` — l'ordre d'arrivée des paquets réseau n'a aucune importance.
2. **Associative** : `merge(merge(A, B), C) == merge(A, merge(B, C))` — la topologie du réseau (P2P, étoile, maillé) n'a aucune importance.
3. **Idempotente** : `merge(A, A) == A` — recevoir un paquet en double ne corrompt jamais l'état (ex. un `+1` dupliqué par le réseau ne compte qu'une seule fois).

## 2. Horloge logique hybride (HLC)

On ne peut pas faire confiance à l'horloge système (`Date.now()`) de deux appareils différents (un téléphone peut avoir 30 secondes d'avance). Weave utilise une **Hybrid Logical Clock (HLC)** :

```ts
type HLC = {
  ts: number;     // Temps physique max connu (ms)
  count: number;  // Compteur logique en cas d'égalité de ms
  node: string;   // Identifiant unique du client (départage déterministe)
};
```

- **Ordre total strict** : on compare d'abord `ts`, puis `count`, puis `node` lexicographiquement. Deux événements concurrents ne sont **jamais** ex æquo : tous les pairs prennent la même décision sans jamais communiquer entre eux.
- **Resynchronisation automatique** : à la réception d'un message distant, l'horloge locale avance si nécessaire (`ts = max(localTs, remoteTs, now)`).

## 3. Les 4 primitives CRDT inférées par le compilateur

Le compilateur analyse les opérations sur chaque champ `shared` et choisit la primitive exacte :

### A. `LWWRegister<T>` (Last-Write-Wins)
- **Inféré pour :** scalaires (`string`, `number`, `boolean`, `null`) modifiés uniquement par `=`.
- **État interne :** `{ value: T, clock: HLC }`.
- **Fusion :** on garde l'entrée dont la `clock` est la plus grande selon l'ordre total HLC.

### B. `PNCounter` (Positive-Negative Counter)
- **Inféré pour :** nombres modifiés uniquement par `+=` et `-=` (ou annotés `@counter`).
- **État interne :** deux tables par identifiant de nœud :
  - `pos: Record<NodeId, number>` (total cumulé des ajouts faits par chaque pair)
  - `neg: Record<NodeId, number>` (total cumulé des retraits faits par chaque pair)
- **Lecture :** $\sum \text{pos} - \sum \text{neg}$.
- **Fusion :** pour chaque `nodeId`, `pos[id] = max(A.pos[id], B.pos[id])` et idem pour `neg`.
- **Résultat concret :** Alice et Bob démarrent à `0`, passent hors-ligne, chacun clique `+1`. À la reconnexion : `pos = { alice: 1, bob: 1 }` → valeur lue = **`2`**. Si le paquet d'Alice arrive 3 fois, `max(1, 1) = 1` → la valeur reste **`2`**.

### C. `CRDTMap` (Objets structurés)
- **Inféré pour :** objets `{ texte: "...", votes: 0, pris: false }`.
- **Principe :** chaque propriété est elle-même un CRDT indépendant (`texte` = LWWRegister, `votes` = PNCounter, `pris` = LWWRegister).
- **Résultat concret :** Alice change `note.texte` pendant que Bob clique `note.votes += 1` hors-ligne → à la reconnexion, **les deux modifications survivent** sans s'écraser.

### D. `ORList<T>` (Observed-Remove Ordered List)
- **Inféré pour :** tableaux `[]` manipulés par `push`, `insert`, `remove`.
- **État interne :** une map d'entrées identifiées par un `itemId` unique (généré par HLC à la création) :
  ```ts
  type ListItem<T> = {
    id: string;           // Identifiant unique immuable
    orderKey: string;     // Clé d'ordre fractionnaire / HLC pour le tri déterministe
    value: CRDTNode<T>;   // Souvent une CRDTMap ou un LWWRegister
    deleted: boolean;     // Tombstone (marqueur de suppression)
    deletedAt: HLC | null;
  };
  ```
- **Politique de conflit (V0) :** *Remove-Wins* (une suppression l'emporte si elle est concurrente à une édition) ou *LWW sur `deleted`* selon l'horloge.
- **Compactage (V1) :** purge des tombstones anciens lorsque tous les pairs connus ont confirmé leur réception (ou après fenêtre de rétention).

## 4. Protocole de synchronisation (Deltas + Anti-Entropie)

Le protocole réseau de Weave est volontairement minimaliste : **4 types de messages JSON/CBOR**.

| Message | Direction | Contenu | Usage |
|---|---|---|---|
| `DELTA` | Broadcast | `{ room, from, hlc, patch }` | Diff minimal envoyé immédiatement après chaque mutation locale |
| `SYNC_REQ` | Pair → Tous | `{ room, from, digest }` | Envoyé à la connexion/reconnexion pour demander les états manquants |
| `SYNC_RES` | Pair → Pair | `{ room, from, state }` | Réponse contenant l'état (ou les deltas manquants) pour converger |
| `PRESENCE` | Broadcast (throttled) | `{ room, from, data, ttl }` | Position curseur, pseudo, couleur — jamais persisté |

### Gestion du canal `presence`
- **Fréquence bornée :** au maximum 30 envois/seconde par client (coalescing automatique des mouvements de souris).
- **Heartbeat :** un paquet léger toutes les 2 secondes si le client est inactif.
- **Expiration automatique :** si un pair ne donne plus signe de vie pendant 6 secondes (ou envoie `PRESENCE_BYE` sur `pagehide`), le runtime le retire instantanément de `peers`.

## 5. Couche Transport pluggable

Le runtime ne dépend que d'une interface unique de 3 méthodes :

```ts
export interface SyncTransport {
  connect(room: string, nodeId: string): void;
  send(message: WireMessage): void;
  onMessage(handler: (message: WireMessage) => void): () => void;
  disconnect(): void;
}
```

Quatre implémentations sont prévues selon le contexte :

1. **`VirtualBusTransport` (J2 — Playground)** : bus mémoire interne qui relie 2 ou 3 instances dans la même page, avec **simulateur réseau programmable** (bouton Couper/Reconnecter, curseur de latence 0–3000 ms, taux de perte de paquets, réordonnancement volontaire).
2. **`BroadcastChannelTransport` (J1 — Local zéro-serveur)** : synchronise instantanément plusieurs vrais onglets du navigateur sans aucune ligne de serveur.
3. **`WebSocketRelayTransport` (J3 — Multi-appareils)** : un serveur relais de ~60 lignes qui ne fait que relayer les paquets par `room` sans jamais comprendre le schéma métier.
4. **`WebRTCTransport` (Plus tard)** : vrai P2P navigateur-à-navigateur (WebSocket ne servant plus qu'au *signaling* initial).

## 6. Persistance locale (*Offline-First*)

Chaque client sauvegarde son état CRDT dans **IndexedDB** (clé : `weave:<app>:<room>`) avec un debounce de 150 ms :
- Recharger la page sans internet restaure l'application instantanément.
- Les opérations faites hors-ligne s'accumulent dans l'état local et convergent automatiquement dès le retour du transport (`SYNC_REQ` + `DELTA`).

## 7. Honnêteté technique : sécurité et limites assumées

Un bon langage connaît ses frontières. Voici ce que Weave **ne prétend pas** remplacer :

- **Invariants globaux stricts (banque, billetterie à stock 1, noms d'utilisateur uniques)** : un CRDT est *eventually consistent*, il ne peut pas empêcher deux utilisateurs hors-ligne d'acheter le dernier billet en même temps. Ce cas relève d'un serveur transactionnel classique.
- **Autorité et anti-triche** : dans un modèle purement client-to-client, un utilisateur malveillant peut forger un delta. Pour des apps sensibles, le relais peut signer/valider les *capabilities* par room (clé de chiffrement E2E dans le hash d'URL `#key=...` pour la confidentialité, permissions lecture/écriture par jeton en V1).
- **Texte collaboratif massif** : en V0, un `input`/`textarea` utilise un LWW-Register (suffisant pour titres, notes courtes et formulaires). Le vrai CRDT texte caractère par caractère (`@text`, type RGA/YATA) est planifié en V1 pour les documents longs.
