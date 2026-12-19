import { CRDTMap } from "./crdt-map.js";
import { createNodeFromSchema } from "./factory.js";
import { createHLC, receiveHLC, tickHLC } from "./hlc.js";
import { ORList } from "./or-list.js";
import type {
  CRDTFieldSchema,
  CRDTMapState,
  HLC,
  NodeId,
  SyncTransport,
  WireMessage
} from "./types.js";

export interface WeaveDocOptions {
  nodeId: NodeId;
  room: string;
  schema: Record<string, CRDTFieldSchema>;
  transport?: SyncTransport;
  /** Horloge physique injectable (permet de simuler des dérives d'horloge en test). */
  now?: () => number;
}

export type DocListener = (source: "local" | "remote") => void;

/**
 * Document partagé Weave : orchestre la CRDTMap racine, l'horloge HLC,
 * l'émission de deltas et la resynchronisation anti-entropie sur un SyncTransport.
 */
export class WeaveDoc {
  readonly nodeId: NodeId;
  readonly room: string;
  readonly root: CRDTMap;

  private clock: HLC;
  private readonly now: () => number;
  private transport: SyncTransport | undefined;
  private unsubscribeTransport: (() => void) | undefined;
  private readonly listeners = new Set<DocListener>();

  constructor(options: WeaveDocOptions) {
    this.nodeId = options.nodeId;
    this.room = options.room;
    this.now = options.now ?? (() => Date.now());
    this.clock = createHLC(this.nodeId, this.now());
    this.root = new CRDTMap(options.schema, createNodeFromSchema);

    if (options.transport) {
      this.attachTransport(options.transport);
    }
  }

  /** Attache (ou remplace) le transport réseau et lance une demande de synchro. */
  attachTransport(transport: SyncTransport): void {
    this.detachTransport();
    this.transport = transport;
    this.unsubscribeTransport = transport.onMessage((msg) => this.handleMessage(msg));
    transport.connect(this.room, this.nodeId);
    this.requestSync();
  }

  detachTransport(): void {
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = undefined;
    this.transport?.disconnect();
    this.transport = undefined;
  }

  subscribe(listener: DocListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getClock(): HLC {
    return { ...this.clock };
  }

  value(): Record<string, unknown> {
    return this.root.value();
  }

  state(): CRDTMapState {
    return this.root.state();
  }

  /** Déclenche une synchronisation anti-entropie bidirectionnelle (ex. au retour en ligne). */
  requestSync(): void {
    if (!this.transport) return;
    const hlc = this.tick();
    this.transport.send({
      type: "SYNC_REQ",
      room: this.room,
      from: this.nodeId,
      hlc,
      state: this.state()
    });
  }

  /** Écrit un champ racine LWW. */
  set(field: string, value: unknown): boolean {
    const hlc = this.tick();
    const delta = this.root.setField(field, value, hlc);
    if (!delta) return false;
    this.emitLocalDelta(delta, hlc);
    return true;
  }

  /** Incrémente/décrémente un champ racine PN-Counter. */
  add(field: string, amount: number): boolean {
    const hlc = this.tick();
    const delta = this.root.addField(field, amount, this.nodeId);
    if (!delta) return false;
    this.emitLocalDelta(delta, hlc);
    return true;
  }

  /** Ajoute un élément en fin d'une ORList racine et retourne son identifiant stable. */
  listPush<T>(field: string, item: T): string {
    const list = this.getList<T>(field);
    const hlc = this.tick();
    const { id, delta } = list.push(item, hlc);
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return id;
  }

  /** Insère un élément à un index donné d'une ORList racine. */
  listInsert<T>(field: string, index: number, item: T): string {
    const list = this.getList<T>(field);
    const hlc = this.tick();
    const { id, delta } = list.insert(index, item, hlc);
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return id;
  }

  /** Supprime un élément d'une ORList racine par son `itemId`. */
  listRemove(field: string, itemId: string): boolean {
    const list = this.getList(field);
    const hlc = this.tick();
    const delta = list.remove(itemId, hlc);
    if (!delta) return false;
    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: delta } }, hlc);
    return true;
  }

  /** Modifie un champ LWW d'un objet contenu dans une ORList racine. */
  listSetItemField(field: string, itemId: string, itemField: string, value: unknown): boolean {
    const list = this.getList(field);
    const itemNode = list.getEntryNode(itemId);
    if (!(itemNode instanceof CRDTMap)) return false;

    const hlc = this.tick();
    const itemDelta = itemNode.setField(itemField, value, hlc);
    if (!itemDelta) return false;

    const listDelta = list.wrapItemDelta(itemId, itemDelta);
    if (!listDelta) return false;

    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: listDelta } }, hlc);
    return true;
  }

  /** Incrémente/décrémente un champ PN-Counter d'un objet contenu dans une ORList racine. */
  listAddItemField(field: string, itemId: string, itemField: string, amount: number): boolean {
    const list = this.getList(field);
    const itemNode = list.getEntryNode(itemId);
    if (!(itemNode instanceof CRDTMap)) return false;

    const hlc = this.tick();
    const itemDelta = itemNode.addField(itemField, amount, this.nodeId);
    if (!itemDelta) return false;

    const listDelta = list.wrapItemDelta(itemId, itemDelta);
    if (!listDelta) return false;

    this.emitLocalDelta({ kind: "crdt-map", fields: { [field]: listDelta } }, hlc);
    return true;
  }

  /** Fusionne un état ou un delta distant directement dans le document. */
  mergeState(remote: CRDTMapState): boolean {
    const changed = this.root.merge(remote);
    if (changed) {
      this.notify("remote");
    }
    return changed;
  }

  getList<T = unknown>(field: string): ORList<T> {
    const node = this.root.get(field);
    if (!(node instanceof ORList)) {
      throw new Error(`Le champ '${field}' n'est pas une ORList (kind='${node.kind}')`);
    }
    return node as ORList<T>;
  }

  private tick(): HLC {
    this.clock = tickHLC(this.clock, this.now());
    return { ...this.clock };
  }

  private emitLocalDelta(patch: CRDTMapState, hlc: HLC): void {
    this.notify("local");
    this.transport?.send({
      type: "DELTA",
      room: this.room,
      from: this.nodeId,
      hlc,
      patch
    });
  }

  private handleMessage(message: WireMessage): void {
    if (message.room !== this.room || message.from === this.nodeId) return;

    if (message.type === "DELTA") {
      this.clock = receiveHLC(this.clock, message.hlc, this.now());
      this.mergeState(message.patch);
      return;
    }

    if (message.type === "SYNC_REQ") {
      this.clock = receiveHLC(this.clock, message.hlc, this.now());
      this.mergeState(message.state);
      const replyClock = this.tick();
      this.transport?.send({
        type: "SYNC_RES",
        room: this.room,
        from: this.nodeId,
        to: message.from,
        hlc: replyClock,
        state: this.state()
      });
      return;
    }

    if (message.type === "SYNC_RES") {
      if (message.to !== this.nodeId) return;
      this.clock = receiveHLC(this.clock, message.hlc, this.now());
      this.mergeState(message.state);
    }
  }

  private notify(source: "local" | "remote"): void {
    for (const listener of this.listeners) {
      listener(source);
    }
  }
}
