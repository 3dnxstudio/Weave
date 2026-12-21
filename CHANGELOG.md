# Changelog

All notable changes to **Weave** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.16.1] - 2026-12-21

### Fixed
- WeaveBoard has its field to choose a name in the Playground too, as in `examples/board.wv`.

## [0.16.0] - 2026-12-21

### Added
- Mistakes found before the app runs: a misspelled field or method (`E004`, with the closest name), an operation with a list or an object (`E011`), and a wrong number of arguments for an action (`E008`). Two warnings: `n = n + 1` on a shared number, which loses concurrent changes (`W005`), and a write to a field that the items do not have (`W006`).
- `image("cat.png")` and `sprite(image: ...)` show the files that are next to the program. `weave build` puts them in the page, and `weave dev` reloads when they change (`E012` when one is missing).
- `me.user` and `p.user`: the same person each time the app is opened. `me.name` is kept from one page to the next, and can be changed: `input(bind: me.name)`.
- `network.otherVersion`, also shown by `status_bar()`: someone has another version of the program open.
- An error of the view or of an event says from which line of the program it comes.
- Tabs of the same browser go on together while the relay cannot be reached.
- Options of the relay: size and rate of messages, number of clients, allowed pages, and `authorize`.

### Changed
- **Synchronization by differences:** someone who joins receives the document once instead of once per peer, and someone who comes back only exchanges what has changed. With 2 000 shapes and 10 peers, joining takes 0.8 MB instead of 7.3 MB. Peers still running 0.15 are answered as before.
- What was deleted no longer stays forever: the content of an item is dropped after a day, and its mark after 90 days. Someone who comes back after a longer absence brings back what the others have deleted meanwhile.
- A program with one of the mistakes above no longer compiles.
- The items of a list of texts or numbers are the values themselves. They were objects with a `value` until now: `tag.value` is an error that says what to write.
- `weave dev` only accepts connections from the pages that it gives.
- `storageDebounceMs` is now `storageIntervalMs`, as it no longer waits for changes to stop.

### Fixed
- **Lost changes:** nothing was saved in the browser while changes kept coming, nor for a page closed or reloaded right after one.
- **Lost changes:** two tabs that could not reach each other erased what the other had saved.
- **Lost data:** renaming a shared variable or a field, or replacing `n += 1` with `n = n + 1`, erased what rooms held.
- An invalid message, or a too large one, stopped the relay and `weave dev`. So did a request for the address `//`.
- A client of the relay could take the identifier of another one, or make it look gone.
- A peer whose clock was years ahead carried away the ones of the whole room, and invalid data could stop a merge halfway.
- Lists of texts or numbers showed `[object Object]`, or did not follow their changes.
- An error in one expression of the view froze everything after it.
- A `viewport` without `bind:` went back to its start as soon as anything changed in the app.

## [0.15.0] - 2026-12-21

### Added
- `@text` on a field of a shared list or object: `notes.push({ body @text: "" })`. Several people can write in the same note, even offline, while others move it. Undo, encrypted rooms and saved rooms work as for the other texts.
- WeaveBoard, Team Board and Live Stickies use it for their notes.

### Changed
- Adding `@text` to a variable or a field keeps the text that rooms already hold. It started again from the initial value until now.

## [0.14.0] - 2026-12-20

### Added
- Keyboard shortcuts on the view: `on key("Delete", "Backspace") -> ...` or `on key("Mod+D") -> ...`, `Mod` being Ctrl, or Cmd on a Mac. They follow what is printed on the keys, and leave alone whoever is writing in a field.
- Initial values can be an operation between fixed values: `local delay = 60 * 1000`.
- WeaveBoard can be used with the keyboard: Delete, the arrows, Ctrl+A, Ctrl+D, Escape, and a letter for each tool.

### Changed
- An initial value that cannot be known before the app starts, such as `shared x = random(0, 1)`, is an error (`E010`). It was silently empty until now, so a program that contains one no longer compiles.

