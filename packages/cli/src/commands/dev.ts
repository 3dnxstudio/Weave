import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { basename, resolve } from "node:path";
import { attachRelayToHttpServer } from "@weave/relay";
import { bundleWeaveToHtml } from "../bundler.js";

export interface DevServerOptions {
  port?: number;
  host?: string;
  /** Always encrypt the rooms, with a key in their link. */
  e2e?: boolean;
  /** Connect the browsers directly when possible. */
  p2p?: boolean;
  iceServers?: string[];
}

export interface RunningDevServer {
  readonly port: number;
  readonly localUrl: string;
  readonly lanUrls: string[];
  readonly relayUrl: string;
  /** Link of an encrypted room, with a new key, when `e2e` is on. Only works on this machine. */
  readonly encryptedUrl?: string;
  close(): Promise<void>;
}

function getLanIpv4Addresses(): string[] {
  const nets = networkInterfaces();
  const out: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === "IPv4" && !net.internal) {
        out.push(net.address);
      }
    }
  }
  return out;
}

/**
 * Starts a local HTTP dev server + embedded schema-blind WebSocket relay on the same port.
 * Recompiles the `.wv` file on demand so browser refreshes reflect edits immediately,
 * and binds on 0.0.0.0 by default so phones on the same Wi-Fi can join via LAN IP.
 */
export async function startDevServer(
  filePath: string,
  options: DevServerOptions = {}
): Promise<RunningDevServer> {
  const absPath = resolve(filePath);
  const fileName = basename(absPath);
  const host = options.host ?? "0.0.0.0";
  const requestedPort = options.port ?? 3000;

  const httpServer: HttpServer = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://localhost");
    if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
      let source: string;
      try {
        source = readFileSync(absPath, "utf8");
      } catch (err) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end(`Failed to read ${absPath}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }

      void bundleWeaveToHtml(source, {
        fileName,
        relayUrl: "auto",
        e2e: options.e2e,
        p2p: options.p2p,
        iceServers: options.iceServers,
        persist: true,
        minify: false
      }).then((result) => {
        if (!result.ok) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<!doctype html><html><body style="margin:0;padding:24px;background:#0b1120;color:#fca5a5;font-family:monospace;white-space:pre-wrap"><h2>Weave Compile Error</h2>${result.diagnosticsText
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")}</body></html>`
          );
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(result.html);
      });
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found\n");
  });

  const relay = attachRelayToHttpServer(httpServer, { path: "/__weave_ws" });

  await new Promise<void>((resolveReady, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off("error", reject);
      resolveReady();
    });
  });

  const port = (httpServer.address() as AddressInfo).port;
  const localUrl = `http://localhost:${port}`;
  const lanUrls = getLanIpv4Addresses().map((ip) => `http://${ip}:${port}`);
  const relayUrl = `ws://localhost:${port}/__weave_ws`;

  return {
    port,
    localUrl,
    lanUrls,
    relayUrl,
    encryptedUrl: options.e2e ? `${localUrl}/#key=${randomBytes(32).toString("base64url")}` : undefined,
    async close(): Promise<void> {
      await relay.close();
      await new Promise<void>((resolveClose, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolveClose()));
      });
    }
  };
}
