import { boardPoint } from "./board.js";
import { reporting } from "./errors.js";
import { onTick, unitsPerPixel } from "./game.js";
import { followPresses } from "./press.js";
import type { WeaveAppInstance } from "./types.js";

const STYLE_ID = "weave-default-styles";

/** `paper`, `surface`, `ink` and `accent` are the theme: the other colors of the app derive from them. */
const DEFAULT_CSS = `
.wv-app {
  --paper: #faf9fc;
  --surface: #ffffff;
  --ink: #22202b;
  --accent: #6a70f5;
  --dim: color-mix(in srgb, var(--ink) 76%, var(--surface));
  --line: color-mix(in srgb, var(--ink) 12%, var(--surface));
  --edge: color-mix(in srgb, var(--ink) 20%, var(--surface));
  --hover: color-mix(in srgb, var(--ink) 5%, var(--surface));
  --soft: color-mix(in srgb, var(--ink) 8%, var(--surface));
  position: relative;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--ink);
  background: var(--paper);
  min-height: 100%;
  padding: 16px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
/* Fields fill the width of a row but keep their natural height in a column. An inherited variable follows
   the nearest container even through the wrappers of for and if blocks, which a ">" selector would miss. */
.wv-app, .wv-col, .wv-card, .wv-overlay-body { --wv-field-flex: 0 1 auto; --wv-badge-self: flex-start; }
.wv-header, .wv-row { --wv-field-flex: 1; --wv-badge-self: auto; }
.wv-app [hidden] { display: none; }
.wv-header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.wv-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wv-col { display: flex; flex-direction: column; gap: 8px; }
.wv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; align-items: start; }
.wv-card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 1px 2px rgba(34, 32, 43, 0.06); }
.wv-title { margin: 0; font-size: 1.2rem; font-weight: 700; letter-spacing: -0.01em; text-wrap: balance; }
.wv-text { margin: 0; font-size: 0.95rem; line-height: 1.45; overflow-wrap: anywhere; }
.wv-row > .wv-text { flex: 1 1 auto; }
.wv-image { max-width: 100%; object-fit: contain; }
.wv-image:not([src]) { min-width: 32px; min-height: 32px; box-sizing: border-box; border: 1px dashed var(--edge); border-radius: 6px; }
.wv-image:not(.is-missing, [src]) { visibility: hidden; }
.wv-badge { display: inline-flex; align-items: center; align-self: var(--wv-badge-self); padding: 2px 9px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; font-variant-numeric: tabular-nums; background: var(--soft); color: var(--dim); }
.wv-button { padding: 6px 12px; border: 1px solid var(--edge); border-radius: 8px; background: var(--surface); color: inherit; font: inherit; font-weight: 600; font-size: 0.88rem; font-variant-numeric: tabular-nums; cursor: pointer; transition: background 120ms, border-color 120ms; }
.wv-button:hover { background: var(--hover); border-color: color-mix(in srgb, var(--ink) 32%, var(--surface)); }
.wv-button:active { background: var(--soft); }
.wv-button:disabled { opacity: 0.45; cursor: not-allowed; }
.wv-input, .wv-textarea, .wv-select { padding: 7px 10px; border: 1px solid var(--edge); border-radius: 8px; font: inherit; font-size: 0.95rem; background: var(--surface); color: inherit; flex: var(--wv-field-flex); min-width: 120px; }
.wv-input::placeholder, .wv-textarea::placeholder { color: color-mix(in srgb, var(--ink) 62%, var(--surface)); }
.wv-app :is(.wv-button, .wv-input, .wv-textarea, .wv-select, .wv-checkbox, .wv-slider, .wv-overlay-close):focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.wv-checkbox { width: 18px; height: 18px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.wv-slider { accent-color: var(--accent); cursor: pointer; min-width: 120px; }
.wv-canvas { position: relative; min-height: 360px; flex: 1; border: 1px solid var(--line); border-radius: 12px; background: radial-gradient(var(--edge) 1px, transparent 1px) 0 0 / 18px 18px var(--surface); overflow: hidden; }
/* Top-level cards of a canvas: for and if blocks wrap them in <div>s without a class, so ">" would miss them */
.wv-canvas .wv-card:not(.wv-canvas [class] .wv-card) { position: absolute; width: 190px; cursor: grab; user-select: none; touch-action: none; }
.wv-cursor { position: absolute; top: 0; left: 0; pointer-events: none; z-index: 50; transition: translate 45ms linear; }
.wv-cursor-dot { display: block; width: 14px; height: 18px; clip-path: polygon(0 0, 100% 62%, 52% 66%, 27% 100%); }
.wv-cursor-label { position: absolute; top: 15px; left: 11px; padding: 2px 7px; border-radius: 3px 8px 8px 8px; color: #ffffff; font-size: 0.72rem; font-weight: 600; white-space: nowrap; }
.wv-viewport { position: relative; min-height: 280px; flex: 1; border: 1px solid var(--line); border-radius: 12px; background: radial-gradient(var(--edge) 1px, transparent 1px) calc(50% + var(--wv-grid-x)) calc(50% + var(--wv-grid-y)) / var(--wv-grid) var(--wv-grid) var(--surface); overflow: hidden; overflow: clip; touch-action: none; user-select: none; -webkit-user-select: none; cursor: grab; }
.wv-viewport :is(input, textarea) { user-select: text; -webkit-user-select: text; }
.wv-viewport.has-lasso { cursor: default; }
.wv-viewport.is-ready, .wv-viewport.is-ready * { cursor: grab; }
.wv-viewport.is-panning, .wv-viewport.is-panning * { cursor: grabbing; }
/* A point without any size at the center: what it holds is placed from there, then moved and zoomed all at once */
.wv-world { position: absolute; top: 50%; left: 50%; width: 0; height: 0; transform-origin: 0 0; }
.wv-world :is(.wv-card, .wv-text, .wv-image):not(.wv-world [class] *) { position: absolute; width: max-content; }
.wv-world .wv-image { max-width: none; }
.wv-canvas .wv-image:not(.wv-canvas [class] .wv-image) { position: absolute; touch-action: none; }
.wv-world .wv-card:not(.wv-world [class] *) { width: 190px; box-sizing: border-box; }
.wv-world .wv-cursor { scale: calc(1 / var(--wv-zoom)); transform-origin: 0 0; }
.wv-shape { position: absolute; top: 0; left: 0; box-sizing: border-box; transition: translate 0ms linear; }
.wv-shape.is-movable, .wv-world :is(.wv-card, .wv-image).is-movable { cursor: move; }
.wv-rect, .wv-ellipse { display: flex; align-items: center; justify-content: center; border: 0 solid transparent; background-color: color-mix(in srgb, var(--accent) 26%, var(--surface)); }
.wv-rect { border-radius: 6px; }
.wv-ellipse { border-radius: 50%; }
.wv-shape-label { max-width: 100%; max-height: 100%; box-sizing: border-box; padding: 4px 8px; overflow: hidden; font-size: 0.95rem; line-height: 1.3; text-align: center; overflow-wrap: anywhere; }
.wv-shape-label:empty { display: none; }
.wv-line, .wv-arrow { pointer-events: none; color: var(--dim); }
.wv-shape:not(.has-events), .wv-shape:not(.has-events) * { pointer-events: none; }
.wv-shape > svg, .wv-frame > svg { position: absolute; top: 0; left: 0; width: 1px; height: 1px; overflow: visible; fill: none; stroke-linecap: round; }
.wv-line-stroke { stroke: currentColor; stroke-width: var(--wv-thickness); }
.wv-line-head { fill: currentColor; }
/* A thin line is hard to point at: what reacts around it is at least 14 pixels wide on the screen */
.wv-line-reach { stroke: transparent; stroke-width: max(var(--wv-thickness), calc(14px / var(--wv-zoom))); pointer-events: stroke; }
/* What a frame shows keeps its size on the screen: the size it has on the board shrinks when the zoom grows */
.wv-frame { --wv-dot: calc(1px / var(--wv-zoom)); position: absolute; top: 0; left: 0; pointer-events: none; color: var(--accent); transition: translate 0ms linear; }
.wv-frame-line { stroke: currentColor; stroke-width: calc(2 * var(--wv-dot)); stroke-linejoin: round; }
.wv-frame-label { position: absolute; left: 0; bottom: 100%; padding: 1px 7px; border-radius: 5px 5px 5px 0; background: var(--accent); color: #ffffff; font-size: 0.72rem; font-weight: 600; white-space: nowrap; scale: calc(1 / var(--wv-zoom)); transform-origin: 0 100%; }
.wv-frame-label:empty { display: none; }
.wv-handle { position: absolute; pointer-events: auto; touch-action: none; }
.wv-handle:is(.is-n, .is-s) { left: 0; width: 100%; height: min(calc(10 * var(--wv-dot)), 20%); cursor: ns-resize; }
.wv-handle:is(.is-e, .is-w) { top: 0; height: 100%; width: min(calc(10 * var(--wv-dot)), 20%); cursor: ew-resize; }
.wv-handle.is-n { bottom: calc(100% - 2 * var(--wv-dot)); }
.wv-handle.is-s { top: calc(100% - 2 * var(--wv-dot)); }
.wv-handle.is-e { left: calc(100% - 2 * var(--wv-dot)); }
.wv-handle.is-w { right: calc(100% - 2 * var(--wv-dot)); }
.wv-handle:is(.is-nw, .is-ne, .is-sw, .is-se) { width: 10px; height: 10px; margin: -5px; border-radius: 3px; background: #ffffff; box-shadow: 0 0 0 2px currentColor; scale: calc(1 / var(--wv-zoom)); cursor: nwse-resize; }
.wv-handle:is(.is-ne, .is-sw) { cursor: nesw-resize; }
.wv-handle:is(.is-nw, .is-sw) { left: 0; }
.wv-handle:is(.is-ne, .is-se) { left: 100%; }
.wv-handle:is(.is-nw, .is-ne) { top: 0; }
.wv-handle:is(.is-sw, .is-se) { top: 100%; }
.wv-handle:is(.is-nw, .is-ne, .is-sw, .is-se)::after { content: ""; position: absolute; inset: -6px; }
@media (pointer: coarse) { .wv-handle:is(.is-nw, .is-ne, .is-sw, .is-se)::after { inset: -14px; } }
.wv-stage { position: relative; container-type: inline-size; width: 100%; max-width: calc((100dvh - 170px) * var(--wv-w) / var(--wv-h)); aspect-ratio: var(--wv-w) / var(--wv-h); margin: 0 auto; border-radius: 12px; background: radial-gradient(var(--edge) 1px, transparent 1px) 0 0 / 22px 22px var(--surface); box-shadow: inset 0 0 0 1px var(--line); overflow: hidden; touch-action: none; user-select: none; -webkit-user-select: none; }
.wv-sprite { --wv-unit: calc(100cqw / var(--wv-w)); position: absolute; top: 0; left: 0; width: calc(var(--wv-size) * var(--wv-unit)); aspect-ratio: 1; pointer-events: none; transform: translate(calc(var(--wv-x) * var(--wv-unit) - 50%), calc(var(--wv-y) * var(--wv-unit) - 50%)); transition: transform 0ms linear; will-change: transform; }
.wv-sprite > :first-child { position: absolute; inset: 0; }
.wv-sprite > .is-image { background: center / contain no-repeat; }
.wv-sprite > .is-circle { border-radius: 50%; }
.wv-sprite > .is-square { border-radius: 14%; }
.wv-sprite > .is-star { clip-path: polygon(50% 0, 62% 34%, 98% 35%, 69% 57%, 79% 91%, 50% 71%, 21% 91%, 31% 57%, 2% 35%, 38% 34%); }
.wv-sprite-label { position: absolute; top: calc(100% + 2px); left: 50%; transform: translateX(-50%); font-size: 0.72rem; font-weight: 600; white-space: nowrap; }
.wv-status-bar { display: inline-flex; align-items: center; gap: 6px; font-size: 0.78rem; font-weight: 600; padding: 2px 9px; border-radius: 999px; background: color-mix(in srgb, #1fa97c 14%, var(--surface)); color: color-mix(in srgb, #1fa97c 55%, var(--ink)); }
.wv-status-bar.is-offline { background: color-mix(in srgb, #e5484d 13%, var(--surface)); color: color-mix(in srgb, #e5484d 66%, var(--ink)); }
.wv-tag { --wv-tint: var(--wv-color, var(--dim)); display: inline-flex; align-items: center; align-self: var(--wv-badge-self); padding: 2px 9px; border-radius: 6px; font-size: 0.78rem; font-weight: 600; background: color-mix(in srgb, var(--wv-tint) 14%, var(--surface)); color: color-mix(in srgb, var(--wv-tint) 68%, var(--ink)); }
.wv-avatar { display: inline-flex; align-items: center; justify-content: center; align-self: var(--wv-badge-self); flex: none; width: 26px; height: 26px; border-radius: 999px; font-size: 0.72rem; font-weight: 700; background-color: var(--wv-color, #57516a); color: #ffffff; cursor: default; }
.wv-draggable { cursor: grab; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.wv-draggable :is(input, textarea) { user-select: text; -webkit-user-select: text; }
.wv-draggable.is-lifted { opacity: 0.35; cursor: grabbing; }
.wv-app .wv-drag-ghost { position: fixed; top: 0; left: 0; z-index: 1000; margin: 0; pointer-events: none; box-shadow: 0 14px 30px rgba(34, 32, 43, 0.24); }
.wv-drop-line { position: fixed; z-index: 1001; border-radius: 2px; background: var(--accent); pointer-events: none; }
.wv-dropzone { align-self: stretch; min-height: 84px; border-radius: 10px; }
.wv-dropzone.is-drop-target { background: color-mix(in srgb, var(--accent) 8%, transparent); box-shadow: 0 0 0 5px color-mix(in srgb, var(--accent) 8%, transparent); }
.wv-modal, .wv-drawer { padding: 0; border: 0; overflow: auto; background: var(--surface); color: inherit; outline: none; box-shadow: 0 20px 60px rgba(34, 32, 43, 0.3); }
.wv-modal { width: min(440px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); border-radius: 14px; animation: wv-modal-in 140ms ease-out; }
.wv-drawer { width: min(360px, calc(100vw - 44px)); max-width: none; height: 100dvh; max-height: none; margin: 0 0 0 auto; border-radius: 14px 0 0 14px; animation: wv-drawer-in 160ms ease-out; }
.wv-modal::backdrop, .wv-drawer::backdrop { background: rgba(34, 32, 43, 0.4); }
.wv-overlay-body { display: flex; flex-direction: column; gap: 14px; min-height: 100%; box-sizing: border-box; padding: 16px 20px 22px; }
.wv-overlay-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.wv-overlay-close { width: 34px; height: 34px; margin-right: -8px; border: 0; border-radius: 8px; background: transparent; color: var(--dim); font: inherit; cursor: pointer; }
.wv-overlay-close:hover { background: var(--hover); }
@keyframes wv-modal-in { from { opacity: 0; transform: translateY(8px); } }
@keyframes wv-drawer-in { from { opacity: 0; transform: translateX(32px); } }
@media (prefers-reduced-motion: reduce) { .wv-modal, .wv-drawer { animation: none; } }
`;

