import "./styles.css";
import { formatDiagnostics } from "@weave/compiler";
import type { AppSchema, CRDTFieldSchema } from "@weave/crdt";
import { BroadcastChannelTransport } from "@weave/runtime";
import { PlaygroundNetwork, type PacketLogEntry } from "./network-sim.js";
import { compileSource, type TimedCompileResult } from "./runner.js";
import { mountSandbox, type SandboxedClient } from "./sandbox/host.js";
import { decodeShareHash, encodeShareHash } from "./share.js";
import { TEMPLATES } from "./templates.js";

const STORAGE_KEY = "weave-playground-source";

interface ClientSpec {
  id: string;
  name: string;
  color: string;
}

const ALL_CLIENTS: ClientSpec[] = [
  { id: "alice", name: "Alice", color: "#6366f1" },
  { id: "bob", name: "Bob", color: "#ec4899" },
  { id: "charlie", name: "Charlie", color: "#10b981" }
];

function renderSchemaField(name: string, field: CRDTFieldSchema): string {
  if (field.kind === "or-list") {
    const inner =
      field.item.kind === "crdt-map"
        ? Object.entries(field.item.fields)
            .map(
              ([k, v]) =>
                `<div style="padding-left:12px;margin-top:3px">• <strong>${escapeHtml(k)}</strong> <span class="pg-kind-badge ${v.kind}">${v.kind}</span></div>`
            )
            .join("")
        : `<div style="padding-left:12px">• item: <span class="pg-kind-badge">${field.item.kind}</span></div>`;
    return `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(name)} <span class="pg-kind-badge or-list">OR-List</span></div>${inner}</div>`;
  }

  if (field.kind === "crdt-map") {
    const inner = Object.entries(field.fields)
      .map(
        ([k, v]) =>
          `<div style="padding-left:12px;margin-top:3px">• <strong>${escapeHtml(k)}</strong> <span class="pg-kind-badge ${v.kind}">${v.kind}</span></div>`
      )
      .join("");
    return `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(name)} <span class="pg-kind-badge">CRDT-Map</span></div>${inner}</div>`;
  }

  return `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(name)} <span class="pg-kind-badge ${field.kind}">${field.kind}</span></div><div style="color:#94a3b8">initial = ${escapeHtml(JSON.stringify(field.initial))}</div></div>`;
}

