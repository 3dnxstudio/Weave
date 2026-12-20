import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSchema, NodeId, SyncTransport, WireMessage } from "@weave/crdt";
import { createApp, WebRTCTransport, type WebRTCTransportOptions } from "../src/index.js";

/** Relay in memory, whose connections can be cut one by one. */
class Hub {
  readonly log: WireMessage[] = [];
  private readonly members = new Map<NodeId, Member>();

  join(id: NodeId): Member {
    const member = new Member(this, id);
    this.members.set(id, member);
    return member;
  }

  route(from: Member, message: WireMessage): void {
    this.log.push(message);
    const to = "to" in message ? message.to : undefined;
    for (const member of this.members.values()) {
      if (member !== from && member.online && (!to || to === member.id)) member.receive(message);
    }
  }

  cut(id: NodeId): void {
    const member = this.members.get(id)!;
    member.setOnline(false);
    this.route(member, { type: "PRESENCE_BYE", room: "r", from: id });
  }

  restore(id: NodeId): void {
    this.members.get(id)!.setOnline(true);
  }

  /** Kinds of the messages that went through the relay since the last call. */
  kinds(): string[] {
    return this.log.splice(0).map((message) => message.type);
  }
}

class Member implements SyncTransport {
  online = false;
  private handler: (message: WireMessage) => void = () => {};
  private status: (online: boolean) => void = () => {};
  constructor(
    private readonly hub: Hub,
    readonly id: NodeId
  ) {}
  connect(): void {
    this.setOnline(true);
  }
  disconnect(): void {
    this.online = false;
  }
  send(message: WireMessage): void {
    if (this.online) this.hub.route(this, structuredClone(message));
  }
  receive(message: WireMessage): void {
    queueMicrotask(() => this.online && this.handler(structuredClone(message)));
  }
  onMessage(handler: (message: WireMessage) => void): () => void {
    this.handler = handler;
    return () => {};
  }
  onStatusChange(handler: (online: boolean) => void): () => void {
    this.status = handler;
    return () => {};
  }
  setOnline(online: boolean): void {
    this.online = online;
    queueMicrotask(() => this.status(online));
  }
}

class FakeChannel {
  readyState = "connecting";
  other: FakeChannel | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  static sent: string[] = [];
  /** Messages accepted but never delivered, as when the network has just been cut. */
  static isCut = false;

  send(data: string): void {
    if (this.readyState !== "open") throw new Error("not open");
    FakeChannel.sent.push(data);
    const { other } = this;
    if (!FakeChannel.isCut) queueMicrotask(() => other?.onmessage?.({ data }));
  }
  open(): void {
    this.readyState = "open";
    this.onopen?.();
  }
  close(): void {
    for (const end of [this, this.other]) {
      if (!end || end.readyState === "closed") continue;
      end.readyState = "closed";
      queueMicrotask(() => end.onclose?.());
    }
  }
}

/** Stands for `RTCPeerConnection`: the two ends find each other through their descriptions. */
class FakeConnection {
  static all: FakeConnection[] = [];
  static isBlocked = false;
  readonly id = FakeConnection.all.push(this) - 1;
  readonly candidates: unknown[] = [];
  connectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  channel: FakeChannel | null = null;
  onicecandidate: ((event: { candidate: { toJSON(): object } | null }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ondatachannel: ((event: { channel: FakeChannel }) => void) | null = null;

  createDataChannel(): FakeChannel {
    return (this.channel = new FakeChannel());
  }
  async setLocalDescription(): Promise<void> {
    this.localDescription = { type: this.remoteDescription ? "answer" : "offer", sdp: String(this.id) };
    // Sometimes known before the description is even sent
    this.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: `from ${this.id}` }) } });
    this.onicecandidate?.({ candidate: null });
  }
  async setRemoteDescription(description: { type: string; sdp: string }): Promise<void> {
    this.remoteDescription = description;
    if (description.type !== "answer" || FakeConnection.isBlocked) return;
    const callee = FakeConnection.all[Number(description.sdp)]!;
    const channel = new FakeChannel();
    [channel.other, this.channel!.other] = [this.channel, channel];
    callee.channel = channel;
    callee.ondatachannel?.({ channel });
    this.channel!.open();
    queueMicrotask(() => channel.open());
  }
  async addIceCandidate(candidate: unknown): Promise<void> {
    if (!this.remoteDescription) throw new Error("no description yet");
    this.candidates.push(candidate);
  }
  setState(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
  close(): void {
    this.connectionState = "closed";
    this.channel?.close();
  }
}

const schema: AppSchema = {
  shared: { title: { kind: "lww", initial: "" }, votes: { kind: "pn-counter", initial: 0 } },
  local: {},
  presence: { cursor: null }
};
const createConnection = () => new FakeConnection() as unknown as RTCPeerConnection;

