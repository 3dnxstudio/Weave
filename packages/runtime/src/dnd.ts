import { reporting } from "./errors.js";
import type { SharedListItem, WeaveAppInstance } from "./types.js";

/**
 * Drag and drop of shared list items, for `draggable:` and `on drop`. Built on pointer events because
 * the native HTML drag and drop does not work on touch screens.
 */

/** A finger must stay still this long to lift an item: a quick move keeps scrolling the page. */
const HOLD_MS = 220;
const TOUCH_SLOP = 10;
const MOUSE_SLOP = 5;
/** Distance to the edge of a scrollable area where it starts scrolling by itself. */
const SCROLL_EDGE = 48;
const SCROLL_SPEED = 14;
const LINE_OFFSET = 6;

interface Draggable {
  app: WeaveAppInstance;
  list: string;
  id: () => string;
}

interface DropZone {
  app: WeaveAppInstance;
  drop: (item: SharedListItem, index: number) => void;
}

interface Point {
  x: number;
  y: number;
}

/** Where the item would land: between two neighbors of a zone. */
interface Placement {
  zone: HTMLElement;
  previous: HTMLElement | null;
  next: HTMLElement | null;
  /** The item is already there. */
  unchanged: boolean;
}

const draggables = new WeakMap<Element, Draggable>();
const zones = new WeakMap<Element, DropZone>();
/** Only one item is dragged at a time. */
let lifted: HTMLElement | null = null;

/**
 * Index to give to `move` or `insert` so that an item lands between its new neighbors. `ids` is the whole
 * list: the neighbors may come from a filtered view of it, such as one column of a board.
 */
export function dropIndex(
  ids: string[],
  draggedId: string | null,
  previousId: string | null,
  nextId: string | null
): number {
  const others = ids.filter((id) => id !== draggedId);
  const next = nextId === null ? -1 : others.indexOf(nextId);
  if (next !== -1) return next;
  const previous = previousId === null ? -1 : others.indexOf(previousId);
  if (previous !== -1) return previous + 1;
  // Nothing around: an item of this list keeps its place, another one goes to the end
  const own = draggedId === null ? -1 : ids.indexOf(draggedId);
  return own === -1 ? others.length : own;
}

/** Lets the user drag `el`, which shows an item of the shared list `list`. */
export function bindDraggable(app: WeaveAppInstance, el: HTMLElement, list: string, item: () => unknown): void {
  el.classList.add("wv-draggable");
  draggables.set(el, { app, list, id: () => app.itemId(list, item()) });

  el.addEventListener("pointerdown", (event) => {
    const target = event.target as Element;
    if (lifted || event.button !== 0 || !event.isPrimary) return;
    if (target.closest("input, textarea, select, button, a") || target.closest(".wv-draggable") !== el) return;
    watch(el, event);
  });
  // Registered in advance and not passive: browsers ignore a listener added once the touch has started
  el.addEventListener(
    "touchmove",
    (event) => {
      if (lifted === el) event.preventDefault();
    },
    { passive: false }
  );
}

/** Makes `el` accept dragged items. `drop` receives the item and the index to give to `move`. */
export function onDrop(
  app: WeaveAppInstance,
  el: HTMLElement,
  drop: (item: SharedListItem, index: number) => void
): void {
  el.classList.add("wv-dropzone");
  zones.set(el, { app, drop: reporting(app, (item, index) => app.asOneStep(() => drop(item, index))) });
}

/** Follows a press on `el`, which becomes a drag if it moves (mouse) or lasts (touch). */
function watch(el: HTMLElement, down: PointerEvent): void {
  const isTouch = down.pointerType !== "mouse";
  const origin: Point = { x: down.clientX, y: down.clientY };
  let drag: Drag | null = null;

  const start = (): void => {
    if (!el.isConnected) return stop();
    drag = new Drag(el, origin);
    el.setPointerCapture(down.pointerId); // Keeps following the pointer outside the window
  };
  const holdTimer = isTouch ? setTimeout(start, HOLD_MS) : undefined;

  const onMove = (event: PointerEvent): void => {
    if (event.pointerId !== down.pointerId) return;
    const point: Point = { x: event.clientX, y: event.clientY };
    if (!drag) {
      const distance = Math.hypot(point.x - origin.x, point.y - origin.y);
      if (isTouch) {
        if (distance > TOUCH_SLOP) stop(); // The user is scrolling
        return;
      }
      if (distance < MOUSE_SLOP) return;
      start();
    }
    // The item may have been removed, or sent elsewhere, by another peer
    if (el.isConnected) drag?.moveTo(point);
    else stop();
  };
  const onUp = (event: PointerEvent): void => {
    if (event.pointerId !== down.pointerId) return;
    const finished = drag;
    stop();
    if (!finished) return;
    ignoreNextClick();
    finished.drop();
  };
  const onCancel = (event: PointerEvent): void => {
    if (event.pointerId === down.pointerId) stop();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !drag) return;
    event.preventDefault();
    event.stopPropagation();
    stop();
    ignoreNextClick(true);
  };
  const onMenu = (event: Event): void => {
    if (isTouch) event.preventDefault(); // A long press would open the context menu
  };

  const stop = (): void => {
    clearTimeout(holdTimer);
    drag?.end();
    drag = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("contextmenu", onMenu);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("contextmenu", onMenu);
}