function renderSchemaHtml(schema: AppSchema): string {
  const cards: string[] = [];
  for (const [k, v] of Object.entries(schema.shared)) {
    cards.push(renderSchemaField(k, v));
  }
  for (const [k, v] of Object.entries(schema.presence)) {
    cards.push(
      `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(k)} <span class="pg-kind-badge presence">presence (30 Hz)</span></div><div style="color:#94a3b8">ephemeral • ${escapeHtml(JSON.stringify(v))}</div></div>`
    );
  }
  for (const [k, v] of Object.entries(schema.local)) {
    cards.push(
      `<div class="pg-schema-card"><div class="pg-schema-title">${escapeHtml(k)} <span class="pg-kind-badge local">local (private)</span></div><div style="color:#94a3b8">never synced • ${escapeHtml(JSON.stringify(v))}</div></div>`
    );
  }
  return cards.length > 0
    ? `<div class="pg-schema-grid">${cards.join("")}</div>`
    : `<div style="color:#94a3b8">No state variables declared.</div>`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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
  let inspectorCollapsed = false;

  let network = new PlaygroundNetwork();
  let mountedClients: SandboxedClient[] = [];
  let rebuildSeq = 0;
  let packetLogs: PacketLogEntry[] = [];
  let lastResult: TimedCompileResult | undefined;

  root.innerHTML = `
    <div class="pg-shell">
      <header class="pg-topbar">
        <div class="pg-brand">
          <span class="pg-logo">Weave <span class="pg-logo-ext">.wv</span></span>
          <span class="pg-compile-pill" id="compile-pill">Ready</span>
        </div>

        <div class="pg-templates" id="template-bar"></div>

        <div class="pg-chaos">
          <label>
            Latency: <strong id="latency-label">0 ms</strong>
            <input type="range" id="latency-slider" min="0" max="2000" step="50" value="0" />
          </label>
          <label>
            <input type="checkbox" id="reorder-toggle" />
            Reorder
          </label>
          <button class="pg-btn" id="toggle-charlie">+ Charlie</button>
          <button class="pg-btn" id="reset-btn">Reset state</button>
          <button class="pg-btn" id="share-btn">Share link</button>
          <button class="pg-btn" id="standalone-btn">Real tab ↗</button>
        </div>
      </header>

      <main class="pg-main">
        <section class="pg-editor-pane">
          <div class="pg-pane-header">
            <span>Weave Source (.wv)</span>
            <span id="editor-meta"></span>
          </div>
          <div class="pg-editor-wrap">
            <div class="pg-gutter" id="editor-gutter"></div>
            <textarea class="pg-textarea" id="code-editor" spellcheck="false"></textarea>
          </div>
          <div class="pg-diag-banner" id="diag-banner"></div>
        </section>

        <section class="pg-clients-pane">
          <div class="pg-pane-header">
            <span>Live Synced Clients (VirtualNetwork)</span>
            <span>Click "Online" on any client to toggle Airplane Mode</span>
          </div>
          <div class="pg-clients-grid" id="clients-grid"></div>
        </section>
      </main>

      <footer class="pg-inspector" id="inspector">
        <div class="pg-inspector-bar">
          <div class="pg-tabs">
            <button class="pg-tab is-active" data-tab="deltas">Network Deltas (<span id="pkt-count">0</span>)</button>
            <button class="pg-tab" data-tab="schema">Inferred CRDT Schema</button>
            <button class="pg-tab" data-tab="js">Generated JS &amp; Diagnostics</button>
          </div>
          <div class="pg-chaos">
            <label id="presence-filter-wrap">
              <input type="checkbox" id="hide-presence" checked />
              Hide PRESENCE
            </label>
            <button class="pg-btn" id="clear-logs">Clear</button>
            <button class="pg-btn" id="toggle-inspector">▾</button>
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
  const editorMeta = document.getElementById("editor-meta")!;
  const diagBanner = document.getElementById("diag-banner")!;
  const clientsGrid = document.getElementById("clients-grid")!;
  const inspector = document.getElementById("inspector")!;
  const inspectorBody = document.getElementById("inspector-body")!;
  const pktCountEl = document.getElementById("pkt-count")!;
  const hidePresenceEl = document.getElementById("hide-presence") as HTMLInputElement;
  const presenceFilterWrap = document.getElementById("presence-filter-wrap")!;
  const clearLogsBtn = document.getElementById("clear-logs")!;
  const toggleInspectorBtn = document.getElementById("toggle-inspector")!;

  const updateGutter = () => {
    const lineCount = editor.value.split("\n").length;
    gutter.innerHTML = Array.from({ length: lineCount }, (_, i) => String(i + 1)).join("<br/>");
    editorMeta.textContent = `${lineCount} lines`;
  };

  const renderTemplates = () => {
    templateBar.innerHTML = TEMPLATES.map(
      (tpl) =>
        `<button class="pg-btn ${tpl.id === activeTemplateId ? "is-active" : ""}" data-tpl="${tpl.id}" title="${escapeHtml(tpl.description)}">${escapeHtml(tpl.label)}</button>`
    ).join("");
    templateBar.querySelectorAll<HTMLButtonElement>("[data-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tpl = TEMPLATES.find((t) => t.id === btn.dataset.tpl);
        if (!tpl) return;
        activeTemplateId = tpl.id;
        currentSource = tpl.source;
        editor.value = currentSource;
        updateGutter();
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
        inspectorBody.innerHTML = `<div style="color:#94a3b8">Interact with Alice or Bob (or toggle Airplane Mode off and on) to watch live CRDT delta packets here.</div>`;
        return;
      }
      inspectorBody.innerHTML = visibleLogs
        .slice(-80)
        .reverse()
        .map(
          (p) => `
          <div class="pg-packet-row">
            <span style="color:#64748b">${p.timestamp}</span>
            <span><strong>${escapeHtml(p.from)}</strong> → <strong>${escapeHtml(p.to)}</strong></span>
            <span><span class="pg-pkt-tag ${p.type}">${p.type}</span></span>
            <span>${escapeHtml(p.summary)}${p.delayMs > 0 ? ` <span style="color:#f59e0b">(+${p.delayMs} ms)</span>` : ""}</span>
            <span style="text-align:right;color:#94a3b8">${p.bytes} B</span>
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
  };

  const showRuntimeError = (message: string) => {
    compilePill.className = "pg-compile-pill has-error";
    compilePill.textContent = "✕ Runtime error";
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
    network.onPacketLog((entry) => {
      packetLogs.push(entry);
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

    compilePill.className = "pg-compile-pill";
    if (!result.compileResult.ok) {
      compilePill.classList.add("has-error");
      compilePill.textContent = `✕ ${errors.length || 1} error${errors.length === 1 ? "" : "s"}`;
    } else if (warnings.length > 0) {
      compilePill.classList.add("has-warn");
      compilePill.textContent = `⚠ Compiled in ${result.compileMs} ms (${warnings.length} warn)`;
    } else {
      compilePill.textContent = `✓ Compiled in ${result.compileMs} ms`;
    }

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
      clientsGrid.innerHTML = `
        <div style="padding:24px;color:#fca5a5;font-family:var(--mono);font-size:0.86rem;line-height:1.5">
          <div style="font-weight:700;margin-bottom:8px;color:#ffffff">Compilation blocked by Weave static analyzer</div>
          Fix the diagnostics in the editor to resume live synchronization.
        </div>`;
      renderInspector();
      return;
    }

    const activeClients = ALL_CLIENTS.slice(0, clientCount);
    for (const [index, spec] of activeClients.entries()) {
      const frame = document.createElement("div");
      frame.className = "pg-client-frame";

      const bar = document.createElement("div");
      bar.className = "pg-client-bar";

      const idEl = document.createElement("div");
      idEl.className = "pg-client-id";
      idEl.innerHTML = `<span class="pg-avatar-dot" style="background:${spec.color}"></span><span>${spec.name}</span>`;

      const offlineBtn = document.createElement("button");
      offlineBtn.className = "pg-offline-btn";
      offlineBtn.textContent = "● Online";

      bar.append(idEl, offlineBtn);

      const mountEl = document.createElement("div");
      mountEl.className = "pg-client-mount";

      frame.append(bar, mountEl);
      clientsGrid.appendChild(frame);

      const client = mountSandbox(mountEl, {
        code: result.compileResult.code,
        room: result.room,
        nodeId: spec.id,
        userName: spec.name,
        userColor: spec.color,
        // Restored into the first client, which then syncs the others
        state: index === 0 ? previousSnapshot : null,
        transport: network.createTransport(spec.id),
        onError: showRuntimeError
      });

      let online = true;
      const setOnline = (nextOnline: boolean) => {
        online = nextOnline;
        network.setOnline(spec.id, online);
        client.setOnline(online);
        frame.classList.toggle("is-offline", !online);
        offlineBtn.classList.toggle("is-offline", !online);
        offlineBtn.textContent = online ? "● Online" : "✈ Airplane Mode (offline)";
      };

      offlineBtn.addEventListener("click", () => setOnline(!online));

      mountedClients.push(client);
    }

    renderInspector();
  };

  // --- UI event wiring ---
  editor.value = currentSource;
  updateGutter();

  editor.addEventListener("scroll", () => {
    gutter.scrollTop = editor.scrollTop;
  });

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
    updateGutter();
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
    toggleCharlieBtn.textContent = clientCount === 3 ? "− Charlie" : "+ Charlie";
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
    shareBtn.textContent = "✓ Link copied";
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

  document.querySelectorAll<HTMLButtonElement>(".pg-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeTab = tab.dataset.tab as typeof activeTab;
      document.querySelectorAll(".pg-tab").forEach((t) => t.classList.remove("is-active"));
      tab.classList.add("is-active");
      if (inspectorCollapsed) {
        inspectorCollapsed = false;
        inspector.classList.remove("is-collapsed");
        toggleInspectorBtn.textContent = "▾";
      }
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

  toggleInspectorBtn.addEventListener("click", () => {
    inspectorCollapsed = !inspectorCollapsed;
    inspector.classList.toggle("is-collapsed", inspectorCollapsed);
    toggleInspectorBtn.textContent = inspectorCollapsed ? "▴" : "▾";
  });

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
