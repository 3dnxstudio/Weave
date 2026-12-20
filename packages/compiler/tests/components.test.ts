import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const problems = (source: string): string[] => compile(source).diagnostics.map(({ code, message }) => `${code} ${message}`);

describe("components", () => {
  const BOARD = `
shared tasks = []
presence viewing = null
action add() { tasks.push({ name: "x", votes: 0, done: false }) }
action finish(task) { task.done = true }
component Column(items, label) {
  text("\${label}: \${items.count}")
  for task in items { Card(task, on open: viewing = task.$id) }
}
component Card(task, on open) {
  card(on click: open()) {
    input(bind: task.name)
    button("▲ \${task.votes}", on click: task.votes += 1)
    button("Done", on click: finish(task))
    for p in peers.filter(p -> p.viewing == task.$id) { Who(p) }
  }
}
component Who(peer) { avatar(peer.name, color: peer.color) }
view {
  button("Add", on click: add)
  Column(tasks.filter(t -> !t.done), label: "Open")
  Column(label: "Done", items: tasks.filter(t -> t.done))
}`;

  it("know which shared list their parameters come from, through any number of calls", () => {
    const { diagnostics, schema, code } = compile(BOARD);
    expect(diagnostics).toEqual([]);
    expect(schema.shared.tasks).toEqual({
      kind: "or-list",
      item: {
        kind: "crdt-map",
        fields: {
          name: { kind: "lww", initial: "x" },
          votes: { kind: "pn-counter", initial: 0 },
          done: { kind: "lww", initial: false }
        }
      }
    });
    // Values are given as functions, so that the view follows them
    expect(code).toContain("function component_Card(parent, $task, $open) {");
    expect(code).toContain('app.addItemField("tasks", $task().$id, "votes", 1);');
  });

  it("can be declared after the view, and call each other in any order", () => {
    const [before, view] = BOARD.split("\nview {");
    const declarations = before!.split("\ncomponent ").slice(1).reverse();
    const source = `${before!.split("\ncomponent ")[0]}\nview {${view}\ncomponent ${declarations.join("\ncomponent ")}`;
    expect(problems(source)).toEqual([]);
  });

  it("E006: refuse to write to an item that may come from two lists", () => {
    const source = (second: string) => `
shared a = [{ n: 0 }]
shared b = [{ n: 0 }]
component Item(item) { button("\${item.n}", on click: item.n += 1) }
view { for x in a { Item(x) } for y in ${second} { Item(y) } }`;
    expect(problems(source("a"))).toEqual(["W001 Shared variable 'b' is synced over the network but never read."]);
    expect(problems(source("b")).filter((text) => text.startsWith("E"))).toEqual([
      "E006 Cannot mutate 'item': it is not known to be an item of a shared list."
    ]);
  });

  it("E001, E006: follow the rules of what they receive", () => {
    const using = (body: string, call: string) => problems(`
shared notes = [{ text: "" }]
presence at = { x: 0 }
component Any(value) { ${body} }
view { text(notes.count) ${call} }`);
    expect(using(`button("x", on click: value.at = 1)`, "for p in peers { Any(p) }")[0]).toMatch(/^E001 /);
    expect(using(`for p in value { button("x", on click: p.at = 1) }`, "Any(peers)")[0]).toMatch(/^E001 /);
    expect(using(`button("x", on click: value.push({ text: "" }))`, "Any(notes)")[0]).toMatch(/^E006 Cannot call 'push'/);
    expect(using(`button("x", on click: value = 1)`, "Any(1)")[0]).toMatch(/^E006 /);
  });

  it("W003: are not generated until the view uses them", () => {
    const source = (view: string) => `
component Outer(item) { Inner(item) }
component Inner(item) { button("x", on click: item.n += 1) }
shared items = [{ n: 0 }]
view { text(items.count) ${view} }`;
    const unused = compile(source(""));
    expect(unused.ok).toBe(true);
    expect(unused.diagnostics.map(({ code, message }) => `${code} ${message}`)).toEqual([
      "W003 Component 'Outer' is not used in the view yet.",
      "W003 Component 'Inner' is not used in the view yet."
    ]);
    expect(unused.code).not.toContain("component_");
    expect(problems(source("for i in items { Outer(i) }"))).toEqual([]);
  });

  it.each([
    ["Card()", "Missing 'task', 'color' for 'Card'."],
    ['Card(1, "red", 2)', "Too many arguments for 'Card'."],
    ['Card(1, "red", size: 2)', "'Card' has no 'size:' parameter."],
    ['Card(1, "red", on close: a = 1)', "'Card' has no 'on close' parameter."],
    ['Card(1, "red", task: 2)', "'task' is given twice to 'Card'."],
    ['Card(1, "red", on open: a = 1) { text("x") }', "'Card' does not accept a block."]
  ])("E008: check each call: %s", (call, message) => {
    const { diagnostics } = compile(`local a = 0\ncomponent Card(task, color, on open) { text(task) }\nview { text(a) ${call} }`);
    expect(diagnostics.map((d) => [d.code, d.message])).toEqual([["E008", message]]);
    if (!message.includes("twice") && !message.includes("block")) {
      expect(diagnostics[0]!.hint).toContain("Card(task, color, on open)");
    }
  });

  it("E004, E008: check the declarations", () => {
    expect(problems("view { Missing(1) }")).toEqual(["E004 Unknown component 'Missing'."]);
    expect(problems("component card(a) { text(a) }\nview { text(1) }")[0]).toContain("must start with a capital letter");
    expect(problems("component A(x, x) { text(x) }\ncomponent A() { }\nview { A(1, 2) }").slice(0, 2)).toEqual([
      "E004 Parameter 'x' is already declared.",
      "E004 Component 'A' is already declared."
    ]);
    expect(problems("component A(on open) { text(open) }\nview { A() }")[0]).toContain("'open' is an event of the component");
  });

  it("E007: cannot reach JavaScript either", () => {
    expect(problems(`component A(x) { text(x.constructor) }\nview { A("") }`)[0]).toMatch(/^E007 /);
    expect(problems(`component A(x) { text(x) }\nview { A("".constructor) }`)[0]).toMatch(/^E007 /);
  });

  it("leave 'component' and 'style' usable as names", () => {
    expect(problems(`local style = 1\nlocal component = { style: 2 }\nview { text(style + component.style) }`)).toEqual([]);
  });
});

