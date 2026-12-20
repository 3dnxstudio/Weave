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
  const positions: object[] = [];
  onEvent(app, el, "drag", (position) => positions.push(position));

  const pointer = (name: string, clientX: number, clientY: number) =>
    listeners.get(name)!({ clientX, clientY, pointerId: 1, target: null });
  pointer("pointermove", 500, 500); // ignored: the button is not pressed
  pointer("pointerdown", 160, 265);
  pointer("pointermove", 180, 295);
  pointer("pointermove", 0, 0); // kept inside the canvas
  pointer("pointerup", 0, 0);
  pointer("pointermove", 500, 500);

  expect(positions).toEqual([{ x: 69, y: 89, dx: 20, dy: 30 }, { x: 0, y: 0, dx: -180, dy: -295 }]);
});

it("a press that barely moves stays a click, and a drag is not one", () => {
  const listeners = new Map<string, (raw: unknown) => void>();
  const rect = { left: 0, top: 0 };
  const el = {
    addEventListener: (name: string, fn: (raw: unknown) => void) => listeners.set(name, fn),
    getBoundingClientRect: () => rect,
    offsetParent: { getBoundingClientRect: () => rect, clientLeft: 0, clientTop: 0 }
  } as unknown as HTMLElement;
  let drags = 0;
  onEvent({ asOneStep: (fn: () => void) => fn() } as WeaveAppInstance, el, "drag", () => drags++);
  const press = (pointerType: string, distance: number) => {
    let isStopped = false;
    const raw = (clientX: number) => ({ clientX, clientY: 0, pointerId: 1, pointerType, target: null, stopImmediatePropagation: () => (isStopped = true) });
    drags = 0;
    listeners.get("pointerdown")!(raw(0));
    listeners.get("pointermove")!(raw(distance));
    listeners.get("pointerup")!(raw(distance));
    listeners.get("click")!(raw(distance));
    return [drags, isStopped];
  };
  expect(press("mouse", 2)).toEqual([0, false]);
  expect(press("mouse", 5)).toEqual([1, true]);
  expect(press("touch", 5)).toEqual([0, false]);
  expect(press("touch", 12)).toEqual([1, true]);
  expect(press("mouse", 0)).toEqual([0, false]); // not stopped by the previous one
});
