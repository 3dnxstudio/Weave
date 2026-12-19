import { describe, expect, it } from "vitest";
import {
  CRDTMap,
  LWWRegister,
  ORList,
  PNCounter,
  VirtualNetwork,
  WeaveDoc,
  createNodeFromSchema,
  generateOrderKey,
  type CRDTFieldSchema
} from "../src/index.js";

describe("LWWRegister", () => {
  it("satisfies commutativity, associativity, and idempotence", () => {
    const sA = { kind: "lww" as const, value: "Alice", clock: { ts: 100, count: 0, node: "alice" } };
    const sB = { kind: "lww" as const, value: "Bob", clock: { ts: 100, count: 0, node: "bob" } };
    const sC = { kind: "lww" as const, value: "Claire", clock: { ts: 95, count: 5, node: "claire" } };

    const r1 = new LWWRegister("");
    r1.merge(sA);
    r1.merge(sB);
    r1.merge(sC);

    const r2 = new LWWRegister("");
    r2.merge(sC);
    r2.merge(sB);
    r2.merge(sA);
    r2.merge(sB); // idempotent duplicate

    expect(r1.value()).toBe("Bob"); // "bob" > "alice" tie-break
    expect(r1.state()).toEqual(r2.state());
  });
});

describe("PNCounter", () => {
  it("merges offline votes without loss and ignores duplicate network deltas", () => {
    const alice = new PNCounter(2);
    const bob = new PNCounter(2);

    const deltaAlice = alice.increment("alice", 1)!;
    const deltaBob = bob.increment("bob", 1)!;

    // Cross-delivery plus duplicate retransmission
    alice.merge(deltaBob);
    alice.merge(deltaBob);
    bob.merge(deltaAlice);
    bob.merge(deltaAlice);

    expect(alice.value()).toBe(4);
    expect(bob.value()).toBe(4);
    expect(alice.state()).toEqual(bob.state());
  });

  it("handles decrements and non-zero initial values (e.g. qty = 1)", () => {
    const a = new PNCounter(1);
    const b = new PNCounter(1);

    const d1 = a.add(2, "alice")!;
    const d2 = b.add(-1, "bob")!;
    const d3 = b.add(3, "bob")!;

    a.merge(d2);
    a.merge(d3);
    b.merge(d1);

    expect(a.value()).toBe(5); // 1 + 2 - 1 + 3
    expect(b.value()).toBe(5);
  });
});

describe("order-key", () => {
  it("maintains strict ordering across 50 repeated midpoint insertions", () => {
    const keys: string[] = [generateOrderKey(null, null, "init-a"), generateOrderKey("V111", null, "init-b")];
    keys.sort();

    for (let i = 0; i < 50; i++) {
      const mid = generateOrderKey(keys[0]!, keys[1]!, `peer-${i}`);
      expect(mid > keys[0]!).toBe(true);
      expect(mid < keys[1]!).toBe(true);
      keys.splice(1, 0, mid);
    }

    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
  });
});

describe("CRDTMap & ORList", () => {
  const noteSchema: CRDTFieldSchema = {
    kind: "crdt-map",
    fields: {
      text: { kind: "lww", initial: "" },
      votes: { kind: "pn-counter", initial: 0 }
    }
  };

  it("merges a concurrent text edit and upvote on the same item", () => {
    const listA = new ORList<{ text: string; votes: number }>(noteSchema, createNodeFromSchema);
    const listB = new ORList<{ text: string; votes: number }>(noteSchema, createNodeFromSchema);

    const { id, delta: pushDelta } = listA.push(
      { text: "Initial idea", votes: 0 },
      { ts: 1000, count: 0, node: "alice" }
    );
    listB.merge(pushDelta);

    // Offline: Alice edits text while Bob upvotes +1
    const nodeA = listA.getEntryNode(id) as CRDTMap;
    const nodeB = listB.getEntryNode(id) as CRDTMap;

    const editDelta = listA.wrapItemDelta(
      id,
      nodeA.setField("text", "Refined idea", { ts: 1010, count: 0, node: "alice" })!
    )!;
    const voteDelta = listB.wrapItemDelta(id, nodeB.addField("votes", 1, "bob")!)!;

    listA.merge(voteDelta);
    listB.merge(editDelta);

    expect(listA.value()).toEqual([{ text: "Refined idea", votes: 1 }]);
    expect(listB.value()).toEqual([{ text: "Refined idea", votes: 1 }]);
    expect(listA.state()).toEqual(listB.state());
  });

  it("converges even when an upvote delta arrives BEFORE the item creation delta", () => {
    const listA = new ORList<{ text: string; votes: number }>(noteSchema, createNodeFromSchema);
    const listB = new ORList<{ text: string; votes: number }>(noteSchema, createNodeFromSchema);

    const { id, delta: createDelta } = listA.push(
      { text: "Created by Alice", votes: 0 },
      { ts: 2000, count: 0, node: "alice" }
    );
    const nodeA = listA.getEntryNode(id) as CRDTMap;
    const voteDelta = listA.wrapItemDelta(id, nodeA.addField("votes", 1, "alice")!)!;

    // Bob receives the vote BEFORE the creation (out-of-order network)
    listB.merge(voteDelta);
    listB.merge(createDelta);

    expect(listB.value()).toEqual([{ text: "Created by Alice", votes: 1 }]);
    expect(listB.state()).toEqual(listA.state());
  });

  it("enforces Remove-Wins when a remove races with a concurrent edit", () => {
    const listA = new ORList<{ text: string; votes: number }>(noteSchema, createNodeFromSchema);
    const listB = new ORList<{ text: string; votes: number }>(noteSchema, createNodeFromSchema);

    const { id, delta } = listA.push(
      { text: "To be deleted", votes: 0 },
      { ts: 1000, count: 0, node: "alice" }
    );
    listB.merge(delta);

    const removeDelta = listA.remove(id, { ts: 1005, count: 0, node: "alice" })!;
    const nodeB = listB.getEntryNode(id) as CRDTMap;
    const editDelta = listB.wrapItemDelta(
      id,
      nodeB.setField("text", "Edited concurrently", { ts: 1020, count: 0, node: "bob" })!
    )!;

    listA.merge(editDelta);
    listB.merge(removeDelta);

    expect(listA.value()).toEqual([]);
    expect(listB.value()).toEqual([]);
    expect(listA.state()).toEqual(listB.state());
  });
});

