import type { CRDTFieldSchema } from "@weave/crdt";
import { instructionOf } from "./ast.js";
import type {
  ComponentDeclNode,
  ElementArg,
  ElementViewNode,
  ExprNode,
  ProgramNode,
  StmtNode,
  ViewNode
} from "./ast.js";
import { FUNCTIONS, type AnalysisResult } from "./analyzer.js";
import { matchComponentCall } from "./components.js";
import { readShortcut } from "./keys.js";
import { CLOSED_COMPONENTS } from "./security.js";

/** What each shape of a board receives, besides its class and its events. */
const SHAPE_ARGS: ReadonlyMap<string, readonly string[]> = new Map(
  ["rect", "ellipse", "line", "arrow"].map((tag) => [
    tag,
    CLOSED_COMPONENTS.get(tag)!.filter((name) => name !== "class" && !name.startsWith("on "))
  ])
);

/** Events that are not the ones of a DOM element. */
const OWN_LISTENERS: ReadonlyMap<string, string> = new Map([["drop", "onDrop"], ["lasso", "onLasso"]]);

interface CodegenScope {
  /**
   * Local JS bindings (action params, lambdas, loop iterators). Parameters of a component are functions:
   * a `prop` returns its current value, so that the view follows it, and a `callback` runs the event.
   */
  locals: Map<string, { kind: "param" | "lambda" | "loop" | "prop" | "callback" }>;
}

/**
 * JS name of a `.wv` parameter or loop variable. `$` is not legal in `.wv` identifiers, so these names
 * never collide with generated variables (`app`, `rt`, `card_3`) or with JavaScript reserved words.
 */
const bindingName = (name: string): string => `$${name}`;

/** Schema of a field of a shared object, or of the items of a shared list. */
function fieldSchema(owner: CRDTFieldSchema | undefined, field: string): CRDTFieldSchema | undefined {
  const object = owner?.kind === "or-list" ? owner.item : owner;
  return object?.kind === "crdt-map" ? object.fields[field] : undefined;
}

