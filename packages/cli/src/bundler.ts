import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, formatDiagnostics, type CompileResult } from "@weave/compiler";
import { build as esbuild } from "esbuild";

export interface BundleHtmlOptions {
  fileName?: string;
  /** Optional WebSocket relay URL (or `"auto"` in dev mode to connect to `ws://<host>/__weave_ws`). */
  relayUrl?: string | "auto";
  /** Enable IndexedDB offline persistence in the generated app (default: true). */
  persist?: boolean;
  /** Minify the inlined JS bundle (default: true). */
  minify?: boolean;
}

export interface BundleHtmlResult {
  ok: boolean;
  html: string;
  compileResult: CompileResult;
  diagnosticsText: string;
  bytes: number;
}

function resolveWorkspacePackage(pkgDir: string): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, `../../${pkgDir}/src/index.ts`),
    resolve(here, `../../${pkgDir}/dist/index.js`),
    resolve(here, `../../../${pkgDir}/src/index.ts`),
    resolve(here, `../../../${pkgDir}/dist/index.js`)
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return `@weave/${pkgDir}`;
}

function escapeHtmlTitle(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Compiles a `.wv` source string and bundles it with `@weave/runtime` and `@weave/crdt`
 * into a self-contained single-file HTML document.
 */
export async function bundleWeaveToHtml(
  source: string,
  options: BundleHtmlOptions = {}
): Promise<BundleHtmlResult> {
  const fileName = options.fileName ?? "app.wv";
  const compileResult = compile(source);
  const diagnosticsText = formatDiagnostics(source, compileResult.diagnostics, fileName);

  if (!compileResult.ok) {
    return {
      ok: false,
      html: "",
      compileResult,
      diagnosticsText,
      bytes: 0
    };
  }

  const persist = options.persist ?? true;
  const relayUrl = options.relayUrl;

  const transportExpr =
    relayUrl === "auto"
      ? `new rt.WebSocketRelayTransport((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/__weave_ws")`
      : typeof relayUrl === "string" && relayUrl.length > 0
        ? `new rt.WebSocketRelayTransport(${JSON.stringify(relayUrl)})`
        : `new rt.BroadcastChannelTransport()`;

  const storageExpr = persist ? `new rt.IndexedDBStorage()` : `undefined`;

  const entrySource = `
import * as rt from "@weave/runtime";
${compileResult.code.replace(/^import \* as rt from "@weave\/runtime";/m, "")}

const root = document.getElementById("weave-root");
const peerTag = Math.random().toString(36).slice(2, 6).toUpperCase();
const roomParam = new URLSearchParams(location.search).get("room") || undefined;
const nameParam = new URLSearchParams(location.search).get("name") || ("Peer " + peerTag);

mount(root, {
  room: roomParam,
  nodeId: "peer-" + peerTag.toLowerCase(),
  userName: nameParam,
  transport: ${transportExpr},
  storage: ${storageExpr}
});
`;

  const bundled = await esbuild({
    stdin: {
      contents: entrySource,
      resolveDir: process.cwd(),
      loader: "ts"
    },
    bundle: true,
    write: false,
    format: "iife",
    target: ["es2022"],
    minify: options.minify ?? true,
    alias: {
      "@weave/runtime": resolveWorkspacePackage("runtime"),
      "@weave/crdt": resolveWorkspacePackage("crdt")
    }
  });

  const jsCode = bundled.outputFiles?.[0]?.text ?? "";
  const titleMatch = compileResult.ast.app?.name ?? "Weave App";
  // Prevent accidental closing script tags inside string literals
  const safeJs = jsCode.replaceAll("</script>", "<\\/script>");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtmlTitle(titleMatch)}</title>
    <style>html, body, #weave-root { margin: 0; padding: 0; height: 100%; }</style>
  </head>
  <body>
    <div id="weave-root"></div>
    <script>${safeJs}</script>
  </body>
</html>
`;

  return {
    ok: true,
    html,
    compileResult,
    diagnosticsText,
    bytes: Buffer.byteLength(html, "utf8")
  };
}
