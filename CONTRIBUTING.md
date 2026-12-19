# Contributing to Weave

This monorepo is structured into **independent packages** connected by explicit TypeScript contracts so two (or more) developers can work in parallel with minimal merge friction.

> **Ready to grab a ticket right away?** Check the active **M4** GitHub Issues board: [github.com/3dnxstudio/Weave/issues](https://github.com/3dnxstudio/Weave/issues) (filtered by `track:a-distributed` or `track:b-language`), or review the completed M3 reference plan in [docs/07-dev-plan-m3.md](docs/07-dev-plan-m3.md).

## Parallel Work Tracks

| Track | Primary Packages | Focus Areas |
|---|---|---|
| **Track A — Distributed Systems & Sync** | `packages/crdt`, `packages/relay`, transport & persistence layer in `packages/runtime` | M0 (CRDT core & fuzzing), M3 (IndexedDB persistence & WebSocket relay), WebRTC P2P |
| **Track B — Language & Developer Experience** | `packages/compiler`, DOM engine in `packages/runtime`, `packages/cli`, `packages/playground` | M1 (compiler & diagnostics), M2 (Playground), M3 (`weave dev` / `weave build`), VS Code LSP |

Core boundary contracts live in:
- `packages/crdt/src/types.ts` (`HLC`, `CRDTFieldSchema`, `CRDTState`, `WireMessage`, `SyncTransport`)
- `packages/compiler/src/types.ts` (`SourceSpan`, `Diagnostic`, `CompileResult`)
- `packages/runtime/src/types.ts` (`CreateAppOptions`, `WeaveAppInstance`)

> **Golden Rule:** `packages/crdt` and `packages/compiler` must stay **100% pure ES2022** (no `window`, `document`, or Node `fs` imports) so the same code runs seamlessly in Node.js CLI tools and inside browser bundles.

## Git Workflow

1. Branch off `main` with short, descriptive names:
   - `feat/relay-ws-server`
   - `feat/runtime-indexeddb`
   - `fix/parser-nested-if`
   - `docs/update-spec`
2. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat(crdt): ...`, `fix(compiler): ...`, `test(runtime): ...`, `docs: ...`).
3. Before opening a PR or merging into `main`, run the full verification suite:
   ```bash
   npm run clean
   npm run typecheck
   npm test
   npm run build
   npm run build:playground
   ```

## Coding Conventions

- Strict TypeScript (`"strict": true`, `"noUncheckedIndexedAccess": true`).
- **LF** line endings everywhere (enforced by `.gitattributes` and `.editorconfig`).
- 2-space indentation, UTF-8, English for all code, comments, diagnostics, tests, and documentation.
- Every CRDT change must preserve Strong Eventual Consistency (commutativity, associativity, idempotence) and pass the 1,000-scenario convergence fuzzer (`packages/crdt/tests/convergence.fuzz.test.ts`).
