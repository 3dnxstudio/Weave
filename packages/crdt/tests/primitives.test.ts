import { describe, expect, it } from "vitest";
import {
  CRDTMap,
  LWWRegister,
  ORList,
  PNCounter,
  VirtualNetwork,
  WeaveDoc,
  createNodeFromSchema,
  generateOrderKey,
  type CRDTFieldSchema
} from "../src/index.js";

describe("LWWRegister", () => {
  it("respecte commutativité, associativité et idempotence", () => {
    const sA = { kind: "lww" as const, value: "Alice", clock: { ts: 100, count: 0, node: "alice" } };
    const sB = { kind: "lww" as const, value: "Bob", clock: { ts: 100, count: 0, node: "bob" } };
    const sC = { kind: "lww" as const, value: "Claire", clock: { ts: 95, count: 5, node: "claire" } };

    const r1 = new LWWRegister("");
    r1.merge(sA);
    r1.merge(sB);
    r1.merge(sC);

    const r2 = new LWWRegister("");
    r2.merge(sC);
    r2.merge(sB);
    r2.merge(sA);
    r2.merge(sB); // doublon idempotent

    expect(r1.value()).toBe("Bob"); // "bob" > "alice" au tie-break
    expect(r1.state()).toEqual(r2.state());
  });
});

describe("PNCounter", () => {
  it("fusionne des votes hors-ligne sans perte et ignore les doublons réseau", () => {
    const alice = new PNCounter(2);
    const bob = new PNCounter(2);

    const deltaAlice = alice.increment("alice", 1)!;
    const deltaBob = bob.increment("bob", 1)!;

    // Livraison dans les deux sens + retransmission en double
    alice.merge(deltaBob);
    alice.merge(deltaBob);
    bob.merge(deltaAlice);
    bob.merge(deltaAlice);

    expect(alice.value()).toBe(4);
    expect(bob.value()).toBe(4);
    expect(alice.state()).toEqual(bob.state());
  });

  it("gère les décréments et valeurs initiales non nulles (ex. qte = 1)", () => {
    const a = new PNCounter(1);
    const b = new PNCounter(1);

    const d1 = a.add(2, "alice")!;
    const d2 = b.add(-1, "bob")!;
    const d3 = b.add(3, "bob")!;

    a.merge(d2);
    a.merge(d3);
    b.merge(d1);

    expect(a.value()).toBe(5); // 1 + 2 - 1 + 3
    expect(b.value()).toBe(5);
  });
});

describe("order-key", () => {
  it("maintient un ordre strict sur 50 insertions répétées au milieu", () => {
    const keys: string[] = [generateOrderKey(null, null, "init-a"), generateOrderKey("V111", null, "init-b")];
    keys.sort();

    for (let i = 0; i < 50; i++) {
      const mid = generateOrderKey(keys[0]!, keys[1]!, `peer-${i}`);
      expect(mid > keys[0]!).toBe(true);
      expect(mid < keys[1]!).toBe(true);
      keys.splice(1, 0, mid);
    }

    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
  });
});

