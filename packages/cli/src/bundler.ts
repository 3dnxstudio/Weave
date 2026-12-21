import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, formatDiagnostics, type CompileResult } from "@weave/compiler";
import { build as esbuild } from "esbuild";
import { loadImages } from "./images.js";

export interface BundleHtmlOptions {
  fileName?: string;
  /** Folder of the program, where its images are. Without it, they are missing. */
  folder?: string;
  /** Optional WebSocket relay URL (or `"auto"` in dev mode to connect to `ws://<host>/__weave_ws`). */
  relayUrl?: string | "auto";
  /** Give a key to the rooms opened without one, so that they are always encrypted. Needs a relay. */
  e2e?: boolean;
  /** Connect the browsers directly when possible. Needs a relay, to put them in touch and as a fallback. */
  p2p?: boolean;
  /** STUN servers helping browsers of different networks to find each other (e.g. `stun:stun.example.com`). */
  iceServers?: string[];
  /** Enable IndexedDB offline persistence in the generated app (default: true). */
  persist?: boolean;
  /** Minify the inlined JS bundle (default: true). */
  minify?: boolean;
  /** Version of the program, for a page that reloads by itself when `weave dev` has another one. */
  reloadVersion?: string;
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
  // Installed from npm
  return createRequire(import.meta.url).resolve(`@weave/${pkgDir}`);
}

function escapeHtmlTitle(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Reloads the page when the dev server has another version of the program. It gives its version to every page
 * that connects, so one that was asleep, or open while the server was restarted, catches up too.
 */
export const reloadScript = (version: string, beforeReload = ""): string => `
(function follow() {
  const socket = new WebSocket(location.origin.replace("http", "ws") + "/__weave_ws?reload");
  socket.onmessage = async ({ data }) => {
    if (data === ${JSON.stringify(version)}) return;
    ${beforeReload}
    location.reload();
  };
  socket.onclose = () => setTimeout(follow, 1000);
})();
`;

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
  const { images, diagnostics } = options.folder ? loadImages(compileResult, options.folder) : { images: {}, diagnostics: [] };
  const diagnosticsText = formatDiagnostics(source, [...compileResult.diagnostics, ...diagnostics], fileName);

  if (!compileResult.ok || diagnostics.length > 0) {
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

  // A key in the link is always used, even if the app was not built with --e2e
  const encryption = relayUrl
    ? `
  let key = rt.roomKeyFromHash(location.hash);
  if (!key && ${options.e2e === true}) {
    key = rt.generateRoomKey();
    history.replaceState(null, "", "#key=" + key);
  }
  if (key) {
    const encrypted = await rt.EncryptedTransport.create(transport, key);
    transport = encrypted;
    room += "~" + encrypted.fingerprint; // Keeps apart what rooms of the same name have saved
  }
  addEventListener("hashchange", () => location.reload());
`
    : "";

  // Over the encrypted transport, so that the relay cannot read what puts the browsers in touch either
  const direct =
    relayUrl && options.p2p
      ? `
  transport = new rt.WebRTCTransport(transport, {
    iceServers: ${JSON.stringify((options.iceServers ?? []).map((urls) => ({ urls })))}
  });
`
      : "";

  // Outside of the encryption: what the tabs of a browser tell each other does not leave it
  const tabs = relayUrl
    ? `
  transport = new rt.OfflineTabsTransport(transport);
`
    : "";

  const entrySource = `
import * as rt from "@weave/runtime";
${compileResult.code.replace(/^import \* as rt from "@weave\/runtime";/m, "")}

const root = document.getElementById("weave-root");
const params = new URLSearchParams(location.search);

let app;
async function start() {
  let room = params.get("room") || appMeta.room;
  let transport = ${transportExpr};
${encryption}${direct}${tabs}
  ({ app } = mount(root, {
    room,
    nodeId: "peer-" + Math.random().toString(36).slice(2, 12),
    identity: rt.browserIdentity(params.get("name")),
    transport,
    storage: ${storageExpr},
    images: ${JSON.stringify(images)}
  }));
}

start().catch((error) => {
  console.warn(error);
  root.style.cssText = "padding: 24px; font: 16px/1.5 system-ui, sans-serif";
  root.textContent = error instanceof Error ? error.message : String(error);
});
${options.reloadVersion ? reloadScript(options.reloadVersion, "await app?.flushStorage();") : ""}`;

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
    <link rel="icon" href="data:," />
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
