# Étude Langage Web Multijoueur par défaut — Nom de code « Weave »

Étude du 2026-12-19 pour concevoir un **nouveau langage de programmation web *sync-native* et *local-first*** dans le cadre du challenge « inventer un nouveau langage ou protocole à la fois audacieux et réellement utile ».

L'ambition : faire disparaître la plomberie réseau (API REST, WebSockets, gestion de conflits, synchronisation hors-ligne, présence) en l'intégrant directement dans la **sémantique du langage** et le **compilateur**, via trois portées d'état natives (`local`, `shared`, `presence`).

## Lire dans cet ordre

| Doc | Contenu |
|---|---|
| [00_synthese.md](00_synthese.md) | **Les deux pages à lire si on ne lit que ça** : constat, idée centrale, MVP, décisions |
| [01_constat_et_etat_de_l_art.md](01_constat_et_etat_de_l_art.md) | Pourquoi le Web collaboratif est cassé, comparatif de l'existant, où est la vraie rupture |
| [02_specification_langage.md](02_specification_langage.md) | Syntaxe, grammaire, règles statiques du compilateur, 3 exemples complets commentés |
| [03_modele_crdt_et_reseau.md](03_modele_crdt_et_reseau.md) | Inférence automatique vers les CRDT, horloges HLC, présence, transports P2P/WS, limites |
| [04_architecture_compilateur_et_runtime.md](04_architecture_compilateur_et_runtime.md) | Pipeline compilateur TypeScript (CLI + navigateur), runtime réactif < 10 Ko, diagnostics |
| [05_playground_et_demo_challenge.md](05_playground_et_demo_challenge.md) | Conception du Playground interactif split-screen et scénario de démo en 3 minutes |
| [06_mvp_et_feuille_de_route.md](06_mvp_et_feuille_de_route.md) | Périmètre CŒUR / V1 / PLUS TARD / NON, jalons J0–J3, risques et décisions attendues |

## État du projet

- **Phase actuelle :** Étude d'architecture et spécification (prêt pour validation avant J0).
- **Nom de code provisoire :** **Weave** (extension `.wv`) — *tisser l'état entre les pairs*. Modifiable avant le démarrage du code.
- **Cible technique recommandée :** Compilateur et runtime en TypeScript (sans dépendance lourde), exécutables à la fois en CLI Node.js et directement dans le navigateur pour le Playground de démonstration.
