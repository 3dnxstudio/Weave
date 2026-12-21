import { describe, expect, it } from "vitest";
import { WeaveDoc, VirtualNetwork, joinStates, type CRDTFieldSchema, type CRDTMapState } from "../src/index.js";

type Schema = Record<string, CRDTFieldSchema>;
const lww = (initial: unknown): CRDTFieldSchema => ({ kind: "lww", initial });
const counter = (initial = 0): CRDTFieldSchema => ({ kind: "pn-counter", initial });
const text = (initial = ""): CRDTFieldSchema => ({ kind: "rga-text", initial });
const listOf = (fields: Schema): CRDTFieldSchema => ({ kind: "or-list", item: { kind: "crdt-map", fields } });

let pages = 0;
/** Opens a page with this version of the program, on what is saved. */
function open(schema: Schema, saved?: CRDTMapState): WeaveDoc {
  const openedAt = 1e12 + ++pages * 1000;
  const doc = new WeaveDoc({ nodeId: `page-${pages}`, room: "r", schema, now: () => openedAt });
  if (saved) doc.mergeState(JSON.parse(JSON.stringify(saved)) as CRDTMapState);
  return doc;
}

describe("a program that changes keeps what its rooms hold", () => {
  it("brings back a variable that was renamed, then renamed back", () => {
    const before = open({ notes: listOf({ text: lww("") }) });
    before.listPush("notes", { text: "Buy bread" });
    const renamed = open({ ideas: listOf({ text: lww("") }) }, before.state());
    renamed.listPush("ideas", { text: "Another" });
    expect(renamed.value()).toEqual({ ideas: [{ text: "Another" }] });
    const back = open({ notes: listOf({ text: lww("") }) }, renamed.state());
    expect(back.value()).toEqual({ notes: [{ text: "Buy bread" }] });
  });

  it("brings back a field of the items of a list, even after a move or an edit", () => {
    const before = open({ notes: listOf({ text: lww(""), votes: counter() }) });
    const id = before.listPush("notes", { text: "Buy bread", votes: 2 });
    before.listPush("notes", { text: "Second", votes: 0 });
    const renamed = open({ notes: listOf({ title: lww("none"), votes: counter() }) }, before.state());
    expect(renamed.getList("notes").value()[0]).toEqual({ title: "none", votes: 2 });
    renamed.listMove("notes", id, 1);
    renamed.listAddItemField("notes", id, "votes", 1);
    const back = open({ notes: listOf({ text: lww(""), votes: counter() }) }, renamed.state());
    expect(back.getList("notes").value()[1]).toEqual({ text: "Buy bread", votes: 3 });
  });

  it("goes on from the same number when a counter becomes a register, and the other way round", () => {
    const first = open({ n: counter() });
    for (let i = 0; i < 5; i++) first.add("n", 1);
    const second = open({ n: lww(0) }, first.state());
    expect(second.value().n).toBe(5);
    second.set("n", 6);
    const third = open({ n: counter() }, second.state());
    expect(third.value().n).toBe(6);
    third.add("n", 4);
    const fourth = open({ n: lww(0) }, third.state());
    expect(fourth.value().n).toBe(6); // Its last write wins over what is counted since: known limit
    expect(open({ n: counter() }, fourth.state()).value().n).toBe(10);
  });

  it("goes on from the same text when @text is added or removed", () => {
    const first = open({ plan: lww("Plan") });
    first.set("plan", "Plan for Friday");
    const second = open({ plan: text("Plan") }, first.state());
    second.textSplice("plan", 15, 0, "!");
    expect(second.value().plan).toBe("Plan for Friday!");
    const third = open({ plan: lww("Plan") }, second.state());
    expect(third.value().plan).toBe("Plan for Friday!");
    third.set("plan", "Nothing");
    expect(open({ plan: lww("Plan") }, third.state()).value().plan).toBe("Nothing");
  });

  it("uses the new initial value of what nobody has changed", () => {
    expect(open({ n: lww(10) }, open({ n: counter() }).state()).value().n).toBe(10);
    expect(open({ n: counter(10) }, open({ n: lww(0) }).state()).value().n).toBe(10);
    expect(open({ n: lww("New") }, open({ n: text("Old") }).state()).value().n).toBe("New");
  });

  it("does not mix values that have nothing in common", () => {
    const before = open({ a: listOf({ x: lww(0) }), b: { kind: "crdt-map", fields: { x: lww(0) } } });
    before.listPush("a", { x: 1 });
    before.mapSetField("b", "x", 2);
    const after = open({ a: lww(null), b: listOf({ x: lww(0) }) }, before.state());
    expect(after.value()).toEqual({ a: null, b: [] });
    expect(open({ a: listOf({ x: lww(0) }) }, after.state()).value()).toEqual({ a: [{ x: 1 }] });
  });

  it("does not grow when the same states come again", () => {
    const before = open({ plan: text(), old: listOf({ body: text() }) });
    before.textSplice("plan", 0, 0, "Hello");
    before.textEdit(["old", before.listPush("old", { body: "Note" }), "body"], null, [], "My ");
    const after = open({ plan: lww("") }, before.state());
    const size = JSON.stringify(after.state()).length;
    const stored = joinStates(before.state(), after.state());
    for (let i = 0; i < 3; i++) expect(after.mergeState(stored)).toBe(false);
    expect(JSON.stringify(after.state()).length).toBe(size);
  });
});

