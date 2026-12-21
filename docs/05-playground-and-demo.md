# 05 — Interactive Playground and 3-Minute Demo Script

The split-screen Playground (`packages/playground`) is already implemented and ships as a standalone web bundle of about **80 kB gzipped** (`npm run playground` for dev, `npm run build:playground` for static production output).

## 1. Playground Architecture

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  Weave                          [Try in real tabs ↗] [Share link] [GitHub]│
├──────────────────────────────────┬────────────────────────────────────────┤
│  Live Ideas | Team Board | ...   │  Now take Alice offline.               │
│  shared  presence  local         │  Latency [●---] [ ] Shuffle packets    │
│                                  │  [Add Charlie] [Start over]            │
│  app "Live Ideas"                │       ●∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿∿●             │
│  shared title = "..."            ├───────────────────┬────────────────────┤
│  shared notes = []               │  Alice            │  Bob               │
│  presence cursor = {x:0, y:0}    │      [Go offline] │       [Go offline] │
│  ...                             │  (the compiled    │  (the same app,    │
│  [Diagnostics]                   │   app)            │   synced)          │
├──────────────────────────────────┴───────────────────┴────────────────────┤
│  Packets | Sync types | Generated code                                    │
│  17:32:01.102  alice → bob   DELTA  DELTA [notes]                   192 B │
└───────────────────────────────────────────────────────────────────────────┘
```

### Implemented Features
1. **Live compilation:** typing in the editor recompiles in the browser via `@weave/compiler`, in a few milliseconds, and updates every client while keeping its data.
2. **Source colored by scope (`highlight.ts`):** names declared `shared`, `presence` or `local` keep their color wherever they are used, so the code shows what travels over the network. Code targeted by a diagnostic is underlined.
3. **Threads between the clients (`loom.ts`):** each client has a thread of its color, woven with the others. Packets travel along it at the simulated latency, and the thread of an offline client comes loose.
4. **Offline per client:** `Go offline` cuts a client off. `Reconnect` triggers the `SYNC_REQ`/`SYNC_RES` exchange, which only carries what differs.
5. **Guide (`guide.ts`):** one line above the clients suggests the next step of the offline scenario and follows what the visitor does.
6. **Network simulation:** latency (`0`–`2000 ms`), shuffled packets, and a third client.
7. **Inspector:** packet stream with sizes, inferred sync type of each variable, and generated JavaScript.
8. **Real tabs:** `Try in real tabs ↗` opens `?standalone=1`, synced over `BroadcastChannelTransport` between real browser tabs, without a server.

Examples start with some content (`seed` in `templates.ts`). The page writes it into a `WeaveDoc` of its own and hands the resulting state to the clients.

### Isolation of Programs
A shared link runs code written by someone else, so the Playground page compiles programs but never executes them. Their source is shown as escaped HTML (`escapeHtml` in `highlight.ts`, covered by `page.test.ts`):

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
   - Point at the colors of the source, then open **Sync types**: `title` is `lww`, `notes` is a shared list whose `votes` are a `pn-counter`, `cursor` is `presence` and `filter` is `local`.

3. **1:00 — Offline Crash Test (60 s — the "Mic Drop")**
   - Click **`Go offline`** next to Alice: the thread between Alice and Bob is cut.
   - While offline, Alice adds *"Airplane note"*, renames the title, and clicks **▲** (`+1`) on an existing idea.
   - Simultaneously, Bob adds *"From Bob"* and clicks **▲** (`+1`) on the **same idea**.
   - Ask the audience: *"In a typical REST app, whose write gets clobbered?"*
   - Click **`Reconnect`** → both notes coexist, the title converges identically, and the vote count cleanly sums to **`+2`**, with compact `SYNC_REQ` / `SYNC_RES` packets visible under **Packets**.

4. **2:00 — Compile-Time Distributed Safety (30 s)**
   - Open the **Caught errors** example.
   - Show the inline Rust/Elm-style diagnostics blocking compilation before execution (`E001` read-only `peers`, `E002` mixed `=` and `+=` on `score`, `W002` mutating `shared` in `on move`).

5. **2:30 — Live Bonus (30 s)**
   - Switch to *Stickies* (double-click the canvas, drag the notes, write in the same one from both sides), *Shared Notes* (write in the same text from both sides), or *Team Board* (drag a task to another column while someone votes on it), or click **Try in real tabs ↗** to sync across two real browser windows with zero server.
