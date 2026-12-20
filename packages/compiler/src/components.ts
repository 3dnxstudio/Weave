import type { ComponentDeclNode, ElementArg, ElementViewNode, ExprNode } from "./ast.js";
import type { SourceSpan } from "./types.js";

type EventArg = Extract<ElementArg, { kind: "EventArg" }>;

export interface ComponentCall {
  /** What each parameter of the component receives, in order. `undefined` if it was not given. */
  values: Array<ExprNode | EventArg | undefined>;
  problems: Array<{ message: string; span: SourceSpan; hint?: string }>;
}

/** Custom components start with a capital letter, which keeps them apart from the built-in ones. */
export const isComponentName = (name: string): boolean => /^\p{Lu}/u.test(name);

/**
 * Matches the arguments of `TaskCard(task, color: "red", on open: ...)` with the parameters of the component:
 * unnamed arguments in order, then named ones. Shared by the analyzer and the code generator.
 */
export function matchComponentCall(component: ComponentDeclNode, call: ElementViewNode): ComponentCall {
  const { name, params } = component;
  const values: ComponentCall["values"] = params.map(() => undefined);
  const problems: ComponentCall["problems"] = [];
  const signature = `${name}(${params.map((p) => (p.event ? `on ${p.name}` : p.name)).join(", ")})`;
  const ordered = params.flatMap((param, index) => (param.event ? [] : [index]));
  let next = 0;

  for (const arg of call.args) {
    const label = arg.kind === "PositionalArg" ? "" : arg.kind === "EventArg" ? `on ${arg.event}` : `${arg.name}:`;
    const index =
      arg.kind === "PositionalArg"
        ? (ordered[next++] ?? -1)
        : params.findIndex((p) => p.event === (arg.kind === "EventArg") && p.name === (arg.kind === "EventArg" ? arg.event : arg.name));
    if (index === -1) {
      problems.push({
        message: label ? `'${name}' has no '${label}' parameter.` : `Too many arguments for '${name}'.`,
        hint: `It is declared as ${signature}.`,
        span: arg.span
      });
    } else if (values[index]) {
      problems.push({ message: `'${params[index]!.name}' is given twice to '${name}'.`, span: arg.span });
    } else {
      values[index] = arg.kind === "EventArg" ? arg : arg.expr;
    }
  }

  const missing = params.filter((param, index) => !param.event && !values[index]).map((param) => `'${param.name}'`);
  if (missing.length > 0) {
    problems.push({
      message: `Missing ${missing.join(", ")} for '${name}'.`,
      hint: `It is declared as ${signature}. Only events are optional.`,
      span: call.span
    });
  }
  if (call.children.length > 0) {
    problems.push({
      message: `'${name}' does not accept a block.`,
      hint: "Put this content in the component itself.",
      span: call.span
    });
  }
  return { values, problems };
}
