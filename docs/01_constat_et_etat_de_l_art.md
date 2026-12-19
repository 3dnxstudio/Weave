# 01 — Constat et état de l'art

## 1. La « taxe des 5 couches » du Web collaboratif

Sur le Web actuel, créer un simple compteur incrémental **en local** demande 5 lignes de JavaScript. Rendre ce même compteur **partagé en temps réel entre deux personnes et utilisable hors-ligne** fait exploser la complexité architecturale :

1. **Couche UI (Client)** : HTML + CSS + framework réactif (React/Vue/Svelte) pour projeter l'état dans le DOM.
2. **Couche État Client & Optimistic UI** : `useState`, store (Zustand/Redux), mise à jour optimiste avant réponse du serveur, rollback en cas d'échec.
3. **Couche Transport** : endpoints HTTP/REST + WebSockets (ou SSE), gestion des reconnexions, reconnexion exponentielle, file d'attente hors-ligne.
4. **Couche Serveur & Persistance** : backend Node/Go/Rust, validation, broadcast par *room*, base de données SQL/NoSQL.
5. **Couche Résolution de conflits** : gérer ce qui se passe si Alice et Bob cliquent sur « +1 » ou suppriment/éditent la même carte en étant dans le métro.

Résultat : **90 % du code d'une application collaborative n'est pas de la logique métier**, mais de la plomberie de synchronisation réécrite à chaque projet.

## 2. Panorama de l'existant : pourquoi les bibliothèques ne suffisent pas

Plusieurs familles d'outils s'attaquent déjà à une partie du problème. Chacune a des forces, mais aucune ne résout le problème au niveau du langage :

| Approche | Exemples | Ce qui est bien | Ce qui manque encore |
|---|---|---|---|
| **BaaS Temps Réel** | Firebase, Supabase Realtime | Démarrage rapide, hébergé | Pas de vrai CRDT sur les compteurs/listes complexes, couplage fort à un vendor, logique optimiste + offline délicate |
| **Bibliothèques CRDT** | Yjs, Automerge, Loro | Mathématiquement solides, rapides, local-first | API impérative lourde (`ydoc.getArray('notes').insert(...)`), pont manuel pénible avec React/DOM, aucune vérification statique |
| **Plateformes Collab** | Liveblocks, PartyKit | Présence + rooms clés en main | Service cloud payant, SDK verbeux, on reste coincé dans la complexité React + hooks |
| **Server-Driven UI** | Phoenix LiveView, Livewire | Un seul langage, zéro bundle JS métier | **Impossible hors-ligne** : chaque clic nécessite un aller-retour serveur, latence ressentie élevée |
| **Sync Engines SQL** | ElectricSQL, Replicache, Zero | Synchronisation DB ↔ client impressionnante | Nécessite Postgres + schémas SQL + mutations serveur, trop lourd pour des apps légères ou P2P |
| **Langages Tierless** | Darklang, Electric Clojure, Imba | Unification client/serveur ou syntaxe ultra-compacte | Pas de modèle CRDT/présence de premier ordre ni de sémantique offline-first intégrée aux types |

## 3. Où se situe la vraie rupture de Weave

L'originalité de **Weave** n'est pas d'inventer un nouvel algorithme mathématique de CRDT — les CRDT sont déjà éprouvés — mais d'**élever la synchronisation et la présence au rang de concepts natifs du langage et du compilateur**.

Ce que seul un **langage compilé** peut faire (et qu'une bibliothèque JS ne peut pas faire proprement) :

### A. Inférence automatique de la structure CRDT par analyse statique
Avec Yjs, le développeur doit choisir manuellement entre `Y.Map`, `Y.Array`, `Y.Text`, ou implémenter lui-même un compteur distribué.
Dans Weave, le développeur écrit simplement :
```weave
shared votes = 0
action voter() { votes += 1 }
```
Le compilateur analyse tous les sites de mutation de `votes` :
- Il ne voit que `+=` et `-=` → il compile `votes` en **PN-Counter** (commutatif, jamais de vote perdu hors-ligne).
- S'il voyait `votes = 42` et `votes += 1` sur la même variable, il lèverait un **avertissement ou une erreur de compilation explicite** (mélange d'opération de remplacement et d'incrément sur un état distribué) et proposerait soit `@counter`, soit `@lww`.

### B. Distinction syntaxique et statique des 3 réalités (`local` / `shared` / `presence`)
En JavaScript, une variable locale, une donnée partagée et un curseur distant sont tous de simples objets JS. Il est trivial de mélanger les deux, de muter par erreur un état distant, ou de sérialiser sur le réseau un champ purement UI (comme `isDropdownOpen`).
Dans Weave :
- `local` ne quitte **jamais** la machine.
- `presence` est automatiquement *throttled* (ex. 30 Hz max), transmis sans persistance disque, et nettoyé à la déconnexion.
- `peers` est garanti **en lecture seule à la compilation** : écrire `p.curseur.x = 0` ne compile tout simplement pas.

### C. Réactivité granulaire sans Virtual DOM ni hooks
Puisque le compilateur connaît exactement quelle expression de la `view` dépend de quelle variable (`local`, `shared`, ou `peers`), il génère directement des **liaisons DOM chirurgicales** (façon Svelte/Solid) : quand le curseur d'un pair bouge, seul le `transform: translate(...)` de ce curseur est mis à jour, sans jamais re-rendre toute la page.

### D. Agnosticisme total au transport
Le code métier `.wv` ne mentionne **jamais** WebSockets, HTTP, WebRTC ou IndexedDB. Le même fichier compilé peut tourner :
- entre deux onglets locaux sans aucun serveur (`BroadcastChannel`),
- dans un simulateur réseau interne (pour tester les coupures et la latence),
- en P2P WebRTC ou via un micro-relais WebSocket aveugle en production.

## 4. Ce qu'on reprend / ce qu'on évite

- **On reprend :** la rigueur des CRDT par opérations/états (LWW-Register avec HLC, PN-Counter, OR-List), la simplicité visuelle inspirée de SwiftUI / Svelte, et la persistance locale immédiate (IndexedDB).
- **On évite :** le bloat d'un framework JS généraliste, la complexité d'un langage Turing-complet trop vaste dès la V0, les dépendances npm lourdes, et l'illusion qu'un CRDT remplace une transaction bancaire (les limites sont documentées dans [03_modele_crdt_et_reseau.md](03_modele_crdt_et_reseau.md)).
