import { lex, type Diagnostic, type Token } from "@weave/compiler";

/**
 * Colors of the source. State is colored by scope wherever it is used, so the code shows at a glance
 * what travels over the network (`shared`, `presence`) and what stays private (`local`).
 */
type HighlightClass = "shared" | "presence" | "local" | "derived" | "keyword" | "tag" | "string" | "number" | "comment";

const SCOPES = new Map<string, HighlightClass>([
  ["shared", "shared"],
  ["presence", "presence"],
  ["local", "local"],
  ["computed", "derived"],
  ["action", "derived"]
]);

const COMMENT = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/;

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const span = (name: string, text: string): string => `<span class="hl-${name}">${escapeHtml(text)}</span>`;

/** Scope of each declared name. Read from the tokens, so it also works while the program is incomplete. */
function declaredNames(tokens: Token[]): Map<string, HighlightClass> {
  const names = new Map<string, HighlightClass>([["peers", "presence"]]);
  tokens.forEach((token, i) => {
    const scope = token.kind === "KEYWORD" ? SCOPES.get(token.value) : undefined;
    const name = tokens[i + 1];
    if (scope && name?.kind === "IDENT") names.set(name.value, scope);
  });
  return names;
}

function classify(tokens: Token[], i: number, names: Map<string, HighlightClass>): HighlightClass | undefined {
  const token = tokens[i]!;
  const next = tokens[i + 1]?.kind;
  switch (token.kind) {
    case "KEYWORD":
      return SCOPES.get(token.value) ?? "keyword";
    case "STRING":
    case "TEMPLATE_HEAD":
    case "TEMPLATE_MID":
    case "TEMPLATE_TAIL":
      return "string";
    case "NUMBER":
      return "number";
    case "IDENT":
      if (tokens[i - 1]?.kind === "DOT" || next === "COLON") return undefined;
      if (token.value === "batch" && next === "LBRACE") return "keyword";
      if ((token.value === "component" || token.value === "let") && next === "IDENT") return "keyword";
      if (token.value === "style" && tokens[i + 2]?.kind === "STYLE") return "keyword";
      return names.get(token.value) ?? (next === "LPAREN" || next === "LBRACE" ? "tag" : undefined);
    default:
      return undefined;
  }
}

/** Returns the source as HTML, with exactly the same text. */
export function highlight(source: string): string {
  const { tokens } = lex(source);
  const names = declaredNames(tokens);
  let html = "";
  let end = 0;

  // Between tokens: spaces, comments, and text that the lexer could not read
  const emitGap = (until: number): void => {
    source
      .slice(end, until)
      .split(COMMENT)
      .forEach((text, i) => {
        html += i % 2 === 1 ? span("comment", text) : escapeHtml(text);
      });
  };

  tokens.forEach((token, i) => {
    if (token.kind === "EOF" || token.kind === "STYLE") return; // A style is shown as it is, with its comments
    emitGap(token.span.offset);
    end = token.span.offset + token.span.length;
    const text = source.slice(token.span.offset, end);
    const name = classify(tokens, i, names);
    html += name ? span(name, text) : escapeHtml(text);
  });
  emitGap(source.length);
  return html;
}

/** Returns the source as HTML where only the code targeted by a diagnostic is marked. */
export function underline(source: string, diagnostics: Diagnostic[]): string {
  let html = "";
  let end = 0;
  const ordered = [...diagnostics].sort((a, b) => a.span.offset - b.span.offset);
  for (const { span: at, severity } of ordered) {
    if (at.offset < end) continue;
    html += escapeHtml(source.slice(end, at.offset));
    end = at.offset + at.length;
    html += span(severity, source.slice(at.offset, end));
  }
  return html + escapeHtml(source.slice(end));
}
