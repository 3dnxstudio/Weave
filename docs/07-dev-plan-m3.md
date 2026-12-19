# 07 — M3 Development Plan (Completed in `v0.2.0`)

> **Status: All 6 tickets (`M3-A1`–`M3-B3`) are now implemented and verified in `v0.2.0` (`37/37` tests passing).** This document is kept as a reference for how Track A and Track B contracts fit together; upcoming M4 tickets (`@text` CRDT, WebRTC P2P, `#key=` E2E encryption, VS Code LSP) follow the exact same parallel track model.

---

## 1. Current Package Readiness Matrix

| Package | Status | What Already Works | What Remains for M3 |
|---|---|---|---|
| `@weave/crdt` | **Ready** | HLC, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList`, `WeaveDoc`, `VirtualNetwork`, 1,000-scenario fuzzer | Optional: `WeaveDoc.loadState()` helper if needed by IndexedDB hydration (already possible via `mergeState`) |
| `@weave/compiler` | **Ready** | Lexer, Parser, Analyzer, CRDT inference, `E000`–`W002`, JS codegen, `formatDiagnostic` | Minor M3 polish: `slider` / `select` components, optional `@persist` on `local` |
| `@weave/runtime` | **Core Ready** | `createApp`, `PresenceManager`, `BroadcastChannelTransport`, reactive DOM (`dom.ts`) | Add `WebSocketRelayTransport` (`M3-A2`) + `IndexedDBStorage` (`M3-A3`) |
| `@weave/playground` | **Ready** | Full split-screen UI, chaos simulator, 3-tab inspector, real-tab mode, 22.3 kB gzip bundle | Live state preservation across code edits + `#code=` URL sharing (`M3-B2`) |
| `@weave/relay` | **Stub** | Types & `describeRelay()` placeholder | Implement real schema-blind WebSocket room relay server (`M3-A1`) |
| `@weave/cli` | **Stub** | `checkSource()` helper only | Implement file-based `weave check`, `weave dev`, `weave build` (`M3-B1`) |

---

## 2. Onboarding in 60 Seconds

```bash
git clone https://github.com/3dnxstudio/Weave.git
cd Weave
npm install
npm test                  # Runs unit, integration, and 1,000-scenario CRDT fuzz tests
npm run typecheck         # Type-checks all 6 workspace packages
npm run playground        # Opens split-screen Playground at http://localhost:4173
```

---

## 3. Parallel Ticket Board (Track A vs Track B)

### Track A — Network Relay & Offline Persistence

#### `M3-A1` — Schema-Blind WebSocket Relay Server (`@weave/relay`)
- **Goal:** Build a lightweight (~60–100 LOC) WebSocket server that groups clients by `room` and relays `WireMessage` payloads without ever parsing or knowing app schemas.
- **Files:** `packages/relay/package.json` (add `ws` + `@types/ws`), `packages/relay/src/index.ts`, `packages/relay/src/server.ts`, `packages/relay/tests/relay.test.ts`.
- **Contract to export:**
  ```ts
  export interface RelayServer {
    readonly port: number;
    readonly url: string;
    close(): Promise<void>;
  }
  export function createRelayServer(config?: { port?: number; host?: string }): Promise<RelayServer>;
  ```
- **Protocol rules:**
  - Client connects to `ws://<host>:<port>?room=<room>&nodeId=<nodeId>` (or joins on first `WireMessage`).
  - Relay forwards every valid `WireMessage` to all *other* open sockets in the same `room` (and for `SYNC_RES`, only to `message.to`).
  - On socket close, relay synthesizes and broadcasts `{ type: "PRESENCE_BYE", room, from: nodeId }` so disconnected peers disappear immediately.
- **Done criteria:** Automated Vitest test spawns `createRelayServer({ port: 0 })`, connects two real WebSocket clients, verifies `DELTA`, `SYNC_REQ`/`SYNC_RES`, room isolation, and `PRESENCE_BYE` on close.

#### `M3-A2` — `WebSocketRelayTransport` (`@weave/runtime`)
- **Goal:** Implement `SyncTransport` over standard browser/Node `WebSocket` so any compiled `.wv` app can connect to `@weave/relay`.
- **Files:** `packages/runtime/src/transports.ts`, `packages/runtime/tests/ws-transport.test.ts`.
- **Contract to export:**
  ```ts
  export class WebSocketRelayTransport implements SyncTransport {
    constructor(url: string, options?: { reconnectMs?: number; onStatusChange?: (online: boolean) => void });
  }
  ```
- **Behavior:**
  - Connects to `${url}?room=${encodeURIComponent(room)}&nodeId=${encodeURIComponent(nodeId)}`.
  - Ignores `send()` silently while disconnected (CRDT state accumulates locally in `WeaveDoc`).
  - Auto-reconnects with capped exponential backoff (`500 ms` → `5 000 ms`) and triggers `onStatusChange(true)` so `createApp` automatically fires `requestSync()`.
- **Done criteria:** Integration test pairing `createRelayServer` (`M3-A1`) + two `createApp` instances using `WebSocketRelayTransport` passes end-to-end, including disconnect/reconnect convergence.

