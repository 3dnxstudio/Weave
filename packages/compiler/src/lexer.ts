import type { Diagnostic, SourceSpan } from "./types.js";

export type TokenKind =
  | "IDENT"
  /** `$id`, the identity of a shared list item. */
  | "ITEM_ID"
  /** Text between the braces of a top-level `style { ... }`, which is CSS. */
  | "STYLE"
  | "NUMBER"
  | "STRING"
  | "TEMPLATE_HEAD"
  | "TEMPLATE_MID"
  | "TEMPLATE_TAIL"
  | "KEYWORD"
  | "LPAREN"
  | "RPAREN"
  | "LBRACE"
  | "RBRACE"
  | "LBRACKET"
  | "RBRACKET"
  | "COMMA"
  | "COLON"
  | "SEMI"
  | "DOT"
  | "AT"
  | "ARROW"
  | "ASSIGN"
  | "PLUS_ASSIGN"
  | "MINUS_ASSIGN"
  | "EQ"
  | "NEQ"
  | "LT"
  | "LTE"
  | "GT"
  | "GTE"
  | "AND"
  | "OR"
  | "PLUS"
  | "MINUS"
  | "STAR"
  | "SLASH"
  | "BANG"
  | "EOF";

export interface Token {
  kind: TokenKind;
  value: string;
  span: SourceSpan;
}

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

const KEYWORDS = new Set([
  "app",
  "room",
  "local",
  "shared",
  "presence",
  "computed",
  "action",
  "view",
  "if",
  "else",
  "for",
  "in",
  "on",
  "true",
  "false",
  "null"
]);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