/** Generates a readable ES module targeting `@weave/runtime`. */
export function generateJS(program: ProgramNode, analysis: AnalysisResult, css = ""): string {
  const { schema, symbols, mutationTargets, draggedItems, usedComponents } = analysis;
  const components = new Map(program.components.map((component) => [component.name, component]));
  const appName = program.app?.name ?? "Weave App";
  const appRoom = program.app?.room ?? "default";

  let offersUndo = false;
  let readsKeys = false;
  let tempId = 0;
  const nextVar = (prefix: string): string => `${prefix}_${++tempId}`;

  const emitExpr = (expr: ExprNode, scope: CodegenScope): string => {
    switch (expr.kind) {
      case "Literal":
        return JSON.stringify(expr.value);

      case "Template": {
        const chunks = expr.parts.map((part) => {
          if (part.kind === "text") {
            return part.value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
          }
          return `\${${emitExpr(part.expr, scope)}}`;
        });
        return `\`${chunks.join("")}\``;
      }

      case "Ident": {
        const local = scope.locals.get(expr.name);
        if (local) return bindingName(expr.name) + (local.kind === "prop" ? "()" : "");
        if (expr.name === "me") return "app.me";
        if (expr.name === "peers") return "app.getPeers()";
        if (expr.name === "network") return "app.network";

        const sym = symbols.get(expr.name);
        if (!sym && expr.name === "keys") {
          readsKeys = true;
          return "app.keys";
        }
        // Never emit an unresolved name: it would read a JavaScript global such as `eval`
        if (!sym) throw new Error(`Unresolved identifier '${expr.name}' at line ${expr.span.line}.`);
        if (sym.kind === "local") return `app.getLocal(${JSON.stringify(expr.name)})`;
        if (sym.kind === "presence") return `app.getPresence(${JSON.stringify(expr.name)})`;
        if (sym.kind === "computed") return `computed_${expr.name}()`;
        if (sym.kind === "action") return `actions.${expr.name}`;
        if (schema.shared[expr.name]?.kind === "or-list") {
          return `app.getSharedList(${JSON.stringify(expr.name)})`;
        }
        return `app.getShared(${JSON.stringify(expr.name)})`;
      }

      case "Array":
        return `[${expr.elements.map((e) => emitExpr(e, scope)).join(", ")}]`;

      case "Object": {
        const props = expr.properties.map(
          (p) => `${JSON.stringify(p.key)}: ${emitExpr(p.value, scope)}`
        );
        return `({ ${props.join(", ")} })`;
      }

      case "Member": {
        const objCode = emitOperand(expr.object, scope);
        // .count works uniformly on lists, arrays, strings, and peers
        if (expr.property === "count") {
          return `rt.count(${objCode})`;
        }
        return `${objCode}.${expr.property}`;
      }

      case "Index":
        // rt.key() refuses at runtime the property names that E007 refuses statically
        return `${emitOperand(expr.object, scope)}[rt.key(${emitExpr(expr.index, scope)})]`;

      case "Unary":
        return `(${expr.op}${emitOperand(expr.operand, scope)})`;

      case "Binary": {
        const jsOp = expr.op === "==" ? "===" : expr.op === "!=" ? "!==" : expr.op;
        return `(${emitOperand(expr.left, scope)} ${jsOp} ${emitOperand(expr.right, scope)})`;
      }

      case "Lambda": {
        const nextLocals = new Map(scope.locals);
        nextLocals.set(expr.param, { kind: "lambda" });
        return `(${bindingName(expr.param)}) => ${emitExpr(expr.body, { locals: nextLocals })}`;
      }

      case "Call": {
        // Shared list methods: push / insert / move / remove
        if (expr.callee.kind === "Member" && expr.callee.object.kind === "Ident") {
          const objName = expr.callee.object.name;
          const sym = symbols.get(objName);
          if (sym?.kind === "shared" && schema.shared[objName]?.kind === "or-list") {
            if (expr.callee.property === "push" && expr.args[0]) {
              return `app.pushShared(${JSON.stringify(objName)}, ${emitExpr(expr.args[0], scope)})`;
            }
            if (expr.callee.property === "insert" && expr.args[0] && expr.args[1]) {
              return `app.insertShared(${JSON.stringify(objName)}, ${emitExpr(expr.args[0], scope)}, ${emitExpr(expr.args[1], scope)})`;
            }
            if (expr.callee.property === "move" && expr.args[0] && expr.args[1]) {
              return `app.moveShared(${JSON.stringify(objName)}, ${emitExpr(expr.args[0], scope)}, ${emitExpr(expr.args[1], scope)})`;
            }
            if (expr.callee.property === "remove" && expr.args[0]) {
              const targetCode = emitExpr(expr.args[0], scope);
              return `app.removeShared(${JSON.stringify(objName)}, ${targetCode})`;
            }
          }
        }

        // .contains(x) -> rt.contains(obj, x)
        if (expr.callee.kind === "Member" && expr.callee.property === "contains" && expr.args[0]) {
          return `rt.contains(${emitExpr(expr.callee.object, scope)}, ${emitExpr(expr.args[0], scope)})`;
        }

        const argsCode = expr.args.map((a) => emitExpr(a, scope)).join(", ");
        const { callee } = expr;
        if (callee.kind === "Ident" && FUNCTIONS.has(callee.name) && !scope.locals.has(callee.name) && !symbols.has(callee.name)) {
          return `rt.${callee.name}(${argsCode})`;
        }
        const calleeCode = emitOperand(callee, scope);
        return `${calleeCode}(${argsCode})`;
      }
    }
  };

  /** Emits an operand or callee. Without parentheses, what follows a lambda would join its body. */
  const emitOperand = (expr: ExprNode, scope: CodegenScope): string => {
    const code = emitExpr(expr, scope);
    return expr.kind === "Lambda" ? `(${code})` : code;
  };

  const emitAssignment = (
    target: ExprNode,
    op: "=" | "+=" | "-=",
    valueCode: string,
    scope: CodegenScope
  ): string => {
    const dest = mutationTargets.get(target);
    if (!dest) {
      throw new Error(`Unresolved assignment target at line ${target.span.line}.`);
    }

    const signedAmount = op === "-=" ? `-(${valueCode})` : valueCode;
    // Read-modify-write form used by every non-counter destination
    const nextValue =
      op === "=" ? valueCode : `${emitExpr(target, scope)} ${op === "+=" ? "+" : "-"} (${valueCode})`;

    switch (dest.kind) {
      // filter = ..., cursor = ..., cursor.x = ...
      case "local":
      case "presence": {
        const name = JSON.stringify(dest.name);
        const suffix = dest.kind === "local" ? "Local" : "Presence";
        if (dest.path.length === 0) return `app.set${suffix}(${name}, ${nextValue});`;
        const path = dest.path.map((p) => (typeof p === "string" ? JSON.stringify(p) : emitExpr(p, scope)));
        return `app.set${suffix}(${name}, rt.setPath(app.get${suffix}(${name}), [${path.join(", ")}], ${nextValue}));`;
      }

      case "own-name":
        return `app.setName(${nextValue});`;

      // title = ..., score += 1, notes = []
      case "shared": {
        const name = JSON.stringify(dest.name);
        if (op !== "=" && schema.shared[dest.name]?.kind === "pn-counter") {
          return `app.addShared(${name}, ${signedAmount});`;
        }
        return `app.setShared(${name}, ${nextValue});`;
      }

      // settings.theme = ...
      case "shared-field": {
        const args = `${JSON.stringify(dest.name)}, ${JSON.stringify(dest.field)}`;
        return fieldSchema(schema.shared[dest.name], dest.field)?.kind === "pn-counter"
          ? `app.addSharedField(${args}, ${signedAmount});`
          : `app.setSharedField(${args}, ${nextValue});`;
      }

      // note.votes += 1, note.text = ...
      case "list-item-field": {
        const args = `${JSON.stringify(dest.listName)}, ${emitExpr(dest.item, scope)}.$id, ${JSON.stringify(dest.field)}`;
        return fieldSchema(schema.shared[dest.listName], dest.field)?.kind === "pn-counter"
          ? `app.addItemField(${args}, ${signedAmount});`
          : `app.setItemField(${args}, ${nextValue});`;
      }

      // The view never calls this action. JavaScript code still can: fail rather than lose the write.
      case "unresolved-param-field": {
        const message = `Action '${dest.action}' cannot write to '${dest.param}': no call in the view tells which shared list it comes from.`;
        return `throw new Error(${JSON.stringify(message)});`;
      }
    }
  };

  /** Place of the text that `bind:` edits letter by letter, or `undefined` for any other value. */
  const emitTextPath = (target: ExprNode, scope: CodegenScope): string | undefined => {
    const dest = mutationTargets.get(target);
    const path = (...parts: string[]): string => `[${parts.join(", ")}]`;
    if (dest?.kind === "shared" && schema.shared[dest.name]?.kind === "rga-text") return path(JSON.stringify(dest.name));
    if (dest?.kind === "shared-field" && fieldSchema(schema.shared[dest.name], dest.field)?.kind === "rga-text") {
      return path(JSON.stringify(dest.name), JSON.stringify(dest.field));
    }
    if (dest?.kind === "list-item-field" && fieldSchema(schema.shared[dest.listName], dest.field)?.kind === "rga-text") {
      return path(JSON.stringify(dest.listName), `${emitExpr(dest.item, scope)}.$id`, JSON.stringify(dest.field));
    }
    return undefined;
  };

  const emitStmts = (stmts: StmtNode[], outerScope: CodegenScope, indent: string): string => {
    const lines: string[] = [];
    let scope = outerScope;
    const withName = (name: string): CodegenScope => ({ locals: new Map(scope.locals).set(name, { kind: "param" }) });
    for (const stmt of stmts) {
      if (stmt.kind === "LetStmt") {
        lines.push(`${indent}const ${bindingName(stmt.name)} = ${emitExpr(stmt.value, scope)};`);
        scope = withName(stmt.name);
      } else if (stmt.kind === "ForStmt") {
        lines.push(`${indent}for (const ${bindingName(stmt.iterator)} of ${emitExpr(stmt.iterable, scope)}) {`);
        lines.push(emitStmts(stmt.body, withName(stmt.iterator), indent + "  "));
        lines.push(`${indent}}`);
      } else if (stmt.kind === "AssignStmt") {
        const valCode = emitExpr(stmt.value, scope);
        lines.push(`${indent}${emitAssignment(stmt.target, stmt.op, valCode, scope)}`);
      } else if (stmt.kind === "IfStmt") {
        lines.push(`${indent}if (${emitExpr(stmt.condition, scope)}) {`);
        lines.push(emitStmts(stmt.consequent, scope, indent + "  "));
        if (stmt.alternate) {
          lines.push(`${indent}} else {`);
          lines.push(emitStmts(stmt.alternate, scope, indent + "  "));
        }
        lines.push(`${indent}}`);
      } else if (stmt.kind === "BatchStmt") {
        lines.push(`${indent}app.batch(() => {`);
        lines.push(emitStmts(stmt.body, scope, indent + "  "));
        lines.push(`${indent}});`);
      } else {
        const instruction = instructionOf(stmt.expr);
        if (instruction && !scope.locals.has(instruction.name) && !symbols.has(instruction.name)) {
          const { name, args } = instruction;
          if (name === "sound") {
            lines.push(`${indent}rt.playSound(${emitExpr(args[0]!, scope)});`);
          } else {
            offersUndo = true;
            lines.push(`${indent}app.${name}();`);
          }
        }
        // Bare action reference inside an event handler (e.g. `on click: addNote`) invokes the action
        else if (stmt.expr.kind === "Ident" && symbols.get(stmt.expr.name)?.kind === "action") {
          lines.push(`${indent}actions.${stmt.expr.name}();`);
        } else if (stmt.expr.kind === "Ident" && scope.locals.get(stmt.expr.name)?.kind === "callback") {
          lines.push(`${indent}${bindingName(stmt.expr.name)}();`);
        } else {
          lines.push(`${indent}${emitExpr(stmt.expr, scope)};`);
        }
      }
    }
    return lines.join("\n");
  };

  /** Each part of the view says from which line it comes: its errors would otherwise only name generated code. */
  const emitViewNode = (node: ViewNode, parentVar: string, scope: CodegenScope, indent: string): string =>
    `${indent}app.line = ${node.span.line};\n${emitNode(node, parentVar, scope, indent)}`;

  const emitNode = (node: ViewNode, parentVar: string, scope: CodegenScope, indent: string): string => {
    if (node.kind === "For") {
      const nextLocals = new Map(scope.locals);
      nextLocals.set(node.iterator, { kind: "loop" });
      const childScope: CodegenScope = { locals: nextLocals };
      const containerVar = nextVar("frag");

      const bodyLines = node.children
        .map((child) => emitViewNode(child, containerVar, childScope, indent + "    "))
        .join("\n");

      return [
        `${indent}rt.mountList(app, ${parentVar}, () => ${emitExpr(node.iterable, scope)}, (${bindingName(node.iterator)}) => {`,
        `${indent}  const ${containerVar} = rt.createFragment();`,
        bodyLines,
        `${indent}  return ${containerVar};`,
        `${indent}});`
      ].join("\n");
    }

    if (node.kind === "If") {
      const thenVar = nextVar("then");
      const elseVar = nextVar("else");
      const thenBody = node.consequent
        .map((c) => emitViewNode(c, thenVar, scope, indent + "    "))
        .join("\n");
      const elseBody = node.alternate
        ? node.alternate.map((c) => emitViewNode(c, elseVar, scope, indent + "    ")).join("\n")
        : "";

      return [
        `${indent}rt.mountIf(app, ${parentVar}, () => Boolean(${emitExpr(node.condition, scope)}), () => {`,
        `${indent}  const ${thenVar} = rt.createFragment();`,
        thenBody,
        `${indent}  return ${thenVar};`,
        `${indent}}, ${
          node.alternate
            ? `() => {\n${indent}  const ${elseVar} = rt.createFragment();\n${elseBody}\n${indent}  return ${elseVar};\n${indent}}`
            : "undefined"
        });`
      ].join("\n");
    }

    const component = components.get(node.tag);
    return component
      ? emitComponentCall(component, node, parentVar, scope, indent)
      : emitElementNode(node, parentVar, scope, indent);
  };

  const emitComponentCall = (
    component: ComponentDeclNode,
    node: ElementViewNode,
    parentVar: string,
    scope: CodegenScope,
    indent: string
  ): string => {
    const args = matchComponentCall(component, node).values.map((value) => {
      if (!value) return "() => {}"; // An event the caller does not listen to
      if (value.kind !== "EventArg") return `() => ${emitExpr(value, scope)}`;
      const locals = new Map(scope.locals);
      for (const param of value.params) locals.set(param, { kind: "param" });
      const body = emitStmts(value.body, { locals }, indent + "  ");
      return `(${value.params.map(bindingName).join(", ")}) => {\n${body}\n${indent}}`;
    });
    return `${indent}component_${component.name}(${[parentVar, ...args].join(", ")});`;
  };

  const emitHandler = (ev: Extract<ElementArg, { kind: "EventArg" }>, scope: CodegenScope, indent: string): string => {
    const locals = new Map(scope.locals);
    for (const param of ev.params) locals.set(param, { kind: "param" });
    const body = emitStmts(ev.body, { locals }, indent + "  ");
    return `(${ev.params.map(bindingName).join(", ") || "_ev"}) => {\n${body}\n${indent}}`;
  };

  /** Event handlers (click, enter, dblclick, drag, move...). */
  const emitEvents = (
    events: Extract<ElementArg, { kind: "EventArg" }>[],
    elVar: string,
    scope: CodegenScope,
    indent: string
  ): string[] =>
    events.map((ev) => {
      const own = OWN_LISTENERS.get(ev.event);
      const listen = own ? `rt.${own}(app, ${elVar}` : `rt.onEvent(app, ${elVar}, ${JSON.stringify(ev.event)}`;
      return `${indent}${listen}, ${emitHandler(ev, scope, indent)});`;
    });

  const emitElementNode = (
    node: ElementViewNode,
    parentVar: string,
    scope: CodegenScope,
    indent: string
  ): string => {
    const elVar = nextVar(node.tag);
    const lines: string[] = [];

    const positional = node.args.filter(
      (a): a is Extract<ElementArg, { kind: "PositionalArg" }> => a.kind === "PositionalArg"
    );
    const named = new Map<string, Extract<ElementArg, { kind: "NamedArg" }>>();
    const events: Extract<ElementArg, { kind: "EventArg" }>[] = [];

    for (const arg of node.args) {
      if (arg.kind === "NamedArg") named.set(arg.name, arg);
      if (arg.kind === "EventArg") events.push(arg);
    }

    // Built-in collaborative components
    if (node.tag === "status_bar") {
      lines.push(`${indent}rt.mountStatusBar(app, ${parentVar});`);
      return lines.join("\n");
    }

    if (node.tag === "cursor") {
      const xExpr = named.get("x") ? emitExpr(named.get("x")!.expr, scope) : "0";
      const yExpr = named.get("y") ? emitExpr(named.get("y")!.expr, scope) : "0";
      const colorExpr = named.get("color") ? emitExpr(named.get("color")!.expr, scope) : '"#6366f1"';
      const labelExpr = named.get("label") ? emitExpr(named.get("label")!.expr, scope) : '""';
      lines.push(
        `${indent}rt.mountCursor(app, ${parentVar}, () => ({ x: ${xExpr}, y: ${yExpr}, color: ${colorExpr}, label: ${labelExpr} }));`
      );
      return lines.join("\n");
    }

    if (node.tag === "sprite") {
      const fields = ["x", "y", "size", "color", "shape", "image", "label"].map((name) => {
        const arg = named.get(name);
        return `${name}: ${arg ? emitExpr(arg.expr, scope) : "undefined"}`;
      });
      const mount = `rt.mountSprite(app, ${parentVar}, () => ({ ${fields.join(", ")} }))`;
      const className = named.get("class");
      lines.push(
        className
          ? `${indent}rt.bindClass(app, ${mount}, () => ${emitExpr(className.expr, scope)});`
          : `${indent}${mount};`
      );
      return lines.join("\n");
    }

    const shapeArgs = SHAPE_ARGS.get(node.tag);
    if (shapeArgs) {
      // Arguments left out are not written: the shape has its own defaults
      const fields = shapeArgs.filter((name) => named.has(name)).map((name) => `${name}: ${emitExpr(named.get(name)!.expr, scope)}`);
      lines.push(
        `${indent}const ${elVar} = rt.mountShape(app, ${parentVar}, ${JSON.stringify(node.tag)}, () => ({ ${fields.join(", ")} }));`
      );
      const className = named.get("class");
      if (className) lines.push(`${indent}rt.bindClass(app, ${elVar}, () => ${emitExpr(className.expr, scope)});`);
      lines.push(...emitEvents(events, elVar, scope, indent));
      return lines.join("\n");
    }

    if (node.tag === "frame") {
      const resize = events.find((ev) => ev.event === "resize");
      const fields = ["around", "color", "label"].filter((name) => named.has(name));
      lines.push(
        `${indent}rt.mountFrame(app, ${parentVar}, {`,
        ...fields.map((name) => `${indent}  ${name}: () => ${emitExpr(named.get(name)!.expr, scope)},`),
        ...(resize ? [`${indent}  resize: ${emitHandler(resize, scope, indent + "  ")}`] : []),
        `${indent}});`
      );
      return lines.join("\n");
    }

    if (node.tag === "modal" || node.tag === "drawer") {
      const fragVar = nextVar("frag");
      const title = named.get("title");
      const close = events.find((ev) => ev.event === "close")!;
      lines.push(
        `${indent}rt.mountOverlay(app, ${parentVar}, {`,
        `${indent}  kind: ${JSON.stringify(node.tag)},`,
        `${indent}  open: () => Boolean(${emitExpr(named.get("open")!.expr, scope)}),`,
        ...(title ? [`${indent}  title: () => ${emitExpr(title.expr, scope)},`] : []),
        `${indent}  close: () => {\n${emitStmts(close.body, scope, indent + "    ")}\n${indent}  },`,
        `${indent}  render: () => {`,
        `${indent}    const ${fragVar} = rt.createFragment();`,
        ...node.children.map((child) => emitViewNode(child, fragVar, scope, indent + "    ")),
        `${indent}    return ${fragVar};`,
        `${indent}  }`,
        `${indent}});`
      );
      return lines.join("\n");
    }

    lines.push(`${indent}const ${elVar} = rt.createElement(${JSON.stringify(node.tag)});`);

    // Positional text content (e.g. text(note.text), button("Add"), title(...))
    const avatarName = node.tag === "avatar" ? (positional[0] ?? named.get("label")) : undefined;
    if (avatarName) {
      lines.push(`${indent}rt.bindAvatar(app, ${elVar}, () => ${emitExpr(avatarName.expr, scope)});`);
    } else if (node.tag === "image") {
      lines.push(`${indent}rt.bindImage(app, ${elVar}, () => ${emitExpr(positional[0]!.expr, scope)});`);
    } else if (positional[0]) {
      lines.push(
        `${indent}rt.bindText(app, ${elVar}, () => ${emitExpr(positional[0].expr, scope)});`
      );
    }

    if (node.tag === "stage") {
      const [w, h] = ["w", "h"].map((name) => (named.has(name) ? emitExpr(named.get(name)!.expr, scope) : "undefined"));
      lines.push(`${indent}rt.bindStage(app, ${elVar}, () => ({ w: ${w}, h: ${h} }));`);
      named.delete("w");
      named.delete("h");
    }

    // A card with a size is placed as a whole: its size may be negative, like the one of a shape
    if ((node.tag === "card" || node.tag === "image") && (named.has("w") || named.has("h"))) {
      const sides = ["x", "y", "w", "h"].filter((name) => named.has(name));
      const fields = sides.map((name) => `${name}: ${emitExpr(named.get(name)!.expr, scope)}`);
      lines.push(`${indent}rt.bindBox(app, ${elVar}, () => ({ ${fields.join(", ")} }));`);
      for (const name of sides) named.delete(name);
    }

    // What a viewport holds goes on the layer it moves and zooms
    let childrenVar = elVar;
    if (node.tag === "viewport") {
      childrenVar = nextVar("world");
      const camera = named.get("bind");
      const binding = camera
        ? `, () => ${emitExpr(camera.expr, scope)}, (val) => { ${emitAssignment(camera.expr, "=", "val", scope)} }`
        : "";
      lines.push(`${indent}const ${childrenVar} = rt.mountViewport(app, ${elVar}${binding});`);
      named.delete("bind");
    }

    // Named attributes (emit options/min/max/step before bind so initial value selects properly)
    const bindArg = named.get("bind");
    for (const [key, arg] of named.entries()) {
      if (key === "bind" || arg === avatarName) continue;
      if (key === "class") {
        lines.push(`${indent}rt.bindClass(app, ${elVar}, () => ${emitExpr(arg.expr, scope)});`);
        continue;
      }
      if (key === "draggable") {
        const list = JSON.stringify(draggedItems.get(arg.expr));
        lines.push(`${indent}rt.bindDraggable(app, ${elVar}, ${list}, () => ${emitExpr(arg.expr, scope)});`);
        continue;
      }
      if (key === "placeholder") {
        lines.push(`${indent}${elVar}.placeholder = String(${emitExpr(arg.expr, scope)});`);
      } else if (key === "options" && node.tag === "select") {
        lines.push(`${indent}rt.bindOptions(app, ${elVar}, () => ${emitExpr(arg.expr, scope)});`);
      } else {
        lines.push(
          `${indent}rt.bindProp(app, ${elVar}, ${JSON.stringify(key)}, () => ${emitExpr(arg.expr, scope)});`
        );
      }
    }

    const textPath = bindArg && (node.tag === "input" || node.tag === "textarea") && emitTextPath(bindArg.expr, scope);
    if (textPath) {
      lines.push(`${indent}rt.bindSharedText(app, ${elVar}, () => ${textPath});`);
    } else if (bindArg) {
      const setter = emitAssignment(bindArg.expr, "=", "val", scope);
      if (node.tag === "checkbox") {
        lines.push(
          `${indent}rt.bindCheckbox(app, ${elVar}, () => Boolean(${emitExpr(bindArg.expr, scope)}), (val) => { ${setter} });`
        );
      } else if (node.tag === "slider") {
        lines.push(
          `${indent}rt.bindNumber(app, ${elVar}, () => ${emitExpr(bindArg.expr, scope)}, (val) => { ${setter} });`
        );
      } else {
        lines.push(
          `${indent}rt.bindValue(app, ${elVar}, () => ${emitExpr(bindArg.expr, scope)}, (val) => { ${setter} });`
        );
      }
    }

    lines.push(...emitEvents(events, elVar, scope, indent));

    // Children
    for (const child of node.children) {
      lines.push(emitViewNode(child, childrenVar, scope, indent));
    }

    lines.push(`${indent}${parentVar}.appendChild(${elVar});`);
    return lines.join("\n");
  };

  // --- Assemble emitted ES module ---
  const baseScope: CodegenScope = { locals: new Map() };

  const computedDefs = program.computeds
    .map((c) => `  const computed_${c.name} = () => ${emitExpr(c.expr, baseScope)};`)
    .join("\n");

  const actionDefs = program.actions
    .map((a) => {
      const actLocals = new Map<string, { kind: "param" }>(
        a.params.map((p) => [p, { kind: "param" }])
      );
      const body = emitStmts(a.body, { locals: actLocals }, "      ");
      return `    ${a.name}(${a.params.map(bindingName).join(", ")}) {\n${body}\n    }`;
    })
    .join(",\n");

  const viewHooksCode = (program.view?.hooks ?? [])
    .map((hook) => {
      const hookLocals = new Map<string, { kind: "param" }>();
      for (const param of hook.params) hookLocals.set(param, { kind: "param" });
      const line = `    app.line = ${hook.span.line};\n`;
      const paramName = hook.params.map(bindingName).join(", ") || "_ev";
      const body = emitStmts(hook.body, { locals: hookLocals }, "      ");
      if (hook.event === "key") {
        const names = hook.keys.map(({ text }) => readShortcut(text)).flatMap((shortcut) => ("name" in shortcut ? [shortcut.name] : []));
        return `${line}    rt.onKey(app, ${JSON.stringify(names)}, () => {\n${body}\n    });`;
      }
      return `${line}    rt.onEvent(app, shell, ${JSON.stringify(hook.event)}, (${paramName}) => {\n${body}\n    });`;
    })
    .join("\n");

  const viewBodyCode = (program.view?.children ?? [])
    .map((child) => emitViewNode(child, "shell", baseScope, "    "))
    .join("\n");

  const componentDefs = program.components
    .filter((component) => usedComponents.has(component.name))
    .map((component) => {
      const locals: CodegenScope["locals"] = new Map(
        component.params.map((p) => [p.name, { kind: p.event ? "callback" : "prop" }])
      );
      const params = ["parent", ...component.params.map((p) => bindingName(p.name))].join(", ");
      const body = component.children.map((child) => emitViewNode(child, "parent", { locals }, "    ")).join("\n");
      return `  function component_${component.name}(${params}) {\n${body}\n  }\n`;
    })
    .join("\n");

  const computedExports = program.computeds
    .map((c) => `      ${c.name}: computed_${c.name}`)
    .join(",\n");

  const computedAliases = program.computeds
    .map((c) => `  const computed_${c.name} = computeds.${c.name};`)
    .join("\n");

  return `// Automatically generated by @weave/compiler
import * as rt from "@weave/runtime";

export const appMeta = ${JSON.stringify({ name: appName, room: appRoom })};

export const schema = ${JSON.stringify(schema, null, 2)};

export function createProgram(app) {
${computedDefs ? computedDefs + "\n" : ""}  const actions = {
${actionDefs}
  };

  const computeds = {
${computedExports}
  };

  return { app, actions, computeds };
}

export function mount(root, options = {}) {
  rt.injectDefaultStyles();
${css ? `  rt.injectAppStyles(${JSON.stringify(css)});\n` : ""}  const app = rt.createApp({
    name: appMeta.name,
    room: options.room ?? appMeta.room,
    nodeId: options.nodeId,
    identity: options.identity,
    userName: options.userName,
    userColor: options.userColor,
    schema,
    transport: options.transport,
    storage: options.storage,
    images: options.images
  });

  const { actions, computeds } = createProgram(app);
${computedAliases ? computedAliases + "\n" : ""}
${componentDefs ? componentDefs + "\n" : ""}  if (root) {
    const shell = rt.createElement("app");
${viewHooksCode ? viewHooksCode + "\n" : ""}${viewBodyCode}
    root.replaceChildren(shell);
${offersUndo ? "    rt.bindUndoKeys(app);\n" : ""}${readsKeys ? "    rt.trackKeys(app);\n" : ""}  }

  return { app, actions, computeds, destroy: () => app.destroy() };
}
`;
}
