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
    tasks.push({ name: draft.trim(), notes: "", column: columns[0].$id, priority: "Normal", points: 1, votes: 0 })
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
  stickies.push({ x: e.x, y: e.y, text: "New note", color: me.color })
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
    id: "startag",
    label: "StarTag",
    description: "Multiplayer game: catch the stars together, without any server to decide who does what",
    source: `app "StarTag" room "arena-1"

// Always the same eight stars: a collected one waits until the host puts it somewhere else
shared stars = [
  { x: 90, y: 70, shown: true }, { x: 300, y: 60, shown: true }, { x: 510, y: 80, shown: true },
  { x: 80, y: 320, shown: true }, { x: 300, y: 340, shown: true }, { x: 520, y: 310, shown: true },
  { x: 200, y: 200, shown: true }, { x: 420, y: 190, shown: true }
]

// A game is the stars collected since it started: nothing is ever set back to zero
shared collected = 0
shared before = 0
shared game @lww = 1
shared timeLeft @lww = 60

presence player = { x: 300, y: 200 }
presence score = 0
local target = null
local playing = 0
local isOver = false
local second = 0
local pause = 0

computed team = collected - before

action walk(dx, dy) {
  player = { x: clamp(player.x + dx, 14, 586), y: clamp(player.y + dy, 14, 386) }
}

action begin() {
  playing = game
  isOver = timeLeft <= 0
  score = 0
  target = null
  player = { x: random(60, 540), y: random(60, 340) }
}

action again() {
  batch { before = collected; timeLeft = 60; game += 1 }
  sound("start")
}

action step(dt) {
  if playing != game { begin() }
  if timeLeft <= 0 {
    if !isOver { isOver = true; sound("end") }
  } else {
    let reach = 220 * dt
    if keys.x != 0 || keys.y != 0 {
      target = null
      walk(keys.x * reach, keys.y * reach)
    } else if target != null {
      let left = distance(player, target)
      if left > 1 {
        let part = clamp(reach / left, 0, 1)
        walk((target.x - player.x) * part, (target.y - player.y) * part)
      }
    }

    for star in stars.filter(s -> s.shown) {
      if distance(player, star) < 28 {
        star.shown = false
        collected += 1
        score += 1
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
  if hidden && pause >= 1.2 {
    pause = 0
    batch { hidden.x = random(30, 570); hidden.y = random(30, 370); hidden.shown = true }
  }
}

view on tick(dt) -> step(dt) {
  header {
    title("StarTag")
    badge("\${timeLeft} s")
    badge("\${team} stars")
    if me.isHost { tag("Host", color: "#6a70f5") }
    status_bar()
  }

  stage(w: 600, h: 400, on move(e): target = { x: e.x, y: e.y }) {
    for star in stars.filter(s -> s.shown) {
      sprite(x: star.x, y: star.y, size: 26, color: "#f59e0b", shape: "star")
    }
    for p in peers {
      sprite(x: p.player.x, y: p.player.y, size: 28, color: p.color, label: "\${p.name}: \${p.score}")
    }
    sprite(x: player.x, y: player.y, size: 28, color: me.color, label: "You: \${score}")
  }

  if timeLeft <= 0 {
    row {
      text("Time! \${team} stars together, \${score} of them by you.")
      button("Play again", on click: again)
    }
  } else {
    text("Catch the stars with the pointer, a finger, the arrows or WASD.")
  }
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