## [0.13.0] - 2026-12-20

### Added
- Selecting on a board: `on lasso(area)` on a `viewport`, the function `overlaps(a, b)`, and `frame(around:)`, which outlines items and resizes them together with `on resize(item, box)`.
- `arrow` and `line` can be attached to shapes with `from:` and `to:`, and follow them.
- `on drag` gives `e.dx` and `e.dy`, `on click` gives `e.shift`, and a `card` on a board takes `w:` and `h:`.
- Initial items can refer to each other: `column: columns[0].$id`. It was silently empty until now.
- WeaveBoard: several shapes can be selected, moved, resized and connected, and everyone sees what the others have selected.

### Changed
- A whole drag is undone at once, even with a pause in the middle.
- A drag is no longer followed by a click, and starts after 3 pixels, or 8 with a finger.
- A shape without any event lets the pointer through.
- Reading a shared list no longer copies it every time, which makes apps with long lists faster.

## [0.12.0] - 2026-12-20

### Added
- Boards: `viewport` shows an infinite board, moved and zoomed with the mouse, a trackpad or the fingers. It holds `rect`, `ellipse`, `line` and `arrow`, next to cards, texts and remote cursors.
- WeaveBoard, a collaborative whiteboard in `examples/board.wv` and in the Playground.
- VS Code extension: colors for the new components, and a `board` snippet.

### Changed
- An unknown component, such as `buton("Add")`, is an error (`E004`) with the closest name as a hint. It was shown as plain text until now, so a program that relied on it no longer compiles.

### Fixed
- `on drag` no longer follows the right and middle buttons of the mouse.

## [0.11.0] - 2026-12-20

### Added
- Games: `on tick(dt)` before each frame, `keys` held down, `stage` and `sprite`, and `sound("pickup")`.
- `me.isHost`: true for one peer of the room at a time, chosen without any server and replaced as soon as it leaves or hides its page.
- `let` and `for` in actions, and the functions `random`, `distance`, `clamp` and `round`.
- StarTag, a multiplayer game in `examples/startag.wv` and in the Playground. Its rules are shared data, that players can change while they play.
- `@keyframes` in `style` blocks.
- VS Code extension: colors for the new syntax, and a `game` snippet.

### Changed
- A newcomer sees the others at once, instead of up to 2 seconds later.
- Two peers no longer have the same color, as long as there are enough of them.

### Fixed
- A view showing the `presence` of its own peer did not follow it.

## [0.10.0] - 2026-12-20

### Added
- `component TaskCard(task, on open) { ... }`: pieces of view to use several times. They can write to the shared items they receive, and what they show follows the values given to them.
- `style { ... }`: CSS limited to the app, with classes given by `class:`, states, `@media`, and theme variables from which all the default colors derive. It cannot load anything nor reach the page around the app (`E009`).
- The Team Board example has shared columns to add, rename and reorder, a private search, notes and points for each task, and a dark theme.
- VS Code extension: colors for components and styles, and a snippet for each.

### Fixed
- The initial content of a shared list, as in `shared columns = [{ name: "To do" }]`, was silently ignored. It is now the same for everyone, without duplicates.

## [0.9.0] - 2026-12-20

### Added
- `undo()` and `redo()` in `.wv` programs, with Ctrl+Z and Ctrl+Y. They only take back what was done in this tab: the votes, edits and texts of others are kept. A deleted item comes back with what others did to it meanwhile.
- `@weave/crdt`: `UndoManager`, `ORList.restore()`, and `compactTombstones(olderThanMs)` to forget the items deleted long ago from long-lived rooms.
- The Team Board and Shared Notes examples have Undo and Redo buttons.
- `weave dev` reloads the open pages when the file is saved, on every device. What the app has stored is kept, and the page of a program that does not compile recovers by itself.
- `weave dev` prints a QR code to open the app on a phone, and proposes the Wi-Fi address before those of virtual machines.
- The packages are ready for npm, with a README, a license, and only their built files. They are not published.

