# 00 — Overview

## The Problem

Building a simple collaborative web app today (a brainstorming board, a shared checklist, a sticky-note canvas, a lightweight multiplayer game) requires wiring **five separate layers**: declarative UI (HTML/CSS/React), client state & optimistic updates, network transport (REST + WebSockets + reconnect queues), backend server + database, and offline conflict resolution.

Libraries like Yjs, Automerge, Liveblocks, and ElectricSQL solve pieces of this stack, yet synchronization remains manual, imperative glue bolted onto JavaScript — a language that has no concept of peers, rooms, or distributed state.

**Weave's thesis:** when a variable's network scope becomes a **first-class language keyword**, the compiler can infer the exact conflict-free data structure (CRDT), reject distributed footguns at compile time, and generate all real-time and offline synchronization automatically.

## Core Design: Three Levels of Reality

In **Weave (`.wv`)**, every state declaration explicitly chooses one of three planes:

1. **`local`** — Private to the current tab (draft text, search filter, UI toggles). Never leaves the device.
2. **`shared`** — **Replicated, conflict-free CRDT state** shared across every peer in the room, including across offline partitions. The compiler inspects every write site to infer the right CRDT automatically:
   - Direct assignment (`=`) → **LWW-Register** (Last-Write-Wins ordered by Hybrid Logical Clock).
   - Text declared with `@text`, a variable or a field of each item → **RGA text** (several people write in it, merged letter by letter).
   - Additive increments (`+=`, `-=`) → **PN-Counter** (two offline `+1` votes merge to `+2`, never overwritten to `+1`).
   - Lists (`push`, `insert`, `move`, `remove`) → **OR-List** (Remove-Wins tombstones + deterministic base-62 fractional order keys).
   - Objects (`{ ... }`) → **CRDT-Map** (field-by-field merge, never clobbering sibling properties).
3. **`presence`** — **Ephemeral per-peer state** (cursor coordinates, avatar, typing status). Broadcast throttled at ~30 Hz without history, automatically cleaned up on disconnect (`PRESENCE_BYE` / TTL), and exposed read-only for remote peers via `peers`.

## Why It Is Genuinely Useful

1. **~10× less code** for collaborative apps: live brainstorm boards with votes, private filters, offline convergence, and multiplayer cursors fit in ~35 lines.
2. **Compile-time distributed safety**: mutating `peers` (`E001`), mixing `=` and `+=` on a shared counter without an explicit annotation (`E002`), mutating state inside `view` (`E003`), or mutating `shared` inside 60 Hz `on move` (`W002`) are caught before code ever runs.
3. **Offline-first by default**: local mutations apply in 0 ms and converge automatically via 1-RTT bidirectional anti-entropy when connectivity returns.
4. **Transport-agnostic**: the exact same `.wv` file runs over `VirtualNetwork` (simulator), `BroadcastChannel` (zero-server multi-tab), a WebSocket relay, encrypted or not, or directly between browsers.

## Current Implementation Status

| Milestone | Scope | Status |
|---|---|---|
| **M0** | `@weave/crdt` (HLC, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList`, `WeaveDoc`, `VirtualNetwork`) + 1,000-scenario chaotic fuzzer | **Done** |
| **M1** | `@weave/compiler` (Lexer, Parser, Analyzer, CRDT inference, diagnostics `E000`–`W002`, JS codegen) + `@weave/runtime` (reactive DOM, `PresenceManager`, `BroadcastChannelTransport`) | **Done** |
| **M2** | `@weave/playground` split-screen web app (live editor, 2–3 clients, per-client Airplane Mode, latency/reordering, delta/schema/JS inspector, standalone real-tab mode) | **Done** |
| **M3** | IndexedDB offline persistence, `@weave/relay` WebSocket server + `WebSocketRelayTransport`, `@weave/cli` (`check`, `dev`, `build`), `slider`/`select`, scoped effect disposal, Playground `#code=` sharing | **Done (`v0.2.0`)** |
| **Since then** | Movable lists and `batch` (`v0.3.0`), drag and drop, modals and drawers (`v0.4.0`) | **Done** |
| **M4** | Collaborative `@text` (`v0.5.0`), encrypted rooms (`v0.6.0`), direct connections between browsers (`v0.7.0`), VS Code extension (`v0.8.0`), undo/redo, live reload and QR code in `weave dev` (`v0.9.0`) | **Done** |
| **Since then** | Reusable components, styles and themes (`v0.10.0`), games (`v0.11.0`) | **Done** |
| **M5** | WeaveBoard: infinite board and shapes (`v0.12.0`), handles and lasso (`v0.13.0`), keyboard shortcuts (`v0.14.0`), texts written together in each note (`v0.15.0`), then several files | **In progress** |
| **Robustness** | Nothing lost when a page is closed or a program changes, synchronization by differences, type checks, lasting identity, images (`v0.16.0`) | **Done** |
