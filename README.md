# Weave (`.wv`)

> **A multiplayer-first, offline-first web programming language.**  
> Write your web app as if it were 100% local: the compiler infers the CRDTs, wires real-time presence, handles offline merges without conflict, and emits reactive DOM code, without a virtual DOM.

[![CI](https://github.com/3dnxstudio/Weave/actions/workflows/ci.yml/badge.svg)](https://github.com/3dnxstudio/Weave/actions/workflows/ci.yml)
[![Live Playground](https://img.shields.io/badge/Live%20Playground-Try%20in%20Browser-6366f1?logo=googlechrome&logoColor=white)](https://3dnxstudio.github.io/Weave/)
[![Release](https://img.shields.io/github/v/release/3dnxstudio/Weave?color=0ea5e9)](https://github.com/3dnxstudio/Weave/releases/latest)
[![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript Strict](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **Try it right now with zero install:** [**Open the Live Split-Screen Playground →**](https://3dnxstudio.github.io/Weave/)  
> Edit `.wv` code on the left, take Alice or Bob **offline** on the right, and watch their votes and edits merge when they reconnect.

---

## Why Weave?

Building a local counter on the Web takes 5 lines. Making it **real-time multiplayer and offline-capable** today requires 5 separate layers of plumbing: UI framework state, optimistic updates, HTTP/WebSockets, backend + database, and conflict resolution.

**Weave's thesis:** make a variable's network scope a **first-class language primitive** so the compiler can infer the right mathematical CRDT, catch distributed bugs at compile time, and generate all synchronization plumbing automatically.

```weave
app "Live Ideas" room "brainstorm-1"

shared title = "Product Brainstorm"
shared notes = []
presence cursor = { x: 0, y: 0 }
local draft = ""
local filter = ""

computed filteredNotes = notes.filter(n -> n.text.contains(filter))

action addNote() {
  if draft.trim() != "" {
    notes.push({ text: draft.trim(), votes: 0, author: me.name })
    draft = ""
  }
}

view on move(e) -> cursor = { x: e.x, y: e.y } {
  header {
    input(bind: title)
    badge("${peers.count + 1} online")
    status_bar()
  }

  row {
    input(bind: draft, placeholder: "Share an idea...", on enter: addNote)
    button("Add", on click: addNote)
  }

  input(bind: filter, placeholder: "Filter locally (private)...")

  for note in filteredNotes {
    card {
      text(note.text)
      badge("by ${note.author}")
      row {
        button("▲ ${note.votes}", on click: note.votes += 1)
        button("✕", on click: notes.remove(note))
      }
    }
  }

  for p in peers {
    cursor(x: p.cursor.x, y: p.cursor.y, color: p.color, label: p.name)
  }
}
```

**Zero `fetch`, zero WebSockets, zero database schema, zero `useEffect`.**  
If Alice and Bob both go into Airplane Mode and upvote the same idea (`+1` each), reconnecting cleanly converges to **`+2`** — never overwritten.

---

## Three Levels of Reality

| Keyword | Scope | Persistence | Typical Use |
|---|---|---|---|
| `local` | Current tab only | Local memory | Search filter, text draft, UI toggles |
| `shared` | Every peer in the room | Local + CRDT delta sync | Notes, votes, tasks, sticky positions |
| `presence` | Self write, others read-only via `peers` | Ephemeral (auto-cleaned on leave) | Cursors, avatars, typing indicators |

### Automatic CRDT Inference & Static Safety

The compiler inspects every write site for each `shared` variable (including list items reached through `computed` filters) and selects the right CRDT automatically:

| Usage Pattern | Inferred CRDT | Offline Guarantee |
|---|---|---|
| Assignment `=` | **LWW-Register** (HLC clock) | Deterministic winner even with skewed device clocks |
| Increments `+=` / `-=` | **PN-Counter** | Commutative & idempotent — never loses offline votes |
| `push` / `insert` / `move` / `remove` | **OR-List** (fractional base-62 order keys) | Concurrent inserts, moves & removes converge, and moving an item keeps concurrent edits |
| Text with `@text`, also in the items of a list | **RGA text** | Merges what several people write, letter by letter |
| Nested object `{ ... }` | **CRDT-Map** | Field-by-field merge (edit text + upvote concurrently) |
| Invalid distributed ops (`peers` write, mixed `=` & `+=`), misspelled fields and methods | **Diagnostics `E001`–`E012`, `W001`–`W006`** | Caught **at compile time** with Rust/Elm-style hints |

---

## Architecture

```mermaid
flowchart TB
    subgraph BUILD["Build: weave check, build, dev, or live in the Playground"]
        direction LR
        WV["app.wv"] --> COMPILER["@weave/compiler<br/>Lexer → Parser<br/>→ Analyzer → Type checks<br/>→ Codegen"]
        COMPILER --> MODULE["ES module<br/>+ CRDT schema"]
        COMPILER --> EDITOR["VS Code extension<br/>errors, tooltips"]
    end

    subgraph BROWSER["Browser of each peer"]
        direction LR
        UI["@weave/runtime<br/>Reactive DOM, dialogs,<br/>drag and drop"]
        UI <--> DOC["shared: WeaveDoc<br/>CRDTs of @weave/crdt"]
        UI <--> PRESENCE["presence<br/>cursors, up to 30 Hz"]
        DOC <--> STORAGE[("IndexedDB<br/>offline copy")]
        DOC <--> P2P["WebRTCTransport<br/>with --p2p"]
        PRESENCE <--> P2P
        P2P <--> E2E["EncryptedTransport<br/>with #key=..."]
        E2E <--> WS["WebSocketRelay-<br/>Transport"]
    end

    BUILD --> BROWSER
    BROWSER <-->|"WebSocket: everything,<br/>or only what puts peers in touch"| RELAY["@weave/relay<br/>forwards by room"]
    BROWSER <-.->|"WebRTC: edits and<br/>presence, directly"| OTHERS["Other peers"]
    RELAY <--> OTHERS
```

Every layer between `WeaveDoc` and the network implements the same `SyncTransport` interface, so each one can be added, removed or replaced: the Playground uses a simulated network instead, and separate tabs a `BroadcastChannel`, also when the relay cannot be reached. Details are in [docs/03](docs/03-crdt-and-sync-model.md#5-pluggable-transport-layer).

### Monorepo Layout

```text
Weave/
├── docs/                   # Consolidated specification, architecture, and roadmap
├── examples/               # Reference .wv apps (ideas, kanban, groceries, doc, stickies, board, startag)
├── e2e/                    # Tests playing the Playground and weave dev in a real browser
└── packages/
    ├── crdt/               # @weave/crdt — Pure ES2022 HLC, CRDT primitives, collaborative text, WeaveDoc
    ├── compiler/           # @weave/compiler — Pure ES2022 Lexer, Parser, Analyzer, Diagnostics, JS Codegen
    ├── runtime/            # @weave/runtime — Reactive DOM, presence, storage, transports (relay, encrypted, direct)
    ├── playground/         # @weave/playground — Split-screen live Playground + network chaos simulator
    ├── cli/                # @weave/cli — weave check / dev / build commands
    ├── vscode/             # VS Code extension — colors, live errors, CRDT tooltips, snippets
    └── relay/              # @weave/relay — Schema-blind WebSocket room relay
```

> **`@weave/crdt` and `@weave/compiler` are 100% environment-agnostic** (no `window`, `document`, or `fs`): the exact same compiler runs in the Node.js CLI and inside the browser Playground.

---

## Quickstart

Requires **Node.js ≥ 20** (`npm` included).

```bash
# 1. Install workspace dependencies
npm install

# 2. Type-check all packages
npm run typecheck

# 3. Run unit, integration, and 1,000-scenario CRDT convergence fuzz tests
npm test

# 4. Build TypeScript packages and the static Playground bundle
npm run build
npm run build:playground

# 5. Launch the interactive split-screen Playground (http://localhost:4173)
npm run playground

# 6. Or use the Weave CLI directly on any .wv file
npm run weave -- check examples/ideas.wv
npm run weave -- build examples/ideas.wv --out dist/ideas.html
npm run weave -- dev examples/ideas.wv --port 3000   # Reloads on save, with a QR code to open it on a phone
npm run weave -- build examples/ideas.wv --relay wss://relay.example.com --e2e   # The relay cannot read anything
npm run weave -- dev examples/ideas.wv --p2p         # Browsers talk directly, the relay puts them in touch

# 7. Get colors, live errors and CRDT tooltips in VS Code
npm run vscode
code --install-extension packages/vscode/build/weave.vsix
```

---

## Roadmap

- [x] **M0 — CRDT Core & Convergence Proof**: HLC, `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList` (base-62 order keys), `WeaveDoc` (1-RTT bidirectional anti-entropy), `VirtualNetwork`, and 1,000-scenario chaotic fuzzing (100% convergence)
- [x] **M1 — Compiler & Runtime v0**: Lexer (with `"${...}"` interpolation), Parser, CRDT inference through `computed` provenance, diagnostics `E001`–`E005` / `W001`–`W002`, ES module codegen, reactive DOM runtime with keyed `$id` Proxy reconciliation, `PresenceManager`, `BroadcastChannelTransport`, and `weave check`
- [x] **M2 — Interactive Split-Screen Playground**: Live `.wv` editor (< 2 ms compile), 2–3 synced clients (Alice/Bob/Charlie), per-client Airplane Mode, latency & packet reordering controls, live delta/schema/JS inspector, live state preservation across edits, `#code=` shareable URLs, and standalone real-tab mode (`BroadcastChannel`) — static bundle of about **80 kB gzipped**
- [x] **M3 — Full CLI, Offline Persistence & Cross-Device Relay**: Schema-blind `@weave/relay` WebSocket server, `WebSocketRelayTransport` with exponential reconnect, `IndexedDBStorage` offline persistence, `slider`/`select` components, scoped effect disposal, and `weave check` / `weave build` (single-file HTML) / `weave dev` (LAN-ready PC ↔ phone sync)
- [x] **v0.3.0 — Movable lists**: `move` and `batch` keep concurrent edits when items are reordered, *Team Board* Kanban example, Playground with scope colors, live packets and a guided offline scenario
- [x] **v0.4.0 — Drag and drop**: `draggable` and `on drop` with the mouse or a finger, `modal`, `drawer`, `tag` and `avatar`
- [x] **M4 — Collaborative text**: `@text` merges what several people write letter by letter, with carets that stay in place
- [x] **M4 — Encrypted rooms**: with `#key=...` in the link, the relay forwards messages it cannot read
- [x] **M4 — Direct connections**: with `--p2p`, browsers talk to each other without the relay, which remains the fallback
- [x] **M4 — VS Code extension**: colors, errors as you type, and tooltips showing how each shared value is merged
- [x] **M4 — Undo and redo**: `undo()` and `redo()` only take back what you did, never what others did
- [x] **M4 — Comfort of `weave dev`**: open pages reload when the file is saved, and a QR code opens the app on a phone
- [x] **Components and styles**: reusable `component`s that keep track of shared items, and `style` blocks with themes
- [x] **Games**: `on tick`, `keys`, `stage`, `sprite`, sounds, and a host chosen among the players without any server (`examples/startag.wv`)
- [x] **v0.16.0 — Robustness**: nothing lost when a page is closed or a program changes, synchronization by differences, type checks, a lasting identity (`me.user`), and `image`
- [ ] **M5 — WeaveBoard**: a collaborative whiteboard written in Weave (`examples/board.wv`). Done: an infinite board with zoom, shapes, arrows that follow them, lasso, handles, keyboard shortcuts and notes written together. To come: programs in several files, and the rest of the application
- [ ] **Later:** npm packages

---

## Documentation

| Document | Contents |
|---|---|
| [docs/README.md](docs/README.md) | Documentation index and reading order |
| [docs/00-overview.md](docs/00-overview.md) | Executive summary: thesis, core design, current status |
| [docs/01-motivation-and-prior-art.md](docs/01-motivation-and-prior-art.md) | The 5-layer tax of collaborative web apps & comparison with existing tools |
| [docs/02-language-spec.md](docs/02-language-spec.md) | Complete syntax, EBNF grammar, static rules `E000`–`E012` and `W001`–`W006`, and annotated examples |
| [docs/03-crdt-and-sync-model.md](docs/03-crdt-and-sync-model.md) | CRDT math, HLC, base-62 order keys, sync protocol by differences, transports & honest limits |
| [docs/04-compiler-and-runtime.md](docs/04-compiler-and-runtime.md) | Compiler pipeline, real generated JS output, diagnostics, and reactive DOM runtime |
| [docs/05-playground-and-demo.md](docs/05-playground-and-demo.md) | Split-screen Playground architecture and scripted 3-minute live demo |
| [docs/06-roadmap-and-scope.md](docs/06-roadmap-and-scope.md) | Scope triage (Core / V1 / V1+ / Out of Scope), milestones M0–M5, and risks |
| [docs/07-dev-plan-m3.md](docs/07-dev-plan-m3.md) | History: the plan of M3, completed in `v0.2.0` |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Two-developer parallel workflow (Track A / Track B) and coding conventions |
| [CHANGELOG.md](CHANGELOG.md) | Version history and release notes |

## License

[MIT](LICENSE) © 2026 3dnxstudio
