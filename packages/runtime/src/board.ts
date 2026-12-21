import { reporting } from "./errors.js";
import { clamp } from "./game.js";
import { isClaimed, isOnControl, slopOf } from "./press.js";
import type { Box } from "./shapes.js";
import type { WeaveAppInstance } from "./types.js";

/** What a `viewport` shows: the point of the board at its center, and how many pixels one unit takes. */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

interface Point {
  x: number;
  y: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

/** Reads a camera, which may come from another peer or miss a field. */
export function cameraFrom(value: unknown): Camera {
  const { x, y, zoom } = (value ?? {}) as Partial<Record<keyof Camera, unknown>>;
  const number = (field: unknown, fallback: number): number => (Number.isFinite(Number(field ?? NaN)) ? Number(field) : fallback);
  return { x: number(x, 0), y: number(y, 0), zoom: clamp(number(zoom, 1), MIN_ZOOM, MAX_ZOOM) };
}

/** Changes the zoom without moving what is `at` this place, in pixels from the center of the viewport. */
export function zoomAt(camera: Camera, at: Point, zoom: number): Camera {
  const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  return {
    x: camera.x + at.x / camera.zoom - at.x / next,
    y: camera.y + at.y / camera.zoom - at.y / next,
    zoom: next
  };
}

/** Middle of the fingers, and how far they are from it. A single one, or the mouse, only moves the board. */
export function gripOf(points: readonly Point[]): Point & { spread: number } {
  const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const spread = points.length < 2 ? 1 : points.reduce((sum, p) => sum + Math.hypot(p.x - x, p.y - y), 0) || 1;
  return { x, y, spread };
}

/** Keeps under the fingers what was there before they moved. */
export function followGrip(camera: Camera, before: ReturnType<typeof gripOf>, after: ReturnType<typeof gripOf>): Camera {
  const { zoom } = camera;
  const moved = { x: camera.x - (after.x - before.x) / zoom, y: camera.y - (after.y - before.y) / zoom, zoom };
  return zoomAt(moved, after, (zoom * after.spread) / before.spread);
}

/** Distance between two dots of the background, in pixels. Doubled or halved, so that they stay on the same places. */
export function gridStep(zoom: number): number {
  let step = 24 * zoom;
  while (step < 18) step *= 2;
  while (step >= 36) step /= 2;
  return step;
}

/** A wheel turns in large steps. Two fingers on a trackpad send small ones, often sideways. */
export function isMouseWheel(event: { deltaX: number; deltaY: number; deltaMode: number }): boolean {
  return event.deltaMode !== 0 || (event.deltaX === 0 && Math.abs(event.deltaY) >= 50);
}

/** Pauses longer than this, in milliseconds, separate two gestures on a wheel or a trackpad. */
const WHEEL_PAUSE = 200;
/** How long a finger stays still before it draws a lasso, in milliseconds. A mouse draws it at once. */
const LASSO_HOLD = 350;

const cameras = new WeakMap<Element, () => Camera>();
const lassos = new WeakMap<Element, (area: Box | null) => void>();

/**
 * Subscribes `on lasso(area)`: a drag on the empty board gives the area it covers, again and again, then `null`
 * at the end. The mouse then no longer moves the board from there.
 */
export function onLasso(app: WeaveAppInstance, el: HTMLElement, run: (area: Box | null) => void): void {
  el.classList.add("has-lasso");
  lassos.set(el, reporting(app, (area) => app.asOneStep(() => run(area))));
}

/** Position on the board around `el`, or `undefined` if it is not in a `viewport`. */
export function boardPoint(el: Element, clientX: number, clientY: number): Point | undefined {
  const viewport = el.closest?.(".wv-viewport");
  const camera = viewport && cameras.get(viewport)?.();
  if (!viewport || !camera) return undefined;
  const at = fromCenter(viewport, clientX, clientY);
  return { x: camera.x + at.x / camera.zoom, y: camera.y + at.y / camera.zoom };
}

function fromCenter(viewport: Element, clientX: number, clientY: number): Point {
  const rect = viewport.getBoundingClientRect();
  return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
}

/**
 * Makes `el` a window on an infinite board, and returns the layer that holds what is on it.
 * Without `read` and `write`, it keeps its camera for itself.
 */
export function mountViewport(
  app: WeaveAppInstance,
  el: HTMLElement,
  read?: () => unknown,
  write?: (camera: Camera) => void
): HTMLElement {
  const world = document.createElement("div");
  world.className = "wv-world";
  el.appendChild(world);

  let camera = cameraFrom(undefined);
  cameras.set(el, () => camera);
  const show = (next: Camera): void => {
    camera = next;
    const { x, y, zoom } = camera;
    const step = gridStep(zoom);
    world.style.transform = `scale(${zoom}) translate(${-x}px, ${-y}px)`;
    el.style.setProperty("--wv-zoom", String(zoom));
    el.style.setProperty("--wv-grid", `${step}px`);
    el.style.setProperty("--wv-grid-x", `${(-x * zoom) % step}px`);
    el.style.setProperty("--wv-grid-y", `${(-y * zoom) % step}px`);
  };
  // Without a variable to follow, nothing else than the user moves it: an effect would put it back at each change
  if (read) app.effect(() => show(cameraFrom(read())));
  else show(camera);
  const move = (next: Camera): void => {
    show(next);
    write?.(next);
  };

  // --- Wheel and trackpad ---
  let lastWheel = -Infinity;
  let zooms = false;
  el.addEventListener(
    "wheel",
    (event) => {
      const field = (event.target as Element).closest("textarea");
      if (field && field === document.activeElement && !event.ctrlKey) return; // Scrolls the text being written
      event.preventDefault();
      if (event.timeStamp - lastWheel > WHEEL_PAUSE) zooms = isMouseWheel(event);
      lastWheel = event.timeStamp;
      const unit = event.deltaMode === 0 ? 1 : 16; // Firefox counts in lines
      // Two fingers getting closer on a trackpad are sent as a wheel with Ctrl
      if (zooms || event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-clamp(event.deltaY * unit, -20, 20) / 100);
        move(zoomAt(camera, fromCenter(el, event.clientX, event.clientY), camera.zoom * factor));
      } else {
        move({ ...camera, x: camera.x + (event.deltaX * unit) / camera.zoom, y: camera.y + (event.deltaY * unit) / camera.zoom });
      }
    },
    { passive: false }
  );

