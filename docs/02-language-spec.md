# 02 — Weave Language Specification (`.wv`)

> **Design goal:** any web developer should read a `.wv` file and understand 90% of it immediately, while gaining distributed guarantees that plain HTML + JavaScript cannot express statically.

## 1. Program Structure

A `.wv` file describes a complete collaborative app in up to seven kinds of top-level sections (all optional except `view` for visual apps):

1. **`app`** — Application title and optional default room (`app "Live Ideas" room "brainstorm-1"`).
2. **State declarations** — `local`, `shared`, and `presence`.
3. **`computed`** — Pure, deterministic derived values automatically recomputed on state changes.
4. **`action`** — Named functions that mutate `local`, `shared`, or `presence` state.
5. **`component`** — Pieces of view to use several times.
6. **`view`** — Declarative UI tree with optional top-level event hooks (`on move(e) -> ...`).
7. **`style`** — Look of the app, in CSS.

## 2. State Scopes

| Keyword | Lifetime | Visibility | Persistence | Example |
|---|---|---|---|---|
| `local` | Current browser tab | Self only | Memory | `local filter = ""` |
| `shared` | Room / Session | All peers in room | Local + CRDT network sync | `shared notes = []` |
| `presence` | While connected | Self (write), remote via `peers` (read-only) | Ephemeral (never persisted) | `presence cursor = { x: 0, y: 0 }` |

