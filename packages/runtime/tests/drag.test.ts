import { expect, it } from "vitest";
import { onEvent, type WeaveAppInstance } from "../src/index.js";

it("'on drag' reports the position of the element inside its canvas, not inside the window", () => {
  const listeners = new Map<string, (raw: unknown) => void>();
  const el = {
    addEventListener: (name: string, fn: (raw: unknown) => void) => listeners.set(name, fn),
    getBoundingClientRect: () => ({ left: 150, top: 260 }),
    // Wrapper inserted by mountList: `display: contents`, so its rectangle is empty
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    offsetParent: { getBoundingClientRect: () => ({ left: 100, top: 200 }), clientLeft: 1, clientTop: 1 }
  } as unknown as HTMLElement;
  const app = { asOneStep: (fn: () => void) => fn() } as WeaveAppInstance;
  const positions: Array<{ x: number; y: number }> = [];
  onEvent(app, el, "drag", (position) => positions.push(position));

  const pointer = (name: string, clientX: number, clientY: number) =>
    listeners.get(name)!({ clientX, clientY, pointerId: 1, target: null });
  pointer("pointermove", 500, 500); // ignored: the button is not pressed
  pointer("pointerdown", 160, 265);
  pointer("pointermove", 180, 295);
  pointer("pointermove", 0, 0); // kept inside the canvas
  pointer("pointerup", 0, 0);
  pointer("pointermove", 500, 500);

  expect(positions).toEqual([{ x: 69, y: 89 }, { x: 0, y: 0 }]);
});
