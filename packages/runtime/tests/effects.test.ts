import { afterEach, expect, it, vi } from "vitest";
import { VirtualNetwork, type AppSchema } from "@weave/crdt";
import { createApp } from "../src/index.js";

afterEach(() => vi.restoreAllMocks());

it("an error says from which line of the program it comes", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = createApp({ name: "x", room: "r", schema: { shared: {}, local: { n: 0 }, presence: {} } });
  const fail = (): void => {
    if (app.getLocal("n") === 1) throw new Error("No");
  };
  app.line = 12;
  app.effect(fail);
  app.line = 40;
  app.effect(() => {});
  app.setLocal("n", 1);
  expect(errors.mock.calls).toEqual([["Line 12 of the program:", new Error("No")]]);
  app.destroy();
});

it("says when someone has another version of the program", () => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const net = new VirtualNetwork({ immediate: true });
  const join = (nodeId: string, shared: AppSchema["shared"]) =>
    createApp({ name: "x", room: "r", nodeId, schema: { shared, local: {}, presence: {} }, transport: net.createTransport(nodeId) });
  const alice = join("alice", { n: { kind: "pn-counter", initial: 0 } });
  const bob = join("bob", { n: { kind: "pn-counter", initial: 5 } });
  expect([alice.network.otherVersion, bob.network.otherVersion]).toEqual([false, false]);
  const carol = join("carol", { n: { kind: "lww", initial: 0 } });
  expect([alice, bob, carol].map((app) => app.network.otherVersion)).toEqual([true, true, true]);
  expect(warnings).toHaveBeenCalledTimes(3);
  carol.destroy();
  expect([alice, bob].map((app) => app.network.otherVersion)).toEqual([false, false]);
  for (const app of [alice, bob]) app.destroy();
});

it("an effect that fails does not stop the others, and says it once", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = createApp({ name: "x", room: "r", schema: { shared: {}, local: { user: { name: "Ana" }, n: 0 }, presence: {} } });
  const shown: unknown[] = [];
  app.effect(() => void (app.getLocal("user") as { name: string }).name);
  app.effect(() => void shown.push(app.getLocal("n")));

  app.setLocal("user", null);
  app.setLocal("n", 1);
  app.setLocal("n", 2);
  expect(shown).toEqual([0, 0, 1, 2]);
  expect(errors).toHaveBeenCalledTimes(1);

  // Once repaired, it reports the next failure
  app.setLocal("user", { name: "Bob" });
  app.setLocal("user", null);
  expect(errors).toHaveBeenCalledTimes(2);

  // Already wrong when the view is created
  app.effect(() => {
    throw new Error("At once");
  });
  app.effect(() => void shown.push("after"));
  expect(shown.at(-1)).toBe("after");
  app.destroy();
});
