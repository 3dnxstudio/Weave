import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_NAMED_ARGS, compile, isForbiddenName } from "@weave/compiler";
import * as rt from "@weave/runtime";
import { loadProgram } from "../src/sandbox/program.js";
import { TEMPLATES } from "../src/templates.js";

/** Error codes reported for a program that must not produce any code. */
function rejectedWith(source: string): string[] {
  const result = compile(source);
  expect(result.ok, source).toBe(false);
  expect(result.code).toBe("");
  return result.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
}

/** Compiles and mounts `source` headless, as a shared link does. */
function load(source: string) {
  const compiled = compile(source);
  expect(compiled.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return loadProgram(compiled.code).mount(null, { nodeId: "alice" });
}

describe("`.wv` programs cannot run arbitrary JavaScript", () => {
  it.each([
    ["member chain", `view { text("".constructor.constructor("return typeof process")()) }`],
    ["literal index", `view { text(""["constructor"]["constructor"]("return 1")()) }`],
    ["interpolation", `view { text("\${"".constructor}") }`],
    ["lambda", `computed c = [1].map(n -> n.constructor)\nview { text(c) }`],
    ["lambda callee", `computed c = (n -> n).constructor("return 1")\nview { text(c) }`],
    ["array and object values", `computed c = [{ a: "".constructor }]\nview { text(c) }`],
    ["operators", `computed c = !(1 + -"".constructor)\nview { text(c) }`],
    ["call argument", `action f() { "".concat("".constructor) }`],
    ["index expression", `computed c = [1]["".constructor]\nview { text(c) }`],
    ["state initial value", `local a = "".constructor`],
    ["prototype", `computed c = (n -> n).prototype\nview { text(c) }`],
    ["__proto__", `local a = {}\nview { text(a.__proto__) }`],
    ["__defineGetter__", `local a = {}\naction f() { a.__defineGetter__("x", n -> n) }`],
    ["statement in nested if", `action f() { if true { if false {} else { "".constructor } } }`],
    ["for iterable", `view { for a in "".constructor { text("x") } }`],
    ["view if condition", `view { if "".constructor { text("x") } else { text("y") } }`],
    ["view else branch", `view { if true { text("x") } else { text("".constructor) } }`],
    ["nested child", `view { row { col { text("".constructor) } } }`],
    ["element handler", `view { button("x", on click: "".constructor) }`],
    ["view hook", `view on move(e) -> e.constructor { text("x") }`],
    ["bind target", `local a = {}\nview { input(bind: a.constructor) }`],
    ["local field write", `local a = {}\naction f() { a.__proto__ = 1 }`],
    ["shared item field write", `shared l = [{ a: 1 }]\nview { for i in l { button("x", on click: i.constructor = 1) } }`],
    ["drop handler", `shared l = [{ a: 1 }]\nview { col(on drop(i, n): i.constructor) { for i in l { card(draggable: i) } } }`],
    ["overlay content", `local o = true\nview { modal(open: o, on close: o = false) { text("".constructor) } }`],
    ["object key", `local a = { __proto__: 1 }`],
    ["pushed object key", `shared l = []\naction f() { l.push({ constructor: 1 }) }\nview { text(l.count) }`],
    ["state name", `local __proto__ = 1`],
    ["computed name", `computed constructor = 1`],
    ["action name", `action __proto__() {}`]
  ])("rejects forbidden names: %s", (_label, source) => {
    expect(rejectedWith(source)).toContain("E007");
  });

  it.each(["onclick", "onClick", "ONCLICK", "onpointermove", "style", "srcdoc", "src", "href", "formaction", "id"])(
    "rejects the argument '%s:'",
    (name) => {
      expect(rejectedWith(`view { text("x", ${name}: "alert(1)") }`)).toEqual(["E008"]);
    }
  );

  it("rejects forbidden arguments on built-in components too", () => {
    expect(rejectedWith(`view { status_bar(onclick: "x") }`)).toEqual(["E008"]);
    expect(rejectedWith(`view { cursor(x: 1, y: 1, onclick: "x") }`)).toEqual(["E008"]);
  });

  it("points at the refused name and suggests an event handler for on* arguments", () => {
    const [name] = compile(`view {\n  text("".constructor)\n}`).diagnostics;
    expect(name).toMatchObject({ code: "E007", span: { line: 2 } });
    const [arg] = compile(`view { text("x", onclick: "y") }`).diagnostics;
    expect(arg?.hint).toContain("on click");
  });

  it.each([
    ["concatenated", `"constr" + "uctor"`],
    ["interpolated", `"\${"constr"}uctor"`],
    ["array converted to text", `["constr" + "uctor"]`],
    ["object with its own toString", `{ toString: n -> "constr" + "uctor" }`],
    ["__proto__", `"__pro" + "to__"`]
  ])("refuses computed keys at runtime: %s", (_label, keyExpr) => {
    const { computeds, destroy } = load(`computed c = ""[${keyExpr}]\nview { text(c) }`);
    expect(() => computeds.c!()).toThrow(/not allowed/);
    destroy();
  });

  it("converts a computed key only once, so it cannot change after the check", () => {
    let reads = 0;
    const shifty = { toString: () => (reads++ === 0 ? "length" : "constructor") };
    expect(rt.key(shifty)).toBe("length");
    expect(reads).toBe(1);
  });

  it("refuses forbidden keys on computed writes", () => {
    const { app, actions, destroy } = load(
      `local a = { x: 1 }\naction f(k) { a[k] = 2 }\naction g(k) { a[k].y = 2 }\nview { text(a.x) }`
    );
    actions.f!("x");
    expect(app.getLocal("a")).toEqual({ x: 2 });
    for (const k of ["__proto__", "constructor", "prototype"]) {
      expect(() => actions.f!(k)).toThrow(/not allowed/);
      expect(() => actions.g!(k)).toThrow(/not allowed/);
    }
    destroy();
  });

  it("keeps .wv names apart from generated variables, globals and reserved words", () => {
    const { code } = compile(
      `local a = [1]\nview { for col_4 in a { if true { col { text("\${col_4}") } } } }`
    );
    expect(code).toContain("const col_4 = rt.createElement");
    expect(code).toContain("($col_4) =>");
    expect(code).toContain("${$col_4}");

    const { actions, app, destroy } = load(
      `local out = ""\naction f(rt, actions, await) { out = [rt, actions, await][0] }\nview { text(out) }`
    );
    actions.f!("ok", 1, 2);
    expect(app.getLocal("out")).toBe("ok");
    destroy();
  });

  it.each(["eval", "window", "globalThis", "Function", "document", "rt", "actions", "_ev"])(
    "does not resolve the JavaScript name '%s'",
    (name) => {
      expect(rejectedWith(`view { button("x", on click: ${name}) }`)).toEqual(["E004"]);
    }
  );

  it("keeps a called lambda apart from its arguments", () => {
    const { computeds, destroy } = load(`computed c = (n -> n + 1)(2)\nview { text(c) }`);
    expect(computeds.c!()).toBe(3);
    destroy();
  });
});

describe("runtime guards behind the compiler", () => {
  it("applies the same rules as the compiler", () => {
    const compilerProps = Array.from(ALLOWED_NAMED_ARGS).filter(
      (name) => !["bind", "class", "draggable", "open"].includes(name) // Compiled to dedicated calls, never to attributes
    );
    expect(Array.from(rt.SAFE_PROPS).sort()).toEqual(compilerProps.sort());
    for (const name of ["constructor", "prototype", "__proto__", "__defineGetter__", "__x", "name", "_x", "toString"]) {
      expect(rt.isForbiddenKey(name), name).toBe(isForbiddenName(name));
    }
  });

  it("bindProp refuses attributes outside the allowlist", () => {
    const written: string[] = [];
    const el = { style: {}, setAttribute: (name: string) => written.push(name) } as unknown as HTMLElement;
    const app = { effect: (fn: () => void) => fn() } as unknown as rt.WeaveAppInstance;
    rt.bindProp(app, el, "max", () => 10);
    for (const prop of ["onclick", "ONCLICK", "style", "srcdoc", "draggable", "open"]) {
      expect(() => rt.bindProp(app, el, prop, () => "alert(1)"), prop).toThrow(/not allowed/);
    }
    expect(written).toEqual(["max"]);
  });

  it("bindClass only writes classes of its own, whatever the data contains", () => {
    const classes = new Set(["wv-card"]);
    const classList = {
      add: (...names: string[]) => names.forEach((name) => classes.add(name)),
      remove: (...names: string[]) => names.forEach((name) => classes.delete(name))
    };
    let value: unknown;
    let refresh = (): void => {};
    const app = { effect: (fn: () => void) => (refresh = fn)() } as unknown as rt.WeaveAppInstance;
    rt.bindClass(app, { classList } as unknown as HTMLElement, () => value);
    const seen = [false, null, "late", "late wv-button", 'a"b <c>', true && "x", false].map((next) => {
      value = next;
      refresh();
      return [...classes].join(" ");
    });
    expect(seen).toEqual([
      "wv-card",
      "wv-card",
      "wv-card c-late",
      "wv-card c-late c-wv-button",
      "wv-card c-a-b c--c-",
      "wv-card c-x",
      "wv-card"
    ]);
  });

  it.each(["click", "enter", "move", "drag"])("'on %s' handlers never receive the DOM event", (event) => {
    const listeners = new Map<string, (raw: unknown) => void>();
    const rect = { left: 0, top: 0 };
    const el = {
      addEventListener: (name: string, fn: (raw: unknown) => void) => listeners.set(name, fn),
      getBoundingClientRect: () => rect,
      offsetParent: { getBoundingClientRect: () => rect, clientLeft: 0, clientTop: 0 }
    } as unknown as HTMLElement;
    const app = { asOneStep: (fn: () => void) => fn() } as rt.WeaveAppInstance;
    const payloads: object[] = [];
    rt.onEvent(app, el, event, (payload) => payloads.push(payload));

    const raw = { key: "Enter", clientX: 3, clientY: 4, target: null, view: {}, preventDefault() {}, stopImmediatePropagation() {} };
    for (const [i, name] of ["pointerdown", "pointermove", "keydown", "click"].entries()) {
      listeners.get(name)?.({ ...raw, clientX: 3 + i * 20 });
    }
    expect(payloads).toHaveLength(1);
    const extra = event === "drag" ? ["dx", "dy"] : event === "click" ? ["shift"] : [];
    expect(Object.keys(payloads[0]!).sort()).toEqual([...extra, "x", "y"]);
    for (const value of Object.values(payloads[0]!)) expect(["number", "boolean"]).toContain(typeof value);
  });
});

describe("legitimate programs are unaffected", () => {
  const examplesDir = resolve(process.cwd(), "examples");
  const programs: Array<[string, string]> = [
    ...readdirSync(examplesDir)
      .filter((file) => file.endsWith(".wv"))
      .map((file): [string, string] => [file, readFileSync(resolve(examplesDir, file), "utf8")]),
    ...TEMPLATES.filter((tpl) => tpl.id !== "diagnostics").map((tpl): [string, string] => [tpl.label, tpl.source])
  ];

  it.each(programs)("%s compiles and mounts", (_name, source) => {
    load(source).destroy();
  });

  it("computed access still reads arrays and objects, and calls methods on their receiver", () => {
    const { computeds, destroy } = load(
      `local a = { x: [10, 20] }\nlocal f = "x"\nlocal m = "indexOf"\n` +
        `computed c = a[f][1]\ncomputed i = a.x[m](20)\nview { text(c + i) }`
    );
    expect(computeds.c!()).toBe(20);
    expect(computeds.i!()).toBe(1);
    destroy();
  });
});
