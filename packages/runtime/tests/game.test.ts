import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compile, FUNCTIONS, SOUNDS } from "@weave/compiler";
import { VirtualNetwork } from "@weave/crdt";
import * as rt from "../src/index.js";

const MOVE = { shared: {}, local: {}, presence: { at: { x: 0, y: 0 } } };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the host", () => {
  const net = () => new VirtualNetwork({ immediate: true });
  const join = (on: VirtualNetwork, nodeId: string) =>
    rt.createApp({ name: "x", room: "r", nodeId, schema: MOVE, transport: on.createTransport(nodeId), presenceThrottleMs: 0 });

  it("is a single peer, replaced as soon as it leaves", () => {
    const room = net();
    const apps = ["bob", "alice", "carol"].map((id) => join(room, id));
    const hosts = () => apps.filter((app) => app.me.isHost).map((app) => app.nodeId);
    vi.advanceTimersByTime(1000);
    expect(hosts()).toEqual(["alice"]);
    apps[1]!.destroy();
    apps.splice(1, 1);
    expect(hosts()).toEqual(["bob"]);
  });

  it("is not a newcomer who does not know the others yet", () => {
    const room = net();
    const bob = join(room, "bob");
    vi.advanceTimersByTime(1000);
    const alice = join(room, "alice");
    room.setOnline("alice", false); // nothing has reached her
    expect([alice.me.isHost, bob.me.isHost]).toEqual([false, false]);
    let refreshed = 0;
    alice.effect(() => void (alice.me.isHost && refreshed++));
    vi.advanceTimersByTime(1000);
    expect([alice.me.isHost, refreshed]).toEqual([true, 1]);
  });

  it("is someone else while its page is hidden", () => {
    const room = net();
    const page = { hidden: false, listeners: new Set<() => void>() };
    const document = {
      get hidden() {
        return page.hidden;
      },
      addEventListener: (_: string, fn: () => void) => page.listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => page.listeners.delete(fn)
    };
    vi.stubGlobal("document", document);
    const alice = join(room, "alice");
    vi.unstubAllGlobals(); // Bob has another page
    const bob = join(room, "bob");
    vi.advanceTimersByTime(1000);
    const hide = (hidden: boolean) => {
      page.hidden = hidden;
      vi.stubGlobal("document", document);
      for (const fn of page.listeners) fn();
      vi.unstubAllGlobals();
      return [alice.me.isHost, bob.me.isHost];
    };
    expect(hide(false)).toEqual([true, false]);
    expect(hide(true)).toEqual([false, true]);
    expect(bob.peers[0]).toMatchObject({ id: "alice", presence: { at: { x: 0, y: 0 } } });
    expect(hide(false)).toEqual([true, false]);
    vi.stubGlobal("document", document);
    alice.destroy();
    expect(page.listeners.size).toBe(0);
  });

  it("is always this peer in an app that is not shared", () => {
    expect(rt.createApp({ name: "x", room: "r", schema: MOVE }).me.isHost).toBe(true);
  });
});

