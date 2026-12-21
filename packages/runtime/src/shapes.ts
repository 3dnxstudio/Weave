import { boardPoint } from "./board.js";
import { reporting } from "./errors.js";
import { clamp, glide } from "./game.js";
import { followPresses } from "./press.js";
import type { WeaveAppInstance } from "./types.js";

interface Point {
  x: number;
  y: number;
}

/** A place on a board. A negative size goes towards the left or the top. */
export interface Box extends Point {
  w: number;
  h: number;
}

export type ShapeKind = "rect" | "ellipse" | "line" | "arrow";
/** Arguments given to the shape. Those a program leaves out are `undefined`. */
export type ShapeArgs = Readonly<Record<string, unknown>>;

const number = (value: unknown, fallback = 0): number => {
  const read = Number(value ?? fallback);
  return Number.isFinite(read) ? read : fallback;
};
const rounded = (value: number): number => Math.round(value * 100) / 100;

// --- Places ---

/** Reads `x`, `y`, `w` and `h` as they are written, with the default size of a shape. */
function readBox(item: unknown): Box {
  const { x, y, w, h } = (item ?? {}) as Record<string, unknown>;
  return { x: number(x), y: number(y), w: number(w, 100), h: number(h, 100) };
}

/** The same place, from its top left corner. */
function upright({ x, y, w, h }: Box): Box {
  return { x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) };
}

/** True when two places have a point in common. A function of the language: `overlaps(shape, area)`. */
export function overlaps(a: unknown, b: unknown): boolean {
  if (!a || !b) return false;
  const [p, q] = [upright(readBox(a)), upright(readBox(b))];
  return p.x <= q.x + q.w && q.x <= p.x + p.w && p.y <= q.y + q.h && q.y <= p.y + p.h;
}

/** The smallest place that holds all these, or `undefined` without any. */
export function boundsOf(items: readonly unknown[]): Box | undefined {
  if (items.length === 0) return undefined;
  const boxes = items.map((item) => upright(readBox(item)));
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((box) => box.x + box.w)) - x,
    h: Math.max(...boxes.map((box) => box.y + box.h)) - y
  };
}

/** Sides of a frame, as on a compass: `"se"` moves the bottom and the right. */
export function dragSides({ x, y, w, h }: Box, sides: string, dx: number, dy: number): Box {
  const has = (side: string): boolean => sides.includes(side);
  return {
    x: has("w") ? x + dx : x,
    y: has("n") ? y + dy : y,
    w: has("w") ? w - dx : has("e") ? w + dx : w,
    h: has("n") ? h - dy : has("s") ? h + dy : h
  };
}

/** Where an item goes when the frame around it goes from one place to another. Past the opposite side, it is turned over. */
export function resizeItem(item: Box, from: Box, to: Box): Box {
  const [x, w] = resizeAlong(item.x, item.w, from.x, from.w, to.x, to.w);
  const [y, h] = resizeAlong(item.y, item.h, from.y, from.h, to.y, to.h);
  return { x, y, w, h };
}

function resizeAlong(at: number, size: number, from: number, length: number, to: number, newLength: number): [number, number] {
  if (length === 0) return [rounded(to), rounded(newLength)]; // A flat line has no proportion to keep
  const ratio = newLength / length;
  return [rounded(to + (at - from) * ratio), rounded(size * ratio)];
}

/** Distance left between a shape and the line attached to it. */
const LINE_GAP = 5;

/** Places where a line can be attached: the middle of each side, which a rectangle and an ellipse have in common. */
function anchorsOf(shape: unknown): Point[] {
  const { x, y, w, h } = upright(readBox(shape));
  return [
    { x: x + w + LINE_GAP, y: y + h / 2 },
    { x: x + w / 2, y: y + h + LINE_GAP },
    { x: x - LINE_GAP, y: y + h / 2 },
    { x: x + w / 2, y: y - LINE_GAP }
  ];
}

/**
 * Both ends of a line. A shape given with `from:` or `to:` holds it by its closest side. Without one, for
 * instance because someone has deleted it, the end is where the coordinates say.
 */
export function lineEnds(args: ShapeArgs): [Point, Point] {
  const starts = args.from ? anchorsOf(args.from) : [{ x: number(args.x1), y: number(args.y1) }];
  const ends = args.to ? anchorsOf(args.to) : [{ x: number(args.x2), y: number(args.y2) }];
  let closest: [Point, Point] = [starts[0]!, ends[0]!];
  let shortest = Infinity;
  for (const start of starts) {
    for (const end of ends) {
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      if (length < shortest) [closest, shortest] = [[start, end], length];
    }
  }
  return closest;
}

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

// --- Drawing ---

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
    const { x, y, w, h } = upright(readBox(args));
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    // Properties that only take colors: a `url(...)` would send data to another site
    el.style.backgroundColor = String(args.color ?? "");
    el.style.borderColor = String(args.border ?? "");
    el.style.borderWidth = args.border ? `${Math.max(0, number(args.thickness, 2))}px` : "0";
    const text = String(args.label ?? "");
    if (label.textContent !== text) label.textContent = text;
    return { x, y };
  };
}

