# Weave (`.wv`)

> **Un langage web multijoueur et *offline-first* par défaut.**  
> Écrivez votre application comme si elle était 100 % locale : le compilateur s'occupe des CRDT, de la présence temps réel, du mode hors-ligne et de la fusion sans conflit.

[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Status](https://img.shields.io/badge/statut-J2%20valid%C3%A9%20%E2%86%92%20J3%20CLI%20%26%20Relais-10b981)](docs/06_mvp_et_feuille_de_route.md)
[![Offline-First](https://img.shields.io/badge/architecture-CRDT%20%2B%20Local--First-8b5cf6)](docs/03_modele_crdt_et_reseau.md)

---

## Pourquoi Weave ?

Créer un compteur local sur le Web prend 5 lignes. Le rendre **collaboratif en temps réel et utilisable hors-ligne** impose aujourd'hui 5 couches de plomberie : UI React, *optimistic updates*, API/WebSockets, backend + BDD, et résolution de conflits.

**L'idée de Weave :** intégrer la portée réseau d'une donnée directement dans la **syntaxe** et le **compilateur**.

```weave
app "Idées en direct" room "brainstorm-1"

shared titre = "Brainstorming Produit"
shared notes = []
presence curseur = { x: 0, y: 0 }
local filtre = ""

action ajouter(texte) {
  notes.push({ texte: texte, votes: 0, auteur: me.name })
}

view on move(e) -> curseur = { x: e.x, y: e.y } {
  header {
    input(bind: titre)
    badge("${peers.count + 1} en ligne")
    status_bar()
  }

  for note in notes.filter(n -> n.texte.contains(filtre)) {
    card {
      text(note.texte)
      button("▲ ${note.votes}", on click: note.votes += 1)
      button("✕", on click: notes.remove(note))
    }
  }

  for p in peers {
    cursor(x: p.curseur.x, y: p.curseur.y, color: p.color, label: p.name)
  }
}
```

**Zéro `fetch`, zéro WebSocket, zéro base de données, zéro `useEffect`.**  
Si Alice et Bob passent en mode avion et votent chacun `+1` sur la même idée, le compteur converge automatiquement vers **`+2`** à la reconnexion — jamais écrasé.

---

## Les 3 niveaux de réalité

| Mot-clé | Portée | Persistance | Usage typique |
|---|---|---|---|
| `local` | Onglet courant uniquement | Mémoire locale | Filtre, saisie brouillon, onglet ouvert |
| `shared` | Tous les utilisateurs de la *room* | IndexedDB + Réseau CRDT | Notes, votes, tâches, positions de post-its |
| `presence` | Moi en écriture, autres via `peers` (lecture seule) | Éphémère (effacé à la déconnexion) | Curseur, avatar, « est en train d'écrire… » |

### Inférence CRDT automatique à la compilation

Le compilateur inspecte la manière dont chaque variable `shared` est mutée et choisit la structure mathématique adaptée :

| Opérations détectées | CRDT généré | Garantie hors-ligne |
|---|---|---|
| Affectation `=` | **LWW-Register** (horloge HLC) | Convergence déterministe même avec horloges désynchronisées |
| Incréments `+=` / `-=` | **PN-Counter** | Aucun vote/compteur perdu, idempotent face aux doublons réseau |
| `push` / `insert` / `remove` | **OR-List** (identifiants HLC) | Ajouts & suppressions concurrents fusionnés sans corruption |
| Champs d'objets `{ ... }` | **CRDT Map** | Fusion champ par champ (éditer un titre + voter en parallèle) |
| Erreurs distribuées (`peers` muté, `=` mélangé à `+=`) | **Diagnostic `E001`–`E005`** | Bloqué **avant l'exécution** avec explication et suggestion |

---

## Architecture

```mermaid
flowchart LR
    WV["Source .wv"] --> C["@weave/compiler\nLexer → Parser → Analyzer → Codegen"]
    C --> JS["Module JS + Schéma CRDT"]
    JS --> RT["@weave/runtime\nDOM réactif fin (< 10 Ko) + IndexedDB"]
    RT <--> CRDT["@weave/crdt\nHLC • LWW • PNCounter • Map • ORList"]
    CRDT <--> T["SyncTransport\nVirtualBus • BroadcastChannel • WebSocket"]
    T <--> RELAY["@weave/relay\nRelais aveugle (~60 lignes)"]
```

### Structure du monorepo

```text
Weave/
├── docs/                   # Étude complète d'architecture et spécification du langage
├── examples/               # Applications .wv de référence (idees, courses, postits)
└── packages/
    ├── crdt/               # @weave/crdt — Horloge HLC, primitives CRDT, protocole (100 % pur)
    ├── compiler/           # @weave/compiler — Lexer, Parser, Analyseur CRDT, Codegen JS (100 % pur)
    ├── runtime/            # @weave/runtime — Réactivité DOM sans Virtual DOM, transports, IndexedDB
    ├── relay/              # @weave/relay — Serveur relais WebSocket minimal sans logique métier
    ├── cli/                # @weave/cli — Commandes weave check / dev / build
    └── playground/         # @weave/playground — Démo split-screen + simulateur de coupure réseau
```

> **`@weave/crdt` et `@weave/compiler` sont 100 % purs** (aucune dépendance au DOM ni à Node `fs`) : le même compilateur tourne en CLI et directement dans le navigateur pour le Playground.

---

## Démarrage rapide

Prérequis : **Node.js ≥ 20** (`npm` inclus).

```bash
# 1. Installer les dépendances des workspaces
npm install

# 2. Vérifier les types TypeScript sur tous les packages
npm run typecheck

# 3. Lancer la suite de tests (Vitest)
npm test

# 4. Compiler tous les packages et le Playground statique
npm run build
npm run build:playground

# 5. Lancer le Playground interactif split-screen (http://localhost:4173)
npm run playground
```

---

## Feuille de route

- [x] **J0 — Noyau CRDT & Convergence** : HLC, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList`, `WeaveDoc`, `VirtualNetwork` + fuzzing 1 000 scénarios chaotiques (100 % convergence prouvée)
- [x] **J1 — Compilateur & Runtime v0** : Lexer (avec `"${...}"`), Parser, inférence CRDT, diagnostics `E001`–`E005` / `W001`–`W002`, codegen JS, `@weave/runtime` (DOM réactif + `PresenceManager` + `BroadcastChannelTransport`) et `weave check`
- [x] **J2 — Playground Challenge** : Éditeur `.wv` live + 2/3 clients synchronisés côte à côte + mode avion par client + latence/désordre + inspecteur de deltas & schéma CRDT + mode « Vrai onglet » (`BroadcastChannel`) — bundle statique **22 Ko gzip**
- [ ] **J3 — CLI & Vrai réseau** : `weave dev` / `weave build`, `BroadcastChannel`, IndexedDB et relais WebSocket pour tester PC ↔ téléphone

---

## Documentation complète

| Document | Contenu |
|---|---|
| [docs/00_synthese.md](docs/00_synthese.md) | Synthèse complète en 2 pages |
| [docs/01_constat_et_etat_de_l_art.md](docs/01_constat_et_etat_de_l_art.md) | Comparatif (Yjs, Liveblocks, LiveView, ElectricSQL, Darklang) et rupture |
| [docs/02_specification_langage.md](docs/02_specification_langage.md) | Grammaire EBNF, règles statiques et 3 exemples complets |
| [docs/03_modele_crdt_et_reseau.md](docs/03_modele_crdt_et_reseau.md) | Mathématiques CRDT, horloge HLC, protocole réseau et limites assumées |
| [docs/04_architecture_compilateur_et_runtime.md](docs/04_architecture_compilateur_et_runtime.md) | Pipeline compilateur, JS généré et budget runtime |
| [docs/05_playground_et_demo_challenge.md](docs/05_playground_et_demo_challenge.md) | Maquette du Playground et scénario de démo en 3 minutes |
| [docs/06_mvp_et_feuille_de_route.md](docs/06_mvp_et_feuille_de_route.md) | Périmètre CŒUR / V1 / PLUS TARD / NON, risques et jalons |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Guide pour travailler en parallèle à deux (Piste A / Piste B, conventions Git) |
