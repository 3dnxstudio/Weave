import type {
  ActionDeclNode,
  ComponentDeclNode,
  AppDeclNode,
  AssignOp,
  CRDTAnnotation,
  ComputedDeclNode,
  ElementArg,
  ElementViewNode,
  ExprNode,
  ForViewNode,
  IfStmtNode,
  IfViewNode,
  ObjectPropNode,
  ProgramNode,
  StateDeclNode,
  StmtNode,
  StyleNode,
  TemplatePart,
  ViewDeclNode,
  KeyName,
  ViewEventHook,
  ViewNode
} from "./ast.js";
import type { Token, TokenKind } from "./lexer.js";
import type { Diagnostic, ScopeKind, SourceSpan } from "./types.js";

export interface ParseResult {
  program: ProgramNode;
  diagnostics: Diagnostic[];
}

const VALID_ANNOTATIONS = new Set<CRDTAnnotation>(["counter", "lww", "text", "unique"]);

function mergeSpan(start: SourceSpan, end: SourceSpan): SourceSpan {
  const endOffset = end.offset + end.length;
  return {
    line: start.line,
    column: start.column,
    offset: start.offset,
    length: Math.max(1, endOffset - start.offset)
  };
}

export function parse(tokens: Token[]): ParseResult {
  const diagnostics: Diagnostic[] = [];
  let pos = 0;

  const peek = (delta = 0): Token => tokens[pos + delta] ?? tokens[tokens.length - 1]!;
  const previous = (): Token => tokens[Math.max(0, pos - 1)]!;
  const isAtEnd = (): boolean => peek().kind === "EOF";

  const advance = (): Token => {
    const tok = peek();
    if (!isAtEnd()) pos++;
    return tok;
  };

  const check = (kind: TokenKind, value?: string): boolean => {
    const tok = peek();
    if (tok.kind !== kind) return false;
    return value === undefined || tok.value === value;
  };

  const match = (kind: TokenKind, value?: string): Token | null => {
    if (check(kind, value)) return advance();
    return null;
  };

  const errorAt = (span: SourceSpan, message: string, hint?: string): void => {
    diagnostics.push({ code: "E000", severity: "error", message, hint, span });
  };

  const expect = (kind: TokenKind, expectedLabel: string, value?: string): Token => {
    if (check(kind, value)) return advance();
    const tok = peek();
    errorAt(tok.span, `Expected ${expectedLabel}, found '${tok.value || tok.kind}'.`);
    return tok;
  };

  const expectIdentOrKeywordName = (label: string): Token => {
    const tok = peek();
    if (tok.kind === "IDENT" || tok.kind === "KEYWORD") {
      return advance();
    }
    errorAt(tok.span, `Expected ${label}, found '${tok.value || tok.kind}'.`);
    return tok;
  };

  // --- Top-level declarations ---

  const parseAppDecl = (): AppDeclNode => {
    const start = expect("KEYWORD", "'app'", "app");
    const nameTok = expect("STRING", "a quoted application title");
    let room: string | undefined;
    let end = nameTok.span;

    if (match("KEYWORD", "room")) {
      const roomTok = expect("STRING", "a quoted room name");
      room = roomTok.value;
      end = roomTok.span;
    }

    return {
      kind: "AppDecl",
      name: nameTok.value,
      room,
      span: mergeSpan(start.span, end)
    };
  };

  const parseStateDecl = (): StateDeclNode => {
    const scopeTok = advance();
    const scope = scopeTok.value as ScopeKind;
    const nameTok = expect("IDENT", "a variable name");

    let annotation: CRDTAnnotation | undefined;
    if (match("AT")) {
      const annTok = expectIdentOrKeywordName("a CRDT annotation (@counter, @lww, @text, @unique)");
      if (VALID_ANNOTATIONS.has(annTok.value as CRDTAnnotation)) {
        annotation = annTok.value as CRDTAnnotation;
      } else {
        errorAt(
          annTok.span,
          `Unknown annotation '@${annTok.value}'.`,
          "Supported annotations: @counter, @lww, @text, @unique."
        );
      }
    }

    expect("ASSIGN", "'='");
    const init = parseExpr();
    match("SEMI");

    return {
      kind: "StateDecl",
      scope,
      name: nameTok.value,
      annotation,
      init,
      span: mergeSpan(scopeTok.span, init.span)
    };
  };

  const parseComputedDecl = (): ComputedDeclNode => {
    const start = expect("KEYWORD", "'computed'", "computed");
    const nameTok = expect("IDENT", "a computed property name");
    expect("ASSIGN", "'='");
    const expr = parseExpr();
    match("SEMI");
    return {
      kind: "ComputedDecl",
      name: nameTok.value,
      expr,
      span: mergeSpan(start.span, expr.span)
    };
  };

  const parseActionDecl = (): ActionDeclNode => {
    const start = expect("KEYWORD", "'action'", "action");
    const nameTok = expect("IDENT", "an action name");
    expect("LPAREN", "'('");
    const params: string[] = [];
    if (!check("RPAREN") && !isAtEnd()) {
      do {
        params.push(expect("IDENT", "a parameter name").value);
      } while (match("COMMA"));
    }
    expect("RPAREN", "')'");
    const body = parseStmtBlock();
    return {
      kind: "ActionDecl",
      name: nameTok.value,
      params,
      body,
      span: mergeSpan(start.span, previous().span)
    };
  };

  const parseComponentDecl = (): ComponentDeclNode => {
    const start = advance(); // 'component'
    const nameTok = expect("IDENT", "a component name");
    const params: ComponentDeclNode["params"] = [];
    if (match("LPAREN")) {
      if (!check("RPAREN") && !isAtEnd()) {
        do {
          const event = match("KEYWORD", "on") !== null;
          const param = event
            ? expectIdentOrKeywordName("an event name")
            : expect("IDENT", "a parameter name, or 'on' followed by an event name");
          params.push({ name: param.value, event, span: param.span });
        } while (match("COMMA"));
      }
      expect("RPAREN", "')'");
    }
    const children = parseViewBlock();
    return {
      kind: "ComponentDecl",
      name: nameTok.value,
      params,
      children,
      span: mergeSpan(start.span, previous().span)
    };
  };

  const parseStyle = (): StyleNode => {
    advance(); // 'style'
    const open = expect("LBRACE", "'{'");
    const text = match("STYLE");
    expect("RBRACE", "'}'");
    return { kind: "Style", text: text?.value ?? "", span: text?.span ?? open.span };
  };

  /** `(e)` after the name of an event, or `("Delete", "Backspace")` after `key`. */
  const parseEventParams = (event: string): { params: string[]; keys: KeyName[] } => {
    const params: string[] = [];
    const keys: KeyName[] = [];
    if (!match("LPAREN")) return { params, keys };
    do {
      if (event === "key" && check("STRING")) {
        const { value, span } = advance();
        keys.push({ text: value, span });
      } else {
        params.push(expect("IDENT", "an event parameter name").value);
      }
    } while (match("COMMA"));
    expect("RPAREN", "')'");
    return { params, keys };
  };

  const parseViewDecl = (): ViewDeclNode => {
    const start = expect("KEYWORD", "'view'", "view");
    const hooks: ViewEventHook[] = [];

    while (check("KEYWORD", "on")) {
      const hookStart = advance();
      const eventTok = expectIdentOrKeywordName("an event name");
      const { params, keys } = parseEventParams(eventTok.value);
      expect("ARROW", "'->'");
      const body = check("LBRACE") ? parseStmtBlock() : [parseStmt()];
      hooks.push({
        event: eventTok.value,
        params,
        keys,
        body,
        span: mergeSpan(hookStart.span, previous().span)
      });
    }

    const children = parseViewBlock();
    return {
      kind: "ViewDecl",
      hooks,
      children,
      span: mergeSpan(start.span, previous().span)
    };
  };

  // --- Statements ---

  const parseStmtBlock = (): StmtNode[] => {
    expect("LBRACE", "'{'");
    const stmts: StmtNode[] = [];
    while (!check("RBRACE") && !isAtEnd()) {
      if (match("SEMI")) continue;
      const before = pos;
      stmts.push(parseStmt());
      match("SEMI");
      if (pos === before) advance();
    }
    expect("RBRACE", "'}'");
    return stmts;
  };

  const parseStmt = (): StmtNode => {
    if (check("KEYWORD", "if")) {
      return parseIfStmt();
    }
    // `batch` is only special in front of a block, so it stays available as a name
    if (check("IDENT", "batch") && peek(1).kind === "LBRACE") {
      const start = advance();
      const body = parseStmtBlock();
      return { kind: "BatchStmt", body, span: mergeSpan(start.span, previous().span) };
    }
    if (check("IDENT", "let") && peek(1).kind === "IDENT") {
      const start = advance();
      const name = advance().value;
      expect("ASSIGN", "'='");
      const value = parseExpr();
      return { kind: "LetStmt", name, value, span: mergeSpan(start.span, value.span) };
    }
    if (check("KEYWORD", "for")) {
      const start = advance();
      const iterator = expect("IDENT", "a loop variable").value;
      expect("KEYWORD", "'in'", "in");
      const iterable = parseExpr();
      const body = parseStmtBlock();
      return { kind: "ForStmt", iterator, iterable, body, span: mergeSpan(start.span, previous().span) };
    }
    const expr = parseExpr();
    if (check("ASSIGN") || check("PLUS_ASSIGN") || check("MINUS_ASSIGN")) {
      const opTok = advance();
      const value = parseExpr();
      return {
        kind: "AssignStmt",
        target: expr,
        op: opTok.value as AssignOp,
        value,
        span: mergeSpan(expr.span, value.span)
      };
    }
    return {
      kind: "ExprStmt",
      expr,
      span: expr.span
    };
  };

  const parseIfStmt = (): IfStmtNode => {
    const start = expect("KEYWORD", "'if'", "if");
    const condition = parseExpr();
    const consequent = parseStmtBlock();
    let alternate: StmtNode[] | undefined;
    if (match("KEYWORD", "else")) {
      alternate = check("KEYWORD", "if") ? [parseIfStmt()] : parseStmtBlock();
    }
    return {
      kind: "IfStmt",
      condition,
      consequent,
      alternate,
      span: mergeSpan(start.span, previous().span)
    };
  };

  // --- View nodes ---

  const parseViewBlock = (): ViewNode[] => {
    expect("LBRACE", "'{'");
    const nodes: ViewNode[] = [];
    while (!check("RBRACE") && !isAtEnd()) {
      const before = pos;
      nodes.push(parseViewNode());
      if (pos === before) advance();
    }
    expect("RBRACE", "'}'");
    return nodes;
  };

  const parseViewNode = (): ViewNode => {
    if (check("KEYWORD", "for")) {
      const start = advance();
      const iterator = expect("IDENT", "a loop variable").value;
      expect("KEYWORD", "'in'", "in");
      const iterable = parseExpr();
      const children = parseViewBlock();
      const node: ForViewNode = {
        kind: "For",
        iterator,
        iterable,
        children,
        span: mergeSpan(start.span, previous().span)
      };
      return node;
    }

    if (check("KEYWORD", "if")) {
      const start = advance();
      const condition = parseExpr();
      const consequent = parseViewBlock();
      let alternate: ViewNode[] | undefined;
      if (match("KEYWORD", "else")) {
        alternate = check("KEYWORD", "if") ? [parseViewNode()] : parseViewBlock();
      }
      const node: IfViewNode = {
        kind: "If",
        condition,
        consequent,
        alternate,
        span: mergeSpan(start.span, previous().span)
      };
      return node;
    }

    if (
      check("IDENT") &&
      (peek(1).kind === "ASSIGN" || peek(1).kind === "PLUS_ASSIGN" || peek(1).kind === "MINUS_ASSIGN")
    ) {
      const badStmt = parseStmt();
      diagnostics.push({
        code: "E003",
        severity: "error",
        message: "State mutations are only allowed inside an 'action' block or an 'on' event handler.",
        hint: "Move this mutation into an action or event handler (e.g., on click: ...).",
        span: badStmt.span
      });
      return {
        kind: "Element",
        tag: "empty",
        args: [],
        children: [],
        span: badStmt.span
      };
    }

    const tagTok = expect("IDENT", "a UI component tag");
    const args: ElementArg[] = [];

    if (match("LPAREN")) {
      if (!check("RPAREN") && !isAtEnd()) {
        do {
          args.push(parseElementArg());
        } while (match("COMMA"));
      }
      expect("RPAREN", "')'");
    }

    const children = check("LBRACE") ? parseViewBlock() : [];
    const node: ElementViewNode = {
      kind: "Element",
      tag: tagTok.value,
      args,
      children,
      span: mergeSpan(tagTok.span, previous().span)
    };
    return node;
  };

  const parseElementArg = (): ElementArg => {
    // on click: addNote  |  on drag(e): { ... }  |  on click: note.votes += 1
    if (check("KEYWORD", "on")) {
      const start = advance();
      const eventTok = expectIdentOrKeywordName("an event name");
      const { params } = parseEventParams(eventTok.value);
      expect("COLON", "':'");
      const body = check("LBRACE") ? parseStmtBlock() : [parseStmt()];
      return {
        kind: "EventArg",
        event: eventTok.value,
        params,
        body,
        span: mergeSpan(start.span, previous().span)
      };
    }

    // Named argument: key: expr
    if ((check("IDENT") || check("KEYWORD")) && peek(1).kind === "COLON") {
      const keyTok = advance();
      advance(); // ':'
      const expr = parseExpr();
      return {
        kind: "NamedArg",
        name: keyTok.value,
        expr,
        span: mergeSpan(keyTok.span, expr.span)
      };
    }

    const expr = parseExpr();
    return {
      kind: "PositionalArg",
      expr,
      span: expr.span
    };
  };

  // --- Expressions (precedence climbing) ---

  const parseExpr = (): ExprNode => parseLambda();

  const parseLambda = (): ExprNode => {
    if (check("IDENT") && peek(1).kind === "ARROW") {
      const paramTok = advance();
      advance(); // '->'
      const body = parseExpr();
      return {
        kind: "Lambda",
        param: paramTok.value,
        body,
        span: mergeSpan(paramTok.span, body.span)
      };
    }
    return parseOr();
  };

  const parseOr = (): ExprNode => {
    let left = parseAnd();
    while (match("OR")) {
      const right = parseAnd();
      left = { kind: "Binary", op: "||", left, right, span: mergeSpan(left.span, right.span) };
    }
    return left;
  };

  const parseAnd = (): ExprNode => {
    let left = parseEquality();
    while (match("AND")) {
      const right = parseEquality();
      left = { kind: "Binary", op: "&&", left, right, span: mergeSpan(left.span, right.span) };
    }
    return left;
  };

  const parseEquality = (): ExprNode => {
    let left = parseComparison();
    while (check("EQ") || check("NEQ")) {
      const op = advance().value;
      const right = parseComparison();
      left = { kind: "Binary", op, left, right, span: mergeSpan(left.span, right.span) };
    }
    return left;
  };

  const parseComparison = (): ExprNode => {
    let left = parseTerm();
    while (check("LT") || check("LTE") || check("GT") || check("GTE")) {
      const op = advance().value;
      const right = parseTerm();
      left = { kind: "Binary", op, left, right, span: mergeSpan(left.span, right.span) };
    }
    return left;
  };

  const parseTerm = (): ExprNode => {
    let left = parseFactor();
    while (check("PLUS") || check("MINUS")) {
      const op = advance().value;
      const right = parseFactor();
      left = { kind: "Binary", op, left, right, span: mergeSpan(left.span, right.span) };
    }
    return left;
  };

  const parseFactor = (): ExprNode => {
    let left = parseUnary();
    while (check("STAR") || check("SLASH")) {
      const op = advance().value;
      const right = parseUnary();
      left = { kind: "Binary", op, left, right, span: mergeSpan(left.span, right.span) };
    }
    return left;
  };

  const parseUnary = (): ExprNode => {
    if (check("BANG") || check("MINUS")) {
      const opTok = advance();
      const operand = parseUnary();
      return {
        kind: "Unary",
        op: opTok.value as "!" | "-",
        operand,
        span: mergeSpan(opTok.span, operand.span)
      };
    }
    return parsePostfix();
  };

  const parsePostfix = (): ExprNode => {
    let expr = parsePrimary();

    while (true) {
      if (match("DOT")) {
        const propTok = match("ITEM_ID") ?? expectIdentOrKeywordName("a property name");
        expr = {
          kind: "Member",
          object: expr,
          property: propTok.value,
          span: mergeSpan(expr.span, propTok.span)
        };
        continue;
      }

      if (match("LBRACKET")) {
        const index = parseExpr();
        const close = expect("RBRACKET", "']'");
        expr = {
          kind: "Index",
          object: expr,
          index,
          span: mergeSpan(expr.span, close.span)
        };
        continue;
      }

      if (match("LPAREN")) {
        const args: ExprNode[] = [];
        if (!check("RPAREN") && !isAtEnd()) {
          do {
            args.push(parseExpr());
          } while (match("COMMA"));
        }
        const close = expect("RPAREN", "')'");
        expr = {
          kind: "Call",
          callee: expr,
          args,
          span: mergeSpan(expr.span, close.span)
        };
        continue;
      }

      break;
    }

    return expr;
  };

  const parsePrimary = (): ExprNode => {
    const tok = peek();

    if (tok.kind === "NUMBER") {
      advance();
      return { kind: "Literal", value: Number(tok.value), span: tok.span };
    }

    if (tok.kind === "STRING") {
      advance();
      return { kind: "Literal", value: tok.value, span: tok.span };
    }

    if (tok.kind === "TEMPLATE_HEAD") {
      const head = advance();
      const parts: TemplatePart[] = [];
      if (head.value.length > 0) parts.push({ kind: "text", value: head.value });

      let endSpan = head.span;
      while (true) {
        const interpolated = parseExpr();
        parts.push({ kind: "expr", expr: interpolated });

        if (check("TEMPLATE_MID")) {
          const mid = advance();
          if (mid.value.length > 0) parts.push({ kind: "text", value: mid.value });
          endSpan = mid.span;
          continue;
        }
        if (check("TEMPLATE_TAIL")) {
          const tail = advance();
          if (tail.value.length > 0) parts.push({ kind: "text", value: tail.value });
          endSpan = tail.span;
          break;
        }
        errorAt(peek().span, "Expected end of interpolated string.");
        break;
      }

      return { kind: "Template", parts, span: mergeSpan(head.span, endSpan) };
    }

    if (tok.kind === "KEYWORD" && (tok.value === "true" || tok.value === "false" || tok.value === "null")) {
      advance();
      const val = tok.value === "true" ? true : tok.value === "false" ? false : null;
      return { kind: "Literal", value: val, span: tok.span };
    }

    if (tok.kind === "IDENT") {
      advance();
      return { kind: "Ident", name: tok.value, span: tok.span };
    }

    if (match("LPAREN")) {
      const inner = parseExpr();
      expect("RPAREN", "')'");
      return inner;
    }

    if (match("LBRACKET")) {
      const elements: ExprNode[] = [];
      if (!check("RBRACKET") && !isAtEnd()) {
        do {
          elements.push(parseExpr());
        } while (match("COMMA"));
      }
      const close = expect("RBRACKET", "']'");
      return { kind: "Array", elements, span: mergeSpan(tok.span, close.span) };
    }

    if (match("LBRACE")) {
      const properties: ObjectPropNode[] = [];
      if (!check("RBRACE") && !isAtEnd()) {
        do {
          const keyTok = expectIdentOrKeywordName("an object property name");
          const annotation = match("AT") && expectIdentOrKeywordName("'text'");
          if (annotation && annotation.value !== "text") {
            errorAt(annotation.span, `'@${annotation.value}' cannot be put on a field.`, "Only '@text' can.");
          }
          expect("COLON", "':'");
          const val = parseExpr();
          properties.push({
            key: keyTok.value,
            ...(annotation?.value === "text" && { isSharedText: true }),
            value: val,
            span: mergeSpan(keyTok.span, val.span)
          });
        } while (match("COMMA"));
      }
      const close = expect("RBRACE", "'}'");
      return { kind: "Object", properties, span: mergeSpan(tok.span, close.span) };
    }

    errorAt(tok.span, `Expected an expression, found '${tok.value || tok.kind}'.`);
    advance();
    return { kind: "Literal", value: null, span: tok.span };
  };

  // --- Root loop ---

  const startSpan = peek().span;
  let app: AppDeclNode | undefined;
  const states: StateDeclNode[] = [];
  const computeds: ComputedDeclNode[] = [];
  const actions: ActionDeclNode[] = [];
  const components: ComponentDeclNode[] = [];
  const styles: StyleNode[] = [];
  let view: ViewDeclNode | undefined;

  while (!isAtEnd()) {
    const tok = peek();
    if (tok.kind === "KEYWORD") {
      if (tok.value === "app") {
        app = parseAppDecl();
        continue;
      }
      if (tok.value === "local" || tok.value === "shared" || tok.value === "presence") {
        states.push(parseStateDecl());
        continue;
      }
      if (tok.value === "computed") {
        computeds.push(parseComputedDecl());
        continue;
      }
      if (tok.value === "action") {
        actions.push(parseActionDecl());
        continue;
      }
      if (tok.value === "view") {
        view = parseViewDecl();
        continue;
      }
    }

    // Only special at the top level, so they stay available as names
    if (check("IDENT", "component") && peek(1).kind === "IDENT") {
      components.push(parseComponentDecl());
      continue;
    }
    if (check("IDENT", "style") && peek(1).kind === "LBRACE") {
      styles.push(parseStyle());
      continue;
    }

    errorAt(
      tok.span,
      `Unexpected top-level token '${tok.value || tok.kind}'.`,
      "Expected one of: app, local, shared, presence, computed, action, component, style, or view."
    );
    advance();
  }

  const program: ProgramNode = {
    kind: "Program",
    app,
    states,
    computeds,
    actions,
    components,
    styles,
    view,
    span: mergeSpan(startSpan, previous().span)
  };

  return { program, diagnostics };
}
