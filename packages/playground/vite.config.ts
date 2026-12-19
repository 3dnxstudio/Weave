import { resolve } from "node:path";
import { defineConfig } from "vite";

const repoRoot = resolve(__dirname, "../..");

export default defineConfig({
  root: __dirname,
  base: "./",
  resolve: {
    alias: {
      "@weave/crdt": resolve(repoRoot, "packages/crdt/src/index.ts"),
      "@weave/compiler": resolve(repoRoot, "packages/compiler/src/index.ts"),
      "@weave/runtime": resolve(repoRoot, "packages/runtime/src/index.ts")
    }
  },
  build: {
    outDir: resolve(__dirname, "dist-web"),
    emptyOutDir: true
  },
  server: {
    port: 4173,
    open: false
  }
});
