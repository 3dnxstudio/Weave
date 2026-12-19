# Weave Documentation Index

Technical documentation for **Weave (`.wv`)**, a multiplayer-first, offline-first web programming language where state synchronization and ephemeral presence are native language primitives (`local`, `shared`, `presence`).

## Reading Order

| Document | Focus |
|---|---|
| [00-overview.md](00-overview.md) | **Start here (2-minute summary)**: thesis, core primitives, current status (M0–M2 done) |
| [01-motivation-and-prior-art.md](01-motivation-and-prior-art.md) | The 5-layer tax of collaborative web apps, comparison with Yjs/Liveblocks/LiveView/ElectricSQL, and why the compiler matters |
| [02-language-spec.md](02-language-spec.md) | Complete `.wv` language specification, EBNF grammar, static diagnostics `E000`–`W002`, and annotated examples |
| [03-crdt-and-sync-model.md](03-crdt-and-sync-model.md) | CRDT math, HLC, base-62 fractional order keys, 1-RTT anti-entropy sync protocol, presence, transports, and honest limits |
| [04-compiler-and-runtime.md](04-compiler-and-runtime.md) | Actual compiler pipeline, real emitted JS module format, diagnostics, and keyed Proxy DOM runtime |
| [05-playground-and-demo.md](05-playground-and-demo.md) | Split-screen Playground architecture, standalone multi-tab mode, and scripted 3-minute live demo |
| [06-roadmap-and-scope.md](06-roadmap-and-scope.md) | Scope triage (Core / V1 / Later / Out of Scope), milestone status (M0–M3), and technical risks |
| [07-dev-plan-m3.md](07-dev-plan-m3.md) | **Contributor execution plan**: current package readiness matrix + independent parallel tickets (`M3-A1`–`M3-B3`) ready to pick up |

## Current Project Status

- **Completed & verified:** M0 (`@weave/crdt` + 1,000-scenario chaotic fuzzer), M1 (`@weave/compiler` + `@weave/runtime` + `weave check`), and M2 (`@weave/playground`, 22.3 kB gzipped static bundle).
- **Up next (M3):** IndexedDB local persistence, schema-blind WebSocket relay + `WebSocketRelayTransport`, full CLI (`weave dev`, `weave build`, `weave check <file.wv>`), and cross-device PC ↔ phone testing.
