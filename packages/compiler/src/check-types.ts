import type { AnalysisResult, MutationTarget } from "./analyzer.js";
import type { AssignStmtNode, ExprNode, ProgramNode, StmtNode, ViewNode } from "./ast.js";
import { closestName } from "./components.js";
import type { Diagnostic, SourceSpan } from "./types.js";

/**
 * Finds the mistakes that would only show while the app runs: a field that does not exist, a method that is
 * misspelled, a list added to a number. A program has no type to declare, so this only speaks when it is sure:
 * a value that it cannot follow is `unknown`, and everything is accepted from it.
 */
type Type =
  | { kind: "unknown" }
  | { kind: "text" | "number" | "boolean" }
  | { kind: "list"; item: Type }
  | ObjectType;

interface ObjectType {
  kind: "object";
  /** For the messages: "the items of 'notes'". */
  label: string;
  fields: ReadonlyMap<string, Type>;
  /** The program puts something in it that cannot be followed: it may have other fields. */
  isOpen?: boolean;
}

type Scope = ReadonlyMap<string, Type>;

const UNKNOWN: Type = { kind: "unknown" };
const [TEXT, NUMBER, BOOLEAN]: Type[] = [{ kind: "text" }, { kind: "number" }, { kind: "boolean" }];

/** Everything that the code of a program can read on its values, which are the ones of JavaScript. */
const MEMBERS: ReadonlyMap<Type["kind"], ReadonlySet<string>> = new Map([
  ["list", new Set([...Object.getOwnPropertyNames(Array.prototype), "count", "contains", "push", "insert", "move", "remove"])],
  ["text", new Set([...Object.getOwnPropertyNames(String.prototype), "count", "contains"])],
  ["number", new Set(Object.getOwnPropertyNames(Number.prototype))]
]);
/** What to suggest first: JavaScript has many others, with names that say nothing here. */
const USUAL = ["filter", "find", "map", "sort", "slice", "reverse", "concat", "contains", "count", "push", "insert", "move", "remove"];

const SAME_LIST = new Set(["filter", "slice", "sort", "reverse", "toSorted", "toReversed"]);
/** Methods whose function receives an item of the list. */
const ITEM_FUNCTIONS = new Set(["filter", "find", "findLast", "findIndex", "map", "flatMap", "some", "every", "forEach"]);
const PEER_FIELDS: Array<[string, Type]> = [
  ["id", TEXT!], ["user", TEXT!], ["name", TEXT!], ["color", TEXT!], ["lastSeen", NUMBER!], ["isAway", BOOLEAN!]
];

const describe = (type: Type): string => ({ list: "a list", object: "an object", text: "a text", number: "a number" })[type.kind as "list"] ?? "this value";

/** Fields given to a list or an object, wherever the program writes a whole one. */
interface Given {
  fields: Map<string, Type>;
  /** Simple values, such as texts. */
  simple: Type[];
  isOpen: boolean;
}

