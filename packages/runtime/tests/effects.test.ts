import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

afterEach(() => vi.restoreAllMocks());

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
