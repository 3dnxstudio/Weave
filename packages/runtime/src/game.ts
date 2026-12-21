import type { Keys, WeaveAppInstance } from "./types.js";

/** Longest step given to `on tick`, in seconds. After a pause, such as a hidden tab, nothing jumps ahead. */
const MAX_STEP = 0.05;

/** Calls `step` before each frame with the time since the last one, in seconds. Its writes are a single update. */
export function onTick(app: WeaveAppInstance, step: (dt: number) => void): void {
  let last: number | undefined;
  let frame = 0;
  const run = (now: number): void => {
    frame = requestAnimationFrame(run);
    const dt = last === undefined ? 0 : Math.min((now - last) / 1000, MAX_STEP);
    last = now;
    if (dt > 0) app.batch(() => step(dt));
  };
  frame = requestAnimationFrame(run);
  app.onDispose(() => cancelAnimationFrame(frame));
}

/** Keys by position, so that WASD is also ZQSD on a French keyboard. */
const KEY_NAMES: Record<string, "up" | "down" | "left" | "right" | "space"> = {
  ArrowUp: "up",
  KeyW: "up",
  ArrowDown: "down",
  KeyS: "down",
  ArrowLeft: "left",
  KeyA: "left",
  ArrowRight: "right",
  KeyD: "right",
  Space: "space"
};

/** State of the keys held. `x` and `y` give a direction of the same length in diagonal. */
export function keysFrom(held: ReadonlySet<string>): Keys {
  const names = new Set(Array.from(held, (code) => KEY_NAMES[code]));
  const [up, down, left, right, space] = (["up", "down", "left", "right", "space"] as const).map((name) => names.has(name));
  const x = Number(right) - Number(left);
  const y = Number(down) - Number(up);
  const length = Math.hypot(x, y) || 1;
  return { up: up!, down: down!, left: left!, right: right!, space: space!, x: x / length, y: y / length };
}

/** Keeps `app.keys` up to date, for a program that reads `keys`. */
export function trackKeys(app: WeaveAppInstance): void {
  const held = new Set<string>();
  const release = (): void => {
    held.clear();
    app.setKeys(keysFrom(held));
  };
  const onKey = (event: KeyboardEvent): void => {
    if (!Object.hasOwn(KEY_NAMES, event.code)) return;
    if (event.type === "keyup") {
      held.delete(event.code);
    } else {
      const { target } = event;
      // A slider only needs the arrows. The letters still play, right after it was changed
      const isSlider = target instanceof Element && target.matches("input[type=range]");
      const isTyping = !isSlider && target instanceof Element && target.matches("input, textarea, select");
      if (isTyping || (isSlider && event.code.startsWith("Arrow"))) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // Neither scrolls the page, but a button still answers to the space bar
      if (!(event.code === "Space" && target instanceof HTMLButtonElement)) event.preventDefault();
      if (held.has(event.code)) return; // Repeated while the key is held
      held.add(event.code);
    }
    app.setKeys(keysFrom(held));
  };
  addEventListener("keydown", onKey);
  addEventListener("keyup", onKey);
  addEventListener("blur", release); // Their release would go unnoticed
  app.onDispose(() => {
    removeEventListener("keydown", onKey);
    removeEventListener("keyup", onKey);
    removeEventListener("blur", release);
  });
}

/** Size of a `stage` in its own units. On the screen, it takes the width available. */
export function bindStage(app: WeaveAppInstance, el: HTMLElement, read: () => { w: unknown; h: unknown }): void {
  app.effect(() => {
    const { w, h } = read();
    el.style.setProperty("--wv-w", String(Number(w) || 600));
    el.style.setProperty("--wv-h", String(Number(h) || 400));
  });
}

/** Number of units of a stage in one pixel of the screen. 1 for any other element. */
export function unitsPerPixel(el: HTMLElement, width: number): number {
  const units = Number(el.style?.getPropertyValue?.("--wv-w"));
  return units && width ? units / width : 1;
}

export interface Sprite {
  /** Position of its center. */
  x: unknown;
  y: unknown;
  size: unknown;
  color: unknown;
  shape: unknown;
  /** Shown instead of the shape, if the program has an image of this name. */
  image?: unknown;
  label: unknown;
}

const SHAPES = new Set(["circle", "square", "star"]);

/**
 * Runs `apply` when the position changes, after choosing how it gets there. What moves at every frame is shown
 * as is. What comes from another peer, less often, glides until the next one.
 */
export function glide(el: HTMLElement): (x: number, y: number, apply: () => void) => void {
  let x: number | undefined;
  let y: number | undefined;
  let movedAt = 0;
  return (nextX, nextY, apply) => {
    if (nextX === x && nextY === y) return;
    [x, y] = [nextX, nextY];
    const now = performance.now();
    const gap = now - movedAt;
    movedAt = now;
    el.style.transitionDuration = gap > 25 && gap < 250 ? `${Math.round(gap)}ms` : "0ms";
    apply();
  };
}

/** Shows a `sprite` on the stage around it, and returns it. */
export function mountSprite(app: WeaveAppInstance, parent: Node, read: () => Sprite): HTMLElement {
  const el = document.createElement("div");
  const shape = document.createElement("span");
  const label = document.createElement("span");
  el.className = "wv-sprite";
  label.className = "wv-sprite-label";
  el.append(shape, label);
  parent.appendChild(el);

  const move = glide(el);
  app.effect(() => {
    const next = read();
    const [x, y] = [Number(next.x) || 0, Number(next.y) || 0];
    move(x, y, () => {
      el.style.setProperty("--wv-x", String(x));
      el.style.setProperty("--wv-y", String(y));
    });
    el.style.setProperty("--wv-size", String(Number(next.size) || 24));
    const image = app.imageOf(next.image);
    shape.className = image ? "is-image" : `is-${SHAPES.has(String(next.shape)) ? String(next.shape) : "circle"}`;
    shape.style.backgroundImage = image ? `url("${image}")` : "";
    // backgroundColor, not background: a `url(...)` color would send data to another site
    shape.style.backgroundColor = String(next.color ?? "") || (image ? "transparent" : "#6366f1");
    const text = String(next.label ?? "");
    if (label.textContent !== text) label.textContent = text;
  });
  return el;
}

// --- Functions of the language ---

export const random = (min: number, max: number): number => min + Math.random() * (max - min);
export const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
export const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
export const round = (value: number): number => Math.round(value);
