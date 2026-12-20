import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "@weave/compiler";
import { VirtualNetwork, type SyncTransport, type WireMessage } from "@weave/crdt";
import * as rt from "../src/index.js";

interface Peer {
  app: rt.WeaveAppInstance;
  actions: Record<string, (...args: unknown[]) => void>;
  setOnline(online: boolean): void;
}

/** Compiles `source` and runs it headless on two connected peers. */
function runPeers(source: string): { alice: Peer; bob: Peer } {
  const compiled = compile(source);
  expect(compiled.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  const body = compiled.code
    .replace(/^import \* as rt from "@weave\/runtime";/m, "")
    .replaceAll("export const ", "const ")
    .replaceAll("export function ", "function ");
  const { createProgram } = new Function("rt", `${body}\nreturn { createProgram };`)(rt) as {
    createProgram: (app: rt.WeaveAppInstance) => { actions: Peer["actions"] };
  };

  const net = new VirtualNetwork({ immediate: true });
  let t = 50_000;
  const start = (nodeId: string): Peer => {
    const app = rt.createApp({
      name: "test",
      room: "room",
      nodeId,
      schema: compiled.schema,
      transport: net.createTransport(nodeId),
      presenceThrottleMs: 0,
      now: () => (t += 10)
    });
    return {
      app,
      actions: createProgram(app).actions,
      setOnline(online) {
        net.setOnline(nodeId, online);
        app.setOnline(online);
      }
    };
  };
  return { alice: start("alice"), bob: start("bob") };
}

describe("Shared objects", () => {
  const source = `
shared settings = { theme: "light", size: 1, clicks: 0 }
action dark() { settings.theme = "dark" }
action grow() { settings.size = 5 }
action click() { settings.clicks += 1 }
action reset() { settings = { theme: "light", size: 1 } }
view { text("\${settings.theme} \${settings.size} \${settings.clicks}") }
`;

  it("merges concurrent offline writes field by field, counters included", () => {
    const { alice, bob } = runPeers(source);
    alice.setOnline(false);
    alice.actions.dark!();
    alice.actions.click!();
    bob.actions.grow!();
    bob.actions.click!();
    alice.setOnline(true);

    const expected = { theme: "dark", size: 5, clicks: 2 };
    expect(alice.app.getShared("settings")).toEqual(expected);
    expect(bob.app.getShared("settings")).toEqual(expected);
  });

  it("assigns a whole object, leaving omitted fields untouched", () => {
    const { alice, bob } = runPeers(source);
    alice.actions.dark!();
    alice.actions.click!();
    bob.actions.reset!();
    expect(alice.app.getShared("settings")).toEqual({ theme: "light", size: 1, clicks: 1 });
  });

  it("rejects unknown fields at runtime without writing anything", () => {
    const { alice } = runPeers(source);
    expect(() => alice.app.setShared("settings", { theme: "dark", nope: 1 })).toThrow(/settings\.nope/);
    expect(alice.app.getShared("settings")).toEqual({ theme: "light", size: 1, clicks: 0 });
  });
});

describe("@counter assignment", () => {
  it("sets the counter to the assigned value and keeps concurrent increments", () => {
    const { alice, bob } = runPeers(`
shared score @counter = 0
action add() { score += 3 }
action reset() { score = 0 }
action five() { score = 5 }
view { text(score) }
`);
    alice.actions.add!();
    alice.actions.five!();
    expect(bob.app.getShared("score")).toBe(5);

    alice.setOnline(false);
    alice.actions.reset!();
    bob.actions.add!();
    alice.setOnline(true);
    expect(alice.app.getShared("score")).toBe(3);
    expect(bob.app.getShared("score")).toBe(3);
  });
});

describe("Text concatenation", () => {
  it("treats += on shared text as a string append, not as a counter", () => {
    const { alice, bob } = runPeers(`
shared log = "a"
action append() { log += "b" }
view { text(log) }
`);
    alice.actions.append!();
    expect(bob.app.getShared("log")).toBe("ab");
  });
});

describe("Shared list assignment", () => {
  const source = `
shared items = []
action add(name) { items.push({ name: name, done: false }) }
action finishFirst() { items[0].done = true }
action clear() { items = [] }
action purge() { items = items.filter(i -> !i.done) }
action seed() { items = [{ name: "x", done: false }, { name: "y", done: false }] }
view { text(items.count) }
`;
  const names = (peer: Peer) => peer.app.getSharedList("items").map((i) => i.name);

  it("clears the list but keeps items pushed concurrently by an offline peer", () => {
    const { alice, bob } = runPeers(source);
    alice.actions.add!("old");
    alice.setOnline(false);
    alice.actions.add!("offline");
    bob.actions.clear!();
    alice.setOnline(true);
    expect(names(alice)).toEqual(["offline"]);
    expect(names(bob)).toEqual(["offline"]);
  });

  it("keeps surviving items (same identity) when assigned a filter of itself", () => {
    const { alice, bob } = runPeers(source);
    alice.actions.add!("a");
    alice.actions.add!("b");
    const keptId = alice.app.getSharedList("items")[1]!.$id;
    bob.actions.finishFirst!();
    bob.actions.purge!();
    expect(alice.app.getSharedList("items")).toEqual([{ $id: keptId, name: "b", done: false }]);
  });

  it("replaces the content with literal items, in order", () => {
    const { alice, bob } = runPeers(source);
    alice.actions.add!("old");
    alice.actions.seed!();
    expect(names(alice)).toEqual(["x", "y"]);
    expect(names(bob)).toEqual(["x", "y"]);
  });

  it("inserts new items around kept ones and refuses reordering without side effects", () => {
    const { alice, bob } = runPeers(source);
    alice.actions.seed!();
    const [x, y] = alice.app.getSharedList("items");
    alice.app.setShared("items", [{ name: "0", done: false }, x, { name: "mid", done: false }, y]);
    expect(names(bob)).toEqual(["0", "x", "mid", "y"]);

    expect(() => alice.app.setShared("items", [y, x])).toThrow(/reorder/);
    expect(names(alice)).toEqual(["0", "x", "mid", "y"]);
  });
});

describe("Action parameters", () => {
  it("mutates a shared list item received as a parameter, through nested actions", () => {
    const { alice, bob } = runPeers(`
shared notes = []
action upvote(note) { note.votes += 1 }
action like(n) { upvote(n)
  n.text = "liked" }
action add() { notes.push({ text: "t", votes: 0 }) }
view { for note in notes { button("Like \${note.votes}", on click: like(note)) } }
`);
    alice.actions.add!();
    alice.setOnline(false);
    alice.actions.like!(alice.app.getSharedList("notes")[0]);
    bob.actions.like!(bob.app.getSharedList("notes")[0]);
    alice.setOnline(true);
    expect(alice.app.getSharedList("notes")[0]).toMatchObject({ text: "liked", votes: 2 });
    expect(bob.app.getSharedList("notes")[0]).toMatchObject({ text: "liked", votes: 2 });
  });
});

describe("Local and presence writes", () => {
  it("broadcasts += and field writes on presence", () => {
    const { alice, bob } = runPeers(`
presence level = 10
presence cursor = { x: 0, y: 0 }
action up() { level += 1 }
action right() { cursor.x += 5 }
view { text(level) }
`);
    alice.actions.up!();
    alice.actions.right!();
    expect(bob.app.peers[0]?.presence).toEqual({ level: 11, cursor: { x: 5, y: 0 } });
  });

  it("re-runs effects when a field of a local object changes", () => {
    const { alice, bob } = runPeers(`
local form = { tags: ["a", "b"], open: false }
action edit() { form.open = true
  form.tags[1] = "c" }
view { text(form.open) }
`);
    const seen: unknown[] = [];
    alice.app.effect(() => seen.push(alice.app.getLocal("form")));
    alice.actions.edit!();
    expect(seen.at(-1)).toEqual({ tags: ["a", "c"], open: true });
    // The other instance shares the same schema object and must not be affected
    expect(bob.app.getLocal("form")).toEqual({ tags: ["a", "b"], open: false });
  });
});

describe("PresenceManager throttling", () => {
  afterEach(() => vi.useRealTimers());

  function createManager() {
    vi.useFakeTimers();
    const sent: WireMessage[] = [];
    const transport: SyncTransport = {
      connect() {},
      send: (msg) => void sent.push(msg),
      onMessage: () => () => {},
      disconnect() {}
    };
    const manager = new rt.PresenceManager({
      room: "r",
      nodeId: "a",
      name: "A",
      color: "#000",
      initial: { x: 0 },
      transport,
      onChange() {}
    });
    return { manager, sent };
  }

  it("sends the last update of a burst once the throttle window ends", () => {
    const { manager, sent } = createManager();
    sent.length = 0;
    for (let x = 1; x <= 5; x++) manager.set("x", x);
    expect(sent).toHaveLength(0);

    vi.advanceTimersByTime(40);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "PRESENCE", data: { x: 5 } });
    manager.destroy();
  });

  it("sends nothing after PRESENCE_BYE", () => {
    const { manager, sent } = createManager();
    manager.set("x", 1);
    manager.destroy();
    vi.advanceTimersByTime(5000);
    expect(sent.at(-1)?.type).toBe("PRESENCE_BYE");
  });
});

