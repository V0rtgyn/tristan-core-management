import { api } from "../assets/api.js";
import {
  h, clear, icon, badge, toast, fmtInt, label, errorBox,
  debounce,
} from "../assets/ui.js";

const HOP_META = {
  customer: { icon: "customer", text: "Pelanggan" },
  port: { icon: "node", text: "Port" },
  core: { icon: "cable", text: "Core" },
  splice: { icon: "splice", text: "Splice" },
  splitter: { icon: "trace", text: "Splitter" },
  patch: { icon: "splice", text: "Patch" },
  pon: { icon: "backbone", text: "PON" },
  none: { icon: "trace", text: "Titik" },
};

const TRACE_STATUS = { ok: "OK", warn: "Warn", incomplete: "Belum lengkap" };

function fmtDb(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `${v.toFixed(2)} dB` : "—";
}

function fmtLen(m) {
  const v = Number(m);
  if (!Number.isFinite(v)) return "—";
  return v >= 1000 ? `${(v / 1000).toFixed(2)} km` : `${fmtInt(v)} m`;
}

function errText(e) {
  let msg = e?.message || "Terjadi kesalahan";
  const d = e?.details;
  if (d && typeof d === "object" && !Array.isArray(d)) {
    const parts = Object.entries(d).map(([k, v]) => `${k}: ${v}`);
    if (parts.length) msg += ` (${parts.join(", ")})`;
  }
  return msg;
}

function statusBadge(status) {
  return badge(status, TRACE_STATUS[status] || label(status));
}

function a(href, text) {
  return h("a", { href }, text);
}

