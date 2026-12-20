import { describe, expect, it } from "vitest";
import { initialItemId, UndoManager, VirtualNetwork, WeaveDoc, type CRDTFieldSchema } from "../src/index.js";

const schema: Record<string, CRDTFieldSchema> = {
  columns: {
    kind: "or-list",
    item: { kind: "crdt-map", fields: { name: { kind: "lww", initial: "" }, votes: { kind: "pn-counter", initial: 0 } } },
    initial: [
      { name: "To do", votes: 0 },
      { name: "Doing", votes: 2 },
      { name: "Done", votes: 0 }
    ]
  }
};

describe("a list with an initial content", () => {
  const start = (net: VirtualNetwork, nodeId: string, now = 1000) => {
    const doc = new WeaveDoc({ nodeId, room: "r", schema, transport: net.createTransport(nodeId), now: () => now++ });
    const names = () => (doc.value().columns as Array<{ name: string }>).map(({ name }) => name).join(", ");
    return { doc, names };
  };

  it("is the same for everyone, without duplicates, even when they start offline", () => {
    const net = new VirtualNetwork();
    const [alice, bob] = [start(net, "alice"), start(net, "bob", 5000)];
    expect(alice.names()).toBe("To do, Doing, Done");
    expect(alice.doc.getList("columns").items().map(({ id }) => id)).toEqual([0, 1, 2].map(initialItemId));

    alice.doc.listSetItemField("columns", initialItemId(0), "name", "Ideas");
    alice.doc.listAddItemField("columns", initialItemId(1), "votes", 1);
    bob.doc.listMove("columns", initialItemId(2), 0);
    bob.doc.listAddItemField("columns", initialItemId(1), "votes", 1);
    bob.doc.listInsert("columns", 2, { name: "Review", votes: 0 });
    net.deliverAll();
    expect(alice.names()).toBe("Done, Ideas, Review, Doing");
    expect(alice.doc.value()).toMatchObject({ columns: { 3: { votes: 4 } } });
    expect(bob.doc.state()).toEqual(alice.doc.state());
  });

  it("can be changed, deleted and undone like any other, and stays so after a restart", () => {
    const net = new VirtualNetwork({ immediate: true });
    const alice = start(net, "alice");
    const history = new UndoManager(alice.doc, { mergeMs: 0 });
    alice.doc.listSetItemField("columns", initialItemId(0), "name", "Ideas");
    alice.doc.listRemove("columns", initialItemId(1));
    expect(alice.names()).toBe("Ideas, Done");

    const again = start(new VirtualNetwork(), "alice-2");
    again.doc.mergeState(alice.doc.state());
    expect(again.names()).toBe("Ideas, Done");

    history.undo();
    history.undo();
    expect(alice.names()).toBe("To do, Doing, Done");
  });

  it("never forgets that one of them was deleted", () => {
    const { doc, names } = start(new VirtualNetwork(), "alice");
    const added = doc.listPush("columns", { name: "Added", votes: 0 });
    doc.listRemove("columns", added);
    doc.listRemove("columns", initialItemId(0));
    expect(doc.compactTombstones(-Infinity)).toBe(1);

    const again = start(new VirtualNetwork(), "alice-2");
    again.doc.mergeState(doc.state());
    expect([names(), again.names()]).toEqual(["Doing, Done", "Doing, Done"]);
  });
});
