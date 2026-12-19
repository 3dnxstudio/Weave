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
      storageDebounceMs: 0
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
      storageDebounceMs: 0
    });
    await session2.ready;

    expect(session2.getShared("title")).toBe("Saved Offline");
    expect(session2.getShared("votes")).toBe(3);
    session2.destroy();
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
