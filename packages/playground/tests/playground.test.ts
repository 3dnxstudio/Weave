import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PlaygroundNetwork, type PacketLogEntry } from "../src/network-sim.js";
import { compileSource } from "../src/runner.js";
import { loadProgram } from "../src/sandbox/program.js";
import { decodeShareHash, encodeShareHash } from "../src/share.js";
import { TEMPLATES } from "../src/templates.js";

describe("@weave/playground", () => {
  it("compiles and loads every application template, identical to its file in examples/", () => {
    const examples = readdirSync(resolve(process.cwd(), "examples")).map((file) => file.replace(".wv", ""));
    // The last one only shows errors: it has no file
    expect(TEMPLATES.map(({ id }) => id).filter((id) => id !== "diagnostics").sort()).toEqual(examples.sort());
    for (const id of examples) {
      const tpl = TEMPLATES.find((t) => t.id === id)!;
      expect(tpl.source).toBe(readFileSync(resolve(process.cwd(), `examples/${id}.wv`), "utf8"));
      const { compileResult, room } = compileSource(tpl.source);
      expect(compileResult.diagnostics, `Template '${id}' must compile`).toEqual([]);
      expect(loadProgram(compileResult.code).appMeta.room).toBe(room);
    }
  });

  it("triggers E001, E002, and W002 on the diagnostics demo template", () => {
    const tpl = TEMPLATES.find((t) => t.id === "diagnostics")!;
    const res = compileSource(tpl.source);
    expect(res.compileResult.ok).toBe(false);
    const codes = new Set(res.compileResult.diagnostics.map((d) => d.code));
    expect(codes.has("E001")).toBe(true);
    expect(codes.has("E002")).toBe(true);
    expect(codes.has("W002")).toBe(true);
  });

  it("routes deltas via PlaygroundNetwork, logs byte counts, and enforces Airplane Mode", () => {
    const net = new PlaygroundNetwork();
    const logs: PacketLogEntry[] = [];
    net.onPacketLog((entry) => logs.push(entry));

    const tpl = TEMPLATES.find((t) => t.id === "ideas")!;
    const program = loadProgram(compileSource(tpl.source).compileResult.code);

    const alice = program.mount(null, {
      nodeId: "alice",
      userName: "Alice",
      transport: net.createTransport("alice")
    });
    const bob = program.mount(null, {
      nodeId: "bob",
      userName: "Bob",
      transport: net.createTransport("bob")
    });

    alice.app.setLocal("draft", "Playground Test");
    alice.actions.addNote!();
    expect(bob.app.getSharedList("notes")).toHaveLength(1);
    expect(logs.some((l) => l.type === "DELTA" && l.bytes > 0)).toBe(true);

    // Airplane Mode on Alice: concurrent upvotes then reconnect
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

  it("encodes and decodes Unicode .wv snippets into #code= shareable URL hashes", () => {
    const sample = TEMPLATES[0]!.source;
    const hash = encodeShareHash(sample);
    expect(hash.startsWith("#code=")).toBe(true);
    expect(decodeShareHash(hash)).toBe(sample);
    expect(decodeShareHash("")).toBeNull();
    expect(decodeShareHash("#other=123")).toBeNull();
  });
});