let hub: Hub;
const apps: Array<{ destroy(): void }> = [];

function join(nodeId: NodeId, options: WebRTCTransportOptions = {}) {
  const transport = new WebRTCTransport(hub.join(nodeId), { createConnection, ...options });
  const app = createApp({ name: "x", room: "r", nodeId, schema, transport, presenceThrottleMs: 0 });
  apps.push(app);
  return { app, transport };
}

const wait = (ms = 20) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  hub = new Hub();
  FakeConnection.all = [];
  FakeConnection.isBlocked = false;
  FakeChannel.sent = [];
  FakeChannel.isCut = false;
});

afterEach(() => {
  for (const app of apps.splice(0)) app.destroy();
  vi.useRealTimers();
});

describe("WebRTCTransport", () => {
  it.each([
    ["alice", "bob"],
    ["bob", "alice"]
  ])("connects with a single call, whoever joins first (%s, %s)", async (first, second) => {
    const a = join(first);
    await wait();
    const b = join(second);
    await wait();
    expect([a.transport.directPeers, b.transport.directPeers]).toEqual([1, 1]);
    const offers = hub.log.filter((m) => m.type === "SIGNAL" && m.description?.type === "offer");
    expect(offers.map((m) => m.from)).toEqual(["alice"]);
    expect(FakeConnection.all).toHaveLength(2);
    expect(FakeConnection.all.map((c) => c.candidates.length)).toEqual([1, 1]);
  });

  it("leaves the relay as soon as everyone is connected directly", async () => {
    const [alice, bob] = [join("alice"), join("bob")];
    await wait();
    hub.kinds();
    alice.app.setShared("title", "direct");
    bob.app.addShared("votes", 1);
    bob.app.setPresence("cursor", { x: 1, y: 2 });
    await wait(5000); // several heartbeats
    expect(bob.app.getShared("title")).toBe("direct");
    expect(alice.app.getShared("votes")).toBe(1);
    expect(alice.app.peers[0]?.presence.cursor).toEqual({ x: 1, y: 2 });
    expect(hub.kinds()).toEqual([]);
  });

  it("uses the relay for everyone while one of them is not connected directly", async () => {
    const alice = join("alice");
    const bob = join("bob");
    await wait();
    const carol = join("carol", { createConnection: undefined }); // a browser without WebRTC
    await wait();
    hub.kinds();
    FakeChannel.sent = [];
    alice.app.setShared("title", "for all");
    await wait();
    expect([bob, carol].map(({ app }) => app.getShared("title"))).toEqual(["for all", "for all"]);
    expect(hub.kinds()).toEqual(["DELTA"]);
    expect(FakeChannel.sent).toEqual([]); // not twice

    carol.app.destroy();
    await wait();
    hub.kinds();
    alice.app.setShared("title", "for two");
    await wait();
    expect(bob.app.getShared("title")).toBe("for two");
    expect(hub.kinds()).toEqual([]);
  });

  it("stays on the relay when networks do not allow it, then tries again", async () => {
    FakeConnection.isBlocked = true;
    const [alice, bob] = [join("alice"), join("bob")];
    await wait(12_000);
    alice.app.setShared("title", "relayed");
    await wait();
    expect(bob.app.getShared("title")).toBe("relayed");
    expect(FakeConnection.all).toHaveLength(2); // a single attempt so far
    expect(FakeConnection.all.every((c) => c.connectionState === "closed")).toBe(true);

    FakeConnection.isBlocked = false;
    await wait(30_000);
    expect([alice.transport.directPeers, bob.transport.directPeers]).toEqual([1, 1]);
  });

  it("goes back to the relay after a cut, without losing what was on its way", async () => {
    const [alice, bob] = [join("alice"), join("bob")];
    await wait();
    FakeChannel.isCut = true;
    for (const connection of FakeConnection.all) connection.setState("disconnected");
    alice.app.addShared("votes", 1);
    bob.app.addShared("votes", 1);
    await wait(1000);
    expect(bob.app.getShared("votes")).toBe(1);
    await wait(3000);
    expect([alice, bob].map(({ app }) => app.getShared("votes"))).toEqual([2, 2]);
    expect([alice, bob].map(({ app }) => [app.peers.count, app.network.online])).toEqual([[1, true], [1, true]]);
    expect(alice.transport.directPeers).toBe(0);
  });

  it("waits for a connection that comes back by itself", async () => {
    const alice = join("alice");
    join("bob");
    await wait();
    FakeConnection.all[0]!.setState("disconnected");
    await wait(1000);
    FakeConnection.all[0]!.setState("connected");
    await wait(10_000);
    expect(alice.transport.directPeers).toBe(1);
  });

  it("goes on without the relay, and syncs with the others when it is back", async () => {
    const [alice, bob] = [join("alice"), join("bob")];
    await wait();
    hub.cut("alice");
    hub.cut("bob");
    await wait(10_000);
    expect([alice, bob].map(({ app }) => [app.peers.count, app.network.online])).toEqual([[1, true], [1, true]]);
    alice.app.setShared("title", "no relay");
    await wait();
    expect(bob.app.getShared("title")).toBe("no relay");

    const carol = join("carol"); // alone on the relay
    await wait();
    expect(carol.app.peers.count).toBe(0);
    hub.restore("alice");
    await wait();
    expect(carol.app.getShared("title")).toBe("no relay");
    hub.restore("bob");
    await wait(3000);
    expect([alice, bob, carol].map(({ transport }) => transport.directPeers)).toEqual([2, 2, 2]);
  });

  it("is offline once both the relay and the direct connections are lost", async () => {
    const [alice, bob] = [join("alice"), join("bob")];
    await wait();
    hub.cut("alice");
    await wait();
    FakeConnection.all[0]!.setState("failed");
    await wait();
    expect([alice.app.network.online, alice.app.peers.count]).toEqual([false, 0]);
    expect(bob.app.network.online).toBe(true);
  });

  it("forgets the others when everything is lost at once", async () => {
    const alice = join("alice");
    join("bob");
    await wait();
    hub.cut("alice");
    FakeConnection.all[0]!.setState("failed");
    await wait(10_000); // as without direct connections, presence expires by itself
    expect([alice.app.network.online, alice.app.peers.count]).toEqual([false, 0]);
  });

  it("notices a peer that left without saying so", async () => {
    const alice = join("alice");
    join("bob");
    await wait();
    FakeChannel.isCut = true; // its page is gone, but the connection does not know it yet
    hub.cut("bob");
    await wait(1000);
    expect(alice.app.peers.count).toBe(1);
    await wait(2000);
    expect(alice.app.peers.count).toBe(0);
  });

  it("says goodbye directly", async () => {
    const [alice, bob] = [join("alice"), join("bob")];
    await wait();
    hub.kinds();
    bob.app.destroy();
    await wait();
    expect(alice.app.peers.count).toBe(0);
    expect(hub.kinds()).toEqual([]);
  });

  it("sends long messages in parts, without cutting an emoji", async () => {
    const [alice, bob] = [join("alice"), join("bob")];
    await wait();
    FakeChannel.sent = [];
    // With one character more or less, one of the two has an emoji right where a part ends
    for (const text of ["😀".repeat(30_000), "x" + "😀".repeat(30_000)]) {
      alice.app.setShared("title", text);
      await wait();
      expect(bob.app.getShared("title")).toBe(text);
    }
    expect(FakeChannel.sent.length).toBeGreaterThan(3);
    for (const part of FakeChannel.sent) {
      expect(part.length).toBeLessThanOrEqual(16_001);
      expect(part.isWellFormed()).toBe(true);
    }
  });

  it("ignores a peer speaking for another one, another room, or nonsense", async () => {
    const alice = join("alice");
    join("bob");
    await wait();
    const received: WireMessage[] = [];
    alice.transport.onMessage((message) => received.push(message));
    const channel = FakeConnection.all[0]!.channel!;
    const bye = { type: "PRESENCE_BYE", room: "r", from: "carol" };
    for (const data of [bye, { ...bye, from: "bob", room: "other" }, null, 3, [], { type: "SIGNAL", room: "r", from: "bob" }]) {
      channel.onmessage!({ data: `.${JSON.stringify(data)}` });
    }
    channel.onmessage!({ data: ".{" });
    expect(received).toEqual([]);
    expect(alice.transport.directPeers).toBe(1);
  });

  it("only accepts calls from the side that should call, and ignores an earlier attempt", async () => {
    FakeConnection.isBlocked = true;
    join("bob");
    await wait();
    const stranger = hub.join("zoe");
    stranger.connect();
    const call = { type: "SIGNAL", room: "r", from: "zoe", to: "bob", session: "1" } as const;
    stranger.send({ ...call, description: { type: "offer", sdp: "0" } });
    stranger.send({ ...call, candidate: { candidate: "x" } });
    await wait();
    expect(FakeConnection.all).toHaveLength(0);

    join("alice");
    await wait();
    const [caller] = FakeConnection.all;
    hub.join("mallory").send({ ...call, from: "bob", to: "alice", session: "old", candidate: { candidate: "late" } });
    await wait();
    expect(JSON.stringify(caller!.candidates)).not.toContain("late");
  });

  it("stays on the relay in a large room", async () => {
    const members = ["a", "b", "c", "d"].map((id) => join(id, { maxPeers: 2 }));
    await wait(3000);
    members[0]!.app.setShared("title", "big room");
    await wait();
    expect(members.map(({ app }) => app.getShared("title"))).toEqual(Array(4).fill("big room"));
    expect(hub.kinds()).toContain("DELTA");
  });
});