function injectStyles(id: string, text: string): void {
  if (typeof document === "undefined") return;
  let style = document.getElementById(id);
  if (!style) {
    style = document.createElement("style");
    style.id = id;
    document.head.appendChild(style);
  }
  if (style.textContent !== text) style.textContent = text;
}

export function injectDefaultStyles(): void {
  injectStyles(STYLE_ID, DEFAULT_CSS);
}

/** Adds the `style { ... }` blocks of the app, already checked by the compiler, after the default ones. */
export function injectAppStyles(css: string): void {
  injectStyles(`${STYLE_ID}-app`, css);
}

const TAG_MAP: Record<string, string> = {
  app: "div",
  header: "header",
  main: "main",
  section: "section",
  row: "div",
  col: "div",
  grid: "div",
  card: "div",
  canvas: "div",
  viewport: "div",
  title: "h2",
  text: "p",
  badge: "span",
  tag: "span",
  avatar: "span",
  image: "img",
  button: "button",
  input: "input",
  textarea: "textarea",
  checkbox: "input",
  slider: "input",
  select: "select",
  divider: "hr",
  spacer: "div",
  empty: "div"
};

export function createElement(tag: string): HTMLElement {
  const htmlTag = (Object.hasOwn(TAG_MAP, tag) && TAG_MAP[tag]) || "div";
  const el = document.createElement(htmlTag);
  el.className = `wv-${tag}`;
  if (tag === "checkbox" && el instanceof HTMLInputElement) {
    el.type = "checkbox";
  }
  if (tag === "slider" && el instanceof HTMLInputElement) {
    el.type = "range";
  }
  if (tag === "button" && el instanceof HTMLButtonElement) {
    el.type = "button";
  }
  return el;
}

