import "./styles.css";
import { formatDiagnostics } from "@weave/compiler";
import type { AppSchema, CRDTFieldSchema } from "@weave/crdt";
import { BroadcastChannelTransport } from "@weave/runtime";
import { guideText, nextStep, type GuideEvent, type GuideStep } from "./guide.js";
import { escapeHtml, highlight, underline } from "./highlight.js";
import { Loom } from "./loom.js";
import { PlaygroundNetwork, type PacketLogEntry } from "./network-sim.js";
import { compileSource, type TimedCompileResult } from "./runner.js";
import { mountSandbox, type SandboxedClient } from "./sandbox/host.js";
import { seedState } from "./seed.js";
import { decodeShareHash, encodeShareHash } from "./share.js";
import { TEMPLATES } from "./templates.js";

const STORAGE_KEY = "weave-playground-source";

interface ClientSpec {
  id: string;
  name: string;
  color: string;
}

const ALL_CLIENTS: ClientSpec[] = [
  { id: "alice", name: "Alice", color: "#6a70f5" },
  { id: "bob", name: "Bob", color: "#e8559b" },
  { id: "charlie", name: "Charlie", color: "#1fa97c" }
];

function renderSchemaField(name: string, field: CRDTFieldSchema): string {
  if (field.kind === "or-list") {
    const inner =
      field.item.kind === "crdt-map"
        ? Object.entries(field.item.fields)
            .map(
              ([k, v]) =>
                `<div style="padding-left:12px;margin-top:3px"><strong>${escapeHtml(k)}</strong> <span class="pg-kind-badge ${v.kind}">${v.kind}</span></div>`
            )
            .join("")
        : `<div style="padding-left:12px">item: <span class="pg-kind-badge">${field.item.kind}</span></div>`;
    return `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(name)} <span class="pg-kind-badge shared">shared list</span></div>${inner}</div>`;
  }

  if (field.kind === "crdt-map") {
    const inner = Object.entries(field.fields)
      .map(
        ([k, v]) =>
          `<div style="padding-left:12px;margin-top:3px"><strong>${escapeHtml(k)}</strong> <span class="pg-kind-badge ${v.kind}">${v.kind}</span></div>`
      )
      .join("");
    return `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(name)} <span class="pg-kind-badge shared">shared object</span></div>${inner}</div>`;
  }

  return `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(name)} <span class="pg-kind-badge ${field.kind}">${field.kind}</span></div><div class="pg-dim">initial = ${escapeHtml(JSON.stringify(field.initial))}</div></div>`;
}

function renderSchemaHtml(schema: AppSchema): string {
  const cards: string[] = [];
  for (const [k, v] of Object.entries(schema.shared)) {
    cards.push(renderSchemaField(k, v));
  }
  for (const [k, v] of Object.entries(schema.presence)) {
    cards.push(
      `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(k)} <span class="pg-kind-badge presence">presence</span></div><div class="pg-dim">ephemeral • ${escapeHtml(JSON.stringify(v))}</div></div>`
    );
  }
  for (const [k, v] of Object.entries(schema.local)) {
    cards.push(
      `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(k)} <span class="pg-kind-badge local">local</span></div><div class="pg-dim">never synced • ${escapeHtml(JSON.stringify(v))}</div></div>`
    );
  }
  return cards.length > 0
    ? `<div class="pg-schema-grid">${cards.join("")}</div>`
    : `<div class="pg-dim">No state variables declared.</div>`;
}

