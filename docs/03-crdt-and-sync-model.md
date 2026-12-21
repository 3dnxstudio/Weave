# 03 — CRDT, Synchronization, and Network Model

## 1. Strong Eventual Consistency (SEC)

Every `shared` structure in Weave is a **Delta-State CRDT** whose merge function `merge(A, B)` is mathematically guaranteed to be:

1. **Commutative:** `merge(A, B) == merge(B, A)` — packet arrival order never matters.
2. **Associative:** `merge(merge(A, B), C) == merge(A, merge(B, C))` — network topology (mesh, star, relay, multi-tab) never matters.
3. **Idempotent:** `merge(A, A) == A` — duplicate packets never corrupt state (e.g., retransmitting a `+1` delta still counts once).

This property is verified continuously by `packages/crdt/tests/convergence.fuzz.test.ts` across **1,000 randomized chaotic scenarios** (3–5 peers, ±60 s physical clock drift, Airplane Mode disconnects, packet reordering, duplication, and packet loss).

## 2. Hybrid Logical Clock (HLC)

Device wall clocks (`Date.now()`) can drift by tens of seconds. `packages/crdt/src/hlc.ts` implements a strict **Hybrid Logical Clock**:

```ts
export interface HLC {
  ts: number;     // Max observed physical timestamp (ms)
  count: number;  // Logical counter when physical ms ties
  node: NodeId;   // Unique peer ID for deterministic tie-breaking
}
```

- **Strict total order (`compareHLC`)**: compares `ts`, then `count`, then `node` lexicographically. Concurrent events never tie, so every peer resolves conflicts identically without coordination.
- **Zero sentinel (`ZERO_HLC`)**: `{ ts: 0, count: 0, node: "" }` initializes default LWW fields so out-of-order partial deltas always merge cleanly.
- **Snapshot restore (`mergeState`)**: merging a state moves the local clock past every timestamp it contains, so local writes still win after restoring data written by a peer whose clock runs ahead.
- **Sortable key formatting (`formatHLC`)**: formats `HLC` into fixed-width lexicographical IDs (`000000000010060-000000-alice`) used as immutable item IDs.

## 3. CRDT Primitives

| Primitive | File | Inferred For | State Representation | Merge Rule |
|---|---|---|---|---|
| **`LWWRegister<T>`** | `lww.ts` | Scalars mutated via `=` | `{ kind: "lww", value, clock }` | Keep entry with greater `compareHLC(clock)` |
| **`PNCounter`** | `pn-counter.ts` | Numbers mutated via `+=`/`-=` (or `@counter`) | `{ kind: "pn-counter", initial, pos, neg }` | Pointwise `Math.max` per `nodeId` in `pos` and `neg`; value is `initial + sum(pos) - sum(neg)` |
| **`RGAText`** | `rga-text.ts` | Texts declared with `@text` | `{ kind: "rga-text", runs }` | Union of the characters, each placed after the one it was typed after. Deleted ones stay as marks |
| **`CRDTMap`** | `crdt-map.ts` | Structured objects (`{ text, votes, done }`) | `{ kind: "crdt-map", fields }` | Recursive field-by-field merge (sibling edits never overwrite each other) |
| **`ORList<T>`** | `or-list.ts` | Arrays (`push`, `insert`, `move`, `remove`) | `{ kind: "or-list", entries }` keyed by `itemId` | Recursive item merge + LWW position (`orderKey`, `orderClock`) + **Remove-Wins** tombstones: the latest `deletedAt` and the latest `restored` are kept, and the item is deleted while `deletedAt > restored` |

### Base-62 Fractional Order Keys (`order-key.ts`)
`ORList` assigns every inserted item a base-62 ASCII-ordered fractional `orderKey` strictly between its left and right neighbors (`generateOrderKey(before, after, itemId)`), suffixed with a 3-character deterministic FNV-1a tie-breaker (never ending in `'0'`). This enables:
- Arbitrary `push` and `insert(index, item)` without reindexing the list.
- Deterministic, identical ordering even when two offline peers insert at the exact same index. If two keys collide entirely, the item ID decides, and a later insert between the tied items lands right after them.
- Out-of-order delta resilience: if a vote delta arrives *before* the item's creation delta, `ORList.merge` instantiates the entry from the item schema (`ZERO_HLC` defaults) and converges cleanly once the creation delta arrives.

