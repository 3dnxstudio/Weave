import { initialItemId, type AppSchema, type CRDTFieldSchema } from "@weave/crdt";
import { INSTRUCTIONS, instructionOf } from "./ast.js";
import type {
  AssignOp,
  CRDTAnnotation,
  ComponentDeclNode,
  ElementViewNode,
  ExprNode,
  IdentExprNode,
  MemberExprNode,
  ObjectPropNode,
  ProgramNode,
  StateDeclNode,
  StmtNode,
  ViewEventHook,
  ViewNode
} from "./ast.js";
import { closestName, isComponentName, matchComponentCall } from "./components.js";
import { readShortcut } from "./keys.js";
import { checkSecurity } from "./security.js";
import { COMPONENTS } from "./style.js";
import type { Diagnostic, ScopeKind, SourceSpan } from "./types.js";

export interface SymbolInfo {
  name: string;
  kind: ScopeKind | "computed" | "action";
  annotation?: CRDTAnnotation;
  span: SourceSpan;
  /** For a `computed` expression deriving from a `shared` list (e.g. `notes.filter(...)`). */
  sourceSharedList?: string;
}

/** Resolved destination of an assignment or `bind:`, telling codegen which runtime write to emit. */
export type MutationTarget =
  | { kind: "local" | "presence"; name: string; path: Array<string | ExprNode> }
  | { kind: "shared"; name: string }
  | { kind: "shared-field"; name: string; field: string }
  | { kind: "list-item-field"; listName: string; item: ExprNode; field: string }
  /** Field of a parameter of an action the view does not use yet: no call site tells its list (W003). */
  | { kind: "unresolved-param-field"; action: string; param: string };

export interface AnalysisResult {
  schema: AppSchema;
  symbols: Map<string, SymbolInfo>;
  /** Maps each `For` view node to its backing source (`shared` list, `peers`, or `local`). */
  forProvenance: Map<ViewNode, { kind: "shared-list"; listName: string } | { kind: "peers" } | { kind: "local" }>;
  /** Maps each assignment target expression to the state it writes. */
  mutationTargets: Map<ExprNode, MutationTarget>;
  /** What the parameters of each action (`action:send`) and component (`component:TaskCard`) receive. */
  paramOrigins: ReadonlyMap<string, ReadonlyArray<string | null | undefined>>;
  /** Shared list that the item given to each `draggable:` comes from. */
  draggedItems: Map<ExprNode, string>;
  /** Declaration behind each name used in the program. Loop variables, parameters and built-ins have none. */
  references: Map<IdentExprNode, SymbolInfo>;
  /** Shared list or object that each `item.field` belongs to. The field itself may not exist. */
  sharedFields: Map<MemberExprNode, string>;
  /** Components reached from the view, directly or not. The others are not generated. */
  usedComponents: Set<string>;
  diagnostics: Diagnostic[];
}

interface MutationRecord {
  hasAssign: boolean;
  hasAddSub: boolean;
  assignSpan?: SourceSpan;
  addSubSpan?: SourceSpan;
}

interface FieldInfo {
  initial: unknown;
  /** True once `initial` comes from a declaration or pushed item rather than from a mutation site. */
  seeded: boolean;
  /** Known to hold a string, so `+=` concatenates instead of counting. */
  isText: boolean;
  /** Declared with `@text`, in at least one place. */
  isSharedText?: boolean;
  mutations: MutationRecord;
}

const BUILTINS = new Set(["me", "peers", "network"]);
const NON_DETERMINISTIC = new Set(["random", "now", "uid"]);
/** Functions of the language, with the number of arguments they need. A program may declare its own instead. */
export const FUNCTIONS: ReadonlyMap<string, number> = new Map([["random", 2], ["distance", 2], ["clamp", 3], ["round", 1], ["overlaps", 2]]);
/** Sounds of `sound("...")`. Keep in sync with `SOUND_NAMES` in `@weave/runtime` (checked by `game.test.ts`). */
export const SOUNDS: readonly string[] = ["pickup", "start", "end"];
/** Methods writing to a shared list, with the number of arguments they need. */
const LIST_WRITES = new Map([["push", 1], ["insert", 2], ["move", 2], ["remove", 1]]);

const OVERLAYS = new Set(["modal", "drawer"]);
/** Components that are a drawing, and hold nothing. */
const DRAWN = new Set(["sprite", "rect", "ellipse", "line", "arrow", "frame"]);
/** Events that a single component gives. */
const OWN_EVENTS = new Map([["lasso", "viewport"], ["resize", "frame"]]);

