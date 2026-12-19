import type { AppSchema } from "@weave/crdt";
import type { ProgramNode } from "./ast.js";

export interface SourceSpan {
  line: number;
  column: number;
  offset: number;
  length: number;
}

export type DiagnosticSeverity = "error" | "warning";

export interface Diagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  hint?: string;
  span: SourceSpan;
}

export type ScopeKind = "local" | "shared" | "presence";

export interface CompileResult {
  ok: boolean;
  code: string;
  schema: AppSchema;
  ast: ProgramNode;
  diagnostics: Diagnostic[];
}
