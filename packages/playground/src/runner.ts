import { compile, type CompileResult } from "@weave/compiler";
import type { SyncTransport } from "@weave/crdt";
import * as rt from "@weave/runtime";

export interface CompiledWeaveModule {
  appMeta: { name: string; room: string };
  schema: CompileResult["schema"];
  mount: (
    root: HTMLElement | null,
    options?: {
      room?: string;
      nodeId?: string;
      userName?: string;
      userColor?: string;
      transport?: SyncTransport;
    }
  ) => {
    app: rt.WeaveAppInstance;
    actions: Record<string, (...args: unknown[]) => void>;
    computeds: Record<string, () => unknown>;
    destroy: () => void;
  };
}

export interface CompileAndLoadResult {
  compileResult: CompileResult;
  compileMs: number;
  module?: CompiledWeaveModule;
  runtimeError?: string;
}

/**
 * Compiles `.wv` source directly in the browser and binds the emitted module
 * against `@weave/runtime` with no server-side bundler.
 */
export function compileAndLoad(source: string): CompileAndLoadResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const compileResult = compile(source);
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const compileMs = Math.max(0.1, Number((t1 - t0).toFixed(1)));

  if (!compileResult.ok) {
    return { compileResult, compileMs };
  }

  try {
    const body = compileResult.code
      .replace(/^import \* as rt from "@weave\/runtime";/m, "")
      .replaceAll("export const ", "const ")
      .replaceAll("export function ", "function ");

    const factory = new Function(
      "rt",
      // Strict mode, as in the ES modules emitted by `weave build`
      `"use strict";\n${body}\nreturn { appMeta, schema, createProgram, mount };`
    );
    const mod = factory(rt) as CompiledWeaveModule;
    return { compileResult, compileMs, module: mod };
  } catch (err) {
    return {
      compileResult,
      compileMs,
      runtimeError: err instanceof Error ? err.message : String(err)
    };
  }
}
