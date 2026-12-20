import { closestName } from "./components.js";

/** Keys that have a name in `on key("...")`. Keep in sync with `KEY_NAMES` in `@weave/runtime` (checked by `keys.test.ts`). */
export const NAMED_KEYS: readonly string[] = [
  "Enter",
  "Escape",
  "Delete",
  "Backspace",
  "Space",
  "Up",
  "Down",
  "Left",
  "Right",
  "Home",
  "End",
  "PageUp",
  "PageDown"
];

/** Names used elsewhere for the same keys. */
const OTHER_NAMES: Readonly<Record<string, string>> = {
  esc: "Escape",
  del: "Delete",
  suppr: "Delete",
  return: "Enter",
  " ": "Space",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right"
};

/** With `Mod`: copy, cut, paste, open, close, quit, reload, print, search, and the address bar. */
const BROWSER_LETTERS = "CXVTNWQRPFL";
/** With `Mod` and `Shift`: the tools of the browser. */
const BROWSER_TOOLS = "IJ";
const UNDO_KEYS: ReadonlySet<string> = new Set(["Mod+Z", "Mod+Shift+Z", "Mod+Y"]);

export type Shortcut = { name: string } | { problem: string; hint: string };

/** Reads the text of `on key("Mod+D")`, and gives it a single way to be written. */
export function readShortcut(text: string): Shortcut {
  const isPlus = text === "+" || text.endsWith("++");
  const modifiers = isPlus ? text.slice(0, -2).split("+").filter(Boolean) : text.split("+").slice(0, -1);
  const written = isPlus ? "+" : text.split("+").at(-1)!;

  for (const modifier of modifiers) {
    if (modifier === "Mod" || modifier === "Shift") continue;
    return {
      problem: `Unknown key '${modifier}' in '${text}'.`,
      hint: /^(ctrl|control|cmd|command|meta|mod)$/i.test(modifier)
        ? "Write 'Mod': it is Ctrl, or Cmd on a Mac."
        : "Only 'Mod' (Ctrl, or Cmd on a Mac) and 'Shift' can be held with another key."
    };
  }
  const [hasMod, hasShift] = [modifiers.includes("Mod"), modifiers.includes("Shift")];
  const isLetter = /^\p{L}$/u.test(written);
  const isSymbol = /^[^\s\p{L}]$/u.test(written);

  if (written === "Tab") {
    return { problem: "'Tab' cannot be taken.", hint: "It goes from one field to the next, for those who do not use a mouse." };
  }
  if (!isLetter && !isSymbol && !NAMED_KEYS.includes(written)) {
    const known = OTHER_NAMES[written.toLowerCase()] ?? closestName(written, NAMED_KEYS);
    return {
      problem: written ? `There is no key '${written}'.` : "The name of a key is missing.",
      hint: known ? `Did you mean '${known}'?` : `Use a letter, a digit, a sign, or one of these: ${NAMED_KEYS.join(", ")}.`
    };
  }
  if (isSymbol && hasShift) {
    return {
      problem: `'${text}' depends on the keyboard.`,
      hint: `Write '${written}' without 'Shift': it is held or not, from one country to another.`
    };
  }

  const key = isLetter ? written.toUpperCase() : written;
  const name = `${hasMod ? "Mod+" : ""}${hasShift ? "Shift+" : ""}${key}`;
  if (UNDO_KEYS.has(name)) {
    return {
      problem: `'${name}' already undoes or redoes.`,
      hint: "An app that uses undo() or redo() has these shortcuts: Mod+Z, Mod+Shift+Z and Mod+Y."
    };
  }
  const isTaken = isLetter ? BROWSER_LETTERS.includes(key) || (hasShift && BROWSER_TOOLS.includes(key)) : /^[\d+=-]$/.test(key);
  if (hasMod && isTaken) {
    return {
      problem: `The browser needs '${name}'.`,
      hint: "It copies, pastes, searches, zooms, prints, reloads, or handles tabs. Choose another key."
    };
  }
  return { name };
}
