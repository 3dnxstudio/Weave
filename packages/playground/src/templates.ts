import { initialItemId } from "@weave/crdt";
import type { Seed } from "./seed.js";

export interface PlaygroundTemplate {
  id: string;
  label: string;
  description: string;
  source: string;
  /** Content already in the room when the example opens. */
  seed?: Seed;
}

export const TEMPLATES: PlaygroundTemplate[] = [
  {
    id: "ideas",
    label: "Live Ideas",
    description: "PN-Counter votes, private local filter, and live presence cursors",
    seed: {
      notes: [
        { text: "Offline mode for the train", votes: 3, author: "Bob" },
        { text: "Dark theme", votes: 1, author: "Alice" }
      ]
    },
    source: `app "Live Ideas" room "brainstorm-1"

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
    badge("\${peers.count + 1} online")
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
      badge("by \${note.author}")
      row {
        button("▲ \${note.votes}", on click: note.votes += 1)
        button("✕", on click: notes.remove(note))
      }
    }
  }

  for p in peers {
    cursor(x: p.cursor.x, y: p.cursor.y, color: p.color, label: p.name)
  }
}
`
  },
  {
    id: "kanban",
    label: "Team Board",
    description: "Kanban board: drag cards between shared columns without losing concurrent edits or votes",
    seed: {
      tasks: [
        { name: "Draw the poster", notes: "A2 and a square one for the feed", column: initialItemId(0), priority: "High", points: 3, votes: 2 },
        { name: "Book the room", notes: "", column: initialItemId(0), priority: "Normal", points: 1, votes: 0 },
        { name: "Record the trailer", notes: "", column: initialItemId(1), priority: "Normal", points: 8, votes: 1 },
        { name: "Pick a date", notes: "", column: initialItemId(2), priority: "Low", points: 1, votes: 4 }
      ]
    },
    source: `app "Team Board" room "board-1"

shared columns = [
  { name: "To do", color: "#94a3b8" },
  { name: "Doing", color: "#f59e0b" },
  { name: "Done", color: "#10b981" }
]
shared tasks = []
presence viewing = null

local draft = ""
local search = ""
local priority = "All"
local openId = null

computed shown = tasks.filter(t -> t.name.contains(search) && (priority == "All" || t.priority == priority))

action addTask() {
  if draft.trim() != "" {
    tasks.push({ name: draft.trim(), notes @text: "", column: columns[0].$id, priority: "Normal", points: 1, votes: 0 })
    draft = ""
  }
}

// One update for the others: nobody sees a task halfway
action send(task, column, index) {
  batch {
    task.column = column
    tasks.move(task, index)
  }
}

action show(id) {
  openId = id
  viewing = id
}

component Column(column, items) {
  col(class: "column", on drop(task, index): send(task, column.$id, index)) {
    row {
      input(class: "name", bind: column.name)
      badge(items.count)
      if column.$id != columns[0].$id {
        button("⇤", title: "Put this column first", on click: columns.move(column, 0))
      }
    }
    for task in items {
      TaskCard(task, color: column.color, on open: show(task.$id))
    }
  }
}

component TaskCard(task, color, on open) {
  card(draggable: task, color: color, on click: open()) {
    text(task.name)
    row {
      button("▲ \${task.votes}", on click: task.votes += 1)
      badge("\${task.points} pts")
      if task.priority != "Normal" { tag(task.priority, color: "#e5484d") }
      for p in peers.filter(p -> p.viewing == task.$id) { avatar(p.name, color: p.color) }
    }
  }
}

component TaskEditor(task) {
  input(bind: task.name)
  textarea(bind: task.notes, rows: 4, placeholder: "Notes")
  row {
    for column in columns {
      button(column.name, class: column.$id == task.column && "current",
             on click: send(task, column.$id, tasks.count))
    }
  }
  row {
    text("Priority")
    select(bind: task.priority, options: ["Low", "Normal", "High"])
  }
  row {
    text("\${task.points} points")
    slider(bind: task.points, min: 0, max: 13)
  }
  row {
    button("▲ \${task.votes}", on click: task.votes += 1)
    button("Delete", on click: { tasks.remove(task); show(null) })
  }
}

view {
  header {
    title("Team Board")
    badge("\${tasks.count} tasks")
    button("↶", title: "Undo", on click: undo())
    button("↷", title: "Redo", on click: redo())
    status_bar()
  }

  row {
    input(bind: draft, placeholder: "Add a task...", on enter: addTask)
    button("Add", on click: addTask)
  }
  row {
    input(bind: search, placeholder: "Search")
    select(bind: priority, options: ["All", "Low", "Normal", "High"])
  }

  grid(class: "board") {
    for column in columns {
      Column(column, items: shown.filter(t -> t.column == column.$id))
    }
    button("+ Add a column", on click: columns.push({ name: "New column", color: "#8b5cf6" }))
  }

  drawer(open: tasks.filter(t -> t.$id == openId).count > 0, title: "Task", on close: show(null)) {
    for task in tasks.filter(t -> t.$id == openId) { TaskEditor(task) }
  }
}

style {
  .column { padding: 10px; border-radius: 12px; background: color-mix(in srgb, var(--ink) 4%, var(--paper)); }
  .name { border-color: transparent; background: transparent; font-weight: 700; padding: 4px 6px; }
  .name:hover, .name:focus { border-color: var(--edge); background: var(--surface); }
  .current { border-color: var(--accent); color: var(--accent); }
  card { transition: box-shadow 120ms; }
  card:hover { box-shadow: 0 4px 14px rgba(34, 32, 43, 0.12); }

  /* Side by side, with a scroll bar if there are many */
  @media (min-width: 760px) {
    .board { display: flex; overflow-x: auto; padding-bottom: 8px; }
    .column { flex: 1 0 230px; }
  }
  @media (prefers-color-scheme: dark) {
    app { --paper: #17161d; --surface: #22202b; --ink: #ecebf2; --accent: #9a9fff; color-scheme: dark; }
  }
}
`
  },
  {
    id: "groceries",
    label: "Groceries",
    description: "Collaborative grocery checklist with PN-Counter quantities (initial = 1)",
    seed: {
      items: [
        { name: "Tomatoes", qty: 4, done: false },
        { name: "Bread", qty: 1, done: true },
        { name: "Coffee", qty: 2, done: false }
      ]
    },
    source: `app "Family Groceries" room "home"

shared items = []
local newItem = ""

computed remaining = items.filter(a -> !a.done).count

action addItem() {
  if newItem.trim() != "" {
    items.push({ name: newItem.trim(), qty: 1, done: false })
    newItem = ""
  }
}

view {
  header {
    title("Groceries (\${remaining} left)")
    status_bar()
  }

  row {
    input(bind: newItem, placeholder: "Add a grocery item...", on enter: addItem)
    button("+", on click: addItem)
  }

  for item in items {
    row {
      checkbox(bind: item.done)
      text(item.name)
      button("-", on click: item.qty -= 1)
      badge("\${item.qty}")
      button("+", on click: item.qty += 1)
      button("Remove", on click: items.remove(item))
    }
  }
}
`
  },
  {
    id: "doc",
    label: "Shared Notes",
    description: "Text that several people can write at the same time, merged letter by letter",
    source: `app "Shared Notes" room "notes-1"

// Merged as a whole: the last change wins
shared title = "Weekend in Lisbon"

// Merged letter by letter: several people can write in it at the same time
shared body @text = "Friday: night train, meet on platform 4.\\nSaturday: Alfama, then lunch by the river.\\nSunday: "

view {
  header {
    input(bind: title)
    button("↶", title: "Undo", on click: undo())
    button("↷", title: "Redo", on click: redo())
    for p in peers { avatar(p.name, color: p.color) }
    status_bar()
  }

  textarea(bind: body, rows: 12, placeholder: "Write together...")
  badge("\${body.count} characters")
}
`
  },
  {
    id: "stickies",
    label: "Stickies",
    description: "Shared whiteboard canvas with double-click, drag & drop, and cursors",
    seed: {
      stickies: [
        { x: 24, y: 24, text: "Drag me", color: "#e8559b" },
        { x: 64, y: 176, text: "Write here together", color: "#6a70f5" }
      ]
    },
    source: `app "Live Stickies" room "workshop"

shared stickies = []
presence cursor = { x: 0, y: 0 }
local selection = null

action createSticky(e) {
  stickies.push({ x: e.x, y: e.y, text @text: "New note", color: me.color })
}

view {
  header {
    title("Double-click to place a sticky note")
    badge("\${stickies.count} notes • \${peers.count + 1} online")
    status_bar()
  }

  canvas(on move(e): cursor = { x: e.x, y: e.y },
         on dblclick(e): createSticky(e)) {
    for note in stickies {
      card(x: note.x, y: note.y, color: note.color,
           on drag(e): { note.x = e.x; note.y = e.y }) {
        textarea(bind: note.text)
        button("✕", on click: stickies.remove(note))
      }
    }

    for p in peers {
      cursor(x: p.cursor.x, y: p.cursor.y, color: p.color, label: p.name)
    }
  }
}
`
  },
  {
    id: "board",
    label: "WeaveBoard",
    description: "An infinite board: zoom, pan, shapes and arrows, with everyone's cursor",
    source: `app "WeaveBoard" room "studio-1"

// The order of the list is the order of the layers: the last one is in front
shared shapes = [
  { kind: "rect", x: -165, y: -130, w: 130, h: 76, color: "#ffd97a", text @text: "Someone has an idea", from: "", to: "" },
  { kind: "ellipse", x: 25, y: -140, w: 145, h: 96, color: "#a9d8ff", text: "Everyone draws it", from: "", to: "" },
  { kind: "rect", x: 32, y: 20, w: 130, h: 70, color: "#b9e8b0", text: "Even offline", from: "", to: "" },
  { kind: "arrow", x: -30, y: -92, w: 50, h: 0, color: "#8b86a3", text: "", from: shapes[0].$id, to: shapes[1].$id },
  { kind: "arrow", x: 97, y: -39, w: 0, h: 54, color: "#8b86a3", text: "", from: shapes[1].$id, to: shapes[2].$id },
  { kind: "note", x: -175, y: -10, w: 190, h: 110, color: "#ff9eb5", text: "Double-click to add a note, hold space to move around", from: "", to: "" }
]
presence cursor = { x: 0, y: 0 }
presence selection = []
presence lasso = null

local camera = { x: 0, y: 25, zoom: 1 }
local color = "#ffd97a"
local palette = [
  { name: "yellow", value: "#ffd97a" },
  { name: "pink", value: "#ff9eb5" },
  { name: "blue", value: "#a9d8ff" },
  { name: "green", value: "#b9e8b0" },
  { name: "gray", value: "#8b86a3" }
]

computed chosen = shapes.filter(s -> selection.contains(s.$id))

action place(kind, x, y, w, h) {
  shapes.push({ kind: kind, x: x, y: y, w: w, h: h, color: color, text: "", from: "", to: "" })
}

// In the middle of what is on the screen
action add(kind, w, h) {
  place(kind, camera.x - w / 2, camera.y - h / 2, w, h)
}

// With Shift, adds a shape to the selection or takes it out
action pick(shape, shift) {
  if shift {
    if selection.contains(shape.$id) {
      selection = selection.filter(id -> id != shape.$id)
    } else {
      selection = selection.concat([shape.$id])
    }
  } else {
    selection = [shape.$id]
  }
}

// An attached arrow has no place of its own: it follows its shapes
action pickInside(area) {
  lasso = area
  if area { selection = shapes.filter(s -> !s.from && overlaps(s, area)).map(s -> s.$id) }
}

action drag(shape, dx, dy) {
  if !selection.contains(shape.$id) { selection = [shape.$id] }
  batch {
    for s in chosen { s.x = s.x + dx; s.y = s.y + dy }
  }
}

action connect() {
  let a = shapes.find(s -> s.$id == selection[0])
  let b = shapes.find(s -> s.$id == selection[1])
  shapes.push({ kind: "arrow", x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, color: "#8b86a3", text: "", from: a.$id, to: b.$id })
}

// With the arrows attached to them
action removeChosen() {
  batch {
    for s in shapes.filter(s -> selection.contains(s.$id) || selection.contains(s.from) || selection.contains(s.to)) { shapes.remove(s) }
  }
  selection = []
}

action nudge(dx, dy) {
  batch {
    for s in chosen { s.x = s.x + dx; s.y = s.y + dy }
  }
}

// The copies come last in the list: they are the ones selected at the end
action duplicate() {
  let copied = chosen.filter(s -> !s.from)
  batch {
    for s in copied {
      shapes.push({ kind: s.kind, x: s.x + 20, y: s.y + 20, w: s.w, h: s.h, color: s.color, text: s.text, from: "", to: "" })
    }
  }
  selection = shapes.slice(shapes.count - copied.count).map(s -> s.$id)
}

action paint(value) {
  color = value
  batch {
    for s in chosen { s.color = value }
  }
}

action zoom(factor) {
  camera.zoom = clamp(camera.zoom * factor, 0.1, 8)
}

component Shape(shape) {
  if shape.kind == "rect" {
    rect(x: shape.x, y: shape.y, w: shape.w, h: shape.h, color: shape.color, label: shape.text,
         on click(e): pick(shape, e.shift), on drag(e): drag(shape, e.dx, e.dy))
  }
  if shape.kind == "ellipse" {
    ellipse(x: shape.x, y: shape.y, w: shape.w, h: shape.h, color: shape.color, label: shape.text,
            on click(e): pick(shape, e.shift), on drag(e): drag(shape, e.dx, e.dy))
  }
  if shape.kind == "arrow" {
    arrow(x1: shape.x, y1: shape.y, x2: shape.x + shape.w, y2: shape.y + shape.h,
          from: shapes.find(s -> s.$id == shape.from), to: shapes.find(s -> s.$id == shape.to),
          color: shape.color, thickness: 3, class: selection.contains(shape.$id) && "chosen",
          on click(e): pick(shape, e.shift), on drag(e): drag(shape, e.dx, e.dy))
  }
  if shape.kind == "note" {
    card(x: shape.x, y: shape.y, w: shape.w, h: shape.h, color: shape.color,
         on click(e): pick(shape, e.shift), on drag(e): drag(shape, e.dx, e.dy)) {
      textarea(bind: shape.text, placeholder: "Write here")
    }
  }
}

component Lasso(area, color) {
  if area { rect(x: area.x, y: area.y, w: area.w, h: area.h, color: color, opacity: 0.18) }
}

view
  on key("Delete", "Backspace") -> removeChosen()
  on key("Escape") -> selection = []
  on key("Mod+A") -> selection = shapes.filter(s -> !s.from).map(s -> s.$id)
  on key("Mod+D") -> duplicate()
  on key("Left") -> nudge(-10, 0)
  on key("Right") -> nudge(10, 0)
  on key("Up") -> nudge(0, -10)
  on key("Down") -> nudge(0, 10)
  on key("R") -> add("rect", 160, 90)
  on key("O") -> add("ellipse", 150, 110)
  on key("A") -> add("arrow", 120, -60)
  on key("N") -> add("note", 190, 100)
  on key("+") -> zoom(1.25)
  on key("-") -> zoom(0.8)
{
  header {
    title("WeaveBoard")
    status_bar()
    input(class: "me", bind: me.name, placeholder: "Your name")
    for p in peers {
      button(p.name, title: "Go where \${p.name} is", on click: camera = { x: p.cursor.x, y: p.cursor.y, zoom: camera.zoom })
    }
  }

  section(class: "desk") {
    viewport(bind: camera,
             on move(e): cursor = { x: e.x, y: e.y },
             on click: selection = [],
             on lasso(area): pickInside(area),
             on dblclick(e): place("note", e.x - 95, e.y - 20, 190, 100)) {
      for shape in shapes { Shape(shape) }
      for p in peers {
        frame(around: shapes.filter(s -> p.selection.contains(s.$id) && !s.from), color: p.color, label: p.name)
        Lasso(p.lasso, color: p.color)
        cursor(x: p.cursor.x, y: p.cursor.y, color: p.color, label: p.name)
      }
      frame(around: chosen.filter(s -> !s.from),
            on resize(shape, box): { shape.x = box.x; shape.y = box.y; shape.w = box.w; shape.h = box.h })
      Lasso(lasso, color: me.color)
    }

    row(class: "bar tools") {
      button("▭", title: "Add a rectangle (R)", on click: add("rect", 160, 90))
      button("◯", title: "Add an ellipse (O)", on click: add("ellipse", 150, 110))
      button("↗", title: "Add an arrow (A)", on click: add("arrow", 120, -60))
      for c in palette {
        row(class: c.value == color && "current") {
          button("", title: "Use \${c.name}", class: "swatch \${c.name}", on click: paint(c.value))
        }
      }
    }

    row(class: "bar zoom") {
      button("↶", title: "Undo", on click: undo())
      button("↷", title: "Redo", on click: redo())
      button("−", title: "Zoom out (-)", on click: zoom(0.8))
      button("\${round(camera.zoom * 100)}%", title: "Back to the start", on click: camera = { x: 0, y: 25, zoom: 1 })
      button("+", title: "Zoom in (+)", on click: zoom(1.25))
    }

    if chosen.count > 0 {
      row(class: "bar selection") {
        for shape in chosen {
          if chosen.count == 1 && (shape.kind == "rect" || shape.kind == "ellipse") { input(bind: shape.text, placeholder: "Text") }
        }
        if chosen.count > 1 { badge("\${chosen.count} selected") }
        if selection.count == 2 && chosen.filter(s -> s.kind != "arrow").count == 2 {
          button("Connect", title: "Add an arrow from the first one to the second", on click: connect())
        }
        button("↑", title: "To front", on click: { batch { for s in chosen { shapes.move(s, shapes.count) } } })
        button("↓", title: "To back", on click: { batch { for s in chosen.reverse() { shapes.move(s, 0) } } })
        button("✕", title: "Delete", on click: removeChosen())
      }
    }
  }
}

style {
  .me { flex: 0 1 130px; }
  .desk { position: relative; display: flex; flex: 1; }
  .bar { position: absolute; gap: 6px; padding: 6px; border-radius: 12px; background: var(--surface); box-shadow: 0 4px 18px rgba(34, 32, 43, 0.16); }
  .tools { left: 12px; bottom: 12px; }
  .zoom { right: 12px; bottom: 12px; }
  .selection { left: 12px; top: 12px; }

  rect, ellipse { color: #22202b; box-shadow: 0 2px 8px rgba(34, 32, 43, 0.14); }
  arrow.chosen { filter: drop-shadow(0 0 3px var(--accent)); }
  textarea { flex: 1; min-height: 0; resize: none; }

  .swatch { width: 26px; height: 26px; padding: 0; border-radius: 50%; border: 2px solid var(--surface); }
  .current { border-radius: 50%; outline: 2px solid var(--accent); }
  .yellow { background: #ffd97a; }
  .pink { background: #ff9eb5; }
  .blue { background: #a9d8ff; }
  .green { background: #b9e8b0; }
  .gray { background: #8b86a3; }

  @media (max-width: 660px) {
    .zoom { bottom: 70px; }
    .selection { right: 12px; flex-wrap: nowrap; }
  }
  @media (prefers-color-scheme: dark) {
    app { --paper: #17161d; --surface: #22202b; --ink: #ecebf2; --accent: #9a9fff; color-scheme: dark; }
  }
}
`
  },
  {
    id: "startag",
    label: "StarTag",
    description: "Multiplayer game: catch the stars together, without any server to decide who does what",
    source: `app "StarTag" room "arena-1"

// Always the same eight stars: a collected one waits until the host puts it somewhere else
shared stars = [
  { x: 90, y: 90, shown: true }, { x: 300, y: 80, shown: true }, { x: 510, y: 100, shown: true },
  { x: 80, y: 320, shown: true }, { x: 300, y: 340, shown: true }, { x: 520, y: 310, shown: true },
  { x: 200, y: 200, shown: true }, { x: 420, y: 190, shown: true }
]

// A game is the stars collected since it started: nothing is ever set back to zero
shared collected = 0
shared before = 0
shared game @lww = 1
shared timeLeft @lww = 60

// What is worth tuning is shared data too: anyone can change it while everyone plays
shared rules = { speed: 220, reach: 28, pause: 1.2, duration: 60 }
local tuning = false

// Where the player is, and where they look
presence player = { x: 300, y: 200, dx: 0, dy: 0 }
presence score = 0
local target = null
local playing = 0
local isOver = false
local clock = 0
local pops = []
local second = 0
local pause = 0

computed team = collected - before

action walk(dx, dy) {
  let length = distance({ x: 0, y: 0 }, { x: dx, y: dy })
  player = { x: clamp(player.x + dx, 17, 583), y: clamp(player.y + dy, 17, 383), dx: dx / length, dy: dy / length }
}

action begin() {
  playing = game
  isOver = timeLeft <= 0
  score = 0
  target = null
  player = { x: random(60, 540), y: random(80, 340), dx: 0, dy: 0 }
}

action again() {
  batch { before = collected; timeLeft = rules.duration; game += 1 }
  sound("start")
}

action step(dt) {
  clock += dt
  if pops.count > 0 { pops = pops.filter(p -> p.until > clock) }
  if playing != game { begin() }
  if timeLeft <= 0 {
    if !isOver { isOver = true; sound("end") }
  } else {
    let stride = rules.speed * dt
    if keys.x != 0 || keys.y != 0 {
      target = null
      walk(keys.x * stride, keys.y * stride)
    } else if target != null {
      let left = distance(player, target)
      if left > 1 {
        let part = clamp(stride / left, 0, 1)
        walk((target.x - player.x) * part, (target.y - player.y) * part)
      }
    }

    for star in stars.filter(s -> s.shown) {
      if distance(player, star) < rules.reach {
        star.shown = false
        collected += 1
        score += 1
        pops = pops.concat([{ id: star.$id, x: star.x, y: star.y, until: clock + 0.7 }])
        sound("pickup")
      }
    }

    // One player decides for everyone. If they leave, another one takes over
    if me.isHost { direct(dt) }
  }
}

action direct(dt) {
  second += dt
  if second >= 1 { second -= 1; timeLeft -= 1 }

  pause += dt
  let hidden = stars.find(s -> !s.shown)
  if hidden && pause >= rules.pause {
    pause = 0
    batch { hidden.x = random(30, 570); hidden.y = random(60, 370); hidden.shown = true }
  }
}

// A ball of paper with a pale edge, so that every color stands out against the sky
component Buddy(at, color, label, kind) {
  sprite(x: at.x, y: at.y, size: 36, color: "#fdf3df", class: "edge")
  sprite(x: at.x, y: at.y, size: 29, color: color, label: label, class: "name \${kind}")
  sprite(x: at.x - 5 + at.dx * 4, y: at.y - 2 + at.dy * 4, size: 7, color: "#1b1a3d")
  sprite(x: at.x + 5 + at.dx * 4, y: at.y - 2 + at.dy * 4, size: 7, color: "#1b1a3d")
}

component Score(name, color, label, points) {
  row { avatar(name, color: color) text(label) badge("\${points} ★") }
}

view on tick(dt) -> step(dt) {
  header {
    title("StarTag")
    if me.isHost { tag("Host", color: "#ffd166") }
    status_bar()
    button("Rules", class: tuning && "current", on click: tuning = !tuning)
  }

  stage(w: 600, h: 400, on move(e): target = { x: e.x, y: e.y }) {
    row(class: "scores") {
      badge("\${timeLeft} s", class: timeLeft > 0 && timeLeft <= 10 && "late")
      badge("\${team} ★")
    }

    for star in stars.filter(s -> s.shown) {
      sprite(x: star.x, y: star.y, size: 30, color: "#ffd166", shape: "star", class: "star beat\${round(star.x / 120)}")
    }
    for pop in pops { sprite(x: pop.x, y: pop.y, size: 34, color: "#fff3c4", shape: "star", label: "+1", class: "pop") }
    for p in peers { Buddy(p.player, color: p.color, label: "\${p.name}: \${p.score}", kind: "other") }
    if tuning { sprite(x: player.x, y: player.y, size: rules.reach * 2, color: "#ffd166", class: "reach") }
    Buddy(player, color: me.color, label: "You: \${score}", kind: "me")

    if timeLeft <= 0 {
      card(class: "result") {
        title("Time!")
        text("\${team} stars together")
        Score(me.name, color: me.color, label: "You", points: score)
        for p in peers { Score(p.name, color: p.color, label: p.name, points: p.score) }
        button("Play again", on click: again)
      }
    }
  }

  text("Catch the stars with the pointer, a finger, the arrows or WASD.", class: "help")

  if tuning {
    card(class: "rules") {
      text("Everyone plays with these rules, as soon as you change them.")
      row { text("Speed: \${rules.speed}") slider(bind: rules.speed, min: 80, max: 500, step: 10) }
      row { text("Reach: \${rules.reach}") slider(bind: rules.reach, min: 12, max: 80) }
      row { text("A new star every \${rules.pause} s") slider(bind: rules.pause, min: 0.2, max: 4, step: 0.1) }
      row { text("Next game: \${rules.duration} s") slider(bind: rules.duration, min: 10, max: 180, step: 5) }
      button("Back to the original rules", on click: rules = { speed: 220, reach: 28, pause: 1.2, duration: 60 })
    }
  }
}

// A night cut out of paper
style {
  app {
    --paper: #14152f; --surface: #232452; --ink: #fdf3df; --accent: #ffd166; color-scheme: dark;
    font-family: ui-rounded, "SF Pro Rounded", Nunito, "Segoe UI", system-ui, sans-serif;
  }
  .help { text-align: center; opacity: 0.7; }
  .current { border-color: var(--accent); color: var(--accent); }
  .rules { width: 100%; max-width: 520px; margin: 0 auto; box-sizing: border-box; }
  .rules slider { width: 50%; }
  .reach { opacity: 0.16; }

  stage {
    border-radius: 18px;
    box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
    background:
      radial-gradient(ellipse 44% 19% at 12% 103%, #1d1b47 97%, #5a4b94 97.5%, #5a4b94 99.5%, transparent),
      radial-gradient(ellipse 50% 17% at 90% 104%, #27235a 97%, #6a569f 97.5%, #6a569f 99.5%, transparent),
      radial-gradient(ellipse 66% 24% at 54% 107%, #3a3070 97.5%, #8468ab 98%, #8468ab 99.5%, transparent),
      radial-gradient(circle at 84% 20%, #7565b0 4.4%, #8777bf 4.5%, #8777bf 4.9%, rgba(156, 139, 208, 0.16) 5%, transparent 12%),
      radial-gradient(circle at 22% 12%, rgba(253, 243, 223, 0.5) 0.2%, transparent 0.3%),
      radial-gradient(circle at 41% 30%, rgba(253, 243, 223, 0.4) 0.2%, transparent 0.3%),
      radial-gradient(circle at 63% 14%, rgba(253, 243, 223, 0.45) 0.2%, transparent 0.3%),
      radial-gradient(circle at 93% 40%, rgba(253, 243, 223, 0.35) 0.2%, transparent 0.3%),
      radial-gradient(circle at 8% 38%, rgba(253, 243, 223, 0.35) 0.2%, transparent 0.3%),
      linear-gradient(#1b1c4a, #3b3379 42%, #8f4b7e 68%, #ab507b 86%);
  }
  .scores { position: absolute; top: 3%; left: 0; right: 0; justify-content: center; pointer-events: none; }
  .scores badge { font-size: 1.15rem; padding: 3px 14px; background: rgba(20, 21, 47, 0.55); color: #fdf3df; }
  .scores .late { background: #ffd166; color: #14152f; animation: beat 500ms ease-in-out infinite alternate; }

  .star { filter: drop-shadow(0 0 7px rgba(255, 209, 102, 0.75)); animation: appear 260ms ease-out, beat 1100ms ease-in-out 260ms infinite alternate; }
  .star.beat1, .star.beat4 { animation-duration: 260ms, 1400ms; }
  .star.beat2, .star.beat5 { animation-duration: 260ms, 900ms; }
  .pop { animation: pop 700ms ease-out forwards; font-size: 1.1rem; color: #ffd166; }
  .edge { filter: drop-shadow(0 3px 4px rgba(10, 10, 30, 0.45)); }
  .name { color: #fdf3df; text-shadow: 0 0 2px #14152f, 0 0 4px #14152f, 0 1px 5px #14152f; }
  .me { color: #ffd166; }

  .result { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 230px; max-width: 80%; max-height: 92%; overflow: auto; box-sizing: border-box; border: 0; padding: 10px 14px 12px; gap: 6px; background: #fdf3df; color: #1b1a3d; box-shadow: 0 14px 34px rgba(10, 10, 30, 0.5); animation: appear 260ms ease-out; }
  .result button { background: #ffd166; border-color: #ffd166; color: #1b1a3d; }
  .result badge { background: rgba(27, 26, 61, 0.1); color: #1b1a3d; }

  @keyframes appear { from { scale: 0.3; opacity: 0; } to { scale: 1; opacity: 1; } }
  @keyframes beat { from { scale: 0.94; rotate: -5deg; } to { scale: 1.08; rotate: 5deg; } }
  @keyframes pop { from { scale: 1; opacity: 1; } to { scale: 2; opacity: 0; translate: 0 -24px; } }
  @media (prefers-reduced-motion: reduce) { .star, .late, .pop, .result { animation: none; } .pop { opacity: 0; } }
}
`
  },
  {
    id: "diagnostics",
    label: "Caught errors",
    description: "Demonstrates compile-time distributed safety checks",
    source: `app "Diagnostics Demo"

shared score = 0
presence cursor = { x: 0, y: 0 }

action upvote() { score += 1 }
action reset() { score = 0 }

view on move(e) -> score += 1 {
  for p in peers {
    button("Mutate peer", on click: p.cursor.x = 0)
  }
  text("Score: \${score}")
}
`
  }
];