function svgPaths(el: HTMLElement, names: readonly string[]): SVGElement[] {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.appendChild(svg);
  return names.map((name) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", name);
    svg.appendChild(path);
    return path;
  });
}

function drawLine(el: HTMLElement, kind: "line" | "arrow"): (args: ShapeArgs) => Point {
  const [reach, line, head] = svgPaths(el, ["wv-line-reach", "wv-line-stroke", "wv-line-head"]);
  return (args) => {
    const [start, end] = lineEnds(args);
    const [dx, dy] = [end.x - start.x, end.y - start.y];
    const thickness = Math.max(0.5, number(args.thickness, 2));
    const straight = `M0 0L${rounded(dx)} ${rounded(dy)}`;
    const arrow = kind === "arrow" ? arrowPaths(dx, dy, thickness) : { line: straight, head: "" };
    reach!.setAttribute("d", straight);
    line!.setAttribute("d", arrow.line);
    head!.setAttribute("d", arrow.head);
    el.style.setProperty("--wv-thickness", `${thickness}px`);
    // `color` only takes a color, while `stroke` would accept a `url(...)`. The paths use it
    el.style.color = String(args.color ?? "");
    return start;
  };
}

/** Places a card that has a size, which may be negative like the one of a shape. */
export function bindBox(app: WeaveAppInstance, el: HTMLElement, read: () => ShapeArgs): void {
  el.style.boxSizing = "border-box";
  app.effect(() => {
    const args = read();
    const { x, y, w, h } = upright(readBox(args));
    const place = (side: "left" | "top" | "width" | "height", value: number, isGiven: boolean): void => {
      el.style[side] = isGiven ? `${Math.round(value)}px` : "";
    };
    place("left", x, args.x !== undefined);
    place("top", y, args.y !== undefined);
    place("width", w, args.w !== undefined);
    place("height", h, args.h !== undefined);
  });
}

// --- Frames ---

export interface FrameOptions {
  /** Items with `x`, `y`, `w` and `h`. */
  around: () => unknown;
  color?: () => unknown;
  label?: () => unknown;
  /** Gives each item its new place while a side or a corner is dragged. Without it, nothing can be. */
  resize?: (item: unknown, box: Box) => void;
}

/** Sides first: the corners come over them. */
const HANDLES = ["n", "e", "s", "w", "nw", "ne", "sw", "se"];

/** Outlines items of a board, with handles to resize them all together. Its lines keep their thickness at any zoom. */
export function mountFrame(app: WeaveAppInstance, parent: Node, options: FrameOptions): void {
  const resize = options.resize && reporting(app, options.resize);
  const el = document.createElement("div");
  el.className = "wv-frame";
  const [outline] = svgPaths(el, ["wv-frame-line"]);
  const label = document.createElement("span");
  label.className = "wv-frame-label";
  el.appendChild(label);
  parent.appendChild(el);

  const items = (): unknown[] => Array.from((options.around() ?? []) as Iterable<unknown>);
  const move = glide(el);
  app.effect(() => {
    const around = items();
    const all = boundsOf(around);
    el.hidden = !all;
    if (!all) return;
    const boxes = around.map((item) => upright(readBox(item)));
    if (resize && boxes.length > 1) boxes.push(all);
    const line = boxes.map(({ x, y, w, h }) => `M${rounded(x - all.x)} ${rounded(y - all.y)}h${rounded(w)}v${rounded(h)}h${rounded(-w)}z`);
    outline!.setAttribute("d", line.join(""));
    move(all.x, all.y, () => void (el.style.translate = `${all.x}px ${all.y}px`));
    el.style.width = `${all.w}px`;
    el.style.height = `${all.h}px`;
    el.style.color = label.style.backgroundColor = String(options.color?.() ?? "");
    label.textContent = String(options.label?.() ?? "");
  });
  if (!resize) return;

  for (const sides of HANDLES) {
    const handle = document.createElement("span");
    handle.className = `wv-handle is-${sides}`;
    el.appendChild(handle);
    followPresses(handle, (press) => {
      // Always computed from the start: adding small steps up would end up elsewhere
      const start = items().map((item) => ({ item, box: readBox(item) }));
      const from = boundsOf(items())!;
      const held = boardPoint(el, press.clientX, press.clientY);
      const gesture = {};
      return (event) => {
        const at = boardPoint(el, event.clientX, event.clientY);
        if (!held || !at) return;
        const to = dragSides(from, sides, at.x - held.x, at.y - held.y);
        app.asOneStep(() => {
          app.batch(() => {
            for (const { item, box } of start) resize(item, resizeItem(box, from, to));
          });
        }, gesture);
      };
    });
  }
}
