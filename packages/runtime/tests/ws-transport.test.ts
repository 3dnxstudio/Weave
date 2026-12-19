import { afterEach, describe, expect, it } from "vitest";
import type { AppSchema } from "@weave/crdt";
import { createRelayServer, type RelayServer } from "@weave/relay";
import { createApp, WebSocketRelayTransport } from "../src/index.js";

function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (condition()) return resolve();
      if (Date.now() - started > timeoutMs) {
        return reject(new Error("Timed out waiting for condition"));
      }
      setTimeout(check, 20);
    };
    check();
  });
}

const schema: AppSchema = {
  shared: {
    title: { kind: "lww", initial: "Init" },
    votes: { kind: "pn-counter", initial: 0 }
  },
  local: {},
  presence: { cursor: { x: 0, y: 0 } }
};

describe("WebSocketRelayTransport + @weave/relay end-to-end", () => {
  let relay: RelayServer | undefined;

  afterEach(async () => {
    if (relay) {
      await relay.close();
      relay = undefined;
    }
  });

  it("syncs shared CRDTs, presence, and converges after offline disconnect + reconnect", async () => {
    relay = await createRelayServer({ port: 0 });

    const transportAlice = new WebSocketRelayTransport(relay.url, { reconnectMs: 50 });
    const transportBob = new WebSocketRelayTransport(relay.url, { reconnectMs: 50 });

    const alice = createApp({
      name: "WS Demo",
      room: "ws-room-1",
      nodeId: "alice",
      userName: "Alice",
      schema,
      transport: transportAlice,
      presenceThrottleMs: 0
    });

    const bob = createApp({
      name: "WS Demo",
      room: "ws-room-1",
      nodeId: "bob",
      userName: "Bob",
      schema,
      transport: transportBob,
      presenceThrottleMs: 0
    });

    // Wait for both peers to connect and exchange presence
    await waitFor(() => alice.peers.count === 1 && bob.peers.count === 1);

    // Live shared mutation over real WebSocket
    alice.setShared("title", "Live over WebSocket");
    alice.addShared("votes", 1);
    await waitFor(() => bob.getShared("title") === "Live over WebSocket" && bob.getShared("votes") === 1);

    // Simulate Alice going offline
    transportAlice.disconnect();
    alice.setOnline(false);

    alice.addShared("votes", 2); // Offline: Alice local = 3
    bob.addShared("votes", 3);   // Online: Bob = 4

    // Reconnect Alice to the relay -> automatic 1-RTT convergence to 1 + 2 + 3 = 6
    transportAlice.connect("ws-room-1", "alice");
    await waitFor(() => alice.getShared("votes") === 6 && bob.getShared("votes") === 6);

    expect(alice.doc.state()).toEqual(bob.doc.state());

    alice.destroy();
    bob.destroy();
  });
});
