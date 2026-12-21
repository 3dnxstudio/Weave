# 06 — Scope Triage, Milestones, and Risks

## 1. Feature Triage

| Tier | Scope | Status |
|---|---|---|
| **CORE (M0–M2)** | • Pure ES2022 CRDT engine (`HLC`, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList`, `WeaveDoc`, `VirtualNetwork`) + 1,000-scenario convergence fuzzer<br>• Full compiler (`Lexer`, `Parser`, `Analyzer` with `computed` provenance, `E000`–`E012` / `W001`–`W006`, ES module `Codegen`, Rust-style `formatDiagnostic`)<br>• Reactive DOM runtime (`createApp`, `PresenceManager`, `BroadcastChannelTransport`, `$id`-keyed Proxy list reconciliation, default CSS theme)<br>• Interactive split-screen Playground (2–3 clients, per-client Airplane Mode, latency/reordering, 3-tab inspector, real-tab mode, static bundle of about 80 kB gzipped) | **Done** |
| **V1 (M3)** | • Schema-blind WebSocket relay server (`@weave/relay`) + `WebSocketRelayTransport` in `@weave/runtime`<br>• Offline local persistence via IndexedDB (`weave:<app>:<room>`) with debounced snapshots<br>• Full CLI (`weave check <file.wv>`, `weave dev <file.wv>` with LAN URL, `weave build <file.wv>` emitting standalone HTML)<br>• Playground state preservation across live edits + URL snippet sharing (`#code=...`)<br>• `slider` & `select` components + scoped effect disposal | **Done (`v0.2.0`)** |
| **V1+ (M4)** | • Collaborative `@text` (`RGAText`), merged character by character<br>• Rooms encrypted with a key that stays in the link (`#key=...`)<br>• Direct connections between browsers (`--p2p`), with the relay as a fallback<br>• VS Code extension: colors, live errors, CRDT tooltips<br>• Undo and redo of one's own changes, `compactTombstones`<br>• Live reload and QR code in `weave dev` | **Done (`v0.5.0` to `v0.9.0`)** |
| **WeaveBoard (M5)** | • Infinite board with zoom, shapes and arrows (`viewport`) — done<br>• Handles, lasso, attached arrows, and what the others have selected — done<br>• Keyboard shortcuts (`on key`) — done<br>• `@text` in the fields of list items — done<br>• Programs in several files (`import`)<br>• The application: tools, layers, inspector, SVG export | **In progress** |
| **OUT OF SCOPE** | • Replacing general-purpose TypeScript or importing arbitrary npm packages inside `.wv`<br>• Authoritative SQL databases or strict ACID banking transactions<br>• Classic Server-Side Rendering (SSR) / SEO | Explicit Non-Goal |

## 2. Milestones & Exit Criteria

- **M0 — CRDT Core & Convergence Proof (`Done`)**
  - *Exit criterion met:* 1,000 chaotic scenarios (3–5 peers, ±60 s clock drift, disconnects, packet reordering/duplication/drops) converge 100% identically (`packages/crdt/tests/convergence.fuzz.test.ts`).
- **M1 — Compiler & Runtime v0 (`Done`)**
  - *Exit criterion met:* all 3 reference `.wv` examples compile with exact inferred CRDT schemas, all `E001`–`W002` diagnostics fire accurately, and compiled JS runs end-to-end across two peers on `VirtualNetwork`.
- **M2 — Interactive Playground (`Done`)**
  - *Exit criterion met:* split-screen Playground builds cleanly to a 22.3 kB gzipped static bundle, runs the full 3-minute demo script, and passes automated tests.
- **M3 — CLI, IndexedDB Persistence & Cross-Device Relay (`Done — v0.2.0`)**
  - *Exit criterion met:* `weave dev examples/ideas.wv` serves a live app + embedded WebSocket relay on the same port (with LAN URLs for PC ↔ phone sync), `weave build` emits a standalone HTML bundle, and `IndexedDBStorage` persists state across offline reloads.
- **M4 — Text, Privacy, Direct Connections & Comfort (`Done — v0.9.0`)**
  - *Exit criterion met:* collaborative texts converge across 1,000 chaotic scenarios (`rga-text.fuzz.test.ts`), undoing never touches what others did (`undo.fuzz.test.ts`), and the browser suite (`e2e/`) checks that a relay reads nothing of an encrypted room and that two browsers go on without it.
- **M5 — WeaveBoard (`In progress`)**
  - *Exit criterion:* `examples/board.wv` is a small design tool used by several people at once, even offline, which stays smooth with 250 shapes. Rendering thousands of shapes and exporting PNG files are left out.

## 3. Technical Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Grammar bloat** (trying to parse full JS inside `.wv`) | Parser fragility, schedule slip | Keep `.wv` deliberately compact (no `class`, `async/await`, or generics); delegate rich helpers to `@weave/runtime` |
| **Losing input focus during remote updates** | Broken live editing UX | Solved in M1 via `$id`-keyed `mountList` with per-item live `Proxy` (`dom.ts`) |
| **Tombstone growth in `ORList`** | Memory growth on long-lived rooms | The content of an item deleted more than a day ago is dropped, and its mark after 90 days. Marks of deleted characters in a `@text` stay |
| **Concurrent typing inside a single text field** | LWW replaces whole string | Declare the text with `@text` to merge it character by character. Without it, the last write wins, which suits titles and short notes |
| **Playground XSS via shared code links** | Security risk on public demo | Links run as soon as they are opened, so `.wv` code must not reach JavaScript. The compiler refuses names leading to JavaScript internals (`E007`) and unsupported component arguments (`E008`), the runtime checks computed keys and attributes again, handlers never receive DOM events, and text uses `textContent` (see [04](04-compiler-and-runtime.md)). If one of these rules misses a path, each program still runs in a sandboxed iframe with an opaque origin and no network access, so it cannot read the page's URL fragment, DOM or storage (see [05](05-playground-and-demo.md)). **Not covered:** a shared program can display misleading content in its frame or use a lot of CPU. Apps built with `weave build` have no such sandbox |
