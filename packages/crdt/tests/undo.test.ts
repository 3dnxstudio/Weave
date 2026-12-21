import { describe, expect, it } from "vitest";
import { UndoManager, VirtualNetwork, WeaveDoc, type CRDTFieldSchema, type UndoManagerOptions } from "../src/index.js";

const schema: Record<string, CRDTFieldSchema> = {
  title: { kind: "lww", initial: "start" },
  likes: { kind: "pn-counter", initial: 0 },
  body: { kind: "rga-text", initial: "" },
  settings: {
    kind: "crdt-map",
    fields: { theme: { kind: "lww", initial: "light" }, opened: { kind: "pn-counter", initial: 0 } }
  },
  notes: {
    kind: "or-list",
    item: {
      kind: "crdt-map",
      fields: { text: { kind: "lww", initial: "" }, votes: { kind: "pn-counter", initial: 0 } }
    }
  }
};

interface Note {
  text: string;
  votes: number;
}

/** Two connected peers. Time only passes when a test says so. */
function pair(options: UndoManagerOptions = {}) {
  const net = new VirtualNetwork({ immediate: true });
  const time = { now: 1_000_000 };
  const start = (nodeId: string) => {
    const now = () => time.now;
    const doc = new WeaveDoc({ nodeId, room: "r", schema, transport: net.createTransport(nodeId), now });
    const history = new UndoManager(doc, { now, mergeMs: 0, ...options });
    return {
      doc,
      history,
      notes: () => doc.value().notes as Note[],
      id: (index: number) => doc.getList("notes").items()[index]!.id,
      offline: () => net.setOnline(nodeId, false),
      online: () => {
        net.setOnline(nodeId, true);
        doc.requestSync();
      }
    };
  };
  const [alice, bob] = [start("alice"), start("bob")];
  return {
    alice,
    bob,
    time,
    /** The value of a field, after checking that both see the same one. */
    both: (field: string): unknown => {
      expect(bob.doc.value()).toEqual(alice.doc.value());
      return alice.doc.value()[field];
    }
  };
}

const note = (text: string, votes = 0): Note => ({ text, votes });
const texts = (notes: unknown): string => (notes as Note[]).map(({ text }) => text).join(" ");

describe("undoing only what was done here", () => {
  it("keeps a concurrent vote of someone else", () => {
    const { alice, bob, both } = pair();
    alice.offline();
    alice.doc.add("likes", 1);
    bob.doc.add("likes", 1);
    alice.online();
    expect(both("likes")).toBe(2);
    expect(alice.history.undo()).toBe(true);
    expect(both("likes")).toBe(1);
    expect(alice.history.redo()).toBe(true);
    expect(both("likes")).toBe(2);
  });

  it("goes back through the values of a field, and forward again", () => {
    const { alice, both } = pair();
    for (const title of ["a", "b", "c"]) alice.doc.set("title", title);
    const seen = [alice.history.undo(), both("title"), alice.history.undo(), both("title"), alice.history.undo(), both("title")];
    expect(seen).toEqual([true, "b", true, "a", true, "start"]);
    expect(alice.history.undo()).toBe(false);
    for (const title of ["a", "b", "c"]) {
      alice.history.redo();
      expect(both("title")).toBe(title);
    }
    expect(alice.history.redo()).toBe(false);
  });

  it("leaves alone a value that someone else wrote since, and undoes the step before", () => {
    const { alice, bob, both } = pair();
    alice.doc.add("likes", 1);
    alice.doc.set("title", "Alice");
    bob.doc.set("title", "Bob");
    expect(alice.history.undo()).toBe(true);
    expect([both("title"), both("likes")]).toEqual(["Bob", 0]);
  });

  it("brings back the value of someone else, then goes no further", () => {
    const { alice, bob, both } = pair();
    alice.doc.set("title", "a1");
    bob.doc.set("title", "Bob");
    alice.doc.set("title", "a2");
    alice.history.undo();
    expect(both("title")).toBe("Bob");
    expect(alice.history.undo()).toBe(false); // "a1" was replaced by Bob, not by Alice
    expect(both("title")).toBe("Bob");
  });

  it("works on the fields of an object, assigned at once or not", () => {
    const { alice, bob, both } = pair();
    alice.doc.mapSetField("settings", "theme", "dark");
    alice.doc.mapAddField("settings", "opened", 1);
    alice.doc.mapAssign("settings", { theme: "blue", opened: 10 });
    bob.doc.mapAddField("settings", "opened", 100);
    alice.history.undo();
    expect(both("settings")).toEqual({ theme: "dark", opened: 101 });
    alice.history.undo();
    alice.history.undo();
    expect(both("settings")).toEqual({ theme: "light", opened: 100 });
  });
});

