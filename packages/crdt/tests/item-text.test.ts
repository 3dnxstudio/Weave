import { describe, expect, it } from "vitest";
import { UndoManager, VirtualNetwork, WeaveDoc, type CRDTFieldSchema, type CRDTMapState, type FieldPath } from "../src/index.js";

const schemaWith = (body: CRDTFieldSchema, initial: unknown[] = []): Record<string, CRDTFieldSchema> => ({
  notes: { kind: "or-list", item: { kind: "crdt-map", fields: { x: { kind: "lww", initial: 0 }, body } }, initial },
  page: { kind: "crdt-map", fields: { body } }
});
const TEXT = schemaWith({ kind: "rga-text", initial: "" });
/** The same app before its field became a text. */
const REGISTER = schemaWith({ kind: "lww", initial: "" });

let clock = 1000;
const open = (nodeId: string, schema = TEXT, net?: VirtualNetwork): WeaveDoc =>
  new WeaveDoc({ nodeId, room: "r", schema, transport: net?.createTransport(nodeId), now: () => ++clock });
const saved = (doc: WeaveDoc): CRDTMapState => JSON.parse(JSON.stringify(doc.state()));
const note = (doc: WeaveDoc, index = 0): { id: string; value: { x: number; body: string } } =>
  doc.getList<{ x: number; body: string }>("notes").items()[index]!;
const bodyOf = (id: string): FieldPath => ["notes", id, "body"];

describe("texts in the items of a list", () => {
  it("merge what two people write offline in a note, while a third one moves it", () => {
    const net = new VirtualNetwork();
    const docs = ["alice", "bob", "carol"].map((nodeId) => open(nodeId, TEXT, net));
    const [alice, bob, carol] = docs as [WeaveDoc, WeaveDoc, WeaveDoc];
    const id = alice.listPush("notes", { x: 0, body: "Buy bread" });
    alice.listPush("notes", { x: 50, body: "Other" });
    net.deliverAll();

    for (const doc of docs) net.setOnline(doc.nodeId, false);
    alice.textSplice(bodyOf(id), 0, 0, "Today: ");
    bob.textSplice(bodyOf(id), 9, 0, " and milk");
    carol.batch(() => {
      carol.listSetItemField("notes", id, "x", 120);
      carol.listMove("notes", id, 1);
    });
    for (const doc of docs) net.setOnline(doc.nodeId, true);
    for (const doc of docs) doc.requestSync();
    net.deliverAll();

    for (const doc of docs) {
      expect(doc.value().notes).toEqual([{ x: 50, body: "Other" }, { x: 120, body: "Today: Buy bread and milk" }]);
      expect(doc.state()).toEqual(alice.state());
    }
  });

  it("send what was typed, not the whole text nor the rest of the item", () => {
    const net = new VirtualNetwork();
    const alice = open("alice", TEXT, net);
    const id = alice.listPush("notes", { x: 7, body: "A long text" });
    const sent: string[] = [];
    const spy = net.createTransport("spy");
    spy.onMessage((message) => sent.push(JSON.stringify(message)));
    spy.connect("r", "spy");
    alice.textSplice(bodyOf(id), 11, 0, "!");
    net.deliverAll();
    const delta = sent.find((message) => message.includes("DELTA"))!;
    expect(delta).toContain('"text":"!"');
    expect(delta).not.toContain("A long text");
    expect(delta).not.toContain('"x"');
  });

  it("accept an edit received before the item itself", () => {
    const alice = open("alice");
    const before = saved(alice);
    const id = alice.listPush("notes", { x: 1, body: "ab" });
    const created = saved(alice);
    const deltas: CRDTMapState[] = [];
    alice.attachTransport({
      connect() {},
      disconnect() {},
      onMessage: () => () => {},
      send: (message) => void (message.type === "DELTA" && deltas.push(message.patch))
    });
    alice.textSplice(bodyOf(id), 2, 0, "c");
    const late = open("late");
    for (const state of [before, deltas[0]!, created]) late.mergeState(state);
    expect(late.value()).toEqual(alice.value());
    expect(late.state()).toEqual(alice.state());
  });

  it("start with the text of the initial items, the same for everyone", () => {
    const schema = schemaWith({ kind: "rga-text", initial: "" }, [{ x: 1, body: "Welcome" }]);
    const [a, b] = [open("a", schema), open("b", schema)];
    a.textSplice(bodyOf(note(a).id), 7, 0, "!");
    b.textSplice(bodyOf(note(b).id), 0, 0, "* ");
    a.mergeState(saved(b));
    b.mergeState(saved(a));
    for (const doc of [a, b]) expect(doc.value().notes).toEqual([{ x: 1, body: "* Welcome!" }]);
  });

  it("change only what differs when the field is assigned, in an item as in an object", () => {
    const [a, b] = [open("a"), open("b")];
    const id = a.listPush("notes", { body: "one two" });
    a.mapAssign("page", { body: "one two" });
    b.mergeState(saved(a));
    a.listSetItemField("notes", id, "body", "ONE two");
    a.mapSetField("page", "body", "ONE two");
    b.listSetItemField("notes", id, "body", "one two three");
    b.mapAssign("page", { body: "one two three" });
    a.mergeState(saved(b));
    expect(note(a).value.body).toBe("ONE two three");
    expect(a.value().page).toEqual({ body: "ONE two three" });
    expect(a.listSetItemField("notes", id, "body", "ONE two three")).toBe(false);
  });

  it("travel with the rest of a batch", () => {
    const net = new VirtualNetwork();
    const [a, b] = [open("a", TEXT, net), open("b", TEXT, net)];
    net.deliverAll();
    let updates = 0;
    b.subscribe(() => updates++);
    a.batch(() => {
      const id = a.listPush("notes", { x: 1, body: "ab" });
      a.textSplice(bodyOf(id), 1, 0, "-");
      a.textSplice(bodyOf(id), 3, 0, "!");
    });
    net.deliverAll();
    expect(updates).toBe(1);
    expect(note(b).value.body).toBe("a-b!");
  });

  it("ignore an item that does not exist, and refuse a field of another kind", () => {
    const doc = open("a");
    const before = doc.state();
    expect(doc.getText(bodyOf("nobody"))).toBeNull();
    expect(doc.textSplice(bodyOf("nobody"), 0, 0, "x")).toEqual([]);
    expect(doc.textReplace(bodyOf("nobody"), "x")).toBe(false);
    expect(doc.textRetype(bodyOf("nobody"), ["1@a"], "x")).toEqual([]);
    expect(doc.state()).toEqual(before);
    const id = doc.listPush("notes", { body: "a" });
    expect(() => doc.getText(["notes", id, "x"])).toThrow("not a text");
  });
});

