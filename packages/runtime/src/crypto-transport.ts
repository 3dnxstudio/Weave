import type { NodeId, SyncTransport, WireMessage } from "@weave/crdt";

/**
 * End-to-end encryption of a room. The key is in the fragment of the link (`#key=...`), which browsers never
 * send to a server: the relay only forwards messages it cannot read.
 */

type Bytes = Uint8Array<ArrayBuffer>;

const KEY_BYTES = 32;
const IV_BYTES = 12;
const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  // By blocks: the state of a room can be too long for the arguments of a single call
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Bytes {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeKey(key: string): Bytes {
  const bytes = /^[\w-]{43}$/.test(key) ? fromBase64Url(key) : null;
  if (bytes?.length !== KEY_BYTES) throw new Error("The key of this link is not valid. Ask for the whole link again.");
  return bytes;
}

/** Creates the key of a new room, to put in its link. */
export function generateRoomKey(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(KEY_BYTES)));
}

/**
 * Reads the key of a link from `location.hash`. Returns `null` if there is none. Throws if it is damaged:
 * going on without it would send in clear what the user believes to be encrypted.
 */
export function roomKeyFromHash(hash: string): string | null {
  const key = new URLSearchParams(hash.replace(/^#/, "")).get("key");
  if (key !== null) decodeKey(key);
  return key;
}

/** Each use of the key gets its own derived one. */
const purpose = (name: string): HkdfParams => ({
  name: "HKDF",
  hash: "SHA-256",
  salt: new Uint8Array(),
  info: encoder.encode(`weave/1/${name}`)
});

/**
 * Encrypts everything that goes through another transport (AES-GCM, 256 bits). Messages that were altered,
 * encrypted with another key, or sent in clear are ignored.
 */
export class EncryptedTransport implements SyncTransport {
  /** Identifies the key without revealing it, to keep apart what rooms of the same name have saved. */
  readonly fingerprint: string;
  private readonly inner: SyncTransport;
  private readonly secret: CryptoKey;
  private readonly messageKey: CryptoKey;
  private readonly handlers = new Set<(message: WireMessage) => void>();
  private room = "";
  private relayRoom = "";
  // Encryption is asynchronous: queues keep the messages in order, and after the connection
  private sending: Promise<void> = Promise.resolve();
  private receiving: Promise<void> = Promise.resolve();

  private constructor(inner: SyncTransport, secret: CryptoKey, messageKey: CryptoKey, fingerprint: string) {
    this.inner = inner;
    this.secret = secret;
    this.messageKey = messageKey;
    this.fingerprint = fingerprint;
    inner.onMessage((message) => {
      this.receiving = this.receiving.then(() => this.receive(message));
    });
  }

  static async create(inner: SyncTransport, key: string): Promise<EncryptedTransport> {
    const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
    if (!subtle) {
      throw new Error("This room is encrypted, which browsers only allow on HTTPS pages and on localhost.");
    }
    const secret = await subtle.importKey("raw", decodeKey(key), "HKDF", false, ["deriveBits", "deriveKey"]);
    const messageKey = await subtle.deriveKey(purpose("messages"), secret, { name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt"
    ]);
    const fingerprint = await subtle.deriveBits(purpose("storage"), secret, 64);
    return new EncryptedTransport(inner, secret, messageKey, toBase64Url(new Uint8Array(fingerprint)));
  }

  connect(room: string, nodeId: NodeId): void {
    this.room = room;
    this.enqueue(async () => {
      // The relay gets a name derived from the key, which tells nothing about the real one
      const name = await crypto.subtle.deriveBits(purpose(`room/${room}`), this.secret, 128);
      this.relayRoom = toBase64Url(new Uint8Array(name));
      this.inner.connect(this.relayRoom, nodeId);
    });
  }

  send(message: WireMessage): void {
    const text = JSON.stringify(message);
    const { from } = message;
    const to = "to" in message ? message.to : undefined;
    this.enqueue(async () => {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const data = await crypto.subtle.encrypt(this.cipher(iv, from, to), this.messageKey, encoder.encode(text));
      this.inner.send({
        type: "ENCRYPTED",
        room: this.relayRoom,
        from,
        ...(to !== undefined && { to }),
        iv: toBase64Url(iv),
        data: toBase64Url(new Uint8Array(data))
      });
    });
  }

  onMessage(handler: (message: WireMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  onStatusChange(handler: (online: boolean) => void): () => void {
    return this.inner.onStatusChange?.(handler) ?? (() => {});
  }

  disconnect(): void {
    // After the messages already sent, such as the one saying that this peer leaves
    this.enqueue(async () => this.inner.disconnect());
  }

  private enqueue(job: () => Promise<void>): void {
    this.sending = this.sending.then(job).catch(rethrowLater);
  }

  /** The addresses of the envelope are authenticated: the relay needs them, but cannot change them. */
  private cipher(iv: Bytes, from: NodeId, to: NodeId | undefined): AesGcmParams {
    return { name: "AES-GCM", iv, additionalData: encoder.encode(JSON.stringify([this.relayRoom, from, to ?? null])) };
  }

  private async receive(message: WireMessage): Promise<void> {
    const opened = await this.open(message).catch(() => null);
    if (!opened) return;
    for (const handler of this.handlers) {
      try {
        handler(opened);
      } catch (error) {
        rethrowLater(error);
      }
    }
  }

  private async open(message: WireMessage): Promise<WireMessage | null> {
    // Written by the relay itself when a peer disconnects. At worst, it hides a cursor for a moment.
    if (message.type === "PRESENCE_BYE") return { type: "PRESENCE_BYE", room: this.room, from: message.from };
    if (message.type !== "ENCRYPTED") return null;
    const { from, to, iv, data } = message;
    const text = await crypto.subtle.decrypt(this.cipher(fromBase64Url(iv), from, to), this.messageKey, fromBase64Url(data));
    const opened = JSON.parse(new TextDecoder().decode(text)) as WireMessage;
    return opened.room === this.room && opened.from === from ? opened : null;
  }
}

/** Reports an error of the app as usual, without stopping the messages that follow. */
function rethrowLater(error: unknown): void {
  setTimeout(() => {
    throw error;
  });
}
