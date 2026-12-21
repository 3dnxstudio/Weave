import type { ExprNode } from "./ast.js";

/** Result of an operation between two known values, as the generated code would give it. */
export function evalOperation(op: string, left: unknown, right: unknown): unknown {
  const [a, b] = [left as number, right as number];
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    case "==":
      return left === right;
    case "!=":
      return left !== right;
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "&&":
      return left && right;
    case "||":
      return left || right;
    default:
      return null;
  }
}

/** Value known before the app starts. `refer` gives the one of an expression about another variable. */
export function evalStaticLiteral(expr: ExprNode, refer: (expr: ExprNode) => unknown): unknown {
  switch (expr.kind) {
    case "Literal":
      return expr.value;
    case "Array":
      return expr.elements.map((element) => evalStaticLiteral(element, refer));
    case "Object": {
      const obj: Record<string, unknown> = {};
      for (const prop of expr.properties) {
        obj[prop.key] = evalStaticLiteral(prop.value, refer);
      }
      return obj;
    }
    case "Unary": {
      const v = evalStaticLiteral(expr.operand, refer);
      if (expr.op === "-" && typeof v === "number") return -v;
      if (expr.op === "!") return !v;
      return null;
    }
    case "Binary":
      return evalOperation(expr.op, evalStaticLiteral(expr.left, refer), evalStaticLiteral(expr.right, refer));
    case "Template":
      return expr.parts.map((part) => (part.kind === "expr" ? String(evalStaticLiteral(part.expr, refer) ?? "") : part.value)).join("");
    default:
      return refer(expr) ?? null;
  }
}

export function isTextExpr(expr: ExprNode): boolean {
  return expr.kind === "Template" || (expr.kind === "Literal" && typeof expr.value === "string");
}

/** False for what is certainly not a text. The value of a variable is only known when the app runs. */
export function mayBeText(expr: ExprNode): boolean {
  if (expr.kind === "Literal") return typeof expr.value === "string";
  return !["Array", "Object", "Lambda", "Unary"].includes(expr.kind);
}