describe("undo in the text of an item", () => {
  it("takes back what was typed here, and nothing else", () => {
    const [a, b] = [open("a"), open("b")];
    const history = new UndoManager(a, { mergeMs: 0 });
    const id = a.listPush("notes", { x: 0, body: "bread" });
    a.textSplice(bodyOf(id), 0, 0, "fresh ");
    b.mergeState(saved(a));
    b.textSplice(bodyOf(id), 11, 0, ", milk");
    a.mergeState(saved(b));
    expect(history.undo()).toBe(true);
    expect(note(a).value.body).toBe("bread, milk");
    expect(history.redo()).toBe(true);
    expect(note(a).value.body).toBe("fresh bread, milk");
    history.undo();
    history.undo();
    expect(a.value().notes).toEqual([]);
    history.redo();
    expect(note(a).value.body).toBe("bread, milk");
  });

  it("brings a deleted note back with what others wrote in it meanwhile", () => {
    const [a, b] = [open("a"), open("b")];
    const history = new UndoManager(a);
    const id = a.listPush("notes", { body: "bread" });
    b.mergeState(saved(a));
    a.listRemove("notes", id);
    b.textSplice(bodyOf(id), 5, 0, ", milk");
    a.mergeState(saved(b));
    expect(a.value().notes).toEqual([]);
    history.undo();
    expect(note(a).value.body).toBe("bread, milk");
  });

  it("is one step for a word, and another one for the next note", () => {
    const doc = open("a");
    const [first, second] = [doc.listPush("notes", { body: "" }), doc.listPush("notes", { body: "" })];
    const history = new UndoManager(doc, { mergeMs: 1000 });
    [..."abc"].forEach((ch, i) => doc.textSplice(bodyOf(first), i, 0, ch));
    [..."de"].forEach((ch, i) => doc.textSplice(bodyOf(second), i, 0, ch));
    const bodies = (): string[] => (doc.value().notes as Array<{ body: string }>).map(({ body }) => body);
    history.undo();
    expect(bodies()).toEqual(["abc", ""]);
    history.undo();
    expect(bodies()).toEqual(["", ""]);
  });
});

