import { describe, expect, it } from "vitest";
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

const fuzzSchema: Record<string, CRDTFieldSchema> = {
  title: { kind: "lww", initial: "Init" },
  score: { kind: "pn-counter", initial: 0 },
  notes: {
    kind: "or-list",
    item: {
      kind: "crdt-map",
      fields: {
        text: { kind: "lww", initial: "" },
        votes: { kind: "pn-counter", initial: 0 },
        done: { kind: "lww", initial: false },
        body: { kind: "rga-text", initial: "" }
      }
    },
    initial: [{ text: "First", votes: 1, done: false, body: "Once upon a time" }, { text: "Second" }]
  }
};

describe("CRDT Convergence Fuzzer (M0 exit criterion)", () => {
  it("converges 100% across 1,000 chaotic scenarios (disconnects, reordering, duplicates, drops, clock skew)", () => {
    const SCENARIOS = 1000;

    for (let seed = 1; seed <= SCENARIOS; seed++) {
      const rng = mulberry32(seed);
      const net = new VirtualNetwork();
      const peerCount = 3 + Math.floor(rng() * 3); // 3 to 5 peers
      const baseTime = 1_700_000_000_000;

      const docs: WeaveDoc[] = [];
      for (let p = 0; p < peerCount; p++) {
        // Deliberate physical clock skew between -60s and +60s per device
        let clockSkew = Math.floor((rng() - 0.5) * 120_000);
        const nodeId = `peer-${p}`;
        docs.push(
          new WeaveDoc({
            nodeId,
            room: "fuzz-room",
            schema: fuzzSchema,
            transport: net.createTransport(nodeId),
            now: () => {
              clockSkew += Math.floor(rng() * 5);
              return baseTime + clockSkew;
            }
          })
        );
      }

      const histories = new Map(docs.map((doc) => [doc, new UndoManager(doc, { mergeMs: 0 })]));

      const steps = 25 + Math.floor(rng() * 16); // 25 to 40 actions per scenario
      for (let step = 0; step < steps; step++) {
        const doc = docs[Math.floor(rng() * docs.length)]!;
        const roll = rng();

        if (roll < 0.14) {
          // Root LWW write
          doc.set("title", `T-${seed}-${step}-${doc.nodeId}`);
        } else if (roll < 0.28) {
          // Root PN-Counter increment/decrement
          const delta = rng() < 0.7 ? 1 + Math.floor(rng() * 3) : -(1 + Math.floor(rng() * 2));
          doc.add("score", delta);
        } else if (roll < 0.48) {
          // Push or insert into ORList
          const list = doc.getList("notes");
          const item = {
            text: `Note-${step}-${doc.nodeId}`,
            votes: Math.floor(rng() * 2),
            done: rng() < 0.3,
            ...(rng() < 0.5 && { body: `Body ${step}` })
          };
          if (rng() < 0.5) {
            doc.listPush("notes", item);
          } else {
            const idx = Math.floor(rng() * (list.count() + 1));
            doc.listInsert("notes", idx, item);
          }
        } else if (roll < 0.66) {
          // Mutate an existing item (LWW or PN-Counter)
          const items = doc.getList("notes").items();
          if (items.length > 0) {
            const target = items[Math.floor(rng() * items.length)]!;
            const fieldRoll = rng();
            if (fieldRoll < 0.3) {
              // Types, deletes or replaces in the text of the item
              const at: FieldPath = ["notes", target.id, "body"];
              const length = doc.getText(at)!.ids().length;
              const removed = Math.floor(rng() * 3);
              if (rng() < 0.2) doc.listSetItemField("notes", target.id, "body", `New body ${step}`);
              else doc.textSplice(at, Math.floor(rng() * (length + 1)), removed, `<${step}>`);
            } else if (fieldRoll < 0.5) {
              doc.listSetItemField("notes", target.id, "text", `Edit-${step}-${doc.nodeId}`);
            } else if (fieldRoll < 0.75) {
              const delta = rng() < 0.75 ? 1 : -1;
              doc.listAddItemField("notes", target.id, "votes", delta);
            } else {
              doc.listSetItemField("notes", target.id, "done", rng() < 0.5);
            }
          }
        } else if (roll < 0.76) {
          // Move an item, alone or batched with other writes
          const items = doc.getList("notes").items();
          if (items.length > 0) {
            const target = items[Math.floor(rng() * items.length)]!;
            const index = Math.floor(rng() * items.length);
            if (rng() < 0.5) {
              doc.listMove("notes", target.id, index);
            } else {
              doc.batch(() => {
                doc.listSetItemField("notes", target.id, "text", `Moved-${step}-${doc.nodeId}`);
                doc.textSplice(["notes", target.id, "body"], 0, 1, "#");
                doc.listMove("notes", target.id, index);
                doc.listAddItemField("notes", target.id, "votes", 1);
              });
            }
          }
        } else if (roll < 0.83) {
          // Remove an item (Remove-Wins tombstone)
          const items = doc.getList("notes").items();
          if (items.length > 0) {
            const target = items[Math.floor(rng() * items.length)]!;
            doc.listRemove("notes", target.id);
          }
        } else if (roll < 0.89) {
          // Undo or redo, possibly several times
          const history = histories.get(doc)!;
          while (rng() < 0.7) {
            if (rng() < 0.7) history.undo();
            else history.redo();
          }
        } else {
          // Network chaos: toggle a peer offline/online
          const online = !net.isOnline(doc.nodeId);
          net.setOnline(doc.nodeId, online);
          if (online) {
            doc.requestSync();
          }
        }

        // In-flight chaos: reordering, duplication, packet drops
        if (rng() < 0.6) net.deliverRandom(rng);
        if (rng() < 0.25) net.duplicateRandom(rng);
        if (rng() < 0.15) net.dropRandom(rng);
      }

      // Healing phase: bring all peers back online and exchange anti-entropy syncs
      for (const doc of docs) {
        net.setOnline(doc.nodeId, true);
      }
      for (const doc of docs) {
        doc.requestSync();
      }
      net.deliverAll();

      // Strict check: 100% of peers converge to identical value() AND internal state()
      const refValue = docs[0]!.value();
      const refState = docs[0]!.state();

      for (let p = 1; p < docs.length; p++) {
        expect(docs[p]!.value(), `value() divergence on seed=${seed}, peer=${p}`).toEqual(refValue);
        expect(docs[p]!.state(), `state() divergence on seed=${seed}, peer=${p}`).toEqual(refState);
      }

      // Forgetting deleted items changes nothing, even if only some peers do it
      for (const doc of docs) {
        if (rng() < 0.5) doc.compactTombstones(-Infinity);
      }
      for (const doc of docs) doc.requestSync();
      net.deliverAll();
      for (const doc of docs) expect(doc.value(), `compaction on seed=${seed}, ${doc.nodeId}`).toEqual(refValue);
    }
    // Its duration depends on the load of the machine, and is not what it checks
  }, 60_000);
});
