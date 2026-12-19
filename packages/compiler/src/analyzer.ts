import type { AppSchema, CRDTFieldSchema } from "@weave/crdt";
import type {
  AssignOp,
  CRDTAnnotation,
  ExprNode,
  ProgramNode,
  StateDeclNode,
  StmtNode,
  ViewNode
} from "./ast.js";
import type { Diagnostic, ScopeKind, SourceSpan } from "./types.js";

export interface SymbolInfo {
  name: string;
  kind: ScopeKind | "computed" | "action";
  annotation?: CRDTAnnotation;
  span: SourceSpan;
  /** For a `computed` expression deriving from a `shared` list (e.g. `notes.filter(...)`). */
  sourceSharedList?: string;
}

export interface AnalysisResult {
  schema: AppSchema;
  symbols: Map<string, SymbolInfo>;
  /** Maps each `For` view node to its backing source (`shared` list, `peers`, or `local`). */
  forProvenance: Map<ViewNode, { kind: "shared-list"; listName: string } | { kind: "peers" } | { kind: "local" }>;
  diagnostics: Diagnostic[];
}

interface MutationRecord {
  hasAssign: boolean;
  hasAddSub: boolean;
  assignSpan?: SourceSpan;
  addSubSpan?: SourceSpan;
}

interface ListItemFieldInfo {
  initial: unknown;
  mutations: MutationRecord;
}

const BUILTINS = new Set(["me", "peers", "network"]);
const NON_DETERMINISTIC = new Set(["random", "now", "uid"]);