**Key length.** Keys travel with their items, so sequential inserts count instead of halving the remaining space. The leading digits of a key form a counter: a run of `r` extreme digits (`z` when appending, `0` when prepending) gives the magnitude, followed by `1 + min(r, 4)` digits that move by one per insert:

| Appends | Key shape (before the 3-character suffix) | Total length |
|---|---|---|
| first 30 | `V`, `W`, … `y` | 4 |
| next 3,782 | `z00`, `z01`, … `zyz` | 6 |
| next ~234,000 | `zz000`, … `zzyzz` | 8 |

- Prepending mirrors this downwards (`V` … `1`, then `0zz` … `010`). A run of inserts at one spot inside the list uses the same counter below the shared prefix.
- Between two other neighbors, the key takes the middle digit. Inserts at random positions stay short; the worst case, always inserting between the two most recent items, still grows linearly.
- **Compatibility:** the counter only decides which key is picked. Any base-62 string is a valid neighbor, so keys stored or sent by v0.2.0 and earlier (which halved the space on every append) sort and mix with new ones, and older peers can insert around new keys. Keys already stored are never rewritten: appending after an old 400-character key still yields a key of about 400 characters, but the length stops growing.

### Moving Items (`ORList.move`)
A move only writes a new `orderKey` and the `orderClock` at which it was chosen. The entry keeps its ID and its child CRDT, so it merges independently from concurrent field edits, and the greater `orderClock` wins when two peers move the same item.

- **Delta:** the position alone travels. The fields of an object item are not repeated.
- **Compatibility:** `orderClock` is absent until an item moves for the first time, and an absent clock loses against any other. Lists saved by v0.2.1 and earlier load unchanged, but peers still running these versions ignore moves and keep showing the previous order.

### Initial Content of a List
The items of `shared columns = [{ name: "To do" }]` are created by every peer, with the same ID, order key and clock, earlier than any real one (`initialItemId`). Two peers that start offline therefore have the same items, not two copies, and any later change wins over the initial one. Deleted ones are never forgotten by `compactTombstones`: they would be back the next time the app starts.

### Deleted Items (`ORList.restore`, `ORList.compactTombstones`)
A deleted item stays in the list as a tombstone, with its content, so that a peer that was away does not bring it back.

- **Restoring:** undoing a deletion writes `restored`, the time of the deletion it cancels. A deletion made by someone else at a later time is therefore not canceled. The item keeps its ID and its child CRDT, which went on merging the edits of others while it was deleted.
- **Forgetting:** `doc.compactTombstones(olderThanMs)` drops the items deleted longer ago than that, from every list. Nothing calls it automatically, because of one risk: a peer that has been offline for longer, and never heard about a deletion, brings the item back. Choose a duration longer than anyone stays away, such as a month.
- **Compatibility:** peers still running v0.8.0 or earlier ignore `restored`, and keep a restored item hidden until they are updated.

### Undo and Redo (`UndoManager`)
`new UndoManager(doc)` records each local write with what is needed to take it back. Undoing is a new write like any other, which merges with those of others:

| Local write | Undone by |
|---|---|
| `+=`, `-=` on a counter | The opposite amount |
| `=` on a register, a move | The value, or the position, it had before, only if nobody has written it since |
| `push`, `insert` | Removing the item |
| `remove` | Restoring it |
| Typing in a `@text` | Deleting the characters typed |
| Deleting in a `@text` | Typing the same characters again, each one right after the mark of the old one |

