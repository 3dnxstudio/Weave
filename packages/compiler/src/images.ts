import type { ExprNode, ProgramNode, ViewNode } from "./ast.js";
import type { Diagnostic, SourceSpan } from "./types.js";

/** Formats that every browser shows. */
export const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml"
};

/** A text of the program that names an image: `weave build` puts this file in the page. */
export interface ImageUse {
  name: string;
  /** Given directly to `image(...)` or `sprite(image: ...)`: the file must be there. Elsewhere, it may be only a text. */
  isRequired: boolean;
  span: SourceSpan;
}

/**
 * True for a file next to the program, or in a folder below: `cat.png`, `cards/king.svg`. An address would make the
 * browser of everyone who opens the app call another site.
 */
export function isImageName(name: string): boolean {
  const parts = name.split("/");
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return Object.hasOwn(IMAGE_TYPES, extension) && parts.every((part) => /^[^\\:*?"<>|\u0000-\u001f]+$/.test(part) && !/^\.+$/.test(part));
}

/** Finds the images of a program, wherever their names are written: `image(card.picture)` can show any of them. */
export function findImages(program: ProgramNode): { images: ImageUse[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const required = new Set<ExprNode>();
  const direct = (expr: ExprNode | undefined): void => {
    if (expr?.kind !== "Literal") return;
    required.add(expr);
    if (typeof expr.value === "string" && isImageName(expr.value)) return;
    diagnostics.push({
      code: "E012",
      severity: "error",
      message: `${JSON.stringify(expr.value)} is not an image next to the program.`,
      hint: `Put the file in the folder of the program, and give its name, such as "cat.png". Formats: ${Object.keys(IMAGE_TYPES).join(", ")}.`,
      span: expr.span
    });
  };

  const visitView = (nodes: ViewNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "If") {
        visitView(node.consequent);
        visitView(node.alternate ?? []);
        continue;
      }
      if (node.kind === "Element") {
        const first = node.args.find((arg) => arg.kind === "PositionalArg");
        const named = node.args.find((arg) => arg.kind === "NamedArg" && arg.name === "image");
        if (node.tag === "image") {
          direct(first?.kind === "PositionalArg" ? first.expr : undefined);
          if (!first) {
            diagnostics.push({ code: "E008", severity: "error", message: "'image' needs the name of a file.", hint: 'For example: image("cat.png").', span: node.span });
          }
        }
        if (node.tag === "sprite") direct(named?.kind === "NamedArg" ? named.expr : undefined);
      }
      visitView(node.children);
    }
  };
  visitView(program.view?.children ?? []);
  for (const component of program.components) visitView(component.children);

  const images = new Map<string, ImageUse>();
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== "object") return;
    const literal = node as ExprNode;
    if (literal.kind === "Literal") {
      if (typeof literal.value !== "string" || !isImageName(literal.value)) return;
      const isRequired = required.has(literal);
      if (isRequired || !images.has(literal.value)) images.set(literal.value, { name: literal.value, isRequired, span: literal.span });
      return;
    }
    for (const value of Object.values(node)) if (value && typeof value === "object") collect(value);
  };
  collect([program.states, program.computeds, program.actions, program.components, program.view]);
  return { images: Array.from(images.values()), diagnostics };
}
