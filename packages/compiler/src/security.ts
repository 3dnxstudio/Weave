import type { ElementArg, ExprNode, ProgramNode, StmtNode, ViewNode } from "./ast.js";
import type { Diagnostic, SourceSpan } from "./types.js";

/**
 * Named arguments accepted by UI components. Everything else is refused: most are written to the DOM
 * with `setAttribute`, where a name such as `onclick` or `srcdoc` would turn a string into code.
 * Keep in sync with `SAFE_PROPS` in `@weave/runtime` (checked by `security.test.ts`), except for `bind`,
 * `class`, `draggable` and `open`, which have their own code and never become attributes.
 */
export const ALLOWED_NAMED_ARGS: ReadonlySet<string> = new Set([
  "bind",
  "class",
  "draggable",
  "open",
  "placeholder",
  "options",
  "min",
  "max",
  "step",
  "x",
  "y",
  "color",
  "label",
  "title",
  "disabled",
  "readonly",
  "hidden",
  "maxlength",
  "rows",
  "cols",
  "role"
]);

/** Arguments that only one component has. Like `bind`, they have their own code and never become attributes. */
export const OWN_ARGS: ReadonlyMap<string, readonly string[]> = new Map([
  ["stage", ["w", "h"]],
  ["card", ["w", "h"]],
  ["image", ["w", "h"]]
]);

const BOX_ARGS = ["x", "y", "w", "h", "color", "border", "thickness", "opacity", "label", "class", "on click", "on dblclick", "on drag"];
const LINE_ARGS = ["x1", "y1", "x2", "y2", "from", "to", "color", "thickness", "opacity", "class", "on click", "on dblclick", "on drag"];

/** Components drawn by their own code, with everything they accept. Nothing they receive becomes an attribute. */
export const CLOSED_COMPONENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["sprite", ["x", "y", "size", "color", "shape", "image", "label", "class"]],
  ["viewport", ["bind", "class", "on move", "on click", "on dblclick", "on lasso"]],
  ["frame", ["around", "color", "label", "on resize"]],
  ["rect", BOX_ARGS],
  ["ellipse", BOX_ARGS],
  ["line", LINE_ARGS],
  ["arrow", LINE_ARGS]
]);

/** Refuses what a component of `CLOSED_COMPONENTS` does not accept, and says what it does. */
function checkClosedArg(arg: ElementArg, tag: string, accepted: readonly string[]): Diagnostic | undefined {
  const name = arg.kind === "NamedArg" ? arg.name : arg.kind === "EventArg" ? `on ${arg.event}` : "";
  if (accepted.includes(name)) return undefined;
  const names = accepted.map((each) => (each.startsWith("on ") ? `'${each}'` : `'${each}:'`));
  return {
    code: "E008",
    severity: "error",
    message: `'${tag}' only accepts ${names.slice(0, -1).join(", ")} and ${names.at(-1)}.`,
    span: arg.span
  };
}

/**
 * Names leading from any value to its prototype or constructor, and from there to `Function`, which
 * evaluates strings as code. Names starting with `__` cover `__proto__` and `__defineGetter__`.
 * Same rule as `isForbiddenKey` in `@weave/runtime`, which checks keys computed at runtime.
 */
export function isForbiddenName(name: string): boolean {
  return name === "constructor" || name === "prototype" || name.startsWith("__");
}

/**
 * Refuses the programs that could escape the language and run arbitrary JavaScript.
 * Works on the whole AST, independently of name resolution, so that no expression is skipped.
 */
