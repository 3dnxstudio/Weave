# 05 — Playground et scénario de démo « Challenge »

Pour un challenge d'invention de langage, **une spécification sur papier ne suffit pas** : la personne qui évalue doit pouvoir *voir*, *toucher* et *casser* le langage en 30 secondes. Le Playground Web est donc une pièce maîtresse du projet.

## 1. Interface du Playground (Split-Screen 3 zones)

```text
┌──────────────────────────────────┬────────────────────────────────────────┐
│  ÉDITEUR WEAVE (.wv)             │  BARRE RÉSEAU & CHAOS                  │
│  [Exemple: Idées ▼] [JS] [CRDT]  │  [● Connecté] [⚡ Couper Alice]        │
│                                  │  Latence: [====●---] 120ms  [+ Client] │
│  app "Idées en direct"           ├───────────────────┬────────────────────┤
│  shared titre = "Brainstorming"  │  CLIENT A (Alice) │  CLIENT B (Bob)    │
│  shared notes = []               │  [● En ligne]     │  [● En ligne]      │
│  presence curseur = {x:0, y:0}   │                   │                    │
│  local filtre = ""               │  (App compilée    │  (Même app         │
│  ...                             │   en direct avec  │   synchronisée     │
│                                  │   curseur de Bob) │   + curseur Alice) │
├──────────────────────────────────┴───────────────────┴────────────────────┤
│  INSPECTEUR TEMPS RÉEL (repliable)                                        │
│  [Deltas réseau]  [Schéma CRDT inféré]  [Diagnostics compilateur]         │
│  16:42:01.102  Alice → Bob   DELTA  notes[1a4f].votes: PN(+1)  (42 oct.)  │
└───────────────────────────────────────────────────────────────────────────┘
```

### Les 4 fonctionnalités qui rendent le Playground irrésistible
1. **Compilation en direct (< 20 ms)** : modifier une ligne dans l'éditeur à gauche recompile et met à jour les deux clients à droite sans perdre leur état CRDT compatible.
2. **Contrôle du chaos réseau** :
   - Couper individuellement la connexion d'Alice ou de Bob (un bandeau « Hors-ligne — X ops en attente » apparaît).
   - Curseur de latence (0 ms → 2 000 ms) et bouton « Mélanger l'ordre des paquets » pour prouver que la convergence ne dépend pas de l'ordre réseau.
3. **Inspecteur d'inférence CRDT** : montre en direct ce que le compilateur a déduit (`votes → PN-Counter`, `titre → LWW-Register`, `curseur → Presence 30 Hz`, `filtre → Local`).
4. **Bouton « Ouvrir dans un vrai onglet »** : ouvre l'app compilée dans un nouvel onglet synchronisé via `BroadcastChannel` (ou via le relais WebSocket pour la tester aussi sur téléphone).

## 2. Scénario de démonstration en 3 minutes (scripté)

Un déroulé pensé pour maximiser l'impact devant un jury ou un ami dev :

1. **0:00 — Le choc de la simplicité (30 s)**
   - Ouvrir l'exemple *Idées en direct* (~25 lignes de `.wv`).
   - Bouger la souris dans le panneau d'Alice : le curseur coloré d'Alice apparaît instantanément chez Bob.
   - Ajouter une note chez Alice : elle apparaît chez Bob en temps réel.
   - **Phrase clé :** *« Zéro serveur métier, zéro WebSocket, zéro `fetch`, zéro Redux : 25 lignes de langage. »*

2. **0:30 — La preuve des 3 réalités (30 s)**
   - Taper un mot dans `filtre` chez Alice : la liste se filtre uniquement chez Alice (`local`), rien ne bouge chez Bob.
   - Cliquer sur l'onglet *Schéma CRDT inféré* : montrer que `filtre` n'est pas synchronisé, `curseur` est en présence éphémère, et `notes[].votes` a été automatiquement typé en **PN-Counter**.

3. **1:00 — Le crash-test hors-ligne (60 s — le « mic drop »)**
   - Cliquer sur **« Couper le réseau d'Alice »** (Alice passe en mode avion).
   - **Hors-ligne**, Alice ajoute une note « Mode avion », renomme le titre, et vote **+1** sur une carte existante (passage de 2 → 3).
   - En parallèle, **Bob** ajoute une autre note « Depuis Bob » et vote **+1** sur la **même carte** (passage de 2 → 3 chez Bob aussi).
   - Demander : *« Avec une API REST classique, qui écrase qui ? »*
   - Cliquer sur **« Reconnecter Alice »**.
   - **Résultat immédiat à l'écran :** les deux notes coexistent, le titre converge de façon identique des deux côtés, et le compteur passe proprement à **4** (2 + 1 + 1), avec le paquet `DELTA` de quelques dizaines d'octets visible dans l'inspecteur en bas.

4. **2:00 — La magie du compilateur (30 s)**
   - Dans l'éditeur à gauche, taper volontairement `p.curseur.x = 0` ou mélanger `votes = 0` avec `votes += 1`.
   - Montrer le diagnostic d'erreur immédiat (`E001` / `E002`) qui explique *pourquoi* l'opération est dangereuse dans un système distribué.

5. **2:30 — Bonus « Live Coding » (30 s)**
   - Changer en direct `shared notes = []` ou ajouter un bouton `-1` (`note.votes -= 1`) et un nouvel exemple (*Post-its déplaçables* ou *Courses hors-ligne*).
   - Si le relais WebSocket est actif : scanner un QR code avec son téléphone et déplacer un post-it depuis le téléphone en direct sur l'écran du PC.

## 3. Les 3 templates intégrés au Playground

1. **`idees.wv`** — Brainstorming avec votes PN-Counter, filtre local et curseurs `presence`.
2. **`courses.wv`** — Liste de courses collaborative orientée démonstration hors-ligne.
3. **`postits.wv`** — Tableau blanc libre avec post-its déplaçables (`canvas` + `on drag`) et curseurs multi-joueurs.
