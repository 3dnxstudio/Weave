import type { SourceSpan, ScopeKind } from "./types.js";

export type CRDTAnnotation = "counter" | "lww" | "text" | "unique";

export interface ProgramNode {
  kind: "Program";
  app?: AppDeclNode;
  states: StateDeclNode[];
  computeds: ComputedDeclNode[];
  actions: ActionDeclNode[];
  components: ComponentDeclNode[];
  styles: StyleNode[];
  view?: ViewDeclNode;
  span: SourceSpan;
}

export interface AppDeclNode {
  kind: "AppDecl";
  name: string;
  room?: string;
  span: SourceSpan;
}

export interface StateDeclNode {
  kind: "StateDecl";
  scope: ScopeKind;
  name: string;
  annotation?: CRDTAnnotation;
  init: ExprNode;
  span: SourceSpan;
}

export interface ComputedDeclNode {
  kind: "ComputedDecl";
  name: string;
  expr: ExprNode;
  span: SourceSpan;
}

export interface ActionDeclNode {
  kind: "ActionDecl";
  name: string;
  params: string[];
  body: StmtNode[];
  span: SourceSpan;
}

/** `component TaskCard(task, on open) { ... }` */
export interface ComponentDeclNode {
  kind: "ComponentDecl";
  name: string;
  params: Array<{ name: string; event: boolean; span: SourceSpan }>;
  children: ViewNode[];
  span: SourceSpan;
}

/** `style { ... }`, whose text is compiled by `style.ts`. `span` covers the text between the braces. */
export interface StyleNode {
  kind: "Style";
  text: string;
  span: SourceSpan;
}

/** Name of a key, as written in `on key("Delete")`. */
export interface KeyName {
  text: string;
  span: SourceSpan;
}

export interface ViewEventHook {
  event: string;
  params: string[];
  /** For `on key`. */
  keys: KeyName[];
  body: StmtNode[];
  span: SourceSpan;
}

export interface ViewDeclNode {
  kind: "ViewDecl";
  hooks: ViewEventHook[];
  children: ViewNode[];
  span: SourceSpan;
}

export type ViewNode = ElementViewNode | ForViewNode | IfViewNode;

export type ElementArg =
  | { kind: "PositionalArg"; expr: ExprNode; span: SourceSpan }
  | { kind: "NamedArg"; name: string; expr: ExprNode; span: SourceSpan }
  | { kind: "EventArg"; event: string; params: string[]; body: StmtNode[]; span: SourceSpan };

export interface ElementViewNode {
  kind: "Element";
  tag: string;
  args: ElementArg[];
  children: ViewNode[];
  span: SourceSpan;
}

export interface ForViewNode {
  kind: "For";
  iterator: string;
  iterable: ExprNode;
  children: ViewNode[];
  span: SourceSpan;
}

export interface IfViewNode {
  kind: "If";
  condition: ExprNode;
  consequent: ViewNode[];
  alternate?: ViewNode[];
  span: SourceSpan;
}

export type AssignOp = "=" | "+=" | "-=";

export type StmtNode = AssignStmtNode | LetStmtNode | IfStmtNode | ForStmtNode | BatchStmtNode | ExprStmtNode;

/** `let speed = 220 * dt`: a name for a value, until the end of the block. */
export interface LetStmtNode {
  kind: "LetStmt";
  name: string;
  value: ExprNode;
  span: SourceSpan;
}

/** `for star in stars { ... }` in an action. The list is read once, so the block may change it. */
export interface ForStmtNode {
  kind: "ForStmt";
  iterator: string;
  iterable: ExprNode;
  body: StmtNode[];
  span: SourceSpan;
}

export interface AssignStmtNode {
  kind: "AssignStmt";
  target: ExprNode;
  op: AssignOp;
  value: ExprNode;
  span: SourceSpan;
}

export interface IfStmtNode {
  kind: "IfStmt";
  condition: ExprNode;
  consequent: StmtNode[];
  alternate?: StmtNode[];
  span: SourceSpan;
}

/** `batch { ... }`: the writes of the block reach the other peers as a single update. */
export interface BatchStmtNode {
  kind: "BatchStmt";
  body: StmtNode[];
  span: SourceSpan;
}

export interface ExprStmtNode {
  kind: "ExprStmt";
  expr: ExprNode;
  span: SourceSpan;
}

export type ExprNode =
  | LiteralExprNode
  | TemplateExprNode
  | IdentExprNode
  | ArrayExprNode
  | ObjectExprNode
  | MemberExprNode
  | IndexExprNode
  | CallExprNode
  | UnaryExprNode
  | BinaryExprNode
  | LambdaExprNode;

export interface LiteralExprNode {
  kind: "Literal";
  value: string | number | boolean | null;
  span: SourceSpan;
}

export type TemplatePart =
  | { kind: "text"; value: string }
  | { kind: "expr"; expr: ExprNode };

export interface TemplateExprNode {
  kind: "Template";
  parts: TemplatePart[];
  span: SourceSpan;
}

export interface IdentExprNode {
  kind: "Ident";
  name: string;
  span: SourceSpan;
}

export interface ArrayExprNode {
  kind: "Array";
  elements: ExprNode[];
  span: SourceSpan;
}

export interface ObjectPropNode {
  key: string;
  /** `{ body @text: "" }`: a text that several people can edit at the same time. */
  isSharedText?: boolean;
  value: ExprNode;
  span: SourceSpan;
}

export interface ObjectExprNode {
  kind: "Object";
  properties: ObjectPropNode[];
  span: SourceSpan;
}

export interface MemberExprNode {
  kind: "Member";
  object: ExprNode;
  property: string;
  span: SourceSpan;
}

export interface IndexExprNode {
  kind: "Index";
  object: ExprNode;
  index: ExprNode;
  span: SourceSpan;
}

export interface CallExprNode {
  kind: "Call";
  callee: ExprNode;
  args: ExprNode[];
  span: SourceSpan;
}

export interface UnaryExprNode {
  kind: "Unary";
  op: "!" | "-";
  operand: ExprNode;
  span: SourceSpan;
}

export interface BinaryExprNode {
  kind: "Binary";
  op: string;
  left: ExprNode;
  right: ExprNode;
  span: SourceSpan;
}

/** Instructions of the language, with an example. A program may use these names for something else. */
export const INSTRUCTIONS: ReadonlyMap<string, string> = new Map([
  ["undo", 'button("Undo", on click: undo())'],
  ["redo", 'button("Redo", on click: redo())'],
  ["sound", 'on click: sound("pickup")']
]);

/** `undo()`, `redo()`, also written without parentheses, or `sound("pickup")`. */
export function instructionOf(expr: ExprNode): { name: string; args: ExprNode[] } | undefined {
  const callee = expr.kind === "Call" ? expr.callee : expr;
  const args = expr.kind === "Call" ? expr.args : [];
  if (callee.kind !== "Ident" || !INSTRUCTIONS.has(callee.name)) return undefined;
  return args.length === (callee.name === "sound" ? 1 : 0) ? { name: callee.name, args } : undefined;
}

export interface LambdaExprNode {
  kind: "Lambda";
  param: string;
  body: ExprNode;
  span: SourceSpan;
}
