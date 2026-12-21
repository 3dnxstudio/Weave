import { analyze } from "./analyzer.js";
import { checkTypes } from "./check-types.js";
import { generateJS } from "./codegen.js";
import { findImages } from "./images.js";
import { lex } from "./lexer.js";
import { parse } from "./parser.js";
import { compileStyle } from "./style.js";
import type { CompileResult } from "./types.js";

export * from "./types.js";
export * from "./ast.js";
export * from "./lexer.js";
export * from "./parser.js";
export * from "./analyzer.js";
export * from "./codegen.js";
export * from "./security.js";
export * from "./style.js";
export * from "./keys.js";
export { IMAGE_TYPES, isImageName, type ImageUse } from "./images.js";
export * from "./diagnostics.js";

/**
 * Full Weave compiler pipeline (.wv -> ES Module JS + inferred CRDT schema).
 * Stages: Lexer -> Parser -> Static Analyzer & CRDT Inferrer -> JS Codegen.
 */
export function compile(source: string): CompileResult {
  const lexed = lex(source);
  const parsed = parse(lexed.tokens);
  const analysis = analyze(parsed.program, parsed.diagnostics.length > 0);

  // After a syntax error, a part of the program is missing: its names would all look unknown
  const typeDiagnostics = parsed.diagnostics.length > 0 ? [] : checkTypes(parsed.program, analysis);

  const { images, diagnostics: imageDiagnostics } = findImages(parsed.program);

  const styles = parsed.program.styles.map((style) => compileStyle(style.text, style.span));

  const diagnostics = [
    ...lexed.diagnostics,
    ...parsed.diagnostics,
    ...analysis.diagnostics,
    ...typeDiagnostics,
    ...imageDiagnostics,
    ...styles.flatMap((style) => style.diagnostics)
  ];
  const hasErrors = diagnostics.some((d) => d.severity === "error");
  const code = hasErrors ? "" : generateJS(parsed.program, analysis, styles.map((style) => style.css).join(""));

  return {
    ok: !hasErrors,
    code,
    schema: analysis.schema,
    ast: parsed.program,
    analysis,
    images,
    diagnostics
  };
}