export function createFragment(): DocumentFragment {
  return document.createDocumentFragment();
}

export function bindText(app: WeaveAppInstance, el: HTMLElement, getter: () => unknown): void {
  app.effect(() => {
    const next = String(getter() ?? "");
    if (el.textContent !== next) {
      el.textContent = next;
    }
  });
}

/** Shows an image of the program. Another name shows an empty frame, with this name when it is pointed at. */
export function bindImage(app: WeaveAppInstance, el: HTMLElement, getter: () => unknown): void {
  const image = el as HTMLImageElement;
  image.draggable = false; // The browser would drag it away, instead of the card that holds it
  image.alt = "";
  app.effect(() => {
    const name = getter();
    const source = app.imageOf(name);
    if (source === undefined) image.removeAttribute("src");
    else if (image.getAttribute("src") !== source) image.src = source;
    const isMissing = source === undefined && Boolean(name);
    image.classList.toggle("is-missing", isMissing);
    image.title = isMissing ? `There is no image '${String(name)}'` : "";
  });
}

export function bindValue(
  app: WeaveAppInstance,
  el: HTMLElement,
  getter: () => unknown,
  setter: (val: string) => void
): void {
  const input = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const eventName = el.tagName === "SELECT" ? "change" : "input";
  input.addEventListener(eventName, () => setter(input.value));
  app.effect(() => {
    const next = String(getter() ?? "");
    if (input.value !== next) {
      input.value = next;
    }
  });
}

