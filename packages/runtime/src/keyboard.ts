import { reporting } from "./errors.js";
import type { WeaveAppInstance } from "./types.js";

/** Names given by a browser to the keys of `on key("...")`. */
export const KEY_NAMES: Readonly<Record<string, string>> = {
  Enter: "Enter",
  Escape: "Escape",
  Delete: "Delete",
  Backspace: "Backspace",
  " ": "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown"
};

/** Keys that move a slider. */
const SLIDER_KEYS = /(?:Up|Down|Left|Right|Home|End)$/;

export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** Absent from some browsers. */
  getModifierState?: (name: string) => boolean;
}

/**
 * Shortcuts that a press stands for, such as `"Mod+D"`. Letters and signs are the ones printed on the keyboard.
 * There may be several: on a French keyboard, the key of `1` types `&` without Shift.
 */
export function shortcutsOf(event: KeyPress): string[] {
  // With AltGr, which some systems send as Ctrl and Alt, the key types a sign like any other
  const isAltGr = event.getModifierState?.("AltGraph") ?? false;
  if (event.altKey && !isAltGr) return [];
  const mod = !isAltGr && (event.ctrlKey || event.metaKey) ? "Mod+" : "";
  const shift = event.shiftKey ? "Shift+" : "";

  const named = Object.hasOwn(KEY_NAMES, event.key) ? KEY_NAMES[event.key] : undefined;
  if (named) return [mod + shift + named];
  if ([...event.key].length !== 1) return [];

  const names: string[] = [];
  const isLetter = /^\p{L}$/u.test(event.key);
  names.push(mod + (isLetter ? shift : "") + event.key.toUpperCase());
  const digit = event.code.match(/^(?:Digit|Numpad)(\d)$/)?.[1];
  if (digit && digit !== event.key) names.push(mod + digit);
  // Keyboards without Latin letters, such as a Russian one: by its place, as nothing else can tell
  const place = event.code.match(/^Key([A-Z])$/)?.[1];
  if (place && isLetter && !/^\p{Script=Latin}$/u.test(event.key)) names.push(mod + shift + place);
  return names;
}

/** True when what has the focus needs this key for itself. */
function isNeededBy(target: EventTarget | null, names: readonly string[]): boolean {
  if (!(target instanceof Element)) return false;
  const is = (pattern: RegExp): boolean => names.some((name) => pattern.test(name));
  if (target.matches("input[type=range]")) return is(SLIDER_KEYS);
  if (target.matches("input[type=checkbox]")) return is(/Space$/);
  if (target.matches("button")) return is(/(?:Enter|Space)$/);
  return target.matches("input, textarea, select") || (target as HTMLElement).isContentEditable;
}

/** Subscribes `on key("Delete", "Backspace") -> ...` on the view. `names` come from the compiler. */
export function onKey(app: WeaveAppInstance, names: readonly string[], run: () => void): void {
  const act = reporting(app, () => app.asOneStep(run));
  const listen = (event: KeyboardEvent): void => {
    const pressed = shortcutsOf(event);
    if (event.isComposing || !pressed.some((name) => names.includes(name)) || isNeededBy(event.target, pressed)) return;
    if (document.querySelector("dialog[open]")) return; // A modal or a drawer: what is behind does not react
    event.preventDefault();
    // Held, an arrow goes on. Anything else happens once
    if (!event.repeat || event.key.startsWith("Arrow")) act();
  };
  addEventListener("keydown", listen);
  app.onDispose(() => removeEventListener("keydown", listen));
}
