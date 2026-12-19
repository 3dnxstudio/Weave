# 06 — Périmètre MVP, feuille de route et décisions

## 1. Classement des fonctionnalités (discipline de périmètre)

Pour aboutir à un prototype **irréprochable et démontrable** sans se noyer dans la complexité d'un compilateur industriel :

| Catégorie | Fonctionnalités |
|---|---|
| **CŒUR (J0–J2)** | • Moteur CRDT pur : HLC, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList`<br>• Compilateur complet : Lexer, Parser, Analyzer (règles `E001`–`E005`, `W001`–`W002`), Inférence CRDT, Codegen JS<br>• Portées `local`, `shared`, `presence` + `peers`, `me`, `network`, `computed`, `action`, `view`<br>• Runtime DOM réactif fin (< 10 Ko) avec thème propre par défaut<br>• Playground split-screen (éditeur + 2 clients + simulateur de coupure/latence + inspecteur deltas)<br>• 3 exemples complets (`idees.wv`, `courses.wv`, `postits.wv`) |
| **V1 (J3)** | • CLI (`weave dev`, `weave build`, `weave check`) générant un bundle HTML/JS autonome<br>• Transport `BroadcastChannel` (multi-onglets sans serveur) + persistance IndexedDB<br>• Micro-relais WebSocket aveugle (~60 lignes) + QR code pour tester PC ↔ téléphone<br>• Diagnostics colorés avec extraits de code dans le terminal et le Playground |
| **PLUS TARD** | • CRDT texte collaboratif caractère par caractère (`@text` / RGA-YATA) pour éditeurs longs<br>• Transport WebRTC P2P pur (sans relais après signaling)<br>• Chiffrement de bout en bout par clé dans le fragment d'URL (`#key=...`)<br>• Extension VS Code (coloration syntaxique + LSP basé sur le même Analyzer TS)<br>• Compactage automatique des tombstones et historique Undo/Redo collaboratif |
| **NON (Hors périmètre)** | • Remplacer tout TypeScript ou supporter du code arbitraire npm complexe<br>• Base de données SQL serveur ou transactions ACID bancaires<br>• SSR (Server-Side Rendering) / SEO classique |

## 2. Feuille de route en 4 jalons

### J0 — Noyau CRDT & Preuve mathématique
- **Livrable :** `packages/crdt` (HLC, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList`, sérialisation des deltas, fusion anti-entropie).
- **Critère de sortie :** suite de tests automatisés + **fuzzing de 1 000 scénarios chaotiques** (5 pairs, coupures aléatoires, paquets dupliqués et réordonnés) → **100 % de convergence identique** entre tous les pairs.

### J1 — Compilateur & Runtime v0
- **Livrable :** `packages/compiler` + `packages/runtime`.
- **Critère de sortie :** les 3 fichiers `.wv` d'exemple compilent sans erreur en modules JS propres ; les cas invalides (`E001`, `E002`, `E003`, `W002`) produisent des diagnostics exacts avec ligne et colonne ; deux instances connectées par `BroadcastChannel` se synchronisent en direct.

### J2 — Playground interactif « Démo Challenge »
- **Livrable :** `packages/playground` déployable en site statique pur.
- **Critère de sortie :** le scénario de démo en 3 minutes ([05_playground_et_demo_challenge.md](05_playground_et_demo_challenge.md)) tourne de bout en bout sans accroc, y compris coupure réseau d'un client, modifications concurrentes, reconnexion, convergence des compteurs/listes et curseurs temps réel fluides.

### J3 — CLI & Vrai réseau multi-appareils
- **Livrable :** `packages/cli` (`weave dev`, `weave build`, `weave check`) + `packages/relay` (relais WebSocket minimal) + persistance IndexedDB.
- **Critère de sortie :** `weave dev examples/idees.wv` lance une page locale accessible depuis un téléphone sur le même Wi-Fi ; les deux écrans se synchronisent en temps réel et survivent au mode avion + rechargement de page.

## 3. Risques techniques majeurs et parades

| Risque | Impact | Parade prévue dès J0/J1 |
|---|---|---|
| **Surcharge de la grammaire** (vouloir coder un JS complet dans le parser) | Dérapage planning, bugs de parsing | Garder une grammaire expressions/statements volontairement compacte et propre ; aucune surcharge inutile (`class`, `async/await`, génériques) |
| **Perte de focus dans les `input` lors des mises à jour distantes** | Démo cassée en live | Réconciliation de listes par `item.id` stable et mise à jour chirurgicale des nœuds DOM sans reconstruire le parent |
| **Explosion mémoire des tombstones dans `ORList`** | Ralentissement sur grosses sessions | Acceptable sur le MVP (< 10 000 items) ; structure prévue pour le garbage collection en V1 |
| **Écrasement de frappe concurrente dans un champ texte** | Confusion si 2 personnes tapent dans le même titre | En V0 : `LWW` assumé et expliqué clairement + curseur/indicateur de présence « Alice édite… » ; `@text` CRDT prévu en V1 |
| **Sécurité / exécution de code dans le Playground** | Risque XSS si partage de snippets | Le codegen n'émet que des appels vers l'API contrôlée `@weave/runtime` (aucun `eval` arbitraire de JS brut dans `.wv`), et le DOM utilise `textContent` (jamais `innerHTML`) |

## 4. Décisions à trancher avant de lancer J0

1. **Nom du langage & extension :**
   - `Weave` (`.wv`) *(retenu par défaut — court, mémorable, évoque le tissage d'état)*
   - Alternatives : `Chorus` (`.ch`), `Mesh` (`.msh`), `Syncra` (`.sy`), `Trame` (`.trm`).
2. **Langue des mots-clés :**
   - Anglais (`shared`, `local`, `presence`, `action`, `view`, `for`, `if`) *(recommandé pour un langage de dev crédible)* ou français (`partage`, `local`, `presence`, `vue`) ?
3. **Licence open-source :**
   - MIT *(recommandé pour un projet expérimental / challenge)* ou Apache-2.0 ?
4. **Démarrage :**
   - Lancer **J0 (noyau CRDT + tests de fuzzing)** sur la Piste A et le **Lexer/Parser (J1)** sur la Piste B en parallèle.
