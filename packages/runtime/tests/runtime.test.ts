import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "@weave/compiler";
import { VirtualNetwork } from "@weave/crdt";
import * as rt from "../src/index.js";

/** Évalue le module JS généré par le compilateur avec `@weave/runtime` injecté (sans accès DOM). */
function loadCompiledProgram(wvSource: string) {
  const compiled = compile(wvSource);
  expect(compiled.ok).toBe(true);
  // Remplace l'import ESM par un paramètre `rt` pour l'exécution directe en test
  const body = compiled.code
    .replace(/^import \* as rt from "@weave\/runtime";/m, "")
    .replaceAll("export const ", "const ")
    .replaceAll("export function ", "function ");

  const factory = new Function(
    "rt",
    `${body}\nreturn { appMeta, schema, createProgram, mount };`
  );
  return factory(rt) as {
    appMeta: { name: string; room: string };
    schema: typeof compiled.schema;
    createProgram: (app: rt.WeaveAppInstance) => {
      app: rt.WeaveAppInstance;
      actions: Record<string, (...args: unknown[]) => void>;
      computeds: Record<string, () => unknown>;
    };
  };
}

describe("Exécution bout-en-bout (.wv compilé -> @weave/runtime -> VirtualNetwork)", () => {
  it("exécute examples/idees.wv compilé sur 2 pairs (local, shared, presence, mode avion)", () => {
    const source = readFileSync(resolve(process.cwd(), "examples/idees.wv"), "utf8");
    const mod = loadCompiledProgram(source);
    const net = new VirtualNetwork({ immediate: true });

    let t = 50_000;
    const aliceApp = rt.createApp({
      name: mod.appMeta.name,
      room: mod.appMeta.room,
      nodeId: "alice",
      userName: "Alice",
      userColor: "#6366f1",
      schema: mod.schema,
      transport: net.createTransport("alice"),
      presenceThrottleMs: 0,
      now: () => (t += 10)
    });
    const bobApp = rt.createApp({
      name: mod.appMeta.name,
      room: mod.appMeta.room,
      nodeId: "bob",
      userName: "Bob",
      userColor: "#ec4899",
      schema: mod.schema,
      transport: net.createTransport("bob"),
      presenceThrottleMs: 0,
      now: () => (t += 10)
    });

    const alice = mod.createProgram(aliceApp);
    const bob = mod.createProgram(bobApp);

    // 1. Présence temps réel : Alice bouge son curseur -> Bob le reçoit
    aliceApp.setPresence("curseur", { x: 120, y: 240 });
    expect(bobApp.peers.count).toBe(1);
    expect(bobApp.peers[0]?.name).toBe("Alice");
    expect(bobApp.peers[0]?.presence.curseur).toEqual({ x: 120, y: 240 });

    // 2. Action compilée `ajouter()` : Alice ajoute 2 idées
    aliceApp.setLocal("brouillon", "Mode avion natif");
    alice.actions.ajouter!();
    aliceApp.setLocal("brouillon", "Curseurs 60 FPS");
    alice.actions.ajouter!();

    expect(aliceApp.getLocal("brouillon")).toBe("");
    expect(bobApp.getSharedList("notes")).toHaveLength(2);

    // 3. `local filtre` reste strictement privé à Bob
    bobApp.setLocal("filtre", "avion");
    expect(bob.computeds.notesFiltrees!()).toHaveLength(1);
    expect(alice.computeds.notesFiltrees!()).toHaveLength(2);

    // 4. Mode avion + votes concurrents sur la même note
    const targetId = aliceApp.getSharedList("notes")[0]!.$id;
    net.setOnline("alice", false);
    aliceApp.setOnline(false);

    aliceApp.addItemField("notes", targetId, "votes", 1);
    bobApp.addItemField("notes", targetId, "votes", 1);

    // Reconnexion d'Alice -> convergence vers 2 votes
    net.setOnline("alice", true);
    aliceApp.setOnline(true);

    expect(aliceApp.getSharedList("notes")[0]?.votes).toBe(2);
    expect(bobApp.getSharedList("notes")[0]?.votes).toBe(2);

    // 5. Déconnexion propre : Bob quitte -> effacé de `peers` chez Alice
    bobApp.destroy();
    expect(aliceApp.peers.count).toBe(0);

    aliceApp.destroy();
  });

  it("exécute examples/courses.wv compilé avec compteur initial = 1 et computed restants", () => {
    const source = readFileSync(resolve(process.cwd(), "examples/courses.wv"), "utf8");
    const mod = loadCompiledProgram(source);
    const net = new VirtualNetwork({ immediate: true });

    const aliceApp = rt.createApp({
      name: mod.appMeta.name,
      room: mod.appMeta.room,
      nodeId: "alice",
      schema: mod.schema,
      transport: net.createTransport("alice"),
      presenceThrottleMs: 0
    });
    const bobApp = rt.createApp({
      name: mod.appMeta.name,
      room: mod.appMeta.room,
      nodeId: "bob",
      schema: mod.schema,
      transport: net.createTransport("bob"),
      presenceThrottleMs: 0
    });

    const alice = mod.createProgram(aliceApp);
    const bob = mod.createProgram(bobApp);

    aliceApp.setLocal("nouvelArticle", "Pommes");
    alice.actions.ajouter!();
    bobApp.setLocal("nouvelArticle", "Lait");
    bob.actions.ajouter!();

    expect(alice.computeds.restants!()).toBe(2);
    expect(bob.computeds.restants!()).toBe(2);

    // Hors-ligne : Alice coche le lait et fait +2 pommes ; Bob fait +1 pommes
    const pommesId = aliceApp.getSharedList("articles").find((a) => a.nom === "Pommes")!.$id;
    const laitId = aliceApp.getSharedList("articles").find((a) => a.nom === "Lait")!.$id;

    net.setOnline("alice", false);
    aliceApp.setOnline(false);

    aliceApp.setItemField("articles", laitId, "pris", true);
    aliceApp.addItemField("articles", pommesId, "qte", 2);
    bobApp.addItemField("articles", pommesId, "qte", 1);

    net.setOnline("alice", true);
    aliceApp.setOnline(true);

    expect(bob.computeds.restants!()).toBe(1);
    const pommes = bobApp.getSharedList("articles").find((a) => a.nom === "Pommes");
    expect(pommes?.qte).toBe(4); // 1 initial + 2 (Alice) + 1 (Bob)

    aliceApp.destroy();
    bobApp.destroy();
  });
});