describe("WeaveDoc + VirtualNetwork (offline ideas.wv scenario)", () => {
  const ideasSchema: Record<string, CRDTFieldSchema> = {
    title: { kind: "lww", initial: "Brainstorm" },
    notes: {
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          text: { kind: "lww", initial: "" },
          votes: { kind: "pn-counter", initial: 0 }
        }
      }
    }
  };

  it("converges cleanly after Airplane Mode, concurrent adds, and double upvotes", () => {
    const net = new VirtualNetwork();
    let tAlice = 10_000;
    let tBob = 10_000;

    const alice = new WeaveDoc({
      nodeId: "alice",
      room: "brainstorm-1",
      schema: ideasSchema,
      transport: net.createTransport("alice"),
      now: () => (tAlice += 10)
    });
    const bob = new WeaveDoc({
      nodeId: "bob",
      room: "brainstorm-1",
      schema: ideasSchema,
      transport: net.createTransport("bob"),
      now: () => (tBob += 10)
    });

    net.deliverAll();

    // Shared initial note with 2 votes
    const sharedNoteId = alice.listPush("notes", { text: "Great idea", votes: 2 });
    net.deliverAll();
    expect(bob.value().notes).toEqual([{ text: "Great idea", votes: 2 }]);

    // Alice enters Airplane Mode
    net.setOnline("alice", false);

    // Offline: Alice adds a note, renames the title, and upvotes +1
    alice.listPush("notes", { text: "Airplane note", votes: 0 });
    alice.set("title", "Brainstorm V2");
    alice.listAddItemField("notes", sharedNoteId, "votes", 1);

    // Simultaneously: Bob adds a note and upvotes +1 on the same card
    bob.listPush("notes", { text: "From Bob", votes: 0 });
    bob.listAddItemField("notes", sharedNoteId, "votes", 1);
    net.deliverAll();

    // Each peer sees its optimistic local count (3 each)
    expect((alice.value().notes as Array<{ votes: number }>)[0]!.votes).toBe(3);
    expect((bob.value().notes as Array<{ votes: number }>)[0]!.votes).toBe(3);

    // Alice reconnects and initiates 1-RTT bidirectional sync
    net.setOnline("alice", true);
    alice.requestSync();
    net.deliverAll();

    // Exact convergence: 3 notes, V2 title, and votes = 4 (2 + 1 + 1)
    expect(alice.state()).toEqual(bob.state());
    expect(alice.value().title).toBe("Brainstorm V2");
    const notes = alice.value().notes as Array<{ text: string; votes: number }>;
    expect(notes).toHaveLength(3);
    expect(notes.find((n) => n.text === "Great idea")?.votes).toBe(4);
    expect(notes.some((n) => n.text === "Airplane note")).toBe(true);
    expect(notes.some((n) => n.text === "From Bob")).toBe(true);
  });
});

describe("WeaveDoc clock after restoring a snapshot", () => {
  const T = 1_700_000_000_000;

  it("lets local writes win over a restored write from a peer whose clock runs ahead", () => {
    const schema: Record<string, CRDTFieldSchema> = { title: { kind: "lww", initial: "" } };
    const ahead = new WeaveDoc({ nodeId: "bob", room: "r", schema, now: () => T + 60_000 });
    ahead.set("title", "from Bob");

    const restored = new WeaveDoc({ nodeId: "alice", room: "r", schema, now: () => T });
    restored.mergeState(ahead.state());
    expect(restored.set("title", "from Alice")).toBe(true);
    expect(restored.value().title).toBe("from Alice");
  });

  it("finds the latest timestamp inside list items and tombstones", () => {
    const schema: Record<string, CRDTFieldSchema> = {
      notes: { kind: "or-list", item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" } } } }
    };
    let now = T + 60_000;
    const ahead = new WeaveDoc({ nodeId: "bob", room: "r", schema, now: () => now });
    const kept = ahead.listPush("notes", { text: "a" });
    const removed = ahead.listPush("notes", { text: "b" });
    now += 1000;
    ahead.listRemove("notes", removed);

    const restored = new WeaveDoc({ nodeId: "alice", room: "r", schema, now: () => T });
    restored.mergeState(ahead.state());
    expect(restored.getClock().ts).toBe(now);
    expect(restored.listSetItemField("notes", kept, "text", "edited")).toBe(true);
  });
});
