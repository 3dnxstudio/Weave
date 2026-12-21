import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProtocolConnection, IPCMessageReader, IPCMessageWriter, type Diagnostic, type MarkupContent, type ProtocolConnection } from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { compile } from "@weave/compiler";
import { diagnose, hover } from "../src/language.js";

const open = (text: string) => TextDocument.create("file:///app.wv", "weave", 1, text);
const examples = readdirSync("examples").map((file) => readFileSync(`examples/${file}`, "utf8"));

/** Underlined text and message of each diagnostic. */
function problems(text: string): Array<[unknown, string, string]> {
  const document = open(text);
  return diagnose(document).map(({ code, range, message }) => [code, document.getText(range), message]);
}

/** What the tooltip says about the place marked with `|`, without its formatting. */
function tooltip(marked: string): string | null {
  const offset = marked.indexOf("|");
  const document = open(marked.replace("|", ""));
  const found = hover(document, document.positionAt(offset));
  return found && (found.contents as MarkupContent).value.replace(/```weave\n|```\n|`|\n$/g, "");
}

describe("errors", () => {
  it("underlines exactly what the compiler points at, with its hint", () => {
    expect(
      problems(`presence cursor = { x: 0 }
view {
  for p in peers { button("Reset", on click: p.cursor.x = 0) }
}`)
    ).toEqual([
      ["E001", "p.cursor.x = 0", expect.stringMatching(/^Cannot mutate 'p': .*\nDeclare your own 'presence' or 'shared' variable/)]
    ]);
    expect(
      problems(`shared score = 0
view {
  button("+", on click: score += 1)
  button("Reset", on click: score = 0)
  text(score)
}`)
    ).toEqual([["E002", "score = 0", expect.stringContaining("\nAdd '@lww'")]]);
  });

  it("tells errors from warnings", () => {
    const [warning] = diagnose(open("shared ghost = 0"));
    expect(warning).toMatchObject({ code: "W001", severity: 2, source: "weave" });
    expect(diagnose(open("view { text(nobody) }"))[0]).toMatchObject({ code: "E004", severity: 1 });
  });

  it("shows on the last character what is missing at the end of the file", () => {
    expect(problems('view {\n  text("a")\n\n')).toEqual([["E000", ")", expect.stringContaining("Expected '}'")]]);
  });

  it("finds nothing in the examples, and never fails while they are being written", () => {
    for (const text of examples) {
      expect(problems(text)).toEqual([]);
      for (let length = 0; length < text.length; length += 5) {
        const document = open(text.slice(0, length));
        expect(diagnose(document)).toHaveLength(compile(document.getText()).diagnostics.length);
        hover(document, document.positionAt(length));
      }
    }
    // Its duration depends on the load of the machine and on the length of the examples, which is not what it checks
  }, 60_000);
});

describe("tooltips", () => {
  const APP = `shared title = "Ideas"
shared likes = 0
shared body @text = ""
shared settings = { theme: "dark", opened: 0, about @text: "" }
shared notes = []
presence cursor = { x: 0, y: 0 }
local draft = ""
computed liked = notes.filter(n -> n.votes > 0)

action add() { notes.push({ text: draft, votes: 0 }) }
action upvote(note) { note.votes += 1 }

view {
  input(bind: title)
  textarea(bind: body)
  text("\${likes} likes, \${settings.theme}, \${cursor.x}")
  button("Like", on click: { likes += 1; settings.opened += 1 })
  for note in liked { button(note.text, on click: upvote(note)) }
  for title in peers { text(title.name) }
  for settings in peers { badge(settings.theme) }
}`;
  const at = (before: string) => {
    const position = APP.indexOf(before) + before.length;
    expect(position, before).toBeGreaterThanOrEqual(before.length);
    return tooltip(`${APP.slice(0, position)}|${APP.slice(position)}`);
  };
  const LWW = "lww, the last value written wins";
  const COUNTER = "pn-counter, concurrent += and -= add up";

  it("give the CRDT of a shared variable, wherever it is used", () => {
    for (const place of ["shared li", "text(\"${", "on click: { lik"]) expect(at(place)).toBe(`shared likes\nInferred CRDT: ${COUNTER}`);
    expect(at("input(bind: ti")).toBe(`shared title\nInferred CRDT: ${LWW}`);
    expect(at("textarea(bind: bo")).toBe("shared body\nCRDT set by @text: rga-text, merged letter by letter");
  });

  it("list the fields of lists and objects", () => {
    expect(at("{ no")).toBe(
      `shared notes\nInferred CRDT: or-list, concurrent additions and moves are kept, and a removal wins\n\n- text: ${LWW}\n- votes: ${COUNTER}`
    );
    expect(at("${sett")).toBe(`shared settings\nInferred CRDT: crdt-map, merged field by field\n\n- theme: ${LWW}\n- opened: ${COUNTER}\n- about: rga-text, merged letter by letter`);
  });

  it("give the CRDT of a field, through loops, parameters and computed lists", () => {
    expect(at("{ note.vo")).toBe(`notes[].votes\nInferred CRDT: ${COUNTER}`);
    expect(at("button(note.te")).toBe(`notes[].text\nInferred CRDT: ${LWW}`);
    expect(at("${settings.th")).toBe(`settings.theme\nInferred CRDT: ${LWW}`);
    expect(at("settings.op")).toBe(`settings.opened\nInferred CRDT: ${COUNTER}`);
  });

  it("tell who receives the rest of the state", () => {
    expect(at("local dr")).toContain("never sent to the other peers");
    expect(at("${cur")).toContain("Sent live to the other peers");
    expect(at("note in li")).toContain("computed liked");
  });

  it("say nothing about what only has the same name", () => {
    expect(at("text(ti")).toBeNull(); // a loop variable
    expect(at("text(title.na")).toBeNull(); // a field of a peer
    expect(at("badge(settings.th")).toBeNull();
    expect(at("  inp")).toBeNull(); // a component
    expect(at("sha")).toBeNull(); // a keyword
    expect(at("on cli")).toBeNull();
  });

  it("still work when there is an error elsewhere", () => {
    expect(tooltip("shared likes = 0\nview { button(\"+\", on click: li|kes += 1) text(")).toBe(`shared likes\nInferred CRDT: ${COUNTER}`);
  });
});

describe("server", () => {
  let child: ChildProcess;
  let client: ProtocolConnection;
  const received: Array<{ uri: string; version?: number; diagnostics: Diagnostic[] }> = [];

  beforeAll(async () => {
    execFileSync(process.execPath, ["packages/vscode/scripts/bundle.mjs"]);
    child = fork("packages/vscode/build/server.cjs", ["--node-ipc"], { silent: true });
    client = createProtocolConnection(new IPCMessageReader(child), new IPCMessageWriter(child));
    client.onNotification("textDocument/publishDiagnostics", (message) => received.push(message));
    client.listen();
    await client.sendRequest("initialize", { processId: process.pid, rootUri: null, capabilities: {} });
    await client.sendNotification("initialized", {});
  });
  afterAll(() => {
    client?.dispose();
    child?.kill();
  });

  it("follows each change to an open file", async () => {
    const textDocument = { uri: "file:///app.wv" };
    const ask = (character: number) => client.sendRequest("textDocument/hover", { textDocument, position: { line: 0, character } });
    await client.sendNotification("textDocument/didOpen", {
      textDocument: { ...textDocument, languageId: "weave", version: 1, text: "shared likes = 0\nview { text(lik) }" }
    });
    expect(await ask(8)).toMatchObject({ contents: { value: expect.stringContaining("`lww`") } });
    // Finishes the word, then makes it a counter
    const at = { line: 1, character: 15 };
    await client.sendNotification("textDocument/didChange", {
      textDocument: { ...textDocument, version: 2 },
      contentChanges: [
        { range: { start: at, end: at }, text: "es" },
        { range: { start: { line: 1, character: 7 }, end: { line: 1, character: 7 } }, text: 'button("+", on click: likes += 1) ' }
      ]
    });
    expect(await ask(8)).toMatchObject({ contents: { value: expect.stringContaining("`pn-counter`") } });
    await client.sendNotification("textDocument/didClose", { textDocument });
    expect(await ask(8)).toBeNull();

    expect(received.map(({ version, diagnostics }) => [version, diagnostics.map(({ code }) => code)])).toEqual([
      [1, ["E004", "W001"]],
      [2, []],
      [undefined, []]
    ]);
  });
});
