import type { NodeId, SyncTransport, WireMessage } from "@weave/crdt";

/**
 * Zero-server browser transport backed by the native BroadcastChannel API.
 * Synchronizes all open tabs sharing the same origin and room automatically.
 */
export class BroadcastChannelTransport implements SyncTransport {
  private channel: BroadcastChannel | undefined;
  private readonly handlers = new Set<(message: WireMessage) => void>();

  connect(room: string, _nodeId: NodeId): void {
    this.disconnect();
    if (typeof BroadcastChannel === "undefined") return;
    this.channel = new BroadcastChannel(`weave-room:${room}`);
    this.channel.onmessage = (event: MessageEvent<WireMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      for (const h of this.handlers) {
        h(msg);
      }
    };
  }

  send(message: WireMessage): void {
    this.channel?.postMessage(message);
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  disconnect(): void {
    if (this.channel) {
      this.channel.close();
      this.channel = undefined;
    }
  }
}

/**
 * Lets the tabs of a browser go on together when another transport, such as the relay, cannot be reached. What a
 * tab sends then goes directly to the others. Nothing goes that way otherwise: they would receive it twice.
 */
export class OfflineTabsTransport implements SyncTransport {
  private readonly inner: SyncTransport;
  private readonly tabs = new BroadcastChannelTransport();
  /** False until the other transport says that it is connected. */
  private isOnline = false;

  constructor(inner: SyncTransport) {
    this.inner = inner;
    inner.onStatusChange?.((online) => {
      this.isOnline = online;
    });
  }

  connect(room: string, nodeId: NodeId): void {
    this.tabs.connect(room, nodeId);
    this.inner.connect(room, nodeId);
  }

  send(message: WireMessage): void {
    this.inner.send(message);
    if (!this.isOnline) this.tabs.send(message);
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    const stops = [this.inner.onMessage(handler), this.tabs.onMessage(handler)];
    return () => {
      for (const stop of stops) stop();
    };
  }

  onStatusChange(handler: (online: boolean) => void): () => void {
    return this.inner.onStatusChange?.(handler) ?? (() => {});
  }

  disconnect(): void {
    this.inner.disconnect();
    this.tabs.disconnect();
  }
}

export interface WebSocketRelayTransportOptions {
  /** Initial reconnect delay in milliseconds (default: 400 ms). */
  reconnectMs?: number;
  /** Maximum exponential backoff delay in milliseconds (default: 5000 ms). */
  maxReconnectMs?: number;
  /** Optional status callback fired whenever the socket opens or closes. */
  onStatusChange?: (online: boolean) => void;
}

/**
 * SyncTransport connecting a Weave client to a schema-blind `@weave/relay` WebSocket server.
 * Supports automatic exponential-backoff reconnect and triggers resync upon reconnection.
 */
export class WebSocketRelayTransport implements SyncTransport {
  private readonly baseUrl: string;
  private readonly initialReconnectMs: number;
  private readonly maxReconnectMs: number;
  private readonly handlers = new Set<(message: WireMessage) => void>();
  private readonly statusHandlers = new Set<(online: boolean) => void>();

  private socket: WebSocket | undefined;
  private room = "";
  private nodeId = "";
  private closedByUser = false;
  private currentBackoffMs: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(url: string, options: WebSocketRelayTransportOptions = {}) {
    this.baseUrl = url;
    this.initialReconnectMs = options.reconnectMs ?? 400;
    this.maxReconnectMs = options.maxReconnectMs ?? 5000;
    this.currentBackoffMs = this.initialReconnectMs;
    if (options.onStatusChange) {
      this.statusHandlers.add(options.onStatusChange);
    }
  }

  connect(room: string, nodeId: NodeId): void {
    this.room = room;
    this.nodeId = nodeId;
    this.closedByUser = false;
    this.currentBackoffMs = this.initialReconnectMs;
    this.openSocket();
  }

  send(message: WireMessage): void {
    if (!this.socket || this.socket.readyState !== 1 /* OPEN */) {
      // Offline: mutations remain safely in local WeaveDoc until reconnect sync
      return;
    }
    this.socket.send(JSON.stringify(message));
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  onStatusChange(handler: (online: boolean) => void): () => void {
    this.statusHandlers.add(handler);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  disconnect(): void {
    this.closedByUser = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.socket) {
      const ws = this.socket;
      this.socket = undefined;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore close errors on already-closing sockets
      }
    }
  }

  private openSocket(): void {
    if (typeof WebSocket === "undefined" || this.closedByUser) return;
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // ignore
      }
    }

    const sep = this.baseUrl.includes("?") ? "&" : "?";
    const fullUrl = `${this.baseUrl}${sep}room=${encodeURIComponent(this.room)}&nodeId=${encodeURIComponent(this.nodeId)}`;
    const ws = new WebSocket(fullUrl);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.currentBackoffMs = this.initialReconnectMs;
      this.emitStatus(true);
    };

    ws.onmessage = (event) => {
      if (this.socket !== ws) return;
      let msg: WireMessage;
      try {
        msg = JSON.parse(String(event.data)) as WireMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      for (const h of this.handlers) {
        h(msg);
      }
    };

    ws.onerror = () => {
      // Close event handles offline notification and reconnect scheduling
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = undefined;
      this.emitStatus(false);
      if (!this.closedByUser) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== undefined || this.closedByUser) return;
    const delay = this.currentBackoffMs;
    this.currentBackoffMs = Math.min(this.maxReconnectMs, Math.round(this.currentBackoffMs * 1.8));

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.openSocket();
    }, delay);

    const maybeNodeTimer = this.reconnectTimer as unknown as { unref?: () => void };
    maybeNodeTimer?.unref?.();
  }

  private emitStatus(online: boolean): void {
    for (const h of this.statusHandlers) {
      h(online);
    }
  }
}
