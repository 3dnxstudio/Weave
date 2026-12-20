# 05 — Interactive Playground and 3-Minute Demo Script

The split-screen Playground (`packages/playground`) is already implemented and ships as a standalone web bundle of about **32 kB gzipped** (`npm run playground` for dev, `npm run build:playground` for static production output).

## 1. Playground Architecture

```text
┌──────────────────────────────────┬────────────────────────────────────────┐
│  WEAVE EDITOR (.wv)              │  TOP BAR & NETWORK CHAOS               │
│  [Live Ideas] [Groceries]        │  Latency: [====●---] 150ms [x Reorder] │
│  [Stickies] [Errors Demo]        │  [+ Charlie] [Reset] [Real Tab ↗]      │
│                                  ├───────────────────┬────────────────────┤
│  app "Live Ideas"                │  ALICE            │  BOB               │
│  shared title = "..."            │  [● Online]       │  [● Online]        │
│  shared notes = []               │                   │                    │
│  presence cursor = {x:0, y:0}    │  (Live compiled   │  (Same app synced  │
│  ...                             │   app + Bob's     │   + Alice's live   │
│  [Inline Diagnostics Banner]     │   live cursor)    │   colored cursor)  │
├──────────────────────────────────┴───────────────────┴────────────────────┤
│  COLLAPSIBLE INSPECTOR                                                    │
│  [Network Deltas]  [Inferred CRDT Schema]  [Generated JS & Diagnostics]   │
│  17:32:01.102  alice → bob   DELTA  DELTA [notes]                   192 B │
└───────────────────────────────────────────────────────────────────────────┘
```

### Implemented Features
1. **Sub-2 ms Live Compilation:** typing in the left editor recompiles in-browser via `@weave/compiler` and updates all mounted clients.
2. **Per-Client Airplane Mode:** clicking `● Online` on Alice, Bob, or Charlie toggles that client into `✈ Airplane Mode (offline)` with a red frame highlight and pending op count. Toggling back online triggers bidirectional 1-RTT `SYNC_REQ`/`SYNC_RES` convergence.
3. **Network Chaos Controls:** adjustable latency (`0`–`2000 ms`) + optional packet reordering jitter + dynamic 3rd peer (`+ Charlie`).
4. **3-Tab Live Inspector:** real-time packet stream (with byte count and `Hide PRESENCE` filter), visual cards for the inferred CRDT schema, and full emitted JS + Rust/Elm diagnostics.
5. **Standalone Real-Tab Mode (`Real Tab ↗`):** opens `?standalone=1` in a real browser tab backed by `BroadcastChannelTransport` so you can sync across separate browser windows with zero server.

### Isolation of Programs
A shared link runs code written by someone else, so the Playground page compiles programs but never executes them:

- Each client runs in an iframe with `sandbox="allow-scripts"` (`public/frame.html`). Its origin is opaque: it cannot read the page's URL (including the `#...` fragment), DOM, cookies or storage.
- The two sides only share a `MessagePort` (`src/sandbox/`). The page keeps the real transport, and drops any message from a frame that is malformed or speaks for another client or room.
- `unsafe-eval` is only allowed inside the frame, whose Content Security Policy blocks every network request. The page's own policy stops the frame from navigating to another site.
- `frame.html` refuses to start without an opaque origin. Otherwise another site could open it directly and run code on the Playground's origin.

Never add `allow-same-origin` to the frame: it would cancel this isolation. The host must serve `frame.html` and `frame.js` next to `index.html`.

## 2. Scripted 3-Minute Live Demo

1. **0:00 — Instant Simplicity (30 s)**
   - Open `npm run playground` on the default *Live Ideas* template (~40 lines).
   - Move the pointer across Alice's frame: Alice's labeled cursor glides live inside Bob's frame.
   - Add an idea in Alice: it appears instantly in Bob.
   - *Takeaway: "Zero backend, zero WebSockets, zero `fetch`, zero Redux."*

2. **0:30 — The Three Levels of Reality (30 s)**
   - Type a word into Bob's *Filter locally* box: Bob's list filters privately (`local`) while Alice stays untouched.
   - Switch the bottom inspector to **Inferred CRDT Schema**: show `title → lww`, `notes → or-list` with `votes → pn-counter`, `cursor → presence (30 Hz)`, `filter → local (private)`.

3. **1:00 — Offline Crash Test (60 s — the "Mic Drop")**
   - Click **`● Online`** on Alice's header → Alice switches to **`✈ Airplane Mode (offline)`**.
   - While offline, Alice adds *"Airplane note"*, renames the title, and clicks **▲** (`+1`) on an existing idea.
   - Simultaneously, Bob adds *"From Bob"* and clicks **▲** (`+1`) on the **same idea**.
   - Ask the audience: *"In a typical REST app, whose write gets clobbered?"*
   - Reconnect Alice → both notes coexist, the title converges identically, and the vote count cleanly sums to **`+2`**, with compact `SYNC_REQ` / `SYNC_RES` packets visible in the delta log.

4. **2:00 — Compile-Time Distributed Safety (30 s)**
   - Click the **Errors Demo (`E001`/`E002`)** template button.
   - Show the inline Rust/Elm-style diagnostics blocking compilation before execution (`E001` read-only `peers`, `E002` mixed `=` and `+=` on `score`, `W002` mutating `shared` in `on move`).

5. **2:30 — Live Bonus (30 s)**
   - Switch to *Live Stickies* (double-click canvas + drag sticky notes across clients) or click **Real Tab ↗** to sync across two real browser windows with zero server.
