import { afterEach, describe, expect, it, vi } from "vitest";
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
});
