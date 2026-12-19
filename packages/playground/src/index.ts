import { compile } from "@weave/compiler";
import { createApp } from "@weave/runtime";

export function bootPlayground(sampleSource: string): { ok: boolean; nodeId: string } {
  const compiled = compile(sampleSource);
  const app = createApp({
    name: "Playground",
    room: "demo",
    schema: compiled.schema
  });
  return { ok: compiled.ok, nodeId: app.nodeId };
}
