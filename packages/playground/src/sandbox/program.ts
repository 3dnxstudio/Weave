import type { AppSchema, SyncTransport } from "@weave/crdt";
import * as rt from "@weave/runtime";

export interface CompiledWeaveModule {
  appMeta: { name: string; room: string };
  schema: AppSchema;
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

/**
 * Evaluates a module emitted by `@weave/compiler`, bound to `@weave/runtime`.
 * Only for the sandboxed frame (and tests): the Playground page must never evaluate programs itself.
 */
export function loadProgram(code: string): CompiledWeaveModule {
  const body = code
    .replace(/^import \* as rt from "@weave\/runtime";/m, "")
    .replaceAll("export const ", "const ")
    .replaceAll("export function ", "function ");

  // Strict mode, as in the ES modules emitted by `weave build`
  const factory = new Function(
    "rt",
    `"use strict";\n${body}\nreturn { appMeta, schema, createProgram, mount };`
  );
  return factory(rt) as CompiledWeaveModule;
}