export function checkTypes(program: ProgramNode, analysis: AnalysisResult): Diagnostic[] {
  const { symbols, mutationTargets, paramOrigins } = analysis;
  const diagnostics: Diagnostic[] = [];
  const report = (code: string, span: SourceSpan, message: string, hint?: string): void => {
    diagnostics.push({ code, severity: code.startsWith("W") ? "warning" : "error", message, hint, span });
  };

  const states = new Map(program.states.map((state) => [state.name, state]));
  const actions = new Map(program.actions.map((action) => [action.name, action]));
  const computeds = new Map(program.computeds.map((computed) => [computed.name, computed]));

  // --- What each variable is given, anywhere in the program ---

  const given = new Map<string, Given>(program.states.map(({ name }) => [name, { fields: new Map(), simple: [], isOpen: false }]));

  const typeOfLiteral = (expr: ExprNode): Type => {
    if (expr.kind === "Template") return TEXT!;
    if (expr.kind !== "Literal") return expr.kind === "Array" ? { kind: "list", item: UNKNOWN } : UNKNOWN;
    return { string: TEXT!, number: NUMBER!, boolean: BOOLEAN! }[typeof expr.value as "string"] ?? UNKNOWN;
  };
  const give = (name: string, value: ExprNode | undefined): void => {
    const target = given.get(name);
    if (!target) return;
    if (value?.kind === "Object") {
      for (const { key, value: field } of value.properties) if (!target.fields.has(key)) target.fields.set(key, typeOfLiteral(field));
    } else if (value?.kind === "Literal" || value?.kind === "Template") {
      if (!(value.kind === "Literal" && value.value === null)) target.simple.push(typeOfLiteral(value));
    } else {
      target.isOpen = true;
    }
  };
  /** True for `notes`, or a part of it, given back to `notes`. */
  const comesFrom = (expr: ExprNode, name: string): boolean => {
    if (expr.kind === "Ident") {
      const computed = computeds.get(expr.name);
      return expr.name === name || (computed !== undefined && comesFrom(computed.expr, name));
    }
    return expr.kind === "Call" && expr.callee.kind === "Member" && SAME_LIST.has(expr.callee.property) && comesFrom(expr.callee.object, name);
  };
  const giveWhole = (name: string, value: ExprNode | undefined): void => {
    const init = states.get(name)?.init.kind;
    if (init !== "Array") return give(name, value);
    if (value?.kind === "Array") for (const element of value.elements) give(name, element);
    else if (!value || !comesFrom(value, name)) give(name, undefined);
  };

  /** Shared values assigned with `=`, apart from `n = n + 1`: adding up is then not possible (E002). */
  const assigned = new Set<string>();
  const selfAdditions: Array<{ stmt: AssignStmtNode; dest: MutationTarget }> = [];
  const keyOf = (dest: MutationTarget): string =>
    "field" in dest ? `${dest.kind === "list-item-field" ? dest.listName : dest.name}.${dest.field}` : "name" in dest ? dest.name : "";
  /** Fields written on the items of a list, with the first place where each one is. */
  const written = new Map<string, Map<string, SourceSpan>>();

  const recordWrite = (target: ExprNode, op: string, value: ExprNode | undefined, span: SourceSpan): void => {
    const dest = mutationTargets.get(target);
    if (!dest) return;
    if (dest.kind === "list-item-field") {
      const fields = written.get(dest.listName) ?? new Map<string, SourceSpan>();
      written.set(dest.listName, fields);
      if (!fields.has(dest.field)) fields.set(dest.field, span);
    } else if (dest.kind === "local" || dest.kind === "presence") {
      const [field] = dest.path;
      if (dest.path.length === 0) giveWhole(dest.name, value);
      else if (typeof field === "string") given.get(dest.name)?.fields.set(field, UNKNOWN);
      else give(dest.name, undefined);
    } else if (dest.kind === "shared" && !(value && isSelfAddition(target, value))) {
      giveWhole(dest.name, value);
    }
    if (op === "=" && !(value && isSelfAddition(target, value))) assigned.add(keyOf(dest));
  };

  /** Goes through every expression and write of the program, whatever their types. */
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== "object" || !("kind" in node)) return;
    const each = node as ExprNode | StmtNode | { kind: "NamedArg"; name: string; expr: ExprNode; span: SourceSpan };
    if (each.kind === "AssignStmt") {
      recordWrite(each.target, each.op, each.value, each.target.span);
      const dest = mutationTargets.get(each.target);
      if (dest && each.op === "=" && isSelfAddition(each.target, each.value)) selfAdditions.push({ stmt: each, dest });
    } else if (each.kind === "NamedArg" && each.name === "bind") {
      recordWrite(each.expr, "=", undefined, each.expr.span);
    } else if (each.kind === "Call" && each.callee.kind === "Member" && each.callee.object.kind === "Ident") {
      const { object, property } = each.callee;
      if (symbols.get(object.name)?.kind === "shared" && (property === "push" || property === "insert")) {
        give(object.name, each.args[property === "push" ? 0 : 1]);
      }
    }
    for (const value of Object.values(node)) if (value && typeof value === "object") collect(value);
  };
  for (const { name, init } of program.states) giveWhole(name, init);
  collect(program.actions);
  collect(program.components);
  collect(program.view?.hooks.map((hook) => hook.body));
  collect(program.view?.children);

  // --- Types of the names ---

  const fieldsOf = (name: string, label: string, more: Array<[string, Type]> = []): ObjectType => {
    const { fields, isOpen, simple } = given.get(name)!;
    return { kind: "object", label, fields: new Map([...fields, ...more]), isOpen: isOpen || simple.length > 0 };
  };
  const itemTypes = new Map<string, Type>();
  const typeOfItems = (name: string): Type => {
    let type = itemTypes.get(name);
    if (!type) {
      const { fields, simple, isOpen } = given.get(name)!;
      if (isOpen || (fields.size > 0 && simple.length > 0)) type = UNKNOWN;
      else if (simple.length > 0) type = simple.every((each) => each.kind === simple[0]!.kind) ? simple[0]! : UNKNOWN;
      else if (fields.size === 0) type = UNKNOWN;
      else {
        const more = Array.from(written.get(name)?.keys() ?? [], (field): [string, Type] => [field, UNKNOWN]);
        // The type of a field can change when it is written: only its name is sure
        type = { ...fieldsOf(name, `the items of '${name}'`), fields: new Map([...given.get(name)!.fields.keys(), "$id", ...more.map(([f]) => f)].map((f) => [f, UNKNOWN])) };
      }
      itemTypes.set(name, type);
    }
    return type;
  };
  const presence = program.states.filter((state) => state.scope === "presence");
  const typeOfState = (name: string): Type => {
    const { init } = states.get(name)!;
    if (init.kind === "Array") return { kind: "list", item: typeOfItems(name) };
    if (init.kind === "Object") {
      const type = fieldsOf(name, `'${name}'`);
      return { ...type, fields: new Map(Array.from(type.fields.keys(), (field) => [field, UNKNOWN])) };
    }
    const { simple, isOpen, fields } = given.get(name)!;
    const [first] = simple;
    return !isOpen && fields.size === 0 && first && simple.every((each) => each.kind === first.kind) ? first : UNKNOWN;
  };
  const peer = (): Type => ({
    kind: "object",
    label: "a peer",
    fields: new Map([...PEER_FIELDS, ["presence", UNKNOWN], ...presence.map(({ name }): [string, Type] => [name, typeOfState(name)])])
  });
  const BUILTINS = new Map<string, () => Type>([
    ["peers", () => ({ kind: "list", item: peer() })],
    ["me", () => ({ kind: "object", label: "'me'", fields: new Map([["id", TEXT!], ["user", TEXT!], ["name", TEXT!], ["color", TEXT!], ["online", BOOLEAN!], ["isHost", BOOLEAN!]]) })],
    ["network", () => ({ kind: "object", label: "'network'", fields: new Map(["online", "latencyMs", "pendingOps"].map((field) => [field, UNKNOWN])) })],
    ["keys", () => ({ kind: "object", label: "'keys'", fields: new Map(["up", "down", "left", "right", "space", "x", "y"].map((field) => [field, UNKNOWN])) })]
  ]);

  const computedTypes = new Map<string, Type>();
  const typeOfName = (name: string, scope: Scope): Type => {
    const local = scope.get(name);
    if (local) return local;
    if (states.has(name)) return typeOfState(name);
    const computed = computeds.get(name);
    if (!computed) return symbols.has(name) ? UNKNOWN : (BUILTINS.get(name)?.() ?? UNKNOWN);
    if (!computedTypes.has(name)) {
      computedTypes.set(name, UNKNOWN); // For one that reads itself
      computedTypes.set(name, silently(() => typeOf(computed.expr, new Map())));
    }
    return computedTypes.get(name)!;
  };
  /** The same expression is reported where it is written, not each time its value is used. */
  const silently = <T>(read: () => T): T => {
    const before = diagnostics.length;
    const result = read();
    diagnostics.length = before;
    return result;
  };

  // --- Expressions ---

  const typeOf = (expr: ExprNode, scope: Scope): Type => {
    switch (expr.kind) {
      case "Literal":
        return typeOfLiteral(expr);
      case "Template":
        for (const part of expr.parts) if (part.kind === "expr") typeOf(part.expr, scope);
        return TEXT!;
      case "Ident":
        return typeOfName(expr.name, scope);
      case "Array": {
        const items = expr.elements.map((element) => typeOf(element, scope));
        const [first] = items;
        const isSimple = first !== undefined && first.kind !== "object" && first.kind !== "list";
        return { kind: "list", item: isSimple && items.every((item) => item.kind === first.kind) ? first : UNKNOWN };
      }
      case "Object":
        return { kind: "object", label: "this object", fields: new Map(expr.properties.map((prop) => [prop.key, typeOf(prop.value, scope)])) };
      case "Member":
        return typeOfMember(typeOf(expr.object, scope), expr.property, expr.span);
      case "Index": {
        const list = typeOf(expr.object, scope);
        typeOf(expr.index, scope);
        return list.kind === "list" ? list.item : UNKNOWN;
      }
      case "Unary": {
        const operand = typeOf(expr.operand, scope);
        if (expr.op === "!") return BOOLEAN!;
        refuse(operand, "-", expr.span);
        return NUMBER!;
      }
      case "Binary": {
        const [left, right] = [typeOf(expr.left, scope), typeOf(expr.right, scope)];
        if (expr.op === "&&" || expr.op === "||") return left.kind === right.kind && left.kind !== "object" && left.kind !== "list" ? left : UNKNOWN;
        if (expr.op === "==" || expr.op === "!=") return BOOLEAN!;
        if (!refuse(left, expr.op, expr.left.span)) refuse(right, expr.op, expr.right.span);
        if (["<", "<=", ">", ">="].includes(expr.op)) return BOOLEAN!;
        if (expr.op !== "+") return NUMBER!;
        if (left.kind === "text" || right.kind === "text") return TEXT!;
        return left.kind === "number" && right.kind === "number" ? NUMBER! : UNKNOWN;
      }
      case "Lambda":
        typeOf(expr.body, new Map(scope).set(expr.param, UNKNOWN));
        return UNKNOWN;
      case "Call":
        return typeOfCall(expr, scope);
    }
  };

  const refuse = (type: Type, op: string, span: SourceSpan): boolean => {
    if (type.kind !== "list" && type.kind !== "object") return false;
    report("E011", span, `'${op}' does not work with ${describe(type)}.`, type.kind === "list" ? "Use '.count' for the number of its items, or 'concat' to join two lists." : "Use one of its fields.");
    return true;
  };

  const typeOfMember = (object: Type, name: string, span: SourceSpan): Type => {
    if (object.kind === "object") {
      const field = object.fields.get(name);
      if (field) return field;
      if (object.isOpen || name === "count") return UNKNOWN;
      const closest = closestName(name, object.fields.keys());
      const known = Array.from(object.fields.keys()).filter((each) => each !== "$id");
      report("E004", span, `Unknown field '${name}' on ${object.label}.`, closest ? `Did you mean '${closest}'?` : known.length > 0 ? `Its fields are ${known.join(", ")}.` : undefined);
      return UNKNOWN;
    }
    const members = MEMBERS.get(object.kind);
    if (!members) return UNKNOWN;
    if (name === "count" || name === "length") return NUMBER!;
    if (members.has(name) || name.startsWith("__") || name === "constructor") return UNKNOWN; // The last ones have their own error
    if (name === "value" && object.kind !== "list") {
      report("E004", span, "A simple value has no field: use it as it is, without '.value'.");
      return UNKNOWN;
    }
    const closest = closestName(name, [...USUAL, ...members]);
    report("E004", span, `Unknown name '${name}' on ${describe(object)}.`, closest ? `Did you mean '${closest}'?` : object.kind === "list" ? `To read a field of its items, loop over them or use 'find'.` : undefined);
    return UNKNOWN;
  };

  const typeOfCall = (expr: Extract<ExprNode, { kind: "Call" }>, scope: Scope): Type => {
    const { callee, args } = expr;
    if (callee.kind !== "Member") {
      if (callee.kind === "Ident" && !scope.has(callee.name)) checkActionCall(callee.name, args.length, expr.span);
      else typeOf(callee, scope);
      for (const arg of args) typeOf(arg, scope);
      return UNKNOWN;
    }
    const list = typeOf(callee.object, scope);
    typeOfMember(list, callee.property, callee.span);
    const item = list.kind === "list" && ITEM_FUNCTIONS.has(callee.property) ? list.item : UNKNOWN;
    const results = args.map((arg) => (arg.kind === "Lambda" ? typeOf(arg.body, new Map(scope).set(arg.param, item)) : typeOf(arg, scope)));
    if (callee.property === "contains") return BOOLEAN!;
    if (list.kind !== "list") return UNKNOWN;
    if (SAME_LIST.has(callee.property)) return list;
    if (callee.property === "find") return list.item;
    if (callee.property === "map") return { kind: "list", item: results[0] ?? UNKNOWN };
    if (callee.property === "concat") return { kind: "list", item: UNKNOWN };
    return UNKNOWN;
  };

  const checkActionCall = (name: string, count: number, span: SourceSpan): void => {
    const action = actions.get(name);
    if (!action || action.params.length === count) return;
    const needed = action.params.length;
    report("E008", span, `'${name}' needs ${needed || "no"} value${needed === 1 || needed === 0 ? "" : "s"}, got ${count}.`, `It is declared as ${name}(${action.params.join(", ")}).`);
  };

  // --- Statements and view ---

  const checkStmts = (stmts: StmtNode[], outer: Scope): void => {
    const scope = new Map(outer);
    for (const stmt of stmts) {
      switch (stmt.kind) {
        case "LetStmt":
          scope.set(stmt.name, typeOf(stmt.value, scope));
          break;
        case "ForStmt":
          checkStmts(stmt.body, new Map(scope).set(stmt.iterator, itemOf(typeOf(stmt.iterable, scope))));
          break;
        case "IfStmt":
          typeOf(stmt.condition, scope);
          checkStmts(stmt.consequent, scope);
          checkStmts(stmt.alternate ?? [], scope);
          break;
        case "BatchStmt":
          checkStmts(stmt.body, scope);
          break;
        case "AssignStmt": {
          const target = silently(() => typeOf(stmt.target, scope));
          if (stmt.target.kind === "Member") typeOf(stmt.target.object, scope);
          const value = typeOf(stmt.value, scope);
          if (stmt.op !== "=" && mutationTargets.has(stmt.target) && !refuse(target, stmt.op, stmt.target.span)) refuse(value, stmt.op, stmt.value.span);
          break;
        }
        case "ExprStmt":
          if (stmt.expr.kind === "Ident" && !scope.has(stmt.expr.name)) checkActionCall(stmt.expr.name, 0, stmt.expr.span);
          typeOf(stmt.expr, scope);
      }
    }
  };
  const itemOf = (list: Type): Type => (list.kind === "list" ? list.item : UNKNOWN);

  const typeOfOrigin = (origin: string | null | undefined): Type => {
    const [kind, name = ""] = origin?.split(":") ?? [];
    if (kind === "item") return typeOfItems(name);
    if (kind === "list") return { kind: "list", item: typeOfItems(name) };
    if (kind === "peer") return peer();
    if (kind === "peers") return { kind: "list", item: peer() };
    return UNKNOWN;
  };
  const paramsOf = (owner: string, names: string[]): Scope =>
    new Map(names.map((name, i) => [name, typeOfOrigin(paramOrigins.get(owner)?.[i])]));
  const unknowns = (scope: Scope, names: string[]): Scope => new Map([...scope, ...names.map((name): [string, Type] => [name, UNKNOWN])]);

  const checkView = (nodes: ViewNode[], scope: Scope): void => {
    for (const node of nodes) {
      if (node.kind === "For") {
        checkView(node.children, new Map(scope).set(node.iterator, itemOf(typeOf(node.iterable, scope))));
      } else if (node.kind === "If") {
        typeOf(node.condition, scope);
        checkView(node.consequent, scope);
        checkView(node.alternate ?? [], scope);
      } else {
        for (const arg of node.args) {
          if (arg.kind === "EventArg") checkStmts(arg.body, unknowns(scope, arg.params));
          else if (arg.kind === "NamedArg" && arg.name === "bind" && arg.expr.kind === "Member") typeOf(arg.expr.object, scope);
          else typeOf(arg.expr, scope);
        }
        checkView(node.children, scope);
      }
    }
  };

  for (const { init } of program.states) typeOf(init, new Map());
  for (const { expr } of program.computeds) typeOf(expr, new Map());
  for (const { name, params, body } of program.actions) checkStmts(body, paramsOf(`action:${name}`, params));
  for (const { name, params, children } of program.components) checkView(children, paramsOf(`component:${name}`, params.map((param) => param.name)));
  for (const { params, body } of program.view?.hooks ?? []) checkStmts(body, unknowns(new Map(), params));
  checkView(program.view?.children ?? [], new Map());

  // --- What works, but probably not as intended ---

  for (const [list, fields] of written) {
    const { fields: known, isOpen } = given.get(list) ?? { fields: new Map<string, Type>(), isOpen: true };
    if (isOpen || known.size === 0) continue;
    for (const [field, span] of fields) {
      if (known.has(field)) continue;
      const closest = closestName(field, known.keys());
      report("W006", span, `Field '${field}' is not in the items given to '${list}'.`, closest ? `Did you mean '${closest}'?` : `Add it to them, with its initial value.`);
    }
  }
  for (const { stmt, dest } of selfAdditions) {
    if (assigned.has(keyOf(dest)) || !isSharedNumber(dest)) continue;
    const { left, op, right } = stmt.value as Extract<ExprNode, { kind: "Binary" }>;
    const amount = isSame(stmt.target, left) ? right : left;
    // `shape.x = shape.x + dx` is a place, not a total: only a fixed step tells that something is counted
    if (dest.kind !== "shared" && amount.kind !== "Literal") continue;
    const by = amount.kind === "Literal" ? String(amount.value) : "...";
    report("W005", stmt.span, "Two people doing this at the same time only count for one.", `Use '${op}= ${by}': the changes then add up.${dest.kind === "shared" ? " If the last one must win, declare it with '@lww'." : ""}`);
  }

  function isSharedNumber(dest: MutationTarget): boolean {
    if (dest.kind === "shared") return states.get(dest.name)?.annotation === undefined && typeOfState(dest.name).kind === "number";
    const owner = dest.kind === "list-item-field" ? dest.listName : dest.kind === "shared-field" ? dest.name : undefined;
    return owner !== undefined && "field" in dest && given.get(owner)?.fields.get(dest.field)?.kind === "number";
  }

  return diagnostics;
}

/** True for `n = n + 1`, `n = 1 + n` and `n = n - 1`. */
function isSelfAddition(target: ExprNode, value: ExprNode): boolean {
  if (value.kind !== "Binary" || (value.op !== "+" && value.op !== "-")) return false;
  return isSame(target, value.left) || (value.op === "+" && isSame(target, value.right));
}

function isSame(a: ExprNode, b: ExprNode): boolean {
  if (a.kind === "Ident" && b.kind === "Ident") return a.name === b.name;
  if (a.kind === "Member" && b.kind === "Member") return a.property === b.property && isSame(a.object, b.object);
  if (a.kind === "Index" && b.kind === "Index") return isSame(a.object, b.object) && isSame(a.index, b.index);
  return a.kind === "Literal" && b.kind === "Literal" && a.value === b.value;
}