export default async function render(el, params, hit) {
  const query = hit?.query || {};

  // ── State ───────────────────────────────────────────────────────────────
  let mode = "customer";
  let customers = [];
  let ports = [];
  let cables = [];
  let busy = false;

  // ── Header ──────────────────────────────────────────────────────────────
  const head = h("div", { class: "page-head" },
    h("div", {},
      h("h1", {}, "Trace Core"),
      h("p", {}, "Telusuri jalur fiber dari pelanggan, port, atau core sampai port PON OLT lengkap dengan redaman per hop."),
    ),
  );

  // ── Start card ──────────────────────────────────────────────────────────
  const tabs = h("div", { class: "tabs", role: "tablist" });
  const TAB_LIST = [
    { id: "customer", text: "Pelanggan" },
    { id: "port", text: "Port" },
    { id: "core", text: "Core" },
  ];
  const tabButtons = {};
  for (const t of TAB_LIST) {
    const b = h("button", {
      class: "tab", type: "button", role: "tab",
      onclick: () => setMode(t.id),
    }, t.text);
    tabButtons[t.id] = b;
    tabs.append(b);
  }

  const customerPanel = h("div", { class: "trace-panel stack" });
  const portPanel = h("div", { class: "trace-panel stack", hidden: true });
  const corePanel = h("div", { class: "trace-panel stack", hidden: true });
  const panels = { customer: customerPanel, port: portPanel, core: corePanel };

  // Customer panel
  const custSearch = h("input", {
    type: "search", placeholder: "Cari kode, nama, atau telepon pelanggan…",
    "aria-label": "Cari pelanggan",
  });
  const custSel = h("select", { "aria-label": "Pilih pelanggan" });
  const custNote = h("div", { class: "tiny" }, "Memuat pelanggan…");
  customerPanel.append(
    h("div", { class: "field" }, h("label", {}, "Cari pelanggan"), custSearch),
    h("div", { class: "field" }, h("label", {}, "Pelanggan"), custSel),
    custNote,
  );

  // Port panel
  const portSel = h("select", { "aria-label": "Pilih port" });
  const portNote = h("div", { class: "tiny" }, "Memuat port…");
  portPanel.append(
    h("div", { class: "field" }, h("label", {}, "Port ODP / ODF / PON"), portSel),
    portNote,
  );

  // Core panel
  const cableSel = h("select", { "aria-label": "Pilih kabel" });
  const coreSel = h("select", { "aria-label": "Pilih core", disabled: true });
  const sideSel = h("select", { "aria-label": "Pilih sisi core" });
  const coreNote = h("div", { class: "tiny" }, "Pilih kabel untuk memuat core.");
  corePanel.append(
    h("div", { class: "field" }, h("label", {}, "Kabel"), cableSel),
    h("div", { class: "form-grid" },
      h("div", { class: "field" }, h("label", {}, "Core"), coreSel),
      h("div", { class: "field" }, h("label", {}, "Sisi"), sideSel),
    ),
    coreNote,
  );

  const telusuriBtn = h("button", { class: "btn primary", type: "button" }, "Telusuri");
  telusuriBtn.addEventListener("click", () => {
    const p = currentParams();
    if (p) run(p);
  });

  const startCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Mulai dari")),
    tabs,
    customerPanel, portPanel, corePanel,
    h("div", { class: "trace-start-actions" },
      telusuriBtn,
      h("span", { class: "tiny" }, "Penelusuran berjalan ke hulu sampai port PON OLT."),
    ),
  );

  const result = h("div", { class: "trace-result" });
  result.append(h("div", { class: "card" },
    h("div", { class: "empty" }, "Pilih sumber penelusuran lalu tekan Telusuri.")));

  el.replaceChildren(head, startCard, result);

  // ── Mode switching ──────────────────────────────────────────────────────
  function setMode(m) {
    mode = m;
    for (const [id, btn] of Object.entries(tabButtons)) {
      btn.classList.toggle("active", id === m);
      btn.setAttribute("aria-selected", id === m ? "true" : "false");
    }
    for (const [id, panel] of Object.entries(panels)) panel.hidden = id !== m;
  }
  setMode("customer");

  // ── Reference data ──────────────────────────────────────────────────────
  function fillCustomers(filter = "") {
    const prev = custSel.value;
    clear(custSel);
    custSel.append(h("option", { value: "" }, "— Pilih pelanggan —"));
    const f = filter.trim().toLowerCase();
    const list = f
      ? customers.filter((c) =>
        `${c.code} ${c.name} ${c.phone || ""} ${c.address || ""}`.toLowerCase().includes(f))
      : customers;
    for (const c of list.slice(0, 500)) {
      custSel.append(h("option", { value: String(c.id) }, `${c.code} — ${c.name}${c.status ? ` · ${label(c.status)}` : ""}`));
    }
    if (prev && list.some((c) => String(c.id) === prev)) custSel.value = prev;
    custNote.textContent = list.length
      ? `${fmtInt(list.length)} pelanggan${f ? " cocok" : ""}`
      : "Tidak ada pelanggan yang cocok.";
  }

  custSearch.addEventListener("input", debounce(() => fillCustomers(custSearch.value), 160));

  function portLabel(p) {
    const place = p.node_code || p.device_name || "";
    const name = String(p.name || "");
    const text = place && !name.startsWith(place) ? `${place}/${name}` : name;
    return `${text} · ${label(p.status)}`;
  }

  function fillPorts() {
    clear(portSel);
    portSel.append(h("option", { value: "" }, "— Pilih port —"));
    for (const p of ports) {
      portSel.append(h("option", { value: String(p.id) }, portLabel(p)));
    }
    portNote.textContent = ports.length
      ? `${fmtInt(ports.length)} port (ODP, ODF, PON).`
      : "Belum ada port.";
  }

  function cableLabel(c) {
    const from = c.from_code || "?";
    const to = c.to_code || "?";
    return `${c.code} — ${from} → ${to}`;
  }

  function cableById(id) {
    return cables.find((c) => String(c.id) === String(id));
  }

  function updateSides() {
    const cab = cableById(cableSel.value);
    const prev = sideSel.value || "a";
    clear(sideSel);
    sideSel.append(h("option", { value: "a" }, `a — ${cab?.from_code || "sisi A"}`));
    sideSel.append(h("option", { value: "b" }, `b — ${cab?.to_code || "sisi B"}`));
    sideSel.value = prev === "b" ? "b" : "a";
  }

  function fillCables() {
    clear(cableSel);
    cableSel.append(h("option", { value: "" }, "— Pilih kabel —"));
    for (const c of cables) {
      cableSel.append(h("option", { value: String(c.id) }, cableLabel(c)));
    }
    updateSides();
  }

  async function loadCores(cableId) {
    clear(coreSel);
    if (!cableId) {
      coreSel.disabled = true;
      coreSel.append(h("option", { value: "" }, "— Pilih kabel dulu —"));
      coreNote.textContent = "Pilih kabel untuk memuat core.";
      return;
    }
    coreSel.disabled = true;
    coreSel.append(h("option", { value: "" }, "Memuat core…"));
    try {
      const data = await api.get("/api/cores", { cable_id: cableId, limit: 500 });
      const items = data.items || [];
      clear(coreSel);
      coreSel.append(h("option", { value: "" }, "— Pilih core —"));
      for (const c of items) {
        coreSel.append(h("option", { value: String(c.id) },
          `Core ${c.number} · ${c.color} · ${label(c.status)}`));
      }
      coreSel.disabled = false;
      coreNote.textContent = items.length
        ? `${fmtInt(items.length)} core pada kabel ini.`
        : "Kabel ini belum punya core.";
    } catch (e) {
      clear(coreSel);
      coreSel.append(h("option", { value: "" }, "Gagal memuat core"));
      coreNote.textContent = errText(e);
    }
  }

  cableSel.addEventListener("change", () => {
    updateSides();
    loadCores(cableSel.value);
  });

  function currentParams() {
    if (mode === "customer") {
      if (!custSel.value) { toast("Pilih pelanggan terlebih dahulu.", "err"); return null; }
      return { customer_id: custSel.value };
    }
    if (mode === "port") {
      if (!portSel.value) { toast("Pilih port terlebih dahulu.", "err"); return null; }
      return { port_id: portSel.value };
    }
    if (!cableSel.value || !coreSel.value) {
      toast("Pilih kabel dan core terlebih dahulu.", "err");
      return null;
    }
    return { core_id: coreSel.value, core_side: sideSel.value || "a" };
  }

  // ── Run trace ───────────────────────────────────────────────────────────
  async function run(traceParams) {
    if (busy) return;
    busy = true;
    telusuriBtn.disabled = true;
    clear(result);
    result.append(h("div", { class: "card" },
      h("div", { class: "loading" }, "Menelusuri jalur…")));
    try {
      const data = await api.get("/api/trace", traceParams);
      renderResult(data || {}, traceParams);
    } catch (e) {
      clear(result);
      result.append(h("div", { class: "card" }, errorBox(errText(e))));
    } finally {
      busy = false;
      telusuriBtn.disabled = false;
    }
  }

  function hopDetailText(hop, isStart) {
    if (isStart) return "Titik awal penelusuran";
    const parts = [];
    if (hop.type === "core") {
      if (hop.from_node_code || hop.to_node_code) {
        parts.push(`${hop.from_node_code || "?"} → ${hop.to_node_code || "?"}`);
      }
      if (hop.detail) parts.push(hop.detail);
      else if (hop.length_m != null) parts.push(`${fmtInt(hop.length_m)} m`);
    } else {
      if (hop.node_code) parts.push(`Node ${hop.node_code}`);
      if (hop.device_name) parts.push(hop.device_name);
      if (hop.output_number != null) parts.push(`Output ${hop.output_number}`);
      if (hop.detail) parts.push(hop.detail);
    }
    return parts.join(" · ");
  }

  function hopTitle(hop, isStart, startInfo) {
    if (isStart) {
      const text = hop.label || "Titik awal";
      if (startInfo?.type === "customer" && startInfo?.id) {
        const code = String(text).split("—")[0].trim();
        return a(`#/customers?q=${encodeURIComponent(code)}`, text);
      }
      return text;
    }
    const text = hop.label || hop.type || "Hop";
    switch (hop.type) {
      case "port":
        return hop.node_id ? a(`#/nodes/${hop.node_id}`, text) : text;
      case "core":
        return hop.cable_id ? a(`#/cables/${hop.cable_id}`, text) : text;
      case "splice":
      case "splitter":
        return hop.node_id ? a(`#/nodes/${hop.node_id}`, text) : text;
      default:
        return text;
    }
  }

  function hopRow(hop, isStart, startInfo) {
    const type = isStart ? "customer" : (HOP_META[hop.type] ? hop.type : "none");
    const meta = HOP_META[type] || HOP_META.none;
    return h("div", { class: `hop trace-hop ${type}` },
      h("div", { class: "dot" }, icon(meta.icon)),
      h("div", { class: "body" },
        h("strong", {},
          hopTitle(hop, isStart, startInfo),
          h("span", { class: "trace-type" }, meta.text),
        ),
        h("div", { class: "tiny trace-hop-detail" }, hopDetailText(hop, isStart)),
      ),
      h("div", { class: "loss" }, isStart || hop.loss_db == null ? "—" : fmtDb(hop.loss_db)),
    );
  }

  function renderResult(data, traceParams) {
    const hops = Array.isArray(data.hops) ? data.hops : [];
    const startInfo = data.start || {};
    const total = Number(data.total_loss_db) || 0;
    const length = Number(data.fiber_length_m) || 0;
    const status = data.status || "incomplete";
    const terminated = data.terminated_at || null;
    const warnings = Array.isArray(data.warnings) ? data.warnings : [];
    const startLabel = startInfo.label
      || (traceParams.customer_id ? `Pelanggan #${traceParams.customer_id}`
        : traceParams.port_id ? `Port #${traceParams.port_id}`
          : `Core #${traceParams.core_id}`);

    const bad = status === "warn" || total > 28;
    const firstCable = hops.find((x) => x.type === "core" && x.cable_id);

    clear(result);
    const wrap = h("div", { class: "stack" });

    // Head + actions
    const actions = h("div", { class: "row trace-actions" });
    const copyBtn = h("button", { class: "btn sm ghost", type: "button" },
      icon("report"), "Salin ringkasan");
    copyBtn.addEventListener("click", async () => {
      const text = [
        `Trace ${startLabel}`,
        `Status: ${TRACE_STATUS[status] || status}`,
        `Total redaman: ${fmtDb(total)}`,
        `Panjang fiber: ${fmtLen(length)}`,
        `Jumlah hop: ${hops.length}`,
        `Berhenti di: ${terminated?.label || "belum berakhir"}`,
      ].join("\n");
      try {
        if (!navigator.clipboard) throw new Error("clipboard tidak tersedia");
        await navigator.clipboard.writeText(text);
        toast("Ringkasan disalin.", "ok");
      } catch {
        toast("Gagal menyalin ringkasan.", "err");
      }
    });
    actions.append(copyBtn);

    if (traceParams.customer_id) {
      const code = String(startLabel).split("—")[0].trim();
      actions.append(a(`#/customers?q=${encodeURIComponent(code)}`, "Buka pelanggan"));
    }
    if (firstCable) {
      actions.append(h("a", { class: "btn sm ghost", href: `#/reports?cable_id=${firstCable.cable_id}` },
        icon("external"), "Buka dampak"));
    }

    const summary = h("div", { class: "card trace-summary" },
      h("div", { class: "spread" },
        h("div", {},
          h("div", { class: "label tiny" }, "Hasil penelusuran"),
          h("h3", {}, startLabel),
        ),
        actions,
      ),
      h("div", { class: "grid cols-4 trace-stats" },
        h("div", { class: "stat trace-loss" },
          h("div", { class: "label" }, "Total redaman"),
          h("div", { class: `value ${bad ? "bad" : "good"}` }, fmtDb(total)),
          h("div", { class: "hint" }, bad ? "Melebihi ambang GPON 28 dB" : "Ambang GPON kelas B+ 28 dB"),
        ),
        h("div", { class: "stat" },
          h("div", { class: "label" }, "Panjang fiber"),
          h("div", { class: "value" }, fmtLen(length)),
          h("div", { class: "hint" }, `${fmtInt(length)} meter`),
        ),
        h("div", { class: "stat" },
          h("div", { class: "label" }, "Jumlah hop"),
          h("div", { class: "value" }, fmtInt(hops.length)),
          h("div", { class: "hint" }, "termasuk port, splice, splitter"),
        ),
        h("div", { class: "stat" },
          h("div", { class: "label" }, "Status jalur"),
          h("div", { class: "value trace-status" }, statusBadge(status)),
          h("div", { class: "hint" }, "ok · warn · belum lengkap"),
        ),
      ),
      h("div", { class: "trace-end" },
        h("span", { class: "tiny" }, "Berhenti di"),
        terminated
          ? h("strong", {}, terminated.label || terminated.type || "Terminasi")
          : h("strong", { class: "muted" }, "Belum mencapai port PON"),
        terminated?.port_id
          ? h("span", { class: "chip" }, `Port #${terminated.port_id}`)
          : null,
      ),
    );
    wrap.append(summary);

    if (status === "incomplete") {
      const list = warnings.length
        ? h("ul", { class: "trace-warn-list" }, warnings.map((w) => h("li", {}, w)))
        : h("p", {}, "Jalur berhenti sebelum mencapai port PON OLT.");
      wrap.append(h("div", { class: "trace-alert danger" },
        h("strong", {}, "Jalur belum lengkap"),
        h("p", {}, "Trace tidak berakhir di port PON. Periksa splice, patch, atau terminasi berikut."),
        list,
      ));
    } else if (bad) {
      wrap.append(h("div", { class: "trace-alert warn" },
        h("strong", {}, "Redaman tinggi"),
        h("p", {}, `Total redaman ${fmtDb(total)} melebihi ambang 28 dB. Periksa kualitas splice, konektor, dan splitter.`),
        warnings.length
          ? h("ul", { class: "trace-warn-list" }, warnings.map((w) => h("li", {}, w)))
          : null,
      ));
    }

    const path = h("div", { class: "path" });
    path.append(hopRow({ type: "customer", label: startLabel }, true, startInfo));
    for (const hop of hops) path.append(hopRow(hop, false, startInfo));

    wrap.append(h("div", { class: "card" },
      h("div", { class: "card-head" },
        h("h3", {}, "Timeline hop"),
        h("span", { class: "chip" }, `${fmtInt(hops.length)} hop`),
      ),
      path,
    ));

    result.append(wrap);
  }

  // ── Load reference data ─────────────────────────────────────────────────
  const loadCustomers = api.get("/api/customers", { limit: 500 })
    .then((d) => { customers = d.items || []; fillCustomers(); })
    .catch((e) => { custNote.textContent = `Gagal memuat pelanggan: ${errText(e)}`; });

  const loadPorts = api.get("/api/ports", { limit: 500 })
    .then((d) => { ports = d.items || []; fillPorts(); })
    .catch((e) => { portNote.textContent = `Gagal memuat port: ${errText(e)}`; });

  const loadCables = api.get("/api/cables", { limit: 500 })
    .then((d) => { cables = d.items || []; fillCables(); })
    .catch((e) => { coreNote.textContent = `Gagal memuat kabel: ${errText(e)}`; });

  await Promise.all([loadCustomers, loadPorts, loadCables]);

  // ── Auto-run from URL query ─────────────────────────────────────────────
  if (query.customer_id) {
    setMode("customer");
    custSel.value = String(query.customer_id);
    if (!custSel.value) {
      custSel.append(h("option", { value: String(query.customer_id) }, `Pelanggan #${query.customer_id}`));
      custSel.value = String(query.customer_id);
    }
    run({ customer_id: query.customer_id });
  } else if (query.port_id) {
    setMode("port");
    portSel.value = String(query.port_id);
    if (!portSel.value) {
      portSel.append(h("option", { value: String(query.port_id) }, `Port #${query.port_id}`));
      portSel.value = String(query.port_id);
    }
    run({ port_id: query.port_id });
  } else if (query.core_id) {
    setMode("core");
    // Coba sinkronkan pilihan kabel/core tanpa menggagalkan trace.
    try {
      const r = await api.get("/api/cores", { limit: 500 });
      const core = (r.items || []).find((c) => String(c.id) === String(query.core_id));
      if (core) {
        cableSel.value = String(core.cable_id);
        updateSides();
        await loadCores(core.cable_id);
        coreSel.value = String(core.id);
        sideSel.value = query.core_side === "b" ? "b" : "a";
      }
    } catch { /* tetap jalankan trace */ }
    run({ core_id: query.core_id, core_side: query.core_side === "b" ? "b" : "a" });
  }
}