describe("initial content of a shared list", () => {
  it("is kept, and tells the fields of the items", () => {
    const { schema, diagnostics } = compile(`
shared columns = [{ name: "To do", votes: 1 }, { name: "Done" }]
view { for c in columns { button(c.name, on click: c.votes += 1) } }`);
    expect(diagnostics).toEqual([]);
    expect(schema.shared.columns).toEqual({
      kind: "or-list",
      item: { kind: "crdt-map", fields: { name: { kind: "lww", initial: "To do" }, votes: { kind: "pn-counter", initial: 1 } } },
      initial: [{ name: "To do", votes: 1 }, { name: "Done" }]
    });
  });
});

describe("styles", () => {
  const css = (style: string): string => {
    const { code, diagnostics } = compile(`view { card { } }\nstyle {${style}}`);
    expect(diagnostics).toEqual([]);
    return JSON.parse(/rt\.injectAppStyles\((.*)\);/.exec(code)?.[1] ?? '""') as string;
  };

  it("only apply inside the app, to components, classes and states", () => {
    expect(css("card { color: red; }")).toBe(".wv-app .wv-card { color: red; }\n");
    expect(css("app { --accent: #123456 }")).toBe(".wv-app { --accent: #123456; }\n");
    expect(css(".urgent, card.late button:hover { gap: 1px; margin: 0 auto }")).toBe(
      ".wv-app .c-urgent, .wv-app .wv-card.c-late .wv-button:hover { gap: 1px; margin: 0 auto; }\n"
    );
    expect(css("status_bar { opacity: 0.5 } /* } */ @media (min-width: 700px) { row { gap: calc(1px + 2px); } }")).toBe(
      ".wv-app .wv-status-bar { opacity: 0.5; }\n@media (min-width: 700px) {\n.wv-app .wv-row { gap: calc(1px + 2px); }\n}\n"
    );
  });

  it("can be animated", () => {
    expect(css("@keyframes beat { from { scale: 1; } 40%, 60.5% { rotate: 5deg; } to { scale: 2; } } card { animation: beat 1s infinite; }")).toBe(
      "@keyframes beat {\nfrom { scale: 1; }\n40%, 60.5% { rotate: 5deg; }\nto { scale: 2; }\n}\n.wv-app .wv-card { animation: beat 1s infinite; }\n"
    );
  });

  it("are added to the app only if there are some", () => {
    expect(compile("view { card { } }").code).not.toContain("injectAppStyles");
  });

  // A program may come from a share link: opening it must not tell anyone, nor change what is around the app
  it.each([
    ["another site", "card { background: url(https://spy.test/x) }"],
    ["another site, quoted", 'card { background: URL("https://spy.test/x") }'],
    ["another way to load", 'card { background: image-set("https://spy.test/x" 1x) }'],
    ["a hidden name", "card { background: \\75rl(https://spy.test/x) }"],
    ["a name hidden up to its last letter", 'card { background: image-se\\74("https://spy.test/x" 1x) }'],
    ["an attribute", "card { content: attr(title) }"],
    ["another style sheet", '@import "https://spy.test/x.css"; card { gap: 1px }'],
    ["a font", "@font-face { font-family: x; src: local(x) }"],
    ["the page", "body { display: none }"],
    ["everything", "* { display: none }"],
    ["an attribute selector", 'input[value^="a"] { color: red }'],
    ["a parent", "app:has(card) { color: red }"],
    ["a sibling", "card + card { color: red }"],
    ["an internal class by its name", "wv-card { color: red }"],
    ["a closing tag", "card { color: </style><script>alert(1)</script> }"],
    ["a script of old browsers", "card { width: expression(alert(1)) }"],
    ["a binding of old browsers", "card { behavior: none }"],
    ["a quote left open", 'card { content: "a }\nrow { gap: 1px }'],
    ["a parenthesis closed twice", "card { width: calc(1px)) }"],
    ["a custom component", "Card { color: red }"],
    ["nested media", "@media (min-width: 1px) { @media (min-width: 2px) { card { gap: 1px } } }"],
    ["no value", "card { color }"],
    ["a file in an animation", "@keyframes a { from { background: url(x) } }"],
    ["an animation of the runtime", "@keyframes wv-modal-in { from { opacity: 1 } }"],
    ["a selector in an animation", "@keyframes a { body { opacity: 1 } }"],
    ["an animation in a media query", "@media (min-width: 1px) { @keyframes a { from { opacity: 1 } } }"]
  ])("E009: refuse %s", (_, style) => {
    const result = compile(`view { card { } }\nstyle { ${style} }`);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("");
    expect(result.diagnostics.every(({ code }) => code === "E009" || code === "E000")).toBe(true);
  });

  it("E009: tell where the problem is", () => {
    const source = `view { card { } }\nstyle {\n  card { color: red; }\n  button:wave { gap: 1px; background: url(x) }\n}`;
    const at = compile(source).diagnostics.map(({ span }) => [span.line, span.column, source.slice(span.offset, span.offset + span.length)]);
    expect(at).toEqual([
      [4, 3, "button:wave"],
      [4, 27, "background: url(x)"]
    ]);
  });

  it("E000: tell when the block is never closed", () => {
    expect(problems("view { card { } }\nstyle { card { color: red; }")).toContainEqual(
      "E000 Unterminated 'style' block (missing closing '}')."
    );
  });
});