export function bindNumber(
  app: WeaveAppInstance,
  el: HTMLElement,
  getter: () => unknown,
  setter: (val: number) => void
): void {
  const input = el as HTMLInputElement;
  input.addEventListener("input", () => setter(Number(input.value)));
  app.effect(() => {
    const next = String(Number(getter() ?? 0));
    if (input.value !== next) {
      input.value = next;
    }
  });
}

export function bindCheckbox(
  app: WeaveAppInstance,
  el: HTMLElement,
  getter: () => boolean,
  setter: (val: boolean) => void
): void {
  const input = el as HTMLInputElement;
  input.addEventListener("change", () => setter(input.checked));
  app.effect(() => {
    const next = Boolean(getter());
    if (input.checked !== next) {
      input.checked = next;
    }
  });
}

export function bindOptions(
  app: WeaveAppInstance,
  el: HTMLElement,
  getter: () => unknown
): void {
  const select = el as HTMLSelectElement;
  let prevKey = "";
  app.effect(() => {
    const raw = getter();
    const list = Array.isArray(raw) ? raw.map((v) => String(v)) : [];
    const key = list.join("\u0000");
    if (key === prevKey) return;
    prevKey = key;
    const prevValue = select.value;
    select.replaceChildren(
      ...list.map((opt) => {
        const optionEl = document.createElement("option");
        optionEl.value = opt;
        optionEl.textContent = opt;
        return optionEl;
      })
    );
    if (list.includes(prevValue)) {
      select.value = prevValue;
    }
  });
}

