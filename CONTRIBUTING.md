# Travailler à deux sur Weave

Ce dépôt est découpé en **packages indépendants** reliés par des contrats TypeScript explicites, afin que deux développeurs puissent avancer en parallèle sans se marcher sur les pieds.

## Répartition naturelle du travail (en parallèle)

| Piste | Packages principaux | Jalons |
|---|---|---|
| **Piste A — Distribué & Réseau** | `packages/crdt`, `packages/relay`, couche transports de `packages/runtime` | J0 (CRDT + fuzzing), J3 (relais WS + IndexedDB) |
| **Piste B — Langage & Expérience** | `packages/compiler`, moteur DOM de `packages/runtime`, `packages/cli`, `packages/playground` | J1 (compilateur + diagnostics), J2 (Playground) |

Les interfaces de frontière sont définies dès le départ dans :
- `packages/crdt/src/types.ts` (`HLC`, `CRDTFieldSchema`, `WireMessage`, `SyncTransport`)
- `packages/compiler/src/types.ts` (`SourceSpan`, `Diagnostic`, `CompileResult`)

> **Règle d'or :** `packages/crdt` et `packages/compiler` restent **100 % purs** (aucun accès à `window`, `document` ou `fs`) pour tourner aussi bien en Node.js que dans le navigateur.

## Workflow Git

1. Créer une branche courte par tâche depuis `main` :
   - `feat/crdt-hlc`
   - `feat/compiler-lexer`
   - `fix/orlist-tombstone`
   - `docs/spec-presence`
2. Faire des commits atomiques au format Conventional Commits (`feat(crdt): ...`, `fix(compiler): ...`, `test(crdt): ...`, `docs: ...`).
3. Avant d'ouvrir une PR ou de merger sur `main`, vérifier localement :
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```

## Conventions de code

- TypeScript strict (`"strict": true`, pas de `any` implicite).
- Fins de ligne **LF** (gérées automatiquement par `.gitattributes` et `.editorconfig`).
- Indentation : 2 espaces, UTF-8.
- Tout algorithme CRDT doit être accompagné de tests de propriétés (commutativité, associativité, idempotence).
