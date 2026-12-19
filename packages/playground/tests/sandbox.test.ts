import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SyncTransport, WireMessage } from "@weave/crdt";
import { PlaygroundNetwork } from "../src/network-sim.js";
import { compileSource } from "../src/runner.js";
import { startClient } from "../src/sandbox/client.js";
import { connectClient, type SandboxedClient } from "../src/sandbox/host.js";
import { parseFrameMessage, parseWireMessage } from "../src/sandbox/protocol.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const hlc = { ts: 1, count: 0, node: "alice" };

/** Opens both ends of a frame link without a DOM, running `code` on the frame side. */
function openClient(
  network: PlaygroundNetwork,
  nodeId: string,
  code: string,
  options: { state?: string | null; room?: string } = {}
): { client: SandboxedClient; errors: string[] } {
  const { port1, port2 } = new MessageChannel();
  const errors: string[] = [];
  const state = options.state ?? null;
  const init = { code, nodeId, userName: nodeId, state };
  const client = connectClient(port1 as unknown as MessagePort, {
    ...init,
    room: options.room ?? "default",
    transport: network.createTransport(nodeId),
    onError: (message) => errors.push(message)
  });
  startClient(port2 as unknown as MessagePort, init, null);
  cleanups.push(() => {
    client.destroy();
    port2.close();
  });
  return { client, errors };
}

/** Adds an item as soon as the program starts. */
const pushOnMount = (source: string, item: string): string =>
  `${compileSource(source).compileResult.code}
const originalMount = mount;
mount = (root, options) => {
  const mounted = originalMount(root, options);
  mounted.app.pushShared("notes", { text: ${JSON.stringify(item)} });
  return mounted;
};`;

const NOTES = `shared notes = []\naction add() { notes.push({ text: "" }) }\nview { text(notes.count) }`;

describe("sandboxed clients", () => {
  it("sync through the page, and restore the state they are given", async () => {
    const network = new PlaygroundNetwork();
    const alice = openClient(network, "alice", pushOnMount(NOTES, "from alice"));
    const bob = openClient(network, "bob", compileSource(NOTES).compileResult.code);
    await vi.waitFor(async () => expect(await bob.client.getState()).toContain("from alice"));

    const saved = await alice.client.getState();
    const restored = new PlaygroundNetwork();
    const code = compileSource(NOTES).compileResult.code;
    openClient(restored, "alice", code, { state: saved });
    const other = openClient(restored, "bob", code);
    await vi.waitFor(async () => expect(await other.client.getState()).toContain("from alice"));
    expect(alice.errors).toEqual([]);
  });

  it("report a program that fails to start, instead of staying empty", async () => {
    const network = new PlaygroundNetwork();
    const { client, errors } = openClient(network, "alice", `throw new Error("boom");`, { state: "{}" });
    await vi.waitFor(() => expect(errors).toEqual(["boom"]));
    // The state is not lost when the edited program does not start
    expect(await client.getState()).toBe("{}");
  });

  it("give back their initial state when the frame does not answer", async () => {
    const { port1, port2 } = new MessageChannel();
    const transport: SyncTransport = { connect() {}, send() {}, disconnect() {}, onMessage: () => () => {} };
    const client = connectClient(port1 as unknown as MessagePort, {
      code: "", nodeId: "alice", userName: "Alice", room: "default", state: "saved", transport, onError() {}
    });
    cleanups.push(() => (client.destroy(), port2.close()));
    expect(await client.getState()).toBe("saved");
  });

  it("ignore messages that a hostile frame forges", async () => {
    const { port1, port2 } = new MessageChannel();
    const sent: WireMessage[] = [];
    const transport: SyncTransport = {
      connect() {},
      send: (message) => sent.push(message),
      disconnect() {},
      onMessage: () => () => {}
    };
    const client = connectClient(port1 as unknown as MessagePort, {
      code: "", nodeId: "alice", userName: "Alice", room: "r", state: null, transport, onError() {}
    });
    cleanups.push(() => (client.destroy(), port2.close()));

    const bye = { type: "PRESENCE_BYE", room: "r", from: "alice" };
    for (const data of [null, 1, "send", [], {}, { kind: "send" }, { kind: "send", message: bye }]) port2.postMessage(data);
    port2.postMessage({ kind: "send", message: JSON.stringify({ ...bye, from: "bob" }) });
    port2.postMessage({ kind: "send", message: JSON.stringify(bye) });
    await vi.waitFor(() => expect(sent).toEqual([bye]));
  });
});

describe("messages received from a frame", () => {
  const parse = (message: unknown) => parseWireMessage(JSON.stringify(message), "alice", "r");
  const base = { room: "r", from: "alice" };
  const patch = { kind: "crdt-map", fields: {} };

  it("accept every kind of sync message", () => {
    const messages = [
      { ...base, type: "DELTA", hlc, patch },
      { ...base, type: "SYNC_REQ", hlc, state: patch },
      { ...base, type: "SYNC_RES", hlc, state: patch, to: "bob" },
      { ...base, type: "PRESENCE", data: {}, ttlMs: 6000 },
      { ...base, type: "PRESENCE_BYE" }
    ];
    for (const message of messages) expect(parse(message)).toEqual(message);
  });

  it.each([
    ["markup in the type shown by the inspector", { ...base, type: `"><img src=x onerror=alert(1)>` }],
    ["another sender", { ...base, type: "PRESENCE_BYE", from: "bob" }],
    ["another room", { ...base, type: "PRESENCE_BYE", room: "other" }],
    ["a delta without fields", { ...base, type: "DELTA", hlc, patch: {} }],
    ["a response without a recipient", { ...base, type: "SYNC_RES", hlc, state: patch, to: {} }],
    ["presence without data", { ...base, type: "PRESENCE", data: null, ttlMs: 1 }],
    ["an array", [base]],
    ["null", null]
  ])("refuse %s", (_label, message) => {
    expect(parse(message)).toBeNull();
  });

  it("refuse invalid JSON and cut long error messages", () => {
    expect(parseWireMessage("{", "alice", "r")).toBeNull();
    expect(parseFrameMessage({ kind: "error", message: "x".repeat(5000) })).toEqual({
      kind: "error",
      message: "x".repeat(1000)
    });
  });
});

describe("isolation settings", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), "packages/playground", path), "utf8");
  const csp = (html: string) => /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)![1]!;

  it("only the sandboxed page may evaluate code, and it has no network access", () => {
    expect(csp(read("index.html"))).not.toContain("unsafe-eval");
    expect(csp(read("index.html"))).toContain("frame-src 'self'");
    expect(csp(read("public/frame.html"))).toContain("default-src 'none'");
  });

  it("the frame has an opaque origin and refuses to start without one", () => {
    expect(read("src/sandbox/host.ts")).toContain('setAttribute("sandbox", "allow-scripts")');
    expect(read("src/sandbox/frame.ts")).toContain('window.origin !== "null"');
  });
});