function evalStaticLiteral(expr: ExprNode): unknown {
  switch (expr.kind) {
    case "Literal":
      return expr.value;
    case "Array":
      return expr.elements.map(evalStaticLiteral);
    case "Object": {
      const obj: Record<string, unknown> = {};
      for (const prop of expr.properties) {
        obj[prop.key] = evalStaticLiteral(prop.value);
      }
      return obj;
    }
    case "Unary": {
      const v = evalStaticLiteral(expr.operand);
      if (expr.op === "-" && typeof v === "number") return -v;
      if (expr.op === "!") return !v;
      return null;
    }
    default:
      return null;
  }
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

export function analyze(program: ProgramNode): AnalysisResult {
  const diagnostics: Diagnostic[] = [];
  const symbols = new Map<string, SymbolInfo>();
  const forProvenance = new Map<
    ViewNode,
    { kind: "shared-list"; listName: string } | { kind: "peers" } | { kind: "local" }
  >();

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

  // Trace list provenance through computed filters/sorts (e.g., notes.filter(...))
  const resolveListOrigin = (expr: ExprNode): string | undefined => {
    if (expr.kind === "Ident") {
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
        return resolveListOrigin(expr.callee.object);
      }
    }
    return undefined;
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
  const listItemFields = new Map<string, Map<string, ListItemFieldInfo>>();

  const getRootMut = (name: string): MutationRecord => {
    let rec = rootMutations.get(name);
    if (!rec) {
      rec = emptyMutationRecord();
      rootMutations.set(name, rec);
    }
    return rec;
  };

  const getListFieldInfo = (listName: string, fieldName: string, fallbackInit: unknown = ""): ListItemFieldInfo => {
    let map = listItemFields.get(listName);
    if (!map) {
      map = new Map();
      listItemFields.set(listName, map);
    }
    let info = map.get(fieldName);
    if (!info) {
      info = { initial: fallbackInit, mutations: emptyMutationRecord() };
      map.set(fieldName, info);
    }
    return info;
  };

  interface ScopeEntry {
    kind: "param" | "lambda" | "peer-item" | "shared-list-item" | "local-item";
    listName?: string;
  }

  const lookupLocalScope = (scopes: Map<string, ScopeEntry>[], name: string): ScopeEntry | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const found = scopes[i]!.get(name);
      if (found) return found;
    }
    return undefined;
  };

  const rootIdentOf = (expr: ExprNode): string | undefined => {
    if (expr.kind === "Ident") return expr.name;
    if (expr.kind === "Member") return rootIdentOf(expr.object);
    if (expr.kind === "Index") return rootIdentOf(expr.object);
    return undefined;
  };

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
        if (lookupLocalScope(scopes, expr.name)) return;
        if (BUILTINS.has(expr.name)) return;
        const sym = symbols.get(expr.name);
        if (!sym) {
          diagnostics.push({
            code: "E004",
            severity: "error",
            message: `Unknown variable or symbol '${expr.name}'.`,
            span: expr.span
          });
          return;
        }
        if (sym.kind === "shared") readShared.add(expr.name);
        return;
      }

      case "Array":
        for (const el of expr.elements) checkExpr(el, scopes, inComputed);
        return;

      case "Object":
        for (const prop of expr.properties) checkExpr(prop.value, scopes, inComputed);
        return;

      case "Member":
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

        // Inspect push/insert object literals on shared lists to infer item field schemas
        if (expr.callee.kind === "Member" && expr.callee.object.kind === "Ident") {
          const targetName = expr.callee.object.name;
          const method = expr.callee.property;
          const sym = symbols.get(targetName);
          if (sym?.kind === "shared" && (method === "push" || method === "insert")) {
            const objArg = method === "push" ? expr.args[0] : expr.args[1];
            if (objArg?.kind === "Object") {
              for (const prop of objArg.properties) {
                const initVal = evalStaticLiteral(prop.value);
                const fallback = initVal !== null ? initVal : typeof initVal === "number" ? 0 : "";
                getListFieldInfo(targetName, prop.key, fallback);
              }
            }
          }
        }

        checkExpr(expr.callee, scopes, inComputed);
        for (const arg of expr.args) checkExpr(arg, scopes, inComputed);
      }
    }
  };

  const checkMutationTarget = (
    target: ExprNode,
    op: AssignOp,
    span: SourceSpan,
    scopes: Map<string, ScopeEntry>[],
    inHighFreqEvent: boolean
  ): void => {
    const rootName = rootIdentOf(target);
    if (!rootName) return;

    const scoped = lookupLocalScope(scopes, rootName);

    // E001: peers, peer loop items, me, and network are strictly read-only
    if (rootName === "peers" || rootName === "me" || rootName === "network" || scoped?.kind === "peer-item") {
      diagnostics.push({
        code: "E001",
        severity: "error",
        message: `Cannot mutate '${rootName}': '${scoped?.kind === "peer-item" ? "peers" : rootName}' state is read-only.`,
        hint: "Declare your own 'presence' or 'shared' variable to modify state.",
        span
      });
      return;
    }

    // Mutation of a field on a shared list item (e.g. note.votes += 1)
    if (scoped?.kind === "shared-list-item" && scoped.listName) {
      if (target.kind === "Member" && target.object.kind === "Ident") {
        const info = getListFieldInfo(scoped.listName, target.property);
        recordMutation(info.mutations, op, span);
      }
      if (inHighFreqEvent) {
        diagnostics.push({
          code: "W002",
          severity: "warning",
          message: `Mutating shared list '${scoped.listName}' inside a high-frequency 'on move' handler.`,
          hint: "Use 'presence' instead of 'shared' for 60 Hz pointer or cursor updates.",
          span
        });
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

    if (sym.kind === "shared") {
      recordMutation(getRootMut(rootName), op, span);
      if (inHighFreqEvent) {
        diagnostics.push({
          code: "W002",
          severity: "warning",
          message: `Mutating shared variable '${rootName}' inside 'on move' (60 Hz).`,
          hint: "Use 'presence' instead of 'shared' to avoid flooding the CRDT history.",
          span
        });
      }
    }
  };

  const checkStmts = (
    stmts: StmtNode[],
    scopes: Map<string, ScopeEntry>[],
    inHighFreqEvent: boolean
  ): void => {
    for (const stmt of stmts) {
      if (stmt.kind === "AssignStmt") {
        checkMutationTarget(stmt.target, stmt.op, stmt.span, scopes, inHighFreqEvent);
        checkExpr(stmt.value, scopes, false);
      } else if (stmt.kind === "IfStmt") {
        checkExpr(stmt.condition, scopes, false);
        checkStmts(stmt.consequent, scopes, inHighFreqEvent);
        if (stmt.alternate) checkStmts(stmt.alternate, scopes, inHighFreqEvent);
      } else {
        checkExpr(stmt.expr, scopes, false);
      }
    }
  };

  // 2. Analyze state initializers, computeds, and actions
  for (const st of program.states) {
    checkExpr(st.init, [], false);
  }
  for (const comp of program.computeds) {
    checkExpr(comp.expr, [], true);
  }
  for (const act of program.actions) {
    const paramScope = new Map<string, ScopeEntry>(
      act.params.map((p) => [p, { kind: "param" }])
    );
    checkStmts(act.body, [paramScope], false);
  }

  // 3. Analyze the view tree
  const checkViewNodes = (nodes: ViewNode[], scopes: Map<string, ScopeEntry>[]): void => {
    for (const node of nodes) {
      if (node.kind === "For") {
        checkExpr(node.iterable, scopes, false);
        let entry: ScopeEntry = { kind: "local-item" };
        if (node.iterable.kind === "Ident" && node.iterable.name === "peers") {
          entry = { kind: "peer-item" };
          forProvenance.set(node, { kind: "peers" });
        } else {
          const origin = resolveListOrigin(node.iterable);
          if (origin) {
            entry = { kind: "shared-list-item", listName: origin };
            forProvenance.set(node, { kind: "shared-list", listName: origin });
          } else {
            forProvenance.set(node, { kind: "local" });
          }
        }
        const loopScope = new Map<string, ScopeEntry>([[node.iterator, entry]]);
        checkViewNodes(node.children, [...scopes, loopScope]);
      } else if (node.kind === "If") {
        checkExpr(node.condition, scopes, false);
        checkViewNodes(node.consequent, scopes);
        if (node.alternate) checkViewNodes(node.alternate, scopes);
      } else {
        for (const arg of node.args) {
          if (arg.kind === "PositionalArg") {
            checkExpr(arg.expr, scopes, false);
          } else if (arg.kind === "NamedArg") {
            checkExpr(arg.expr, scopes, false);
            if (arg.name === "bind") {
              checkMutationTarget(arg.expr, "=", arg.span, scopes, false);
            }
          } else {
            const evScope = arg.param
              ? [new Map<string, ScopeEntry>([[arg.param, { kind: "param" }]])]
              : [];
            checkStmts(arg.body, [...scopes, ...evScope], arg.event === "move");
          }
        }
        checkViewNodes(node.children, scopes);
      }
    }
  };

  if (program.view) {
    for (const hook of program.view.hooks) {
      const hookScope = hook.param
        ? [new Map<string, ScopeEntry>([[hook.param, { kind: "param" }]])]
        : [];
      checkStmts(hook.body, hookScope, hook.event === "move");
    }
    checkViewNodes(program.view.children, []);
  }

  // 4. Infer CRDT schema and emit E002 & W001 diagnostics
  const sharedSchema: Record<string, CRDTFieldSchema> = {};
  const localSchema: Record<string, unknown> = {};
  const presenceSchema: Record<string, unknown> = {};

  for (const st of program.states) {
    const initVal = evalStaticLiteral(st.init);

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

    // Shared array -> ORList
    if (st.init.kind === "Array") {
      const fieldsMap = listItemFields.get(st.name);
      if (fieldsMap && fieldsMap.size > 0) {
        const fields: Record<string, CRDTFieldSchema> = {};
        for (const [fName, fInfo] of fieldsMap.entries()) {
          if (fInfo.mutations.hasAssign && fInfo.mutations.hasAddSub) {
            diagnostics.push({
              code: "E002",
              severity: "error",
              message: `Conflicting CRDT inference on '${st.name}[].${fName}': '=' and '+='/'-=' are mixed.`,
              hint: "Use only '+='/'-=' for a distributed counter, or '=' for an LWW register.",
              span: fInfo.mutations.assignSpan ?? st.span
            });
          }
          if (fInfo.mutations.hasAddSub && !fInfo.mutations.hasAssign) {
            fields[fName] = {
              kind: "pn-counter",
              initial: typeof fInfo.initial === "number" ? fInfo.initial : 0
            };
          } else {
            fields[fName] = { kind: "lww", initial: fInfo.initial };
          }
        }
        sharedSchema[st.name] = {
          kind: "or-list",
          item: { kind: "crdt-map", fields }
        };
      } else {
        sharedSchema[st.name] = {
          kind: "or-list",
          item: { kind: "lww", initial: null }
        };
      }
      continue;
    }

    // Shared object -> CRDTMap
    if (st.init.kind === "Object") {
      const fields: Record<string, CRDTFieldSchema> = {};
      for (const prop of st.init.properties) {
        fields[prop.key] = { kind: "lww", initial: evalStaticLiteral(prop.value) };
      }
      sharedSchema[st.name] = { kind: "crdt-map", fields };
      continue;
    }

    // Shared scalar -> PN-Counter or LWW-Register
    const mut = getRootMut(st.name);
    if (mut.hasAssign && mut.hasAddSub && !st.annotation) {
      diagnostics.push({
        code: "E002",
        severity: "error",
        message: `Conflicting CRDT inference on shared variable '${st.name}': '=' and '+='/'-=' are mixed.`,
        hint: "Add '@lww' for Last-Write-Wins overwrites or '@counter' for a commutative counter.",
        span: mut.assignSpan ?? st.span
      });
    }

    if (st.annotation === "counter" || (mut.hasAddSub && st.annotation !== "lww")) {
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

  return {
    schema: {
      shared: sharedSchema,
      local: localSchema,
      presence: presenceSchema
    },
    symbols,
    forProvenance,
    diagnostics
  };
}
