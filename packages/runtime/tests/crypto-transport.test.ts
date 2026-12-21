import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSchema, SyncTransport, WireMessage } from "@weave/crdt";
import { createRelayServer, type RelayServer } from "@weave/relay";
import { createApp, EncryptedTransport, generateRoomKey, roomKeyFromHash, WebSocketRelayTransport } from "../src/index.js";

type Envelope = Extract<WireMessage, { type: "ENCRYPTED" }>;

/** What a relay sees, and a way to speak in its place. */
class Wire implements SyncTransport {
  readonly sent: WireMessage[] = [];
  readonly calls: string[] = [];
  private readonly handlers = new Set<(message: WireMessage) => void>();

  connect(room: string): void {
    this.calls.push(`connect ${room}`);
  }

  send(message: WireMessage): void {
    this.calls.push("send");
    this.sent.push(message);
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  disconnect(): void {
    this.calls.push("disconnect");
  }

  deliver(message: unknown): void {
    for (const handler of this.handlers) handler(message as WireMessage);
  }
}

const presence = (from: string, text: string): WireMessage => ({
  type: "PRESENCE",
  room: "board",
  from,
  data: { text },
  ttlMs: 1000
});

async function open(key: string, nodeId = "alice") {
  const wire = new Wire();
  const transport = await EncryptedTransport.create(wire, key);
  const received: WireMessage[] = [];
  transport.onMessage((message) => received.push(message));
  transport.connect("board", nodeId);
  await vi.waitFor(() => expect(wire.calls).toHaveLength(1));
  return { wire, transport, received };
}

/** Sends messages and returns what the relay gets. */
async function seal(key: string, ...messages: WireMessage[]): Promise<Envelope[]> {
  const { wire, transport } = await open(key);
  for (const message of messages) transport.send(message);
  await vi.waitFor(() => expect(wire.sent).toHaveLength(messages.length));
  return wire.sent as Envelope[];
}

describe("EncryptedTransport", () => {
  it("hides the content, the kind of message and the name of the room", async () => {
    const key = generateRoomKey();
    const { wire, transport } = await open(key);
    transport.send(presence("alice", "top secret"));
    await vi.waitFor(() => expect(wire.sent).toHaveLength(1));
    const seen = JSON.stringify([wire.sent, wire.calls]);
    for (const hidden of ["top secret", "PRESENCE", "board", key]) expect(seen).not.toContain(hidden);
    expect(Object.keys(wire.sent[0]!).sort()).toEqual(["data", "from", "iv", "room", "type"]);
  });

  it("delivers messages in order to a peer with the same key", async () => {
    const key = generateRoomKey();
    // Long and short ones, which do not take the same time to encrypt
    const messages = Array.from({ length: 30 }, (_, i) => presence("alice", "x".repeat(i % 3 === 0 ? 200_000 : 1) + i));
    const envelopes = await seal(key, ...messages);
    const bob = await open(key, "bob");
    envelopes.forEach((envelope) => bob.wire.deliver(envelope));
    await vi.waitFor(() => expect(bob.received).toHaveLength(30));
    expect(bob.received).toEqual(messages);
  });

  it("never encrypts twice the same way", async () => {
    const [a, b] = await seal(generateRoomKey(), presence("alice", "same"), presence("alice", "same"));
    expect(a!.iv).not.toBe(b!.iv);
    expect(a!.data).not.toBe(b!.data);
  });

  it("ignores altered messages, other keys and messages in clear, then goes on", async () => {
    const key = generateRoomKey();
    const [good, last] = (await seal(key, presence("alice", "first"), presence("alice", "last"))) as [Envelope, Envelope];
    const [foreign] = await seal(generateRoomKey(), presence("alice", "foreign"));
    const alter = (text: string): string => (text.startsWith("A") ? "B" : "A") + text.slice(1);
    const bob = await open(key, "bob");
    for (const bad of [
      { ...good, data: alter(good.data) },
      { ...good, iv: alter(good.iv) },
      { ...good, from: "mallory" },
      { ...good, to: "bob" },
      { ...good, data: "" },
      { ...good, data: 42 },
      { ...good, iv: "é" },
      { ...foreign!, room: good.room },
      presence("alice", "in clear"),
      { type: "DELTA", room: "board", from: "alice" },
      {}
    ]) {
      bob.wire.deliver(bad);
    }
    bob.wire.deliver(good);
    bob.wire.deliver(last);
    await vi.waitFor(() => expect(bob.received).toHaveLength(2));
    expect(bob.received).toEqual([presence("alice", "first"), presence("alice", "last")]);
  });

  it("refuses a message of another room, and believes the relay when a peer leaves", async () => {
    const key = generateRoomKey();
    const [elsewhere] = await seal(key, { ...presence("alice", "x"), room: "elsewhere" });
    const bob = await open(key, "bob");
    bob.wire.deliver(elsewhere);
    bob.wire.deliver({ type: "PRESENCE_BYE", room: "whatever", from: "alice" });
    await vi.waitFor(() => expect(bob.received).toEqual([{ type: "PRESENCE_BYE", room: "board", from: "alice" }]));
  });

  it("gives each key and each room its own name on the relay, always the same", async () => {
    const nameOf = async (key: string, room: string): Promise<string> => {
      const wire = new Wire();
      (await EncryptedTransport.create(wire, key)).connect(room, "alice");
      await vi.waitFor(() => expect(wire.calls).toHaveLength(1));
      return wire.calls[0]!;
    };
    const [a, b] = [generateRoomKey(), generateRoomKey()];
    expect(await nameOf(a, "r")).toBe(await nameOf(a, "r"));
    expect(new Set([await nameOf(a, "r"), await nameOf(b, "r"), await nameOf(a, "s")]).size).toBe(3);
  });

  it("sends what was asked before disconnecting", async () => {
    const { wire, transport } = await open(generateRoomKey());
    transport.send(presence("alice", "bye"));
    transport.disconnect();
    await vi.waitFor(() => expect(wire.calls.slice(1)).toEqual(["send", "disconnect"]));
  });

  it("refuses to start without a valid key, or where the browser has no encryption", async () => {
    const wire = new Wire();
    for (const bad of ["", "short", "é".repeat(43), `${generateRoomKey()}A`]) {
      await expect(EncryptedTransport.create(wire, bad), bad).rejects.toThrow(/not valid/);
    }
    vi.stubGlobal("crypto", { getRandomValues: () => {} }); // as in a page served over HTTP
    await expect(EncryptedTransport.create(wire, "A".repeat(43))).rejects.toThrow(/HTTPS/);
    vi.unstubAllGlobals();
    expect(wire.calls).toEqual([]);
  });
});

describe("roomKeyFromHash", () => {
  it("tells a missing key from a damaged one", () => {
    const key = generateRoomKey();
    expect(roomKeyFromHash(`#key=${key}`)).toBe(key);
    expect(roomKeyFromHash(`#tab=2&key=${key}`)).toBe(key);
    for (const none of ["", "#", "#section"]) expect(roomKeyFromHash(none)).toBeNull();
    for (const damaged of ["#key=", `#key=${key.slice(1)}`, `#key=${key}%20`]) {
      expect(() => roomKeyFromHash(damaged), damaged).toThrow(/not valid/);
    }
  });
});

describe("an encrypted room through a real relay", () => {
  let relay: RelayServer | undefined;

  afterEach(async () => {
    await relay?.close();
    relay = undefined;
  });

  const schema: AppSchema = {
    shared: {
      title: { kind: "lww", initial: "" },
      votes: { kind: "pn-counter", initial: 0 },
      notes: { kind: "or-list", item: { kind: "crdt-map", fields: { body: { kind: "rga-text", initial: "" } } } }
    },
    local: {},
    presence: { cursor: null }
  };

  it("converges with the same key, also after going offline, and shows nothing to another key", async () => {
    relay = await createRelayServer({ port: 0 });
    const join = async (nodeId: string, key: string) => {
      const socket = new WebSocketRelayTransport(relay!.url, { reconnectMs: 30 });
      const transport = await EncryptedTransport.create(socket, key);
      const app = createApp({ name: "x", room: "r", nodeId, schema, transport, presenceThrottleMs: 0 });
      return { transport, app };
    };
    const key = generateRoomKey();
    const alice = await join("alice", key);
    const bob = await join("bob", key);
    const eve = await join("eve", generateRoomKey());
    await vi.waitFor(() => expect([alice.app.peers.count, bob.app.peers.count]).toEqual([1, 1]), 3000);

    alice.app.setShared("title", "Secret");
    const id = alice.app.pushShared("notes", { body: "one two" });
    await vi.waitFor(() => expect(bob.app.getShared("notes")).toEqual([{ body: "one two" }]));
    expect(bob.app.getShared("title")).toBe("Secret");

    alice.transport.disconnect();
    await vi.waitFor(() => expect(bob.app.peers.count).toBe(0)); // told by the relay
    alice.app.addShared("votes", 1);
    bob.app.addShared("votes", 1);
    alice.app.setItemField("notes", id, "body", "ONE two");
    bob.app.setItemField("notes", id, "body", "one two three");
    alice.transport.connect("r", "alice");
    await vi.waitFor(() => expect([alice, bob].map(({ app }) => app.getShared("votes"))).toEqual([2, 2]), 3000);
    expect(alice.app.getShared("notes")).toEqual([{ body: "ONE two three" }]);
    expect(alice.app.doc.state()).toEqual(bob.app.doc.state());

    expect(eve.app.peers.count).toBe(0);
    expect(eve.app.getShared("title")).toBe("");
    expect(eve.app.getShared("notes")).toEqual([]);
    for (const { app } of [alice, bob, eve]) app.destroy();
  });
});
