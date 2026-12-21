import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const problems = (program: string): string[] =>
  compile(`app "T" room "t"\n${program}`)
    .diagnostics.filter(({ code }) => code !== "W001" && code !== "W003")
    .map(({ code, message, hint }) => `${code} ${message}${hint ? ` ${hint}` : ""}`);
const LIST = 'shared notes = [{ title: "a", votes: 0 }]\n';

describe("mistakes found before the app runs", () => {
  it.each([
    ["the field of an item", `${LIST}view { for n in notes { text(n.titel) } }`, "E004 Unknown field 'titel' on the items of 'notes'. Did you mean 'title'?"],
    ["a field, far from its name", `${LIST}view { for n in notes { text(n.author) } }`, "E004 Unknown field 'author' on the items of 'notes'. Its fields are title, votes."],
    ["a field in a filter", `${LIST}computed best = notes.filter(n -> n.vote > 1)\nview { text(best.count) }`, "E004 Unknown field 'vote' on the items of 'notes'. Did you mean 'votes'?"],
    ["a field in an action", `${LIST}action up(n) { n.votes += n.titel }\nview { for n in notes { button("x", on click: up(n)) } }`, "E004 Unknown field 'titel' on the items of 'notes'. Did you mean 'title'?"],
    ["a field in a component", `${LIST}component Note(n) { text(n.titel) }\nview { for n in notes { Note(n) } }`, "E004 Unknown field 'titel' on the items of 'notes'. Did you mean 'title'?"],
    ["a field of an object", `shared rules = { speed: 1 }\nview { text(rules.sped) }`, "E004 Unknown field 'sped' on 'rules'. Did you mean 'speed'?"],
    ["a field of 'me'", "view { text(me.nam) }", "E004 Unknown field 'nam' on 'me'. Did you mean 'name'?"],
    ["the presence of a peer", `presence cursor = { x: 0, y: 0 }\nview { for p in peers { text(p.curser) } }`, "E004 Unknown field 'curser' on a peer. Did you mean 'cursor'?"],
    ["a field of this presence", `presence cursor = { x: 0, y: 0 }\nview { for p in peers { text(p.cursor.z) } }`, "E004 Unknown field 'z' on 'cursor'. Its fields are x, y."],
    ["a method of a list", `${LIST}view { text(notes.fliter(n -> n.votes > 1)) }`, "E004 Unknown name 'fliter' on a list. Did you mean 'filter'?"],
    ["a method of a text", `local draft = ""\nview { text(draft.tirm()) }`, "E004 Unknown name 'tirm' on a text. Did you mean 'trim'?"],
    ["a list used as an item", `${LIST}view { text(notes.title) }`, "E004 Unknown name 'title' on a list. To read a field of its items, loop over them or use 'find'."],
    ["the value of a text", `shared tags = ["a"]\nview { for t in tags { text(t.value) } }`, "E004 A simple value has no field: use it as it is, without '.value'."],
    ["a list in an operation", `shared n = 0\n${LIST}view { text(n) button("x", on click: n = notes + 1) }`, "E011 '+' does not work with a list. Use '.count' for the number of its items, or 'concat' to join two lists."],
    ["an object added to a number", `shared n = 0\nlocal o = { a: 1 }\nview { text(n) button("x", on click: n += o) }`, "E011 '+=' does not work with an object. Use one of its fields."],
    ["a missing argument", `local n = 0\naction add(a, b) { n = a + b }\nview { text(n) button("x", on click: add(1)) }`, "E008 'add' needs 2 values, got 1. It is declared as add(a, b)."],
    ["an argument too many", `local n = 0\naction add(a) { n = a }\nview { text(n) button("x", on click: add(1, 2)) }`, "E008 'add' needs 1 value, got 2. It is declared as add(a)."],
    ["an action given without its argument", `local n = 0\naction add(a) { n = a }\nview { text(n) button("x", on click: add) }`, "E008 'add' needs 1 value, got 0. It is declared as add(a)."],
    ["a write to another field", `${LIST}view { for n in notes { text(n.title) button("x", on click: n.titel = "b") } }`, "W006 Field 'titel' is not in the items given to 'notes'. Did you mean 'title'?"],
    ["a count that loses clicks", `shared n = 0\nview { text(n) button("x", on click: n = n + 1) }`, "W005 Two people doing this at the same time only count for one. Use '+= 1': the changes then add up. If the last one must win, declare it with '@lww'."],
    ["a vote that loses clicks", `${LIST}view { for n in notes { button("x", on click: n.votes = n.votes - 1) } }`, "W005 Two people doing this at the same time only count for one. Use '-= 1': the changes then add up."]
  ])("%s", (_, program, expected) => {
    expect(problems(program)).toEqual([expected]);
  });

  it("shows where", () => {
    const program = `${LIST}view {\n  for n in notes { text(n.titel) }\n}`;
    const [diagnostic] = compile(program).diagnostics;
    expect(program.slice(diagnostic!.span.offset, diagnostic!.span.offset + diagnostic!.span.length)).toBe("n.titel");
  });
});