- **Who wrote last** is told by the clock of the register, not by its value. Undoing writes an earlier value under a new clock: the manager remembers that the new clock stands for the former one, so that earlier steps still recognize their own writes.
- **Steps:** a batch, or everything written by an event handler (`app.asOneStep`), is one step. Writes to the same fields or texts less than 500 ms apart join the previous step. So does everything written by the same gesture, such as a drag, whatever the time it takes (`asOneStep(fn, gesture)`). Counters and list changes never do.
- **Pointless steps**, such as a vote on an item that someone has deleted since, are undone too, but `undo()` goes on until something changes on the screen.
- **Checked at random** (`undo.fuzz.test.ts`): undoing then redoing everything goes through exactly the same states, and a peer that undoes everything leaves exactly what the others did.

### Collaborative Text (`RGAText`)
Each character has an identity `[seq, site]` and remembers the one it was typed after (`left`). Characters typed after the same one are ordered by decreasing `seq`, then `site`, so every peer places them identically.

- **Runs:** characters typed in a row are stored and sent as one run, `{ seq, site, left, text }`. A deleted run only keeps its length.
- **Out of order:** a run received before the character it follows waits for it, and is part of the state meanwhile.
- **Sites:** `site` is the peer and the start time of its session. A peer reopened without its data therefore never creates an identity twice.
- **Edits by identity:** a field sends the identities of what it removes and of the character it types after, so an edit stays right even if the text has changed since the field was refreshed.
- **Same place:** two words typed at the same time at the same place are both kept whole, one after the other.
- **Anywhere in the document:** a text can be a variable, a field of a shared object, or a field of a list item (`["notes", itemId, "body"]`). Its edits travel without the rest of the item, and merge whatever happens to the item meanwhile: a move, a deletion, or the undo of this deletion.
- **Initial text:** it has no author, `[1, ""]` for its first character, so that it is the same on every peer. The text given to a new item is in the same case.
- **Compatibility:** a field saved as a register, before it was declared with `@text`, becomes a text when it is read (`RGAText.inherit`). Its characters get the time of the last write as `site`, so several peers that convert the same value create them once. If they had different values, the latest one replaces the others, as the register would have done. What has been typed since is kept. Peers still running the former program ignore the text, and keep showing what they had.
- **Limits:** marks of deleted characters are never removed, and two people correcting the same word at the same time get both corrections.

## 4. Wire Protocol (`WeaveDoc` — Synchronization by Differences)

Defined in `packages/crdt/src/types.ts` and implemented in `packages/crdt/src/doc.ts`:

```ts
export type WireMessage =
  | { type: "DELTA"; room: string; from: NodeId; hlc: HLC; patch: CRDTMapState }
  | { type: "SYNC_REQ"; room: string; from: NodeId; to?: NodeId; hlc: HLC; state: CRDTMapState; digest?: StateDigest }
  | { type: "SYNC_RES"; room: string; from: NodeId; to: NodeId; hlc: HLC; state: CRDTMapState; want?: Wanted }
  | { type: "SYNC_HAVE"; room: string; from: NodeId; hlc: HLC; hash: string }
  | { type: "PRESENCE"; room: string; from: NodeId; data: Record<string, unknown>; ttlMs: number }
  | { type: "PRESENCE_BYE"; room: string; from: NodeId }
  | { type: "SIGNAL"; room: string; from: NodeId; to: NodeId; session: string; description?: object; candidate?: object }
  | { type: "ENCRYPTED"; room: string; from: NodeId; to?: NodeId; iv: string; data: string };
```

- **Normal online operation:** every local mutation emits a minimal `DELTA` patch containing only the modified path.
- **Batches:** `WeaveDoc.batch(fn)` joins the patches of every write made by `fn` (`joinStates` in `join.ts`) and sends a single `DELTA`. Merging it gives the same result as merging the patches one by one.
- **Joining and coming back** (`sync.ts`, `digest.ts`), without sending whole documents:
  1. `requestSync()` sends the **digest** of what the peer has: a hash for each field, and one for every 8 items of a list or so. It weighs less than 2% of a large document.
  2. The first of the others, by identifier, answers at once with the parts that differ, and says which ones it wants to see (`SYNC_RES`). If nothing differs, nobody answers.
  3. The peer sends to everyone the items they lack (`DELTA`), then the hash of what it has now (`SYNC_HAVE`).
  4. The others take their turn, 300 ms one after the other, unless this hash is also theirs. So someone who knows more than the first one still gives it, and nothing is lost if the first one is gone.