  // --- Mouse and fingers ---
  /** Everything pressed on the board, even on a shape: a second finger turns the gesture into a zoom. */
  const pressed = new Map<number, Point>();
  let isMoving = false;
  let wasMoved = false;
  /** False when a shape or a field has taken the press. */
  let isFree = false;
  let holdsSpace = false;
  /** Where the lasso started, on the board. */
  let lassoFrom: Point | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  const drawLasso = (event: PointerEvent): void => {
    const at = boardPoint(el, event.clientX, event.clientY)!;
    lassoFrom ??= at;
    const [x, y] = [Math.min(lassoFrom.x, at.x), Math.min(lassoFrom.y, at.y)];
    lassos.get(el)!({ x, y, w: Math.abs(at.x - lassoFrom.x), h: Math.abs(at.y - lassoFrom.y) });
    el.setPointerCapture(event.pointerId);
    wasMoved = true;
  };
  const endLasso = (): void => {
    clearTimeout(holdTimer);
    if (!lassoFrom) return;
    lassoFrom = undefined;
    lassos.get(el)!(null);
  };

  const begin = (): void => {
    endLasso();
    isMoving = wasMoved = true;
    el.classList.add("is-panning");
    // Only now: a captured press would give its click to the viewport instead of the shape under it.
    // It also takes the fingers back from the shapes they were moving
    for (const id of pressed.keys()) el.setPointerCapture(id);
  };
  const release = (event: PointerEvent): void => {
    if (!pressed.delete(event.pointerId) || pressed.size > 0) return;
    endLasso();
    isMoving = false;
    el.classList.remove("is-panning");
  };

  el.addEventListener(
    "pointerdown",
    (event) => {
      pressed.delete(event.pointerId);
      if (pressed.size === 0) wasMoved = false;
      pressed.set(event.pointerId, fromCenter(el, event.clientX, event.clientY));
      // The middle button, the space bar and a second finger move the board from anywhere, before the shapes
      const isForced = pressed.size > 1 || event.button === 1 || (holdsSpace && event.button === 0);
      if (!isForced) return;
      event.stopImmediatePropagation();
      begin();
    },
    { capture: true }
  );
  // Comes after the shapes, which have claimed the press if they follow it
  el.addEventListener("pointerdown", (event) => {
    isFree = event.button === 0 && !isOnControl(event) && !isClaimed(event);
    if (isFree && event.pointerType === "touch" && lassos.has(el)) holdTimer = setTimeout(() => drawLasso(event), LASSO_HOLD);
  });
  el.addEventListener("mousedown", (event) => {
    if (event.button === 1) event.preventDefault(); // Scrolling by itself, on Windows
  });
  el.addEventListener(
    "pointermove",
    (event) => {
      const from = pressed.get(event.pointerId);
      if (!from) return;
      if (event.buttons === 0) return release(event); // Released out of the page
      const to = fromCenter(el, event.clientX, event.clientY);
      if (!isMoving) {
        if (!isFree) return void pressed.set(event.pointerId, to);
        if (!lassoFrom && Math.hypot(to.x - from.x, to.y - from.y) <= slopOf(event)) return;
        if (lassoFrom || (lassos.has(el) && event.pointerType !== "touch")) {
          lassoFrom ??= { x: camera.x + from.x / camera.zoom, y: camera.y + from.y / camera.zoom };
          return drawLasso(event);
        }
        begin();
      }
      const before = gripOf([...pressed.values()]);
      pressed.set(event.pointerId, to);
      move(followGrip(camera, before, gripOf([...pressed.values()])));
    },
    { capture: true }
  );
  // Moving the board is not a click on it
  el.addEventListener(
    "click",
    (event) => {
      if (wasMoved) event.stopImmediatePropagation();
    },
    { capture: true }
  );

  const onSpace = (event: KeyboardEvent): void => {
    if (event.code !== "Space") return;
    const isTyping = event.target instanceof Element && event.target.matches("input, textarea, select, button");
    holdsSpace = event.type === "keydown" && !isTyping && el.matches(":hover");
    el.classList.toggle("is-ready", holdsSpace);
    if (holdsSpace) event.preventDefault(); // Scrolling the page
  };
  const onBlur = (): void => {
    holdsSpace = false;
    el.classList.remove("is-ready");
  };
  addEventListener("keydown", onSpace);
  addEventListener("keyup", onSpace);
  addEventListener("blur", onBlur);
  // On the page: the shape under a finger may be deleted by someone else before it is lifted
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);
  app.onDispose(() => {
    removeEventListener("pointerup", release);
    removeEventListener("pointercancel", release);
    removeEventListener("keydown", onSpace);
    removeEventListener("keyup", onSpace);
    removeEventListener("blur", onBlur);
  });
  return world;
}