describe("what it cannot be sure of is accepted", () => {
  it.each([
    ["an item that comes from a variable", `local draft = null\nshared notes = []\nview { for n in notes { text(n.anything) } button("x", on click: notes.push(draft)) }`],
    ["a list that never receives anything", `shared notes = []\nview { for n in notes { text(n.title) } }`],
    ["a field that another item has", `shared notes = [{ a: 1 }]\nview { for n in notes { text(n.b) } button("x", on click: notes.push({ b: 2 })) }`],
    ["a field added by an assignment", `shared notes = []\nview { for n in notes { text(n.b) } button("x", on click: notes = [{ b: 2 }]) }`],
    ["a variable that changes of kind", `local open = null\nview { button("x", on click: open = { a: 1 }) if open { text(open.a) } }`],
    ["an object replaced by another", `presence at = { x: 0 }\nlocal other = null\nview { button("x", on click: at = other) for p in peers { text(p.at.y) } }`],
    ["a new field of a private object", `local filter = { text: "" }\nview { text(filter.done) button("x", on click: filter.done = true) }`],
    ["the items of simple lists", `shared tags = ["a"]\nview { for t in tags { text(t.toUpperCase()) button("x", on click: tags.remove(t)) } button("x", on click: tags.push("b")) }`],
    ["mixed simple values", `local values = ["a", 1]\nview { for v in values { text(v.anything) } }`],
    ["JavaScript methods", `${LIST}local draft = ""\nview { text(notes.map(n -> n.title).join(", ").slice(0, 3)) text(draft.split(",").length) if notes.some(n -> n.votes > 1) { text("x") } }`],
    ["a peer found by its name", `presence cursor = { x: 0, y: 0 }\nview { text(peers.find(p -> p.name == "a").cursor.x) for p in peers { text("\${p.id} \${p.color}") } }`],
    ["texts put together", `local a = "x"\nshared n = 0\nview { text(a + n + " " + 1) button("x", on click: n += 1) }`],
    ["the count of anything", `${LIST}local o = { a: 1 }\nview { text(notes.count + peers.count + "abc".count) }`],
    ["a place that moves", `shared shapes = [{ x: 0 }]\naction move(s, dx) { s.x = s.x + dx }\nview { for s in shapes { button("x", on click: move(s, 10)) } }`],
    ["a number that is also set", `shared n @lww = 0\nview { text(n) button("x", on click: n = n + 1) button("y", on click: n = 0) }`],
    ["a field that is also set", `${LIST}view { for n in notes { button("x", on click: n.votes = n.votes + 1) button("y", on click: n.votes = 0) } }`],
    ["a text that grows", `shared log = ""\nview { text(log) button("x", on click: log = log + "!") }`],
    ["names used again", `${LIST}local n = { a: 1 }\nview { for n in notes { text(n.title) } text(n.a) }`]
  ])("%s", (_, program) => {
    expect(problems(program)).toEqual([]);
  });

  it("says nothing more than the syntax errors when there are some", () => {
    expect(problems(`${LIST}view { for n in notes { text(n.titel } }`).every((problem) => problem.startsWith("E000"))).toBe(true);
  });
});
