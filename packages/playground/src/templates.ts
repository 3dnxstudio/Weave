export interface PlaygroundTemplate {
  id: string;
  label: string;
  description: string;
  source: string;
}

export const TEMPLATES: PlaygroundTemplate[] = [
  {
    id: "ideas",
    label: "Live Ideas",
    description: "PN-Counter votes, private local filter, and live presence cursors",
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
    id: "groceries",
    label: "Offline Groceries",
    description: "Collaborative grocery checklist with PN-Counter quantities (initial = 1)",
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
    id: "stickies",
    label: "Live Stickies",
    description: "Shared whiteboard canvas with double-click, drag & drop, and cursors",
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
    label: "Errors Demo (E001/E002)",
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
