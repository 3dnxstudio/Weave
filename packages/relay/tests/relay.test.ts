import { afterEach, describe, expect, it, vi } from "vitest";
import net from "node:net";
import type { WireMessage } from "@weave/crdt";
import { createRelayServer, type RelayServer } from "../src/index.js";

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = (err) => reject(err);
  });
}

function nextMessage(ws: WebSocket, timeoutMs = 2000): Promise<WireMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS message")), timeoutMs);
    ws.onmessage = (ev) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(ev.data)) as WireMessage);
    };
  });
}

describe("@weave/relay — Schema-blind WebSocket room relay", () => {
  let server: RelayServer | undefined;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = undefined;
    }
  });

  it("routes DELTA within a room, isolates other rooms, unicasts SYNC_RES, and emits PRESENCE_BYE on close", async () => {
    server = await createRelayServer({ port: 0 });

    const alice = await openWs(`${server.url}?room=alpha&nodeId=alice`);
    const bob = await openWs(`${server.url}?room=alpha&nodeId=bob`);
    const eve = await openWs(`${server.url}?room=beta&nodeId=eve`);

    const eveReceived: WireMessage[] = [];
    eve.onmessage = (ev) => eveReceived.push(JSON.parse(String(ev.data)) as WireMessage);

    // 1. DELTA broadcast within room "alpha"
    const bobDeltaPromise = nextMessage(bob);
    const deltaMsg: WireMessage = {
      type: "DELTA",
      room: "alpha",
      from: "alice",
      hlc: { ts: 1000, count: 0, node: "alice" },
      patch: { kind: "crdt-map", fields: {} }
    };
    alice.send(JSON.stringify(deltaMsg));

    const receivedDelta = await bobDeltaPromise;
    expect(receivedDelta).toEqual(deltaMsg);
    expect(eveReceived).toHaveLength(0);

    // 2. Unicast SYNC_RES only reaches `to`
    const aliceSyncPromise = nextMessage(alice);
    const syncRes: WireMessage = {
      type: "SYNC_RES",
      room: "alpha",
      from: "bob",
      to: "alice",
      hlc: { ts: 1010, count: 0, node: "bob" },
      state: { kind: "crdt-map", fields: {} }
    };
    bob.send(JSON.stringify(syncRes));
    expect(await aliceSyncPromise).toEqual(syncRes);

    // The relay cannot read an encrypted message, but follows its address in the same way
    const carol = await openWs(`${server.url}?room=alpha&nodeId=carol`);
    const carolReceived: unknown[] = [];
    carol.onmessage = (ev) => carolReceived.push(JSON.parse(String(ev.data)));
    const forAlice: WireMessage = { type: "ENCRYPTED", room: "alpha", from: "bob", to: "alice", iv: "i", data: "d" };
    const forAll: WireMessage = { type: "ENCRYPTED", room: "alpha", from: "alice", iv: "i", data: "d" };
    const aliceEncryptedPromise = nextMessage(alice);
    bob.send(JSON.stringify(forAlice));
    expect(await aliceEncryptedPromise).toEqual(forAlice);
    const bobEncryptedPromise = nextMessage(bob);
    alice.send(JSON.stringify(forAll));
    expect(await bobEncryptedPromise).toEqual(forAll);
    await vi.waitFor(() => expect(carolReceived).toEqual([forAll]));

    // 3. Disconnecting Bob synthesizes PRESENCE_BYE for Alice
    const byePromise = nextMessage(alice);
    bob.close();
    const byeMsg = await byePromise;
    expect(byeMsg).toEqual({ type: "PRESENCE_BYE", room: "alpha", from: "bob" });

    alice.close();
    carol.close();
    eve.close();
  });

  const presence = (from: string, name = from): string =>
    JSON.stringify({ type: "PRESENCE", room: "r", from, ttlMs: 1, data: { name } });
  const closing = (ws: WebSocket): Promise<number> => new Promise((resolve) => (ws.onclose = ({ code }) => resolve(code)));
  const listen = (ws: WebSocket): Array<{ type: string; from: string; data?: { name: string } }> => {
    const received: Array<{ type: string; from: string }> = [];
    ws.onmessage = (ev) => received.push(JSON.parse(String(ev.data)) as { type: string; from: string });
    return received;
  };
  /** Speaks to the relay byte by byte. */
  const raw = async (request: string, then?: Buffer): Promise<void> => {
    const socket = net.connect(server!.port, "127.0.0.1");
    socket.on("error", () => {});
    socket.write(request);
    await new Promise((resolve) => socket.once("data", resolve));
    if (then) socket.write(then);
    await new Promise((resolve) => (socket.closed ? resolve(null) : socket.once("close", resolve)));
  };
  const upgrade = (path: string): string =>
    `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;

  it("goes on after what is not a message", async () => {
    server = await createRelayServer({ port: 0 });
    const alice = await openWs(`${server.url}?room=r&nodeId=alice`);
    const received = listen(alice);
    const garbage = Buffer.from([0xff, 0xff, 0xff, 0xff]);
    await raw(upgrade("/?room=r&nodeId=mallory"), garbage);
    await raw(upgrade("//"), garbage);
    const bob = await openWs(`${server.url}?room=r&nodeId=bob`);
    for (const wrong of ["{", "null", "[]", '{"type":1}', '{"type":"DELTA","room":"r"}']) bob.send(wrong);
    bob.send(presence("bob"));
    await vi.waitFor(() => expect(received.at(-1)).toMatchObject({ type: "PRESENCE", from: "bob" }));
    expect(received.map(({ from }) => from)).toEqual(["mallory", "bob"]);
  });

  it("closes who sends too much, and nobody else", async () => {
    server = await createRelayServer({ port: 0, maxMessageBytes: 1000, maxMessagesPerSecond: 20, maxClients: 3 });
    const open = (id: string) => openWs(`${server!.url}?room=r&nodeId=${id}`);
    const alice = await open("alice");
    const received = listen(alice);

    const large = await open("large");
    const largeClosed = closing(large);
    large.send(presence("large", "x".repeat(2000)));
    expect(await largeClosed).toBe(1009);

    const fast = await open("fast");
    const fastClosed = closing(fast);
    for (let i = 0; i < 100; i++) fast.send(presence("fast"));
    expect(await fastClosed).toBe(1008);
    expect(received.filter(({ from, type }) => from === "fast" && type === "PRESENCE")).toHaveLength(40);
    expect(received.some(({ from, type }) => from === "large" && type === "PRESENCE")).toBe(false);

    await vi.waitFor(() => expect(server!.clientCount()).toBe(1));
    await open("b");
    await open("c");
    expect(await closing(await open("d"))).toBe(1013);
    expect(server.clientCount()).toBe(3);
  });

  it("does not let a client pass for another one", async () => {
    server = await createRelayServer({ port: 0 });
    const [alice, bob] = [await openWs(`${server.url}?room=r&nodeId=alice`), await openWs(`${server.url}?room=r&nodeId=bob`)];
    const [forAlice, forBob] = [listen(alice), listen(bob)];

    expect(await closing(await openWs(`${server.url}?room=r&nodeId=alice`))).toBe(4009);
    const late = await openWs(server.url); // Gives its identifier in its first message
    const lateClosed = closing(late);
    late.send(presence("alice", "fake"));
    expect(await lateClosed).toBe(4009);
    const mallory = await openWs(`${server.url}?room=r&nodeId=mallory`);
    mallory.send(presence("alice", "fake"));
    mallory.send(presence("mallory"));
    alice.send(presence("alice", "real"));
    bob.send(presence("bob"));

    await vi.waitFor(() => expect(forAlice.map(({ from }) => from)).toEqual(["mallory", "bob"]));
    await vi.waitFor(() => expect(forBob.map(({ data }) => data?.name)).toEqual(["mallory", "real"]));
  });

  it("gives the place of a connection that no longer answers to the next one", async () => {
    server = await createRelayServer({ port: 0, heartbeatMs: 60_000 });
    const lost = net.connect(server.port, "127.0.0.1"); // Never answers to a ping
    lost.on("error", () => {});
    lost.write(upgrade("/?room=r&nodeId=alice"));
    await vi.waitFor(() => expect(server!.roomCount()).toBe(1));
    expect(await closing(await openWs(`${server.url}?room=r&nodeId=alice`))).toBe(4009);
    await vi.waitFor(() => expect(server!.clientCount()).toBe(0), 4000);
    const again = await openWs(`${server.url}?room=r&nodeId=alice`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(again.readyState).toBe(WebSocket.OPEN);
  });

  it("notices by itself who is gone", async () => {
    server = await createRelayServer({ port: 0, heartbeatMs: 40 });
    const alice = await openWs(`${server.url}?room=r&nodeId=alice`);
    const received = listen(alice);
    const lost = net.connect(server.port, "127.0.0.1");
    lost.on("error", () => {});
    lost.write(upgrade("/?room=r&nodeId=lost"));
    await vi.waitFor(() => expect(received).toEqual([{ type: "PRESENCE_BYE", room: "r", from: "lost" }]));
    expect(alice.readyState).toBe(WebSocket.OPEN);
  });

  it("only accepts the pages and the clients it is told to", async () => {
    const connect = async (origin: string, query = ""): Promise<boolean> => {
      const { WebSocket: Client } = await import("ws");
      const ws = new Client(`${server!.url}?${query}`, { origin });
      return new Promise((resolve) => {
        ws.on("open", () => resolve(true));
        ws.on("error", () => resolve(false));
      });
    };
    server = await createRelayServer({ port: 0, allowedOrigins: "same", authorize: ({ url }) => !url?.includes("bad") });
    expect(await connect(`http://127.0.0.1:${server.port}`)).toBe(true);
    expect(await connect(`http://127.0.0.1:${server.port}`, "token=bad")).toBe(false);
    expect(await connect("http://elsewhere.test")).toBe(false);
    await server.close();
    server = await createRelayServer({ port: 0, allowedOrigins: ["https://app.test"] });
    expect(await connect("https://app.test")).toBe(true);
    expect(await connect(`http://127.0.0.1:${server.port}`)).toBe(false);
  });
});
