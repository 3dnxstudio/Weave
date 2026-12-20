import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, formatDiagnostic } from "../src/index.js";

const EXAMPLES_DIR = resolve(process.cwd(), "examples");

describe("@weave/compiler — Reference examples", () => {
  it("compiles examples/ideas.wv and infers exact CRDT schema (votes -> pn-counter)", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "ideas.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    expect(result.schema).toEqual({
      shared: {
        title: { kind: "lww", initial: "Product Brainstorm" },
        notes: {
          kind: "or-list",
          item: {
            kind: "crdt-map",
            fields: {
              text: { kind: "lww", initial: "" },
              votes: { kind: "pn-counter", initial: 0 },
              author: { kind: "lww", initial: "" }
            }
          }
        }
      },
      local: {
        draft: "",
        filter: ""
      },
      presence: {
        cursor: { x: 0, y: 0 }
      }
    });

    expect(result.code).toContain('app.addItemField("notes", $note.$id, "votes", 1)');
    expect(result.code).toContain('app.setPresence("cursor"');
    expect(result.code).toContain('app.removeShared("notes", $note)');
  });

  it("compiles examples/groceries.wv and infers qty -> pn-counter (initial = 1)", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "groceries.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.schema.shared.items).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          name: { kind: "lww", initial: "" },
          qty: { kind: "pn-counter", initial: 1 },
          done: { kind: "lww", initial: false }
        }
      }
    });
  });

  it("compiles examples/stickies.wv with canvas, dblclick, and drag handlers", () => {
    const source = readFileSync(resolve(EXAMPLES_DIR, "stickies.wv"), "utf8");
    const result = compile(source);

    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.schema.shared.stickies).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          x: { kind: "lww", initial: "" },
          y: { kind: "lww", initial: "" },
          text: { kind: "lww", initial: "New note" },
          color: { kind: "lww", initial: "" }
        }
      }
    });
    expect(result.code).toContain('"dblclick"');
    expect(result.code).toContain('"drag"');
  });

  it("compiles slider and select components with proper binding order", () => {
    const source = `
app "Controls"
shared volume = 50
shared priority = "Medium"
view {
  slider(bind: volume, min: 0, max: 100, step: 5)
  select(bind: priority, options: ["Low", "Medium", "High"])
}
`;
    const result = compile(source);
    expect(result.ok, result.diagnostics.map((d) => formatDiagnostic(source, d)).join("\n")).toBe(true);
    expect(result.code).toContain("rt.bindNumber(");
    expect(result.code).toContain("rt.bindOptions(");
    // bindOptions must be emitted before bindValue so initial selection succeeds
    expect(result.code.indexOf("rt.bindOptions(")).toBeLessThan(result.code.indexOf("rt.bindValue("));
  });
});

