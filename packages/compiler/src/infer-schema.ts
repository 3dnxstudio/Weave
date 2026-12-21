import type { AppSchema, CRDTFieldSchema } from "@weave/crdt";
import type { SymbolInfo } from "./analyzer.js";
import type { AssignOp, ExprNode, ProgramNode } from "./ast.js";
import { evalStaticLiteral, isTextExpr } from "./static-values.js";
import type { Diagnostic, SourceSpan } from "./types.js";

export interface MutationRecord {
  hasAssign: boolean;
  hasAddSub: boolean;
  assignSpan?: SourceSpan;
  addSubSpan?: SourceSpan;
}

export interface FieldInfo {
  initial: unknown;
  /** True once `initial` comes from a declaration or pushed item rather than from a mutation site. */
  seeded: boolean;
  /** Known to hold a string, so `+=` concatenates instead of counting. */
  isText: boolean;
  /** Declared with `@text`, in at least one place. */
  isSharedText?: boolean;
  mutations: MutationRecord;
}

export function emptyMutationRecord(): MutationRecord {
  return { hasAssign: false, hasAddSub: false };
}

export function recordMutation(rec: MutationRecord, op: AssignOp, span: SourceSpan): void {
  if (op === "=") {
    rec.hasAssign = true;
    rec.assignSpan ??= span;
  } else {
    rec.hasAddSub = true;
    rec.addSubSpan ??= span;
  }
}

/** What the analysis has seen of the shared state of a program. */
export interface SharedStateUse {
  symbols: ReadonlyMap<string, SymbolInfo>;
  readShared: ReadonlySet<string>;
  rootMutations: ReadonlyMap<string, MutationRecord>;
  listItemFields: ReadonlyMap<string, ReadonlyMap<string, FieldInfo>>;
  objectFields: ReadonlyMap<string, ReadonlyMap<string, FieldInfo>>;
  /** Shared objects overwritten by a value whose fields are not statically known. */
  dynamicObjectAssigns: ReadonlyMap<string, SourceSpan>;
  initialIdentity: (expr: ExprNode) => unknown;
}

/** Chooses the CRDT of each shared variable from the way the program writes it, and reports E002, E006, E010 and W001. */
export function inferSchema(program: ProgramNode, use: SharedStateUse, diagnostics: Diagnostic[]): AppSchema {
  const { symbols, readShared, rootMutations, listItemFields, objectFields, dynamicObjectAssigns, initialIdentity } = use;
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
    const mut = rootMutations.get(st.name) ?? emptyMutationRecord();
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

  return { shared: sharedSchema, local: localSchema, presence: presenceSchema };
}
