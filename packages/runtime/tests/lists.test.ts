import { describe, expect, it } from "vitest";
import { VirtualNetwork } from "@weave/crdt";
import { createApp, type AppSchema, type StorageAdapter } from "../src/index.js";

const schema: AppSchema = {
  shared: {
    notes: {
      kind: "or-list",
      item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" }, votes: { kind: "pn-counter", initial: 0 } } }
    },
    title: { kind: "lww", initial: "" }
  },
  local: {},
  presence: {}
};
const net = () => new VirtualNetwork({ immediate: true });
const join = (on: VirtualNetwork, nodeId: string, storage?: StorageAdapter) =>
  createApp({ name: "x", room: "r", nodeId, schema, transport: on.createTransport(nodeId), storage });
const texts = (app: ReturnType<typeof join>) => app.getSharedList("notes").map(({ text }) => text).join(" ");

describe("a shared list of simple values", () => {
  const tagSchema: AppSchema = { shared: { tags: { kind: "or-list", item: { kind: "lww", initial: null } } }, local: {}, presence: {} };
  const open = (on: VirtualNetwork, nodeId: string) =>
    createApp({ name: "x", room: "r", nodeId, schema: tagSchema, transport: on.createTransport(nodeId) });
  const read = (app: ReturnType<typeof open>): unknown[] => app.getSharedList("tags");

  it("gives them as they are, and finds them by their value", () => {
    const app = open(net(), "alice");
    for (const tag of ["red", "blue", 3, "red"]) app.pushShared("tags", tag);
    expect(read(app)).toEqual(["red", "blue", 3, "red"]);
    app.moveShared("tags", 3, 0);
    expect(read(app)).toEqual([3, "red", "blue", "red"]);
    app.removeShared("tags", "red");
    expect(read(app)).toEqual([3, "blue", "red"]);
    app.removeShared("tags", "unknown");
    app.removeShared("tags", app.getSharedIds("tags")[1]);
    expect(read(app)).toEqual([3, "red"]);
  });

  it("keeps the others, and what someone adds meanwhile, when it is filtered", () => {
    const room = new VirtualNetwork();
    const [alice, bob] = [open(room, "alice"), open(room, "bob")];
    for (const tag of ["a", "b", "a", "c"]) alice.pushShared("tags", tag);
    room.deliverAll();
    const ids = alice.getSharedIds("tags");
    alice.setShared("tags", read(alice).filter((tag) => tag !== "b"));
    expect(alice.getSharedIds("tags")).toEqual([ids[0], ids[2], ids[3]]);
    bob.pushShared("tags", "d");
    room.deliverAll();
    expect([read(alice), read(bob)]).toEqual([["a", "a", "c", "d"], ["a", "a", "c", "d"]]);
    alice.setShared("tags", ["c", "a", "new"]);
    expect(read(alice)).toEqual(["c", "a", "new"]);
  });
});

describe("a shared list read by a program", () => {
  it("is up to date after each write, even in the middle of a batch", () => {
    const app = join(net(), "alice");
    app.batch(() => {
      const id = app.pushShared("notes", { text: "a", votes: 0 });
      expect(texts(app)).toBe("a");
      app.setItemField("notes", id, "text", "b");
      expect(texts(app)).toBe("b");
      app.addItemField("notes", id, "votes", 2);
      expect(app.getSharedList("notes")[0]).toMatchObject({ text: "b", votes: 2, $id: id });
      const second = app.pushShared("notes", { text: "c", votes: 0 });
      app.moveShared("notes", second, 0);
      expect(texts(app)).toBe("c b");
      app.removeShared("notes", id);
      expect(texts(app)).toBe("c");
    });
    app.undo();
    expect(texts(app)).toBe("");
    app.redo();
    expect(texts(app)).toBe("c");
  });

  it("is up to date after what others write, and what was saved", async () => {
    const room = net();
    const [alice, bob] = [join(room, "alice"), join(room, "bob")];
    const id = alice.pushShared("notes", { text: "a", votes: 0 });
    expect([texts(alice), texts(bob)]).toEqual(["a", "a"]);
    bob.setItemField("notes", id, "text", "b");
    expect([texts(alice), texts(bob)]).toEqual(["b", "b"]);

    const storage = { load: async () => alice.doc.state(), save: async () => {} } as unknown as StorageAdapter;
    const later = join(net(), "later", storage);
    expect(texts(later)).toBe("");
    await later.ready;
    expect(texts(later)).toBe("b");
  });

  it("is not damaged by a program that sorts what it reads", () => {
    const app = join(net(), "alice");
    for (const text of ["b", "c", "a"]) app.pushShared("notes", { text, votes: 0 });
    app.getSharedList("notes").reverse();
    app.getSharedList("notes").sort((a, b) => String(a.text).localeCompare(String(b.text)));
    expect(texts(app)).toBe("b c a");
  });

  it("is only copied again when something has changed", () => {
    const app = join(net(), "alice");
    app.pushShared("notes", { text: "a", votes: 0 });
    const [before] = app.getSharedList("notes");
    expect(app.getSharedList("notes")[0]).toBe(before);
    app.setShared("title", "x");
    expect(app.getSharedList("notes")[0]).not.toBe(before);
  });
});
