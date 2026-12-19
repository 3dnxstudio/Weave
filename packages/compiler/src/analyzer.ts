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
  /** Pour un `computed` qui filtre/trie une liste `shared`, nom de la liste source. */
  sourceSharedList?: string;
}

export interface AnalysisResult {
  schema: AppSchema;
  symbols: Map<string, SymbolInfo>;
  /** Associe chaque nœud `For` à la liste partagée source (ou `"peers"`). */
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

  // 1. Enregistrement de tous les symboles racine
  const stateDecls = new Map<string, StateDeclNode>();
  for (const st of program.states) {
    if (symbols.has(st.name)) {
      diagnostics.push({
        code: "E004",
        severity: "error",
        message: `La variable '${st.name}' est déjà déclarée.`,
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

  // Provenance des computed qui dérivent d'une liste shared (ex: notes.filter(...))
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

  // Suivi des lectures et mutations pour inférence CRDT + avertissements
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
            message: `Variable ou symbole introuvable : '${expr.name}'.`,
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
        // E005 : appels non déterministes interdits dans computed
        if (inComputed) {
          if (expr.callee.kind === "Ident" && NON_DETERMINISTIC.has(expr.callee.name)) {
            diagnostics.push({
              code: "E005",
              severity: "error",
              message: `Un bloc 'computed' doit être pur et déterministe : appel à '${expr.callee.name}()' interdit.`,
              hint: "Calculez cette valeur dans une action et stockez-la dans un état.",
              span: expr.span
            });
          } else if (expr.callee.kind === "Member" && NON_DETERMINISTIC.has(expr.callee.property)) {
            diagnostics.push({
              code: "E005",
              severity: "error",
              message: `Un bloc 'computed' doit être pur et déterministe : appel à '.${expr.callee.property}()' interdit.`,
              span: expr.span
            });
          }
        }

        // Détection des push/insert sur une liste shared pour inférer le schéma des items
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

    // E001 : interdiction stricte de muter `peers`, un élément de `peers`, `me` ou `network`
    if (rootName === "peers" || rootName === "me" || rootName === "network" || scoped?.kind === "peer-item") {
      diagnostics.push({
        code: "E001",
        severity: "error",
        message: `Impossible de muter '${rootName}' : les états '${scoped?.kind === "peer-item" ? "peers" : rootName}' sont en lecture seule.`,
        hint: "Déclarez votre propre variable 'presence' ou 'shared' pour modifier un état.",
        span
      });
      return;
    }

    // Mutation d'un champ d'item dans une liste partagée (ex: note.votes += 1)
    if (scoped?.kind === "shared-list-item" && scoped.listName) {
      if (target.kind === "Member" && target.object.kind === "Ident") {
        const info = getListFieldInfo(scoped.listName, target.property);
        recordMutation(info.mutations, op, span);
      }
      if (inHighFreqEvent) {
        diagnostics.push({
          code: "W002",
          severity: "warning",
          message: `Mutation de la liste partagée '${scoped.listName}' dans un événement haute fréquence ('on move').`,
          hint: "Utilisez 'presence' au lieu de 'shared' pour les curseurs ou mouvements à 60 Hz.",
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
        message: `Variable introuvable : '${rootName}'.`,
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
          message: `Mutation de la variable partagée '${rootName}' dans 'on move' (60 Hz).`,
          hint: "Utilisez 'presence' au lieu de 'shared' pour éviter de saturer l'historique CRDT.",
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

  // 2. Analyse des initialisateurs d'état, computeds, actions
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

  // 3. Analyse de la view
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

  // 4. Inférence du schéma CRDT + détection E002 & W001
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

    // W001 : shared jamais lue
    if (!readShared.has(st.name)) {
      // Vérifie aussi si elle est lue indirectement via un computed utilisé dans la view
      const usedViaComputed = program.computeds.some(
        (c) => symbols.get(c.name)?.sourceSharedList === st.name
      );
      if (!usedViaComputed) {
        diagnostics.push({
          code: "W001",
          severity: "warning",
          message: `La variable partagée '${st.name}' est synchronisée sur le réseau mais jamais lue.`,
          hint: "Affichez-la dans la 'view' ou supprimez-la si elle est inutile.",
          span: st.span
        });
      }
    }

    // Liste partagée -> ORList
    if (st.init.kind === "Array") {
      const fieldsMap = listItemFields.get(st.name);
      if (fieldsMap && fieldsMap.size > 0) {
        const fields: Record<string, CRDTFieldSchema> = {};
        for (const [fName, fInfo] of fieldsMap.entries()) {
          if (fInfo.mutations.hasAssign && fInfo.mutations.hasAddSub) {
            diagnostics.push({
              code: "E002",
              severity: "error",
              message: `Conflit d'inférence CRDT sur '${st.name}[].${fName}' : '=' et '+='/'-=' sont mélangés.`,
              hint: "Utilisez uniquement '+='/'-=' pour un compteur distribué, ou '=' pour un registre LWW.",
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

    // Objet partagé -> CRDTMap
    if (st.init.kind === "Object") {
      const fields: Record<string, CRDTFieldSchema> = {};
      for (const prop of st.init.properties) {
        fields[prop.key] = { kind: "lww", initial: evalStaticLiteral(prop.value) };
      }
      sharedSchema[st.name] = { kind: "crdt-map", fields };
      continue;
    }

    // Scalaire partagé -> PN-Counter ou LWW-Register
    const mut = getRootMut(st.name);
    if (mut.hasAssign && mut.hasAddSub && !st.annotation) {
      diagnostics.push({
        code: "E002",
        severity: "error",
        message: `Conflit d'inférence CRDT sur la variable partagée '${st.name}' : '=' et '+='/'-=' sont mélangés.`,
        hint: "Ajoutez '@lww' pour un écrasement simple ou '@counter' si vous souhaitez un compteur commutatif.",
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
