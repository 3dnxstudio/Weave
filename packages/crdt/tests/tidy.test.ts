import { describe, expect, it } from "vitest";
import { UndoManager, WeaveDoc, digestOf, hashOfDigest, type CRDTFieldSchema, type CRDTMapState } from "../src/index.js";

const DAY = 86_400_000;
let now = 1_700_000_000_000;
const schema: Record<string, CRDTFieldSchema> = {
  notes: { kind: "or-list", item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" }, votes: { kind: "pn-counter", initial: 0 }, body: { kind: "rga-text", initial: "" } } } },
  tags: { kind: "or-list", item: { kind: "lww", initial: null } }
};
const open = (nodeId: string, saved?: CRDTMapState): WeaveDoc => {
  const doc = new WeaveDoc({ nodeId, room: "r", schema, now: () => now });
  if (saved) doc.mergeState(saved);
  return doc;
};
const size = (doc: WeaveDoc): number => JSON.stringify(doc.state()).length;
const both = (a: WeaveDoc, b: WeaveDoc): void => {
  a.mergeState(b.state());
  b.mergeState(a.state());
};

describe("items deleted long ago", () => {
  it("lose their content first, then their mark", () => {
    const doc = open("a");
    for (let i = 0; i < 100; i++) {
      doc.listRemove("notes", doc.listPush("notes", { text: "temporary", votes: 1, body: "A long text ".repeat(20) }));
      doc.listRemove("tags", doc.listPush("tags", "a tag"));
    }
    doc.listPush("notes", { text: "kept", votes: 2 });
    const next = open("b", doc.state());
    const before = size(next);
    expect(next.dropDeletedContent(DAY)).toBe(0);
    now += 2 * DAY;
    expect(next.dropDeletedContent(DAY)).toBe(200);
    expect(next.dropDeletedContent(DAY)).toBe(0);
    expect(size(next)).toBeLessThan(before / 2);
    expect(next.value()).toEqual({ notes: [{ text: "kept", votes: 2, body: "" }], tags: [] });

    now += 90 * DAY;
    expect(next.compactTombstones(90 * DAY)).toBe(200);
    expect(size(next)).toBeLessThan(1000);
    expect(next.value()).toEqual(doc.value());
  });

  it("do not come back from a peer that still has them, nor make it send them again", () => {
    const [a, b] = [open("a"), open("b")];
    const id = a.listPush("notes", { text: "x", votes: 0 });
    both(a, b);
    a.listRemove("notes", id);
    both(a, b);
    now += 2 * DAY;
    expect(b.dropDeletedContent(DAY)).toBe(1);
    expect(hashOfDigest(digestOf(b.state(), now))).toBe(hashOfDigest(digestOf(a.state(), now)));
    both(a, b);
    expect([a.value().notes, b.value().notes]).toEqual([[], []]);
    expect(b.dropDeletedContent(DAY)).toBe(1); // It has received the content again: drops it again
  });

  it("can still be brought back whole by the page that deleted them", () => {
    const [a, b] = [open("a"), open("b")];
    const history = new UndoManager(a, { now: () => now });
    const id = a.listPush("notes", { text: "Mine", votes: 3, body: "Hello" });
    both(a, b);
    now += 1000;
    a.listRemove("notes", id);
    both(a, b);
    now += 2 * DAY;
    expect([a.dropDeletedContent(DAY), b.dropDeletedContent(DAY)]).toEqual([0, 1]);
    history.undo();
    both(a, b);
    for (const doc of [a, b]) expect(doc.value().notes).toEqual([{ text: "Mine", votes: 3, body: "Hello" }]);
  });
});
