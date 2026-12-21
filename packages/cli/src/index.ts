import { buildFile } from "./commands/build.js";
import { checkFile, checkSource } from "./commands/check.js";
import { startDevServer } from "./commands/dev.js";
import { terminalQr } from "./qr.js";

export * from "./bundler.js";
export { loadImages, type LoadedImages } from "./images.js";
export * from "./commands/check.js";
export * from "./commands/build.js";
export * from "./commands/dev.js";
export { terminalQr } from "./qr.js";

function parseFlag(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) {
    return argv[idx + 1];
  }
  return undefined;
}

const USAGE = `Usage: weave <command> <file.wv> [options]

Commands:
  check <file.wv>                      Type-check & infer CRDT schema
  build <file.wv> [--out dist/app.html] [--relay wss://...] [--e2e] [--p2p]
                                       Build a standalone single-file HTML app
  dev <file.wv> [--port 3000] [--e2e] [--p2p]
                                       Start local dev server + WebSocket relay (LAN-ready).
                                       Open pages reload when the file is saved

  --e2e          Always encrypt the rooms, with a key in their link that the relay never sees
  --p2p          Connect the browsers directly, which shows their IP address to the others in the room.
                 The relay puts them in touch, and remains the fallback
  --ice <urls>   STUN servers for --p2p across networks, separated by commas (none by default)`;

/** Options shared by `build` and `dev`. */
const networkOptions = (argv: string[]) => ({
  e2e: argv.includes("--e2e"),
  p2p: argv.includes("--p2p"),
  iceServers: parseFlag(argv, "--ice")?.split(",")
});

/** Runs the Weave CLI command and returns a process exit code. */
export async function runCli(argv: string[]): Promise<number> {
  const [command, target, ...rest] = argv;

  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }

  if (!target) {
    console.error(`Missing <file.wv> argument.\n\n${USAGE}`);
    return 1;
  }

  if (command === "check") {
    try {
      const res = checkFile(target);
      console.log(res.output);
      return res.ok ? 0 : 1;
    } catch (err) {
      console.error(`Failed to read '${target}': ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  if (command === "build") {
    const outFile = parseFlag(rest, "--out") ?? parseFlag(rest, "-o");
    const relayUrl = parseFlag(rest, "--relay");
    try {
      const res = await buildFile(target, { outFile, relayUrl, ...networkOptions(rest) });
      console.log(res.output);
      return res.ok ? 0 : 1;
    } catch (err) {
      console.error(`Build failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  if (command === "dev") {
    const portArg = parseFlag(rest, "--port") ?? parseFlag(rest, "-p");
    const port = portArg ? Number(portArg) : 3000;
    try {
      const onReload = (pages: number): void => {
        const time = new Date().toLocaleTimeString();
        console.log(`  ${time}  ${target} changed, ${pages} open page${pages === 1 ? "" : "s"} reloading`);
      };
      const srv = await startDevServer(target, { port, ...networkOptions(rest), onReload });
      console.log(`\nWeave dev server running for ${target}`);
      console.log(`  Local:   ${srv.encryptedUrl ?? srv.localUrl}`);
      if (srv.encryptedUrl) {
        console.log("  Network: not available with --e2e, as browsers only encrypt on HTTPS pages and on localhost");
      } else {
        for (const lan of srv.lanUrls) console.log(`  Network: ${lan}`);
      }
      console.log(`  Relay:   ${srv.relayUrl}\n`);
      const [phoneUrl] = srv.lanUrls;
      if (phoneUrl && !srv.encryptedUrl && process.stdout.isTTY) {
        console.log(`Scan with a phone on the same Wi-Fi, to open ${phoneUrl}\n\n${terminalQr(phoneUrl)}\n`);
      }
      console.log("Press Ctrl+C to stop.");

      await new Promise<void>((resolveStop) => {
        const stop = () => {
          void srv.close().finally(() => resolveStop());
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      return 0;
    } catch (err) {
      console.error(`Failed to start dev server: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  }

  console.error(`Unknown command '${command}'.\n\n${USAGE}`);
  return 1;
}

export { checkSource };
