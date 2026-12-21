import { isDigest, isWanted, type NodeId, type WireMessage } from "@weave/crdt";

/**
 * Messages between the Playground page and the sandboxed frame that runs a client.
 * CRDT payloads travel as JSON text: the page parses them itself, so it only ever handles plain data.
 */

/** First message, posted to the frame's window along with its `MessagePort`. */
export interface FrameInit {
  code: string;
  nodeId: NodeId;
  userName: string;
  userColor?: string;
  /** JSON of a `CRDTMapState` to restore, e.g. after a code edit. */
  state: string | null;
}

export type PageToFrame =
  | { kind: "receive"; message: string }
  | { kind: "online"; online: boolean }
  | { kind: "get-state" };

export type FrameToPage =
  | { kind: "send"; message: string }
  | { kind: "state"; state: string | null }
  | { kind: "error"; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Checks a message coming from a frame, which must be assumed hostile. */
export function parseFrameMessage(data: unknown): FrameToPage | null {
  if (!isRecord(data)) return null;
  if (data.kind === "send" && typeof data.message === "string") {
    return { kind: "send", message: data.message };
  }
  if (data.kind === "state" && (typeof data.state === "string" || data.state === null)) {
    return { kind: "state", state: data.state };
  }
  if (data.kind === "error" && typeof data.message === "string") {
    return { kind: "error", message: data.message.slice(0, 1000) };
  }
  return null;
}

/**
 * Parses a sync message sent by a frame. Returns `null` unless it has the shape of a `WireMessage`
 * and really speaks for client `from` in `room`: a frame can neither impersonate another client
 * nor put arbitrary values in the fields that the inspector displays.
 */
export function parseWireMessage(json: string, from: NodeId, room: string): WireMessage | null {
  let msg: unknown;
  try {
    msg = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(msg) || msg.from !== from || msg.room !== room) return null;

  const valid = ((): boolean => {
    switch (msg.type) {
      case "DELTA":
        return isRecord(msg.hlc) && isRecord(msg.patch) && isRecord(msg.patch.fields);
      case "SYNC_REQ":
        return (
          isRecord(msg.hlc) &&
          isRecord(msg.state) &&
          (msg.to === undefined || typeof msg.to === "string") &&
          (msg.digest === undefined || isDigest(msg.digest))
        );
      case "SYNC_RES":
        return (
          isRecord(msg.hlc) &&
          isRecord(msg.state) &&
          isRecord(msg.state.fields) &&
          typeof msg.to === "string" &&
          (msg.want === undefined || isWanted(msg.want))
        );
      case "SYNC_HAVE":
        return isRecord(msg.hlc) && typeof msg.hash === "string";
      case "PRESENCE":
        return isRecord(msg.data) && typeof msg.ttlMs === "number";
      case "PRESENCE_BYE":
        return true;
      default:
        return false;
    }
  })();
  return valid ? (msg as unknown as WireMessage) : null;
}
