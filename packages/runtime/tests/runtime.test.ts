import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "@weave/compiler";
import { VirtualNetwork } from "@weave/crdt";
import * as rt from "../src/index.js";

/** Evaluates a compiled ES module against `@weave/runtime` in headless mode (no DOM required). */
function loadCompiledProgram(wvSource: string) {
  const compiled = compile(wvSource);
  expect(compiled.ok).toBe(true);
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

describe("End-to-end execution (.wv compiled -> @weave/runtime -> VirtualNetwork)", () => {
  it("runs compiled examples/ideas.wv across 2 peers (local, shared, presence, Airplane Mode)", () => {
    const source = readFileSync(resolve(process.cwd(), "examples/ideas.wv"), "utf8");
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

    // 1. Live presence: Alice moves her cursor -> Bob receives it
    aliceApp.setPresence("cursor", { x: 120, y: 240 });
    expect(bobApp.peers.count).toBe(1);
    expect(bobApp.peers[0]?.name).toBe("Alice");
    expect(bobApp.peers[0]?.presence.cursor).toEqual({ x: 120, y: 240 });

    // 2. Compiled action `addNote()`: Alice adds 2 ideas
    aliceApp.setLocal("draft", "Native Airplane Mode");
    alice.actions.addNote!();
    aliceApp.setLocal("draft", "60 FPS Cursors");
    alice.actions.addNote!();

    expect(aliceApp.getLocal("draft")).toBe("");
    expect(bobApp.getSharedList("notes")).toHaveLength(2);

    // 3. `local filter` stays strictly private to Bob
    bobApp.setLocal("filter", "airplane");
    expect(bob.computeds.filteredNotes!()).toHaveLength(1);
    expect(alice.computeds.filteredNotes!()).toHaveLength(2);

    // 4. Airplane Mode + concurrent upvotes on the same note
    const targetId = aliceApp.getSharedList("notes")[0]!.$id;
    net.setOnline("alice", false);
    aliceApp.setOnline(false);

    aliceApp.addItemField("notes", targetId, "votes", 1);
    bobApp.addItemField("notes", targetId, "votes", 1);

    // Alice reconnects -> converges cleanly to 2 votes
    net.setOnline("alice", true);
    aliceApp.setOnline(true);

    expect(aliceApp.getSharedList("notes")[0]?.votes).toBe(2);
    expect(bobApp.getSharedList("notes")[0]?.votes).toBe(2);

    // 5. Clean disconnect: Bob leaves -> removed from Alice's `peers`
    bobApp.destroy();
    expect(aliceApp.peers.count).toBe(0);

    aliceApp.destroy();
  });

  it("runs compiled examples/groceries.wv with initial qty = 1 and computed remaining", () => {
    const source = readFileSync(resolve(process.cwd(), "examples/groceries.wv"), "utf8");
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

    aliceApp.setLocal("newItem", "Apples");
    alice.actions.addItem!();
    bobApp.setLocal("newItem", "Milk");
    bob.actions.addItem!();

    expect(alice.computeds.remaining!()).toBe(2);
    expect(bob.computeds.remaining!()).toBe(2);

    // Offline: Alice checks off Milk and adds +2 Apples; Bob adds +1 Apple
    const applesId = aliceApp.getSharedList("items").find((a) => a.name === "Apples")!.$id;
    const milkId = aliceApp.getSharedList("items").find((a) => a.name === "Milk")!.$id;

    net.setOnline("alice", false);
    aliceApp.setOnline(false);

    aliceApp.setItemField("items", milkId, "done", true);
    aliceApp.addItemField("items", applesId, "qty", 2);
    bobApp.addItemField("items", applesId, "qty", 1);

    net.setOnline("alice", true);
    aliceApp.setOnline(true);

    expect(bob.computeds.remaining!()).toBe(1);
    const apples = bobApp.getSharedList("items").find((a) => a.name === "Apples");
    expect(apples?.qty).toBe(4); // 1 initial + 2 (Alice) + 1 (Bob)

    aliceApp.destroy();
    bobApp.destroy();
  });
});
