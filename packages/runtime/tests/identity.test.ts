import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VirtualNetwork, type AppSchema } from "@weave/crdt";
import { browserIdentity, createApp, type UserIdentity } from "../src/index.js";

const schema: AppSchema = { shared: { votes: { kind: "pn-counter", initial: 0 } }, local: {}, presence: { cursor: 0 } };
const saved = new Map<string, string>();
const listeners = new Set<(event: { key: string }) => void>();

beforeEach(() => {
  saved.clear();
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  vi.stubGlobal("addEventListener", (_: string, listener: (event: { key: string }) => void) => listeners.add(listener));
  vi.stubGlobal("removeEventListener", (_: string, listener: (event: { key: string }) => void) => listeners.delete(listener));
});
afterEach(() => vi.unstubAllGlobals());

const join = (net: VirtualNetwork, nodeId: string, identity?: UserIdentity) =>
  createApp({ name: "x", room: "r", nodeId, schema, identity, transport: net.createTransport(nodeId) });

describe("the identity kept in the browser", () => {
  it("is the same from one page to the next, with its new name", () => {
    const first = browserIdentity();
    expect(first.user).toMatch(/^[0-9a-v]{16}$/);
    expect(first.name).toMatch(/^Peer \w{4}$/);
    first.rename("Ana");
    expect(browserIdentity()).toMatchObject({ user: first.user, name: "Ana" });
  });

  it("gives way to the name of the link, for this page only", () => {
    const { user } = browserIdentity();
    const page = browserIdentity("Guest");
    expect(page).toMatchObject({ user, name: "Guest" });
    expect(browserIdentity().name).toMatch(/^Peer /);
    page.rename("Bob");
    expect(browserIdentity().name).toBe("Bob");
  });

  it.each([["damaged", "{"], ["of another kind", "[1]"], ["empty", '{"user":""}']])("starts again when what is kept is %s", (_, value) => {
    saved.set("weave:me", value);
    const { user } = browserIdentity();
    expect(user).toHaveLength(16);
    expect(browserIdentity().user).toBe(user);
  });

  it("lasts as long as the page when nothing can be kept", () => {
    vi.stubGlobal("localStorage", undefined);
    const identity = browserIdentity();
    identity.rename("Ana");
    expect(identity.name).toBe("Ana");
  });
});

describe("the name of a peer", () => {
  it("is known by the others, and follows its changes, even from another page", async () => {
    const net = new VirtualNetwork({ immediate: true });
    const identity = browserIdentity("Ana");
    const [ana, bob] = [join(net, "a", identity), join(net, "b")];
    expect(bob.peers[0]).toMatchObject({ id: "a", user: identity.user, name: "Ana" });
    expect(ana.peers[0]).toMatchObject({ id: "b", user: "b", name: "b" });

    let shown = "";
    ana.effect(() => void (shown = ana.me.name));
    ana.setName("Anna");
    expect([shown, ana.me.user]).toEqual(["Anna", identity.user]);
    await vi.waitFor(() => expect(bob.peers[0]!.name).toBe("Anna"));

    browserIdentity().rename("Annie");
    for (const listener of listeners) listener({ key: "weave:me" });
    expect(shown).toBe("Annie");
    ana.setName("x".repeat(500));
    expect(ana.me.name).toHaveLength(100);
    for (const app of [ana, bob]) app.destroy();
    expect(listeners.size).toBe(0);
  });

  it("leaves a presence variable named 'user' to the program", () => {
    const net = new VirtualNetwork({ immediate: true });
    const app = join(net, "a");
    const other = createApp({ name: "x", room: "r", nodeId: "b", schema: { ...schema, presence: { user: "mine" } }, transport: net.createTransport("b") });
    expect(app.peers[0]!.user).toBe("mine");
    for (const each of [app, other]) each.destroy();
  });
});