function bootStandaloneTab(root: HTMLElement): void {
  const saved = localStorage.getItem(STORAGE_KEY) ?? TEMPLATES[0]!.source;
  const { compileResult, room } = compileSource(saved);
  const peerSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();

  root.innerHTML = `
    <div class="pg-standalone">
      <div class="pg-standalone-bar">
        <div><strong>Weave (.wv)</strong> — Standalone tab synced over <code>BroadcastChannel</code> (peer <strong>Tab-${peerSuffix}</strong>)</div>
        <button class="pg-btn" id="open-another">+ Open another tab</button>
      </div>
      <div class="pg-standalone-mount" id="standalone-mount"></div>
    </div>
  `;

  document.getElementById("open-another")?.addEventListener("click", () => {
    window.open(window.location.href, "_blank");
  });

  const mountEl = document.getElementById("standalone-mount")!;
  const showError = (text: string): void => {
    mountEl.innerHTML = `<pre class="pg-code-pre" style="padding:16px;color:#fca5a5">${escapeHtml(text)}</pre>`;
  };
  if (!compileResult.ok) {
    showError(formatDiagnostics(saved, compileResult.diagnostics));
    return;
  }

  mountSandbox(mountEl, {
    code: compileResult.code,
    room,
    nodeId: `tab-${peerSuffix.toLowerCase()}`,
    userName: `Tab ${peerSuffix}`,
    state: null,
    transport: new BroadcastChannelTransport(),
    onError: (message) => showError(`Runtime error: ${message}`)
  });
}

