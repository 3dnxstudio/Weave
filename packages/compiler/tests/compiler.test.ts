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
          text: { kind: "rga-text", initial: "" },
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

describe("me", () => {
  const using = (view: string) => compile(`view { ${view} }`);

  it("has a name that the program can change, and nothing else", () => {
    const { ok, code } = using(`input(bind: me.name) button("x", on click: me.name = "Ana") button("y", on click: me.name += "!")`);
    expect(ok).toBe(true);
    expect(code).toContain("app.setName(val);");
    expect(code).toContain('app.setName("Ana");');
    expect(code).toContain('app.setName(app.me.name + ("!"));');
    for (const wrong of ["me.user", "me.id", "me.name.x", "me"]) {
      const [problem] = using(`button("x", on click: ${wrong} = "y")`).diagnostics;
      expect(problem, wrong).toMatchObject({ code: "E001", hint: expect.stringContaining("Only 'me.name' can be changed") });
    }
  });

  it("can be compared with who did something", () => {
    const program = `shared votes = []
computed mine = votes.filter(v -> v.user == me.user)
view { text(mine.count) for p in peers { text(p.user) } button("Vote", on click: votes.push({ user: me.user })) }`;
    expect(compile(program).diagnostics).toEqual([]);
  });
});

describe("@weave/compiler — Static rules and diagnostics (E001–E006, W001–W004)", () => {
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
      expect(diagnose(up, "up()")).toEqual({ ok: false, codes: ["E006", "E008"] });
      expect(diagnose(up, "up")).toEqual({ ok: false, codes: ["E006", "E008"] });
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

  describe("undo and redo", () => {
    const view = (code: string) => `
shared likes = 0
view { button("Like", on click: likes += 1) text(likes) ${code} }
`;

    it("are instructions, with or without parentheses, and also give the keyboard shortcuts", () => {
      const { code, diagnostics } = compile(`
shared likes = 0
action back() { if likes > 0 { undo() } }
view { button("Like", on click: likes += 1) button("Undo", on click: back) button("Redo", on click: { redo }) }
`);
      expect(diagnostics).toEqual([]);
      expect(code).toContain("app.undo();");
      expect(code).toContain("app.redo();");
      expect(code).toContain("rt.bindUndoKeys(app);");
      expect(compile(view("")).code).not.toContain("bindUndoKeys");
    });

    it("E003: are refused wherever they would not be a user action", () => {
      const codes = (source: string) => compile(source).diagnostics.map((d) => d.code);
      for (const misuse of ["text(undo())", "if undo() { text(1) }", 'button("x", on click: likes = undo())', 'button("x", on click: undo(2))']) {
        expect(codes(view(misuse)), misuse).toContain("E003");
      }
      expect(codes(`${view("text(last)")}\ncomputed last = redo()`)).toContain("E003");
    });

    it("leave these names to the programs that already use them", () => {
      const { code, diagnostics } = compile(`
shared likes = 0
action undo() { likes = 0 }
view { button("Reset", on click: undo()) button("Again", on click: undo) text(likes) }
`);
      expect(diagnostics).toEqual([]);
      expect(code.match(/actions\.undo\(\);/g)).toHaveLength(2);
      expect(code).not.toContain("app.undo");
    });
  });

  describe("drag and drop", () => {
    const source = (zone: string, card: string, extra = "") => `
shared cards = []
shared others = []
action add() { cards.push({ col: "a", votes: 0 })
  others.push({ col: "a", votes: 0 }) }
action send(card, index) { card.col = "b"
  cards.move(card, index) }
view {
  button("add", on click: add)
  col(${zone}) { for c in cards.filter(x -> x.votes > 0) { card(${card}) { text(c.col) } } }
  ${extra}
  for o in others { text(o.col) }
}
`;
    const codes = (src: string) => compile(src).diagnostics.map((d) => d.code);

    it("knows which list a dropped item comes from, even in an action", () => {
      const result = compile(source("on drop(c, i): send(c, i)", "draggable: c"));
      expect(result.diagnostics).toEqual([]);
      expect(result.code).toMatch(/rt\.bindDraggable\(app, card_\d+, "cards", \(\) => \$c\)/);
      expect(result.code).toMatch(/rt\.onDrop\(app, col_\d+, \(\$c, \$i\) => \{/);
      const direct = compile(source("on drop(c): c.votes += 1", "draggable: c"));
      expect(direct.diagnostics.map((d) => d.code)).toEqual(["W003"]); // `send` is not used any more
      expect(direct.schema.shared.cards).toMatchObject({ item: { fields: { votes: { kind: "pn-counter" } } } });
    });

    it("E006: refuses to write to a dropped item that may come from two lists", () => {
      const twoLists = source("on drop(c, i): send(c, i)", "draggable: c", "for o in others { card(draggable: o) }");
      expect(codes(twoLists)).toContain("E006");
    });

    it("E008: needs an item of a shared list, and an event that provides its values", () => {
      expect(codes(source("on drop(c, i): send(c, i)", "draggable: true"))).toContain("E008");
      expect(codes(source("on drop(c, i, j): send(c, i)", "draggable: c"))).toEqual(["E008"]);
      expect(codes(`local n = 0\nview { button("x", on click(a, b): n = 1) text(n) }`)).toEqual(["E008"]);
      expect(codes(`local n = 0\nview on drop(a) -> n = 1 { text(n) }`)).toContain("E008");
    });

    it("W004: warns when one half is missing", () => {
      expect(codes(source("on drop(c, i): cards.move(c, i)", `color: "red"`))).toContain("W004");
      expect(codes(source(`color: "red"`, "draggable: c"))).toContain("W004");
    });
  });

  it("reads the identity of an item with $id, and never writes it", () => {
    const source = (stmt: string) =>
      `shared l = []\nlocal open = null\naction add() { l.push({ a: 1 }) }\nview { button("x", on click: add) for i in l { button("y", on click: ${stmt}) text("\${i.$id == open}") } }`;
    const ok = compile(source("open = i.$id"));
    expect(ok.diagnostics).toEqual([]);
    expect(ok.code).toContain(`app.setLocal("open", $i.$id);`);
    expect(compile(source("i.$id = 1")).diagnostics.map((d) => d.code)).toEqual(["E006"]);
    for (const bad of ["local $id = 1", "local a = { $id: 1 }", "local a = $id", "local a = 1.$idx"]) {
      expect(compile(`${bad}\nview { text("x") }`).ok, bad).toBe(false);
    }
  });

  it("E008: checks the arguments of modal and drawer", () => {
    const codes = (view: string) => compile(`local o = false\nview { ${view} text(o) }`).diagnostics.map((d) => d.code);
    expect(codes(`modal(open: o, title: "T", on close: o = false) { text("x") }`)).toEqual([]);
    expect(codes(`drawer(open: o) { text("x") }`)).toEqual(["E008"]);
    expect(codes(`modal(on close: o = false) { text("x") }`)).toEqual(["E008"]);
    expect(codes(`modal(open: o, x: 1, on close: o = false) { text("x") }`)).toEqual(["E008"]);
    expect(codes(`card(open: o)`)).toEqual(["E008"]);
    expect(codes(`card(on close: o = false)`)).toEqual(["E008"]);
  });

  it("compiles @text into a text edited character by character", () => {
    const source = (init: string, view = "textarea(bind: body)") =>
      compile(`shared body @text = ${init}\naction sign() { body += "!" }\nview { ${view} button(body, on click: sign) }`);
    const result = source(`"Hello"`);
    expect(result.diagnostics).toEqual([]);
    expect(result.schema.shared.body).toEqual({ kind: "rga-text", initial: "Hello" });
    expect(result.code).toMatch(/rt\.bindSharedText\(app, textarea_\d+, \(\) => \["body"\]\);/);
    expect(source(`"a"`, `input(bind: body)`).code).toContain("rt.bindSharedText(");
    expect(source(`"a"`, `select(bind: body, options: ["a", "b"])`).code).toContain("rt.bindValue(");
    for (const init of ["0", "[]", "{ a: 1 }"]) {
      expect(source(init).diagnostics.map((d) => d.code), init).toContain("E006");
    }
  });

  it("compiles @text on a field of a shared list or object, said once", () => {
    const result = compile(`
shared notes = [{ body: "Welcome", x: 0 }]
shared page = { title: "", body @text: "Plan" }
action add(text) { notes.push({ body @text: text, x: 1 }) }
action sign(note) { note.body += "!"; page.body = "" }
component Note(note) { textarea(bind: note.body) input(bind: note.x) }
view {
  input(bind: page.body)
  input(bind: page.title)
  textarea(bind: notes[0].body)
  for note in notes.filter(n -> n.body != "") { Note(note) button("Sign", on click: sign(note)) }
  button("Add", on click: add("x"))
}`);
    expect(result.diagnostics).toEqual([]);
    expect(result.schema.shared).toEqual({
      notes: {
        kind: "or-list",
        item: { kind: "crdt-map", fields: { body: { kind: "rga-text", initial: "" }, x: { kind: "lww", initial: 0 } } },
        initial: [{ body: "Welcome", x: 0 }]
      },
      page: { kind: "crdt-map", fields: { title: { kind: "lww", initial: "" }, body: { kind: "rga-text", initial: "Plan" } } }
    });
    const bound = Array.from(result.code.matchAll(/rt\.bindSharedText\(app, \w+, \(\) => (.+)\);/g), ([, path]) => path);
    expect(bound.sort()).toEqual([
      `["notes", $note().$id, "body"]`,
      `["notes", app.getSharedList("notes")[rt.key(0)].$id, "body"]`,
      `["page", "body"]`
    ]);
    expect(result.code.match(/rt\.bindValue\(/g)).toHaveLength(2);
  });

  it("refuses @text where it would have no effect, or on something else than a text", () => {
    const errors = (declaration: string, view = ""): string[] =>
      compile(`${declaration}\nshared notes = []\nview { ${view} for n in notes { text(n.body) } }`)
        .diagnostics.filter(({ severity, code }) => severity === "error" && code !== "E004")
        .map(({ code, message }) => `${code} ${message}`);
    expect(errors(`local draft = { body @text: "" }`)).toEqual([expect.stringMatching(/^E006 '@text' has no effect on 'body'/)]);
    const elsewhere = [`notes.push({ meta: { body @text: "" } })`, `draft = { body @text: "" }`];
    for (const write of elsewhere) expect(errors("local draft = null", `button("x", on click: ${write})`), write).toHaveLength(1);
    for (const value of ["0", "null", "[]", "{ a: 1 }", "-1"]) {
      const push = `button("x", on click: notes.push({ body @text: ${value} }))`;
      expect(errors("", push), value).toEqual([expect.stringMatching(/^E006 '@text' is for text, but 'notes\[\]\.body'/)]);
      expect(errors(`shared page = { body @text: ${value} }`), value).toEqual([expect.stringMatching(/^E006 '@text' is for text, but 'page\.body'/)]);
    }
    expect(errors(`shared page = { n @counter: 0 }`)).toEqual([expect.stringMatching(/^E000 '@counter' cannot be put on a field/)]);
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

describe("initial values", () => {
  const initial = (init: string, scope = "local") => {
    const { schema, diagnostics } = compile(`local other = 4\n${scope} v = ${init}\nview { text("\${v} \${other}") }`);
    return diagnostics.length > 0 ? diagnostics.map(({ code, message }) => `${code} ${message}`) : schema.local.v;
  };

  it("can be an operation between fixed values", () => {
    expect(["2 * 3 + 1", "60 * 1000 / 4", '"a" + "b"', '"x${1 + 1}y"', "1 == 1", "2 < 1 || true", "{ x: -(1 + 1) }", "[1, 2 * 2]"].map((v) => initial(v))).toEqual(
      [7, 15000, "ab", "x2y", true, true, { x: -2 }, [1, 4]]
    );
    const { schema } = compile('shared n = 2 * 3\nshared list = [{ at: 5 * 5 }]\nview { text("${n} ${list.count}") for i in list { text(i.at) } }');
    expect(schema.shared).toMatchObject({ n: { initial: 6 }, list: { initial: [{ at: 25 }] } });
  });

  it("cannot depend on what is only known once the app runs", () => {
    const error = ["E010 The initial value of 'v' must be known before the app starts."];
    for (const scope of ["local", "shared", "presence"]) {
      for (const value of ["random(0, 1)", "other", "other + 1", "me.name", "[1, other]", "{ x: round(2.5) }", '"a ${me.name}"']) {
        expect(initial(value, scope), `${scope} ${value}`).toEqual(error);
      }
    }
    expect(initial("missing")).toEqual(["E004 Unknown variable or symbol 'missing'."]);
    expect(compile('shared a = [{ n: 1 }]\nshared b = a[3].$id\nview { text("${a.count} ${b}") }').diagnostics.map((d) => d.code)).toEqual(["E010"]);
  });
});
