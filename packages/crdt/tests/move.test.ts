import { describe, expect, it } from "vitest";
import {
  createNodeFromSchema,
  CRDTMap,
  joinStates,
  VirtualNetwork,
  WeaveDoc,
  type CRDTFieldSchema,
  type CRDTMapState,
  type ORListState,
  type SyncTransport,
  type WireMessage
} from "../src/index.js";

const schema: Record<string, CRDTFieldSchema> = {
  title: { kind: "lww", initial: "" },
  score: { kind: "pn-counter", initial: 0 },
  cards: {
    kind: "or-list",
    item: {
      kind: "crdt-map",
      fields: {
        name: { kind: "lww", initial: "" },
        column: { kind: "lww", initial: "todo" },
        votes: { kind: "pn-counter", initial: 0 }
      }
    }
  },
  tags: { kind: "or-list", item: { kind: "lww", initial: null } }
};

interface Card {
  name: string;
  column: string;
  votes: number;
}

const names = (doc: WeaveDoc): string => doc.getList<Card>("cards").value().map((c) => c.name).join("");
const idOf = (doc: WeaveDoc, name: string): string =>
  doc.getList<Card>("cards").items().find((i) => i.value.name === name)!.id;

/** Two connected peers that both see the cards `letters`, with a shared clock. */
function twoPeers(letters: string) {
  const net = new VirtualNetwork({ immediate: true });
  let t = 1000;
  const open = (nodeId: string) =>
    new WeaveDoc({ nodeId, room: "r", schema, transport: net.createTransport(nodeId), now: () => (t += 10) });
  const alice = open("alice");
  const bob = open("bob");
  for (const name of letters) alice.listPush("cards", { name, column: "todo", votes: 0 });
  const offline = (...writes: Array<() => void>): void => {
    for (const id of ["alice", "bob"]) net.setOnline(id, false);
    for (const write of writes) write();
    for (const id of ["alice", "bob"]) net.setOnline(id, true);
    alice.requestSync();
    bob.requestSync();
  };
  return { alice, bob, offline };
}

describe("WeaveDoc.listMove", () => {
  it("puts any item at any index, on every peer, without changing its ID", () => {
    for (let from = 0; from < 5; from++) {
      for (let to = 0; to < 5; to++) {
        const { alice, bob } = twoPeers("abcde");
        const expected = [..."abcde"];
        const [moved] = expected.splice(from, 1);
        expected.splice(to, 0, moved!);
        const id = idOf(alice, moved!);

        expect(alice.listMove("cards", id, to)).toBe(from !== to);
        expect(names(alice), `${from} -> ${to}`).toBe(expected.join(""));
        expect(names(bob)).toBe(names(alice));
        expect(idOf(bob, moved!)).toBe(id);
      }
    }
  });

  it("clamps the index, and ignores an unknown or removed item", () => {
    const { alice } = twoPeers("abc");
    alice.listMove("cards", idOf(alice, "a"), Infinity);
    expect(names(alice)).toBe("bca");
    alice.listMove("cards", idOf(alice, "a"), -5);
    expect(names(alice)).toBe("abc");
    expect(() => alice.listMove("cards", idOf(alice, "a"), NaN)).toThrow(/not a number/);
    expect(alice.listMove("cards", "nope", 0)).toBe(false);
    const removed = idOf(alice, "b");
    alice.listRemove("cards", removed);
    expect(alice.listMove("cards", removed, 0)).toBe(false);
    expect(names(alice)).toBe("ac");
  });

  it("keeps the edits and votes made offline by another peer on the moved item", () => {
    const { alice, bob, offline } = twoPeers("abc");
    const id = idOf(alice, "c");
    offline(
      () => alice.listMove("cards", id, 0),
      () => bob.listSetItemField("cards", id, "name", "C"),
      () => bob.listAddItemField("cards", id, "votes", 1),
      () => alice.listAddItemField("cards", id, "votes", 1)
    );
    for (const doc of [alice, bob]) {
      expect(names(doc)).toBe("Cab");
      expect(doc.getList<Card>("cards").value()[0]!.votes).toBe(2);
    }
  });

  it("applies the latest of two concurrent moves of the same item", () => {
    const { alice, bob, offline } = twoPeers("abcd");
    const id = idOf(alice, "a");
    offline(
      () => alice.listMove("cards", id, 3),
      () => bob.listMove("cards", id, 1)
    );
    expect(names(alice)).toBe("bacd");
    expect(names(bob)).toBe("bacd");
  });

  it("lets a removal win over a concurrent move", () => {
    const { alice, bob, offline } = twoPeers("abc");
    const id = idOf(alice, "b");
    offline(
      () => bob.listRemove("cards", id),
      () => alice.listMove("cards", id, 0)
    );
    expect(names(alice)).toBe("ac");
    expect(alice.state()).toEqual(bob.state());
  });

  it("converges when a move arrives before the insertion of its item", () => {
    const sent: WireMessage[] = [];
    const recorder: SyncTransport = {
      connect() {},
      disconnect() {},
      send: (message) => void sent.push(structuredClone(message)),
      onMessage: () => () => {}
    };
    let t = 1000;
    const alice = new WeaveDoc({ nodeId: "alice", room: "r", schema, transport: recorder, now: () => ++t });
    for (const name of "ab") alice.listPush("cards", { name, column: "todo", votes: 1 });
    alice.listMove("cards", idOf(alice, "b"), 0);

    const bob = new WeaveDoc({ nodeId: "bob", room: "r", schema });
    for (const message of sent.reverse()) if (message.type === "DELTA") bob.mergeState(message.patch);
    expect(bob.state()).toEqual(alice.state());
    expect(names(bob)).toBe("ba");
  });

  it("reads lists saved or sent by versions without moves", () => {
    const { alice } = twoPeers("abc");
    const old = structuredClone(alice.state());
    for (const entry of Object.values((old.fields.cards as ORListState).entries)) {
      expect(entry).not.toHaveProperty("orderClock"); // same format as before until an item moves
    }
    alice.listMove("cards", idOf(alice, "c"), 0);
    alice.mergeState(old); // a peer running an earlier version sends its positions back
    expect(names(alice)).toBe("cab");
  });

  it("wins over a move restored from a peer whose clock runs ahead", () => {
    const ahead = new WeaveDoc({ nodeId: "ahead", room: "r", schema, now: () => 9_000_000 });
    for (const name of "abc") ahead.listPush("cards", { name, column: "todo", votes: 0 });
    ahead.listMove("cards", idOf(ahead, "a"), 2);

    const late = new WeaveDoc({ nodeId: "late", room: "r", schema, now: () => 1000 });
    late.mergeState(ahead.state());
    expect(late.listMove("cards", idOf(late, "a"), 0)).toBe(true);
    ahead.mergeState(late.state());
    expect(names(ahead)).toBe("abc");
  });

  it("moves items that are plain values", () => {
    const { alice, bob } = twoPeers("");
    const ids = ["x", "y", "z"].map((tag) => alice.listPush("tags", tag));
    alice.listMove("tags", ids[2]!, 0);
    expect(bob.getList("tags").value()).toEqual(["z", "x", "y"]);
  });
});

