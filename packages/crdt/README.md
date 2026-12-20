# @weave/crdt

Data that several people change at the same time, even offline, and that always merges the same way: registers, counters, maps, ordered lists and collaborative text, with a shared document, undo, and a network simulator for tests. It has no dependency, and runs in browsers and in Node.

```ts
import { UndoManager, WeaveDoc } from "@weave/crdt";

const doc = new WeaveDoc({ nodeId: "alice", room: "demo", schema: { likes: { kind: "pn-counter", initial: 0 } } });
const history = new UndoManager(doc);
doc.add("likes", 1);
history.undo();
```

Part of [Weave](https://github.com/3dnxstudio/Weave), a multiplayer-first, offline-first web language.
