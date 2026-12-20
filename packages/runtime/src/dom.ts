import type { WeaveAppInstance } from "./types.js";

const STYLE_ID = "weave-default-styles";

const DEFAULT_CSS = `
.wv-app {
  position: relative;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #0f172a;
  background: #f8fafc;
  min-height: 100%;
  padding: 16px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
/* Fields fill the width of a row but keep their natural height in a column. An inherited variable follows
   the nearest container even through the wrappers of for and if blocks, which a ">" selector would miss. */
.wv-app, .wv-col, .wv-card { --wv-field-flex: 0 1 auto; }
.wv-header, .wv-row { --wv-field-flex: 1; }
.wv-app [hidden] { display: none; }
.wv-header { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding-bottom: 10px; border-bottom: 1px solid #e2e8f0; }
.wv-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wv-col { display: flex; flex-direction: column; gap: 8px; }
.wv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.wv-card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05); }
.wv-title { margin: 0; font-size: 1.15rem; font-weight: 700; }
.wv-text { margin: 0; font-size: 0.95rem; line-height: 1.4; }
.wv-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; background: #e0e7ff; color: #3730a3; }
.wv-button { padding: 6px 12px; border: 1px solid #cbd5e1; border-radius: 8px; background: #ffffff; color: #0f172a; font-weight: 600; cursor: pointer; font-size: 0.88rem; }
.wv-button:hover { background: #f1f5f9; }
.wv-input, .wv-textarea, .wv-select { padding: 7px 10px; border: 1px solid #cbd5e1; border-radius: 8px; font: inherit; background: #ffffff; color: #0f172a; flex: var(--wv-field-flex); min-width: 120px; }
.wv-slider { accent-color: #6366f1; cursor: pointer; min-width: 120px; }
.wv-canvas { position: relative; min-height: 360px; flex: 1; border: 1px dashed #cbd5e1; border-radius: 12px; background: radial-gradient(#cbd5e1 1px, transparent 1px) 0 0 / 18px 18px #ffffff; overflow: hidden; }
/* Top-level cards of a canvas: for and if blocks wrap them in <div>s without a class, so ">" would miss them */
.wv-canvas .wv-card:not(.wv-canvas [class] .wv-card) { position: absolute; width: 190px; cursor: grab; user-select: none; }
.wv-cursor { position: absolute; top: 0; left: 0; pointer-events: none; z-index: 50; transition: transform 45ms linear; display: flex; align-items: center; gap: 4px; }
.wv-cursor-dot { width: 10px; height: 10px; border-radius: 999px; border: 2px solid #ffffff; box-shadow: 0 1px 4px rgba(0,0,0,0.25); }
.wv-cursor-label { padding: 2px 6px; border-radius: 6px; color: #ffffff; font-size: 0.72rem; font-weight: 600; white-space: nowrap; }
.wv-status-bar { display: inline-flex; align-items: center; gap: 6px; font-size: 0.78rem; padding: 3px 9px; border-radius: 999px; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
.wv-status-bar.is-offline { background: #fef2f2; color: #991b1b; border-color: #fecaca; }
`;

export function injectDefaultStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = DEFAULT_CSS;
  document.head.appendChild(style);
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
  title: "h2",
  text: "p",
  badge: "span",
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
      el.style.borderTop = `4px solid ${val}`;
    } else if (val !== undefined && val !== null) {
      el.setAttribute(prop, String(val));
    }
  });
}

/**
 * Subscribes a `.wv` event handler. The handler only receives coordinates, never the DOM event:
 * `event.view` and `event.target` would give `.wv` code access to the whole page.
 */
export function onEvent(
  el: HTMLElement,
  event: string,
  handler: (payload: { x: number; y: number }) => void
): void {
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
    el.addEventListener("pointermove", (raw) => {
      const pe = raw as PointerEvent;
      const rect = el.getBoundingClientRect();
      handler({ x: pe.clientX - rect.left, y: pe.clientY - rect.top });
    });
    return;
  }

  if (event === "drag") {
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    el.addEventListener("pointerdown", (raw) => {
      const target = raw.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "BUTTON" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      const pe = raw as PointerEvent;
      dragging = true;
      const rect = el.getBoundingClientRect();
      offsetX = pe.clientX - rect.left;
      offsetY = pe.clientY - rect.top;
      el.setPointerCapture?.(pe.pointerId);
    });

    el.addEventListener("pointermove", (raw) => {
      if (!dragging) return;
      const pe = raw as PointerEvent;
      // offsetParent, not parentElement: the wrapper added by mountList has no box of its own
      const origin = el.offsetParent;
      if (!origin) return;
      const originRect = origin.getBoundingClientRect();
      handler({
        x: Math.max(0, pe.clientX - originRect.left - origin.clientLeft - offsetX),
        y: Math.max(0, pe.clientY - originRect.top - origin.clientTop - offsetY)
      });
    });

    const stop = () => {
      dragging = false;
    };
    el.addEventListener("pointerup", stop);
    el.addEventListener("pointercancel", stop);
    return;
  }

  el.addEventListener(event, (raw) => {
    const me = raw as MouseEvent;
    const rect = el.getBoundingClientRect();
    handler({
      x: typeof me.clientX === "number" ? me.clientX - rect.left : 0,
      y: typeof me.clientY === "number" ? me.clientY - rect.top : 0
    });
  });
}

/**
 * Keyed list reconciliation indexed by stable `$id` or `id`:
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

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const key =
        item && typeof item === "object" && "$id" in item
          ? String((item as { $id: unknown }).$id)
          : item && typeof item === "object" && "id" in item
            ? String((item as { id: unknown }).id)
            : String(i);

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
    el.style.transform = `translate(${Math.round(c.x ?? 0)}px, ${Math.round(c.y ?? 0)}px)`;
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
    const pending = app.network.pendingOps;
    el.className = online ? "wv-status-bar" : "wv-status-bar is-offline";
    el.textContent = online
      ? `● Online (${app.peers.count + 1})`
      : `○ Offline (${pending} op${pending === 1 ? "" : "s"} pending)`;
  });
}
