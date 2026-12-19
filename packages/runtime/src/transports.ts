import type { NodeId, SyncTransport, WireMessage } from "@weave/crdt";

/**
 * Transport navigateur zéro-serveur basé sur l'API native BroadcastChannel.
 * Synchronise automatiquement tous les onglets ouverts sur la même origine et la même room.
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