export function checkSecurity(program: ProgramNode): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  const checkName = (name: string, span: SourceSpan): void => {
    if (!isForbiddenName(name)) return;
    diagnostics.push({
      code: "E007",
      severity: "error",
      message: `The name '${name}' is reserved: it could give access to JavaScript internals.`,
      hint: "Use another name. 'constructor', 'prototype' and names starting with '__' are not allowed.",
      span
    });
  };

  const visitExpr = (expr: ExprNode): void => {
    switch (expr.kind) {
      case "Literal":
      case "Ident":
        return;
      case "Template":
        for (const part of expr.parts) {
          if (part.kind === "expr") visitExpr(part.expr);
        }
        return;
      case "Array":
        expr.elements.forEach(visitExpr);
        return;
      case "Object":
        for (const prop of expr.properties) {
          checkName(prop.key, prop.span);
          visitExpr(prop.value);
        }
        return;
      case "Member":
        visitExpr(expr.object);
        checkName(expr.property, expr.span);
        return;
      case "Index":
        visitExpr(expr.object);
        visitExpr(expr.index);
        if (expr.index.kind === "Literal") checkName(String(expr.index.value), expr.index.span);
        return;
      case "Unary":
        visitExpr(expr.operand);
        return;
      case "Binary":
        visitExpr(expr.left);
        visitExpr(expr.right);
        return;
      case "Lambda":
        visitExpr(expr.body);
        return;
      case "Call":
        visitExpr(expr.callee);
        expr.args.forEach(visitExpr);
        return;
      default:
        expr satisfies never;
    }
  };

  const visitStmt = (stmt: StmtNode): void => {
    switch (stmt.kind) {
      case "AssignStmt":
        visitExpr(stmt.target);
        visitExpr(stmt.value);
        return;
      case "IfStmt":
        visitExpr(stmt.condition);
        stmt.consequent.forEach(visitStmt);
        stmt.alternate?.forEach(visitStmt);
        return;
      case "BatchStmt":
        stmt.body.forEach(visitStmt);
        return;
      case "LetStmt":
        visitExpr(stmt.value);
        return;
      case "ForStmt":
        visitExpr(stmt.iterable);
        stmt.body.forEach(visitStmt);
        return;
      case "ExprStmt":
        visitExpr(stmt.expr);
        return;
      default:
        stmt satisfies never;
    }
  };

  // Arguments of a custom component are values given to its parameters, checked by the analyzer
  const components = new Set(program.components.map((component) => component.name));

  const visitArg = (arg: ElementArg, tag: string): void => {
    const accepted = components.has(tag) ? undefined : CLOSED_COMPONENTS.get(tag);
    const refused = accepted && checkClosedArg(arg, tag, accepted);
    if (refused) diagnostics.push(refused);
    switch (arg.kind) {
      case "PositionalArg":
        visitExpr(arg.expr);
        return;
      case "NamedArg":
        if (!components.has(tag) && !accepted && !ALLOWED_NAMED_ARGS.has(arg.name) && !OWN_ARGS.get(tag)?.includes(arg.name)) {
          diagnostics.push({
            code: "E008",
            severity: "error",
            message: `Unknown argument '${arg.name}:'.`,
            hint: /^on/i.test(arg.name)
              ? "Use an event handler instead (e.g. on click: ...)."
              : `Supported arguments: ${Array.from(ALLOWED_NAMED_ARGS).join(", ")}.`,
            span: arg.span
          });
        }
        visitExpr(arg.expr);
        return;
      case "EventArg":
        arg.body.forEach(visitStmt);
        return;
      default:
        arg satisfies never;
    }
  };

  const visitView = (node: ViewNode): void => {
    switch (node.kind) {
      case "For":
        visitExpr(node.iterable);
        node.children.forEach(visitView);
        return;
      case "If":
        visitExpr(node.condition);
        node.consequent.forEach(visitView);
        node.alternate?.forEach(visitView);
        return;
      case "Element":
        for (const arg of node.args) visitArg(arg, node.tag);
        node.children.forEach(visitView);
        return;
      default:
        node satisfies never;
    }
  };

  // Top-level names become keys of the schema, `actions` and `computeds` objects.
  // Parameters and loop variables need no check: codegen emits them as `$name` bindings.
  for (const state of program.states) {
    checkName(state.name, state.span);
    visitExpr(state.init);
  }
  for (const computed of program.computeds) {
    checkName(computed.name, computed.span);
    visitExpr(computed.expr);
  }
  for (const action of program.actions) {
    checkName(action.name, action.span);
    action.body.forEach(visitStmt);
  }
  for (const component of program.components) {
    checkName(component.name, component.span);
    component.children.forEach(visitView);
  }
  for (const hook of program.view?.hooks ?? []) hook.body.forEach(visitStmt);
  program.view?.children.forEach(visitView);

  return diagnostics;
}