/** Releasing a drag also produces a click, which must not trigger `on click`. */
function ignoreNextClick(untilRelease = false): void {
  const ignore = (event: Event): void => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener("click", ignore, { capture: true, once: true });
  const forget = (): void => void setTimeout(() => window.removeEventListener("click", ignore, true));
  if (untilRelease) window.addEventListener("pointerup", forget, { once: true });
  else forget();
}

/** An item being dragged: its copy under the pointer, and the mark showing where it would land. */
class Drag {
  private readonly el: HTMLElement;
  private readonly source: Draggable;
  private readonly ghost: HTMLElement;
  private readonly line = document.createElement("div");
  private readonly grip: Point;
  private readonly start: Point;
  private point: Point;
  /** The pointer has left the place where the item was taken. */
  private hasMoved = false;
  private placement: Placement | null = null;
  private frameRequest = 0;

  constructor(el: HTMLElement, at: Point) {
    this.el = el;
    this.source = draggables.get(el)!;
    const rect = el.getBoundingClientRect();
    this.grip = { x: at.x - rect.left, y: at.y - rect.top };
    this.start = at;
    this.point = at;

    this.ghost = copyOf(el);
    this.ghost.style.width = `${rect.width}px`;
    this.ghost.style.height = `${rect.height}px`;
    this.line.className = "wv-drop-line";
    // A dialog is displayed above everything else, so the copy must be inside it
    (el.closest("dialog, .wv-app") ?? document.body).append(this.ghost, this.line);
    el.classList.add("is-lifted");
    lifted = el;

    this.moveTo(at);
    this.frameRequest = requestAnimationFrame(() => this.scrollNearEdges());
  }

  moveTo(point: Point): void {
    this.point = point;
    this.hasMoved ||= Math.hypot(point.x - this.start.x, point.y - this.start.y) > TOUCH_SLOP;
    this.ghost.style.transform = `translate(${point.x - this.grip.x}px, ${point.y - this.grip.y}px) rotate(1.5deg)`;

    const zone = zoneAt(point, this.source.app);
    if (this.placement?.zone !== zone) this.placement?.zone.classList.remove("is-drop-target");
    zone?.classList.add("is-drop-target");
    this.placement = zone ? placeIn(zone, this.el, point) : null;
    this.drawLine();
  }

  drop(): void {
    const { app, list, id } = this.source;
    if (!this.placement || this.placement.unchanged) return;
    const { zone, previous, next } = this.placement;
    const draggedId = id();
    const item = app.getSharedList(list)[app.getSharedIds(list).indexOf(draggedId)];
    if (item === undefined) return; // Removed by another peer in the meantime

    const neighbor = draggables.get(next ?? previous ?? this.el)!;
    const idOf = (el: HTMLElement | null): string | null => (el ? draggables.get(el)!.id() : null);
    const index = dropIndex(
      app.getSharedIds(neighbor.list),
      neighbor.list === list ? draggedId : null,
      idOf(previous),
      idOf(next)
    );
    zones.get(zone)!.drop(item, index);
  }

  /** Removes everything the drag added to the page. `drop` can still be called afterwards. */
  end(): void {
    cancelAnimationFrame(this.frameRequest);
    this.ghost.remove();
    this.line.remove();
    this.el.classList.remove("is-lifted");
    this.placement?.zone.classList.remove("is-drop-target");
    lifted = null;
  }