### Changed
- Deleting a list item is no longer final in the sync format: `restored` tells that the deletion was undone. Peers still running v0.8.0 or earlier keep such an item hidden.

## [0.8.0] - 2026-12-20

### Added
- VS Code extension for `.wv` files: colors, errors and warnings as you type, tooltips showing how a shared variable or field is merged, and snippets. Build it with `npm run vscode`, then install `packages/vscode/build/weave.vsix`.
- `compile()` also returns `analysis`, with the declaration behind each name and the owner of each shared field.

## [0.7.0] - 2026-12-20

### Added
- Direct connections between browsers: with `weave build --relay <url> --p2p` or `weave dev --p2p`, edits and cursors no longer go through the relay, which puts the browsers in touch and remains the fallback. Peers already connected go on if the relay stops. `--ice` gives STUN servers to connect across networks.

## [0.6.0] - 2026-12-20

### Added
- Encrypted rooms: with a key in the link (`#key=...`), the relay forwards messages it cannot read, and does not even get the name of the room. `weave build --relay <url> --e2e` and `weave dev --e2e` give a key to every room opened without one.

### Changed
- An app built by `weave build` or `weave dev` shows an error in the page when it cannot start.

### Fixed
- Apps no longer make the browser ask for a missing `favicon.ico`.

## [0.5.0] - 2026-12-20

### Added
- `@text`: a `shared` text that several people can write at the same time, merged letter by letter (`shared notes @text = ""`). The caret and the selection stay on the same words when others write, and composed characters are not interrupted. The annotation used to be accepted without any effect.
- Shared Notes, an example using it (`examples/doc.wv`), also available in the Playground.

## [0.4.2] - 2026-12-20

### Fixed
- Holding a card near the edge of the screen scrolled the page at once. It now waits until the finger moves.

## [0.4.1] - 2026-12-20

### Fixed
- `modal` and `drawer` no longer try to take the focus in an embedded app that nobody has used yet, which browsers refuse.
- In the Playground, the apps could move down or up when the hint above them changed, so that a click landed next to its button.

## [0.4.0] - 2026-12-20

### Added
- Drag and drop of shared list items, with the mouse or a finger: `draggable: item` and `on drop(item, index)`. The index can be given to `move`, even from a filtered column.
- `modal` and `drawer`, closed with Escape, a click outside or their button.
- `tag` and `avatar`.
- `item.$id`, the identity of an item, to remember which one is open.
- Warning `W004` when something is draggable but nothing accepts it, or the opposite.
- Team Board: cards can be dragged between columns and opened in a drawer, and show who is viewing them.

### Changed
- A click on a button, or in a field, no longer counts as a click on the card around it.

### Fixed
- In Live Stickies, double-clicking a word to select it created a new note.

## [0.3.0] - 2026-12-20

### Added
- `list.move(item, index)` reorders a shared list. The item keeps its identity, so edits and votes made meanwhile by other peers are preserved. Peers running v0.2.1 or earlier ignore moves and keep the previous order.
- `batch { ... }` groups writes into a single update for the other peers.
- Team Board, a Kanban example (`examples/kanban.wv`), also available in the Playground.
- The Playground colors the source by scope (`shared`, `presence`, `local`) and underlines errors in it, draws the packets travelling between the clients, and guides visitors through the offline scenario. Its examples start with some content.

### Changed
- New look for the Playground, which is now usable on a phone, and for the default style of every app: buttons, fields, cards, badges and pointer-shaped cursors. The cursor of a peer who has not moved yet is hidden.
- `push`, `insert`, `move` and `remove` are refused (`E006`) on a filtered or computed copy of a shared list, or without all their arguments. These writes used to be lost or to fail at runtime.

### Fixed
- A field being edited no longer loses its focus when its item changes position.
- Cards of a `canvas` can be dragged on touch screens.

## [0.2.1] - 2026-12-20

