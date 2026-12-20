import { expect, it } from "vitest";
import { UndoManager, VirtualNetwork, WeaveDoc } from "../src/index.js";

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

it("collaborative texts converge across 1,000 chaotic scenarios (disconnects, reordering, duplicates, drops, clock skew)", () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const rng = mulberry32(seed);
    const pick = (n: number): number => Math.floor(rng() * n);
    const net = new VirtualNetwork();
    const docs = Array.from({ length: 3 + pick(3) }, (_, p) => {
      let now = 1_700_000_000_000 + Math.floor((rng() - 0.5) * 120_000);
      const nodeId = `peer-${p}`;
      return new WeaveDoc({
        nodeId,
        room: "fuzz",
        schema: { body: { kind: "rga-text", initial: "Once upon a time" } },
        transport: net.createTransport(nodeId),
        now: () => (now += pick(5))
      });
    });
    const histories = new Map(docs.map((doc) => [doc, new UndoManager(doc, { mergeMs: 0 })]));
    /** Everything typed, to check that nothing is lost unless somebody deleted it. */
    const typed: string[] = [];
    let erasing = false;

    for (let step = 0, steps = 25 + pick(16); step < steps; step++) {
      const doc = docs[pick(docs.length)]!;
      const length = (doc.value().body as string).length;
      const roll = rng();
      if (roll < 0.5) {
        const word = `<${step}${"abcdef".slice(0, pick(7))}>`;
        typed.push(word);
        const at = pick(length + 1);
        // At once, or letter by letter
        if (rng() < 0.5) doc.textSplice("body", at, 0, word);
        else [...word].forEach((ch, i) => doc.textSplice("body", at + i, 0, ch));
      } else if (roll < 0.65 && seed % 2 === 0) {
        erasing = true;
        doc.textSplice("body", pick(length + 1), 1 + pick(6), rng() < 0.3 ? "#" : "");
      } else if (roll < 0.72 && seed % 2 === 0) {
        erasing = true;
        doc.batch(() => {
          doc.textSplice("body", 0, 2, "");
          doc.textSplice("body", pick(3), 0, "@");
        });
      } else if (roll < 0.8 && seed % 2 === 0) {
        while (pick(3) > 0) {
          if (pick(3) > 0) histories.get(doc)!.undo();
          else histories.get(doc)!.redo();
        }
      } else {
        const online = !net.isOnline(doc.nodeId);
        net.setOnline(doc.nodeId, online);
        if (online) doc.requestSync();
      }
      if (rng() < 0.6) net.deliverRandom(rng);
      if (rng() < 0.25) net.duplicateRandom(rng);
      if (rng() < 0.15) net.dropRandom(rng);
    }

    for (const doc of docs) net.setOnline(doc.nodeId, true);
    for (const doc of docs) doc.requestSync();
    net.deliverAll();

    const reference = docs[0]!.state();
    for (const doc of docs) expect(doc.state(), `divergence on seed=${seed}, ${doc.nodeId}`).toEqual(reference);
    if (!erasing) {
      const letters = (text: string): string => [...text].sort().join("");
      expect(letters(docs[0]!.value().body as string), `lost text on seed=${seed}`).toBe(
        letters("Once upon a time" + typed.join(""))
      );
    }
  }
  // Its duration depends on the load of the machine, and is not what it checks
}, 60_000);
