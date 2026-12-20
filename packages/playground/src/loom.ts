const SVG = "http://www.w3.org/2000/svg";
const HEIGHT = 44;
const MIDDLE = HEIGHT / 2;
const AMPLITUDE = 8;
const PERIOD = 74;
const NODE_RADIUS = 6;
const LOOSE_END = 46;
/** Cursor moves are sent 30 times per second: show only some of them. */
const PRESENCE_INTERVAL_MS = 110;

export interface LoomClient {
  id: string;
  color: string;
  /** Frame whose horizontal center the thread goes through. */
  frame: HTMLElement;
  online: boolean;
}

interface Packet {
  el: SVGCircleElement;
  strand: number;
  from: number;
  to: number;
  startedAt: number;
  durationMs: number;
}

/**
 * Draws the link between the clients: each one has a thread of its color, woven with the others.
 * Packets travel along the thread of their sender, and a client that goes offline leaves the weave.
 */
export class Loom {
  private readonly svg: SVGSVGElement;
  private readonly threads = document.createElementNS(SVG, "g");
  private readonly moving = document.createElementNS(SVG, "g");
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private clients: LoomClient[] = [];
  private centers: number[] = [];
  private packets: Packet[] = [];
  private lastPresenceAt = 0;
  private frameRequest = 0;

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
    svg.append(this.threads, this.moving);
    new ResizeObserver(() => this.draw()).observe(svg);
  }

  setClients(clients: LoomClient[]): void {
    this.clients = clients;
    for (const packet of this.packets) packet.el.remove();
    this.packets = [];
    this.draw();
  }

  setOnline(id: string, online: boolean): void {
    const client = this.clients.find((c) => c.id === id);
    if (!client) return;
    client.online = online;
    if (!online) {
      // The thread is cut: nothing can be halfway on it any more
      const index = this.clients.indexOf(client);
      this.packets = this.packets.filter((packet) => {
        const lost = packet.from === index || packet.to === index;
        if (lost) packet.el.remove();
        return !lost;
      });
    }
    this.draw();
  }

  /** Shows a packet leaving now and arriving after `delayMs`. */
  send(from: string, to: string, type: string, delayMs: number): void {
    const strand = this.clients.findIndex((c) => c.id === from);
    const target = this.clients.findIndex((c) => c.id === to);
    if (strand === -1 || target === -1) return;
    if (this.reducedMotion.matches || document.hidden) return;

    const now = performance.now();
    const isPresence = type.startsWith("PRESENCE");
    if (isPresence) {
      if (now - this.lastPresenceAt < PRESENCE_INTERVAL_MS) return;
      this.lastPresenceAt = now;
    }
    const el = document.createElementNS(SVG, "circle");
    el.setAttribute("r", isPresence ? "2" : "4.5");
    el.setAttribute("fill", this.clients[strand]!.color);
    el.setAttribute("class", isPresence ? "pg-packet is-presence" : "pg-packet");
    this.moving.append(el);
    this.packets.push({ el, strand, from: strand, to: target, startedAt: now, durationMs: Math.max(520, delayMs) });
    this.frameRequest ||= requestAnimationFrame((t) => this.animate(t));
  }

  private animate(now: number): void {
    this.packets = this.packets.filter((packet) => {
      const progress = Math.max(0, (now - packet.startedAt) / packet.durationMs);
      if (progress >= 1) {
        packet.el.remove();
        return false;
      }
      const start = this.centers[packet.from]!;
      const x = start + (this.centers[packet.to]! - start) * progress;
      packet.el.setAttribute("cx", x.toFixed(1));
      packet.el.setAttribute("cy", this.strandY(packet.strand, x).toFixed(1));
      return true;
    });
    this.frameRequest = this.packets.length > 0 ? requestAnimationFrame((t) => this.animate(t)) : 0;
  }

  /** Height of a thread at `x`. All of them meet at the node of each online client. */
  private strandY(strand: number, x: number): number {
    const nodes = this.centers.filter((_, i) => this.clients[i]!.online);
    const distance = Math.min(...nodes.map((center) => Math.abs(center - x)));
    const spread = Math.min(1, distance / 36);
    const phase = (2 * Math.PI * strand) / this.clients.length;
    return MIDDLE + AMPLITUDE * spread * Math.sin((2 * Math.PI * (x - (this.centers[0] ?? 0))) / PERIOD + phase);
  }

  private path(from: number, to: number, y: (x: number) => number): string {
    const steps = Math.max(2, Math.ceil(Math.abs(to - from) / 4));
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      const x = from + ((to - from) * i) / steps;
      return `${x.toFixed(1)} ${y(x).toFixed(1)}`;
    });
    return `M${points.join("L")}`;
  }

  private draw(): void {
    const origin = this.svg.getBoundingClientRect().left;
    const rects = this.clients.map((c) => c.frame.getBoundingClientRect());
    this.centers = rects.map((r) => r.left + r.width / 2 - origin);
    this.threads.replaceChildren();

    // Frames stacked on several rows have no line to follow
    const aligned = rects.every((r) => Math.abs(r.top - rects[0]!.top) < 2);
    this.svg.classList.toggle("is-hidden", this.clients.length < 2 || !aligned);

    const addThread = (d: string, color: string, loose: boolean): void => {
      const el = document.createElementNS(SVG, "path");
      el.setAttribute("d", d);
      el.setAttribute("stroke", color);
      el.setAttribute("class", loose ? "pg-thread is-loose" : "pg-thread");
      this.threads.append(el);
    };

    const online = this.clients.map((_, i) => i).filter((i) => this.clients[i]!.online);
    if (online.length > 1) {
      const from = this.centers[online[0]!]!;
      const to = this.centers[online[online.length - 1]!]!;
      for (const i of online) addThread(this.path(from, to, (x) => this.strandY(i, x)), this.clients[i]!.color, false);
    }

    this.clients.forEach((client, i) => {
      const center = this.centers[i]!;
      if (!client.online || online.length < 2) {
        // Loose end falling towards the nearest neighbor
        const side = i < this.clients.length - 1 ? 1 : -1;
        const fall = (x: number): number => MIDDLE + ((x - center) / LOOSE_END) ** 2 * (MIDDLE - 5);
        addThread(this.path(center, center + side * LOOSE_END, fall), client.color, true);
      }
      const node = document.createElementNS(SVG, "circle");
      node.setAttribute("cx", center.toFixed(1));
      node.setAttribute("cy", String(MIDDLE));
      node.setAttribute("r", String(NODE_RADIUS));
      node.setAttribute("stroke", client.color);
      node.setAttribute("class", client.online ? "pg-node" : "pg-node is-offline");
      if (client.online) node.setAttribute("fill", client.color);
      this.threads.append(node);
    });
  }
}
