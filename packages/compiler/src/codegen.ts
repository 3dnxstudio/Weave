import type {
  ElementArg,
  ElementViewNode,
  ExprNode,
  ProgramNode,
  StmtNode,
  ViewNode
} from "./ast.js";
import type { AnalysisResult } from "./analyzer.js";

interface CodegenScope {
  /** Local JS bindings (action params, lambdas, loop iterators). */
  locals: Map<string, { kind: "param" | "lambda" | "peer" | "local-item" | "shared-list-item"; listName?: string }>;
}

/** Generates a readable ES module targeting `@weave/runtime`. */
export function generateJS(program: ProgramNode, analysis: AnalysisResult): string {
  const { schema, symbols, forProvenance } = analysis;
  const appName = program.app?.name ?? "Weave App";
  const appRoom = program.app?.room ?? "default";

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
        if (scope.locals.has(expr.name)) return expr.name;
        if (expr.name === "me") return "app.me";
        if (expr.name === "peers") return "app.getPeers()";
        if (expr.name === "network") return "app.network";

        const sym = symbols.get(expr.name);
        if (!sym) return expr.name;
        if (sym.kind === "local") return `app.getLocal(${JSON.stringify(expr.name)})`;
        if (sym.kind === "presence") return `app.getPresence(${JSON.stringify(expr.name)})`;
        if (sym.kind === "computed") return `computed_${expr.name}()`;
        if (sym.kind === "action") return `actions.${expr.name}`;
        if (sym.kind === "shared") {
          const fieldSchema = schema.shared[expr.name];
          if (fieldSchema?.kind === "or-list") {
            return `app.getSharedList(${JSON.stringify(expr.name)})`;
          }
          return `app.getShared(${JSON.stringify(expr.name)})`;
        }
        return expr.name;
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
        const objCode = emitExpr(expr.object, scope);
        // .count works uniformly on lists, arrays, strings, and peers
        if (expr.property === "count") {
          return `rt.count(${objCode})`;
        }
        // On a peer `p` from `for p in peers`, custom presence fields live under p.presence
        if (
          expr.object.kind === "Ident" &&
          scope.locals.get(expr.object.name)?.kind === "peer" &&
          expr.property !== "id" &&
          expr.property !== "name" &&
          expr.property !== "color"
        ) {
          return `${objCode}.presence?.[${JSON.stringify(expr.property)}]`;
        }
        return `${objCode}.${expr.property}`;
      }

      case "Index":
        return `${emitExpr(expr.object, scope)}[${emitExpr(expr.index, scope)}]`;

      case "Unary":
        return `(${expr.op}${emitExpr(expr.operand, scope)})`;

      case "Binary": {
        const jsOp = expr.op === "==" ? "===" : expr.op === "!=" ? "!==" : expr.op;
        return `(${emitExpr(expr.left, scope)} ${jsOp} ${emitExpr(expr.right, scope)})`;
      }

      case "Lambda": {
        const nextLocals = new Map(scope.locals);
        nextLocals.set(expr.param, { kind: "lambda" });
        return `(${expr.param}) => ${emitExpr(expr.body, { locals: nextLocals })}`;
      }

      case "Call": {
        // Shared list methods: push / insert / remove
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

        const calleeCode = emitExpr(expr.callee, scope);
        const argsCode = expr.args.map((a) => emitExpr(a, scope)).join(", ");
        return `${calleeCode}(${argsCode})`;
      }
    }
  };

  const emitAssignment = (
    target: ExprNode,
    op: "=" | "+=" | "-=",
    valueCode: string,
    scope: CodegenScope
  ): string => {
    // 1. Root state variable: title = ..., score += 1, filter = ..., cursor = ...
    if (target.kind === "Ident") {
      const sym = symbols.get(target.name);
      if (sym?.kind === "local") {
        if (op === "=") return `app.setLocal(${JSON.stringify(target.name)}, ${valueCode});`;
        const bin = op === "+=" ? "+" : "-";
        return `app.setLocal(${JSON.stringify(target.name)}, app.getLocal(${JSON.stringify(target.name)}) ${bin} (${valueCode}));`;
      }
      if (sym?.kind === "presence") {
        return `app.setPresence(${JSON.stringify(target.name)}, ${valueCode});`;
      }
      if (sym?.kind === "shared") {
        const fieldSchema = schema.shared[target.name];
        if (fieldSchema?.kind === "pn-counter") {
          const signed = op === "-=" ? `-(${valueCode})` : valueCode;
          return `app.addShared(${JSON.stringify(target.name)}, ${signed});`;
        }
        if (op === "=") {
          return `app.setShared(${JSON.stringify(target.name)}, ${valueCode});`;
        }
        const bin = op === "+=" ? "+" : "-";
        return `app.setShared(${JSON.stringify(target.name)}, app.getShared(${JSON.stringify(target.name)}) ${bin} (${valueCode}));`;
      }
    }

    // 2. Field on a shared list item: note.votes += 1, note.text = ...
    if (target.kind === "Member" && target.object.kind === "Ident") {
      const iterInfo = scope.locals.get(target.object.name);
      if (iterInfo?.kind === "shared-list-item" && iterInfo.listName) {
        const listSchema = schema.shared[iterInfo.listName];
        const fieldSchema =
          listSchema?.kind === "or-list" && listSchema.item.kind === "crdt-map"
            ? listSchema.item.fields[target.property]
            : undefined;

        if (fieldSchema?.kind === "pn-counter") {
          const signed = op === "-=" ? `-(${valueCode})` : valueCode;
          return `app.addItemField(${JSON.stringify(iterInfo.listName)}, ${target.object.name}.$id, ${JSON.stringify(target.property)}, ${signed});`;
        }
        return `app.setItemField(${JSON.stringify(iterInfo.listName)}, ${target.object.name}.$id, ${JSON.stringify(target.property)}, ${valueCode});`;
      }
    }

    return `${emitExpr(target, scope)} ${op} ${valueCode};`;
  };

  const emitStmts = (stmts: StmtNode[], scope: CodegenScope, indent: string): string => {
    const lines: string[] = [];
    for (const stmt of stmts) {
      if (stmt.kind === "AssignStmt") {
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
      } else {
        // Bare action reference inside an event handler (e.g. `on click: addNote`) invokes the action
        if (stmt.expr.kind === "Ident" && symbols.get(stmt.expr.name)?.kind === "action") {
          lines.push(`${indent}actions.${stmt.expr.name}();`);
        } else {
          lines.push(`${indent}${emitExpr(stmt.expr, scope)};`);
        }
      }
    }
    return lines.join("\n");
  };

  const emitViewNode = (node: ViewNode, parentVar: string, scope: CodegenScope, indent: string): string => {
    if (node.kind === "For") {
      const prov = forProvenance.get(node);
      const nextLocals = new Map(scope.locals);
      if (prov?.kind === "peers") {
        nextLocals.set(node.iterator, { kind: "peer" });
      } else if (prov?.kind === "shared-list") {
        nextLocals.set(node.iterator, { kind: "shared-list-item", listName: prov.listName });
      } else {
        nextLocals.set(node.iterator, { kind: "local-item" });
      }
      const childScope: CodegenScope = { locals: nextLocals };
      const containerVar = nextVar("frag");

      const bodyLines = node.children
        .map((child) => emitViewNode(child, containerVar, childScope, indent + "    "))
        .join("\n");

      return [
        `${indent}rt.mountList(app, ${parentVar}, () => ${emitExpr(node.iterable, scope)}, (${node.iterator}) => {`,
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

    return emitElementNode(node, parentVar, scope, indent);
  };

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

    lines.push(`${indent}const ${elVar} = rt.createElement(${JSON.stringify(node.tag)});`);

    // Positional text content (e.g. text(note.text), button("Add"), title(...))
    if (positional[0]) {
      lines.push(
        `${indent}rt.bindText(app, ${elVar}, () => ${emitExpr(positional[0].expr, scope)});`
      );
    }

    // Named attributes (emit options/min/max/step before bind so initial value selects properly)
    const bindArg = named.get("bind");
    for (const [key, arg] of named.entries()) {
      if (key === "bind") continue;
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

    if (bindArg) {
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

    // Event handlers (click, enter, dblclick, drag, move...)
    for (const ev of events) {
      const evLocals = new Map(scope.locals);
      const paramName = ev.param ?? "_ev";
      evLocals.set(paramName, { kind: "param" });
      const body = emitStmts(ev.body, { locals: evLocals }, indent + "  ");
      lines.push(
        `${indent}rt.onEvent(${elVar}, ${JSON.stringify(ev.event)}, (${paramName}) => {\n${body}\n${indent}});`
      );
    }

    // Children
    for (const child of node.children) {
      lines.push(emitViewNode(child, elVar, scope, indent));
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
      return `    ${a.name}(${a.params.join(", ")}) {\n${body}\n    }`;
    })
    .join(",\n");

  const viewHooksCode = (program.view?.hooks ?? [])
    .map((hook) => {
      const hookLocals = new Map<string, { kind: "param" }>();
      const paramName = hook.param ?? "_ev";
      hookLocals.set(paramName, { kind: "param" });
      const body = emitStmts(hook.body, { locals: hookLocals }, "      ");
      return `    rt.onEvent(shell, ${JSON.stringify(hook.event)}, (${paramName}) => {\n${body}\n    });`;
    })
    .join("\n");

  const viewBodyCode = (program.view?.children ?? [])
    .map((child) => emitViewNode(child, "shell", baseScope, "    "))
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
  const app = rt.createApp({
    name: appMeta.name,
    room: options.room ?? appMeta.room,
    nodeId: options.nodeId,
    userName: options.userName,
    userColor: options.userColor,
    schema,
    transport: options.transport,
    storage: options.storage
  });

  const { actions, computeds } = createProgram(app);
${computedAliases ? computedAliases + "\n" : ""}
  if (root) {
    const shell = rt.createElement("app");
${viewHooksCode ? viewHooksCode + "\n" : ""}${viewBodyCode}
    root.replaceChildren(shell);
  }

  return { app, actions, computeds, destroy: () => app.destroy() };
}
`;
}
