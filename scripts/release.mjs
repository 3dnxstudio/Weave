// Release helper, without dependencies so that CI can run it before `npm ci`.
//
//   npm run release -- prepare 0.3.0   sets this version everywhere and dates the changelog
//   npm run release -- notes           prints the changelog section of the current version
//
// `notes` fails when the packages disagree on the version or when the changelog has no section for it.
// CI runs it on every pull request, then uses its output as the text of the GitHub release.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(resolve(root, file), "utf8");
const readJson = (file) => JSON.parse(read(file));
const writeJson = (file, value) => writeFileSync(resolve(root, file), `${JSON.stringify(value, null, 2)}\n`);

const packageDirs = readdirSync(resolve(root, "packages")).map((name) => `packages/${name}`);
const version = readJson("package.json").version;

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

/** Every place holding the version: each manifest and its copy in the lockfile, with internal dependencies. */
function versionedManifests(lock) {
  return [
    { label: "package-lock.json", manifest: lock },
    { label: "package-lock.json (root)", manifest: lock.packages[""] },
    ...packageDirs.map((dir) => ({ label: `package-lock.json (${dir})`, manifest: lock.packages[dir] }))
  ];
}

function internalDependencies(manifest) {
  return Object.keys(manifest.dependencies ?? {}).filter((name) => name.startsWith("@weave/"));
}

function setVersion(manifest, next) {
  manifest.version = next;
  for (const name of internalDependencies(manifest)) manifest.dependencies[name] = next;
}

/** Text between the heading of a changelog section and the next section (or the links at the end). */
function changelogSection(changelog, name) {
  const heading = `## [${name}]`;
  const start = changelog.indexOf(`\n${heading}`);
  if (start === -1) return null;
  const body = changelog.slice(changelog.indexOf("\n", start + 1) + 1);
  const end = body.search(/^(## \[|\[[^\]]+\]: )/m);
  return (end === -1 ? body : body.slice(0, end)).trim();
}

function prepare(next) {
  if (!/^\d+\.\d+\.\d+$/.test(next ?? "")) fail("give the new version, e.g. `npm run release -- prepare 0.3.0`.");
  const order = next.split(".").map((part, i) => Number(part) - Number(version.split(".")[i])).find((d) => d !== 0);
  if (!(order > 0)) fail(`${next} is not above the current version, ${version}.`);

  // Check the changelog before writing anything
  const changelog = read("CHANGELOG.md");
  const unreleased = changelogSection(changelog, "Unreleased") ?? fail("the changelog has no [Unreleased] section.");
  const plannedAt = unreleased.search(/^### Planned/m);
  const changes = (plannedAt === -1 ? unreleased : unreleased.slice(0, plannedAt)).trim();
  const planned = plannedAt === -1 ? "" : `${unreleased.slice(plannedAt).trim()}\n\n`;
  if (!changes) fail("the [Unreleased] section is empty: there is nothing to release.");
  const link = changelog.match(/^\[Unreleased\]: (.+)\/compare\/.+$/m) ?? fail("the changelog has no [Unreleased] link.");

  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(
    resolve(root, "CHANGELOG.md"),
    changelog
      .replace(unreleased, () => `${planned}## [${next}] - ${date}\n\n${changes}`)
      .replace(
        link[0],
        () => `[Unreleased]: ${link[1]}/compare/v${next}...HEAD\n[${next}]: ${link[1]}/compare/v${version}...v${next}`
      )
  );

  for (const file of ["package.json", ...packageDirs.map((dir) => `${dir}/package.json`)]) {
    const manifest = readJson(file);
    setVersion(manifest, next);
    writeJson(file, manifest);
  }
  const lock = readJson("package-lock.json");
  for (const { manifest } of versionedManifests(lock)) setVersion(manifest, next);
  writeJson("package-lock.json", lock);

  console.log(`Version ${version} -> ${next}. Review the changelog, then open a pull request: merging it publishes v${next}.`);
}

function notes() {
  const manifests = [
    ...packageDirs.map((dir) => ({ label: `${dir}/package.json`, manifest: readJson(`${dir}/package.json`) })),
    ...versionedManifests(readJson("package-lock.json"))
  ];
  for (const { label, manifest } of manifests) {
    const found = [manifest.version, ...internalDependencies(manifest).map((name) => manifest.dependencies[name])];
    const other = found.find((value) => value !== version);
    if (other) fail(`${label} uses version ${other}, but package.json says ${version}.`);
  }
  console.log(changelogSection(read("CHANGELOG.md"), version) || fail(`the changelog has no section for ${version}.`));
}

const [command, argument] = process.argv.slice(2);
if (command === "prepare") prepare(argument);
else if (command === "notes") notes();
else fail("unknown command. Use `prepare <version>` or `notes`.");
