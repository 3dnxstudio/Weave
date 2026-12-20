import type { ExtensionContext } from "vscode";
import { LanguageClient, TransportKind } from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export async function activate(context: ExtensionContext): Promise<void> {
  client = new LanguageClient(
    "weave",
    "Weave",
    { module: context.asAbsolutePath("build/server.cjs"), transport: TransportKind.ipc },
    { documentSelector: [{ language: "weave" }] }
  );
  await client.start();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}
