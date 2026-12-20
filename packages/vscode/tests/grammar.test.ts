import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import oniguruma from "vscode-oniguruma";
import textmate, { type IGrammar, type StateStack } from "vscode-textmate";
import { compile, lex, parse, type ViewNode } from "@weave/compiler";

const read = (path: string) => readFileSync(path, "utf8");
const examples = readdirSync("examples").map((file) => [file, read(`examples/${file}`)] as const);

let grammar: IGrammar;

beforeAll(async () => {
  const wasm = readFileSync(createRequire(import.meta.url).resolve("vscode-oniguruma/release/onig.wasm"));
  const registry = new textmate.Registry({
    onigLib: oniguruma.loadWASM(wasm).then(() => ({
      createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
      createOnigString: (text) => new oniguruma.OnigString(text)
    })),
    loadGrammar: async () =>
      textmate.parseRawGrammar(read("packages/vscode/syntaxes/weave.tmLanguage.json"), "weave.tmLanguage.json")
  });
  grammar = (await registry.loadGrammar("source.weave"))!;
});

/** Scopes of each character, from the most general to the most precise. */
function scopesOf(source: string): string[][] {
  const scopes: string[][] = [];
  let state: StateStack | null = textmate.INITIAL;
  for (const line of source.split("\n")) {
    const result = grammar.tokenizeLine(line, state);
    for (const token of result.tokens) {
      for (let i = token.startIndex; i < Math.min(token.endIndex, line.length); i++) scopes.push(token.scopes);
    }
    scopes.push([]); // the line break
    state = result.ruleStack;
  }
  return scopes;
}

/** Positions of the components in the view. */
function componentsOf(nodes: ViewNode[]): number[] {
  return nodes.flatMap((node) => {
    if (node.kind === "Element") return [node.span.offset, ...componentsOf(node.children)];
    if (node.kind === "For") return componentsOf(node.children);
    return [...componentsOf(node.consequent), ...componentsOf(node.alternate ?? [])];
  });
}

/** Every place where the colors disagree with the way the compiler reads the program. */
function disagreements(source: string): string[] {
  const scopes = scopesOf(source);
  const { tokens } = lex(source);
  const components = new Set(componentsOf(parse(tokens).program.view?.children ?? []));
  const problems: string[] = [];
  const expectScope = (start: number, end: number, scope: RegExp): void => {
    for (let i = start; i < end; i++) {
      if (/\s/.test(source[i]!) || scope.test(scopes[i]!.at(-1) ?? "")) continue;
      problems.push(`'${source.slice(start, end)}' at ${start}: ${scopes[i]!.join(" ")} is not ${scope}`);
      return;
    }
  };

  let end = 0;
  tokens.forEach(({ kind, value, span }, i) => {
    const start = span.offset;
    expectScope(end, start, /^comment\./);
    if (kind === "EOF") return;
    end = start + span.length;
    const before = tokens[i - 1];
    const next = tokens[i + 1]!.kind;
    const follows = (...keywords: string[]) => before?.kind === "KEYWORD" && keywords.includes(before.value);

    if (kind === "NUMBER") expectScope(start, end, /^constant\.numeric/);
    else if (/^(STRING|TEMPLATE)/.test(kind)) expectScope(start, end, /^(string\.quoted|constant\.character|punctuation\.definition\.interpolation)/);
    else if (kind === "ITEM_ID") expectScope(start, end, /^variable\.other\.property/);
    else if (kind === "AT" || before?.kind === "AT") expectScope(start, end, /^storage\.modifier/);
    else if (kind !== "IDENT" && kind !== "KEYWORD") return;
    else if (before?.kind === "DOT") expectScope(start, end, next === "LPAREN" ? /function\.member/ : /^variable\.other\.property/);
    else if (follows("on")) expectScope(start, end, /attribute-name\.event/);
    else if (next === "COLON") expectScope(start, end, /^entity\.other\.attribute-name/);
    else if (kind === "KEYWORD") expectScope(start, end, /^(storage\.type|keyword\.control|constant\.language)/);
    else if (follows("action")) expectScope(start, end, /^entity\.name\.function/);
    else if (follows("local", "shared", "presence", "computed")) expectScope(start, end, /^variable\.other\.readwrite/);
    else if (components.has(start)) expectScope(start, end, /^entity\.name\.tag/);
    else if (value === "batch" && next === "LBRACE") expectScope(start, end, /^keyword\.control/);
    else if (["me", "peers", "network"].includes(value)) expectScope(start, end, /^variable\.language/);
    else expectScope(start, end, next === "LPAREN" ? /^entity\.name\.function/ : /^variable\.other\.readwrite/);
  });
  return problems;
}

describe("colors", () => {
  it.each(examples)("agree with the compiler on %s", (_, source) => {
    expect(disagreements(source)).toEqual([]);
  });

  it.each([
    ["objects inside an interpolation", 'view { text("a ${[{ x: 1 }].count} b ${"c ${1} d"} e") divider text("f") }'],
    ["quotes and braces in strings and comments", 'local a = "{ \\" ${" // "not a string\nlocal b = 1 /* " { */ local c = 2'],
    ["texts over several lines", 'local a = "one\nshared two ${me.name}\nthree" local b = 2'],
    ["fields named like keywords", "action go(e) { e.shared.in.view = e.on(1) }"],
    ["names with accents", 'shared idées = [] view { for idée in idées { text(idée.été) } }'],
    ["variables named like components", "shared title = 1 local text = title view { input(bind: title) title(text) }"]
  ])("agree with the compiler on %s", (_, source) => {
    expect(disagreements(source)).toEqual([]);
  });
});

describe("snippets", () => {
  const snippets = Object.values(JSON.parse(read("packages/vscode/snippets/weave.json"))) as Array<{
    prefix: string;
    body: string[];
  }>;
  const inserted = ({ body }: { body: string[] }) =>
    body.join("\n").replace(/\\\$|\$\{\d+:([^}]*)\}|\$\d+/g, (found, value?: string) => (found === "\\$" ? "$" : (value ?? "")));
  const place: Record<string, (code: string) => string> = {
    app: (code) => code,
    view: (code) => code,
    batch: (code) => `action add() { ${code} }`
  };
  const declaration = (code: string) => `shared items = []\n${code}`;
  const inView = (code: string) => `
    shared items = []
    presence cursor = { x: 0, y: 0 }
    local isOpen = false
    local condition = true
    action add() { items.push({ text: "x" }) }
    view { ${code} }`;

  it.each(snippets.map((snippet) => [snippet.prefix, snippet] as const))("'%s' gives a valid program", (prefix, snippet) => {
    const declares = ["shared", "sharedtext", "presence", "local", "computed", "action"].includes(prefix);
    const program = (place[prefix] ?? (declares ? declaration : inView))(inserted(snippet));
    expect(compile(program).diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
  });
});