- **Peers with a version up to 0.15** send whole documents and expect them (`SYNC_REQ` without `digest`): they get them, and everyone converges.
- **Making room:** the content of an item deleted for more than a day is dropped, except in the page that deleted it, which can still undo it. Its mark goes after 90 days. A peer that comes back after a longer absence, with this item, brings it back for everyone.

- **What is received is checked** (`validate.ts`): the parts of a state that are not valid are left out, and the rest is merged. The same goes for what the browser has saved.
- **Other versions of the program** (`versions.ts`): a field that the program does not declare, or declares as another kind, is kept next to the others (`others`), saved and sent with them. A counter that becomes a register, or the opposite, goes on from its value.
- **Wrong clocks:** a clock more than an hour ahead is not followed, as it would spread to the whole room. A write that replaces what such a clock has written is dated just after it, so that nothing stays locked.

### Local Copy (`IndexedDBStorage`)
- **When:** at once for a first change, then every 150 ms while others keep coming, less often in a large room, and when the page is hidden or closed.
- **One copy for each open page**, so that two tabs that cannot reach each other do not erase what the other has saved. The next page to load joins them, in a single transaction. While the relay cannot be reached, tabs also talk to each other directly (`OfflineTabsTransport`).

### Ephemeral Presence Protocol (`PresenceManager`)
- **Throttled broadcast:** max ~30 Hz (`33 ms` default) to prevent flooding on mouse moves. The last update of a burst is always sent when the window ends.
- **Heartbeat & TTL:** periodic heartbeat every `2 s`; peers silent for `6 s` are automatically pruned.
- **Newcomers:** everyone answers at once to a peer they do not know, so that it does not wait for the next heartbeat to see the others.
- **Hidden pages:** a page that is hidden says so (`__away`), and leaves the role of host.
- **Host (`me.isHost`):** the peer whose ID comes first among those that are not hidden. Everyone computes it from what they receive, without any message. Peers cut off from each other may therefore have a host each.
- **Colors:** when two peers without a chosen color have the same one, the one whose ID comes last takes another that is free.
- **Clean disconnect:** `destroy()` emits `PRESENCE_BYE` so remote cursors disappear immediately.

### Encrypted Rooms (`EncryptedTransport`)
A room whose link ends with `#key=...` is encrypted end to end. Browsers never send this part of an address to a server, so the relay forwards messages it cannot read.

- **Messages:** each one is encrypted with AES-GCM (256 bits) and a new random IV, then sent as `ENCRYPTED`. `from` and `to` stay readable, as the relay needs them, but are authenticated: changing them makes the message unreadable.
- **Name of the room:** the relay gets a name derived from the key. Two keys therefore make two rooms, even under the same name.
- **Saved data:** what a browser saves is kept apart for each key. It is not encrypted there.
- **Never in clear by accident:** altered messages, other keys and messages in clear are ignored. With a damaged key, or on a page without HTTPS, where browsers have no encryption, the app shows an error and does not connect.

