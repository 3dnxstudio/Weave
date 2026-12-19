import { resolve } from "node:path";
import { build, defineConfig, type Plugin, type Rollup } from "vite";

const repoRoot = resolve(__dirname, "../..");

const alias = {
  "@weave/crdt": resolve(repoRoot, "packages/crdt/src/index.ts"),
  "@weave/compiler": resolve(repoRoot, "packages/compiler/src/index.ts"),
  "@weave/runtime": resolve(repoRoot, "packages/runtime/src/index.ts")
};

/**
 * Bundles the script of the sandboxed frame as a classic `frame.js`. The frame has an opaque origin,
 * so loading it as an ES module would require CORS headers from every host serving the Playground.
 */
function sandboxFrame(): Plugin {
  const bundle = async (): Promise<string> => {
    const [output] = (await build({
      configFile: false,
      publicDir: false,
      logLevel: "warn",
      resolve: { alias },
      build: {
        write: false,
        lib: { entry: resolve(__dirname, "src/sandbox/frame.ts"), formats: ["iife"], name: "WeaveFrame" }
      }
    })) as Rollup.RollupOutput[];
    return output!.output[0].code;
  };

  return {
    name: "weave-sandbox-frame",
    configureServer(server) {
      let cached: Promise<string> | undefined;
      server.watcher.on("all", () => {
        cached = undefined;
      });
      server.middlewares.use("/frame.js", (_req, res, next) => {
        cached ??= bundle();
        cached.then((code) => {
          res.setHeader("content-type", "text/javascript");
          res.end(code);
        }, next);
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: "frame.js", source: await bundle() });
    }
  };
}

export default defineConfig({
  root: __dirname,
  base: "./",
  plugins: [sandboxFrame()],
  resolve: { alias },
  build: {
    outDir: resolve(__dirname, "dist-web"),
    emptyOutDir: true
  },
  server: {
    port: 4173,
    open: false
  }
});
