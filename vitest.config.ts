import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@weave/crdt": resolve(process.cwd(), "packages/crdt/src/index.ts"),
      "@weave/compiler": resolve(process.cwd(), "packages/compiler/src/index.ts"),
      "@weave/runtime": resolve(process.cwd(), "packages/runtime/src/index.ts"),
      "@weave/relay": resolve(process.cwd(), "packages/relay/src/index.ts"),
      "@weave/cli": resolve(process.cwd(), "packages/cli/src/index.ts")
    }
  },
  test: {
    include: ["packages/*/tests/**/*.test.ts"]
  }
});