describe("colors", () => {
  it("are different as long as there are enough of them, and stay the same for the first ones", () => {
    const net = new VirtualNetwork({ immediate: true });
    const join = (nodeId: string, userColor?: string) =>
      rt.createApp({ name: "x", room: "r", nodeId, userColor, schema: MOVE, transport: net.createTransport(nodeId), presenceThrottleMs: 0 });
    // Five of them would have the same one on their own
    const ids = ["a", "g", "m", "s", "y", "b"].map((id) => `peer-${id}`);
    const [alone, ...others] = ids.map((nodeId) => rt.createApp({ name: "x", room: "r", nodeId, schema: MOVE }).me.color);
    expect(others.slice(0, 4)).toEqual(Array(4).fill(alone));
    const apps = ids.map((id) => join(id));
    expect(new Set(apps.map((app) => app.me.color)).size).toBe(6);
    expect(apps[0]!.me.color).toBe(alone);
    for (const app of apps) expect(new Set(app.peers.map(({ color }) => color)).size).toBe(5);
    expect(join("peer-z").me.color).toMatch(/^#/); // none is left
    expect(join("peer-zz", alone).me.color).toBe(alone); // chosen on purpose
  });
});

describe("the loop", () => {
  it("gives the time of each frame, never too long, as one update, until the app is closed", () => {
    let frame: ((now: number) => void) | undefined;
    vi.stubGlobal("requestAnimationFrame", (fn: (now: number) => void) => {
      frame = fn;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => (frame = undefined));
    const app = rt.createApp({ name: "x", room: "r", schema: { ...MOVE, local: { a: 0, b: 0 } } });
    const steps: number[] = [];
    rt.onTick(app, (dt) => {
      steps.push(dt);
      app.setLocal("a", steps.length);
      app.setLocal("b", steps.length);
    });
    let refreshed = -1;
    app.effect(() => void refreshed++);
    for (const now of [1000, 1016, 1032, 9000, 9010]) frame!(now);
    expect(steps.map((dt) => Number(dt.toFixed(3)))).toEqual([0.016, 0.016, 0.05, 0.01]);
    expect(refreshed).toBe(4);
    app.destroy();
    expect(frame).toBeUndefined();
  });

  it("refreshes the view for what this peer sends only if it is shown", () => {
    const app = rt.createApp({ name: "x", room: "r", schema: MOVE });
    let refreshed = -1;
    app.effect(() => void refreshed++);
    app.setPresence("at", { x: 1, y: 1 });
    expect(refreshed).toBe(0);
    app.effect(() => void app.getPresence("at"));
    app.setPresence("at", { x: 2, y: 2 });
    expect(refreshed).toBe(1);
  });
});

describe("what the language gives", () => {
  it("keys: a direction of the same length in diagonal", () => {
    const keys = (...codes: string[]) => rt.keysFrom(new Set(codes));
    expect(keys()).toEqual({ up: false, down: false, left: false, right: false, space: false, x: 0, y: 0 });
    expect(keys("KeyD", "Space")).toMatchObject({ right: true, space: true, x: 1, y: 0 });
    expect(keys("ArrowLeft", "KeyD")).toMatchObject({ left: true, right: true, x: 0 });
    const { x, y } = keys("ArrowUp", "KeyA");
    expect([x < 0, y < 0, Math.hypot(x, y).toFixed(6)]).toEqual([true, true, "1.000000"]);
  });

  it("the functions and the sounds that the compiler announces", () => {
    for (const name of FUNCTIONS.keys()) expect(typeof (rt as Record<string, unknown>)[name], name).toBe("function");
    expect(rt.SOUND_NAMES).toEqual(SOUNDS);
    expect(() => rt.playSound("pickup")).not.toThrow(); // silent without a browser
    expect([rt.clamp(5, 0, 3), rt.clamp(-5, 0, 3), rt.round(2.6), rt.distance({ x: 0, y: 3 }, { x: 4, y: 0 })]).toEqual([3, 0, 3, 5]);
    for (let i = 0; i < 100; i++) expect(Math.abs(rt.random(-2, 2))).toBeLessThanOrEqual(2);
  });
});

describe("StarTag", () => {
  const { code, schema, diagnostics } = compile(readFileSync("examples/startag.wv", "utf8"));
  const body = code
    .replace(/^import \* as rt from "@weave\/runtime";/m, "")
    .replaceAll("export const ", "const ")
    .replaceAll("export function ", "function ");

  /** Players who always go to the closest star. One call of `play` is a twentieth of a second for everyone. */
  function start(names: string[]) {
    const net = new VirtualNetwork({ immediate: true });
    const join = (nodeId: string) => {
      const app = rt.createApp({ name: "s", room: "r", nodeId, schema, transport: net.createTransport(nodeId), presenceThrottleMs: 0 });
      const { createProgram } = new Function("rt", `${body}\nreturn { createProgram };`)(rt) as {
        createProgram(app: rt.WeaveAppInstance): {
          actions: Record<string, (...args: unknown[]) => void>;
          computeds: Record<string, () => unknown>;
        };
      };
      const { actions, computeds } = createProgram(app);
      return {
        app,
        actions,
        team: () => computeds.team!(),
        score: () => app.getPresence("score") as number,
        online(online: boolean) {
          net.setOnline(nodeId, online);
          app.setOnline(online);
        },
        step() {
          const at = app.getPresence("player") as { x: number; y: number };
          const stars = app.getSharedList("stars").filter((s) => s.shown) as unknown as Array<{ x: number; y: number }>;
          stars.sort((a, b) => rt.distance(at, a) - rt.distance(at, b));
          if (stars[0]) app.setLocal("target", { x: stars[0].x, y: stars[0].y });
          actions.step!(0.05);
        }
      };
    };
    const players = names.map(join);
    vi.advanceTimersByTime(1000);
    const play = (seconds: number) => {
      for (let i = 0; i < seconds * 20; i++) for (const player of players) player.step();
    };
    return { players, play };
  }
  const shared = (player: { app: rt.WeaveAppInstance }, name: string) => player.app.getShared(name) as number;

  it("compiles without any warning", () => {
    expect(diagnostics).toEqual([]);
  });

  it("keeps one clock and one score for everyone, even when the host leaves", () => {
    const { players, play } = start(["alice", "bob", "carol"]);
    play(20);
    expect(shared(players[0]!, "timeLeft")).toBeGreaterThanOrEqual(39);
    expect(shared(players[0]!, "timeLeft")).toBeLessThanOrEqual(41);
    const gone = players.shift()!;
    const hers = gone.score();
    gone.app.destroy();
    play(45);
    for (const player of players) {
      expect(shared(player, "timeLeft")).toBe(0);
      expect(player.team()).toBe(hers + players[0]!.score() + players[1]!.score());
    }
    expect(players[0]!.team()).toBeGreaterThan(20); // the host went on showing new stars

    const total = players[0]!.team();
    play(5); // nothing happens once the game is over
    expect(players[0]!.team()).toBe(total);
  });

  it("can be started again by two players at the same time", () => {
    const { players, play } = start(["alice", "bob"]);
    const [alice, bob] = players as [(typeof players)[0], (typeof players)[0]];
    play(62);
    bob.online(false);
    alice.actions.again!();
    bob.actions.again!();
    bob.online(true);
    expect([alice.team(), bob.team(), shared(alice, "timeLeft"), shared(bob, "timeLeft")]).toEqual([0, 0, 60, 60]);
    play(1);
    expect(alice.team()).toBe(alice.score() + bob.score());
  });

  it("loses no star when a player is cut off", () => {
    const { players, play } = start(["alice", "bob"]);
    const [alice, bob] = players as [(typeof players)[0], (typeof players)[0]];
    play(2);
    bob.online(false);
    play(8); // Each one sees the other stop, and goes on
    bob.online(true);
    expect(alice.team()).toBe(alice.score() + bob.score());
    expect(bob.team()).toBe(alice.team());
    expect(bob.app.doc.state()).toEqual(alice.app.doc.state());
  });
});