describe("rooms saved before a field became a text", () => {
  /** Opens with `@text` what `docs` had saved without it. */
  const reopen = (...docs: WeaveDoc[]): WeaveDoc[] =>
    docs.map((doc) => {
      const next = open(`${doc.nodeId}2`);
      next.mergeState(saved(doc));
      return next;
    });

  it("keep what was written, once, even if several people open them", () => {
    const [a, b] = [open("a", REGISTER), open("b", REGISTER)];
    const id = a.listPush("notes", { x: 5, body: "Buy bread" });
    a.mapSetField("page", "body", "Plan");
    b.mergeState(saved(a));
    const [c, d] = reopen(a, b) as [WeaveDoc, WeaveDoc];
    expect(note(c).value).toEqual({ x: 5, body: "Buy bread" });
    c.textSplice(bodyOf(id), 9, 0, "!");
    d.textSplice(bodyOf(id), 0, 0, "1. ");
    c.mergeState(saved(d));
    d.mergeState(saved(c));
    for (const doc of [c, d]) expect(doc.value()).toEqual({ notes: [{ x: 5, body: "1. Buy bread!" }], page: { body: "Plan" } });
    expect(d.state()).toEqual(c.state());
  });

  it("also for a variable", () => {
    const before = new WeaveDoc({ nodeId: "a", room: "r", schema: { body: { kind: "lww", initial: "Start" } } });
    const schema: Record<string, CRDTFieldSchema> = { body: { kind: "rga-text", initial: "Start" } };
    const untouched = new WeaveDoc({ nodeId: "b", room: "r", schema });
    untouched.mergeState(saved(before));
    expect(untouched.value()).toEqual({ body: "Start" });
    before.set("body", "Something else");
    const after = new WeaveDoc({ nodeId: "c", room: "r", schema });
    after.mergeState(saved(before));
    after.mergeState(saved(before));
    untouched.mergeState(saved(after));
    for (const doc of [after, untouched]) expect(doc.value()).toEqual({ body: "Something else" });
  });

  it("keep the last value written, and what has been typed since", () => {
    const [a, b] = [open("a", REGISTER), open("b", REGISTER)];
    const id = a.listPush("notes", { body: "first" });
    b.mergeState(saved(a));
    b.listSetItemField("notes", id, "body", "second"); // Never sent to `a`
    for (const last of ["second", ""]) {
      if (!last) b.listSetItemField("notes", id, "body", "");
      const [c, d] = reopen(a, b) as [WeaveDoc, WeaveDoc];
      c.textSplice(bodyOf(id), 5, 0, " [typed]");
      const other = open("other");
      for (const doc of [d, c]) other.mergeState(saved(doc));
      c.mergeState(saved(d));
      d.mergeState(saved(c));
      for (const doc of [c, d, other]) {
        expect(note(doc).value.body).toBe(`${last} [typed]`);
        expect(doc.state()).toEqual(c.state());
      }
    }
  });

  it("give the initial items the text of the program, unless someone had changed it", () => {
    const before = open("a", schemaWith({ kind: "lww", initial: "" }, [{ body: "Welcome" }, { body: "Hello" }]));
    before.listSetItemField("notes", note(before, 1).id, "body", "Bonjour");
    const after = open("b", schemaWith({ kind: "rga-text", initial: "" }, [{ body: "Welcome back" }, { body: "Hello" }]));
    after.mergeState(saved(before));
    expect([note(after, 0).value.body, note(after, 1).value.body]).toEqual(["Welcome back", "Bonjour"]);
  });
});
