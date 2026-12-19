import { describe, expect, it } from "vitest";
import { PlaygroundNetwork, type PacketLogEntry } from "../src/network-sim.js";
import { compileAndLoad } from "../src/runner.js";
import { TEMPLATES } from "../src/templates.js";

describe("@weave/playground", () => {
  it("compile et charge les 3 templates applicatifs sans erreur", () => {
    for (const id of ["idees", "courses", "postits"]) {
      const tpl = TEMPLATES.find((t) => t.id === id)!;
      const res = compileAndLoad(tpl.source);
      expect(res.compileResult.ok, `Template ${id} doit compiler`).toBe(true);
      expect(res.module).toBeDefined();
      expect(res.runtimeError).toBeUndefined();
    }
  });

  it("le template diagnostics déclenche bien E001, E002 et W002", () => {
    const tpl = TEMPLATES.find((t) => t.id === "diagnostics")!;
    const res = compileAndLoad(tpl.source);
    expect(res.compileResult.ok).toBe(false);
    const codes = new Set(res.compileResult.diagnostics.map((d) => d.code));
    expect(codes.has("E001")).toBe(true);
    expect(codes.has("E002")).toBe(true);
    expect(codes.has("W002")).toBe(true);
  });

  it("PlaygroundNetwork route les deltas, journalise les octets et respecte le mode avion", () => {
    const net = new PlaygroundNetwork();
    const logs: PacketLogEntry[] = [];
    net.onPacketLog((entry) => logs.push(entry));

    const tpl = TEMPLATES.find((t) => t.id === "idees")!;
    const loaded = compileAndLoad(tpl.source);
    expect(loaded.module).toBeDefined();

    const alice = loaded.module!.mount(null, {
      nodeId: "alice",
      userName: "Alice",
      transport: net.createTransport("alice")
    });
    const bob = loaded.module!.mount(null, {
      nodeId: "bob",
      userName: "Bob",
      transport: net.createTransport("bob")
    });

    alice.app.setLocal("brouillon", "Test Playground");
    alice.actions.ajouter!();
    expect(bob.app.getSharedList("notes")).toHaveLength(1);
    expect(logs.some((l) => l.type === "DELTA" && l.bytes > 0)).toBe(true);

    // Mode avion sur Alice : double vote concurrent puis reconnexion
    const noteId = alice.app.getSharedList("notes")[0]!.$id;
    net.setOnline("alice", false);
    alice.app.setOnline(false);

    alice.app.addItemField("notes", noteId, "votes", 1);
    bob.app.addItemField("notes", noteId, "votes", 1);

    net.setOnline("alice", true);
    alice.app.setOnline(true);

    expect(alice.app.getSharedList("notes")[0]?.votes).toBe(2);
    expect(bob.app.getSharedList("notes")[0]?.votes).toBe(2);

    alice.destroy();
    bob.destroy();
    net.destroy();
  });
});
