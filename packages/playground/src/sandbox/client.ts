import type { CRDTMapState, SyncTransport, WireMessage } from "@weave/crdt";
import type { WeaveAppInstance } from "@weave/runtime";
import { loadProgram } from "./program.js";
import type { FrameInit, FrameToPage, PageToFrame } from "./protocol.js";

/** Frame side: runs a compiled program and relays its sync messages to the page through `port`. */
export function startClient(port: MessagePort, init: FrameInit, root: HTMLElement | null): void {
  const post = (message: FrameToPage): void => port.postMessage(message);
  const handlers = new Set<(message: WireMessage) => void>();
  let app: WeaveAppInstance | undefined;

  const transport: SyncTransport = {
    // The page joins the room itself, before the frame is loaded
    connect() {},
    disconnect() {},
    send(message) {
      post({ kind: "send", message: JSON.stringify(message) });
    },
    onMessage(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    }
  };

  try {
    app = loadProgram(init.code).mount(root, {
      nodeId: init.nodeId,
      userName: init.userName,
      userColor: init.userColor,
      transport
    }).app;
    if (init.state !== null) {
      app.doc.mergeState(JSON.parse(init.state) as CRDTMapState);
      app.requestSync();
    }
  } catch (err) {
    post({ kind: "error", message: err instanceof Error ? err.message : String(err) });
  }

  // Assigned last: messages received while the program was starting are queued by the port
  port.onmessage = (event: MessageEvent<PageToFrame>) => {
    const data = event.data;
    if (data.kind === "receive") {
      const message = JSON.parse(data.message) as WireMessage;
      for (const handler of handlers) handler(message);
    } else if (data.kind === "online") {
      app?.setOnline(data.online);
    } else {
      post({ kind: "state", state: app ? JSON.stringify(app.doc.state()) : null });
    }
  };
}
