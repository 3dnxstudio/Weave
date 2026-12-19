import { compile, type CompileResult } from "@weave/compiler";

export interface TimedCompileResult {
  compileResult: CompileResult;
  compileMs: number;
  /** Room joined by the program (same default as the code generator). */
  room: string;
}

/**
 * Compiles `.wv` source in the browser. The result is never executed in the calling page:
 * `mountSandbox` hands it to an isolated frame.
 */
export function compileSource(source: string): TimedCompileResult {
  const t0 = performance.now();
  const compileResult = compile(source);
  const compileMs = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
  return { compileResult, compileMs, room: compileResult.ast.app?.room ?? "default" };
}
