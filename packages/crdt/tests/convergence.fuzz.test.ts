import { describe, expect, it } from "vitest";
import { VirtualNetwork, WeaveDoc, type CRDTFieldSchema } from "../src/index.js";

/** PRNG déterministe (Mulberry32) pour rejouer exactement tout scénario de fuzzing. */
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
  titre: { kind: "lww", initial: "Init" },
  score: { kind: "pn-counter", initial: 0 },
  notes: {
    kind: "or-list",
    item: {
      kind: "crdt-map",
      fields: {
        texte: { kind: "lww", initial: "" },
        votes: { kind: "pn-counter", initial: 0 },
        fait: { kind: "lww", initial: false }
      }
    }
  }
};

describe("Fuzzing de convergence CRDT (critère de sortie J0)", () => {
  it("converge à 100 % sur 1 000 scénarios chaotiques (coupures, désordre, doublons, pertes, dérive d'horloge)", () => {
    const SCENARIOS = 1000;

    for (let seed = 1; seed <= SCENARIOS; seed++) {
      const rng = mulberry32(seed);
      const net = new VirtualNetwork();
      const peerCount = 3 + Math.floor(rng() * 3); // 3 à 5 pairs
      const baseTime = 1_700_000_000_000;

      const docs: WeaveDoc[] = [];
      for (let p = 0; p < peerCount; p++) {
        // Dérive d'horloge volontaire entre -60s et +60s par appareil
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

      const steps = 25 + Math.floor(rng() * 16); // 25 à 40 actions par scénario
      for (let step = 0; step < steps; step++) {
        const doc = docs[Math.floor(rng() * docs.length)]!;
        const roll = rng();

        if (roll < 0.14) {
          // Écriture LWW racine
          doc.set("titre", `T-${seed}-${step}-${doc.nodeId}`);
        } else if (roll < 0.28) {
          // Incrément/décrément PN-Counter racine
          const delta = rng() < 0.7 ? 1 + Math.floor(rng() * 3) : -(1 + Math.floor(rng() * 2));
          doc.add("score", delta);
        } else if (roll < 0.48) {
          // Push ou insert dans ORList
          const list = doc.getList("notes");
          const item = {
            texte: `Note-${step}-${doc.nodeId}`,
            votes: Math.floor(rng() * 2),
            fait: rng() < 0.3
          };
          if (rng() < 0.5) {
            doc.listPush("notes", item);
          } else {
            const idx = Math.floor(rng() * (list.count() + 1));
            doc.listInsert("notes", idx, item);
          }
        } else if (roll < 0.72) {
          // Mutation d'un item existant (LWW ou PN-Counter)
          const items = doc.getList("notes").items();
          if (items.length > 0) {
            const target = items[Math.floor(rng() * items.length)]!;
            const fieldRoll = rng();
            if (fieldRoll < 0.4) {
              doc.listSetItemField("notes", target.id, "texte", `Edit-${step}-${doc.nodeId}`);
            } else if (fieldRoll < 0.75) {
              const delta = rng() < 0.75 ? 1 : -1;
              doc.listAddItemField("notes", target.id, "votes", delta);
            } else {
              doc.listSetItemField("notes", target.id, "fait", rng() < 0.5);
            }
          }
        } else if (roll < 0.82) {
          // Suppression d'un item (tombstone Remove-Wins)
          const items = doc.getList("notes").items();
          if (items.length > 0) {
            const target = items[Math.floor(rng() * items.length)]!;
            doc.listRemove("notes", target.id);
          }
        } else {
          // Chaos réseau : coupure / reconnexion d'un pair
          const online = !net.isOnline(doc.nodeId);
          net.setOnline(doc.nodeId, online);
          if (online) {
            doc.requestSync();
          }
        }

        // Chaos sur les paquets en vol : désordre, duplication, perte
        if (rng() < 0.6) net.deliverRandom(rng);
        if (rng() < 0.25) net.duplicateRandom(rng);
        if (rng() < 0.15) net.dropRandom(rng);
      }

      // Phase de guérison : tous les pairs reviennent en ligne et synchronisent
      for (const doc of docs) {
        net.setOnline(doc.nodeId, true);
      }
      for (const doc of docs) {
        doc.requestSync();
      }
      net.deliverAll();

      // Vérification stricte : 100 % des pairs convergent vers exactement le même état et la même valeur
      const refValue = docs[0]!.value();
      const refState = docs[0]!.state();

      for (let p = 1; p < docs.length; p++) {
        expect(docs[p]!.value(), `Divergence de value() sur seed=${seed}, peer=${p}`).toEqual(refValue);
        expect(docs[p]!.state(), `Divergence de state() sur seed=${seed}, peer=${p}`).toEqual(refState);
      }
    }
  });
});
