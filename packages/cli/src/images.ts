import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { IMAGE_TYPES, type CompileResult, type Diagnostic } from "@weave/compiler";

/** Everything is in a single page: a photo straight from a camera would make it slow to open. */
const MAX_BYTES = 5 * 1024 * 1024;

export interface LoadedImages {
  /** Name in the program, then content as an address that needs no request. */
  images: Record<string, string>;
  diagnostics: Diagnostic[];
  /** Changes with the files. */
  stamp: string;
  /** Folders where these files are, or should be. */
  folders: string[];
}

/** Reads the images that a program names, from its folder. */
export function loadImages({ images: uses }: CompileResult, folder: string): LoadedImages {
  const root = realpathSync.native(folder);
  const images: Record<string, string> = {};
  const diagnostics: Diagnostic[] = [];
  const stamps: string[] = [];
  const folders = new Set<string>();

  for (const { name, isRequired, span } of uses) {
    const refuse = (message: string, hint: string): void => {
      if (isRequired) diagnostics.push({ code: "E012", severity: "error", message, hint, span });
    };
    const path = join(root, name);
    folders.add(dirname(path));
    try {
      const found = relative(root, realpathSync.native(path)).split(sep).join("/");
      if (found.startsWith("../") || found === ".." || /^[a-z]:/i.test(found)) {
        refuse(`The image '${name}' is outside of the folder of the program.`, "Copy it next to the program.");
        continue;
      }
      if (found !== name && found.toLowerCase() === name.toLowerCase()) {
        refuse(`The image '${name}' is called '${found}'.`, "Other systems tell capital letters apart: use the same ones.");
        continue;
      }
      const { size, mtimeMs } = statSync(path);
      stamps.push(`${name} ${size} ${mtimeMs}`);
      if (size > MAX_BYTES) {
        refuse(`The image '${name}' is too large: ${(size / 1024 / 1024).toFixed(1)} MB.`, "Make it smaller than 5 MB: it is a part of the page.");
        continue;
      }
      images[name] = `data:${IMAGE_TYPES[extname(name).slice(1).toLowerCase()]!};base64,${readFileSync(path).toString("base64")}`;
    } catch {
      refuse(`The image '${name}' was not found.`, "It must be in the folder of the program, or in a folder below.");
    }
  }
  return { images, diagnostics, stamp: stamps.join("\n"), folders: Array.from(folders) };
}
