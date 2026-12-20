import { describe, expect, it } from "vitest";
import { compile } from "@weave/compiler";
import * as rt from "../src/index.js";

describe("bindProp", () => {
  it.each(["disabled", "readonly", "hidden"])("removes '%s' when its value is falsy", (prop) => {
    const attributes = new Map<string, string>();
    const el = {
      style: {},
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      toggleAttribute: (name: string, on: boolean) => (on ? attributes.set(name, "") : attributes.delete(name))
    } as unknown as HTMLElement;
    let refresh = (): void => {};
    const app = { effect: (fn: () => void) => (refresh = fn)() } as unknown as rt.WeaveAppInstance;
    let value: unknown = false;
    rt.bindProp(app, el, prop, () => value);

    const seen = [false, true, 0, 2, null, "x", ""].map((next) => {
      value = next;
      refresh();
      return attributes.has(prop);
    });
    expect(seen).toEqual([false, true, false, true, false, true, false]);
  });
});

it("an action the view does not use throws instead of losing its write", () => {
  const compiled = compile(`
shared cards = []
action add() { cards.push({ votes: 0 }) }
action up(card) { card.votes += 1 }
view { for c in cards { text(c.votes) } }
`);
  expect(compiled.ok).toBe(true);
  const body = compiled.code
    .replace(/^import \* as rt from "@weave\/runtime";/m, "")
    .replaceAll("export const ", "const ")
    .replaceAll("export function ", "function ");
  const { createProgram } = new Function("rt", `${body}\nreturn { createProgram };`)(rt) as {
    createProgram: (app: rt.WeaveAppInstance) => { actions: Record<string, (...args: unknown[]) => void> };
  };
  const app = rt.createApp({ name: "test", room: "room", nodeId: "alice", schema: compiled.schema });
  const { actions } = createProgram(app);
  actions.add!();
  expect(() => actions.up!(app.getSharedList("cards")[0])).toThrow(/'up' cannot write to 'card'/);
  app.destroy();
});
