# @weave/compiler

Turns a `.wv` program into an ES module, finds how each shared value must be merged, and reports mistakes with a hint. It runs in browsers and in Node.

```ts
import { compile, formatDiagnostics } from "@weave/compiler";

const { ok, code, schema, diagnostics } = compile(source);
if (!ok) console.error(formatDiagnostics(source, diagnostics));
```

Part of [Weave](https://github.com/3dnxstudio/Weave), a multiplayer-first, offline-first web language.