describe("@weave/compiler — Static rules and diagnostics (E001–E006, W001–W003)", () => {
  it("E001: forbids mutating a peer from `peers`", () => {
    const source = `
app "Test E001"
presence cursor = { x: 0, y: 0 }
view {
  for p in peers {
    button("Mutate", on click: p.cursor.x = 0)
  }
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E001")).toBe(true);
    const formatted = formatDiagnostic(source, result.diagnostics[0]!, "hack.wv");
    expect(formatted).toContain("Error [E001]");
    expect(formatted).toContain("hack.wv:");
  });

  it("E002: detects conflicting CRDT inference (= mixed with +=) and accepts @lww/@counter", () => {
    const conflictSource = `
app "Test E002"
shared score = 0
action inc() { score += 1 }
action reset() { score = 0 }
view { text("\${score}") }
`;
    const bad = compile(conflictSource);
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics.some((d) => d.code === "E002")).toBe(true);

    const explicitLww = conflictSource.replace("shared score = 0", "shared score @lww = 0");
    const ok = compile(explicitLww);
    expect(ok.ok).toBe(true);
    expect(ok.schema.shared.score).toEqual({ kind: "lww", initial: 0 });
  });

  it("E003: forbids direct state mutations inside view", () => {
    const source = `
app "Test E003"
shared count = 0
view {
  count += 1
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E003")).toBe(true);
  });

  it("E004: detects unknown variables", () => {
    const source = `
app "Test E004"
view {
  text(missingVar)
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E004")).toBe(true);
  });

  it("E005: forbids non-deterministic calls inside computed", () => {
    const source = `
app "Test E005"
computed dice = random()
view {
  text("\${dice}")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.code === "E005")).toBe(true);
  });

  it.each([
    ["nested field of a shared object", `shared s = { pos: { x: 0 } }`, `s.pos.x = 1`],
    ["field of a shared scalar", `shared s = null`, `s.x = 1`],
    ["whole list element", `shared s = []`, `s[0] = 1`],
    ["reordered list", `shared s = []`, `s = s.sort()`],
    ["reordered list through computed", `shared s = []\ncomputed r = s.reverse()`, `s = r`],
    ["+= on a list", `shared s = []`, `s += 1`],
    ["computed value", `shared s = 0\ncomputed r = s + 1`, `r = 1`],
    ["call result", `shared s = []`, `s.slice(0).x = 1`],
    ["write on a filtered copy", `shared s = []`, `s.filter(i -> i.ok).push({ ok: true })`],
    ["write on a computed copy", `shared s = []\ncomputed r = s.filter(i -> i.ok)`, `r.move(r[0], 0)`],
    ["move without index", `shared s = []`, `s.move(s[0])`],
    ["push without item", `shared s = []`, `s.push()`]
  ])("E006: rejects an assignment that cannot be synced (%s)", (_label, decls, stmt) => {
    const result = compile(`${decls}\naction go() { ${stmt} }\nview { text("\${s}") }`);
    expect(result.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["E006"]);
  });

  it("E006: rejects mutating a parameter that is not always an item of one shared list", () => {
    const source = (call: string) => `
shared a = []
shared b = []
action up(item) { item.v += 1 }
action add() { a.push({ v: 0 })
  b.push({ v: 0 }) }
view {
  for x in a { button("a", on click: up(x)) }
  for y in b { button("b", on click: ${call}) }
}
`;
    const codes = (src: string) => compile(src).diagnostics.map((d) => d.code);
    expect(codes(source("b.remove(y)"))).toEqual([]);
    expect(codes(source("up(y)"))).toEqual(["E006"]);
    expect(codes(source("up(3)"))).toEqual(["E006"]);
  });

  describe("parameter of an action the view does not use yet", () => {
    const diagnose = (actions: string, button: string) => {
      const result = compile(`
shared cards = []
action add() { cards.push({ votes: 0, title: "" }) }
${actions}
view {
  button("add", on click: add)
  for c in cards { button("x", on click: ${button}) }
}
`);
      return { ok: result.ok, codes: result.diagnostics.map((d) => d.code) };
    };
    const up = `action up(card) { card.votes += 1 }`;

    it("W003: compiles, with one warning per parameter", () => {
      expect(diagnose(up, "cards.remove(c)")).toEqual({ ok: true, codes: ["W003"] });
      expect(diagnose(`action edit(card) { card.votes += 1\n card.title = "a" }`, "cards.remove(c)")).toEqual({
        ok: true,
        codes: ["W003"]
      });
    });

    it("W003: also applies to an action only called by unused ones", () => {
      expect(diagnose(`${up}\naction twice(card) { up(card)\n up(card) }`, "cards.remove(c)")).toEqual({
        ok: true,
        codes: ["W003"]
      });
    });

    it("disappears once the view calls the action, directly or not", () => {
      expect(diagnose(up, "up(c)")).toEqual({ ok: true, codes: [] });
      expect(diagnose(`${up}\naction twice(card) { up(card)\n up(card) }`, "twice(c)")).toEqual({
        ok: true,
        codes: []
      });
    });

    it("E006: still rejects a call without argument", () => {
      expect(diagnose(up, "up()")).toEqual({ ok: false, codes: ["E006"] });
      expect(diagnose(up, "up")).toEqual({ ok: false, codes: ["E006"] });
    });

    it("E006: still rejects what no call site could make valid", () => {
      expect(diagnose(`action up(card) { card = 1 }`, "cards.remove(c)").codes).toEqual(["E006"]);
      expect(diagnose(`action up(card) { card.a.b = 1 }`, "cards.remove(c)").codes).toEqual(["E006"]);
      expect(diagnose(`${up}\naction bad() { up(3) }`, "cards.remove(c)").codes).toEqual(["E006"]);
    });
  });

  describe("move and batch", () => {
    const source = (body: string) => `
shared cards = []
action add() { cards.push({ col: "todo", votes: 0 }) }
action send(card, col) { ${body} }
view {
  button("add", on click: add)
  for c in cards { button(c.col, on click: send(c, "done")) }
}
`;

    it("compiles both, and infers fields written inside a batch", () => {
      const result = compile(source(`batch { card.col = col; card.votes += 1; if col == "done" { cards.move(card, 0) } }`));
      expect(result.diagnostics).toEqual([]);
      expect(result.schema.shared.cards).toEqual({
        kind: "or-list",
        item: {
          kind: "crdt-map",
          fields: { col: { kind: "lww", initial: "todo" }, votes: { kind: "pn-counter", initial: 0 } }
        }
      });
      expect(result.code).toContain("app.batch(() => {");
      expect(result.code).toContain(`app.moveShared("cards", $card, 0)`);
    });

    it("applies every rule inside a batch", () => {
      const codes = (body: string) => compile(source(body)).diagnostics.map((d) => d.code);
      expect(codes(`batch { card.col.x = 1 }`)).toEqual(["E006"]);
      expect(codes(`batch { peers = 1 }`)).toEqual(["E001"]);
      expect(codes(`batch { card.constructor = 1 }`)).toContain("E007");
      expect(codes(`batch { batch { nope = 1 } }`)).toEqual(["E004"]);
    });

    it("leaves 'batch' and 'move' usable as names", () => {
      const result = compile(`
local batch = 0
action move(n) { batch = n }
view { button("\${batch}", on click: move(batch + 1)) }
`);
      expect(result.diagnostics).toEqual([]);
    });
  });

  it("E004: detects writes to undeclared fields of a shared object", () => {
    const result = compile(`shared s = { theme: "a" }\naction go() { s.thme = "b" }\nview { text(s.theme) }`);
    expect(result.diagnostics.map((d) => d.code)).toEqual(["E004"]);
  });

  it("E002: detects mixed operators on a shared object field", () => {
    const result = compile(
      `shared s = { n: 0 }\naction inc() { s.n += 1 }\naction reset() { s = { n: 0 } }\nview { text(s.n) }`
    );
    expect(result.diagnostics.map((d) => d.code)).toEqual(["E002"]);
  });

  it("W001: warns when a shared variable is never read", () => {
    const source = `
app "Test W001"
shared ghost = 0
view {
  text("Hello")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "W001" && d.severity === "warning")).toBe(true);
  });

  it("W002: warns when a shared variable is mutated inside on move (60 Hz)", () => {
    const source = `
app "Test W002"
shared pos = { x: 0, y: 0 }
view on move(e) -> pos = { x: e.x, y: e.y } {
  text("\${pos.x}")
}
`;
    const result = compile(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "W002" && d.severity === "warning")).toBe(true);
  });
});