it("peers with different versions of a program converge, whatever they do (300 scenarios)", () => {
  const versions: Schema[] = [
    { n: counter(), title: lww("T"), list: listOf({ text: lww(""), votes: counter() }) },
    { n: lww(0), title: text("T"), list: listOf({ text: text(), votes: lww(0) }) },
    { n: counter(), name: lww(""), list: listOf({ label: lww(""), votes: counter() }) }
  ];
  for (let seed = 1; seed <= 300; seed++) {
    let state = seed * 7919;
    const random = (max: number): number => (state = (state * 48271) % 2147483647) % max;
    const net = new VirtualNetwork();
    const docs = Array.from({ length: 6 }, (_, i) => {
      const nodeId = `p${i}`;
      return new WeaveDoc({ nodeId, room: "r", schema: versions[i % 3]!, transport: net.createTransport(nodeId), now: () => 1e12 + i * 500 });
    });
    for (let step = 0; step < 25; step++) {
      const doc = docs[random(docs.length)]!;
      const field = Object.keys(versions[docs.indexOf(doc) % 3]!)[random(3)]!;
      const ids = doc.getList("list").items().map((item) => item.id);
      const id = ids[random(ids.length || 1)];
      const node = doc.root.get(field);
      if (node.kind === "pn-counter") doc.add(field, 1 + random(3));
      else if (node.kind === "lww") doc.set(field, field === "n" ? random(100) : `v${step}`);
      else if (node.kind === "rga-text") doc.textSplice(field, random(4), random(3), `${step}`);
      else if (!id || random(3) === 0) doc.listPush("list", { votes: 1 });
      else if (random(4) === 0) doc.listRemove("list", id);
      else if (random(2) === 0) doc.listMove("list", id, random(ids.length));
      else if (docs.indexOf(doc) % 3 === 1) doc.listSetItemField("list", id, "votes", random(50));
      else doc.listAddItemField("list", id, "votes", 1);
      if (random(3) === 0) net.setOnline(doc.nodeId, !net.isOnline(doc.nodeId));
      if (random(2) === 0) net.deliverAll();
    }
    for (const doc of docs) net.setOnline(doc.nodeId, true);
    const sync = (): void => {
      for (const doc of docs) doc.requestSync();
      net.deliverAll();
    };
    sync();
    for (const i of [0, 1, 2]) expect(docs[i + 3]!.value(), `value, seed ${seed}, version ${i}`).toEqual(docs[i]!.value());
    // A text that took over a register keeps marks of its former values, which only go out with the next exchange
    sync();
    for (const i of [0, 1, 2]) expect(docs[i + 3]!.state(), `state, seed ${seed}, version ${i}`).toEqual(docs[i]!.state());
    const all = docs.map((doc) => doc.state()).reduce((a, b) => joinStates(a, b));
    versions.forEach((schema, i) => expect(open(schema, all).value(), `reload, seed ${seed}`).toEqual(docs[i]!.value()));
  }
}, 60_000);