/** Result of an operation between two known values, as the generated code would give it. */
function evalOperation(op: string, left: unknown, right: unknown): unknown {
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
function evalStaticLiteral(expr: ExprNode, refer: (expr: ExprNode) => unknown): unknown {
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

function isTextExpr(expr: ExprNode): boolean {
  return expr.kind === "Template" || (expr.kind === "Literal" && typeof expr.value === "string");
}

/** False for what is certainly not a text. The value of a variable is only known when the app runs. */
function mayBeText(expr: ExprNode): boolean {
  if (expr.kind === "Literal") return typeof expr.value === "string";
  return !["Array", "Object", "Lambda", "Unary"].includes(expr.kind);
}

function emptyMutationRecord(): MutationRecord {
  return { hasAssign: false, hasAddSub: false };
}

function recordMutation(rec: MutationRecord, op: AssignOp, span: SourceSpan): void {
  if (op === "=") {
    rec.hasAssign = true;
    rec.assignSpan ??= span;
  } else {
    rec.hasAddSub = true;
    rec.addSubSpan ??= span;
  }
}

/** After a syntax error, what follows may be read as components: their names are then not worth an error each. */
export function analyze(program: ProgramNode, hasSyntaxErrors = false): AnalysisResult {
  const diagnostics: Diagnostic[] = [];
  const symbols = new Map<string, SymbolInfo>();
  const forProvenance = new Map<
    ViewNode,
    { kind: "shared-list"; listName: string } | { kind: "peers" } | { kind: "local" }
  >();
  const mutationTargets = new Map<ExprNode, MutationTarget>();
  const references = new Map<IdentExprNode, SymbolInfo>();
  const sharedFields = new Map<MemberExprNode, string>();

  // 1. Register top-level declarations
  const stateDecls = new Map<string, StateDeclNode>();
  for (const st of program.states) {
    if (symbols.has(st.name)) {
      diagnostics.push({
        code: "E004",
        severity: "error",
        message: `Variable '${st.name}' is already declared.`,
        span: st.span
      });
      continue;
    }
    symbols.set(st.name, {
      name: st.name,
      kind: st.scope,
      annotation: st.annotation,
      span: st.span
    });
    stateDecls.set(st.name, st);
  }

  for (const comp of program.computeds) {
    symbols.set(comp.name, { name: comp.name, kind: "computed", span: comp.span });
  }
  for (const act of program.actions) {
    symbols.set(act.name, { name: act.name, kind: "action", span: act.span });
  }

  const components = new Map<string, ComponentDeclNode>();
  for (const component of program.components) {
    const problem = components.has(component.name)
      ? `Component '${component.name}' is already declared.`
      : !isComponentName(component.name)
        ? `The name of component '${component.name}' must start with a capital letter.`
        : undefined;
    if (problem) diagnostics.push({ code: "E004", severity: "error", message: problem, span: component.span });
    const names = new Set<string>();
    for (const param of component.params) {
      if (names.has(param.name)) {
        diagnostics.push({
          code: "E004",
          severity: "error",
          message: `Parameter '${param.name}' is already declared.`,
          span: param.span
        });
      }
      names.add(param.name);
    }
    components.set(component.name, component);
  }

  // Trace list provenance through computed filters/sorts (e.g., notes.filter(...))
  const resolveListOrigin = (expr: ExprNode, scopes: Map<string, ScopeEntry>[] = []): string | undefined => {
    if (expr.kind === "Ident") {
      const scoped = scopes.length > 0 ? lookupLocalScope(scopes, expr.name) : undefined;
      if (scoped) return scoped.sourceList;
      const sym = symbols.get(expr.name);
      if (sym?.kind === "shared") {
        const decl = stateDecls.get(expr.name);
        if (decl?.init.kind === "Array") return expr.name;
      }
      if (sym?.kind === "computed" && sym.sourceSharedList) {
        return sym.sourceSharedList;
      }
    }
    if (expr.kind === "Call" && expr.callee.kind === "Member") {
      const method = expr.callee.property;
      if (method === "filter" || method === "sort" || method === "slice" || method === "reverse") {
        return resolveListOrigin(expr.callee.object, scopes);
      }
    }
    return undefined;
  };

  /** True for `peers`, or a part of it. */
  const isPeersList = (expr: ExprNode, scopes: Map<string, ScopeEntry>[]): boolean => {
    if (expr.kind === "Ident") {
      const scoped = lookupLocalScope(scopes, expr.name);
      return scoped ? scoped.isPeers === true : expr.name === "peers";
    }
    if (expr.kind !== "Call" || expr.callee.kind !== "Member") return false;
    return ["filter", "sort", "slice", "reverse"].includes(expr.callee.property) && isPeersList(expr.callee.object, scopes);
  };

  for (const comp of program.computeds) {
    const origin = resolveListOrigin(comp.expr);
    if (origin) {
      const sym = symbols.get(comp.name);
      if (sym) sym.sourceSharedList = origin;
    }
  }

  // Track reads and mutations for CRDT inference and static warnings
  const readShared = new Set<string>();
  const rootMutations = new Map<string, MutationRecord>();
  const listItemFields = new Map<string, Map<string, FieldInfo>>();
  const objectFields = new Map<string, Map<string, FieldInfo>>();
  /** Shared objects overwritten by a value whose fields are not statically known. */
  const dynamicObjectAssigns = new Map<string, SourceSpan>();

  const getRootMut = (name: string): MutationRecord => {
    let rec = rootMutations.get(name);
    if (!rec) {
      rec = emptyMutationRecord();
      rootMutations.set(name, rec);
    }
    return rec;
  };

  const getListFieldInfo = (listName: string, fieldName: string): FieldInfo => {
    let map = listItemFields.get(listName);
    if (!map) {
      map = new Map();
      listItemFields.set(listName, map);
    }
    let info = map.get(fieldName);
    if (!info) {
      info = { initial: "", seeded: false, isText: false, mutations: emptyMutationRecord() };
      map.set(fieldName, info);
    }
    return info;
  };

  /** Infers item fields from an object literal stored into a shared list. */
  /** `columns[0].$id` in an initial value: the identity of an initial item, the same on every peer. */
  const initialIdentity = (expr: ExprNode): unknown => {
    if (expr.kind !== "Member" || expr.property !== "$id" || expr.object.kind !== "Index") return undefined;
    const { object: list, index } = expr.object;
    const init = list.kind === "Ident" ? stateDecls.get(list.name) : undefined;
    if (init?.scope !== "shared" || init.init.kind !== "Array" || index.kind !== "Literal") return undefined;
    return typeof index.value === "number" && index.value < init.init.elements.length ? initialItemId(index.value) : undefined;
  };

  /** Every `@text` put on a property, then those that declare a field of a shared list or object. */
  const textProps = new Set<ObjectPropNode>();
  const textFields = new Set<ObjectPropNode>();

  const declareField = (info: FieldInfo, prop: ObjectPropNode, owner: string): void => {
    if (!prop.isSharedText) return;
    textFields.add(prop);
    info.isSharedText = true;
    if (mayBeText(prop.value)) return;
    diagnostics.push({
      code: "E006",
      severity: "error",
      message: `'@text' is for text, but '${owner}.${prop.key}' does not start with one.`,
      hint: `Give it a text as initial value (e.g. { ${prop.key} @text: "" }).`,
      span: prop.value.span
    });
  };

  const seedItemFields = (listName: string, item: ExprNode): void => {
    if (item.kind !== "Object") return;
    for (const prop of item.properties) {
      const info = getListFieldInfo(listName, prop.key);
      declareField(info, prop, `${listName}[]`);
      if (info.seeded) continue;
      info.seeded = true;
      info.initial = evalStaticLiteral(prop.value, initialIdentity) ?? "";
      info.isText = isTextExpr(prop.value);
    }
  };

  interface ScopeEntry {
    kind: "param" | "lambda" | "peer-item" | "shared-list-item" | "local-item" | "callback";
    listName?: string;
    /** Shared list that this value is a copy or a part of. */
    sourceList?: string;
    /** The value is `peers`, or a part of it. */
    isPeers?: boolean;
    /** Depends on a parameter whose call sites have not been resolved yet. */
    pending?: boolean;
  }

  /**
   * What each parameter of an action (`action:send`) or a component (`component:TaskCard`) receives, resolved
   * from call sites: `item:tasks`, `list:tasks`, `peer` or `peers`. `undefined` = no call seen yet, `null` =
   * anything else, or not always the same.
   */
  const paramOrigins = new Map<string, Array<string | null | undefined>>([
    ...program.actions.map((act): [string, undefined[]] => [`action:${act.name}`, act.params.map(() => undefined)]),
    ...program.components.map((c): [string, undefined[]] => [`component:${c.name}`, c.params.map(() => undefined)])
  ]);
  let originsChanged = false;

  const paramEntry = (origin: string | null | undefined): ScopeEntry => {
    const [kind, listName] = origin?.split(":") ?? [];
    if (kind === "item") return { kind: "shared-list-item", listName };
    if (kind === "list") return { kind: "param", sourceList: listName };
    if (kind === "peer") return { kind: "peer-item" };
    return { kind: "param", isPeers: kind === "peers", pending: origin === undefined };
  };

  const draggedItems = new Map<ExprNode, string>();
  /** Every list that has draggable items, kept from one pass to the next: `on drop` receives one of them. */
  const draggedLists = new Set<string>();
  let firstDraggable: SourceSpan | undefined;
  let firstDrop: SourceSpan | undefined;

  /** Action or component whose body is being checked, `undefined` elsewhere. Same keys as `paramOrigins`. */
  let currentOwner: string | undefined;
  /** Actions and components used by each of them and, under `undefined`, by the rest of the program. */
  const uses = new Map<string | undefined, Set<string>>();
  const recordUse = (used: string): void => {
    uses.set(currentOwner, (uses.get(currentOwner) ?? new Set<string>()).add(used));
  };
  /** Uses of parameters no call site has resolved, judged once the analysis is stable. */
  const pendingWrites: Array<{ target: ExprNode; owner?: string; param: string; span: SourceSpan }> = [];
  const pendingDrags: Array<{ owner?: string; span: SourceSpan }> = [];

  const lookupLocalScope = (scopes: Map<string, ScopeEntry>[], name: string): ScopeEntry | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const found = scopes[i]!.get(name);
      if (found) return found;
    }
    return undefined;
  };

  const rootOf = (expr: ExprNode): IdentExprNode | undefined => {
    if (expr.kind === "Ident") return expr;
    return expr.kind === "Member" || expr.kind === "Index" ? rootOf(expr.object) : undefined;
  };
  const rootIdentOf = (expr: ExprNode): string | undefined => rootOf(expr)?.name;

  /** True when the value of `expr` depends on a parameter that is not resolved yet. */
  const isPending = (expr: ExprNode, scopes: Map<string, ScopeEntry>[]): boolean => {
    if (expr.kind === "Ident") return lookupLocalScope(scopes, expr.name)?.pending === true;
    if (expr.kind === "Call") return isPending(expr.callee, scopes);
    return (expr.kind === "Member" || expr.kind === "Index") && isPending(expr.object, scopes);
  };

  /** Shared list an expression takes its item from (`note`, `notes[0]`, `notes.find(...)`). */
  const resolveItemOrigin = (
    expr: ExprNode,
    scopes: Map<string, ScopeEntry>[]
  ): string | undefined => {
    if (expr.kind === "Ident") return lookupLocalScope(scopes, expr.name)?.listName;
    let list: ExprNode | undefined;
    if (expr.kind === "Index") list = expr.object;
    if (expr.kind === "Call" && expr.callee.kind === "Member" && expr.callee.property === "find") {
      list = expr.callee.object;
    }
    return list && resolveListOrigin(list, scopes);
  };

  const recordSharedField = (expr: MemberExprNode, scopes: Map<string, ScopeEntry>[]): void => {
    let owner = resolveItemOrigin(expr.object, scopes);
    if (expr.object.kind === "Ident" && !lookupLocalScope(scopes, expr.object.name)) {
      const decl = stateDecls.get(expr.object.name);
      if (decl?.scope === "shared" && decl.init.kind === "Object") owner = decl.name;
    }
    if (owner) sharedFields.set(expr, owner);
  };

  const originOf = (expr: ExprNode, scopes: Map<string, ScopeEntry>[]): string | null => {
    const item = resolveItemOrigin(expr, scopes);
    if (item) return `item:${item}`;
    const list = resolveListOrigin(expr, scopes);
    if (list) return `list:${list}`;
    if (isPeersList(expr, scopes)) return "peers";
    return expr.kind === "Ident" && lookupLocalScope(scopes, expr.name)?.kind === "peer-item" ? "peer" : null;
  };

  /** Learns from one call what the parameters of an action or a component receive. */
  const recordCall = (callee: string, args: Array<ExprNode | undefined>, scopes: Map<string, ScopeEntry>[]): void => {
    const origins = paramOrigins.get(callee);
    if (!origins) return;
    for (let i = 0; i < origins.length; i++) {
      const arg = args[i];
      if (!arg || isPending(arg, scopes)) continue;
      const origin = originOf(arg, scopes);
      const next = origins[i] === undefined || origins[i] === origin ? origin : null;
      if (next !== origins[i]) {
        origins[i] = next;
        originsChanged = true;
      }
    }
  };

  /** What a loop over `iterable` gives. */
  const loopOver = (
    iterable: ExprNode,
    scopes: Map<string, ScopeEntry>[]
  ): { entry: ScopeEntry; provenance: { kind: "shared-list"; listName: string } | { kind: "peers" } | { kind: "local" } } => {
    if (isPeersList(iterable, scopes)) return { entry: { kind: "peer-item" }, provenance: { kind: "peers" } };
    const listName = resolveListOrigin(iterable, scopes);
    if (listName) return { entry: { kind: "shared-list-item", listName }, provenance: { kind: "shared-list", listName } };
    return { entry: { kind: "local-item", pending: isPending(iterable, scopes) }, provenance: { kind: "local" } };
  };

  /** True when `expr` yields items of `listName` in their original order (filter/slice only). */
  const keepsListOrder = (expr: ExprNode, listName: string): boolean => {
    if (expr.kind === "Ident") {
      if (expr.name === listName) return true;
      const comp = program.computeds.find((c) => c.name === expr.name);
      return comp !== undefined && symbols.get(expr.name)?.sourceSharedList === listName
        ? keepsListOrder(comp.expr, listName)
        : false;
    }
    if (expr.kind === "Call" && expr.callee.kind === "Member") {
      const method = expr.callee.property;
      return (method === "filter" || method === "slice") && keepsListOrder(expr.callee.object, listName);
    }
    return false;
  };

  /** E006: refuses a list write that would be lost, on a copy of the list or without its arguments. */
  const checkListWrite = (
    call: Extract<ExprNode, { kind: "Call" }>,
    scopes: Map<string, ScopeEntry>[]
  ): void => {
    if (call.callee.kind !== "Member") return;
    const { object: list, property: method } = call.callee;
    const arity = LIST_WRITES.get(method);
    if (arity === undefined) return;
    const listName = resolveListOrigin(list, scopes);
    if (!listName) return;

    if (list.kind !== "Ident" || list.name !== listName || lookupLocalScope(scopes, list.name)) {
      diagnostics.push({
        code: "E006",
        severity: "error",
        message: `Cannot call '${method}' on a filtered or computed copy of shared list '${listName}'.`,
        hint: `Call it on the list itself: ${listName}.${method}(...).`,
        span: call.span
      });
    } else if (call.args.length < arity) {
      diagnostics.push({
        code: "E006",
        severity: "error",
        message: `'${listName}.${method}' needs ${arity} argument${arity > 1 ? "s" : ""}, got ${call.args.length}.`,
        hint: method === "move" ? `Give the item and its new index (e.g. ${listName}.move(item, 0)).` : undefined,
        span: call.span
      });
    }
  };

  /** True for a name that the program does not use, which may then be the one of the language. */
  const isUndeclared = (name: string, scopes: Map<string, ScopeEntry>[]): boolean =>
    !lookupLocalScope(scopes, name) && !symbols.has(name);

  /** True for an event parameter of a component (`on open`), which can only be called. */
  const isCallback = (expr: ExprNode, scopes: Map<string, ScopeEntry>[]): boolean =>
    expr.kind === "Ident" && lookupLocalScope(scopes, expr.name)?.kind === "callback";

  const checkExpr = (
    expr: ExprNode,
    scopes: Map<string, ScopeEntry>[],
    inComputed: boolean
  ): void => {
    switch (expr.kind) {
      case "Literal":
        return;

      case "Template":
        for (const part of expr.parts) {
          if (part.kind === "expr") checkExpr(part.expr, scopes, inComputed);
        }
        return;

      case "Ident": {
        if (isCallback(expr, scopes)) {
          diagnostics.push({
            code: "E008",
            severity: "error",
            message: `'${expr.name}' is an event of the component: it can only be called.`,
            hint: `Call it from a handler (e.g. on click: ${expr.name}()).`,
            span: expr.span
          });
        }
        if (lookupLocalScope(scopes, expr.name)) return;
        if (BUILTINS.has(expr.name)) return;
        const sym = symbols.get(expr.name);
        if (!sym && expr.name === "keys") return;
        if (!sym && INSTRUCTIONS.has(expr.name)) {
          diagnostics.push({
            code: "E003",
            severity: "error",
            message: `'${expr.name}' is an instruction: it can only be used alone, in an action or an 'on' event handler.`,
            hint: `For example: ${INSTRUCTIONS.get(expr.name)}.`,
            span: expr.span
          });
          return;
        }
        if (!sym) {
          diagnostics.push({
            code: "E004",
            severity: "error",
            message: `Unknown variable or symbol '${expr.name}'.`,
            span: expr.span
          });
          return;
        }
        references.set(expr, sym);
        if (sym.kind === "shared") readShared.add(expr.name);
        if (sym.kind === "action") recordUse(`action:${expr.name}`);
        return;
      }

      case "Array":
        for (const el of expr.elements) checkExpr(el, scopes, inComputed);
        return;

      case "Object":
        for (const prop of expr.properties) {
          if (prop.isSharedText) textProps.add(prop);
          checkExpr(prop.value, scopes, inComputed);
        }
        return;

      case "Member":
        recordSharedField(expr, scopes);
        checkExpr(expr.object, scopes, inComputed);
        return;

      case "Index":
        checkExpr(expr.object, scopes, inComputed);
        checkExpr(expr.index, scopes, inComputed);
        return;

      case "Unary":
        checkExpr(expr.operand, scopes, inComputed);
        return;

      case "Binary":
        checkExpr(expr.left, scopes, inComputed);
        checkExpr(expr.right, scopes, inComputed);
        return;

      case "Lambda": {
        const inner = new Map<string, ScopeEntry>([[expr.param, { kind: "lambda" }]]);
        checkExpr(expr.body, [...scopes, inner], inComputed);
        return;
      }

      case "Call": {
        // E005: forbid non-deterministic calls inside computed expressions
        if (inComputed) {
          if (expr.callee.kind === "Ident" && NON_DETERMINISTIC.has(expr.callee.name)) {
            diagnostics.push({
              code: "E005",
              severity: "error",
              message: `'computed' expressions must be pure and deterministic: calling '${expr.callee.name}()' is forbidden.`,
              hint: "Compute this value inside an action and store it in state instead.",
              span: expr.span
            });
          } else if (expr.callee.kind === "Member" && NON_DETERMINISTIC.has(expr.callee.property)) {
            diagnostics.push({
              code: "E005",
              severity: "error",
              message: `'computed' expressions must be pure and deterministic: calling '.${expr.callee.property}()' is forbidden.`,
              span: expr.span
            });
          }
        }

        if (
          expr.callee.kind === "Ident" &&
          !lookupLocalScope(scopes, expr.callee.name) &&
          symbols.get(expr.callee.name)?.kind === "action"
        ) {
          recordCall(`action:${expr.callee.name}`, expr.args, scopes);
        }

        checkListWrite(expr, scopes);

        // Inspect push/insert object literals on shared lists to infer item field schemas
        if (
          expr.callee.kind === "Member" &&
          expr.callee.object.kind === "Ident" &&
          !lookupLocalScope(scopes, expr.callee.object.name)
        ) {
          const targetName = expr.callee.object.name;
          const method = expr.callee.property;
          const sym = symbols.get(targetName);
          if (sym?.kind === "shared" && (method === "push" || method === "insert")) {
            const objArg = method === "push" ? expr.args[0] : expr.args[1];
            if (objArg) seedItemFields(targetName, objArg);
          }
        }

        const name = expr.callee.kind === "Ident" ? expr.callee.name : "";
        const arity = isUndeclared(name, scopes) ? FUNCTIONS.get(name) : undefined;
        if (arity === undefined) {
          if (!isCallback(expr.callee, scopes)) checkExpr(expr.callee, scopes, inComputed);
        } else if (expr.args.length !== arity) {
          diagnostics.push({
            code: "E008",
            severity: "error",
            message: `'${name}' needs ${arity} value${arity > 1 ? "s" : ""}, got ${expr.args.length}.`,
            span: expr.span
          });
        }
        for (const arg of expr.args) checkExpr(arg, scopes, inComputed);
      }
    }
  };

  /** Splits `a.b[i].c` into its path below the root identifier. */
  const pathOf = (expr: ExprNode): Array<string | ExprNode> => {
    if (expr.kind === "Member") return [...pathOf(expr.object), expr.property];
    if (expr.kind === "Index") return [...pathOf(expr.object), expr.index];
    return [];
  };

  const reportNotAListItem = (name: string, isParam: boolean, span: SourceSpan): void => {
    diagnostics.push({
      code: "E006",
      severity: "error",
      message: `Cannot mutate '${name}': it is not known to be an item of a shared list.`,
      hint: isParam
        ? "Actions and components can only mutate a parameter that always receives items of the same shared list."
        : undefined,
      span
    });
  };

  /**
   * Resolves what an assignment (or a `bind:`, which has no `value`) writes to.
   * Every target either gets an entry in `mutationTargets` or an error: none may be dropped silently.
   */
  const checkMutationTarget = (
    target: ExprNode,
    op: AssignOp,
    value: ExprNode | undefined,
    span: SourceSpan,
    scopes: Map<string, ScopeEntry>[],
    inHighFreqEvent: boolean
  ): void => {
    const unsupported = (message: string, hint?: string): void => {
      diagnostics.push({ code: "E006", severity: "error", message, hint, span });
    };

    if (target.kind === "Member") recordSharedField(target, scopes);
    const root = rootOf(target);
    const rootName = root?.name;
    const scoped = rootName ? lookupLocalScope(scopes, rootName) : undefined;

    // E001: peers, peer loop items, me, and network are strictly read-only
    const isKeys = rootName === "keys" && isUndeclared("keys", scopes);
    if (rootName === "peers" || rootName === "me" || rootName === "network" || isKeys || scoped?.kind === "peer-item") {
      diagnostics.push({
        code: "E001",
        severity: "error",
        message: `Cannot mutate '${rootName}': '${scoped?.kind === "peer-item" ? "peers" : rootName}' state is read-only.`,
        hint: "Declare your own 'presence' or 'shared' variable to modify state.",
        span
      });
      return;
    }

    if (target.kind === "Member" && target.property === "$id") {
      unsupported("The identity '$id' of an item cannot be changed.");
      return;
    }

    // Mutation of a field on a shared list item (e.g. note.votes += 1)
    if (target.kind === "Member") {
      const listName = resolveItemOrigin(target.object, scopes);
      if (listName) {
        checkExpr(target.object, scopes, false);
        recordMutation(getListFieldInfo(listName, target.property).mutations, op, span);
        mutationTargets.set(target, {
          kind: "list-item-field",
          listName,
          item: target.object,
          field: target.property
        });
        if (inHighFreqEvent) {
          diagnostics.push({
            code: "W002",
            severity: "warning",
            message: `Mutating shared list '${listName}' inside a high-frequency 'on move' handler.`,
            hint: "Use 'presence' instead of 'shared' for 60 Hz pointer or cursor updates.",
            span
          });
        }
        return;
      }
    }

    if (!root || !rootName) {
      unsupported("This expression cannot be assigned.", "Assign a state variable or one of its fields.");
      return;
    }

    if (scoped?.kind === "shared-list-item") {
      if (target.kind === "Ident") {
        unsupported(
          `Cannot reassign '${rootName}': it is an item of shared list '${scoped.listName}'.`,
          `Assign its fields instead (e.g. ${rootName}.field = ...).`
        );
      } else {
        unsupported(
          `Cannot write a nested field of '${rootName}': each field of a shared list item is synced as a whole.`,
          "Assign the whole field with a new object or list."
        );
      }
      return;
    }
    if (scoped) {
      if (scoped.pending && target.kind === "Member" && target.object.kind === "Ident") {
        pendingWrites.push({ target, owner: currentOwner, param: rootName, span });
      } else {
        reportNotAListItem(rootName, scoped.kind === "param", span);
      }
      return;
    }

    const sym = symbols.get(rootName);
    if (!sym) {
      diagnostics.push({
        code: "E004",
        severity: "error",
        message: `Unknown variable '${rootName}'.`,
        span
      });
      return;
    }
    references.set(root, sym);

    if (sym.kind === "computed" || sym.kind === "action") {
      unsupported(`Cannot assign to '${rootName}': it is declared as '${sym.kind}'.`);
      return;
    }

    const path = pathOf(target);
    if (sym.kind === "local" || sym.kind === "presence") {
      for (const part of path) {
        if (typeof part !== "string") checkExpr(part, scopes, false);
      }
      mutationTargets.set(target, { kind: sym.kind, name: rootName, path });
      return;
    }

    if (inHighFreqEvent) {
      diagnostics.push({
        code: "W002",
        severity: "warning",
        message: `Mutating shared variable '${rootName}' inside 'on move' (60 Hz).`,
        hint: "Use 'presence' instead of 'shared' to avoid flooding the CRDT history.",
        span
      });
    }

    const initKind = stateDecls.get(rootName)?.init.kind;

    if (initKind === "Array") {
      if (path.length > 0) {
        unsupported(
          `Cannot write this element of shared list '${rootName}'.`,
          "Assign a single field of an item, or use push, insert, move and remove."
        );
      } else if (op !== "=" || !value) {
        unsupported(`Shared list '${rootName}' only supports '=', push, insert, move and remove.`);
      } else if (value.kind === "Array") {
        for (const element of value.elements) seedItemFields(rootName, element);
        mutationTargets.set(target, { kind: "shared", name: rootName });
      } else if (keepsListOrder(value, rootName)) {
        mutationTargets.set(target, { kind: "shared", name: rootName });
      } else {
        unsupported(
          `Shared list '${rootName}' can only be assigned a list literal or a filter/slice of itself.`,
          "To reorder items, move them one by one with move(item, index). Use push or insert to add items."
        );
      }
      return;
    }

    if (initKind === "Object") {
      const fields = objectFields.get(rootName);
      const recordField = (fieldName: string): boolean => {
        const info = fields?.get(fieldName);
        if (!info) {
          diagnostics.push({
            code: "E004",
            severity: "error",
            message: `Unknown field '${fieldName}' on shared object '${rootName}'.`,
            hint: `Declare it in the initial value of '${rootName}'.`,
            span
          });
          return false;
        }
        recordMutation(info.mutations, op, span);
        return true;
      };

      const [field] = path;
      if (path.length === 0) {
        if (op !== "=" || !value) {
          unsupported(`Shared object '${rootName}' can only be assigned with '='.`);
          return;
        }
        if (value.kind === "Object") {
          for (const prop of value.properties) recordField(prop.key);
        } else {
          dynamicObjectAssigns.set(rootName, span);
        }
        mutationTargets.set(target, { kind: "shared", name: rootName });
      } else if (path.length === 1 && typeof field === "string") {
        if (recordField(field)) {
          mutationTargets.set(target, { kind: "shared-field", name: rootName, field });
        }
      } else {
        unsupported(
          `Cannot write a nested field of '${rootName}': each field of a shared object is synced as a whole.`,
          "Assign the whole field with a new object or list."
        );
      }
      return;
    }

    if (path.length > 0) {
      unsupported(
        `Cannot write a field of '${rootName}': it is synced as a single value.`,
        "Assign the whole variable, or declare it with an initial object to sync its fields separately."
      );
      return;
    }
    recordMutation(getRootMut(rootName), op, span);
    mutationTargets.set(target, { kind: "shared", name: rootName });
  };

  /** Names a value, or the items of a loop, in an action. What they hold is followed, as for a parameter. */
  const declare = (
    name: string,
    entry: ScopeEntry,
    span: SourceSpan,
    scopes: Map<string, ScopeEntry>[]
  ): Map<string, ScopeEntry> => {
    if (lookupLocalScope(scopes, name)) {
      diagnostics.push({ code: "E004", severity: "error", message: `'${name}' is already declared here.`, span });
    }
    return new Map([[name, entry]]);
  };

  const checkStmts = (
    stmts: StmtNode[],
    outerScopes: Map<string, ScopeEntry>[],
    inHighFreqEvent: boolean
  ): void => {
    let scopes = outerScopes;
    for (const stmt of stmts) {
      if (stmt.kind === "LetStmt") {
        checkExpr(stmt.value, scopes, false);
        const entry = paramEntry(isPending(stmt.value, scopes) ? undefined : originOf(stmt.value, scopes));
        scopes = [...scopes, declare(stmt.name, entry, stmt.span, scopes)];
      } else if (stmt.kind === "ForStmt") {
        checkExpr(stmt.iterable, scopes, false);
        const { entry } = loopOver(stmt.iterable, scopes);
        checkStmts(stmt.body, [...scopes, declare(stmt.iterator, entry, stmt.span, scopes)], inHighFreqEvent);
      } else if (stmt.kind === "AssignStmt") {
        checkMutationTarget(stmt.target, stmt.op, stmt.value, stmt.span, scopes, inHighFreqEvent);
        checkExpr(stmt.value, scopes, false);
      } else if (stmt.kind === "IfStmt") {
        checkExpr(stmt.condition, scopes, false);
        checkStmts(stmt.consequent, scopes, inHighFreqEvent);
        if (stmt.alternate) checkStmts(stmt.alternate, scopes, inHighFreqEvent);
      } else if (stmt.kind === "BatchStmt") {
        checkStmts(stmt.body, scopes, inHighFreqEvent);
      } else if (!isCallback(stmt.expr, scopes)) {
        const instruction = instructionOf(stmt.expr);
        if (!instruction || !isUndeclared(instruction.name, scopes)) {
          checkExpr(stmt.expr, scopes, false);
          continue;
        }
        for (const arg of instruction.args) {
          checkExpr(arg, scopes, false);
          if (arg.kind !== "Literal" || SOUNDS.includes(String(arg.value))) continue;
          unsupportedInView(`There is no sound '${String(arg.value)}'.`, arg.span, `Available sounds: ${SOUNDS.join(", ")}.`);
        }
      }
    }
  };

  const checkDeclarations = (): void => {
    for (const st of program.states) {
      checkExpr(st.init, [], false);
      if (st.scope !== "shared" || st.init.kind !== "Array") continue;
      for (const item of st.init.elements) seedItemFields(st.name, item);
    }
    for (const comp of program.computeds) {
      checkExpr(comp.expr, [], true);
    }
    for (const act of program.actions) {
      const owner = `action:${act.name}`;
      const origins = paramOrigins.get(owner);
      currentOwner = owner;
      checkStmts(act.body, [new Map(act.params.map((p, i) => [p, paramEntry(origins?.[i])]))], false);
      currentOwner = undefined;
    }
    for (const component of components.values()) {
      const owner = `component:${component.name}`;
      const origins = paramOrigins.get(owner);
      const scope = new Map(
        component.params.map((p, i): [string, ScopeEntry] => [
          p.name,
          p.event ? { kind: "callback" } : paramEntry(origins?.[i])
        ])
      );
      currentOwner = owner;
      checkViewNodes(component.children, [scope]);
      currentOwner = undefined;
    }
  };

  const unsupportedInView = (message: string, span: SourceSpan, hint?: string): void => {
    diagnostics.push({ code: "E008", severity: "error", message, hint, span });
  };

  /** Scope of the parameters of an event handler, after checking that the event provides them. */
  const eventScope = (
    event: string,
    params: string[],
    span: SourceSpan,
    tag?: string,
    resized?: ScopeEntry
  ): Map<string, ScopeEntry> => {
    if (event === "drop") {
      firstDrop ??= span;
      if (tag === undefined) unsupportedInView("'on drop' belongs on a component, not on the view.", span);
    }
    if (event === "tick" && tag !== undefined) {
      unsupportedInView("'on tick' belongs on the view: view on tick(dt) -> ... { ... }.", span);
    }
    if (event === "close" && !(tag && OVERLAYS.has(tag))) {
      unsupportedInView("'on close' only exists on 'modal' and 'drawer'.", span);
    }
    const owner = OWN_EVENTS.get(event);
    if (owner && tag !== owner) unsupportedInView(`'on ${event}' only exists on '${owner}'.`, span);
    if (event === "key" && tag !== undefined) {
      unsupportedInView("'on key' belongs on the view: view on key(\"Delete\") -> ... { ... }.", span);
    }
    const provided = event === "drop" || event === "resize" ? 2 : event === "close" || event === "key" ? 0 : 1;
    if (params.length > provided) {
      unsupportedInView(
        `'on ${event}' provides ${provided || "no"} value${provided === 1 ? "" : "s"}, not ${params.length}.`,
        span,
        event === "drop" ? "Use 'on drop(item, index): ...'." : event === "resize" ? "Use 'on resize(item, box): ...'." : undefined
      );
    }
    return new Map(
      params.map((name, i): [string, ScopeEntry] => {
        if (event === "resize" && i === 0) return [name, resized ?? { kind: "param" }];
        if (event !== "drop" || i > 0) return [name, { kind: "param" }];
        const [listName] = draggedLists;
        return draggedLists.size === 1
          ? [name, { kind: "shared-list-item", listName }]
          : [name, { kind: "param", pending: draggedLists.size === 0 }];
      })
    );
  };

  const checkOverlay = (node: ElementViewNode): void => {
    const has = (kind: "NamedArg" | "EventArg", name: string): boolean =>
      node.args.some((arg) => arg.kind === kind && (arg.kind === "NamedArg" ? arg.name : arg.event) === name);
    if (!has("NamedArg", "open") || !has("EventArg", "close")) {
      unsupportedInView(
        `'${node.tag}' needs both 'open:' and 'on close:'.`,
        node.span,
        `Keep the state in a local variable: ${node.tag}(open: isOpen, on close: isOpen = false) { ... }.`
      );
    }
    for (const arg of node.args) {
      const name = arg.kind === "NamedArg" ? arg.name : arg.kind === "EventArg" ? `on ${arg.event}` : "text";
      if (!["open", "title", "on close"].includes(name)) {
        unsupportedInView(`'${node.tag}' only accepts 'open:', 'title:' and 'on close:'.`, arg.span, "Put the rest inside its block.");
      }
    }
  };

  const checkDraggable = (item: ExprNode, span: SourceSpan, scopes: Map<string, ScopeEntry>[]): void => {
    if (isPending(item, scopes)) {
      pendingDrags.push({ owner: currentOwner, span });
      return;
    }
    firstDraggable ??= span;
    const listName = resolveItemOrigin(item, scopes);
    if (!listName) {
      unsupportedInView("'draggable:' needs an item of a shared list.", span, "Use it inside a 'for item in list' block.");
      return;
    }
    draggedItems.set(item, listName);
    if (!draggedLists.has(listName)) {
      draggedLists.add(listName);
      originsChanged = true; // Drop handlers seen earlier in this pass did not know it
    }
  };

  const checkComponentCall = (
    node: ElementViewNode,
    component: ComponentDeclNode,
    scopes: Map<string, ScopeEntry>[]
  ): void => {
    const { values, problems } = matchComponentCall(component, node);
    for (const { message, hint, span } of problems) unsupportedInView(message, span, hint);
    recordUse(`component:${component.name}`);
    recordCall(
      `component:${component.name}`,
      values.map((value) => (value?.kind === "EventArg" ? undefined : value)),
      scopes
    );
    for (const value of values) {
      if (value?.kind === "EventArg") {
        const params = new Map(value.params.map((name): [string, ScopeEntry] => [name, { kind: "param" }]));
        checkStmts(value.body, [...scopes, params], false);
      } else if (value) {
        checkExpr(value, scopes, false);
      }
    }
  };

  const isSharedState = (expr: ExprNode, scopes: Map<string, ScopeEntry>[]): boolean => {
    const name = rootOf(expr)?.name;
    const scoped = name ? lookupLocalScope(scopes, name) : undefined;
    return scoped ? scoped.kind === "shared-list-item" : symbols.get(name ?? "")?.kind === "shared";
  };

  const reportUnknownComponent = (node: ElementViewNode): void => {
    const isCustom = isComponentName(node.tag);
    if (hasSyntaxErrors && !isCustom) return;
    const known = [...components.keys(), ...COMPONENTS].filter((name) => name !== "app");
    const closest = closestName(node.tag, known);
    diagnostics.push({
      code: "E004",
      severity: "error",
      message: `Unknown component '${node.tag}'.`,
      hint: closest
        ? `Did you mean '${closest}'?`
        : isCustom
          ? `Declare it: component ${node.tag}(...) { ... }.`
          : "Use a built-in component, or declare your own, starting with a capital letter.",
      span: node.span
    });
  };

  const checkViewNodes = (nodes: ViewNode[], scopes: Map<string, ScopeEntry>[]): void => {
    for (const node of nodes) {
      if (node.kind === "For") {
        checkExpr(node.iterable, scopes, false);
        const { entry, provenance } = loopOver(node.iterable, scopes);
        forProvenance.set(node, provenance);
        const loopScope = new Map<string, ScopeEntry>([[node.iterator, entry]]);
        checkViewNodes(node.children, [...scopes, loopScope]);
      } else if (node.kind === "If") {
        checkExpr(node.condition, scopes, false);
        checkViewNodes(node.consequent, scopes);
        if (node.alternate) checkViewNodes(node.alternate, scopes);
      } else if (components.has(node.tag)) {
        checkComponentCall(node, components.get(node.tag)!, scopes);
      } else {
        if (!COMPONENTS.has(node.tag)) reportUnknownComponent(node);
        if (OVERLAYS.has(node.tag)) checkOverlay(node);
        const around = node.tag === "frame" ? node.args.find((arg) => arg.kind === "NamedArg" && arg.name === "around") : undefined;
        if (node.tag === "frame" && !around) {
          unsupportedInView("'frame' needs 'around:'.", node.span, "Give it the items to outline: frame(around: shapes.filter(...)).");
        }
        if (DRAWN.has(node.tag) && node.children.length > 0) unsupportedInView(`'${node.tag}' does not accept a block.`, node.span);
        for (const arg of node.args) {
          if (arg.kind === "PositionalArg") {
            checkExpr(arg.expr, scopes, false);
          } else if (arg.kind === "NamedArg") {
            checkExpr(arg.expr, scopes, false);
            if (arg.name === "bind" && node.tag === "viewport" && isSharedState(arg.expr, scopes)) {
              unsupportedInView(
                "The view of a 'viewport' cannot be shared: everyone would move it at the same time.",
                arg.span,
                "Keep it in a 'local' variable, or in a 'presence' one to let the others follow it."
              );
            } else if (arg.name === "bind") {
              checkMutationTarget(arg.expr, "=", undefined, arg.span, scopes, false);
            } else if (arg.name === "draggable") {
              checkDraggable(arg.expr, arg.span, scopes);
            } else if (arg.name === "open" && !OVERLAYS.has(node.tag)) {
              unsupportedInView("'open:' only exists on 'modal' and 'drawer'.", arg.span);
            }
          } else {
            const resized = around?.kind === "NamedArg" ? loopOver(around.expr, scopes).entry : undefined;
            const evScope = eventScope(arg.event, arg.params, arg.span, node.tag, resized);
            checkStmts(arg.body, [...scopes, evScope], arg.event === "move");
          }
        }
        checkViewNodes(node.children, scopes);
      }
    }
  };

  const checkKeys = (hook: ViewEventHook, taken: Set<string>): void => {
    if (hook.keys.length === 0) {
      unsupportedInView("'on key' needs the name of a key.", hook.span, 'For example: on key("Delete") -> ..., or on key("Mod+D") -> ...');
    }
    for (const { text, span } of hook.keys) {
      const shortcut = readShortcut(text);
      if ("problem" in shortcut) {
        unsupportedInView(shortcut.problem, span, shortcut.hint);
      } else if (taken.has(shortcut.name)) {
        unsupportedInView(`'${shortcut.name}' is already used by another 'on key'.`, span, "Keep a single one, and do both things there.");
      } else {
        taken.add(shortcut.name);
      }
    }
  };

  const checkView = (): void => {
    if (!program.view) return;
    const takenKeys = new Set<string>();
    for (const hook of program.view.hooks) {
      if (hook.event === "key") checkKeys(hook, takenKeys);
      checkStmts(hook.body, [eventScope(hook.event, hook.params, hook.span)], hook.event === "move");
    }
    checkViewNodes(program.view.children, []);
  };

  // 2. Analyze declarations and the view. Call sites found along the way tell which shared list each
  // action parameter comes from, so the pass restarts until that knowledge is stable.
  const declarationDiagnostics = diagnostics.length;
  do {
    originsChanged = false;
    diagnostics.length = declarationDiagnostics;
    readShared.clear();
    rootMutations.clear();
    listItemFields.clear();
    dynamicObjectAssigns.clear();
    mutationTargets.clear();
    references.clear();
    sharedFields.clear();
    objectFields.clear();
    uses.clear();
    pendingWrites.length = 0;
    pendingDrags.length = 0;
    draggedItems.clear();
    textProps.clear();
    textFields.clear();
    for (const st of stateDecls.values()) {
      if (st.scope !== "shared" || st.init.kind !== "Object") continue;
      const fields = new Map<string, FieldInfo>();
      for (const prop of st.init.properties) {
        const info: FieldInfo = {
          initial: evalStaticLiteral(prop.value, initialIdentity),
          seeded: true,
          isText: isTextExpr(prop.value),
          mutations: emptyMutationRecord()
        };
        declareField(info, prop, st.name);
        fields.set(prop.key, info);
      }
      objectFields.set(st.name, fields);
    }
    checkDeclarations();
    checkView();
  } while (originsChanged);

  for (const prop of textProps) {
    if (textFields.has(prop)) continue;
    diagnostics.push({
      code: "E006",
      severity: "error",
      message: `'@text' has no effect on '${prop.key}': it is not a field of a shared list or object.`,
      hint: "Put it in an item given to 'push' or 'insert', or in the initial value of a 'shared' variable.",
      span: prop.span
    });
  }

  // An action is often written before the button that calls it. Until the view uses it, its parameters
  // are only unknown (W003). Once it is used, an unresolved parameter means a call without argument.
  const used = new Set<string>();
  const markUsedBy = (owner: string | undefined): void => {
    for (const name of uses.get(owner) ?? []) {
      if (used.has(name)) continue;
      used.add(name);
      markUsedBy(name);
    }
  };
  markUsedBy(undefined);
  const isUsed = (owner: string | undefined): boolean => owner === undefined || used.has(owner);

  for (const component of components.values()) {
    if (isUsed(`component:${component.name}`)) continue;
    diagnostics.push({
      code: "W003",
      severity: "warning",
      message: `Component '${component.name}' is not used in the view yet.`,
      hint: "Call it from the view, or remove it if unused.",
      span: component.span
    });
  }
  for (const { owner, span } of pendingDrags) {
    if (isUsed(owner)) unsupportedInView("'draggable:' needs an item of a shared list.", span);
  }

  const warnedParams = new Set<string>();
  for (const { target, owner, param, span } of pendingWrites) {
    if (owner === undefined || used.has(owner)) {
      reportNotAListItem(param, true, span);
      continue;
    }
    const [kind, action] = owner.split(":") as [string, string];
    if (kind === "component") continue; // Not generated, and already reported above
    mutationTargets.set(target, { kind: "unresolved-param-field", action, param });
    const key = `${action}/${param}`;
    if (warnedParams.has(key)) continue;
    warnedParams.add(key);
    diagnostics.push({
      code: "W003",
      severity: "warning",
      message: `Action '${action}' is not used in the view yet, so the shared list behind '${param}' is unknown.`,
      hint: `Call it with an item of a shared list (e.g. on click: ${action}(item)), or remove it if unused.`,
      span
    });
  }

  if (firstDrop && !firstDraggable) {
    diagnostics.push({
      code: "W004",
      severity: "warning",
      message: "Nothing can be dropped here: no component is draggable.",
      hint: "Add 'draggable: item' to the component showing each item.",
      span: firstDrop
    });
  } else if (firstDraggable && !firstDrop) {
    diagnostics.push({
      code: "W004",
      severity: "warning",
      message: "This item can be dragged but not dropped anywhere.",
      hint: "Add 'on drop(item, index): ...' to the component receiving the items.",
      span: firstDraggable
    });
  }

  // 3. Infer CRDT schema and emit E002 & W001 diagnostics
  const sharedSchema: Record<string, CRDTFieldSchema> = {};
  const localSchema: Record<string, unknown> = {};
  const presenceSchema: Record<string, unknown> = {};

  const inferFieldSchema = (label: string, info: FieldInfo, declSpan: SourceSpan): CRDTFieldSchema => {
    const { hasAssign, hasAddSub, assignSpan } = info.mutations;
    if (info.isSharedText) {
      return { kind: "rga-text", initial: typeof info.initial === "string" ? info.initial : "" };
    }
    if (info.isText || !hasAddSub) {
      return { kind: "lww", initial: info.initial };
    }
    if (hasAssign) {
      diagnostics.push({
        code: "E002",
        severity: "error",
        message: `Conflicting CRDT inference on '${label}': '=' and '+='/'-=' are mixed.`,
        hint: "Use only '+='/'-=' for a distributed counter, or '=' for an LWW register.",
        span: assignSpan ?? declSpan
      });
      return { kind: "lww", initial: info.initial };
    }
    return { kind: "pn-counter", initial: typeof info.initial === "number" ? info.initial : 0 };
  };

  for (const st of program.states) {
    const initVal = evalStaticLiteral(st.init, (expr) => {
      const identity = initialIdentity(expr);
      const isUnknown = diagnostics.some(({ code, span }) => code === "E004" && span.offset === expr.span.offset);
      if (identity === undefined && !isUnknown) {
        diagnostics.push({
          code: "E010",
          severity: "error",
          message: `The initial value of '${st.name}' must be known before the app starts.`,
          hint: "Write a fixed value, such as 0 or \"\", then change the variable in an action or an event.",
          span: expr.span
        });
      }
      return identity;
    });

    if (st.scope === "local") {
      localSchema[st.name] = initVal;
      continue;
    }

    if (st.scope === "presence") {
      presenceSchema[st.name] = initVal;
      continue;
    }

    // W001: unused shared variable
    if (!readShared.has(st.name)) {
      const usedViaComputed = program.computeds.some(
        (c) => symbols.get(c.name)?.sourceSharedList === st.name
      );
      if (!usedViaComputed) {
        diagnostics.push({
          code: "W001",
          severity: "warning",
          message: `Shared variable '${st.name}' is synced over the network but never read.`,
          hint: "Display it in 'view' or remove it if unused.",
          span: st.span
        });
      }
    }

    // Shared text edited character by character -> RGA text
    if (st.annotation === "text") {
      if (!isTextExpr(st.init)) {
        diagnostics.push({
          code: "E006",
          severity: "error",
          message: `'@text' is for text, but '${st.name}' does not start with one.`,
          hint: `Give it a text as initial value (e.g. shared ${st.name} @text = "").`,
          span: st.init.span
        });
      }
      sharedSchema[st.name] = { kind: "rga-text", initial: typeof initVal === "string" ? initVal : "" };
      continue;
    }

    // Shared array -> ORList
    if (st.init.kind === "Array") {
      const content = st.init.elements.length > 0 ? { initial: initVal as unknown[] } : {};
      const fieldsMap = listItemFields.get(st.name);
      if (fieldsMap && fieldsMap.size > 0) {
        const fields: Record<string, CRDTFieldSchema> = {};
        for (const [fName, fInfo] of fieldsMap.entries()) {
          // An item starts with the text it is given, or with none
          const info = fInfo.isSharedText ? { ...fInfo, initial: "" } : fInfo;
          fields[fName] = inferFieldSchema(`${st.name}[].${fName}`, info, st.span);
        }
        sharedSchema[st.name] = {
          kind: "or-list",
          item: { kind: "crdt-map", fields },
          ...content
        };
      } else {
        sharedSchema[st.name] = {
          kind: "or-list",
          item: { kind: "lww", initial: null },
          ...content
        };
      }
      continue;
    }

    // Shared object -> CRDTMap
    if (st.init.kind === "Object") {
      const fields: Record<string, CRDTFieldSchema> = {};
      const dynamicAssign = dynamicObjectAssigns.get(st.name);
      for (const [fName, fInfo] of objectFields.get(st.name) ?? []) {
        if (dynamicAssign) recordMutation(fInfo.mutations, "=", dynamicAssign);
        fields[fName] = inferFieldSchema(`${st.name}.${fName}`, fInfo, st.span);
      }
      sharedSchema[st.name] = { kind: "crdt-map", fields };
      continue;
    }

    // Shared scalar -> PN-Counter or LWW-Register
    const mut = getRootMut(st.name);
    const isText = isTextExpr(st.init);
    if (mut.hasAssign && mut.hasAddSub && !st.annotation && !isText) {
      diagnostics.push({
        code: "E002",
        severity: "error",
        message: `Conflicting CRDT inference on shared variable '${st.name}': '=' and '+='/'-=' are mixed.`,
        hint: "Add '@lww' for Last-Write-Wins overwrites or '@counter' for a commutative counter.",
        span: mut.assignSpan ?? st.span
      });
    }

    if (st.annotation === "counter" || (mut.hasAddSub && st.annotation !== "lww" && !isText)) {
      sharedSchema[st.name] = {
        kind: "pn-counter",
        initial: typeof initVal === "number" ? initVal : 0
      };
    } else {
      sharedSchema[st.name] = {
        kind: "lww",
        initial: initVal
      };
    }
  }

  diagnostics.push(...checkSecurity(program));

  return {
    schema: {
      shared: sharedSchema,
      local: localSchema,
      presence: presenceSchema
    },
    symbols,
    forProvenance,
    mutationTargets,
    paramOrigins,
    draggedItems,
    references,
    sharedFields,
    usedComponents: new Set(
      program.components.map((component) => component.name).filter((name) => used.has(`component:${name}`))
    ),
    diagnostics
  };
}
