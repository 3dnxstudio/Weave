// Puts the extension and its server, with everything they use, in two files. `weave.vsix` needs nothing else.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ["src/extension.ts", "src/server.ts"],
  outdir: "build",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  minify: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  // The sources, so that nothing has to be built before
  alias: {
    "@weave/compiler": resolve(root, "../compiler/src/index.ts"),
    "@weave/crdt": resolve(root, "../crdt/src/index.ts")
  },
  metafile: true
});

/** The licenses of these libraries ask to be given with every copy of them. */
const folders = new Set(
  Object.keys(metafile.inputs).flatMap((file) => file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0] ?? [])
);
const notices = Array.from(folders, (folder) => {
  const path = resolve(root, folder);
  const { name, version } = JSON.parse(readFileSync(resolve(path, "package.json"), "utf8"));
  const license = readdirSync(path).find((file) => /^licen[cs]e/i.test(file));
  if (!license) throw new Error(`${name} has no license file`);
  return `${name} ${version}\n\n${readFileSync(resolve(path, license), "utf8").trim()}\n`;
});
writeFileSync(resolve(root, "build/THIRD-PARTY-NOTICES.txt"), notices.sort().join(`\n${"-".repeat(80)}\n\n`));