describe("Moving items and batches", () => {
  const source = `
shared cards = []
local moves = 0
action add(name) { cards.push({ name: name, col: "todo", votes: 0 }) }
action vote(card) { card.votes += 1 }
action send(card, col) {
  batch {
    card.col = col
    cards.move(card, 0)
    moves += 1
  }
}
view { for c in cards { button(c.name, on click: { vote(c); send(c, "done") }) } text(moves) }
`;
  const list = (peer: Peer) => peer.app.getSharedList("cards");
  const setup = () => {
    const peers = runPeers(source);
    for (const name of ["a", "b", "c"]) peers.alice.actions.add!(name);
    return peers;
  };

  it("sends a batch as one update and refreshes the view once", () => {
    const { alice, bob } = setup();
    const seenByBob: string[] = [];
    bob.app.doc.subscribe(() => seenByBob.push(list(bob).map((c) => `${c.name}:${c.col}`).join(" ")));
    let refreshes = -1; // the effect runs once when it is created
    alice.app.effect(() => void refreshes++);

    alice.actions.send!(list(alice)[2], "done");
    expect(seenByBob).toEqual(["c:done a:todo b:todo"]);
    expect(refreshes).toBe(1);
    expect(alice.app.getLocal("moves")).toBe(1);
  });

  it("keeps offline votes on a card moved by someone else", () => {
    const { alice, bob } = setup();
    alice.setOnline(false);
    alice.actions.send!(list(alice)[1], "done");
    alice.actions.vote!(list(alice)[0]);
    bob.actions.vote!(list(bob)[1]);
    alice.setOnline(true);
    for (const peer of [alice, bob]) {
      expect(list(peer).map(({ name, col, votes }) => [name, col, votes])).toEqual([
        ["b", "done", 2],
        ["a", "todo", 0],
        ["c", "todo", 0]
      ]);
    }
  });

  it("still refreshes the view when a batch fails halfway", () => {
    const { alice } = setup();
    let refreshes = -1;
    alice.app.effect(() => void refreshes++);
    expect(() =>
      alice.app.batch(() => {
        alice.app.setLocal("moves", 5);
        throw new Error("boom");
      })
    ).toThrow("boom");
    expect(refreshes).toBe(1);
    alice.app.setLocal("moves", 6);
    expect(refreshes).toBe(2);
  });
});