export function lex(source: string): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];

  let offset = 0;
  let line = 1;
  let column = 1;

  // Nesting of the blocks, to recognize what is at the top level
  let blockDepth = 0;

  // Stack tracking brace nesting depth inside "${ ... }" string interpolations
  const templateBraceDepths: number[] = [];

  const peek = (delta = 0): string => source[offset + delta] ?? "";

  const advance = (): string => {
    const ch = source[offset] ?? "";
    offset++;
    if (ch === "\n") {
      line++;
      column = 1;
    } else {
      column++;
    }
    return ch;
  };

  const makeSpan = (startLine: number, startCol: number, startOffset: number): SourceSpan => ({
    line: startLine,
    column: startCol,
    offset: startOffset,
    length: Math.max(1, offset - startOffset)
  });

  const scanStringContinuation = (
    startLine: number,
    startCol: number,
    startOffset: number,
    isContinuation: boolean
  ): void => {
    let text = "";
    while (offset < source.length) {
      const ch = peek();
      if (ch === '"') {
        advance();
        tokens.push({
          kind: isContinuation ? "TEMPLATE_TAIL" : "STRING",
          value: text,
          span: makeSpan(startLine, startCol, startOffset)
        });
        return;
      }
      if (ch === "$" && peek(1) === "{") {
        advance();
        advance();
        tokens.push({
          kind: isContinuation ? "TEMPLATE_MID" : "TEMPLATE_HEAD",
          value: text,
          span: makeSpan(startLine, startCol, startOffset)
        });
        templateBraceDepths.push(0);
        return;
      }
      if (ch === "\\") {
        advance();
        const esc = advance();
        if (esc === "n") text += "\n";
        else if (esc === "t") text += "\t";
        else if (esc === "r") text += "\r";
        else if (esc === '"') text += '"';
        else if (esc === "\\") text += "\\";
        else if (esc === "$") text += "$";
        else text += esc;
        continue;
      }
      text += advance();
    }

    diagnostics.push({
      code: "E000",
      severity: "error",
      message: "Unterminated string literal (missing closing '\"').",
      span: makeSpan(startLine, startCol, startOffset)
    });
  };

  /** Length of the CSS starting here, up to the brace closing the block, or -1 if it is never closed. */
  const styleLength = (): number => {
    let depth = 0;
    let quote = "";
    for (let i = offset; i < source.length; i++) {
      const ch = source[i]!;
      if (quote) {
        if (ch === quote || ch === "\n") quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "/" && source[i + 1] === "*") {
        const end = source.indexOf("*/", i + 2);
        if (end === -1) return -1;
        i = end + 1;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}" && depth-- === 0) {
        return i - offset;
      }
    }
    return -1;
  };

  while (offset < source.length) {
    const ch = peek();

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance();
      continue;
    }

    // Line and block comments
    if (ch === "/" && peek(1) === "/") {
      while (offset < source.length && peek() !== "\n") advance();
      continue;
    }
    if (ch === "/" && peek(1) === "*") {
      const sl = line;
      const sc = column;
      const so = offset;
      advance();
      advance();
      let closed = false;
      while (offset < source.length) {
        if (peek() === "*" && peek(1) === "/") {
          advance();
          advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        diagnostics.push({
          code: "E000",
          severity: "error",
          message: "Unterminated block comment '/*'.",
          span: makeSpan(sl, sc, so)
        });
      }
      continue;
    }

    const startLine = line;
    const startCol = column;
    const startOffset = offset;

    // Closing brace of a "${ ... }" interpolation
    if (ch === "}" && templateBraceDepths.length > 0) {
      const top = templateBraceDepths[templateBraceDepths.length - 1]!;
      if (top === 0) {
        advance();
        templateBraceDepths.pop();
        scanStringContinuation(startLine, startCol, startOffset, true);
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      advance();
      tokens.push({ kind: "RBRACE", value: "}", span: makeSpan(startLine, startCol, startOffset) });
      continue;
    }

    if (ch === "{" && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      advance();
      tokens.push({ kind: "LBRACE", value: "{", span: makeSpan(startLine, startCol, startOffset) });
      continue;
    }

    // Strings and interpolated templates
    if (ch === '"') {
      advance();
      scanStringContinuation(startLine, startCol, startOffset, false);
      continue;
    }

    // Numbers
    if (isDigit(ch)) {
      let raw = "";
      while (isDigit(peek())) raw += advance();
      if (peek() === "." && isDigit(peek(1))) {
        raw += advance();
        while (isDigit(peek())) raw += advance();
      }
      tokens.push({ kind: "NUMBER", value: raw, span: makeSpan(startLine, startCol, startOffset) });
      continue;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      let raw = "";
      while (isIdentPart(peek())) raw += advance();
      const kind: TokenKind = KEYWORDS.has(raw) ? "KEYWORD" : "IDENT";
      tokens.push({ kind, value: raw, span: makeSpan(startLine, startCol, startOffset) });

      if (raw === "style" && blockDepth === 0 && /^\s*\{/.test(source.slice(offset))) {
        while (peek() !== "{") advance();
        const [openLine, openCol, openOffset] = [line, column, offset];
        advance();
        tokens.push({ kind: "LBRACE", value: "{", span: makeSpan(openLine, openCol, openOffset) });
        const length = styleLength();
        if (length === -1) {
          diagnostics.push({
            code: "E000",
            severity: "error",
            message: "Unterminated 'style' block (missing closing '}').",
            span: makeSpan(startLine, startCol, startOffset)
          });
          offset = source.length;
        } else if (length > 0) {
          const [textLine, textCol, textOffset] = [line, column, offset];
          while (offset < textOffset + length) advance();
          const value = source.slice(textOffset, offset);
          tokens.push({ kind: "STYLE", value, span: makeSpan(textLine, textCol, textOffset) });
        }
        blockDepth++; // Closed by the brace that follows
      }
      continue;
    }

    // `$id`: the parser only accepts it after a dot, as `$` is otherwise reserved for generated names
    if (source.startsWith("$id", offset) && !isIdentPart(peek(3))) {
      for (let i = 0; i < 3; i++) advance();
      tokens.push({ kind: "ITEM_ID", value: "$id", span: makeSpan(startLine, startCol, startOffset) });
      continue;
    }

    // Two-character operators
    const two = ch + peek(1);
    const twoMap: Record<string, TokenKind> = {
      "->": "ARROW",
      "+=": "PLUS_ASSIGN",
      "-=": "MINUS_ASSIGN",
      "==": "EQ",
      "!=": "NEQ",
      "<=": "LTE",
      ">=": "GTE",
      "&&": "AND",
      "||": "OR"
    };
    if (twoMap[two]) {
      advance();
      advance();
      tokens.push({ kind: twoMap[two]!, value: two, span: makeSpan(startLine, startCol, startOffset) });
      continue;
    }

    // Single-character operators and punctuation
    const oneMap: Record<string, TokenKind> = {
      "(": "LPAREN",
      ")": "RPAREN",
      "{": "LBRACE",
      "}": "RBRACE",
      "[": "LBRACKET",
      "]": "RBRACKET",
      ",": "COMMA",
      ":": "COLON",
      ";": "SEMI",
      ".": "DOT",
      "@": "AT",
      "=": "ASSIGN",
      "<": "LT",
      ">": "GT",
      "+": "PLUS",
      "-": "MINUS",
      "*": "STAR",
      "/": "SLASH",
      "!": "BANG"
    };
    if (oneMap[ch]) {
      if (ch === "{") blockDepth++;
      if (ch === "}") blockDepth = Math.max(0, blockDepth - 1);
      advance();
      tokens.push({ kind: oneMap[ch]!, value: ch, span: makeSpan(startLine, startCol, startOffset) });
      continue;
    }

    // Unexpected character
    advance();
    diagnostics.push({
      code: "E000",
      severity: "error",
      message: `Unexpected character '${ch}'.`,
      span: makeSpan(startLine, startCol, startOffset)
    });
  }

  tokens.push({
    kind: "EOF",
    value: "",
    span: { line, column, offset, length: 1 }
  });

  return { tokens, diagnostics };
}
