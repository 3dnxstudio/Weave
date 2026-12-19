# 00 — Synthèse

## Le diagnostic

Aujourd'hui, écrire une application web collaborative simple (un tableau d'idées, un outil de prise de notes, un panier partagé, un mini-jeu) exige **cinq couches distinctes** : UI déclarative (HTML/CSS/React), gestion d'état client, sérialisation réseau (HTTP/JSON ou WebSockets), serveur métier + base de données, et résolution de conflits / mode hors-ligne.

Le problème n'est pas l'absence de bibliothèques — Yjs, Automerge, Liveblocks ou ElectricSQL existent déjà — mais le fait que **la synchronisation reste un détail d'implémentation manuel**, fragile et verbeux, collé par-dessus un langage (JavaScript) qui ignore totalement l'existence du réseau et des autres utilisateurs.

**L'hypothèse de cette étude :** si la portée réseau d'une donnée devient une **primitive de premier ordre du langage** (au même titre que `const` ou `let`), alors le compilateur peut déduire automatiquement la bonne structure mathématique sans conflit (CRDT), vérifier les invariants à la compilation, et générer toute la plomberie temps réel + hors-ligne.

## L'idée centrale (les 3 niveaux de réalité)

Dans **Weave** (nom de code provisoire, `.wv`), toute variable d'état appartient explicitement à l'un des trois plans suivants :

1. **`local`** — Privé à l'onglet courant (saisie en cours, onglet actif, filtre UI). Jamais envoyé sur le réseau.
2. **`shared`** — État **persistant, répliqué et fusionné automatiquement** entre tous les utilisateurs d'une même session (*room*), y compris après une déconnexion hors-ligne. Le compilateur inspecte les opérations effectuées sur la variable pour choisir automatiquement le bon CRDT :
   - Affectation (`=`) → **LWW-Register** (Last-Write-Wins avec horloge hybride HLC).
   - Incréments/décréments (`+=`, `-=`) → **PN-Counter** (deux votes `+1` hors-ligne fusionnent en `+2`, jamais écrasés en `+1`).
   - Listes (`push`, `insert`, `remove`) → **RGA / OR-Set** (ajouts et suppressions concurrents fusionnés de manière déterministe).
   - Objets imbriqués → **CRDT Map** (fusion champ par champ, jamais écrasement de l'objet entier).
3. **`presence`** — État **éphémère par utilisateur** (position du curseur, « en train d'écrire… », avatar, sélection). Diffusé à haute fréquence sans historique, effacé automatiquement dès la déconnexion, et exposé en lecture seule pour les autres utilisateurs via le mot-clé `peers`.

## Ce qui rend ce langage réellement utile (et pas juste un gadget)

1. **Un facteur 10× moins de code** pour les apps collaboratives : un tableau d'idées avec votes, édition live, mode hors-ligne et curseurs multijoueurs tient en ~25 lignes.
2. **Garanties statiques à la compilation** : impossible d'écrire accidentellement dans `peers` (erreur de compilation), détection des opérations non-commutatives sur un compteur partagé, vérification de l'usage des variables réactives.
3. **Offline-first par défaut** : chaque client persiste son état en IndexedDB et applique ses mutations en 0 ms (latence locale pure), puis échange des deltas compacts dès que la connexion revient.
4. **Indépendant du transport réseau** : le même programme `.wv` fonctionne sans serveur entre onglets (`BroadcastChannel`), en P2P (`WebRTC`), ou via un micro-relais WebSocket aveugle (qui ne connaît même pas la logique métier de l'application).
5. **Un effet démo immédiat** : un Playground web avec le code `.wv` à gauche et deux « navigateurs » synchronisés à droite + un bouton **« Couper le réseau »** pour montrer en direct la convergence sans perte.

## Périmètre du prototype (ce qu'on vise)

- **J0 — Noyau CRDT & Tests de convergence** : LWW-Register, PN-Counter, OR-List, Map CRDT, horloge HLC et fuzzing aléatoire (100 % de convergence prouvée sur réseaux désordonnés/dupliqués).
- **J1 — Compilateur v0** : Lexer, Parser, Analyseur sémantique (inférence CRDT + erreurs claires), Générateur JS + Runtime DOM réactif minimal.
- **J2 — Playground & Démo Challenge** : Éditeur split-screen, simulateur réseau (coupure, latence, perte de paquets), inspecteur de deltas CRDT en direct, 3 templates bluffants.
- **J3 — Mode « Vrai réseau »** : CLI (`weave dev`, `weave build`), transport multi-onglets `BroadcastChannel` + relais WebSocket léger pour tester entre deux vraies machines (PC + téléphone).

## Décisions à trancher avant de coder

1. **Le nom définitif du langage** (ex. `Weave` `.wv`, `Chorus` `.ch`, `Mesh` `.msh`, `Tisse` `.ts` à éviter pour conflit TypeScript).
2. **La langue de la syntaxe** : mots-clés anglais classiques (`shared`, `local`, `presence`, `view`, `action`, `for`) pour la crédibilité internationale, ou français ? *(Recommandé : mots-clés anglais.)*
3. **Le niveau de style intégré** : classes utilitaires légères + propriétés inline simples dans la `view`, ou bloc `style { ... }` dédié ? *(Recommandé : attributs simples + thème propre intégré par défaut pour que toute app soit belle en 20 lignes.)*
4. **L'objectif prioritaire de la démo** : Playground web 100 % navigateur (zéro install, partageable en un lien), ou CLI + vrai serveur multi-appareils, ou les deux ? *(Recommandé : les deux, car le compilateur TS tourne dans les deux environnements.)*