### Built-in Read-Only Globals
- **`me`**: `{ id: string, user: string, name: string, color: string, online: boolean, isHost: boolean }` — current peer identity. `me.name` is the only part that a program can change (see [Who Is Who](#who-is-who)). `me.isHost` is true for one peer of the room at a time (see [Games](#8-games)).
- **`peers`**: reactive list of **remote** peers currently active in the room. Each peer `p` exposes `p.id`, `p.user`, `p.name`, `p.color`, plus every declared `presence` field (e.g., `p.cursor`).
- **`peers.count`**: number of connected remote peers.
- **`network`**: `{ online: boolean, latencyMs: number, pendingOps: number, otherVersion: boolean }`. `otherVersion` is true while someone has another version of the program open, with other shared variables or fields. `status_bar()` says it too.

### Who Is Who
```weave
shared votes = []
computed mine = votes.filter(v -> v.user == me.user)

view {
  input(bind: me.name, placeholder: "Your name")
  if mine.count == 0 { button("Vote", on click: votes.push({ user: me.user, name: me.name })) }
}
```

- **`me.user`** is the same person each time the app is opened in this browser, and in all its tabs. `me.id` is only this page.
- **`me.name`** is drawn at first (`Peer X3KD`), then kept once it is changed: `input(bind: me.name)`, or `me.name = "Ana"`. All the Weave apps of a site share it. `?name=Ana` in the address replaces it for this page only.
- **It is not a proof:** nothing prevents a modified app from pretending to be someone else. Two browsers of the same person are two users.

### Explicit CRDT Annotations (Optional)
When the compiler's automatic inference needs an explicit override, annotate a `shared` declaration:
- `@counter` — force a `PNCounter` (`shared score @counter = 0`).
- `@lww` — force a `LWWRegister` (`shared score @lww = 0`).
- `@text` — text that several people can edit at the same time, merged character by character (`shared notes @text = ""`). Without it, the last write of the whole text wins. It is the only one that can also be put on a field: `notes.push({ body @text: "" })`.
- `@unique` *(planned V1)* — observed-remove set semantics without duplicates.

### Assigning `shared` State

| Declaration | Assignment | Effect |
|---|---|---|
| `shared title = ""` | `title = "x"`, `title += "!"` | Overwrites the whole value (LWW). `+=` on text concatenates |
| `shared body @text = ""` | `body = "x"`, `body += "!"` | Changes only the part that differs, and keeps what others type elsewhere in the text |
| `shared n @counter = 0` | `n = 5` | Adds the difference with the value seen locally. Concurrent `+=` are kept, but two peers resetting the same counter offline both apply their difference |
| `shared s = { theme: "a", clicks: 0 }` | `s.theme = "b"`, `s.clicks += 1` | Syncs that field only. Fields must be declared in the initial value |
| | `s = { theme: "b" }` | Writes the given fields and leaves the others untouched |
| `shared items = [{ name: "To do" }]` | | Starts with these items, which are the same for everyone: they are never duplicated, even between peers who start offline. They can then be changed, moved and removed like any other |
| `shared items = []` | `items = []` | Removes the items seen locally. Items pushed concurrently by other peers survive |
| | `items = items.filter(i -> !i.done)` | Removes the items filtered out. Reordering this way is not supported, use `move` |

### Changing a Program that Already Has Rooms

A room keeps what it holds when the program changes, even if the new version does not use it any more:

- **Renaming or removing** a variable, or a field, hides what it held. It is still saved and sent with the rest, and comes back with its name. A new name starts from its initial value.
- **Counter or register:** the value goes on when `n += 1` becomes `n = n + 1`, or the opposite. The same is true when `@text` is added or removed.
- **Anything else**, such as a list that becomes a number, starts from its new initial value, and what it held is kept aside.
- **Two versions at the same time:** those who still have the former one open keep working on what both understand. After a change of kind, each side may miss what the other writes until everyone has the new version. Nothing of it is lost.

### Lists of Simple Values

```weave
shared tags = ["red", "blue"]
view { for tag in tags { text(tag) button("✕", on click: tags.remove(tag)) } }
```

A text or a number in a list has no identity: use it as it is, and `tags.contains("red")` or `tags.filter(t -> t != "red")` work as expected. `remove` and `move` take the first item with this value. For items that can be the same, or that have to be changed, use objects.

### Writing to a `shared` List

| Call | Effect |
|---|---|
| `items.push(item)` | Adds an item at the end |
| `items.insert(index, item)` | Adds an item at `index` |
| `items.move(item, index)` | Moves an item so that it ends up at `index`, clamped to the list. Edits and votes made on it by others meanwhile are kept, which removing and pushing it again would lose. When two peers move the same item, the latest move wins |
| `items.remove(item)` | Removes an item. A removal wins over concurrent edits and moves, and only `undo()` brings the item back |

Initial items can refer to each other, or to those of another list, with a fixed position: `shared tasks = [{ name: "Poster", column: columns[0].$id }]`. Their identity is the same for everyone.

Call them on the list itself: on a filtered or computed copy, the write would be lost (`E006`). `index` is a position in the whole list, not in a filtered view of it.

Each item has an identity, `item.$id`, which never changes and can only be read. Use it to remember an item, for example the one being edited: `openId = task.$id`, then `for task in tasks.filter(t -> t.$id == openId) { ... }`.

### Writing Together with `@text`
```weave
shared plan @text = ""
shared notes = []

action add(x, y) {
  notes.push({ x: x, y: y, body @text: "" })
}
```

An `input` or a `textarea` bound to a `@text` variable, or to a `@text` field such as `note.body`, sends each edit, not the whole text. The caret and the selection stay on the same words when others write around them, and a character being composed (accents, Japanese, phone keyboards) is not interrupted.

- **On a field**, write it once, where the field first appears: in an initial item, in an item given to `push` or `insert`, or in the initial value of a shared object (`shared page = { title: "", body @text: "" }`). It then applies to this field in all the items of the list. Anywhere else, it would have no effect and is refused (`E006`).
- **Moved or deleted items:** moving an item while others write in it loses nothing. Deleting it wins, and `undo()` brings it back with what they wrote meanwhile.
- **Adding `@text` later** keeps the texts that rooms already hold. Everyone has to open the new version of the app: one that is still open on the former version no longer receives what is written in these texts.

### Grouping Writes with `batch`
The writes of a `batch` block reach the other peers as a single update, so nobody sees an intermediate state:

```weave
action send(task, status) {
  batch {
    task.status = status
    tasks.move(task, 0)
  }
}
```

It is not a transaction: concurrent writes by other peers still merge field by field, and writes made before a runtime error are kept.

### Undoing with `undo()` and `redo()`
Both are built in, and only concern the `shared` writes made in this tab:

```weave
button("Undo", on click: undo())
button("Redo", on click: redo())
```

- **Never what others did:** undoing a vote keeps the votes of others, and a value that someone has overwritten since is left alone. `undo()` then takes back the step before.
- **One click, one step:** everything that an event handler writes is undone together. So is a whole drag, however long it lasts, and what is typed without a pause of half a second.
- **Deleted items** come back where they were, with the edits and votes they got meanwhile, unless someone else has deleted them too.
- **Added items** disappear for everyone, with what others wrote in them. `redo()` brings all of it back.
- **Keyboard:** an app that uses `undo()` or `redo()` also gets Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y (Cmd on a Mac). While someone types in a field that is not bound to a `@text`, the browser handles these keys itself.
- `local` and `presence` state is not concerned. The last 100 steps are kept, until the page is closed.
- They are instructions: use them alone, in an action or an event handler (`E003` elsewhere). A program can still declare its own `undo` or `redo`, which then replaces the built-in one.

### Keyboard Shortcuts
```weave
view
  on key("Delete", "Backspace") -> removeChosen()
  on key("Mod+D") -> duplicate()
  on key("R") -> add("rect")
{ ... }
```

- **Keys:** a letter, a digit, a sign such as `"+"` or `"?"`, or `Enter`, `Escape`, `Delete`, `Backspace`, `Space`, `Up`, `Down`, `Left`, `Right`, `Home`, `End`, `PageUp`, `PageDown`. `Mod` is Ctrl, or Cmd on a Mac, and `Shift` can be added to a letter or to a named key.
- **What is printed on the key counts**, so `"A"` is the key that shows an A on any keyboard. For a game, `keys` follows the place of the keys instead (see [Games](#8-games)).
- **Nothing runs** while someone writes in a field, or while a `modal` or a `drawer` is open. A button keeps Enter and Space, and a slider keeps the arrows.
- **Held down**, an arrow goes on. Any other key runs once.
- **Left to the browser (`E008`):** `Tab`, and with `Mod` what copies, pastes, searches, zooms, prints, reloads or handles tabs. `Mod+Z`, `Mod+Shift+Z` and `Mod+Y` come with `undo()` and `redo()`.

### Names and Loops in Actions
```weave
action collect() {
  let reach = 28
  for star in stars.filter(s -> s.shown) {
    if distance(player, star) < reach { star.shown = false; score += 1 }
  }
}
```

- **`let`** names a value until the end of its block. It cannot be assigned again, nor have the name of a parameter or of another `let` around it.
- **`for`** repeats for each item of a list, read once at the start: the block may change the list.
- Both follow the items of shared lists, so their fields can be written to: `let next = stars.find(s -> !s.shown)`, then `next.x = 10`.
- **Functions:** `random(min, max)`, `distance(a, b)` between two things with `x` and `y`, `clamp(value, min, max)`, `round(value)`, and `overlaps(a, b)`, true when two things with `x`, `y`, `w` and `h` touch each other. A program that declares one of these names uses its own.

Actions can mutate the fields of a parameter when every call passes an item of the same shared list: `action upvote(note) { note.votes += 1 }`. Until the view uses the action, its list is unknown: the program still compiles, with a `W003` warning.

## 3. Compile-Time Diagnostics (`E000`–`E012`, `W001`–`W006`)

All diagnostics below are implemented in `packages/compiler/src/analyzer.ts`, `infer-schema.ts`, `check-types.ts`, `parser.ts`, `security.ts` and `style.ts`, formatted with source excerpts and hints by `packages/compiler/src/diagnostics.ts`:

| Code | Severity | Rule | Forbidden Example | Compiler Message Summary |
|---|---|---|---|---|
| `E000` | Error | Lexical or syntax error | Unterminated `"string`, unexpected token | Pinpoints exact line/column and expected token |
| `E001` | Error | `peers`, `me` (except `me.name`), and `network` are read-only | `p.cursor.x = 0` inside `for p in peers` | Cannot mutate read-only peer/built-in state |
| `E002` | Error | Mixed CRDT mutation operators without annotation | `shared n = 0` mutated with both `n += 1` and `n = 0` | Conflicting CRDT inference (`@counter` vs `@lww`) |
| `E003` | Error | Direct state mutation inside `view` | `view { count += 1 }`, `text(undo())`, `text(sound("end"))` | Mutations are only allowed inside `action`, `on`, or `bind:` |
| `E004` | Error | Unknown identifier, component, field or method, or duplicate declaration | `text(missingVar)`, `buton("Add")`, `note.titel`, `notes.fliter(...)` | Not found, with the closest name if it looks like a typing mistake. Fields are those that the program gives to the items or to the object |
| `E005` | Error | Non-deterministic call in `computed` | `computed r = random()` | `computed` expressions must be pure (`random`, `now`, `uid` forbidden) |
| `E006` | Error | Assignment that cannot be synced | `settings.pos.x = 1`, `notes = notes.sort()` | Nested fields, sorted lists, list writes on a filtered copy, a parameter that is not always an item of one shared list, or a misplaced `@text` |
| `E007` | Error | Name giving access to JavaScript internals | `"".constructor`, `{ __proto__: x }` | `constructor`, `prototype` and names starting with `__` are reserved |
| `E008` | Error | Argument or event a component does not support | `text("x", onclick: "...")`, `modal` without `on close:`, `TaskCard()` without its task, `add(1)` for `action add(a, b)` | Only the arguments and events listed in section 5, or declared by the component or the action, are accepted |
| `E009` | Error | Style that could leave its app or load something | `style { card { background: url(...) } }`, `body { ... }` | Only components, `.classes`, states, `@media`, `@keyframes` and a list of functions are available |
| `E010` | Error | Initial value that is only known once the app runs | `shared x = random(0, 1)`, `local name = me.name` | Operations between fixed values are fine: `60 * 1000`. For the rest, set the variable in an action or an event |
| `E011` | Error | Operation with a list or an object | `total = notes + 1` | Use `.count`, or one of its fields |
| `E012` | Error | Image that is not a file of the program | `image("https://...")`, `image("missing.png")` | Put the file next to the program. `weave check` looks for it, the Playground and VS Code cannot |
| `W001` | Warning | Unused `shared` variable | `shared ghost = 0` never read | Variable is synced over the network but never read |
| `W002` | Warning | High-frequency `shared` mutation in `on move` | `view on move(e) -> sharedPos = ...` | `on move` fires at 60 Hz; use `presence` instead of `shared` |
| `W003` | Warning | Component, or action that mutates a parameter, not used in the view | `action up(note) { note.votes += 1 }` without `up(note)` in the view | The shared list behind a parameter is unknown until it is called |
| `W004` | Warning | `draggable:` without any `on drop`, or the opposite | `card(draggable: task)` alone | Items could be dragged but not dropped, or nothing could be dropped |
| `W005` | Warning | Shared count written with `=` | `n = n + 1` | Two concurrent changes only count for one: use `n += 1`, or `@lww` if the last one must win |
| `W006` | Warning | Write to a field that the items are not given | `note.titel = "x"` | Probably a typing mistake. Otherwise, give it to the items with its initial value |

The compiler only speaks about types when it is sure. What it cannot follow, such as an item that comes from a variable, is accepted as it is.

## 4. Grammar (EBNF — Implemented V0)

```ebnf
Program       = AppDecl? (StateDecl | ComputedDecl | ActionDecl | ComponentDecl | Style)* ViewDecl? ;

AppDecl       = "app" STRING ("room" STRING)? ;

StateDecl     = ("local" | "shared" | "presence") IDENT Annotation? "=" Expr ";"? ;
Annotation    = "@" ("counter" | "lww" | "text" | "unique") ;

ComputedDecl  = "computed" IDENT "=" Expr ";"? ;

ActionDecl    = "action" IDENT "(" ParamList? ")" StmtBlock ;
ParamList     = IDENT ("," IDENT)* ;

ComponentDecl = "component" IDENT ("(" (Param ("," Param)*)? ")")? ViewBlock ;
Param         = IDENT | "on" IDENT ;

Style         = "style" "{" CSS "}" ;

StmtBlock     = "{" (Stmt ";"?)* "}" ;
Stmt          = LetStmt | IfStmt | ForStmt | BatchStmt | AssignStmt | ExprStmt ;
LetStmt       = "let" IDENT "=" Expr ;
ForStmt       = "for" IDENT "in" Expr StmtBlock ;
IfStmt        = "if" Expr StmtBlock ("else" (IfStmt | StmtBlock))? ;
BatchStmt     = "batch" StmtBlock ;
AssignStmt    = Expr ("=" | "+=" | "-=") Expr ;

ViewDecl      = "view" ViewHook* ViewBlock ;
ViewHook      = "on" (IDENT ("(" IDENT ")")? | "key" "(" STRING ("," STRING)* ")") "->" (StmtBlock | Stmt) ;
ViewBlock     = "{" ViewNode* "}" ;
ViewNode      = ForNode | IfNode | ElementNode ;
ForNode       = "for" IDENT "in" Expr ViewBlock ;
IfNode        = "if" Expr ViewBlock ("else" (IfNode | ViewBlock))? ;
ElementNode   = IDENT ("(" ArgList? ")")? ViewBlock? ;

ArgList       = ElementArg ("," ElementArg)* ;
ElementArg    = "on" IDENT ("(" IDENT ("," IDENT)* ")")? ":" (StmtBlock | Stmt)
              | IDENT ":" Expr
              | Expr ;

Expr          = Lambda | OrExpr ;
Lambda        = IDENT "->" Expr ;
(* Precedence: ||, &&, == !=, < <= > >=, + -, * /, unary ! -,
   postfix .prop / .$id / [idx] / (args), literals, [...],
   { k: v } or { k @text: v },
   and interpolated strings "Hello ${me.name}" *)
```

## 5. Built-in UI Components (V0)

Every compiled app ships with a clean default stylesheet (`injectDefaultStyles()`):

- **Layout:** `header`, `main`, `section`, `row`, `col`, `grid`, `card`, `canvas`, `viewport`, `divider`, `spacer`, `empty`
- **Display:** `title`, `text`, `image("cat.png", w: 200, label: "A cat")` (see [Images](#images)), `badge`, `tag("High", color: "#e5484d")` (tinted label), `avatar(p.name, color: p.color)` (initials, with the full name as a tooltip)
- **Overlays:** `modal` and `drawer` (slides in from the right)
- **Inputs & Interactions:** `button`, `input` (supports `bind:`, `placeholder:`, `on enter:`), `textarea` (`bind:`), `checkbox` (`bind:`)
- **Events:** `on click`, `on dblclick(e)`, `on enter`, `on move(e)`, `on drag(e)` (with element-relative `e.x`, `e.y`; the DOM event itself is not exposed). `on drag` also gives `e.dx` and `e.dy`, the distance since the last time, and `on click` gives `e.shift`, `on drop(item, index)`, `on close` (overlays). A click on a button or in a field of a card does not count as a click on the card
- **Arguments:** `bind`, `class`, `draggable`, `open` (overlays), `placeholder`, `options`, `min`, `max`, `step`, `x`, `y`, `color`, `label`, `title`, `disabled`, `readonly`, `hidden`, `maxlength`, `rows`, `cols`, `role`. Any other name is an `E008` error. `disabled`, `readonly` and `hidden` apply while their value is truthy.
- **Collaborative Primitives:**
  - `cursor(x:, y:, color:, label:)` — smoothly transformed remote cursor with colored name pill.
  - `stage(w:, h:)` and `sprite(x:, y:, size:, color:, shape:, label:)` — see [Games](#8-games).
  - `viewport(bind:)`, `rect`, `ellipse`, `line`, `arrow` and `frame` — see [Boards](#9-boards).
  - `status_bar()` — live Online/Offline indicator with peer count and pending offline operation counter.

### Images
```weave
shared cards = [{ picture: "cards/king.svg" }, { picture: "cards/queen.svg" }]
view {
  image("logo.png", w: 120, label: "Our logo")
  for card in cards { image(card.picture, w: 80, h: 120, draggable: card) }
}
```

- **Files of the program:** the name is the one of a file in its folder, or in a folder below. `weave build` and `weave dev` put it in the page, which stays a single file. A missing file is an error (`E012`), and so is one above 5 MB. Formats: PNG, JPEG, GIF, WebP, AVIF and SVG.
- **Any name written in the program** can be shown, wherever it is: in a list, a variable or a condition. A name that comes from elsewhere shows an empty frame.
- **No address:** `image("https://...")` is refused. The browsers of all the users would call this site.
- **Arguments:** `w` and `h` in pixels, `x` and `y` in a `canvas` or a `viewport`, `label` for those who cannot see it, `class`, `draggable`, and the events of a card. In a `stage`, use `sprite(x:, y:, size:, image: "ship.png")`.
- **In the Playground**, which has no files, images are empty frames.

### Drag and Drop
`draggable: item` lets the user drag a component showing an item of a shared list, and `on drop(item, index)` makes another one accept it:

```weave
col(on drop(task, index): send(task, "done", index)) {
  for task in tasks.filter(t -> t.status == "done") {
    card(draggable: task) { text(task.name) }
  }
}
```

- `index` is the one to give to `move`. It is a position in the whole list, computed from the neighbors of the drop point, so it is also right when the component only shows a part of the list.
- A line shows where the item will land. Dropping it where it was does nothing, and Escape cancels.
- With the mouse, the drag starts when the pointer moves. With a finger, it starts after a short press, so that a quick move still scrolls the page. The page scrolls by itself near its edges.
- A drag does not start from a button or a field.
- It is not available from the keyboard: offer another way to move items, such as the column buttons in the drawer of `examples/kanban.wv`.

### Modals and Drawers
```weave
modal(open: editing, title: "Rename", on close: editing = false) {
  input(bind: title)
}
```

`open:` and `on close:` are both required. `on close` runs on Escape, on a click outside, or with the close button, and the overlay stays open until `open:` becomes false. Its content only exists while it is open. Keeping `open:` in a `local` variable opens it for this user only.

## 6. Custom Components

A `component` is a piece of view with parameters. Its name starts with a capital letter:

```weave
component TaskCard(task, color, on open) {
  card(color: color, on click: open()) {
    text(task.name)
    button("▲ ${task.votes}", on click: task.votes += 1)
  }
}

view {
  for task in tasks { TaskCard(task, color: "#f59e0b", on open: selected = task.$id) }
}
```

- **Calling it:** unnamed arguments in order, then named ones. All are required, except events.
- **Values are followed:** when an argument changes, what shows it is updated. The component is not created again.
- **Shared items:** a parameter that always receives items of the same shared list can be written to, as above. The compiler follows items through any number of components and actions (`E006` otherwise). `peers` and its members can be given too, and stay read-only.
- **Events:** `on open` in the declaration is called like a function, `open()`, possibly with values: `on pick(text): picked = text` receives what `pick("a")` gives.
- **Limits:** a component has no state of its own, does not accept a block, and cannot `bind:` a plain variable it receives. Keep such state in `local` variables.

## 7. Styles

A `style` block is CSS, limited to the app:

```weave
style {
  app { --accent: #e5484d; }
  .late { border-color: var(--accent); }
  card.late button:hover { background: #fdeceb; }
  @media (min-width: 760px) { .board { display: flex; overflow-x: auto; } }
}
```

- **Selectors** are built-in components (`card`), classes (`.late`), and states (`:hover`, `:focus`, `:focus-visible`, `:focus-within`, `:active`, `:disabled`, `:checked`, `::placeholder`, `::backdrop`), separated by spaces. Custom components have no selector of their own: give a class to what they contain.
- **Classes** are given with `class:`, as in `card(class: task.isLate && "late")`. A false condition gives none, and several are separated by spaces.
- **Animations:** `@keyframes beat { from { scale: 0.9; } to { scale: 1.1; } }`, then `animation: beat 1s infinite`. On a `sprite`, use `scale`, `rotate` and `translate` rather than `transform`, which gives its position.
- **Theme:** every color of the default style derives from four variables of `app`: `--paper` (background of the app), `--surface` (cards, fields, buttons), `--ink` (text) and `--accent`. Changing them inside `@media (prefers-color-scheme: dark)` is enough for a dark theme, as in `examples/kanban.wv`. `--line`, `--edge`, `--hover`, `--soft` and `--dim` derive from them, and can be used too.
- **Safety:** a program may come from a share link. A style cannot load anything (`url()`, `@import`, fonts), reach what is around the app, or run code (`E009`).

## 8. Games

```weave
presence at = { x: 300, y: 200 }

action step(dt) {
  at = { x: clamp(at.x + keys.x * 220 * dt, 0, 600), y: clamp(at.y + keys.y * 220 * dt, 0, 400) }
}

view on tick(dt) -> step(dt) {
  stage(w: 600, h: 400) {
    for p in peers { sprite(x: p.at.x, y: p.at.y, color: p.color, label: p.name) }
    sprite(x: at.x, y: at.y, color: me.color, label: "You")
  }
}
```

- **`on tick(dt)`**, on the view, runs before each frame. `dt` is the time since the last one in seconds, at most 0.05, so nothing jumps after a pause. Everything it writes is a single update. It stops while the page is hidden.
- **`keys`** tells which keys are held: `keys.left`, `right`, `up`, `down` and `space`, with the arrows or WASD. Keys are found by their position, so WASD is ZQSD on a French keyboard. `keys.x` and `keys.y` give a direction, no faster in diagonal. Typing in a field does not count.
- **`stage(w:, h:)`** is a scene with its own units, shown as large as the page allows. `on move(e)` and `on click(e)` give positions in these units, with the mouse or a finger.
- **`sprite`** shows something on it. `x` and `y` are its center, `shape` is `"circle"`, `"square"` or `"star"`, and `class:` gives it a style. What moves at each frame is shown as is, and what comes from others, less often, glides.
- **`sound("pickup")`** plays a sound on this device: `"pickup"`, `"start"` or `"end"`. Like `undo()`, it is an instruction. Browsers stay silent until the user has clicked or pressed a key.

### Settings as Data
What is worth tuning is better kept as shared data than written in the code:

```weave
shared rules = { speed: 220, reach: 28 }

slider(bind: rules.speed, min: 80, max: 500)
```

Everyone then plays with the same values, which anyone can change during the game, and which the room remembers. `examples/startag.wv` has a panel for them. Two things to know: whoever is in the room can change them, so they do not prevent cheating, and a room where a value was changed keeps it, even if the program starts with another one later.

### Who Decides: `me.isHost`
Some things must be done by a single player, such as counting the time or placing a star. `if me.isHost { ... }` is true for exactly one of the peers that see each other, without any server. Another one takes over as soon as the host leaves, or hides its page.

- **Cut in two groups**, each group has its own host until they meet again. Write what the host decides so that this does no harm: last-write-wins values such as a time left, rather than counters.
- **A newcomer** waits for one second before being the host, to find out who is there.
- **Each player owns its position** (`presence`), and points are counters that only go up. `examples/startag.wv` never sets the score back to zero: a new game remembers where it started, so two players starting it together do no harm.

## 9. Boards

```weave
shared shapes = []
presence cursor = { x: 0, y: 0 }
local camera = { x: 0, y: 0, zoom: 1 }

view {
  viewport(bind: camera,
           on move(e): cursor = { x: e.x, y: e.y },
           on dblclick(e): shapes.push({ x: e.x, y: e.y, w: 120, h: 80 })) {
    for s in shapes {
      rect(x: s.x, y: s.y, w: s.w, h: s.h, color: "#ffd97a", on drag(e): { s.x = e.x; s.y = e.y })
    }
    for p in peers { cursor(x: p.cursor.x, y: p.cursor.y, color: p.color, label: p.name) }
  }
}
```

- **`viewport`** is a window on a board without edges. `camera` is the point of the board shown at its center, with a zoom from 0.1 to 8. The program can read and change it, as in `camera.zoom = 2`. Without `bind:`, the viewport keeps it for itself. A `local` camera gives each one their own view, and a `presence` one lets the others follow it. A `shared` one is refused (`E008`), as everyone would move it at the same time.
- **Moving around:** drag the background, or anything with the middle button or the space bar held. Two fingers on a trackpad move the board as well. The wheel, and two fingers getting closer or further apart, zoom on what is under them.
- **Positions:** everything on the board is placed in its own units, and so are the positions given by `on move`, `on click`, `on dblclick` and `on drag` inside it. One unit is one pixel when the zoom is 1.
- **`rect` and `ellipse`** take `x:`, `y:`, `w:`, `h:`, `color:`, `border:` (color of the outline), `thickness:` (of the outline), `opacity:` and `label:`. A negative size draws towards the left or the top.
- **`line` and `arrow`** take `x1:`, `y1:`, `x2:`, `y2:`, `color:`, `thickness:` and `opacity:`. They react a little around them, so that a thin one is easy to point at. `on drag(e)` gives the new place of their start.
- **Attached to shapes:** with `from: a` or `to: b`, an end is held by the closest side of that shape and follows it. When the shape is missing, for instance because someone has deleted it, the coordinates are used instead.
- **Next to them**, a board holds `card`, which then also takes `w:` and `h:`, `text`, and `cursor`, which keeps its size on the screen. What comes last is in front: `shapes.move(shape, shapes.count)` brings a shape forward.
- **A shape without any event** lets the pointer through: what is under it still reacts.
- **Number of shapes:** each one is an element of the page. `examples/board.wv` stays smooth with 250 of them. Thousands would need another renderer.

### Selecting, Moving and Resizing
What is selected is ordinary data: a list of identities, in `presence` so that the others see it.

```weave
shared shapes = []
presence selection = []
computed chosen = shapes.filter(s -> selection.contains(s.$id))

action drag(dx, dy) {
  batch {
    for s in chosen { s.x = s.x + dx; s.y = s.y + dy }
  }
}

view {
  viewport(on click: selection = [],
           on lasso(area): if area { selection = shapes.filter(s -> overlaps(s, area)).map(s -> s.$id) }) {
    for s in shapes {
      rect(x: s.x, y: s.y, w: s.w, h: s.h, on click: selection = [s.$id], on drag(e): drag(e.dx, e.dy))
    }
    for p in peers {
      frame(around: shapes.filter(s -> p.selection.contains(s.$id)), color: p.color, label: p.name)
    }
    frame(around: chosen, on resize(shape, box): { shape.x = box.x; shape.y = box.y; shape.w = box.w; shape.h = box.h })
  }
}
```

- **`on lasso(area)`**, on a `viewport`, runs while the user draws an area on the empty board, then once with `null`. The mouse then no longer moves the board from there: the middle button and the space bar still do. A finger moves the board, and draws a lasso after a short press.
- **`frame(around: items)`** outlines items, in `color:` and under a name given by `label:`. Its lines and handles keep their size on the screen.
- **`on resize(item, box)`** adds handles to the frame. While one is dragged, it runs for each item with its new `x`, `y`, `w` and `h`, in proportion. Everything it writes is a single update. Past the opposite side, sizes become negative: shapes, cards and `overlaps` accept it.
- **A drag is not a click**, and is undone at once, even if it lasts. `batch` makes a single update of a move that writes several items.

## 10. Reference Examples

All seven runnable reference files live in `examples/` and are compiled and executed in CI:

- [examples/ideas.wv](../examples/ideas.wv) — Collaborative brainstorming board (`LWWRegister` title, `ORList` of `CRDTMap` notes with inferred `PNCounter` votes, private `local filter`, `computed filteredNotes` preserving list provenance, and live `presence cursor`).
- [examples/kanban.wv](../examples/kanban.wv) — Kanban board (shared columns to add, rename and move, tasks dragged from one to another with `batch` and `move`, private search, a `drawer` to edit a task, `avatar`s showing who is viewing it, components, and a style with a dark theme).
- [examples/groceries.wv](../examples/groceries.wv) — Offline-first grocery checklist (`ORList` items with `PNCounter` `qty` starting at `1`, `checkbox(bind: item.done)`, and `computed remaining`).
- [examples/doc.wv](../examples/doc.wv) — Notes written together (a `@text` body next to a title kept as a whole).
- [examples/stickies.wv](../examples/stickies.wv) — Interactive shared whiteboard (`canvas` with `on dblclick(e)`, draggable `card`s via `on drag(e)`, a `textarea` on each note that several people can write in, and remote cursors).
- [examples/board.wv](../examples/board.wv) — WeaveBoard, a whiteboard to think together (`viewport` with a `local` camera, shapes and arrows kept in one `ORList` whose order is the depth, notes, remote cursors). It grows with M5.
- [examples/startag.wv](../examples/startag.wv) — Multiplayer game (`on tick`, `keys`, `stage` and `sprite`, `me.isHost`, sounds, positions in `presence`, points in a `PNCounter`, rules kept as shared data and changed while playing, and an animated style without any image).
