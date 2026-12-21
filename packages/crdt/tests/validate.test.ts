import { describe, expect, it } from "vitest";
import { MAX_CLOCK_DRIFT_MS, VirtualNetwork, WeaveDoc, cleanState, type CRDTFieldSchema, type CRDTMapState, type WireMessage } from "../src/index.js";

const NOW = 1_700_000_000_000;
const schema: Record<string, CRDTFieldSchema> = {
  title: { kind: "lww", initial: "Empty" },
  votes: { kind: "pn-counter", initial: 0 },
  plan: { kind: "rga-text", initial: "" },
  notes: { kind: "or-list", item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" } } } }
};
const at = (ts: number) => ({ ts, count: 0, node: "z" });
const entry = (id: string, more: object = {}) => ({
  id,
  orderKey: "V1",
  item: { kind: "crdt-map", fields: { text: { kind: "lww", value: id, clock: at(1) } } },
  deleted: false,
  deletedAt: null,
  ...more
});
const fields = (value: Record<string, unknown>) => ({ kind: "crdt-map", fields: value }) as CRDTMapState;
const open = (now = NOW, nodeId = "a") => new WeaveDoc({ nodeId, room: "r", schema, now: () => now });

describe("what comes from elsewhere is checked", () => {
  it.each([
    ["nothing", null],
    ["no fields", { kind: "crdt-map", fields: null }],
    ["another kind", { kind: "lww", value: 1, clock: at(1) }],
    ["an unknown kind", fields({ title: { kind: "magic" } })],
    ["no clock", fields({ title: { kind: "lww", value: 1 } })],
    ["an absurd time", fields({ title: { kind: "lww", value: 1, clock: at(1e300) } })],
    ["a time that is not a number", fields({ title: { kind: "lww", value: 1, clock: at("1" as never) } })],
    ["a negative total", fields({ votes: { kind: "pn-counter", initial: 0, pos: { z: -1 }, neg: {} } })],
    ["a total without limit", fields({ votes: { kind: "pn-counter", initial: 0, pos: { z: Infinity }, neg: {} } })],
    ["an endless deletion", fields({ plan: { kind: "rga-text", runs: [{ seq: 1, site: "z", left: null, deleted: 1e12 }] } })],
    ["an entry without item", fields({ notes: { kind: "or-list", entries: { q: {} } } })],
    ["an entry under another name", fields({ notes: { kind: "or-list", entries: { q: entry("other") } } })],
    ["an impossible place", fields({ notes: { kind: "or-list", entries: { q: entry("q", { orderKey: "é" }) } } })]
  ])("ignores %s", (_, state) => {
    const doc = open();
    expect(doc.mergeState(state as CRDTMapState)).toBe(false);
    expect(doc.value()).toEqual({ title: "Empty", votes: 0, plan: "", notes: [] });
    expect(doc.getClock().ts).toBe(NOW);
  });

  it("keeps what is right around a wrong part", () => {
    const doc = open();
    doc.mergeState(
      fields({
        title: { kind: "lww", value: "Right", clock: at(1) },
        votes: { kind: "pn-counter" },
        notes: { kind: "or-list", entries: { a: entry("a"), b: {}, c: entry("c", { deletedAt: 3 }) } }
      })
    );
    expect(doc.value()).toEqual({ title: "Right", votes: 0, plan: "", notes: [{ text: "a" }] });
  });

  it("does not reach the prototype of an object", () => {
    const state = JSON.parse(`{"kind":"crdt-map","fields":{"__proto__":{"kind":"lww","value":1,"clock":{"ts":1,"count":0,"node":"z"}}}}`) as unknown;
    expect(cleanState(state)).toEqual({ kind: "crdt-map", fields: {} });
  });

  it("does not copy a state without any fault, nor nest forever", () => {
    const state = open().state();
    expect(cleanState(state)).toBe(state);
    let deep: unknown = { kind: "crdt-map", fields: {} };
    for (let i = 0; i < 5000; i++) deep = { kind: "crdt-map", fields: { a: deep } };
    expect(() => cleanState(deep)).not.toThrow();
  });

  it("ignores a message without a valid time", () => {
    const net = new VirtualNetwork();
    const doc = new WeaveDoc({ nodeId: "a", room: "r", schema, transport: net.createTransport("a") });
    const other = net.createTransport("b");
    other.connect("r", "b");
    other.send({ type: "DELTA", room: "r", from: "b", patch: fields({ title: { kind: "lww", value: "x", clock: at(1) } }) } as WireMessage);
    expect(() => net.deliverAll()).not.toThrow();
    expect(doc.value().title).toBe("Empty");
  });
});

describe("a clock that is years ahead", () => {
  const YEARS = 10 * 365 * 86_400_000;
  const ahead = (): WeaveDoc => {
    const doc = open(NOW + YEARS, "future");
    doc.set("title", "From the future");
    for (const text of ["One", "Two"]) doc.listPush("notes", { text });
    doc.listMove("notes", doc.getList("notes").items()[1]!.id, 0);
    return doc;
  };

  it("does not carry the one of the others away", () => {
    const doc = open();
    doc.mergeState(ahead().state());
    doc.set("title", "Mine");
    expect(doc.getClock().ts).toBeLessThanOrEqual(NOW + MAX_CLOCK_DRIFT_MS);
  });

  it("does not prevent anyone from changing, moving, deleting or restoring what it wrote", () => {
    const [doc, future] = [open(), ahead()];
    doc.mergeState(future.state());
    expect(doc.value().title).toBe("From the future");
    doc.set("title", "Mine");
    const [first, second] = doc.getList("notes").items();
    expect(doc.listMove("notes", first!.id, 1)).toBe(true);
    expect(doc.listRemove("notes", second!.id)).toBe(true);
    future.mergeState(doc.state());
    expect(future.value()).toMatchObject({ title: "Mine", notes: [{ text: "Two" }] });

    // Deleted, brought back, then deleted again
    future.listRemove("notes", first!.id);
    const deletion = future.getList("notes").state().entries[first!.id]!.deletedAt!;
    future.listRestore("notes", first!.id, deletion);
    doc.mergeState(future.state());
    expect(doc.listRemove("notes", first!.id)).toBe(true);
    expect(doc.value().notes).toEqual([]);
  });

  it("is followed when it is only a little early", () => {
    const doc = open();
    const early = open(NOW + 60_000, "early");
    early.set("title", "Early");
    doc.mergeState(early.state());
    expect(doc.getClock().ts).toBe(NOW + 60_000);
  });
});