describe("undoing in a list", () => {
  it("removes an item added, and brings it back with the votes it got", () => {
    const { alice, bob, both } = pair();
    const id = alice.doc.listPush("notes", note("lunch"));
    bob.doc.listAddItemField("notes", id, "votes", 1);
    alice.history.undo();
    expect(both("notes")).toEqual([]);
    alice.history.redo();
    expect(both("notes")).toEqual([note("lunch", 1)]);
  });

  it("brings back an item removed, with what others did to it meanwhile", () => {
    const { alice, bob, both } = pair();
    for (const text of ["a", "b", "c"]) bob.doc.listPush("notes", note(text));
    const id = alice.id(1);
    bob.offline();
    alice.doc.listRemove("notes", id);
    bob.doc.listSetItemField("notes", id, "text", "B");
    bob.doc.listAddItemField("notes", id, "votes", 1);
    bob.online();
    expect(texts(both("notes"))).toBe("a c");
    alice.history.undo();
    expect(both("notes")).toEqual([note("a"), note("B", 1), note("c")]);
    expect(alice.id(1)).toBe(id);
    alice.history.redo();
    expect(texts(both("notes"))).toBe("a c");
    alice.history.undo();
    expect(texts(both("notes"))).toBe("a B c");
  });

  it("does not bring back an item that someone else has also removed", () => {
    const { alice, bob, both, time } = pair();
    const id = bob.doc.listPush("notes", note("a"));
    bob.offline();
    alice.doc.listRemove("notes", id);
    time.now += 10;
    bob.doc.listRemove("notes", id);
    alice.history.undo(); // Alice does not know yet about the deletion by Bob
    expect(texts(alice.notes())).toBe("a");
    bob.online();
    expect(both("notes")).toEqual([]);

    const other = bob.doc.listPush("notes", note("b"));
    bob.offline();
    alice.doc.listRemove("notes", other);
    time.now += 10;
    bob.doc.listRemove("notes", other);
    bob.online();
    expect(alice.history.undo()).toBe(false); // This time she knows
    expect(both("notes")).toEqual([]);
  });

  it("gives back to everyone an item changed and removed in the same batch", () => {
    const { alice, bob, both } = pair();
    const id = bob.doc.listPush("notes", note("a"));
    alice.doc.batch(() => {
      alice.doc.listAddItemField("notes", id, "votes", 1);
      alice.doc.listRemove("notes", id);
      alice.doc.listSetItemField("notes", id, "text", "removed");
    });
    expect(both("notes")).toEqual([]);
    alice.history.undo();
    expect(both("notes")).toEqual([note("a")]);
  });

  it("puts a moved item back, unless someone has moved it since", () => {
    const { alice, bob, both } = pair();
    for (const text of ["a", "b", "c"]) bob.doc.listPush("notes", note(text));
    alice.doc.listMove("notes", alice.id(2), 0);
    bob.doc.listPush("notes", note("d"));
    alice.history.undo();
    // Where `c` was: right after `b`, like `d`, whose order with it is only the same for everyone
    expect(["a b c d", "a b d c"]).toContain(texts(both("notes")));
    alice.history.redo();
    expect(texts(both("notes"))).toBe("c a b d");
    bob.doc.listMove("notes", bob.id(0), 3);
    expect(alice.history.undo()).toBe(false);
    expect(texts(both("notes"))).toBe("a b d c");
  });

  it("brings back a whole list at once", () => {
    const { alice, both } = pair();
    const [a, b] = [alice.doc.listPush("notes", note("a")), alice.doc.listPush("notes", note("b"))];
    alice.doc.listReplace("notes", [{ value: note("new") }, { keepId: b }]);
    alice.history.undo();
    expect(texts(both("notes"))).toBe("a b");
    expect([alice.id(0), alice.id(1)]).toEqual([a, b]);
  });

  it("skips what was done to an item that someone has removed", () => {
    const { alice, bob, both } = pair();
    const id = bob.doc.listPush("notes", note("a"));
    alice.doc.set("title", "Alice");
    alice.doc.listAddItemField("notes", id, "votes", 1);
    alice.doc.listSetItemField("notes", id, "text", "A");
    bob.doc.listRemove("notes", id);
    expect(alice.history.undo()).toBe(true);
    expect(both("title")).toBe("start");
  });
});