describe("Texts declared with @text", () => {
  const source = `
shared body @text = "one two"
action append(t) { body += t }
action replace(t) { body = t }
view { textarea(bind: body) button("x", on click: { append("a"); replace("b") }) }
`;

  it("merge concurrent appends and replacements letter by letter", () => {
    const { alice, bob } = runPeers(source);
    alice.setOnline(false);
    alice.actions.append!(" three");
    bob.actions.replace!("ONE two");
    alice.setOnline(true);
    for (const peer of [alice, bob]) expect(peer.app.getShared("body")).toBe("ONE two three");
  });

  it("merge in the fields of an item and of an object too, whoever moves the item", () => {
    const { alice, bob } = runPeers(`
shared notes = []
shared page = { body @text: "Plan" }
action add(t) { notes.push({ x: 0, body @text: t }) }
action edit(note, t) { note.body = t }
action append(note, t) { note.body += t; page.body += t }
action move(note) { note.x += 10 }
view {
  text(page.body)
  for n in notes { textarea(bind: n.body) button("x", on click: { edit(n, "a"); append(n, "b"); move(n) }) }
  button("Add", on click: add("a"))
}`);
    const item = (peer: typeof alice) => peer.app.getSharedList("notes")[0]!;
    alice.actions.add!("one two");
    alice.setOnline(false);
    alice.actions.append!(item(alice), " three");
    bob.actions.edit!(item(bob), "ONE two");
    bob.actions.move!(item(bob));
    alice.setOnline(true);
    for (const peer of [alice, bob]) {
      expect(item(peer)).toMatchObject({ x: 10, body: "ONE two three" });
      expect(peer.app.getShared("page")).toEqual({ body: "Plan three" });
    }
  });

  it("refresh the view once per edit, after the caller knows the new characters", () => {
    const { alice, bob } = runPeers(source);
    const events: string[] = [];
    alice.app.effect(() => events.push(`view ${alice.app.getShared("body")}`));
    const ids = alice.app.doc.getText("body").ids();
    alice.app.editText("body", ids[2]!, [ids[3]!], "-", (added) => events.push(`added ${added.length}`));
    expect(events).toEqual(["view one two", "added 1", "view one-two"]);
    expect(bob.app.getShared("body")).toBe("one-two");
  });

  it("keep a caret after the character that preceded it", () => {
    const before = ["a", "b", "c"];
    expect([0, 1, 2, 3].map((i) => rt.moveCaret(i, before, ["x", "a", "y", "b", "c"]))).toEqual([0, 2, 4, 5]);
    expect(rt.moveCaret(2, before, ["x", "a", "c"])).toBe(2); // "b" is gone: after "a"
    expect(rt.moveCaret(1, before, ["b", "c"])).toBe(0);
  });
});

