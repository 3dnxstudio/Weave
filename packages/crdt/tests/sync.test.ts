import { describe, expect, it } from "vitest";
import {
  VirtualNetwork,
  WeaveDoc,
  compareWith,
  digestOf,
  hashOfDigest,
  isDigest,
  isWanted,
  pickWanted,
  type CRDTFieldSchema,
  type CRDTMapState,
  type SyncTurns,
  type WireMessage
} from "../src/index.js";

const NOW = 1e12;
const schema: Record<string, CRDTFieldSchema> = {
  title: { kind: "lww", initial: "" },
  votes: { kind: "pn-counter", initial: 0 },
  plan: { kind: "rga-text", initial: "" },
  shapes: { kind: "or-list", item: { kind: "crdt-map", fields: { x: { kind: "lww", initial: 0 }, label: { kind: "lww", initial: "" } } } }
};

/** A room whose messages are counted, and whose time only goes on when told to. */
function room(withTurns = true) {
  const sent: Array<{ type: string; from: string; to: string; size: number }> = [];
  const net = new VirtualNetwork({ onPacket: ({ to, message }) => sent.push({ type: message.type, from: message.from, to, size: JSON.stringify(message).length }) });
  const timers: Array<{ at: number; run: () => void }> = [];
  let now = 1_700_000_000_000;
  const syncTurns: SyncTurns = {
    ms: 300,
    later(run, ms) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer) >>> 0, 1);
    }
  };
  return {
    net,
    sent,
    timers,
    join(nodeId: string, saved?: CRDTMapState): WeaveDoc {
      const doc = new WeaveDoc({ nodeId, room: "r", schema, now: () => now, ...(withTurns && { syncTurns }) });
      if (saved) doc.mergeState(saved);
      doc.attachTransport(net.createTransport(nodeId));
      return doc;
    },
    /** Everyone says that they are there, as presence does. */
    greet(docs: WeaveDoc[]): void {
      for (const { nodeId } of docs) {
        const transport = net.createTransport(nodeId);
        transport.send({ type: "PRESENCE", room: "r", from: nodeId, data: {}, ttlMs: 6000 });
      }
      net.deliverAll();
      sent.length = 0;
    },
    wait(ms: number): void {
      const end = now + ms;
      for (;;) {
        net.deliverAll();
        const next = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
    },
    /** Size of the messages of the synchronization. */
    traffic: () => sent.filter(({ type }) => type !== "PRESENCE").reduce((total, { size }) => total + size, 0)
  };
}

const fill = (doc: WeaveDoc, count: number): void =>
  doc.batch(() => {
    for (let i = 0; i < count; i++) doc.listPush("shapes", { x: i, label: `shape ${i}` });
  });
const expectSame = (docs: WeaveDoc[]): void => {
  for (const doc of docs) expect(doc.state()).toEqual(docs[0]!.state());
};

