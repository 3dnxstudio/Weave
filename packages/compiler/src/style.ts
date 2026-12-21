import type { Diagnostic, SourceSpan } from "./types.js";

/**
 * Compiles a `style { ... }` block: plain CSS whose selectors are component names (`card`), classes given
 * with `class:` (`.urgent`) and states (`:hover`).
 *
 * A style must stay inside its app and never load anything: a program may come from a share link, and an
 * image of another site would tell it who opens the app, and when. Values are therefore checked against a
 * list of allowed functions, and escapes, which could hide a name such as `url`, are refused.
 */

/** Built-in components, which a style can also select. `app` is the whole app: only a style can name it. */
export const COMPONENTS: ReadonlySet<string> = new Set([
  "app",
  "header",
  "main",
  "section",
  "row",
  "col",
  "grid",
  "card",
  "canvas",
  "viewport",
  "rect",
  "ellipse",
  "line",
  "arrow",
  "frame",
  "title",
  "text",
  "image",
  "badge",
  "tag",
  "avatar",
  "button",
  "input",
  "textarea",
  "checkbox",
  "slider",
  "select",
  "divider",
  "spacer",
  "empty",
  "modal",
  "drawer",
  "cursor",
  "stage",
  "sprite",
  "status_bar"
]);

const STATES: ReadonlySet<string> = new Set([
  ":hover",
  ":focus",
  ":focus-visible",
  ":focus-within",
  ":active",
  ":disabled",
  ":checked",
  "::placeholder",
  "::backdrop"
]);

const FUNCTIONS: ReadonlySet<string> = new Set([
  "var",
  "calc",
  "min",
  "max",
  "clamp",
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color-mix",
  "light-dark",
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
  "translate",
  "translatex",
  "translatey",
  "scale",
  "scalex",
  "scaley",
  "rotate",
  "skew",
  "blur",
  "brightness",
  "contrast",
  "saturate",
  "grayscale",
  "opacity",
  "drop-shadow",
  "cubic-bezier",
  "steps",
  "repeat",
  "minmax",
  "fit-content",
  "polygon",
  "circle",
  "ellipse",
  "inset"
]);

const COMPOUND = /^([A-Za-z_]+)?((?:\.[A-Za-z_][\w-]*)*)((?:::?[a-z-]+)*)$/;