**Exposing a relay on the Internet:** see its [options](../packages/relay/README.md#on-the-internet), which limit the size and the rate of messages, the pages that can connect, and who can enter. The one of `weave dev` only accepts the pages that it gives.

What the relay still sees: random peer identifiers, their IP address, when they are connected, and the number, size and time of the messages. What encryption does not do: anyone with the link can read and write, and a key cannot be withdrawn. To exclude someone, open a room with a new link.

## 5. Pluggable Transport Layer

`WeaveDoc` and `PresenceManager` depend only on a 4-method `SyncTransport` interface:

```ts
export interface SyncTransport {
  connect(room: string, nodeId: NodeId): void;
  send(message: WireMessage): void;
  onMessage(handler: (message: WireMessage) => void): () => void;
  disconnect(): void;
}
```

| Transport | Status | Use Case |
|---|---|---|
| `VirtualNetwork` (`@weave/crdt`) | **Implemented (M0)** | Deterministic unit tests & 1,000-scenario chaos fuzzing |
| `PlaygroundNetwork` (`@weave/playground`) | **Implemented (M2)** | Live browser split-screen with latency slider, jitter, Airplane Mode & byte logs |
| `BroadcastChannelTransport` (`@weave/runtime`) | **Implemented (M1)** | Zero-server synchronization across real browser tabs on the same origin |
| `OfflineTabsTransport` (`@weave/runtime`) | **Implemented** | Around the others, in apps built with a relay: links the tabs of a browser while the relay cannot be reached |
| `WebSocketRelayTransport` (`@weave/runtime`) | **Implemented (M3)** | Cross-device collaboration (PC ↔ phone) via schema-blind `@weave/relay` with auto-reconnect |
| `EncryptedTransport` (`@weave/runtime`) | **Implemented (M4)** | Encrypts what goes through another transport, with the key of the link |
| `WebRTCTransport` (`@weave/runtime`) | **Implemented (M4)** | Direct connections between browsers, over another transport that puts them in touch |

The last two wrap another transport. An app built with every option stacks them in this order, so that the relay can read neither the messages nor what puts the browsers in touch:

```text
WeaveDoc, PresenceManager
        │
WebRTCTransport ◄───────── directly ─────────► other browsers
        │  what puts peers in touch, and everything else when one is not connected directly
EncryptedTransport            (if the link has a #key=...)
        │
WebSocketRelayTransport ◄──── @weave/relay ───► other browsers
```

### Direct Connections (`WebRTCTransport`)
With `--p2p`, two browsers that meet through the relay open a connection between them:

```mermaid
sequenceDiagram
    participant A as Alice
    participant R as Relay
    participant B as Bob
    B->>R: SYNC_REQ, PRESENCE
    R->>A: SYNC_REQ, PRESENCE
    Note over A: "alice" comes before "bob":<br/>Alice calls, Bob never does
    A->>R: SIGNAL (offer, candidates)
    R->>B: SIGNAL (offer, candidates)
    B->>R: SIGNAL (answer, candidates)
    R->>A: SIGNAL (answer, candidates)
    A->>B: Direct connection open
    A->>B: DELTA, PRESENCE
    B->>A: DELTA, PRESENCE
    Note over A,B: If it breaks: back to the relay, SYNC_REQ,<br/>and another attempt 30 s later
```

- **All or nothing:** edits and presence leave the relay once every known peer is connected directly. If one is not, everyone uses the relay, so that nobody misses a message or gets it twice. `SYNC_REQ` always goes through the relay too, which is how a newcomer is noticed.
- **Cuts:** what was on its way when a connection breaks is lost, so both sides sync again. A connection gets 3 s to come back by itself.
- **Without the relay:** peers already connected go on if it stops. Nobody new can join until it is back.
- **Across networks:** by default, browsers of different networks usually cannot connect directly. `--ice stun:<server>` helps them, but some networks never allow it: they stay on the relay.
- **Privacy:** a direct connection shows the IP address of a user to the others in the room, and a STUN server sees it too. This is why it is an option. The relay always sees the address of those who connect to it, even in an encrypted room.
- **Large rooms:** above 8 other peers, everything stays on the relay, as each one would have to send its edits to all the others.

## 6. Honest Limits & Security Boundaries

Weave is explicit about where CRDTs are **not** the right tool:
- **Strict global invariants** (bank balances, single-seat ticketing, globally unique usernames): CRDTs provide eventual consistency, not linearizable transactions. Those domains require an authoritative backend.
- **Untrusted write authorization:** in a pure client-to-client room, a malicious client could craft arbitrary deltas. An encrypted room (`#key=...`) limits this to the people who have its link. Finer rights, such as read-only access, need an authoritative backend.
- **Rich text and very long documents:** `@text` merges plain text, without bold or links, and its whole state travels when a peer joins. Other texts bound to `input`/`textarea` keep the last write as a whole (`LWWRegister`), which suits titles and short notes.