describe("someone who joins or comes back", () => {
  it("gets the document once, whatever the number of peers", () => {
    const { join, greet, wait, sent, traffic } = room();
    const docs = Array.from({ length: 10 }, (_, i) => join(`p${i}`));
    fill(docs[0]!, 500);
    wait(5000);
    greet(docs);

    const newcomer = join("new");
    wait(5000);
    expectSame([...docs, newcomer]);
    expect(sent.filter(({ type }) => type === "SYNC_RES")).toEqual([expect.objectContaining({ from: "p0", to: "new" })]);
    expect(traffic()).toBeLessThan(1.1 * JSON.stringify(docs[0]!.state()).length);
  });

  it("only exchanges what has changed on both sides", () => {
    const { join, greet, wait, net, traffic } = room();
    const docs = ["a", "b", "c", "d"].map((id) => join(id));
    fill(docs[0]!, 1000);
    wait(5000);
    greet(docs);
    const [a, b, c, d] = docs as [WeaveDoc, WeaveDoc, WeaveDoc, WeaveDoc];
    const ids = a.getList("shapes").items().map((item) => item.id);

    net.setOnline("d", false);
    d.listSetItemField("shapes", ids[10]!, "label", "while away");
    d.listPush("shapes", { x: 1, label: "added while away" });
    d.add("votes", 2);
    b.listRemove("shapes", ids[500]!);
    c.set("title", "Meanwhile");
    b.add("votes", 1);
    wait(100);
    greet([a, b, c]);

    net.setOnline("d", true);
    d.requestSync();
    wait(5000);
    expectSame(docs);
    expect(d.value()).toMatchObject({ title: "Meanwhile", votes: 3 });
    expect(traffic()).toBeLessThan(0.25 * JSON.stringify(a.state()).length);
  });

  it("exchanges nothing more than digests when nothing has changed", () => {
    const { join, greet, wait, sent } = room();
    const docs = ["a", "b", "c"].map((id) => join(id));
    fill(docs[0]!, 200);
    wait(5000);
    greet(docs);
    docs[2]!.requestSync();
    wait(5000);
    expect(new Set(sent.map(({ type }) => type))).toEqual(new Set(["SYNC_REQ"]));
  });

  it("is answered by the next one when the first has gone, or lacks something", () => {
    const { join, greet, wait, net } = room();
    const docs = ["a", "b", "c"].map((id) => join(id));
    fill(docs[0]!, 20);
    wait(5000);
    greet(docs);
    net.setOnline("a", false); // Without saying it
    const newcomer = join("new");
    wait(5000);
    expectSame([docs[1]!, docs[2]!, newcomer]);

    // `c` alone knows something, for example because a message was lost
    docs[2]!.detachTransport();
    docs[2]!.set("title", "Only here");
    docs[2]!.attachTransport(net.createTransport("c"));
    net.setOnline("b", true);
    while (net.dropRandom(() => 0));
    greet([docs[1]!, docs[2]!, newcomer]);
    newcomer.requestSync();
    wait(5000);
    expect(newcomer.value().title).toBe("Only here");
  });

  it("does not leave anything behind when it stops", () => {
    const { join, greet, wait, timers, net } = room();
    const docs = ["a", "b"].map((id) => join(id));
    fill(docs[0]!, 5);
    wait(5000);
    greet(docs);
    join("new");
    net.deliverAll();
    docs[1]!.detachTransport();
    expect(timers).toHaveLength(0);
  });
});

describe("a peer with a version up to 0.15", () => {
  /** Speaks as they do: whole documents, and nothing about what it does not know. */
  function former(net: VirtualNetwork, nodeId: string): WeaveDoc {
    const doc = new WeaveDoc({ nodeId, room: "r", schema });
    const transport = net.createTransport(nodeId);
    const send = (message: object): void => transport.send({ ...message, room: "r", from: nodeId, hlc: doc.getClock() } as WireMessage);
    transport.onMessage((message) => {
      if (message.type === "DELTA") doc.mergeState(message.patch);
      if (message.type === "SYNC_REQ") {
        doc.mergeState(message.state);
        send({ type: "SYNC_RES", to: message.from, state: doc.state() });
      }
      if (message.type === "SYNC_RES" && message.to === nodeId) doc.mergeState(message.state);
    });
    transport.connect("r", nodeId);
    doc.requestSync = () => send({ type: "SYNC_REQ", state: doc.state() });
    return doc;
  }

  it.each(["a", "z"])("still converges with the others, as %s", (id) => {
    const { join, net, wait } = room();
    const [old, recent, other] = [former(net, id), join("m"), join("n")];
    old.set("title", "From the former version");
    old.listPush("shapes", { x: 1, label: "old" });
    recent.listPush("shapes", { x: 2, label: "recent" });
    recent.requestSync();
    wait(5000);
    expectSame([old, recent, other]);

    net.setOnline(id, false);
    old.add("votes", 1);
    recent.add("votes", 1);
    wait(1000);
    net.setOnline(id, true);
    old.requestSync();
    wait(5000);
    expectSame([old, recent, other]);
    expect(old.value().votes).toBe(2);
  });
});

