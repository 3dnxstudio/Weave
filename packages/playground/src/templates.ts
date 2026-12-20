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
    description: "Kanban board: drag cards between columns without losing concurrent edits or votes",
    seed: {
      tasks: [
        { name: "Draw the poster", status: "todo", priority: "High", votes: 2 },
        { name: "Book the room", status: "todo", priority: "Normal", votes: 0 },
        { name: "Record the trailer", status: "doing", priority: "Normal", votes: 1 },
        { name: "Pick a date", status: "done", priority: "Low", votes: 4 }
      ]
    },
    source: `app "Team Board" room "sprint-1"

shared tasks = []
presence viewing = null
local draft = ""
local openId = null
local columns = [
  { id: "todo", name: "To do", color: "#94a3b8" },
  { id: "doing", name: "Doing", color: "#f59e0b" },
  { id: "done", name: "Done", color: "#10b981" }
]

action addTask() {
  if draft.trim() != "" {
    tasks.push({ name: draft.trim(), status: "todo", priority: "Normal", votes: 0 })
    draft = ""
  }
}

// One update for the others: nobody sees a task halfway
action send(task, status, index) {
  batch {
    task.status = status
    tasks.move(task, index)
  }
}

action show(id) {
  openId = id
  viewing = id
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

  grid {
    for column in columns {
      col(on drop(task, index): send(task, column.id, index)) {
        badge("\${column.name}: \${tasks.filter(t -> t.status == column.id).count}")

        for task in tasks.filter(t -> t.status == column.id) {
          card(draggable: task, color: column.color, on click: show(task.$id)) {
            text(task.name)
            row {
              button("▲ \${task.votes}", on click: task.votes += 1)
              if task.priority != "Normal" {
                tag(task.priority, color: "#e5484d")
              }
              for p in peers {
                if p.viewing == task.$id { avatar(p.name, color: p.color) }
              }
            }
          }
        }
      }
    }
  }

  drawer(open: tasks.filter(t -> t.$id == openId).count > 0, title: "Task", on close: show(null)) {
    for task in tasks.filter(t -> t.$id == openId) {
      input(bind: task.name)
      row {
        text("Column")
        select(bind: task.status, options: ["todo", "doing", "done"])
      }
      row {
        text("Priority")
        select(bind: task.priority, options: ["Low", "Normal", "High"])
      }
      row {
        button("▲ \${task.votes}", on click: task.votes += 1)
        button("Delete", on click: { tasks.remove(task); show(null) })
      }
    }
  }
}
`
  },
  {
    id: "groceries",
    label: "Offline Groceries",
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
    label: "Live Stickies",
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