/**
 * Properties `bindProp` may write. An attribute such as `onclick` or `srcdoc` would run its value as code.
 * Keep in sync with `ALLOWED_NAMED_ARGS` in `@weave/compiler` (checked by `security.test.ts`).
 */
export const SAFE_PROPS: ReadonlySet<string> = new Set([
  "placeholder",
  "options",
  "min",
  "max",
  "step",
  "x",
  "y",
  "color",
  "label",
  "title",
  "disabled",
  "readonly",
  "hidden",
  "maxlength",
  "rows",
  "cols",
  "role"
]);

/** HTML attributes that apply as soon as they are present: even `disabled="false"` disables an element. */
const BOOLEAN_PROPS: ReadonlySet<string> = new Set(["disabled", "readonly", "hidden"]);

/**
 * Sets the classes of `class:`, separated by spaces. A false condition gives none: `class: isOpen && "open"`.
 * They may come from shared data, so anything else than letters, digits, `-` and `_` is replaced. Their prefix
 * keeps them apart from the internal `wv-` classes.
 */
export function bindClass(app: WeaveAppInstance, el: HTMLElement, getter: () => unknown): void {
  let current: string[] = [];
  app.effect(() => {
    const value = getter();
    const names = value === false ? [] : String(value ?? "").split(/\s+/).filter(Boolean);
    const next = names.map((name) => `c-${name.replace(/[^\w-]/g, "-")}`);
    if (next.join(" ") === current.join(" ")) return;
    el.classList.remove(...current);
    el.classList.add(...next);
    current = next;
  });
}