describe("CRDTMap & ORList", () => {
  const noteSchema: CRDTFieldSchema = {
    kind: "crdt-map",
    fields: {
      texte: { kind: "lww", initial: "" },
      votes: { kind: "pn-counter", initial: 0 }
    }
  };

  it("fusionne une édition de texte et un vote concurrent sur le même item", () => {
    const listA = new ORList<{ texte: string; votes: number }>(noteSchema, createNodeFromSchema);
    const listB = new ORList<{ texte: string; votes: number }>(noteSchema, createNodeFromSchema);

    const { id, delta: pushDelta } = listA.push(
      { texte: "Idée initiale", votes: 0 },
      { ts: 1000, count: 0, node: "alice" }
    );
    listB.merge(pushDelta);

    // Hors-ligne : Alice édite le texte, Bob vote +1
    const nodeA = listA.getEntryNode(id) as CRDTMap;
    const nodeB = listB.getEntryNode(id) as CRDTMap;

    const editDelta = listA.wrapItemDelta(
      id,
      nodeA.setField("texte", "Idée améliorée", { ts: 1010, count: 0, node: "alice" })!
    )!;
    const voteDelta = listB.wrapItemDelta(id, nodeB.addField("votes", 1, "bob")!)!;

    listA.merge(voteDelta);
    listB.merge(editDelta);

    expect(listA.value()).toEqual([{ texte: "Idée améliorée", votes: 1 }]);
    expect(listB.value()).toEqual([{ texte: "Idée améliorée", votes: 1 }]);
    expect(listA.state()).toEqual(listB.state());
  });

  it("converge même si le delta d'un vote arrive AVANT le delta de création de la note", () => {
    const listA = new ORList<{ texte: string; votes: number }>(noteSchema, createNodeFromSchema);
    const listB = new ORList<{ texte: string; votes: number }>(noteSchema, createNodeFromSchema);

    const { id, delta: createDelta } = listA.push(
      { texte: "Créée par Alice", votes: 0 },
      { ts: 2000, count: 0, node: "alice" }
    );
    const nodeA = listA.getEntryNode(id) as CRDTMap;
    const voteDelta = listA.wrapItemDelta(id, nodeA.addField("votes", 1, "alice")!)!;

    // Bob reçoit le vote AVANT la création (réseau désordonné)
    listB.merge(voteDelta);
    listB.merge(createDelta);

    expect(listB.value()).toEqual([{ texte: "Créée par Alice", votes: 1 }]);
    expect(listB.state()).toEqual(listA.state());
  });

  it("applique Remove-Wins lors d'une suppression concurrente à une édition", () => {
    const listA = new ORList<{ texte: string; votes: number }>(noteSchema, createNodeFromSchema);
    const listB = new ORList<{ texte: string; votes: number }>(noteSchema, createNodeFromSchema);

    const { id, delta } = listA.push(
      { texte: "À supprimer", votes: 0 },
      { ts: 1000, count: 0, node: "alice" }
    );
    listB.merge(delta);

    const removeDelta = listA.remove(id, { ts: 1005, count: 0, node: "alice" })!;
    const nodeB = listB.getEntryNode(id) as CRDTMap;
    const editDelta = listB.wrapItemDelta(
      id,
      nodeB.setField("texte", "Éditée entre-temps", { ts: 1020, count: 0, node: "bob" })!
    )!;

    listA.merge(editDelta);
    listB.merge(removeDelta);

    expect(listA.value()).toEqual([]);
    expect(listB.value()).toEqual([]);
    expect(listA.state()).toEqual(listB.state());
  });
});

describe("WeaveDoc + VirtualNetwork (scénario démo idees.wv hors-ligne)", () => {
  const ideesSchema: Record<string, CRDTFieldSchema> = {
    titre: { kind: "lww", initial: "Brainstorming" },
    notes: {
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          texte: { kind: "lww", initial: "" },
          votes: { kind: "pn-counter", initial: 0 }
        }
      }
    }
  };

  it("converge proprement après mode avion, ajouts concurrents et double vote", () => {
    const net = new VirtualNetwork();
    let tAlice = 10_000;
    let tBob = 10_000;

    const alice = new WeaveDoc({
      nodeId: "alice",
      room: "brainstorm-1",
      schema: ideesSchema,
      transport: net.createTransport("alice"),
      now: () => (tAlice += 10)
    });
    const bob = new WeaveDoc({
      nodeId: "bob",
      room: "brainstorm-1",
      schema: ideesSchema,
      transport: net.createTransport("bob"),
      now: () => (tBob += 10)
    });

    net.deliverAll();

    // Note initiale partagée avec 2 votes
    const sharedNoteId = alice.listPush("notes", { texte: "Super idée", votes: 2 });
    net.deliverAll();
    expect(bob.value().notes).toEqual([{ texte: "Super idée", votes: 2 }]);

    // Alice passe en mode avion
    net.setOnline("alice", false);

    // Hors-ligne : Alice ajoute une note, renomme le titre, et vote +1
    alice.listPush("notes", { texte: "Mode avion", votes: 0 });
    alice.set("titre", "Brainstorming V2");
    alice.listAddItemField("notes", sharedNoteId, "votes", 1);

    // En parallèle : Bob ajoute sa propre note et vote +1 sur la même carte
    bob.listPush("notes", { texte: "Depuis Bob", votes: 0 });
    bob.listAddItemField("notes", sharedNoteId, "votes", 1);
    net.deliverAll();

    // Chaque pair voit son état optimiste local (votes = 3 chacun)
    expect((alice.value().notes as Array<{ votes: number }>)[0]!.votes).toBe(3);
    expect((bob.value().notes as Array<{ votes: number }>)[0]!.votes).toBe(3);

    // Alice reconnecte et synchronise
    net.setOnline("alice", true);
    alice.requestSync();
    net.deliverAll();

    // Convergence exacte : 3 notes, titre V2, et votes = 4 (2 + 1 + 1)
    expect(alice.state()).toEqual(bob.state());
    expect(alice.value().titre).toBe("Brainstorming V2");
    const notes = alice.value().notes as Array<{ texte: string; votes: number }>;
    expect(notes).toHaveLength(3);
    expect(notes.find((n) => n.texte === "Super idée")?.votes).toBe(4);
    expect(notes.some((n) => n.texte === "Mode avion")).toBe(true);
    expect(notes.some((n) => n.texte === "Depuis Bob")).toBe(true);
  });
});
