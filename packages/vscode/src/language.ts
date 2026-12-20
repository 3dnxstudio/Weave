import { compile, lex, type CompileResult, type SourceSpan, type SymbolInfo } from "@weave/compiler";
import { DiagnosticSeverity, type Diagnostic, type Hover, type Position, type Range } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";

type Crdt = CompileResult["schema"]["shared"][string];

const DOCS = "https://github.com/3dnxstudio/Weave/blob/main/docs/02-language-spec.md";

const MERGE_RULES: Record<Crdt["kind"], string> = {
  lww: "the last value written wins",
  "pn-counter": "concurrent `+=` and `-=` add up",
  "rga-text": "merged letter by letter",
  "or-list": "concurrent additions and moves are kept, and a removal wins",
  "crdt-map": "merged field by field"
};

const SCOPE_RULES: Partial<Record<SymbolInfo["kind"], string>> = {
  local: "Private to this tab, never sent to the other peers.",
  presence: "Sent live to the other peers, who read it through `peers`. Never saved.",
  computed: "Computed again whenever what it reads changes."
};

/** Everything `weave check` reports, at the same places. */
export function diagnose(document: TextDocument): Diagnostic[] {
  const text = document.getText();
  return compile(text).diagnostics.map(({ code, severity, message, hint, span }) => ({
    range: rangeOf(document, text, span),
    severity: severity === "error" ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
    code,
    codeDescription: { href: DOCS },
    source: "weave",
    message: hint ? `${message}\n${hint}` : message
  }));
}

function rangeOf(document: TextDocument, text: string, { offset, length }: SourceSpan): Range {
  // What is missing at the end of the file is shown on its last character: there is nothing to underline after it
  const end = text.trimEnd().length;
  const start = Math.max(0, Math.min(offset, end - 1));
  return {
    start: document.positionAt(start),
    end: document.positionAt(Math.max(start, Math.min(offset + length, end)))
  };
}

/** Explains the variable or the field at this position, and how concurrent changes to it are merged. */
export function hover(document: TextDocument, position: Position): Hover | null {
  const text = document.getText();
  const offset = document.offsetAt(position);
  const { tokens } = lex(text);
  const index = tokens.findIndex(
    ({ kind, span }) => kind === "IDENT" && offset >= span.offset && offset <= span.offset + span.length
  );
  const token = tokens[index];
  if (!token) return null;

  const { analysis, schema } = compile(text);
  const answer = (code: string, ...lines: string[]): Hover => ({
    contents: { kind: "markdown", value: ["```weave", code, "```", ...lines].join("\n") },
    range: rangeOf(document, text, token.span)
  });

  const end = token.span.offset + token.span.length;
  for (const [{ property, span }, owner] of analysis.sharedFields) {
    if (property !== token.value || span.offset + span.length !== end) continue;
    const crdt = fieldsOf(schema.shared[owner])[property];
    const list = schema.shared[owner]?.kind === "or-list" ? "[]" : "";
    return crdt ? answer(`${owner}${list}.${property}`, `Inferred CRDT: ${describe(crdt)}`) : null;
  }

  const declaration = tokens[index - 1]?.span.offset;
  const symbol =
    Array.from(analysis.references).find(([{ span }]) => span.offset === token.span.offset)?.[1] ??
    Array.from(analysis.symbols.values()).find(({ name, span }) => name === token.value && span.offset === declaration);
  if (!symbol) return null;

  const crdt = symbol.kind === "shared" ? schema.shared[symbol.name] : undefined;
  const origin = symbol.annotation ? `CRDT set by \`@${symbol.annotation}\`` : "Inferred CRDT";
  const rule = crdt ? `${origin}: ${describe(crdt)}` : SCOPE_RULES[symbol.kind];
  const fields = Object.entries(fieldsOf(crdt)).map(([name, field]) => `- \`${name}\`: ${describe(field)}`);
  return answer(`${symbol.kind} ${symbol.name}`, rule ?? "", ...(fields.length ? ["", ...fields] : []));
}

function fieldsOf(crdt: Crdt | undefined): Record<string, Crdt> {
  if (crdt?.kind === "or-list") return fieldsOf(crdt.item);
  return crdt?.kind === "crdt-map" ? crdt.fields : {};
}

function describe({ kind }: Crdt): string {
  return `\`${kind}\`, ${MERGE_RULES[kind]}`;
}