export function bindProp(
  app: WeaveAppInstance,
  el: HTMLElement,
  prop: string,
  getter: () => unknown
): void {
  if (!SAFE_PROPS.has(prop)) {
    throw new Error(`Property '${prop}' is not allowed on a UI component.`);
  }
  app.effect(() => {
    const val = getter();
    if (BOOLEAN_PROPS.has(prop)) {
      el.toggleAttribute(prop, Boolean(val));
    } else if (prop === "x" && typeof val === "number") {
      el.style.left = `${Math.round(val)}px`;
    } else if (prop === "y" && typeof val === "number") {
      el.style.top = `${Math.round(val)}px`;
    } else if (prop === "color" && typeof val === "string") {
      if (/\bwv-(tag|avatar)\b/.test(el.className)) el.style.setProperty("--wv-color", val);
      else el.style.borderTop = `4px solid ${val}`;
    } else if (prop === "label" && /\bwv-image\b/.test(el.className)) {
      el.setAttribute("alt", String(val ?? ""));
    } else if (val !== undefined && val !== null) {
      el.setAttribute(prop, String(val));
    }
  });
}

/** What a `.wv` event handler receives: plain values only. */
interface EventPayload {
  x: number;
  y: number;
  /** How far a drag has gone since the last time. */
  dx?: number;
  dy?: number;
  /** For a click: whether Shift was held. */
  shift?: boolean;
}

/** Clicks already handled by a component. */
const handledClicks = new WeakSet<object>();

/**
 * A click on a button, or in a field, of a card must not count as a click on the card itself.
 * Returns false when the event belongs to a component inside `el`.
 */
function claimsClick(el: HTMLElement, raw: Event): boolean {
  const field = (raw.target as Element | null)?.closest?.("input, textarea, select");
  if (handledClicks.has(raw) || (field && field !== el)) return false;
  handledClicks.add(raw);
  return true;
}

/**
 * Subscribes a `.wv` event handler. The handler only receives coordinates, never the DOM event:
 * `event.view` and `event.target` would give `.wv` code access to the whole page.
 * Inside a `viewport`, they are positions on its board, whatever the zoom.
 */