describe("undoing in a text", () => {
  it("takes back what was typed here, and nothing else", () => {
    const { alice, bob, both } = pair();
    alice.doc.textSplice("body", 0, 0, "hello world");
    bob.doc.textSplice("body", 5, 0, " big");
    alice.history.undo();
    expect(both("body")).toBe(" big");
    alice.history.redo();
    expect(both("body")).toBe("hello big world");
  });

  it("puts each deleted character back in its place, around what others typed", () => {
    const { alice, bob, both } = pair();
    bob.doc.textSplice("body", 0, 0, "one 😀 two");
    alice.offline();
    alice.doc.textSplice("body", 2, 6, "");
    bob.doc.textSplice("body", 4, 0, "[here] ");
    alice.online();
    expect(both("body")).toBe("on[here] wo");
    alice.history.undo();
    expect(both("body")).toBe("one [here] 😀 two");
  });

  it("goes through typing, deleting and replacing in both directions", () => {
    const { alice, both } = pair();
    const steps = ["", "abcdef", "abef", "aXYf", "aXY"];
    for (const text of steps.slice(1)) alice.doc.textReplace("body", text);
    for (let round = 0; round < 3; round++) {
      for (const text of steps.slice(0, -1).reverse()) {
        alice.history.undo();
        expect(both("body")).toBe(text);
      }
      for (const text of steps.slice(1)) {
        alice.history.redo();
        expect(both("body")).toBe(text);
      }
    }
  });
});

