import { expect, it } from "vitest";
import { UndoManager, VirtualNetwork, WeaveDoc, type CRDTFieldSchema, type FieldPath } from "../src/index.js";

/** Deterministic PRNG (Mulberry32) so any fuzz failure is 100% reproducible from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const schema: Record<string, CRDTFieldSchema> = {
  title: { kind: "lww", initial: "start" },
  score: { kind: "pn-counter", initial: 0 },
  body: { kind: "rga-text", initial: "Once upon" },
  settings: {
    kind: "crdt-map",
    fields: { theme: { kind: "lww", initial: "light" }, size: { kind: "pn-counter", initial: 1 } }
  },
  notes: {
    kind: "or-list",
    item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" }, votes: { kind: "pn-counter", initial: 0 }, memo: { kind: "rga-text", initial: "" } } }
  }
};
/** With items that nobody added. */
const filled = { ...schema, notes: { ...schema.notes!, initial: [{ text: "first", votes: 1, memo: "Remember" }, { text: "second" }] } };

/** Makes one random write. */
function write(doc: WeaveDoc, step: number, pick: (n: number) => number): void {
  const items = doc.getList("notes").items();
  const id = items.length > 0 ? items[pick(items.length)]!.id : "";
  const value = `${doc.nodeId}-${step}`;
  const memo: FieldPath = ["notes", id, "memo"];
  switch (pick(id ? 14 : 7)) {
    case 0:
      return void doc.set("title", value);
    case 1:
      return void doc.add("score", 1 + pick(3));
    case 2:
      return void doc.mapAssign("settings", { theme: value, size: pick(9) });
    case 3:
      return void doc.textSplice("body", pick(doc.getText("body").ids().length + 1), pick(4), pick(2) ? `<${step}>` : "");
    case 4:
      return void doc.textReplace("body", doc.getText("body").value().replace(/[a-m]/, step % 2 ? "" : "#"));
    case 5:
    case 6:
      return void doc.listInsert("notes", pick(items.length + 1), { text: value, votes: pick(3), memo: pick(2) ? `memo ${step}` : "" });
    case 7:
      return void doc.listSetItemField("notes", id, "text", value);
    case 8:
      return void doc.listAddItemField("notes", id, "votes", 1);
    case 9:
      return void doc.listMove("notes", id, pick(items.length));
    case 10:
      return void doc.listRemove("notes", id);
    case 11:
      return void doc.textSplice(memo, pick(doc.getText(memo)!.ids().length + 1), pick(4), pick(2) ? `<${step}>` : "");
    case 12:
      return void doc.listSetItemField("notes", id, "memo", doc.getText(memo)!.value().replace(/[a-m]/, step % 2 ? "" : "#"));
    default:
      doc.batch(() => {
        write(doc, step, pick);
        doc.listAddItemField("notes", id, "votes", 2);
        write(doc, step, pick);
      });
  }
}

it("undoing then redoing everything goes through exactly the same states (500 scenarios)", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rng = mulberry32(seed);
    const pick = (n: number): number => Math.floor(rng() * n);
    let now = 1_700_000_000_000;
    const doc = new WeaveDoc({ nodeId: "alice", room: "fuzz", schema: seed % 2 ? schema : filled, now: () => (now += pick(3)) });
    const history = new UndoManager(doc, { mergeMs: 0 });
    const show = (): string => JSON.stringify([doc.value(), doc.getList("notes").items().map(({ id }) => id)]);

    const states = [show()];
    for (let step = 0; step < 30; step++) {
      write(doc, step, pick);
      if (show() !== states.at(-1)) states.push(show());
    }
    let at = states.length - 1;
    const go = (direction: 1 | -1): void => {
      const expected = states[at + direction];
      expect(direction === 1 ? history.redo() : history.undo(), `seed=${seed}, at=${at}`).toBe(expected !== undefined);
      if (expected === undefined) return;
      at += direction;
      expect(show(), `seed=${seed}, at=${at}`).toBe(expected);
    };
    for (let i = states.length; i > 0; i--) go(-1);
    for (let i = states.length; i > 0; i--) go(1);
    for (let i = 0; i < 60; i++) go(pick(2) ? 1 : -1);
  }
}, 60_000);

it("a peer undoing everything leaves exactly what the others did (500 scenarios)", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rng = mulberry32(seed);
    const pick = (n: number): number => Math.floor(rng() * n);
    const net = new VirtualNetwork();
    const docs = ["alice", "bob", "carol"].map((nodeId) => {
      let now = 1_700_000_000_000 + pick(120_000);
      return new WeaveDoc({ nodeId, room: "fuzz", schema, transport: net.createTransport(nodeId), now: () => (now += pick(5)) });
    });
    const alice = docs[0]!;
    const history = new UndoManager(alice, { mergeMs: 0, limit: Infinity });
    let score = 0;
    const votes = new Map<string, number>();
    const memos = new Map<string, string>();
    const removed = new Set<string>();

    for (let step = 0; step < 40; step++) {
      const doc = docs[pick(3)]!;
      const items = doc.getList<{ votes: number }>("notes").items();
      const id = items.length > 0 ? items[pick(items.length)]!.id : "";
      if (doc === alice) {
        write(alice, step, pick);
        if (pick(5) === 0) history.undo();
        if (pick(8) === 0) history.redo();
      } else if (pick(3) === 0) {
        score += 1;
        doc.add("score", 1);
      } else if (pick(3) === 0 || !id) {
        votes.set(doc.listPush("notes", { text: "theirs", votes: 0 }), 0);
      } else if (pick(3) === 0) {
        // Alone to write there: the order of concurrent passages is not what is checked
        const letter = doc.nodeId[0]!;
        if (votes.has(id)) memos.set(id, (memos.get(id) ?? "") + letter);
        doc.textSplice(["notes", id, "memo"], Infinity, 0, letter);
      } else if (pick(4) === 0) {
        removed.add(id);
        doc.listRemove("notes", id);
      } else {
        if (votes.has(id)) votes.set(id, votes.get(id)! + 1);
        doc.listAddItemField("notes", id, "votes", 1);
      }
      if (pick(3) === 0) net.setOnline(doc.nodeId, !net.isOnline(doc.nodeId));
      while (pick(3) > 0 && net.deliverRandom(rng));
    }
    const sync = (): void => {
      for (const doc of docs) net.setOnline(doc.nodeId, true);
      for (const doc of docs) doc.requestSync();
      net.deliverAll();
    };
    if (pick(2)) sync();
    while (history.undo());
    sync();

    for (const doc of docs) expect(doc.state(), `divergence on seed=${seed}, ${doc.nodeId}`).toEqual(alice.state());
    const left = new Map(alice.getList<{ votes: number; memo: string }>("notes").items().map(({ id, value }) => [id, value.votes]));
    const sorted = (text: string): string => [...text].sort().join("");
    for (const [id, text] of memos) {
      if (removed.has(id)) continue;
      expect(sorted(alice.getText(["notes", id, "memo"])!.value()), `memo of ${id} on seed=${seed}`).toBe(sorted(text));
    }
    expect(alice.value().score, `score on seed=${seed}`).toBe(score);
    expect(alice.value().settings, `settings on seed=${seed}`).toEqual({ theme: "light", size: 1 });
    expect(alice.value().body, `text on seed=${seed}`).toBe("Once upon");
    for (const [id, count] of votes) {
      if (!removed.has(id)) expect(left.get(id), `note ${id} on seed=${seed}`).toBe(count);
    }
    for (const id of left.keys()) expect(votes.has(id), `note of Alice left on seed=${seed}`).toBe(true);
  }
}, 60_000);
