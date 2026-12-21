import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { compile } from "@weave/compiler";
import { attachRelayToHttpServer } from "@weave/relay";
import { bundleWeaveToHtml, reloadScript } from "../bundler.js";
import { loadImages } from "../images.js";

export interface DevServerOptions {
  port?: number;
  host?: string;
  /** Always encrypt the rooms, with a key in their link. */
  e2e?: boolean;
  /** Connect the browsers directly when possible. */
  p2p?: boolean;
  iceServers?: string[];
  /** Called when the file has changed, with the number of open pages, which all reload. */
  onReload?: (pages: number) => void;
}

export interface RunningDevServer {
  readonly port: number;
  readonly localUrl: string;
  /** Addresses for the other devices of the network, the most likely to work first. */
  readonly lanUrls: string[];
  readonly relayUrl: string;
  /** Link of an encrypted room, with a new key, when `e2e` is on. Only works on this machine. */
  readonly encryptedUrl?: string;
  close(): Promise<void>;
}

/** Adapters of virtual machines, containers and VPNs, that a phone cannot reach. */
const VIRTUAL = /^(vEthernet|VirtualBox|VMware|docker|br-|veth|virbr|utun|tun|tap|zt|Tailscale|ZeroTier|WSL)/i;

/** IPv4 addresses of this machine on its networks, the most likely to be shared with a phone first. */
export function lanAddresses(nets: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const rank = (name: string, address: string): number =>
    VIRTUAL.test(name) || address.startsWith("169.254.") ? 2 : address.startsWith("192.168.") ? 0 : 1;
  return Object.entries(nets)
    .flatMap(([name, entries = []]) => entries.map((net) => ({ ...net, rank: rank(name, net.address) })))
    .filter((net) => net.family === "IPv4" && !net.internal)
    .sort((a, b) => a.rank - b.rank)
    .map((net) => net.address);
}

/**
 * Starts a local HTTP dev server + embedded schema-blind WebSocket relay on the same port.
 * Open pages reload when the `.wv` file is saved, and keep what they have stored.
 * Binds on 0.0.0.0 by default so phones on the same Wi-Fi can join via LAN IP.
 */
export async function startDevServer(
  filePath: string,
  options: DevServerOptions = {}
): Promise<RunningDevServer> {
  const absPath = resolve(filePath);
  const fileName = basename(absPath);
  const host = options.host ?? "0.0.0.0";
  const requestedPort = options.port ?? 3000;
  const folder = dirname(absPath);
  /** Changes with the program, its images, and the options of the server. */
  const versionOf = (source: string): string => {
    const { e2e, p2p, iceServers } = options;
    const images = loadImages(compile(source), folder);
    follow([folder, ...images.folders]);
    return createHash("sha256").update(JSON.stringify([source, images.stamp, e2e, p2p, iceServers])).digest("base64url");
  };

  // Folders, since many editors save by replacing the file. A save gives several events
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const follow = (folders: string[]): void => {
    for (const each of folders) {
      if (watchers.has(each) || !existsSync(each)) continue;
      const watcher = watch(each, () => {
        clearTimeout(timer);
        timer = setTimeout(checkFile, 50);
      });
      watcher.on("error", () => {}); // The folder was deleted: there is nothing to follow any more
      watchers.set(each, watcher);
    }
  };

  const httpServer: HttpServer = createServer((req, res) => {
    // Not `new URL`, which fails on some of the addresses that a client can ask for
    const pathname = req.url?.split("?")[0];
    if (pathname === "/" || pathname === "/index.html") {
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
        folder,
        relayUrl: "auto",
        e2e: options.e2e,
        p2p: options.p2p,
        iceServers: options.iceServers,
        persist: true,
        minify: false,
        reloadVersion: versionOf(source)
      }).then((result) => {
        const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
        if (!result.ok) {
          res.writeHead(200, headers);
          res.end(
            `<!doctype html><html><head><link rel="icon" href="data:," /></head><body style="margin:0;padding:24px;background:#0b1120;color:#fca5a5;font-family:monospace;white-space:pre-wrap"><h2>Weave Compile Error</h2>${result.diagnosticsText
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")}<script>${reloadScript(versionOf(source))}</script></body></html>`
          );
          return;
        }
        res.writeHead(200, headers);
        res.end(result.html);
      });
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found\n");
  });

  const relay = attachRelayToHttpServer(httpServer, { path: "/__weave_ws", allowedOrigins: "same" });

  const pages = new Set<{ send(version: string): void }>();
  let version = "";
  const checkFile = (): void => {
    let source = "";
    try {
      source = readFileSync(absPath, "utf8");
    } catch {
      // Being replaced by the editor: another event follows
    }
    if (!source || versionOf(source) === version) return;
    const isFirst = version === "";
    version = versionOf(source);
    for (const page of pages) page.send(version);
    if (!isFirst) options.onReload?.(pages.size);
  };
  checkFile();

  relay.wss.on("connection", (page, req) => {
    if (!req.url?.endsWith("?reload")) return;
    checkFile(); // The page may be more recent than the last check
    pages.add(page);
    page.on("close", () => pages.delete(page));
    page.send(version);
  });

  await new Promise<void>((resolveReady, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => {
      httpServer.off("error", reject);
      resolveReady();
    });
  });

  const port = (httpServer.address() as AddressInfo).port;
  const localUrl = `http://localhost:${port}`;
  const lanUrls = lanAddresses().map((ip) => `http://${ip}:${port}`);
  const relayUrl = `ws://localhost:${port}/__weave_ws`;

  return {
    port,
    localUrl,
    lanUrls,
    relayUrl,
    encryptedUrl: options.e2e ? `${localUrl}/#key=${randomBytes(32).toString("base64url")}` : undefined,
    async close(): Promise<void> {
      for (const watcher of watchers.values()) watcher.close();
      clearTimeout(timer);
      await relay.close();
      await new Promise<void>((resolveClose, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolveClose()));
      });
    }
  };
}