describe("steps", () => {
  it("are whole batches and groups", () => {
    const { alice, both } = pair();
    const writeTwice = () => {
      alice.doc.add("likes", 1);
      alice.doc.set("title", "x");
    };
    alice.doc.batch(writeTwice);
    alice.history.asOneStep(writeTwice);
    expect(both("likes")).toBe(2);
    alice.history.undo();
    expect([both("likes"), both("title")]).toEqual([1, "x"]);
    alice.history.undo();
    expect([both("likes"), both("title")]).toEqual([0, "start"]);
  });

  it("follow each other like typing: one for a field or a text changed in a row, but not for votes", () => {
    const { alice, time } = pair({ mergeMs: 500 });
    const write = (wait: number, change: () => void) => {
      time.now += wait;
      change();
    };
    for (const title of ["t", "ti", "tit"]) write(100, () => alice.doc.set("title", title));
    write(600, () => alice.doc.set("title", "title"));
    for (const letter of "abc") write(100, () => alice.doc.textSplice("body", alice.doc.getText("body").value().length, 0, letter));
    for (let i = 0; i < 2; i++) write(100, () => alice.doc.add("likes", 1));

    const seen = [];
    while (alice.history.undo()) seen.push(Object.values(alice.doc.value()).slice(0, 3));
    expect(seen).toEqual([
      ["title", 1, "abc"],
      ["title", 0, "abc"],
      ["title", 0, ""],
      ["tit", 0, ""],
      ["start", 0, ""]
    ]);
  });

  it("last as long as the gesture that makes them, whatever it changes", () => {
    const { alice, time } = pair({ mergeMs: 500 });
    for (const text of ["a", "b"]) alice.doc.listPush("notes", { text, votes: 0 });
    const drag = {};
    const write = (gesture: object | undefined, index: number, text: string) => {
      time.now += 2000;
      alice.history.asOneStep(() => alice.doc.listSetItemField("notes", alice.id(index), "text", text), gesture);
    };
    const texts = () => alice.notes().map(({ text }) => text).join(" ");
    write(drag, 0, "a1");
    write(drag, 1, "b1");
    write(drag, 0, "a2");
    time.now -= 1900; // Another one right after: its own step, even for the same field
    write({}, 0, "a3");
    write(undefined, 0, "a4");
    const seen = [texts()];
    for (let i = 0; i < 3; i++) {
      alice.history.undo();
      seen.push(texts());
    }
    expect(seen).toEqual(["a4 b1", "a3 b1", "a2 b1", "a b"]);
    alice.history.redo();
    expect(texts()).toBe("a2 b1");
  });

  it("do not inherit the gesture of one that changed nothing", () => {
    const { alice, time } = pair({ mergeMs: 500 });
    const drag = {};
    alice.history.asOneStep(() => alice.doc.set("title", "x"), drag);
    alice.history.asOneStep(() => {}, drag);
    time.now += 2000;
    alice.doc.set("title", "y");
    alice.history.undo();
    expect(alice.doc.value().title).toBe("x");
  });

  it("cannot be redone after another write, which does not include what others do", () => {
    const { alice, bob, both } = pair();
    alice.doc.add("likes", 1);
    alice.history.undo();
    bob.doc.add("likes", 10);
    expect(alice.history.redo()).toBe(true);
    alice.history.undo();
    alice.doc.set("title", "x");
    expect(alice.history.redo()).toBe(false);
    expect(both("likes")).toBe(10);
  });

  it("are limited in number, and can be undone from the middle of a group", () => {
    const { alice } = pair({ limit: 2 });
    for (let i = 0; i < 4; i++) alice.doc.add("likes", 1);
    while (alice.history.undo());
    expect(alice.doc.value().likes).toBe(2);
    alice.doc.batch(() => {
      alice.doc.add("likes", 5);
      alice.history.undo();
      alice.doc.set("title", "x");
    });
    expect([alice.doc.value().likes, alice.doc.value().title]).toEqual([2, "x"]);
    alice.history.undo();
    expect(alice.doc.value().title).toBe("start");
  });

  it("reach the others as a single update", () => {
    const { alice, bob } = pair();
    alice.doc.batch(() => {
      for (const text of ["a", "b", "c"]) alice.doc.listPush("notes", note(text));
    });
    const seen: string[] = [];
    bob.doc.subscribe(() => seen.push(texts(bob.notes())));
    alice.history.undo();
    expect(seen).toEqual([""]);
  });
});

describe("forgetting deleted items", () => {
  const DAY = 86_400_000;

  it("only concerns old deletions, and changes neither the list nor its order", () => {
    const { alice, bob, both, time } = pair();
    for (const text of ["a", "b", "c", "d", "e"]) alice.doc.listPush("notes", note(text));
    alice.doc.listMove("notes", alice.id(4), 1);
    alice.doc.listRemove("notes", alice.id(0));
    alice.doc.listRemove("notes", alice.id(1));
    alice.history.undo(); // Restored, so not to be forgotten
    time.now += 2 * DAY;
    bob.doc.listRemove("notes", bob.id(3));
    const before = texts(both("notes"));
    const count = () => Object.keys(alice.doc.getList("notes").state().entries).length;

    expect([alice.doc.compactTombstones(3 * DAY), count()]).toEqual([0, 5]);
    expect([alice.doc.compactTombstones(DAY), count()]).toEqual([1, 4]);
    expect(texts(both("notes"))).toBe(before);

    // Bob has not forgotten anything: both still agree after new writes and a full sync
    alice.doc.listInsert("notes", 1, note("f"));
    bob.doc.requestSync();
    const [, ...others] = before.split(" ");
    expect(texts(both("notes"))).toBe([before.split(" ")[0], "f", ...others].join(" "));
  });

  it("leaves nothing to undo for a forgotten item", () => {
    const { alice, time } = pair();
    alice.doc.listPush("notes", note("a"));
    alice.doc.listRemove("notes", alice.id(0));
    time.now += DAY;
    alice.doc.compactTombstones(1000);
    expect(alice.history.undo()).toBe(false);
    expect(alice.notes()).toEqual([]);
  });
});
