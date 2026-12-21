# 01 — Motivation and Prior Art

## 1. The Five-Layer Tax of Collaborative Web Apps

Writing a local click counter in JavaScript takes 5 lines. Turning that same counter into a **real-time, offline-capable multiplayer app** forces every team to build and maintain five layers:

1. **UI Layer (Client):** HTML + CSS + reactive framework (React/Vue/Svelte) to project state into the DOM.
2. **Client State & Optimistic UI:** Local stores, optimistic mutations before server ACK, and manual rollback on failure.
3. **Transport Layer:** REST endpoints + WebSockets/SSE, reconnect backoff, offline mutation queues.
4. **Backend & Storage:** Custom server logic, room fan-out, authentication, and database persistence.
5. **Conflict Resolution:** Handling what happens when Alice and Bob upvote, rename, or delete the same card while offline on a train.

As a result, **roughly 90% of a typical collaborative app is synchronization plumbing**, not product logic.

## 2. Prior Art: Why Libraries Alone Are Not Enough

Great tools exist for individual parts of this problem, yet none lift synchronization into the language and compiler itself:

| Approach | Examples | Strengths | Remaining Friction |
|---|---|---|---|
| **Realtime BaaS** | Firebase, Supabase Realtime | Fast onboarding, hosted infrastructure | Weak CRDT semantics for concurrent counters/lists, vendor lock-in, tricky offline conflict handling |
| **CRDT Libraries** | Yjs, Automerge, Loro | Battle-tested math, fast, local-first | Verbose imperative API (`ydoc.getArray('notes').insert(...)`), manual React/DOM bridges, zero compile-time checks |
| **Collab Platforms** | Liveblocks, PartyKit | Hosted presence and rooms out of the box | Paid cloud dependency, verbose SDK hooks layered on top of React |
| **Server-Driven UI** | Phoenix LiveView, Livewire | Single server language, minimal client bundle | **Cannot work offline**: every click requires a network round-trip |
| **SQL Sync Engines** | ElectricSQL, Replicache, Zero | Impressive Postgres ↔ client replication | Requires Postgres, SQL schemas, and server-side mutation handlers — heavy for lightweight or P2P apps |
| **Tierless Languages** | Darklang, Electric Clojure, Imba | Unified client/server authoring or compact syntax | No first-class CRDT inference or ephemeral `presence` semantics in the type/compiler layer |

## 3. Where Weave Breaks New Ground

Weave does not claim to invent new CRDT theory — it **elevates CRDTs and ephemeral presence into first-class compiler primitives**.

Capabilities unlocked specifically by a **compiler** (rather than a JS library):

### A. Static CRDT Inference from Usage
With a library, the author must manually select and wire `Y.Map`, `Y.Array`, and custom counter encodings. In Weave, you write:
```weave
shared votes = 0
action upvote() { votes += 1 }
```
The compiler inspects every write site for `votes` (even across `computed` list filters such as `notes.filter(...)`):
- Only `+=` / `-=` writes → inferred as **`PN-Counter`** (commutative, offline-safe).
- Only `=` writes → inferred as **`LWW-Register`** (HLC-ordered).
- Mixed `=` and `+=` without an explicit `@lww` or `@counter` annotation → **compile-time error `E002`** explaining the distributed conflict and how to resolve it.

### B. Compile-Time Separation of `local`, `shared`, and `presence`
In plain JS, local UI flags, persistent shared entities, and 60 Hz remote cursors are all indistinguishable objects. In Weave:
- `local` never touches the network.
- `presence` is automatically throttled (~30 Hz), never persisted to disk, and removed when peers leave.
- `peers` is enforced **read-only at compile time** (`E001`).
- Mutating `shared` inside a 60 Hz `on move` handler triggers a dedicated performance warning (`W002`).

### C. Direct DOM Updates Without Virtual DOM
Because the compiler knows the exact structure of `view`, it emits direct DOM bindings (`bindText`, `bindValue`, `bindCheckbox`, and `$id`-keyed `mountList` with a live Proxy per item). Remote updates never recreate input elements or steal keyboard focus. After each change, every binding of the view computes its value again, and only writes to the DOM what differs.

### D. Total Transport Agnosticism
A `.wv` source file never mentions HTTP, WebSockets, BroadcastChannel, or IndexedDB. The compiled module plugs into any `SyncTransport` — memory bus for testing and the Playground, `BroadcastChannel` for zero-server multi-tab, or a schema-blind WebSocket relay for cross-device sessions.

## 4. Design Guardrails

- **Keep:** Mathematically verified delta-state CRDTs (1,000-scenario chaotic fuzzing), zero-dependency pure ES2022 compiler/CRDT packages, and instant visual ergonomics (clean built-in CSS theme).
- **Avoid:** Turning `.wv` into a bloated general-purpose JS replacement, adding heavyweight runtime frameworks, or pretending CRDTs replace strict ACID transactions (see honest limits in [03-crdt-and-sync-model.md](03-crdt-and-sync-model.md)).
