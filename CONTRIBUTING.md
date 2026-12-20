# Contributing to Weave

This monorepo is structured into **independent packages** connected by explicit TypeScript contracts so two (or more) developers can work in parallel with minimal merge friction.

> **Ready to grab a ticket right away?** Check the active **M4** GitHub Issues board: [github.com/3dnxstudio/Weave/issues](https://github.com/3dnxstudio/Weave/issues) (filtered by `track:a-distributed` or `track:b-language`), or review the completed M3 reference plan in [docs/07-dev-plan-m3.md](docs/07-dev-plan-m3.md).

## Parallel Work Tracks

| Track | Primary Packages | Focus Areas |
|---|---|---|
| **Track A — Distributed Systems & Sync** | `packages/crdt`, `packages/relay`, transport & persistence layer in `packages/runtime` | M0 (CRDT core & fuzzing), M3 (IndexedDB persistence & WebSocket relay), WebRTC P2P |
| **Track B — Language & Developer Experience** | `packages/compiler`, DOM engine in `packages/runtime`, `packages/cli`, `packages/playground`, `packages/vscode` | M1 (compiler & diagnostics), M2 (Playground), M3 (`weave dev` / `weave build`), VS Code extension |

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
   npm run test:browser
   ```

## Browser Tests

`npm run test:browser` plays the built Playground and `weave dev` in a real browser with [Playwright](https://playwright.dev) (`e2e/`). It covers what unit tests cannot see: drag and drop with the mouse and a finger, focus, dialogs, layout, real tabs and the relay. Every test also fails if the browser console shows an error.

- It uses a browser you already have: Edge on Windows, Chrome elsewhere. Set `PW_CHANNEL` to pick another one, and `E2E_PORT` if one of the ports 4174 to 4177 is taken.
- Run one test with `npm run test:browser -- -g "Escape cancels"`, and add `--headed` to watch it.
- Open the examples with the helpers of `e2e/helpers.ts`: they wait until the clients react to the mouse, as a click sent to a frame that has just appeared is lost.
- When a test fails in CI, its screenshots and traces are attached to the run as `browser-test-results`.

## VS Code Extension

`packages/vscode` holds the colors, the snippets, and a language server that runs `compile()` on every change. To try your version of it:

```bash
npm run vscode
code --install-extension packages/vscode/build/weave.vsix
```

- A new keyword, annotation or component also goes into `syntaxes/weave.tmLanguage.json`. The tests compare the colors of every example with what the compiler reads.
- The extension uses the compiler through `CompileResult.analysis`: a tooltip that needs more should get it from the analyzer, not work it out again.

## Releasing

Merging into `main` runs the tests. It publishes only when the version in `package.json` has no `v<version>` tag yet: CI then deploys the Playground and creates the tag and the GitHub release, with the changelog section as its text. A change merged without a new version is therefore not online until the next release.

1. Describe each change under `[Unreleased]` in `CHANGELOG.md` as you go.
2. In the pull request that should be released, run:
   ```bash
   npm run release -- prepare 1.2.3
   ```
   It sets the version in every package and dates the changelog section.
3. Merge the pull request: this publishes the version.

To redeploy the Playground without a new version, run the **CI** workflow by hand on `main`.

### npm Packages

`crdt`, `compiler`, `runtime`, `relay` and `cli` are ready to be published, but are not yet: their final name is not chosen, and `@weave/...` can only be used by the owner of this scope on npm. To try them as a user would:

```bash
npm run build
npm pack -w @weave/crdt -w @weave/compiler -w @weave/runtime -w @weave/relay -w @weave/cli --pack-destination /some/folder
```

Then install the five files together in another project. They only contain `dist/`, `README.md` and `LICENSE`, which a test checks.

## Coding Conventions

- Strict TypeScript (`"strict": true`, `"noUncheckedIndexedAccess": true`).
- **LF** line endings everywhere (enforced by `.gitattributes` and `.editorconfig`).
- 2-space indentation, UTF-8, English for all code, comments, diagnostics, tests, and documentation.
- Every CRDT change must preserve Strong Eventual Consistency (commutativity, associativity, idempotence) and pass the 1,000-scenario convergence fuzzer (`packages/crdt/tests/convergence.fuzz.test.ts`).
