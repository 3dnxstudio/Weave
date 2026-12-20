import { clamp, glide } from "./game.js";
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
/** Below this distance, in pixels, a press is a click. */
const CLICK_SLOP = 3;

const cameras = new WeakMap<Element, () => Camera>();
/** Presses that already move a shape, and must not move the board. */
const claimedPresses = new WeakSet<Event>();

export const claimPress = (event: Event): void => void claimedPresses.add(event);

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
  app.effect(() => show(cameraFrom(read?.())));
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

  const begin = (): void => {
    isMoving = wasMoved = true;
    el.classList.add("is-panning");
    // Only now: a captured press would give its click to the viewport instead of the shape under it.
    // It also takes the fingers back from the shapes they were moving
    for (const id of pressed.keys()) el.setPointerCapture(id);
  };
  const release = (event: PointerEvent): void => {
    if (!pressed.delete(event.pointerId) || pressed.size > 0) return;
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
    const isControl = (event.target as Element).closest("input, textarea, select, button");
    isFree = event.button === 0 && !isControl && !claimedPresses.has(event);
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
        if (Math.hypot(to.x - from.x, to.y - from.y) <= CLICK_SLOP) return;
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
    if (holdsSpace) event.preventDefault(); // Scrolling the page
  };
  const onBlur = (): void => void (holdsSpace = false);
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

// --- Shapes ---

export type ShapeKind = "rect" | "ellipse" | "line" | "arrow";
/** Arguments given to the shape. Those a program leaves out are `undefined`. */
export type ShapeArgs = Readonly<Record<string, unknown>>;

const number = (value: unknown, fallback = 0): number => {
  const read = Number(value ?? fallback);
  return Number.isFinite(read) ? read : fallback;
};
const rounded = (value: number): number => Math.round(value * 100) / 100;

/** Outlines of an arrow going to (dx, dy): its line, which stops inside the head, and the head. */
export function arrowPaths(dx: number, dy: number, thickness: number): { line: string; head: string } {
  const length = Math.hypot(dx, dy);
  if (length === 0) return { line: "", head: "" };
  const [ux, uy] = [dx / length, dy / length];
  const size = Math.min(length, 7 + thickness * 2.5);
  const at = (back: number, side: number): string =>
    `${rounded(dx - ux * back - uy * side)} ${rounded(dy - uy * back + ux * side)}`;
  return {
    line: `M0 0L${at(size * 0.8, 0)}`,
    head: `M${at(0, 0)}L${at(size, size * 0.45)}L${at(size, -size * 0.45)}Z`
  };
}

/** Shows a shape on the board around it, and returns it. */
export function mountShape(app: WeaveAppInstance, parent: Node, kind: ShapeKind, read: () => ShapeArgs): HTMLElement {
  const el = document.createElement("div");
  el.className = `wv-shape wv-${kind}`;
  const draw = kind === "rect" || kind === "ellipse" ? drawBox(el) : drawLine(el, kind);
  parent.appendChild(el);
  const move = glide(el);
  app.effect(() => {
    const args = read();
    const { x, y } = draw(args);
    move(x, y, () => void (el.style.translate = `${x}px ${y}px`));
    el.style.opacity = args.opacity === undefined ? "" : String(clamp(number(args.opacity, 1), 0, 1));
  });
  return el;
}

function drawBox(el: HTMLElement): (args: ShapeArgs) => Point {
  const label = document.createElement("span");
  label.className = "wv-shape-label";
  el.appendChild(label);
  return (args) => {
    const [x, y, w, h] = [number(args.x), number(args.y), number(args.w, 100), number(args.h, 100)];
    el.style.width = `${Math.abs(w)}px`;
    el.style.height = `${Math.abs(h)}px`;
    // Properties that only take colors: a `url(...)` would send data to another site
    el.style.backgroundColor = String(args.color ?? "");
    el.style.borderColor = String(args.border ?? "");
    el.style.borderWidth = args.border ? `${Math.max(0, number(args.thickness, 2))}px` : "0";
    const text = String(args.label ?? "");
    if (label.textContent !== text) label.textContent = text;
    // Drawn towards the left or the top, its size is negative
    return { x: Math.min(x, x + w), y: Math.min(y, y + h) };
  };
}

function drawLine(el: HTMLElement, kind: "line" | "arrow"): (args: ShapeArgs) => Point {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const [reach, line, head] = ["wv-line-reach", "wv-line-stroke", "wv-line-head"].map((name) => {
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("class", name);
    svg.appendChild(path);
    return path;
  });
  el.appendChild(svg);
  return (args) => {
    const [x, y] = [number(args.x1), number(args.y1)];
    const [dx, dy] = [number(args.x2) - x, number(args.y2) - y];
    const thickness = Math.max(0.5, number(args.thickness, 2));
    const straight = `M0 0L${rounded(dx)} ${rounded(dy)}`;
    const arrow = kind === "arrow" ? arrowPaths(dx, dy, thickness) : { line: straight, head: "" };
    reach!.setAttribute("d", straight);
    line!.setAttribute("d", arrow.line);
    head!.setAttribute("d", arrow.head);
    el.style.setProperty("--wv-thickness", `${thickness}px`);
    // `color` only takes a color, while `stroke` would accept a `url(...)`. The paths use it
    el.style.color = String(args.color ?? "");
    return { x, y };
  };
}
