import { describe, expect, it } from "vitest";
import { compile, NAMED_KEYS, readShortcut } from "@weave/compiler";
import { KEY_NAMES, shortcutsOf, type KeyPress } from "../src/index.js";

const press = (key: string, code = "", held: Partial<KeyPress> = {}): string[] =>
  shortcutsOf({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...held });
const problem = (text: string): string => {
  const shortcut = readShortcut(text);
  return "problem" in shortcut ? `${shortcut.problem} ${shortcut.hint}` : `ok ${shortcut.name}`;
};

describe("the keys of a press", () => {
  it("are the ones that the compiler knows", () => {
    expect(Object.values(KEY_NAMES)).toEqual(NAMED_KEYS);
    for (const [key, name] of Object.entries(KEY_NAMES)) {
      expect(press(key)).toEqual([name]);
      expect(readShortcut(name)).toEqual({ name });
    }
  });

  it("follow what is printed on the keyboard, not the place of the key", () => {
    expect(press("a", "KeyQ")).toEqual(["A"]); // French
    expect(press("z", "KeyY")).toEqual(["Z"]); // German
    expect(press("R", "KeyR")).toEqual(["R"]); // with Caps Lock
    expect(press("R", "KeyR", { shiftKey: true })).toEqual(["Shift+R"]);
    expect(press("к", "KeyR")).toEqual(["К", "R"]); // Russian: no Latin letter to follow
    expect(press("é", "Digit2")).toEqual(["É", "2"]);
  });

  it("give a sign or a digit however it is typed", () => {
    expect(press("+", "Equal", { shiftKey: true })).toEqual(["+"]); // American
    expect(press("+", "NumpadAdd")).toEqual(["+"]);
    expect(press("1", "Digit1", { shiftKey: true })).toEqual(["1"]); // French, with Shift
    expect(press("&", "Digit1")).toEqual(["&", "1"]); // French, without
    const altGr = { ctrlKey: true, altKey: true, getModifierState: (name: string) => name === "AltGraph" };
    expect(press("@", "Digit0", altGr)).toEqual(["@", "0"]);
  });

  it("take Ctrl and Cmd as the same one, and leave Alt to the browser", () => {
    expect(press("d", "KeyD", { ctrlKey: true })).toEqual(["Mod+D"]);
    expect(press("D", "KeyD", { metaKey: true, shiftKey: true })).toEqual(["Mod+Shift+D"]);
    expect(press("Enter", "Enter", { ctrlKey: true })).toEqual(["Mod+Enter"]);
    expect(press("d", "KeyD", { altKey: true })).toEqual([]);
    expect([press("Shift"), press("F5"), press("Dead"), press("Unidentified")]).toEqual([[], [], [], []]);
  });
});

describe("the name of a shortcut", () => {
  it("can be written in several ways, which mean the same", () => {
    expect(["r", "R", "Mod+d", "Shift+Mod+D", "Mod+Shift+d", "+", "?", "É", "Mod+Enter"].map(problem)).toEqual(
      ["R", "R", "Mod+D", "Mod+Shift+D", "Mod+Shift+D", "+", "?", "É", "Mod+Enter"].map((name) => `ok ${name}`)
    );
  });

  it("must be a key that exists", () => {
    expect(problem("Esc")).toBe("There is no key 'Esc'. Did you mean 'Escape'?");
    expect(problem("Delet")).toBe("There is no key 'Delet'. Did you mean 'Delete'?");
    expect(problem("ArrowLeft")).toContain("Did you mean 'Left'?");
    expect(problem("F5")).toContain("Use a letter, a digit, a sign, or one of these: Enter, ");
    expect(problem("Ctrl+D")).toBe("Unknown key 'Ctrl' in 'Ctrl+D'. Write 'Mod': it is Ctrl, or Cmd on a Mac.");
    expect(problem("Alt+D")).toContain("Only 'Mod'");
    expect([problem(""), problem("Mod+")].every((text) => text.startsWith("The name of a key is missing."))).toBe(true);
  });

  it("leaves to the browser, and to the keyboard, what is theirs", () => {
    for (const name of ["Mod+C", "Mod+V", "Mod+W", "Mod+Shift+T", "Mod+R", "Mod+F", "Mod+Shift+I", "Mod+1", "Mod++", "Mod+-"]) {
      expect(problem(name), name).toMatch(/^The browser needs/);
    }
    for (const name of ["Mod+Z", "Shift+Mod+Z", "Mod+Y"]) expect(problem(name), name).toContain("already undoes or redoes");
    expect(problem("Tab")).toContain("cannot be taken");
    expect(problem("Shift+?")).toContain("Write '?' without 'Shift'");
  });
});

describe("on key", () => {
  const errors = (hooks: string) =>
    compile(`local n = 0\nview ${hooks} { text(n) }`).diagnostics.map(({ code, message }) => `${code} ${message}`);

  it("gives its keys to the runtime, written in a single way", () => {
    const { diagnostics, code } = compile('local n = 0\nview on key("delete") -> n = 1 { text(n) }');
    expect([diagnostics.length, code]).toEqual([1, ""]);
    const good = compile('local n = 0\nview\n  on key("Delete", "Shift+Mod+d") -> n += 1\n  on key("r") -> { n = 0 }\n{ text(n) }');
    expect(good.diagnostics).toEqual([]);
    expect(good.code).toContain('rt.onKey(app, ["Delete","Mod+Shift+D"], () => {');
    expect(good.code).toContain('rt.onKey(app, ["R"], () => {');
  });

  it("refuses two handlers for a key, and one without any", () => {
    const used = (name: string) => `E008 '${name}' is already used by another 'on key'.`;
    expect(errors('on key("R") -> n = 1 on key("O", "r") -> n = 2')).toEqual([used("R")]);
    expect(errors('on key("Mod+Shift+D", "Shift+Mod+D") -> n = 1')).toEqual([used("Mod+Shift+D")]);
    expect(errors("on key -> n = 1")).toEqual(["E008 'on key' needs the name of a key."]);
    expect(errors("on key(e) -> n = 1")).toContain("E008 'on key' needs the name of a key.");
    expect(compile('local n = 0 view { button("A", on key("R"): n = 1) text(n) }').diagnostics.map((d) => d.message)).toEqual([
      "'on key' belongs on the view: view on key(\"Delete\") -> ... { ... }."
    ]);
  });
});