export function onEvent(
  app: WeaveAppInstance,
  el: HTMLElement,
  event: string,
  run: (payload: EventPayload) => void
): void {
  const handler = reporting(app, (payload: EventPayload, gesture?: object) => app.asOneStep(() => run(payload), gesture));
  if (el.classList?.contains("wv-shape")) el.classList.add("has-events");
  if (event === "tick") {
    onTick(app, reporting(app, run as unknown as (dt: number) => void));
    return;
  }

  if (event === "enter") {
    el.addEventListener("keydown", (raw) => {
      if ((raw as KeyboardEvent).key === "Enter") {
        raw.preventDefault();
        handler({ x: 0, y: 0 });
      }
    });
    return;
  }

  if (event === "move") {
    const follow = (raw: Event): void => {
      const pe = raw as PointerEvent;
      const onBoard = boardPoint(el, pe.clientX, pe.clientY);
      if (onBoard) return handler(onBoard);
      const rect = el.getBoundingClientRect();
      const scale = unitsPerPixel(el, rect.width);
      handler({ x: (pe.clientX - rect.left) * scale, y: (pe.clientY - rect.top) * scale });
    };
    el.addEventListener("pointermove", follow);
    // A finger that touches a stage has not moved yet, but already shows where to go
    if (el.classList?.contains("wv-stage")) el.addEventListener("pointerdown", follow);
    return;
  }

  if (event === "drag") {
    el.classList?.add("is-movable");
    followPresses(el, (press) => {
      const gesture = {}; // However long it lasts, a drag is undone at once
      const place = (pe: PointerEvent) => boardPoint(el, pe.clientX, pe.clientY) ?? { x: pe.clientX, y: pe.clientY };
      const rect = el.getBoundingClientRect();
      const corner = boardPoint(el, rect.left, rect.top) ?? { x: rect.left, y: rect.top };
      let last = place(press);
      const offset = { x: last.x - corner.x, y: last.y - corner.y };
      return (pe) => {
        const now = place(pe);
        const moved = { dx: now.x - last.x, dy: now.y - last.y };
        const at = { x: now.x - offset.x, y: now.y - offset.y };
        if (!boardPoint(el, 0, 0)) {
          // offsetParent, not parentElement: the wrapper added by mountList has no box of its own
          const origin = el.offsetParent;
          if (!origin) return;
          const originRect = origin.getBoundingClientRect();
          at.x = Math.max(0, at.x - originRect.left - origin.clientLeft);
          at.y = Math.max(0, at.y - originRect.top - origin.clientTop);
        }
        last = now;
        handler({ ...at, ...moved }, gesture);
      };
    });
    return;
  }

  el.addEventListener(event, (raw) => {
    if (!claimsClick(el, raw)) return;
    const me = raw as MouseEvent;
    const onBoard = typeof me.clientX === "number" ? boardPoint(el, me.clientX, me.clientY) : undefined;
    const shift = Boolean(me.shiftKey);
    if (onBoard) return handler({ ...onBoard, shift });
    const rect = el.getBoundingClientRect();
    const scale = unitsPerPixel(el, rect.width);
    handler({
      x: typeof me.clientX === "number" ? (me.clientX - rect.left) * scale : 0,
      y: typeof me.clientY === "number" ? (me.clientY - rect.top) * scale : 0,
      shift
    });
  });
}

/**
 * Keyed list reconciliation indexed by stable `$id` or `id`, or by the value of an item that is a text or a number:
 * preserves existing DOM subtrees (and keyboard input focus) across remote updates,
 * and disposes child reactive effects automatically when an item is removed.
 */
