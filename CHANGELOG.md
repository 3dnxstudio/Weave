# Changelog

All notable changes to **Weave** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned (M3)
- Schema-blind WebSocket room relay (`@weave/relay`) and `WebSocketRelayTransport`
- Offline IndexedDB state persistence (`@weave/runtime`)
- File-based CLI (`weave check`, `weave dev`, `weave build`)

## [0.1.0] - 2026-12-19

First public baseline completing milestones **M0 (CRDT Core)**, **M1 (Compiler & Runtime)**, and **M2 (Interactive Split-Screen Playground)**.

### Added
- **`@weave/crdt` (M0):** Pure ES2022 Hybrid Logical Clock (`HLC`, `ZERO_HLC`, `formatHLC`), `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList` (Remove-Wins tombstones + base-62 fractional order keys), `WeaveDoc` (1-RTT bidirectional anti-entropy), `VirtualNetwork`, and a 1,000-scenario chaotic convergence fuzzer proving 100% convergence.
- **`@weave/compiler` (M1):** Pure ES2022 Lexer (with nested `"${...}"` string interpolation), recursive-descent Parser, static Analyzer with `computed` list provenance tracking, automatic CRDT schema inference, Rust/Elm-style diagnostics (`E000`–`E005`, `W001`–`W002`), and ES module JS code generator.
- **`@weave/runtime` (M1):** Reactive `createApp` engine, throttled ephemeral `PresenceManager` (30 Hz, heartbeat, TTL, `PRESENCE_BYE`), zero-server `BroadcastChannelTransport`, fine-grained DOM bindings with `$id`-keyed live `Proxy` list reconciliation, built-in `cursor` & `status_bar` components, drag & canvas events, and default CSS theme.
- **`@weave/playground` (M2):** Live split-screen browser Playground (21.9 kB gzipped) with sub-2 ms in-browser compilation, 2–3 synced clients (Alice/Bob/Charlie), per-client Airplane Mode, latency & packet reordering controls, 3-tab inspector (Deltas, Inferred CRDT Schema, Generated JS), standalone multi-tab mode (`BroadcastChannel`), and 4 interactive templates.
- **Examples & Documentation:** Runnable reference apps (`examples/ideas.wv`, `examples/groceries.wv`, `examples/stickies.wv`), full English specification & architecture docs (`docs/00-overview.md`–`docs/06-roadmap-and-scope.md`), two-developer M3 execution plan (`docs/07-dev-plan-m3.md`), CI workflow, and automated GitHub Pages deployment.

[Unreleased]: https://github.com/3dnxstudio/Weave/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/3dnxstudio/Weave/releases/tag/v0.1.0