describe("undo() and redo()", () => {
  const source = `
shared likes = 0
shared last = ""
shared notes = []
action like() { likes += 1; last = me.name }
action add(text) { notes.push({ text: text }) }
action clear() { notes = [] }
action back() { undo() }
action forward() { redo() }
view { text("\${likes} \${last}") for n in notes { text(n.text) } }
`;

  it("only take back what was done on this side", () => {
    const { alice, bob } = runPeers(source);
    alice.actions.add!("a");
    bob.actions.add!("b");
    alice.actions.clear!();
    bob.actions.add!("c");
    const seen = (): string[] => {
      const texts = ({ app }: Peer) => app.getSharedList("notes").map(({ text }) => text as string);
      expect(texts(bob)).toEqual(texts(alice));
      return texts(alice).sort(); // "c" was added while the list was empty: its place is not what matters here
    };
    expect(seen()).toEqual(["c"]);
    alice.actions.back!();
    expect(seen()).toEqual(["a", "b", "c"]);
    alice.actions.back!();
    expect(seen()).toEqual(["b", "c"]);
    alice.actions.forward!();
    alice.actions.forward!();
    expect(seen()).toEqual(["c"]);
  });

  it("take back at once everything that a click has written", () => {
    const { alice } = runPeers(source);
    const listeners: Array<(raw: unknown) => void> = [];
    const button = {
      addEventListener: (_: string, fn: (raw: unknown) => void) => listeners.push(fn),
      getBoundingClientRect: () => ({ left: 0, top: 0 })
    } as unknown as HTMLElement;
    rt.onEvent(alice.app, button, "click", () => alice.actions.like!());
    for (let i = 0; i < 2; i++) listeners[0]!({ target: null });
    const seen = () => [alice.app.getShared("likes"), alice.app.getShared("last")];
    expect(seen()).toEqual([2, "alice"]);
    expect(alice.app.undo()).toBe(true);
    expect(seen()).toEqual([1, "alice"]);
    expect(alice.app.undo()).toBe(true);
    expect(seen()).toEqual([0, ""]);
    expect(alice.app.undo()).toBe(false);
  });

  it("refresh the view once", () => {
    const { alice } = runPeers(source);
    for (const text of ["a", "b"]) alice.actions.add!(text);
    alice.actions.clear!();
    let refreshed = -1; // an effect also runs when it is created
    alice.app.effect(() => refreshed++);
    alice.app.undo();
    expect(refreshed).toBe(1);
  });
});
