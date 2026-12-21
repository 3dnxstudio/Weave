import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const problems = (source: string): string[] => compile(source).diagnostics.map(({ code, message }) => `${code} ${message}`);
const inAction = (body: string, rest = ""): string => `
shared stars = [{ x: 0, votes: 0, shown: true }]
shared total = 0
presence at = { x: 0, y: 0 }
presence score = 0
local near = null
${rest}
action go(dt) { ${body} }
view { button("Go", on click: go(1)) text("\${stars.count} \${total} \${near}") }`;

describe("let and for in actions", () => {
  it("follow the items of shared lists, as everywhere else", () => {
    const { diagnostics, schema, code } = compile(
      inAction(`
        let speed = 2 * dt
        for star in stars.filter(s -> s.shown) {
          let gap = star.x - at.x
          if gap < speed { star.votes += 1; star.shown = false }
        }
        let first = stars.find(s -> !s.shown)
        if first { first.x = speed }`)
    );
    expect(diagnostics).toEqual([]);
    expect(schema.shared.stars).toMatchObject({
      item: { fields: { x: { kind: "lww" }, votes: { kind: "pn-counter" }, shown: { kind: "lww" } } }
    });
    expect(code).toContain("const $speed = (2 * $dt);");
    expect(code).toContain("for (const $star of ");
    expect(code).toContain('app.setItemField("stars", $first.$id, "x", $speed);');
  });

  it("follow peers, which stay read-only", () => {
    expect(problems(inAction("for p in peers { total += p.score }"))).toEqual([]);
    expect(problems(inAction("for p in peers { p.at = 1 }"))[0]).toMatch(/^E001 /);
    expect(problems(inAction("let first = peers.find(p -> p.id == 1) near = first.name"))).toEqual([]);
  });

  it("E004: end with their block, and cannot hide another one", () => {
    expect(problems(inAction("if true { let a = 1 } total += a"))).toEqual(["E004 Unknown variable or symbol 'a'."]);
    expect(problems(inAction("total += a let a = 1"))).toEqual(["E004 Unknown variable or symbol 'a'."]);
    for (const body of ["let a = 1 let a = 2", "let dt = dt", "for dt in stars { }", "let a = 1 if true { let a = a }"]) {
      expect(problems(inAction(body)), body).toEqual([expect.stringMatching(/^E004 '(a|dt)' is already declared here/)]);
    }
  });

  it("E006: cannot be assigned again", () => {
    expect(problems(inAction("let a = 1 a = 2"))[0]).toMatch(/^E006 /);
  });

  it("E007: cannot reach JavaScript either", () => {
    expect(problems(inAction(`let a = "".constructor`))[0]).toMatch(/^E007 /);
    expect(problems(inAction(`for a in "".constructor { }`))[0]).toMatch(/^E007 /);
    expect(problems(inAction(`for a in stars { near = a.constructor }`))[0]).toMatch(/^E007 /);
  });

  it("leaves 'let' usable as a name", () => {
    expect(problems("local let = 1\nview { button(\"x\", on click: let = 2) text(let) }")).toEqual([]);
  });
});

describe("what games need", () => {
  it("gives the loop, the keys, the functions and the sounds of the runtime", () => {
    const { diagnostics, code } = compile(`
presence at = { x: 0, y: 0 }
action step(dt) {
  at = { x: clamp(at.x + keys.x * dt, 0, 600), y: random(0, 400) }
  if keys.space && distance(at, { x: 1, y: 2 }) < round(2.4) { sound("pickup") }
}
view on tick(dt) -> step(dt) {
  stage(w: 600, h: 400, class: "arena", on move(e): at = { x: e.x, y: e.y }) {
    sprite(x: at.x, y: at.y, size: 20, color: me.color, shape: "star", label: me.name)
    sprite(x: 1, y: 1, class: "star")
  }
  if me.isHost { text("Host") }
}`);
    expect(diagnostics).toEqual([]);
    for (const part of ['rt.onEvent(app, shell, "tick"', "rt.trackKeys(app);", "rt.clamp(", "rt.random(0, 400)", "rt.distance(", "rt.round(2.4)", 'rt.playSound("pickup");', "rt.bindStage(app, stage_1, () => ({ w: 600, h: 400 }));", "rt.mountSprite(app, stage_1,", "rt.bindClass(app, rt.mountSprite(app, stage_1,"]) {
      expect(code).toContain(part);
    }
    expect(compile("view { text(1) }").code).not.toContain("trackKeys");
  });

  it.each([
    ["E001", 'view { button("x", on click: keys = 1) }'],
    ["E001", 'view { button("x", on click: keys.left = true) }'],
    ["E003", 'view { text(sound("pickup")) }'],
    ["E003", 'view { button("x", on click: sound("a", "b")) }'],
    ["E004", "view { text(random) }"],
    ["E005", "computed a = random(0, 1)\nview { text(a) }"],
    ["E008", "view { text(random(1)) }"],
    ["E008", 'view { button("x", on click: sound("siren")) }'],
    ["E008", "view { stage(w: 1, h: 1, on tick(dt): 1) }"],
    ["E008", "view on tick(a, b) -> 1 { text(1) }"],
    ["E008", 'view { text("x", w: 1) }'],
    ["E008", "view { stage(size: 1) }"],
    ["E008", "view { sprite(x: 1, y: 1, rows: 2) }"],
    ["E008", "view { sprite(x: 1, y: 1) { text(1) } }"]
  ])("%s: refuses %s", (code, source) => {
    expect(compile(source).diagnostics.map((d) => d.code)).toContain(code);
  });

  it("leaves these names to the programs that already use them", () => {
    const { diagnostics, code } = compile(`
shared keys = []
action random(a) { keys.push(a) }
action distance() { sound() }
action sound() { random(1) }
view { button("x", on click: distance) button("y", on click: sound) text(keys.count) }`);
    expect(diagnostics).toEqual([]);
    expect(code).not.toMatch(/rt\.(random|distance|playSound|trackKeys)/);
  });
});
