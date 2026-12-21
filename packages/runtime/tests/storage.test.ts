import { describe, expect, it } from "vitest";
import type { AppSchema } from "@weave/crdt";
import { createApp, IndexedDBStorage, MemoryStorage } from "../src/index.js";

const schema: AppSchema = {
  shared: {
    title: { kind: "lww", initial: "Empty" },
    votes: { kind: "pn-counter", initial: 0 }
  },
  local: { draft: "" },
  presence: {}
};

describe("StateStorage (MemoryStorage & IndexedDBStorage) + effect scopes", () => {
  it("persists snapshots and hydrates cleanly across offline reloads", async () => {
    const storage = new MemoryStorage();

    // Session 1: offline mutations saved locally
    const session1 = createApp({
      name: "Notes",
      room: "offline-room",
      nodeId: "alice",
      schema,
      storage,
      storageIntervalMs: 0
    });
    await session1.ready;

    session1.setShared("title", "Saved Offline");
    session1.addShared("votes", 3);
    await session1.flushStorage();
    session1.destroy();

    // Session 2 (reload): hydrates previous state immediately
    const session2 = createApp({
      name: "Notes",
      room: "offline-room",
      nodeId: "alice",
      schema,
      storage,
      storageIntervalMs: 0
    });
    await session2.ready;

    expect(session2.getShared("title")).toBe("Saved Offline");
    expect(session2.getShared("votes")).toBe(3);
    session2.destroy();
  });

  it("saves the first change at once, then regularly while others keep coming", async () => {
    const storage = new MemoryStorage();
    const saved: unknown[] = [];
    const save = storage.save.bind(storage);
    storage.save = (key, state) => {
      saved.push((state.fields.votes as { pos: object }).pos);
      return save(key, state);
    };
    const app = createApp({ name: "Busy", room: "r", nodeId: "alice", schema, storage, storageIntervalMs: 40 });
    await app.ready;

    app.addShared("votes", 1);
    expect(saved).toEqual([{ alice: 1 }]);
    const until = Date.now() + 300;
    while (Date.now() < until) {
      app.addShared("votes", 1);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(saved.length).toBeGreaterThan(2);
    expect(saved.length).toBeLessThan(12);
    app.destroy();
    expect(saved.at(-1)).toEqual({ alice: app.getShared("votes") });
  });

  it("does not replace what is stored before it is loaded, and keeps what is written meanwhile", async () => {
    const storage = new MemoryStorage();
    const open = (nodeId: string) => createApp({ name: "Slow", room: "r", nodeId, schema, storage, storageIntervalMs: 0 });
    const before = open("alice");
    await before.ready;
    before.addShared("votes", 3);
    before.destroy();

    let answer = (): void => {};
    const load = storage.load.bind(storage);
    storage.load = async (key) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return load(key);
    };
    const app = open("bob");
    app.addShared("votes", 1);
    await app.flushStorage();
    answer();
    await app.ready;
    expect(app.getShared("votes")).toBe(4);
    app.destroy();

    storage.load = load;
    const after = open("carol");
    await after.ready;
    expect(after.getShared("votes")).toBe(4);
    after.destroy();
  });

  it("makes room for what was deleted, in what it saves too", async () => {
    const storage = new MemoryStorage();
    let now = 1_700_000_000_000;
    const listSchema: AppSchema = { ...schema, shared: { notes: { kind: "or-list", item: { kind: "crdt-map", fields: { text: { kind: "lww", initial: "" } } } } } };
    const open = (nodeId: string) => createApp({ name: "Tidy", room: "r", nodeId, schema: listSchema, storage, storageIntervalMs: 0, now: () => now });
    const saved = async (): Promise<number> => JSON.stringify(await storage.load("weave:Tidy:r")).length;

    const first = open("a");
    await first.ready;
    for (let i = 0; i < 50; i++) first.removeShared("notes", first.pushShared("notes", { text: "A long text ".repeat(20) }));
    first.pushShared("notes", { text: "Kept" });
    first.destroy();
    const full = await saved();
    for (const [days, share] of [[2, 0.5], [100, 0.05]] as const) {
      now += days * 86_400_000;
      const next = open(`after-${days}`);
      await next.ready;
      expect(next.getSharedList("notes").map(({ text }) => text)).toEqual(["Kept"]);
      next.destroy();
      expect(await saved()).toBeLessThan(share * full);
    }
  });

  it("IndexedDBStorage degrades gracefully to a no-op outside browser environments", async () => {
    const idb = new IndexedDBStorage();
    expect(await idb.load("weave:test:room")).toBeNull();
    await expect(idb.clear("weave:test:room")).resolves.toBeUndefined();
  });

  it("createScope disposes nested reactive effects cleanly with zero leaks", () => {
    const app = createApp({
      name: "ScopeTest",
      room: "r1",
      nodeId: "alice",
      schema
    });

    expect(app.effectCount).toBe(0);
    let runs = 0;

    const disposeScope = app.createScope(() => {
      app.effect(() => {
        void app.getLocal("draft");
        runs += 1;
      });
      app.effect(() => {
        void app.getShared("votes");
      });
    });

    expect(app.effectCount).toBe(2);
    expect(runs).toBe(1);

    app.setLocal("draft", "hello");
    expect(runs).toBe(2);

    disposeScope();
    expect(app.effectCount).toBe(0);

    app.setLocal("draft", "after-dispose");
    expect(runs).toBe(2);

    app.destroy();
  });
});
