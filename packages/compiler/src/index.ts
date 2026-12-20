import { analyze } from "./analyzer.js";
import { generateJS } from "./codegen.js";
import { lex } from "./lexer.js";
import { parse } from "./parser.js";
import type { CompileResult } from "./types.js";

export * from "./types.js";
export * from "./ast.js";
export * from "./lexer.js";
export * from "./parser.js";
export * from "./analyzer.js";
export * from "./codegen.js";
export * from "./security.js";
export * from "./diagnostics.js";

/**
 * Full Weave compiler pipeline (.wv -> ES Module JS + inferred CRDT schema).
 * Stages: Lexer -> Parser -> Static Analyzer & CRDT Inferrer -> JS Codegen.
 */
export function compile(source: string): CompileResult {
  const lexed = lex(source);
  const parsed = parse(lexed.tokens);
  const analysis = analyze(parsed.program);

  const diagnostics = [...lexed.diagnostics, ...parsed.diagnostics, ...analysis.diagnostics];
  const hasErrors = diagnostics.some((d) => d.severity === "error");
  const code = hasErrors ? "" : generateJS(parsed.program, analysis);

  return {
    ok: !hasErrors,
    code,
    schema: analysis.schema,
    ast: parsed.program,
    analysis,
    diagnostics
  };
}