describe("WeaveDoc.batch", () => {
  function recordedDoc() {
    const deltas: CRDTMapState[] = [];
    let t = 1000;
    const transport: SyncTransport = {
      connect() {},
      disconnect() {},
      send: (message) => void (message.type === "DELTA" && deltas.push(structuredClone(message.patch))),
      onMessage: () => () => {}
    };
    const doc = new WeaveDoc({ nodeId: "alice", room: "r", schema, transport, now: () => ++t });
    let notifications = 0;
    doc.subscribe(() => notifications++);
    return { doc, deltas, notifications: () => notifications };
  }

  it("sends one delta and notifies once, even when nested", () => {
    const { doc, deltas, notifications } = recordedDoc();
    doc.batch(() => {
      const id = doc.listPush("cards", { name: "a", column: "todo", votes: 0 });
      doc.batch(() => {
        doc.listSetItemField("cards", id, "column", "done");
        doc.listAddItemField("cards", id, "votes", 2);
      });
      doc.listPush("cards", { name: "b", column: "todo", votes: 0 });
      doc.listMove("cards", id, 1);
      doc.set("title", "x");
      doc.set("title", "y");
      doc.add("score", 2);
      doc.add("score", -1);
    });
    expect(deltas).toHaveLength(1);
    expect(notifications()).toBe(1);

    const peer = new WeaveDoc({ nodeId: "bob", room: "r", schema });
    peer.mergeState(deltas[0]!);
    expect(peer.value()).toEqual(doc.value());
    expect(names(peer)).toBe("ba");
  });

  it("sends nothing when nothing was written", () => {
    const { doc, deltas, notifications } = recordedDoc();
    expect(doc.batch(() => 42)).toBe(42);
    expect(deltas).toHaveLength(0);
    expect(notifications()).toBe(0);
  });

  it("keeps and sends the writes made before an error", () => {
    const { doc, deltas } = recordedDoc();
    expect(() =>
      doc.batch(() => {
        doc.set("title", "kept");
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(deltas).toHaveLength(1);
    doc.set("title", "after");
    expect(deltas).toHaveLength(2);
  });

  it("joins deltas exactly as if they were merged one after the other, in any order", () => {
    const { doc, deltas } = recordedDoc();
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 16807) % 2147483647) % n;
    for (let i = 0; i < 300; i++) {
      const items = doc.getList("cards").items();
      const id = items[random(Math.max(1, items.length))]?.id;
      const kind = random(7);
      if (kind === 0 || !id) doc.listInsert("cards", random(5), { name: `n${i}`, column: "todo", votes: random(2) });
      else if (kind === 1) doc.listMove("cards", id, random(items.length));
      else if (kind === 2) doc.listSetItemField("cards", id, "column", `c${i}`);
      else if (kind === 3) doc.listAddItemField("cards", id, "votes", random(2) ? 1 : -1);
      else if (kind === 4) doc.listRemove("cards", id);
      else if (kind === 5) doc.add("score", random(5) - 2);
      else doc.set("title", `t${i}`);
    }
    const replica = (patches: CRDTMapState[]): CRDTMapState => {
      const root = new CRDTMap(schema, createNodeFromSchema);
      for (const patch of patches) root.merge(patch);
      return root.state();
    };
    const reversed = [...deltas].reverse();
    expect(replica([deltas.reduce(joinStates)])).toEqual(doc.state());
    expect(replica([reversed.reduce(joinStates)])).toEqual(doc.state());
    expect(replica(reversed)).toEqual(doc.state());
  });
});