#### `M3-A3` — IndexedDB Offline Persistence (`@weave/runtime`)
- **Goal:** Persist `WeaveDoc` CRDT snapshots locally so reloading a page while completely offline restores the full app state instantly.
- **Files:** `packages/runtime/src/storage.ts`, `packages/runtime/src/app.ts`, `packages/runtime/src/types.ts`, `packages/runtime/tests/storage.test.ts`.
- **Contract to export:**
  ```ts
  export interface StateStorage {
    load(key: string): Promise<CRDTMapState | null>;
    save(key: string, state: CRDTMapState): Promise<void>;
    clear(key: string): Promise<void>;
  }
  export class IndexedDBStorage implements StateStorage { /* ... */ }
  export class MemoryStorage implements StateStorage { /* for tests */ }
  ```
- **Behavior:**
  - Add optional `storage?: StateStorage` to `CreateAppOptions`.
  - On startup, hydrate `doc.mergeState(saved)` using key `weave:${name}:${room}` (works seamlessly even if remote deltas arrive concurrently — CRDT merge is commutative!).
  - Persist `doc.state()` with a `150 ms` debounce on every `doc.subscribe` change.
- **Done criteria:** Unit tests using `MemoryStorage` verify hydration, debounced save, and offline reload + merge with newer remote state; `IndexedDBStorage` gracefully degrades to no-op in non-browser environments.

---

### Track B — CLI, Language Polish & Playground

#### `M3-B1` — Real File-Based CLI (`@weave/cli`)
- **Goal:** Turn `@weave/cli` into a real developer tool for `.wv` files.
- **Files:** `packages/cli/package.json` (add `@types/node` as devDep, `@weave/relay` for `dev`), `packages/cli/src/index.ts`, `packages/cli/src/commands/check.ts`, `packages/cli/src/commands/build.ts`, `packages/cli/src/commands/dev.ts`, `packages/cli/tests/cli.test.ts`.
- **Commands:**
  1. `weave check <file.wv>` — reads `<file.wv>` from disk, runs `compile(source)`, prints Rust-style diagnostics (`formatDiagnostics`) and inferred CRDT schema, exits `0` or `1`.
  2. `weave build <file.wv> [--out dist/index.html]` — compiles `.wv` and bundles a self-contained single-file HTML (or ES module + HTML shell) runnable in any browser.
  3. `weave dev <file.wv> [--port 3000]` — starts a local HTTP server + embedded `@weave/relay` WebSocket server, prints both `http://localhost:<port>` and the LAN IP (`http://192.168.x.x:<port>`) so a phone on the same Wi-Fi can join immediately, and auto-recompiles when `<file.wv>` changes on disk!
- **Done criteria:** `weave check examples/ideas.wv` exits `0` and prints inferred schema; `weave check` on an invalid `.wv` file exits `1` with formatted error; `weave build examples/ideas.wv` emits a working HTML artifact.

#### `M3-B2` — Playground Live State Preservation & Shareable URLs (`@weave/playground`)
- **Goal:** Make live-coding inside the Playground even smoother for demos and sharing.
- **Files:** `packages/playground/src/main.ts`, `packages/playground/tests/playground.test.ts`.
- **Behavior:**
  - When the user edits `.wv` code and recompiles cleanly (without clicking *Reset State*), snapshot Alice's `doc.state()` before unmounting and re-hydrate it via `mergeState()` into the newly mounted clients so existing demo notes/votes survive UI tweaks!
  - Add a **Share Link** button that encodes the current `.wv` source into the URL hash (`#code=<base64url>`) and auto-loads it when opening a shared link.
- **Done criteria:** Editing a button label in the Playground preserves existing notes; opening a `#code=...` URL loads that snippet directly.

#### `M3-B3` — Language & Runtime Ergonomics V0.2 (`@weave/compiler`, `@weave/runtime`)
- **Goal:** Round out missing UI primitives from the spec for richer demo apps.
- **Files:** `packages/runtime/src/dom.ts`, `packages/compiler/src/codegen.ts`, `packages/compiler/tests/compiler.test.ts`.
- **Scope:**
  - Add `slider(bind:, min:, max:)` and `select(bind:, options:)` components in `dom.ts` + `codegen.ts`.
  - Add `for` / `if` nested edge-case tests and verify `status_bar()` reflects real `WebSocketRelayTransport` online/offline transitions.
  - Ensure `mountList` cleans up child effects when an item is removed (preventing effect leaks on long sessions).
- **Done criteria:** New tests in `compiler.test.ts` and `runtime.test.ts` cover `slider`, `select`, and effect disposal on `notes.remove(note)`.

---

## 4. Recommended Day-1 Split for Two Developers

To start coding **right now with zero file overlap**:

| Developer | Start With | Next Ticket | Files Touched |
|---|---|---|---|
| **Dev 1 (Track A)** | `M3-A1` (`@weave/relay`) | `M3-A2` (`WebSocketRelayTransport`) → `M3-A3` (`IndexedDBStorage`) | `packages/relay/*`, `packages/runtime/src/transports.ts`, `packages/runtime/src/storage.ts` |
| **Dev 2 (Track B)** | `M3-B1` (`@weave/cli` `check` + `build`) | `M3-B2` (Playground live state + share link) → wire `M3-A1` into `weave dev` | `packages/cli/*`, `packages/playground/*` |

Once `M3-A1` and `M3-B1` merge to `main`, connecting `weave dev` to `createRelayServer` + `WebSocketRelayTransport` takes ~20 lines and unlocks the full **PC ↔ phone live multiplayer demo**!
