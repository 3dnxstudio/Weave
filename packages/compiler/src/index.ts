import type { CompileResult } from "./types.js";

export * from "./types.js";

/**
 * Point d'entrée principal du compilateur Weave (.wv -> JS ES Module + schéma CRDT).
 * Pipeline prévu (J1) : Lexer -> Parser -> Analyzer/CRDT Inferrer -> Codegen JS.
 */
export function compile(source: string): CompileResult {
  void source;
  return {
    ok: true,
    code: "// TODO (J1): codegen Weave -> @weave/runtime\n",
    schema: {
      shared: {},
      local: {},
      presence: {}
    },
    diagnostics: []
  };
}