### Added
- Diagnostic `E006` for assignments that cannot be synced (nested fields, list reordering, computed values, unresolved action parameters). These used to be dropped silently or to fail at runtime.
- Actions can mutate the fields of a shared list item received as a parameter (`action upvote(note) { note.votes += 1 }`).
- Warning `W003` when such an action is not used in the view yet. The program still compiles, so an action can be written before the button that calls it.

### Changed
- The online Playground now follows releases: it is deployed, with the tag and the GitHub release, when a merge into `main` brings a new version number. It used to be deployed on every push, even when the tests failed.

### Security
- A `.wv` program, including one opened from a Playground `#code=` link, could run arbitrary JavaScript. Four paths are closed: property access to `constructor` and `__proto__` (written or computed), component arguments such as `onclick:`, the DOM event exposed as `e.raw`, and loop variables named like a generated variable.
- Diagnostics `E007` (reserved names: `constructor`, `prototype`, and names starting with `__`) and `E008` (unsupported component arguments). Programs using them no longer compile.
- A `cursor` color can no longer load a remote URL.
- The Playground runs each program in a sandboxed iframe with an opaque origin and no network access, so a shared link cannot reach the page's URL, DOM or storage. Both pages have a Content Security Policy.

### Fixed
- `disabled: false`, `readonly: false` and `hidden: false` had the same effect as `true`, and `hidden: true` did not hide rows, columns, cards, headers or badges.
- An `input`, `textarea` or `select` placed directly in the app, a `col` or a `card` stretched to fill the available height.
- The Playground showed an empty client when a program failed while starting. It now displays the error.
- Cards on a `canvas` ignored their `x` and `y`, and dragging them reported positions relative to the window.
- In the Stickies example, the cursors of other peers were displayed too low.
- A lambda called directly (`(n -> n + 1)(2)`) compiled to the wrong expression.
- Parameters and loop variables named like a JavaScript reserved word produced invalid code.
- Writes to `shared` objects (`s.theme = "b"`, `s = { ... }`) were lost or threw. Fields now sync separately, with `+=`/`-=` on numeric fields inferred as PN-Counters.
- `=` on a `@counter` variable added the value instead of assigning it.
- `items = []` and `items = items.filter(...)` on a shared list threw at runtime.
- `+=` on `shared` text was dropped. It now concatenates.
- `+=`/`-=` on `presence` overwrote the value, and field writes on `presence` and `local` objects were not broadcast or re-rendered.
- The last presence update of a burst could wait for the next heartbeat (up to 2 s).
- Local writes were ignored after restoring a snapshot containing writes from a peer whose clock runs ahead.
- **List order keys no longer grow with every append:** sequential inserts now count instead of halving the remaining key space. After 2,000 pushes the longest key is 6 characters instead of about 400. Keys saved or sent by earlier versions remain valid.
- Inserting between two items whose order keys collide now lands right after them instead of possibly past later items.

## [0.2.0] - 2026-12-19

Completes **M3 (V1 Runtime, Offline Persistence, WebSocket Relay & Full CLI)** — all 6 tickets (`M3-A1`–`M3-B3`) implemented and verified across 37 automated tests.