it("converges when peers answer in turn, after lost messages and long absences (400 scenarios)", () => {
  for (let seed = 1; seed <= 400; seed++) {
    let state = seed * 7919;
    const random = (max: number): number => (state = (state * 48271) % 2147483647) % max;
    const { join, net, wait, greet } = room();
    const docs = Array.from({ length: 3 + random(4) }, (_, i) => join(`p${i}`));
    for (let step = 0; step < 40; step++) {
      const doc = docs[random(docs.length)]!;
      const ids = doc.getList("shapes").items().map((item) => item.id);
      const id = ids[random(ids.length || 1)];
      const action = random(8);
      if (action === 0) doc.set("title", `t${step}`);
      else if (action === 1) doc.add("votes", 1);
      else if (action === 2) doc.textSplice("plan", random(5), random(3), `${step}`);
      else if (action === 3 && id) doc.listRemove("shapes", id);
      else if (action === 4 && id) doc.listSetItemField("shapes", id, "x", step);
      else if (action === 5) {
        net.setOnline(doc.nodeId, !net.isOnline(doc.nodeId));
        if (net.isOnline(doc.nodeId)) doc.requestSync();
      } else doc.listPush("shapes", { x: step, label: "" });
      if (random(4) === 0) net.dropRandom(() => random(100) / 100);
      if (random(3) === 0) wait(random(800));
    }
    wait(5000);
    for (const doc of docs) net.setOnline(doc.nodeId, true);
    if (random(2) === 0) greet(docs);
    for (const doc of docs) doc.requestSync();
    wait(10_000);
    for (const doc of docs) expect(doc.state(), `seed ${seed}, ${doc.nodeId}`).toEqual(docs[0]!.state());
  }
}, 60_000);

describe("a digest", () => {
  const doc = (): WeaveDoc => new WeaveDoc({ nodeId: "a", room: "r", schema, now: () => 1e12 });

  it("is the same for the same content, whatever the order in which it came", () => {
    const [a, b, c] = [doc(), doc(), doc()];
    fill(a, 30);
    a.set("title", { b: 1, a: [{ d: 1, c: 2 }] });
    b.set("title", "Earlier");
    c.mergeState(b.state());
    c.mergeState(a.state());
    a.mergeState(b.state());
    b.mergeState(JSON.parse(JSON.stringify(a.state())) as CRDTMapState);
    const [first, ...rest] = [a, b, c].map((each) => hashOfDigest(digestOf(each.state(), NOW)));
    expect(rest).toEqual([first, first]);
    c.listPush("shapes", { x: 0, label: "" });
    expect(hashOfDigest(digestOf(c.state(), NOW))).not.toBe(first);
  });

  it("does not depend on initial values, which differ between two versions of a program", () => {
    const other = new WeaveDoc({ nodeId: "b", room: "r", schema: { title: { kind: "lww", initial: "Hello" }, extra: { kind: "pn-counter", initial: 3 } } });
    expect(digestOf(other.state(), NOW)).toEqual({});
    expect(compareWith(doc().state(), digestOf(other.state(), NOW), NOW)).toEqual({ state: { kind: "crdt-map", fields: {} }, want: {} });
  });

  it("stays small, and finds any difference", () => {
    const [a, b] = [doc(), doc()];
    fill(a, 3000);
    b.mergeState(a.state());
    expect(JSON.stringify(digestOf(a.state(), NOW)).length).toBeLessThan(0.02 * JSON.stringify(a.state()).length);
    b.listSetItemField("shapes", b.getList("shapes").items()[1234]!.id, "x", -1);
    const { state, want } = compareWith(a.state(), digestOf(b.state(), NOW), NOW);
    expect(Object.keys(state.fields)).toEqual(["shapes"]);
    const back = pickWanted(b.state(), want, state, NOW);
    expect(Object.keys((back.fields.shapes as { entries: object }).entries)).toHaveLength(1);
    a.mergeState(back);
    expect(a.state()).toEqual(b.state());
  });

  it("is checked when it comes from elsewhere", () => {
    for (const right of [{}, { a: "x", b: [""], c: ["x", "y"] }]) expect(isDigest(right)).toBe(true);
    for (const wrong of [null, [], { a: 1 }, { a: [] }, { a: [1] }, { a: Array(5000).fill("") }]) expect(isDigest(wrong)).toBe(false);
    for (const right of [{}, { a: true, b: { of: 4, groups: [0, 3] } }]) expect(isWanted(right)).toBe(true);
    for (const wrong of [null, { a: false }, { a: { of: 0, groups: [] } }, { a: { of: 2, groups: ["x"] } }, { a: { of: 1e9, groups: [] } }]) expect(isWanted(wrong)).toBe(false);
  });
});