/** False when a quote or a parenthesis is left open: it would swallow the rules that follow. */
function isBalanced(value: string): boolean {
  const text = value.replace(/"[^"\n]*"|'[^'\n]*'/g, "");
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0 && !/["']/.test(text);
}

export interface CompiledStyle {
  css: string;
  diagnostics: Diagnostic[];
}

/** Compiles the text between the braces of a `style` block, which starts at `start` in the source. */
export function compileStyle(text: string, start: SourceSpan): CompiledStyle {
  const diagnostics: Diagnostic[] = [];
  // Comments become spaces, so that positions stay right
  const source = text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));

  const report = (at: number, length: number, message: string, hint?: string): void => {
    const before = text.slice(0, at).split("\n");
    diagnostics.push({
      code: "E009",
      severity: "error",
      message,
      hint,
      span: {
        line: start.line + before.length - 1,
        column: before.length === 1 ? start.column + at : before[before.length - 1]!.length + 1,
        offset: start.offset + at,
        length: Math.max(1, length)
      }
    });
  };

  /** First position from `from` where `stop` holds, outside of quotes and parentheses. */
  const find = (from: number, to: number, stop: (ch: string) => boolean): number => {
    let quote = "";
    let depth = 0;
    for (let i = from; i < to; i++) {
      const ch = source[i]!;
      if (quote) {
        if (ch === quote || ch === "\n") quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (depth === 0 && stop(ch)) {
        return i;
      } else if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth = Math.max(0, depth - 1);
      }
    }
    return -1;
  };

  const matchingBrace = (open: number, to: number): number => {
    let depth = 0;
    return find(open, to, (ch) => {
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      return ch === "}" && depth === 0;
    });
  };

  const compileSelector = (selector: string, at: number): string | null => {
    const parts = selector.trim().split(/\s+/);
    const compiled: string[] = [];
    for (const part of parts) {
      const match = COMPOUND.exec(part);
      if (!match || part === "") {
        report(
          at,
          selector.length,
          `Unsupported selector '${selector.trim()}'.`,
          "Use component names, .classes and states such as :hover, separated by spaces (e.g. card.urgent button:hover)."
        );
        return null;
      }
      const [, tag = "", classes = "", states = ""] = match;
      if (tag && !COMPONENTS.has(tag)) {
        report(
          at,
          selector.length,
          `Unknown component '${tag}' in a style.`,
          /^[A-Z]/.test(tag) ? "Give a class to what your component contains, and style this class." : undefined
        );
        return null;
      }
      const unknownState = states.match(/::?[a-z-]+/g)?.find((state) => !STATES.has(state));
      if (unknownState || (!tag && !classes)) {
        report(at, selector.length, `Unsupported selector '${unknownState ?? part}'.`, `Available states: ${[...STATES].join(", ")}.`);
        return null;
      }
      // Classes of an app have their own prefix, so that they cannot match the internal ones
      compiled.push((tag && `.wv-${tag.replaceAll("_", "-")}`) + classes.replaceAll(".", ".c-") + states);
    }
    if (!/^app\b/.test(parts[0]!)) compiled.unshift(".wv-app");
    return compiled.join(" ");
  };

  const compileDeclaration = (declaration: string, at: number): string | null => {
    const colon = declaration.indexOf(":");
    const name = declaration.slice(0, colon).trim();
    const value = declaration.slice(colon + 1).trim();
    if (colon === -1 || !value || !/^(--[A-Za-z][\w-]*|-?[a-z][a-z-]*)$/.test(name)) {
      report(at, declaration.length, `Expected 'property: value', found '${declaration.trim()}'.`);
      return null;
    }
    const checked = value.replace(/\s*!important$/, "");
    const unknown = Array.from(checked.matchAll(/([A-Za-z-]*)\s*\(/g), (m) => m[1]!).find(
      (fn) => fn !== "" && !FUNCTIONS.has(fn.toLowerCase())
    );
    if (unknown !== undefined) {
      report(at, declaration.length, `'${unknown}()' is not available in a style.`, "A style cannot load files or run code.");
      return null;
    }
    if (!isBalanced(checked) || /[\\{}<>@!]/.test(checked) || name === "behavior" || name === "-moz-binding") {
      report(at, declaration.length, `Unsupported value for '${name}'.`);
      return null;
    }
    return `${name}: ${value.replace(/\s+/g, " ")};`;
  };

  const compileDeclarations = (from: number, to: number): string => {
    const compiled: string[] = [];
    let at = from;
    while (at < to) {
      const end = find(at, to, (ch) => ch === ";");
      const raw = source.slice(at, end === -1 ? to : end);
      const start = at + raw.length - raw.trimStart().length;
      const declaration = raw.trim() && compileDeclaration(raw.trim(), start);
      if (declaration) compiled.push(declaration);
      if (end === -1) break;
      at = end + 1;
    }
    return compiled.join(" ");
  };

  /** Steps of an animation: `from { ... } 40% { ... } to { ... }`. */
  const compileSteps = (from: number, to: number): string => {
    let css = "";
    let at = from;
    for (;;) {
      while (at < to && /\s/.test(source[at]!)) at++;
      if (at >= to) return css;
      const open = find(at, to, (ch) => ch === "{");
      const close = open === -1 ? -1 : matchingBrace(open, to);
      const step = source.slice(at, open === -1 ? to : open).trimEnd();
      if (close === -1 || !/^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/.test(step)) {
        report(at, step.length, "Expected a step such as 'from { opacity: 0; }' or '50% { ... }'.");
        return css;
      }
      css += `${step.replace(/\s+/g, " ")} { ${compileDeclarations(open + 1, close)} }\n`;
      at = close + 1;
    }
  };

  const compileRules = (from: number, to: number, inMedia: boolean): string => {
    let css = "";
    let at = from;
    for (;;) {
      while (at < to && /\s/.test(source[at]!)) at++;
      if (at >= to) return css;

      const open = find(at, to, (ch) => ch === "{");
      const close = open === -1 ? -1 : matchingBrace(open, to);
      if (close === -1) {
        report(at, source.slice(at, to).trimEnd().length, "Expected a rule such as 'card { color: red; }'.");
        return css;
      }
      const prelude = source.slice(at, open).trimEnd();
      if (!prelude.startsWith("@")) {
        let offset = at;
        const selectors = prelude.split(",").map((selector) => {
          const compiled = compileSelector(selector, offset);
          offset += selector.length + 1;
          return compiled;
        });
        css += `${selectors.join(", ")} { ${compileDeclarations(open + 1, close)} }\n`;
      } else if (!inMedia && /^@keyframes\s+(?!wv-)[a-z][\w-]*$/i.test(prelude)) {
        css += `${prelude.replace(/\s+/g, " ")} {\n${compileSteps(open + 1, close)}}\n`;
      } else if (inMedia || !/^@media\s[\w\s().:,<>=-]+$/.test(prelude)) {
        report(
          at,
          prelude.length,
          `'${prelude.split(/\s/)[0]}' is not supported here.`,
          "Only '@media (...) { ... }' and '@keyframes name { ... }' are available, at the top level."
        );
      } else {
        css += `${prelude.replace(/\s+/g, " ")} {\n${compileRules(open + 1, close, true)}}\n`;
      }
      at = close + 1;
    }
  };

  const css = compileRules(0, source.length, false);
  return { css: diagnostics.length > 0 ? "" : css, diagnostics };
}
