import type { SyncTransport } from "@weave/crdt";
import { parseFrameMessage, parseWireMessage, type FrameInit, type PageToFrame } from "./protocol.js";

const STATE_TIMEOUT_MS = 500;

export interface SandboxOptions extends FrameInit {
  room: string;
  /** Real transport, kept in the page: the frame has no network access of its own. */
  transport: SyncTransport;
  onError: (message: string) => void;
}

export interface SandboxedClient {
  setOnline(online: boolean): void;
  /** JSON of the client's CRDT state, or the state it was started with if the frame does not answer. */
  getState(): Promise<string | null>;
  destroy(): void;
}

/** Page side of the link with a frame. Everything received from `port` is checked before use. */
export function connectClient(port: MessagePort, options: SandboxOptions): SandboxedClient {
  const { transport, room, nodeId, state, onError } = options;
  const stateWaiters = new Set<(state: string | null) => void>();
  const post = (message: PageToFrame): void => port.postMessage(message);

  const unsubscribe = transport.onMessage((message) => {
    post({ kind: "receive", message: JSON.stringify(message) });
  });
  transport.connect(room, nodeId);

  port.onmessage = (event: MessageEvent<unknown>) => {
    const data = parseFrameMessage(event.data);
    if (data?.kind === "send") {
      const message = parseWireMessage(data.message, nodeId, room);
      if (message) transport.send(message);
    } else if (data?.kind === "state") {
      for (const resolve of stateWaiters) resolve(data.state);
    } else if (data?.kind === "error") {
      onError(data.message);
    }
  };

  return {
    setOnline(online) {
      post({ kind: "online", online });
    },
    getState() {
      return new Promise((resolve) => {
        const finish = (received: string | null): void => {
          clearTimeout(timer);
          stateWaiters.delete(finish);
          resolve(received ?? state);
        };
        const timer = setTimeout(() => finish(null), STATE_TIMEOUT_MS);
        stateWaiters.add(finish);
        post({ kind: "get-state" });
      });
    },
    destroy() {
      unsubscribe();
      transport.disconnect();
      port.close();
    }
  };
}

/**
 * Runs a compiled program in an iframe that has its own opaque origin: whatever the program does,
 * it cannot read the page's URL, DOM or storage.
 */
export function mountSandbox(container: HTMLElement, options: SandboxOptions): SandboxedClient {
  const { port1, port2 } = new MessageChannel();
  const client = connectClient(port1, options);
  const { code, nodeId, userName, userColor, state } = options;
  const init: FrameInit = { code, nodeId, userName, userColor, state };

  const iframe = document.createElement("iframe");
  iframe.className = "pg-sandbox";
  iframe.title = `${userName}'s client`;
  // Never add `allow-same-origin`: the frame could then reach this page and remove its own sandbox
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.referrerPolicy = "no-referrer";
  iframe.src = "frame.html";
  iframe.addEventListener(
    "load",
    // An opaque origin cannot be named, hence "*". The frame is still blank of any user code here
    () => iframe.contentWindow?.postMessage(init, "*", [port2]),
    { once: true }
  );
  container.replaceChildren(iframe);

  return {
    ...client,
    destroy() {
      client.destroy();
      iframe.remove();
    }
  };
}