### Added
- **`@weave/relay` (`M3-A1`):** Schema-blind WebSocket room relay (`createRelayServer`, `attachRelayToHttpServer`) routing `WireMessage` frames by `room`, unicasting `SYNC_RES` to `message.to`, and synthesizing `PRESENCE_BYE` automatically on socket disconnect.
- **`WebSocketRelayTransport` (`M3-A2`):** `SyncTransport` over standard WebSocket with exponential-backoff auto-reconnect (`400 ms` → `5 000 ms`) and optional `onStatusChange` hook integrated into `createApp` for automatic 1-RTT resync on reconnect.
- **Offline Local Persistence (`M3-A3`):** `StateStorage` abstraction with `IndexedDBStorage` (browser) and `MemoryStorage` (tests), debounced snapshot saves (`150 ms` default), commutative CRDT hydration on boot (`app.ready`), and clean flush on `destroy()`.
- **Full CLI (`M3-B1`):** File-based `weave check <file.wv>`, `weave build <file.wv> [--out dist/app.html] [--relay ws://...]` (self-contained single-file HTML bundled with esbuild), and `weave dev <file.wv> [--port 3000]` (HTTP + embedded WebSocket relay on the same port with LAN IP display for instant PC ↔ phone collaboration).
- **Playground Upgrades (`M3-B2`):** Live CRDT state preservation across code edits without wiping notes/votes, plus Unicode-safe `#code=<base64url>` shareable snippet links (`Share link` button).
- **Language & Runtime Ergonomics (`M3-B3`):** `slider(bind:, min:, max:, step:)` and `select(bind:, options:)` components with proper attribute-before-bind ordering, plus scoped reactive effect disposal (`app.createScope`) in `mountList` and `mountIf` preventing effect leaks.

## [0.1.0] - 2026-12-19

First public baseline completing milestones **M0 (CRDT Core)**, **M1 (Compiler & Runtime)**, and **M2 (Interactive Split-Screen Playground)**.

### Added
- **`@weave/crdt` (M0):** Pure ES2022 Hybrid Logical Clock (`HLC`, `ZERO_HLC`, `formatHLC`), `LWWRegister`, `PNCounter`, `CRDTMap`, `ORList` (Remove-Wins tombstones + base-62 fractional order keys), `WeaveDoc` (1-RTT bidirectional anti-entropy), `VirtualNetwork`, and a 1,000-scenario chaotic convergence fuzzer proving 100% convergence.
- **`@weave/compiler` (M1):** Pure ES2022 Lexer (with nested `"${...}"` string interpolation), recursive-descent Parser, static Analyzer with `computed` list provenance tracking, automatic CRDT schema inference, Rust/Elm-style diagnostics (`E000`–`E005`, `W001`–`W002`), and ES module JS code generator.
- **`@weave/runtime` (M1):** Reactive `createApp` engine, throttled ephemeral `PresenceManager` (30 Hz, heartbeat, TTL, `PRESENCE_BYE`), zero-server `BroadcastChannelTransport`, fine-grained DOM bindings with `$id`-keyed live `Proxy` list reconciliation, built-in `cursor` & `status_bar` components, drag & canvas events, and default CSS theme.
- **`@weave/playground` (M2):** Live split-screen browser Playground with sub-2 ms in-browser compilation, 2–3 synced clients (Alice/Bob/Charlie), per-client Airplane Mode, latency & packet reordering controls, 3-tab inspector (Deltas, Inferred CRDT Schema, Generated JS), standalone multi-tab mode (`BroadcastChannel`), and 4 interactive templates.
- **Examples & Documentation:** Runnable reference apps (`examples/ideas.wv`, `examples/groceries.wv`, `examples/stickies.wv`), full English specification & architecture docs (`docs/00-overview.md`–`docs/06-roadmap-and-scope.md`), two-developer M3 execution plan (`docs/07-dev-plan-m3.md`), CI workflow, and automated GitHub Pages deployment.

[Unreleased]: https://github.com/3dnxstudio/Weave/compare/v0.16.1...HEAD
[0.16.1]: https://github.com/3dnxstudio/Weave/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/3dnxstudio/Weave/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/3dnxstudio/Weave/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/3dnxstudio/Weave/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/3dnxstudio/Weave/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/3dnxstudio/Weave/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/3dnxstudio/Weave/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/3dnxstudio/Weave/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/3dnxstudio/Weave/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/3dnxstudio/Weave/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/3dnxstudio/Weave/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/3dnxstudio/Weave/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/3dnxstudio/Weave/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/3dnxstudio/Weave/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/3dnxstudio/Weave/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/3dnxstudio/Weave/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/3dnxstudio/Weave/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/3dnxstudio/Weave/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/3dnxstudio/Weave/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/3dnxstudio/Weave/releases/tag/v0.1.0