export function mountList<T>(
  app: WeaveAppInstance,
  parent: Node,
  getItems: () => T[],
  renderItem: (item: T) => DocumentFragment
): void {
  const anchor = document.createComment("wv-list");
  parent.appendChild(anchor);

  const mounted = new Map<string, { wrapper: HTMLElement; box: { current: T }; dispose: () => void }>();

  app.effect(() => {
    const items = getItems();
    const nextKeys = new Set<string>();
    const orderedWrappers: HTMLElement[] = [];
    /** How many times each simple value was seen. */
    const seen = new Map<unknown, number>();
    const keyOfValue = (value: unknown): string => {
      const times = seen.get(value) ?? 0;
      seen.set(value, times + 1);
      return `${typeof value} ${times} ${String(value)}`;
    };

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const key =
        item && typeof item === "object" && "$id" in item
          ? String((item as { $id: unknown }).$id)
          : item && typeof item === "object" && "id" in item
            ? String((item as { id: unknown }).id)
            : item && typeof item === "object"
              ? String(i)
              : keyOfValue(item);

      nextKeys.add(key);
      let entry = mounted.get(key);
      if (!entry) {
        const box = { current: item };
        const proxyItem =
          item && typeof item === "object"
            ? (new Proxy(
                {},
                {
                  get(_, prop) {
                    return (box.current as Record<PropertyKey, unknown>)[prop];
                  },
                  has(_, prop) {
                    return prop in (box.current as object);
                  },
                  ownKeys() {
                    return Reflect.ownKeys(box.current as object);
                  },
                  getOwnPropertyDescriptor(_, prop) {
                    return Reflect.getOwnPropertyDescriptor(box.current as object, prop);
                  }
                }
              ) as T)
            : item;

        const wrapper = document.createElement("div");
        wrapper.style.display = "contents";
        const dispose = app.createScope(() => {
          wrapper.appendChild(renderItem(proxyItem));
        });
        entry = { wrapper, box, dispose };
        mounted.set(key, entry);
      } else {
        entry.box.current = item;
      }
      orderedWrappers.push(entry.wrapper);
    }

    for (const [key, entry] of mounted.entries()) {
      if (!nextKeys.has(key)) {
        entry.dispose();
        entry.wrapper.remove();
        mounted.delete(key);
      }
    }

    const host = anchor.parentNode;
    if (!host) return;
    const focused = document.activeElement;
    let cursor: Node = anchor;
    for (const wrapper of orderedWrappers) {
      if (wrapper.previousSibling !== cursor) {
        host.insertBefore(wrapper, cursor.nextSibling);
      }
      cursor = wrapper;
    }
    // Moving a node in the DOM drops its focus: give it back to someone typing in an item that moved
    if (focused instanceof HTMLElement && focused !== document.activeElement && host.contains(focused)) {
      focused.focus({ preventScroll: true });
    }
  });
}

export function mountIf(
  app: WeaveAppInstance,
  parent: Node,
  cond: () => boolean,
  renderThen: () => DocumentFragment,
  renderElse?: () => DocumentFragment
): void {
  const anchor = document.createComment("wv-if");
  parent.appendChild(anchor);
  let current: HTMLElement | null = null;
  let currentDispose: (() => void) | null = null;
  let lastState: boolean | null = null;

  app.effect(() => {
    const next = cond();
    if (next === lastState) return;
    lastState = next;
    currentDispose?.();
    currentDispose = null;
    current?.remove();
    current = null;

    const renderer = next ? renderThen : renderElse;
    if (renderer && anchor.parentNode) {
      const wrapper = document.createElement("div");
      wrapper.style.display = "contents";
      currentDispose = app.createScope(() => {
        wrapper.appendChild(renderer());
      });
      anchor.parentNode.insertBefore(wrapper, anchor.nextSibling);
      current = wrapper;
    }
  });
}

export function mountCursor(
  app: WeaveAppInstance,
  parent: Node,
  getCursor: () => { x: number; y: number; color: string; label: string }
): void {
  const el = document.createElement("div");
  el.className = "wv-cursor";
  const dot = document.createElement("span");
  dot.className = "wv-cursor-dot";
  const label = document.createElement("span");
  label.className = "wv-cursor-label";
  el.append(dot, label);
  parent.appendChild(el);

  app.effect(() => {
    const c = getCursor();
    el.hidden = !c.x && !c.y; // Still at its initial position: this peer has not moved yet
    // Not `transform`: in a viewport, the cursor is scaled on its own to keep its size
    el.style.translate = `${Math.round(c.x ?? 0)}px ${Math.round(c.y ?? 0)}px`;
    // backgroundColor, not background: a `url(...)` color would send data to another site
    dot.style.backgroundColor = c.color || "#6366f1";
    label.style.backgroundColor = c.color || "#6366f1";
    label.textContent = c.label || "";
  });
}

export function mountStatusBar(app: WeaveAppInstance, parent: Node): void {
  const el = document.createElement("span");
  el.className = "wv-status-bar";
  parent.appendChild(el);

  app.effect(() => {
    const online = app.network.online;
    const { pendingOps: pending, otherVersion } = app.network;
    el.className = online ? "wv-status-bar" : "wv-status-bar is-offline";
    el.textContent = online
      ? `● Online (${app.peers.count + 1})`
      : `○ Offline (${pending} op${pending === 1 ? "" : "s"} pending)`;
    if (otherVersion) el.textContent += " · another version is open";
    el.title = otherVersion ? "Someone here has another version of this app. Reload the page to get the latest one." : "";
  });
}
