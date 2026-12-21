# 04 — Compiler and Runtime Architecture

## 1. Why Pure TypeScript Across the Stack

Both `@weave/compiler` and `@weave/crdt` are written in **strict, zero-dependency ES2022 TypeScript** (no `window`, `document`, or Node `fs` imports):

1. **Isomorphic execution:** the exact same compiler runs inside the Node.js CLI (`@weave/cli`) and directly in the browser Playground (`@weave/playground`) in < 2 ms per compile.
2. **Inspectable ES module output:** codegen emits clean, readable JavaScript targeting `@weave/runtime` — inspectable live inside the Playground's *Generated code* tab.
3. **Tiny footprint:** the entire Playground bundle (compiler + CRDT core + reactive DOM runtime + split-screen UI + 6 examples) builds to about **80 kB gzipped** with Vite.

## 2. Monorepo Package Graph

```text
@weave/crdt            pure ES2022, no dependency
  ├── @weave/compiler    pure ES2022        uses the types of crdt
  ├── @weave/runtime     browser            uses crdt
  ├── @weave/relay       Node               uses the types of crdt
  ├── @weave/cli         Node               uses compiler and relay, and bundles runtime into the apps
  ├── @weave/playground  browser            uses crdt, compiler and runtime
  └── weave-vscode       VS Code            uses compiler
```

Inside `@weave/runtime`:

| File | Role |
|---|---|
| `app.ts` | One running app: state, effects, batches, storage, network status |
| `dom.ts`, `text.ts`, `dnd.ts`, `overlay.ts` | Components, collaborative text fields, drag and drop, modals and drawers |
| `presence.ts` | Own presence and list of `peers` |
| `identity.ts` | Who uses the app: `me.user` and `me.name`, kept in the browser |
| `errors.ts` | Line of the program that an error comes from |
| `keyboard.ts` | Shortcuts of `on key`: which keys a press stands for, and who needs them first |
| `game.ts`, `sound.ts` | Loop, keys, stage and sprites, functions of the language, and sounds |
| `board.ts` | Viewport of a board: camera, gestures and lasso |
| `shapes.ts` | Shapes, attached lines, and frames with their handles |
| `press.ts` | Follows a press, and tells a drag from a click |
| `storage.ts` | Offline copy of the room (IndexedDB), one for each open page |
| `transports.ts` | Tabs of the same browser (`BroadcastChannel`), alone or while the relay cannot be reached, and relay (WebSocket) |
| `crypto-transport.ts` | Encryption, over any other transport |
| `webrtc-transport.ts` | Direct connections, over the relay or the encrypted transport |

## 3. Compiler Pipeline (`packages/compiler/src/`)

```text
Source (.wv)
   │
   ▼
1. lexer.ts       → Token stream with exact SourceSpan { line, column, offset, length }
   │                (supports comments + nested "${...}" string interpolation)
   ▼
2. parser.ts      → Typed AST (recursive descent + precedence-climbing expressions)
   │                (catches bare view mutations early as E003)
   ▼
3. analyzer.ts    → Symbol table (local / shared / presence / computed / action / component)
   │                List provenance tracking (e.g., filteredNotes -> notes)
   │                Static checks (E001–E010, W001–W004), E009 being for styles (style.ts)
   │                CRDT schema inference (AppSchema), in infer-schema.ts
   ▼
   check-types.ts → What each value is, when it is sure: fields, methods, operations,
   │                arguments of actions (E004, E008, E011, W005, W006)
   ▼
4. codegen.ts     → Clean ES Module exporting { appMeta, schema, createProgram, mount }
   │
   ▼
5. diagnostics.ts → Rust/Elm-style formatted errors & warnings with caret underlines
```

### Provenance Tracking Through `computed`
In `examples/ideas.wv`:
```weave
shared notes = []
computed filteredNotes = notes.filter(n -> n.text.contains(filter))
view {
  for note in filteredNotes {
    button("▲ ${note.votes}", on click: note.votes += 1)
  }
}
```
`analyzer.ts` resolves `filteredNotes` back to `shared notes`, attaches provenance to the `for` node, infers `notes.item.fields.votes` as `pn-counter`, and lets `codegen.ts` emit `app.addItemField("notes", $note.$id, "votes", 1)`.

Parameters of actions and components get the same treatment from their call sites: in `on click: upvote(note)`, the `note` parameter of `upvote` is known to be an item of `notes`, so the action can mutate its fields.

Every assignment target is resolved once by `analyzer.ts` (`AnalysisResult.mutationTargets`) and emitted from there by `codegen.ts`. A target that cannot be synced is an `E006` error, never a silent no-op. A parameter of an action the view does not use yet only gets a `W003` warning, and the generated action throws if JavaScript code calls it.

### Keeping `.wv` Programs Inside the Language
A Playground link compiles and runs its source as soon as the page opens, so a `.wv` program must not be able to run arbitrary JavaScript. These rules enforce it:

| Path to JavaScript | Compiler | Runtime (`@weave/runtime`) |
|---|---|---|
| `constructor`, `prototype`, `__proto__`... lead to `Function`, which evaluates strings | `E007` on every property, object key and top-level name (`security.ts`) | `rt.key()` checks computed keys (`obj[expr]`), including in `rt.setPath()` |
| Attributes such as `onclick` | `E008`: arguments are an allowlist | `bindProp` applies the same allowlist |
| Styles that load a file or leave the app | `E009`: selectors, properties and functions are allowlists, and escapes are refused | Classes given by data are cleaned, and prefixed with `c-` |
| DOM objects lead to `window` | Parameters and loop variables are emitted as `$name`, which cannot match a generated variable | `onEvent` passes `{ x, y }`, never the DOM event |
| Global names such as `eval` | Unknown names are `E004` errors, and codegen refuses to emit an unresolved name | |

