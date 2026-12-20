import { describe, expect, it } from "vitest";
import { closestName } from "../src/components.js";
import { COMPONENTS, compile } from "../src/index.js";

const problems = (source: string): string[] => compile(source).diagnostics.map(({ code, message }) => `${code} ${message}`);
const errors = (source: string): string[] => problems(source).filter((text) => text.startsWith("E"));
const hints = (source: string): Array<string | undefined> => compile(source).diagnostics.map((d) => d.hint);

describe("a board", () => {
  const state = "shared shapes = [{ x: 0, y: 0 }] local camera = { x: 0, y: 0, zoom: 1 }";

  it("shows its content on the layer that moves with the camera", () => {
    const { diagnostics, code } = compile(`${state}
view {
  viewport(bind: camera, class: "wide", on click(e): shapes.push({ x: e.x, y: e.y })) {
    for s in shapes {
      rect(x: s.x, y: s.y, w: 80, h: 40, border: "red", label: "A", class: "soft", on drag(e): { s.x = e.x; s.y = e.y })
    }
    arrow(x1: 0, y1: 0, x2: 10, y2: 20)
  }
}`);
    expect(diagnostics).toEqual([]);
    for (const part of [
      "const world_2 = rt.mountViewport(app, viewport_1, () =>",
      'rt.bindClass(app, viewport_1, () => "wide");',
      'rt.onEvent(app, viewport_1, "click", (',
      "rt.mountList(app, world_2,",
      '"rect", () => ({ x: ',
      'border: "red", label: "A" }));',
      ', "drag", (',
      'rt.mountShape(app, world_2, "arrow", () => ({ x1: 0, y1: 0, x2: 10, y2: 20 }));'
    ]) {
      expect(code).toContain(part);
    }
    expect(code).not.toContain("bindValue(app, viewport_1");
  });

  it("keeps its camera for itself when the program does not need it", () => {
    const { ok, code } = compile('view { viewport { rect(x: 1, y: 1, w: 2, h: 2) } }');
    expect(ok).toBe(true);
    expect(code).toContain("rt.mountViewport(app, viewport_1);");
  });

  it("has a camera that others can follow, but not move", () => {
    expect(errors("presence camera = { x: 0, y: 0, zoom: 1 } view { viewport(bind: camera) { text(1) } }")).toEqual([]);
    const shared = "E008 The view of a 'viewport' cannot be shared: everyone would move it at the same time.";
    expect(errors("shared camera = { x: 0, y: 0, zoom: 1 } view { viewport(bind: camera) { text(1) } }")).toEqual([shared]);
    expect(errors(`${state} view { for s in shapes { viewport(bind: s.x) { text(1) } } }`)).toEqual([shared]);
  });

  it("says what each of its components accepts", () => {
    expect(errors("view { line(x: 1) }")).toEqual([
      "E008 'line' only accepts 'x1:', 'y1:', 'x2:', 'y2:', 'color:', 'thickness:', 'opacity:', 'class:', 'on click', 'on dblclick' and 'on drag'."
    ]);
    for (const view of ['rect("Hello")', "rect(onclick: 1)", "ellipse(on move(e): 1)", "viewport(x: 1) { text(1) }", "viewport(on drag(e): 1) { text(1) }"]) {
      expect(errors(`view { ${view} }`), view).toHaveLength(1);
    }
    expect(errors("view { rect(x: 1) { text(1) } }")).toEqual(["E008 'rect' does not accept a block."]);
  });
});

describe("an unknown component", () => {
  it("is an error, with the closest name", () => {
    expect(problems('view { buton("Add") }')).toEqual(["E004 Unknown component 'buton'."]);
    expect(hints('view { buton("Add") }')).toEqual(["Did you mean 'button'?"]);
    expect(hints('view { Button("Add") }')).toEqual(["Did you mean 'button'?"]);
    expect(hints("component TaskCard(a) { text(a) } view { TaskCard(1) TaskCrad(1) }")).toEqual(["Did you mean 'TaskCard'?"]);
    expect(hints('view { footer { text(1) } }')[0]).toMatch(/^Use a built-in component/);
  });

  it("is not added to a syntax error, where any word may look like one", () => {
    const found = problems('view { button("A", class: 1 == 1 ? "a" : "b", on click: undo()) }');
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter((text) => !text.startsWith("E000"))).toEqual([]);
  });

  it("only suggests a typing mistake, not another word", () => {
    const closest = (name: string) => closestName(name, COMPONENTS);
    expect(["crad", "txt", "chekbox", "rectt", "Colum"].map(closest)).toEqual(["card", "text", "checkbox", "rect", undefined]);
    expect(["paint", "footer", "x", "video"].map(closest)).toEqual([undefined, undefined, undefined, undefined]);
  });
});