  private drawLine(): void {
    const { previous = null, next = null, unchanged = true } = this.placement ?? {};
    const neighbor = next ?? previous;
    this.line.hidden = unchanged || !neighbor;
    if (!neighbor) return;

    const rect = neighbor.getBoundingClientRect();
    const style = this.line.style;
    if (flowsInline(neighbor)) {
      style.left = `${next ? rect.left - LINE_OFFSET : rect.right + LINE_OFFSET - 3}px`;
      style.top = `${rect.top}px`;
      style.width = "3px";
      style.height = `${rect.height}px`;
    } else {
      style.left = `${rect.left}px`;
      style.top = `${next ? rect.top - LINE_OFFSET : rect.bottom + LINE_OFFSET - 3}px`;
      style.width = `${rect.width}px`;
      style.height = "3px";
    }
  }

  private scrollNearEdges(): void {
    // An item taken near an edge must not slip away from a finger that has not moved yet
    const under = this.hasMoved ? document.elementFromPoint(this.point.x, this.point.y) : null;
    for (let area = under; area; area = area.parentElement) {
      if (scrollTowards(area, this.point)) {
        this.moveTo(this.point);
        break;
      }
    }
    this.frameRequest = requestAnimationFrame(() => this.scrollNearEdges());
  }
}

function zoneAt(point: Point, app: WeaveAppInstance): HTMLElement | null {
  let zone = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>(".wv-dropzone") ?? null;
  while (zone && zones.get(zone)?.app !== app) {
    zone = zone.parentElement?.closest<HTMLElement>(".wv-dropzone") ?? null;
  }
  return zone;
}

function placeIn(zone: HTMLElement, dragged: HTMLElement, { x, y }: Point): Placement {
  const items = Array.from(zone.querySelectorAll<HTMLElement>(".wv-draggable")).filter(
    (el) => el.parentElement?.closest(".wv-draggable, .wv-dropzone") === zone
  );
  const others = items.filter((el) => el !== dragged);
  const inline = others.length > 0 && flowsInline(others[0]!);
  const at = others.findIndex((el) => {
    const r = el.getBoundingClientRect();
    return inline ? y < r.top || (y <= r.bottom && x < r.left + r.width / 2) : y < r.top + r.height / 2;
  });
  const index = at === -1 ? others.length : at;
  return {
    zone,
    previous: others[index - 1] ?? null,
    next: others[index] ?? null,
    unchanged: items.indexOf(dragged) === index
  };
}

/** True when the items next to `el` follow each other on a line, as in a row or a grid. */
function flowsInline(el: HTMLElement): boolean {
  let parent = el.parentElement;
  // Wrappers of for and if blocks have no box of their own
  while (parent && getComputedStyle(parent).display === "contents") parent = parent.parentElement;
  if (!parent) return false;
  const style = getComputedStyle(parent);
  if (style.display.includes("flex")) return style.flexDirection.startsWith("row");
  return style.display.includes("grid") && style.gridTemplateColumns.split(" ").length > 1;
}

/** Copy to show under the pointer. Cloning a field does not copy what was typed in it. */
function copyOf(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  const fields = "input, textarea, select";
  const originals = el.querySelectorAll<HTMLInputElement>(fields);
  copy.querySelectorAll<HTMLInputElement>(fields).forEach((field, i) => {
    field.value = originals[i]!.value;
    field.checked = originals[i]!.checked;
  });
  copy.classList.remove("wv-draggable");
  copy.classList.add("wv-drag-ghost");
  copy.inert = true;
  return copy;
}

/** Scrolls `area` if the pointer is near one of its edges. Returns false if it did not move. */
function scrollTowards(area: Element, { x, y }: Point): boolean {
  const isPage = area === document.scrollingElement;
  const { overflowX, overflowY } = getComputedStyle(area);
  const rect = isPage
    ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
    : area.getBoundingClientRect();
  const speed = (position: number, start: number, end: number): number => {
    const towardsStart = Math.max(0, 1 - Math.max(0, position - start) / SCROLL_EDGE);
    const towardsEnd = Math.max(0, 1 - Math.max(0, end - position) / SCROLL_EDGE);
    return Math.round((towardsEnd - towardsStart) * SCROLL_SPEED);
  };
  const { scrollLeft, scrollTop } = area;
  if (isPage || /auto|scroll/.test(overflowX)) area.scrollLeft += speed(x, rect.left, rect.right);
  if (isPage || /auto|scroll/.test(overflowY)) area.scrollTop += speed(y, rect.top, rect.bottom);
  return area.scrollLeft !== scrollLeft || area.scrollTop !== scrollTop;
}