function bootSplitPlayground(root: HTMLElement): void {
  const sharedFromUrl = decodeShareHash(window.location.hash);
  let activeTemplateId = sharedFromUrl ? "custom" : TEMPLATES[0]!.id;
  let currentSource = sharedFromUrl ?? TEMPLATES[0]!.source;
  let clientCount = 2;
  let activeTab: "deltas" | "schema" | "js" = "deltas";
  let hidePresence = true;
  // Leave the room to the apps on small screens
  let inspectorCollapsed = window.innerHeight < 820 || window.innerWidth <= 900;
  let guideStep: GuideStep = { kind: "edit" };

  let network = new PlaygroundNetwork();
  let mountedClients: SandboxedClient[] = [];
  let rebuildSeq = 0;
  let packetLogs: PacketLogEntry[] = [];
  let lastResult: TimedCompileResult | undefined;

  root.innerHTML = `
    <div class="pg-shell">
      <header class="pg-topbar">
        <div class="pg-brand">
          <svg class="pg-mark" viewBox="0 0 28 28" aria-hidden="true">
            <path d="M3 8c7 0 7 12 11 12S18 8 25 8" stroke="#8c91ff" />
            <path d="M3 20c7 0 7-12 11-12s4 12 11 12" stroke="#ff7db8" />
          </svg>
          <h1>Weave</h1>
          <p>Write it as a local app. It runs multiplayer, even offline.</p>
        </div>
        <div class="pg-group">
          <button class="pg-btn" id="standalone-btn">Try in real tabs ↗</button>
          <button class="pg-btn" id="share-btn">Share link</button>
          <a class="pg-btn" href="https://github.com/3dnxstudio/Weave" target="_blank" rel="noreferrer">GitHub ↗</a>
        </div>
      </header>

      <main class="pg-main">
        <section class="pg-editor-pane" aria-label="Source code">
          <nav class="pg-examples" id="template-bar" aria-label="Examples"></nav>
          <div class="pg-legend">
            <span><b class="hl-shared">shared</b> everyone, saved</span>
            <span><b class="hl-presence">presence</b> everyone, live</span>
            <span><b class="hl-local">local</b> only you</span>
            <span class="pg-compile" id="compile-pill" role="status"></span>
          </div>
          <div class="pg-editor-wrap">
            <div class="pg-gutter" aria-hidden="true"><div id="editor-gutter"></div></div>
            <div class="pg-code">
              <div class="pg-layers" id="editor-layers" aria-hidden="true">
                <pre id="editor-marks"></pre>
                <pre id="editor-colors"></pre>
              </div>
              <textarea id="code-editor" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Weave source"></textarea>
            </div>
          </div>
          <div class="pg-diag-banner" id="diag-banner"></div>
        </section>

        <section class="pg-clients-pane" aria-label="Connected clients">
          <div class="pg-stage-bar">
            <p class="pg-guide" id="guide" role="status"></p>
            <div class="pg-group">
              <label>
                Latency
                <input type="range" id="latency-slider" min="0" max="2000" step="50" value="0" />
                <output id="latency-label">0 ms</output>
              </label>
              <label title="Packets can arrive in a different order than they were sent">
                <input type="checkbox" id="reorder-toggle" />
                Shuffle packets
              </label>
              <button class="pg-btn" id="toggle-charlie">Add Charlie</button>
              <button class="pg-btn" id="reset-btn">Start over</button>
            </div>
          </div>
          <svg class="pg-loom" id="loom" aria-hidden="true"></svg>
          <div class="pg-clients-grid" id="clients-grid"></div>
        </section>
      </main>

      <footer class="pg-inspector" id="inspector">
        <div class="pg-inspector-bar">
          <div class="pg-tabs">
            <button class="pg-tab is-active" data-tab="deltas">Packets <span id="pkt-count">0</span></button>
            <button class="pg-tab" data-tab="schema">Sync types</button>
            <button class="pg-tab" data-tab="js">Generated code</button>
          </div>
          <div class="pg-group">
            <label id="presence-filter-wrap">
              <input type="checkbox" id="hide-presence" checked />
              Hide cursor moves
            </label>
            <button class="pg-btn" id="clear-logs">Clear</button>
            <button class="pg-btn" id="toggle-inspector" aria-expanded="true">Hide</button>
          </div>
        </div>
        <div class="pg-inspector-body" id="inspector-body"></div>
      </footer>
    </div>
  `;

  const compilePill = document.getElementById("compile-pill")!;
  const templateBar = document.getElementById("template-bar")!;
  const latencySlider = document.getElementById("latency-slider") as HTMLInputElement;
  const latencyLabel = document.getElementById("latency-label")!;
  const reorderToggle = document.getElementById("reorder-toggle") as HTMLInputElement;
  const toggleCharlieBtn = document.getElementById("toggle-charlie")!;
  const resetBtn = document.getElementById("reset-btn")!;
  const shareBtn = document.getElementById("share-btn")!;
  const standaloneBtn = document.getElementById("standalone-btn")!;
  const editor = document.getElementById("code-editor") as HTMLTextAreaElement;
  const gutter = document.getElementById("editor-gutter")!;
  const layers = document.getElementById("editor-layers")!;
  const colorLayer = document.getElementById("editor-colors")!;
  const markLayer = document.getElementById("editor-marks")!;
  const guideEl = document.getElementById("guide")!;
  const loom = new Loom(document.querySelector<SVGSVGElement>("#loom")!);
  const diagBanner = document.getElementById("diag-banner")!;
  const clientsGrid = document.getElementById("clients-grid")!;
  const inspector = document.getElementById("inspector")!;
  const inspectorBody = document.getElementById("inspector-body")!;
  const pktCountEl = document.getElementById("pkt-count")!;
  const hidePresenceEl = document.getElementById("hide-presence") as HTMLInputElement;
  const presenceFilterWrap = document.getElementById("presence-filter-wrap")!;
  const clearLogsBtn = document.getElementById("clear-logs")!;
  const toggleInspectorBtn = document.getElementById("toggle-inspector")!;

  const updateEditor = () => {
    const lineCount = editor.value.split("\n").length;
    gutter.innerHTML = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join("<br/>");
    colorLayer.innerHTML = highlight(editor.value);
    markLayer.textContent = ""; // The marks come back with the next compilation
  };

  const syncEditorScroll = () => {
    gutter.style.transform = `translateY(${-editor.scrollTop}px)`;
    layers.style.transform = `translate(${-editor.scrollLeft}px, ${-editor.scrollTop}px)`;
  };

  const guide = (event: GuideEvent) => {
    guideStep = nextStep(guideStep, event);
    const { title, detail } = guideText(guideStep);
    guideEl.innerHTML = `<strong>${escapeHtml(title)}</strong> ${escapeHtml(detail)}`;
    clientsGrid.dataset.step = guideStep.kind;
  };

  const renderTemplates = () => {
    templateBar.innerHTML = TEMPLATES.map(
      (tpl) =>
        `<button class="pg-example" aria-pressed="${tpl.id === activeTemplateId}" data-tpl="${tpl.id}" title="${escapeHtml(tpl.description)}">${escapeHtml(tpl.label)}</button>`
    ).join("");
    templateBar.querySelectorAll<HTMLButtonElement>("[data-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tpl = TEMPLATES.find((t) => t.id === btn.dataset.tpl);
        if (!tpl) return;
        activeTemplateId = tpl.id;
        currentSource = tpl.source;
        editor.value = currentSource;
        editor.scrollTo(0, 0);
        updateEditor();
        renderTemplates();
        void rebuildAll(true);
      });
    });
  };

  const renderInspector = () => {
    const visibleLogs = hidePresence
      ? packetLogs.filter((p) => p.type !== "PRESENCE" && p.type !== "PRESENCE_BYE")
      : packetLogs;
    pktCountEl.textContent = String(visibleLogs.length);
    presenceFilterWrap.style.display = activeTab === "deltas" ? "inline-flex" : "none";
    clearLogsBtn.style.display = activeTab === "deltas" ? "inline-block" : "none";

    if (activeTab === "deltas") {
      if (visibleLogs.length === 0) {
        inspectorBody.innerHTML = `<p class="pg-empty">Nothing sent yet. Change something in one of the apps to see its packets here.</p>`;
        return;
      }
      inspectorBody.innerHTML = visibleLogs
        .slice(-80)
        .reverse()
        .map(
          (p) => `
          <div class="pg-packet-row">
            <span class="pg-dim">${p.timestamp}</span>
            <span><b class="pg-peer-${escapeHtml(p.from)}">${escapeHtml(p.from)}</b> → <b class="pg-peer-${escapeHtml(p.to)}">${escapeHtml(p.to)}</b></span>
            <span><span class="pg-pkt-tag ${p.type}">${p.type}</span></span>
            <span>${escapeHtml(p.summary)}${p.delayMs > 0 ? ` <span class="pg-dim">+${p.delayMs} ms</span>` : ""}</span>
            <span class="pg-dim pg-bytes">${p.bytes} B</span>
          </div>`
        )
        .join("");
      return;
    }

    if (activeTab === "schema") {
      inspectorBody.innerHTML = lastResult
        ? renderSchemaHtml(lastResult.compileResult.schema)
        : "";
      return;
    }

    if (lastResult) {
      const diagText = formatDiagnostics(currentSource, lastResult.compileResult.diagnostics, `${activeTemplateId}.wv`);
      const parts: string[] = [];
      if (diagText) parts.push(diagText);
      if (lastResult.compileResult.code) parts.push(lastResult.compileResult.code);
      inspectorBody.innerHTML = `<pre class="pg-code-pre">${escapeHtml(parts.join("\n\n// ---\n\n"))}</pre>`;
    }
  };

  const unmountClients = () => {
    for (const c of mountedClients) c.destroy();
    mountedClients = [];
    loom.setClients([]);
  };

  const showRuntimeError = (message: string) => {
    compilePill.className = "pg-compile has-error";
    compilePill.textContent = "Runtime error";
    diagBanner.className = "pg-diag-banner";
    diagBanner.textContent = `Runtime error: ${message}`;
  };

  const rebuildAll = async (resetState: boolean) => {
    const seq = ++rebuildSeq;
    // Preserve compatible CRDT state across live code edits unless explicitly resetting
    const previousSnapshot = resetState ? null : ((await mountedClients[0]?.getState()) ?? null);
    if (seq !== rebuildSeq) return; // A newer rebuild started while the client was answering

    unmountClients();
    network.destroy();
    network = new PlaygroundNetwork();
    network.setLatency(Number(latencySlider.value));
    network.setReorder(reorderToggle.checked);

    if (resetState) packetLogs = [];
    guide(resetState ? "reset" : "restart");
    network.onTransit(({ from, type, recipients }) => {
      if (recipients === null) {
        if (type === "DELTA") guide("changed-offline");
        return;
      }
      for (const { to, delayMs } of recipients) loom.send(from, to, type, delayMs);
    });
    network.onPacketLog((entry) => {
      packetLogs.push(entry);
      if (entry.type === "DELTA") guide("delivered");
      if (packetLogs.length > 300) packetLogs.shift();
      if (activeTab === "deltas") renderInspector();
      else {
        const count = hidePresence
          ? packetLogs.filter((p) => p.type !== "PRESENCE" && p.type !== "PRESENCE_BYE").length
          : packetLogs.length;
        pktCountEl.textContent = String(count);
      }
    });

    const result = compileSource(currentSource);
    lastResult = result;

    const errors = result.compileResult.diagnostics.filter((d) => d.severity === "error");
    const warnings = result.compileResult.diagnostics.filter((d) => d.severity === "warning");

    compilePill.className = "pg-compile";
    if (!result.compileResult.ok) {
      compilePill.classList.add("has-error");
      compilePill.textContent = `${errors.length || 1} error${errors.length === 1 ? "" : "s"}`;
    } else if (warnings.length > 0) {
      compilePill.classList.add("has-warn");
      compilePill.textContent = `${warnings.length} warning${warnings.length === 1 ? "" : "s"}`;
    } else {
      compilePill.textContent = `Compiled in ${result.compileMs} ms`;
    }
    markLayer.innerHTML = underline(currentSource, result.compileResult.diagnostics);

    const formattedDiags = formatDiagnostics(currentSource, result.compileResult.diagnostics, `${activeTemplateId}.wv`);
    diagBanner.className = "pg-diag-banner";
    if (!result.compileResult.ok) {
      diagBanner.textContent = formattedDiags;
    } else if (warnings.length > 0) {
      diagBanner.classList.add("is-warning");
      diagBanner.textContent = formattedDiags;
    } else {
      diagBanner.textContent = "";
    }

    clientsGrid.innerHTML = "";

    if (!result.compileResult.ok) {
      guideEl.innerHTML = `<strong>Caught before running.</strong> These bugs only show with several users.`;
      clientsGrid.innerHTML = `<p class="pg-blocked">Fix the errors listed under the code and the apps start again.</p>`;
      renderInspector();
      return;
    }

    const activeClients = ALL_CLIENTS.slice(0, clientCount);
    const seed = resetState ? TEMPLATES.find((t) => t.id === activeTemplateId)?.seed : undefined;
    const seeded = seed ? seedState(result.compileResult.schema, result.room, seed) : null;
    const frames: HTMLElement[] = [];
    const onlineIds = new Set(activeClients.map((c) => c.id));
    for (const [index, spec] of activeClients.entries()) {
      const frame = document.createElement("div");
      frame.className = "pg-client-frame";

      const bar = document.createElement("div");
      bar.className = "pg-client-bar";

      const idEl = document.createElement("div");
      idEl.className = "pg-client-id";
      idEl.innerHTML = `<span class="pg-avatar-dot" style="background:${spec.color}"></span><span>${spec.name}</span><span class="pg-offline-tag">offline</span>`;

      const offlineBtn = document.createElement("button");
      offlineBtn.className = "pg-btn pg-offline-btn";
      offlineBtn.textContent = "Go offline";

      bar.append(idEl, offlineBtn);

      const mountEl = document.createElement("div");
      mountEl.className = "pg-client-mount";

      frame.append(bar, mountEl);
      clientsGrid.appendChild(frame);
      frames.push(frame);

      const client = mountSandbox(mountEl, {
        code: result.compileResult.code,
        room: result.room,
        nodeId: spec.id,
        userName: spec.name,
        userColor: spec.color,
        // A previous state is restored into the first client, which then syncs the others
        state: seeded ?? (index === 0 ? previousSnapshot : null),
        transport: network.createTransport(spec.id),
        onError: showRuntimeError
      });

      let online = true;
      const setOnline = (nextOnline: boolean) => {
        online = nextOnline;
        network.setOnline(spec.id, online);
        client.setOnline(online);
        frame.classList.toggle("is-offline", !online);
        offlineBtn.textContent = online ? "Go offline" : "Reconnect";
        loom.setOnline(spec.id, online);
        if (online) onlineIds.add(spec.id);
        else onlineIds.delete(spec.id);
        if (!online) guide("went-offline");
        else if (onlineIds.size === activeClients.length) guide("all-online");
      };

      offlineBtn.addEventListener("click", () => setOnline(!online));

      mountedClients.push(client);
    }
    loom.setClients(activeClients.map((c, i) => ({ id: c.id, color: c.color, frame: frames[i]!, online: true })));

    renderInspector();
  };

  // --- UI event wiring ---
  editor.value = currentSource;
  updateEditor();
  editor.addEventListener("scroll", syncEditorScroll);

  editor.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = editor.value.slice(0, start) + "  " + editor.value.slice(end);
      editor.selectionStart = editor.selectionEnd = start + 2;
      editor.dispatchEvent(new Event("input"));
    }
  });

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  editor.addEventListener("input", () => {
    currentSource = editor.value;
    updateEditor();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void rebuildAll(false), 180);
  });

  latencySlider.addEventListener("input", () => {
    const val = Number(latencySlider.value);
    latencyLabel.textContent = `${val} ms`;
    network.setLatency(val);
  });

  reorderToggle.addEventListener("change", () => {
    network.setReorder(reorderToggle.checked);
  });

  toggleCharlieBtn.addEventListener("click", () => {
    clientCount = clientCount === 2 ? 3 : 2;
    toggleCharlieBtn.textContent = clientCount === 3 ? "Remove Charlie" : "Add Charlie";
    void rebuildAll(false);
  });

  resetBtn.addEventListener("click", () => void rebuildAll(true));

  shareBtn.addEventListener("click", () => {
    const hash = encodeShareHash(currentSource);
    window.history.replaceState(null, "", hash);
    const shareUrl = window.location.href;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareUrl);
    }
    shareBtn.textContent = "Link copied";
    setTimeout(() => {
      shareBtn.textContent = "Share link";
    }, 1800);
  });

  standaloneBtn.addEventListener("click", () => {
    localStorage.setItem(STORAGE_KEY, currentSource);
    const url = new URL(window.location.href);
    url.searchParams.set("standalone", "1");
    window.open(url.toString(), "_blank");
  });

  const setInspectorCollapsed = (collapsed: boolean) => {
    inspectorCollapsed = collapsed;
    inspector.classList.toggle("is-collapsed", collapsed);
    toggleInspectorBtn.textContent = collapsed ? "Show" : "Hide";
    toggleInspectorBtn.setAttribute("aria-expanded", String(!collapsed));
  };

  document.querySelectorAll<HTMLButtonElement>(".pg-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeTab = tab.dataset.tab as typeof activeTab;
      document.querySelectorAll(".pg-tab").forEach((t) => t.classList.remove("is-active"));
      tab.classList.add("is-active");
      setInspectorCollapsed(false);
      renderInspector();
    });
  });

  hidePresenceEl.addEventListener("change", () => {
    hidePresence = hidePresenceEl.checked;
    renderInspector();
  });

  clearLogsBtn.addEventListener("click", () => {
    packetLogs = [];
    renderInspector();
  });

  toggleInspectorBtn.addEventListener("click", () => setInspectorCollapsed(!inspectorCollapsed));
  setInspectorCollapsed(inspectorCollapsed);

  renderTemplates();
  void rebuildAll(true);
}

const rootEl = document.getElementById("root");
if (rootEl) {
  const params = new URLSearchParams(window.location.search);
  if (params.get("standalone") === "1") {
    bootStandaloneTab(rootEl);
  } else {
    bootSplitPlayground(rootEl);
  }
}
