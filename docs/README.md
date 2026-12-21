# Weave Documentation Index

Technical documentation for **Weave (`.wv`)**, a multiplayer-first, offline-first web programming language where state synchronization and ephemeral presence are native language primitives (`local`, `shared`, `presence`).

## Reading Order

| Document | Focus |
|---|---|
| [00-overview.md](00-overview.md) | **Start here (2-minute summary)**: thesis, core primitives, current status (M0–M2 done) |
| [01-motivation-and-prior-art.md](01-motivation-and-prior-art.md) | The 5-layer tax of collaborative web apps, comparison with Yjs/Liveblocks/LiveView/ElectricSQL, and why the compiler matters |
| [02-language-spec.md](02-language-spec.md) | Complete `.wv` language specification, EBNF grammar, static diagnostics `E000`–`E010` and `W001`–`W004`, and annotated examples |
| [03-crdt-and-sync-model.md](03-crdt-and-sync-model.md) | CRDT math, HLC, base-62 fractional order keys, 1-RTT anti-entropy sync protocol, presence, transports, and honest limits |
| [04-compiler-and-runtime.md](04-compiler-and-runtime.md) | Actual compiler pipeline, real emitted JS module format, diagnostics, and keyed Proxy DOM runtime |
| [05-playground-and-demo.md](05-playground-and-demo.md) | Split-screen Playground architecture, standalone multi-tab mode, and scripted 3-minute live demo |
| [06-roadmap-and-scope.md](06-roadmap-and-scope.md) | Scope triage (Core / V1 / V1+ / Out of Scope), milestone status (M0–M5), and technical risks |
| [07-dev-plan-m3.md](07-dev-plan-m3.md) | **Contributor execution plan**: current package readiness matrix + independent parallel tickets (`M3-A1`–`M3-B3`) ready to pick up |

## Current Project Status

- **Completed & verified (`v0.2.0`):** M0 (`@weave/crdt` + 1,000-scenario chaotic fuzzer), M1 (`@weave/compiler` + `@weave/runtime`), M2 (`@weave/playground`, static bundle of about 80 kB gzipped on GitHub Pages), and M3 (`@weave/relay`, `WebSocketRelayTransport`, `IndexedDBStorage`, full `@weave/cli` `check/build/dev`, `slider`/`select`, scoped effect disposal, and Playground `#code=` sharing).
- **Completed in `v0.3.0`:** `list.move` and `batch`, the *Team Board* example, and the new Playground.
- **Completed in `v0.4.0`:** drag and drop, `modal`, `drawer`, `tag`, `avatar` and `item.$id`.
- **Completed for M4:** collaborative `@text` (`v0.5.0`), encrypted rooms (`v0.6.0`), direct connections between browsers (`v0.7.0`), a VS Code extension (`v0.8.0`), undo/redo, and live reload in `weave dev`.
- **Since M4:** reusable components, styles and themes (`v0.10.0`), and what games need.
- **In progress, M5:** WeaveBoard, a collaborative whiteboard, and what the language needs for it. Its canvas is done (`viewport`, shapes and arrows), and so are the selection (lasso, handles, frames of the others), the keyboard shortcuts, and the texts that several people write in the same note.
- **Later:** publishing the packages on npm.