When adding a runtime function, component argument or built-in, never hand `.wv` code a DOM node, a DOM event, or a function that evaluates strings.

The Playground does not rely on these rules alone: it runs every program in a sandboxed frame (see [05](05-playground-and-demo.md)). An app built with `weave build` runs its own code directly in its page.

## 4. Actual Emitted JavaScript Structure

For a minimal `.wv` app:
```weave
app "Counter"
shared clicks = 0
view {
  button("Clicks: ${clicks}", on click: clicks += 1)
}
```

`@weave/compiler` generates an ES module with two entry points:
- **`createProgram(app)`**: headless controller exposing `{ app, actions, computeds }` (used directly in automated integration tests without needing a browser DOM).
- **`mount(root, options)`**: browser entry point that injects default styles, creates the `WeaveAppInstance`, wires DOM bindings, and returns `{ app, actions, computeds, destroy }`.

```js
// Automatically generated by @weave/compiler
import * as rt from "@weave/runtime";

export const appMeta = {"name":"Counter","room":"default"};

export const schema = {
  "shared": {
    "clicks": { "kind": "pn-counter", "initial": 0 }
  },
  "local": {},
  "presence": {}
};

export function createProgram(app) {
  const actions = {};
  const computeds = {};
  return { app, actions, computeds };
}

export function mount(root, options = {}) {
  rt.injectDefaultStyles();
  const app = rt.createApp({
    name: appMeta.name,
    room: options.room ?? appMeta.room,
    nodeId: options.nodeId,
    userName: options.userName,
    userColor: options.userColor,
    schema,
    transport: options.transport
  });

  const { actions, computeds } = createProgram(app);

  if (root) {
    const shell = rt.createElement("app");
    const button_1 = rt.createElement("button");
    rt.bindText(app, button_1, () => `Clicks: ${app.getShared("clicks")}`);
    rt.onEvent(button_1, "click", (_ev) => {
      app.addShared("clicks", 1);
    });
    shell.appendChild(button_1);
    root.replaceChildren(shell);
  }

  return { app, actions, computeds, destroy: () => app.destroy() };
}
```

## 5. Reactive DOM Runtime (`packages/runtime/src/`)

- **`app.ts`**: binds `WeaveDoc`, `PresenceManager`, `local` state, `network` status (`online`, `pendingOps`), and synchronous `effect(fn)` subscriptions.
- **`dom.ts`**:
  - Zero Virtual DOM: `bindText`, `bindValue`, `bindCheckbox`, `bindProp`, `mountIf`, `mountCursor`, and `mountStatusBar` mutate only the target DOM node.
  - **Keyed Proxy list reconciliation (`mountList`)**: each item wrapper is keyed by its stable CRDT `$id` (or peer `id`) and receives a live `Proxy` pointing to a mutable `{ current }` box. When a remote vote or text edit arrives, `box.current` updates in place so child bindings refresh **without recreating DOM elements or losing input focus**.
  - **Direct connections (`webrtc-transport.ts`)**: `WebRTCTransport` takes over from the transport below it once every peer is connected directly, and gives way when one is not.
  - **Encrypted rooms (`crypto-transport.ts`)**: `EncryptedTransport` wraps any other transport and keeps the messages in order, although encryption is asynchronous.
  - **Collaborative text (`text.ts`)**: turns each `input` event into the smallest edit, using the caret to locate repeated letters (`diffText`), and anchors the caret to the character before it when others write.
  - **Undo (`app.undo()`, `app.redo()`)**: `onEvent` and `onDrop` wrap each handler in `app.asOneStep`, so that one click is one step. `bindUndoKeys`, emitted when a program uses `undo()` or `redo()`, adds the keyboard shortcuts.
  - **Games (`game.ts`)**: a stage has its own units, converted by CSS alone (`cqw`), so that nothing is computed when its size changes. A sprite glides over the time between its last two updates. Writing `presence` or `keys` only refreshes the view if it reads them.
  - **Boards (`board.ts`)**: a viewport holds a single layer, moved and zoomed by one CSS transform, so that the view changes without touching the shapes. The camera is the center of the view, which makes it valid on any screen. A press is only captured once the board moves: captured at once, it would take the click away from the shape under it. A second finger always zooms, even if the first one was moving a shape.
  - **Shared lists (`app.getSharedList`)**: a program reads a copy of the items, made again only when `doc.revision` has changed. The revision grows at every write, even inside a batch, so a copy is never out of date.
  - **Frames (`shapes.ts`)**: a resize is always computed from the places at the start of the press. Adding small steps up would drift, and an item reduced to nothing could not come back.
  - **Sounds (`sound.ts`)**: computed with Web Audio, without any file. Their brightness comes from filtered noise.
  - **Drag and drop (`dnd.ts`)**: pointer events, since the native HTML drag and drop does not work on touch screens. `dropIndex` converts the neighbors of the drop point into an index of the whole list.
  - **Overlays (`overlay.ts`)**: `modal` and `drawer` use the native `<dialog>`, which handles focus and Escape. They are attached to the root of the app, because moving an open dialog in the DOM closes it.
  - **Built-in drag & canvas support (`onEvent`)**: pointer capture dragging (`on drag(e)`), element-relative coordinates for `on move(e)` and `on dblclick(e)`, and `on enter` keyboard handling.
  - **Safe by default**: all text rendering uses `textContent` (never `innerHTML`), and attributes are limited to an allowlist (`SAFE_PROPS`).
