import { api } from "../assets/api.js";
import {
  h, clear, icon, label, table, modal, confirmDialog, toast, errorBox,
  colorDot, fmtDT, fmtInt, selectEl, field,
} from "../assets/ui.js";
import { can, state as session } from "../assets/store.js";

const SPLICE_NODE_KINDS = ["closure", "odc", "odp"];
const SPLICE_TYPES = [
  { value: "fusion", label: "Fusion" },
  { value: "mechanical", label: "Mechanical" },
  { value: "connector", label: "Connector" },
];

const CORE_COLORS = {
  blue: "#3b82f6", orange: "#f97316", green: "#22c55e", brown: "#92400e",
  slate: "#94a3b8", gray: "#94a3b8", grey: "#94a3b8", white: "#e2e8f0",
  red: "#ef4444", black: "#0f172a", yellow: "#eab308", violet: "#8b5cf6",
  rose: "#f472b6", aqua: "#06b6d4", turquoise: "#14b8a6",
};

function colorHex(name) {
  if (!name) return "#64748b";
  if (/^#/.test(String(name))) return name;
  const meta = session.meta?.colors;
  if (Array.isArray(meta)) {
    const found = meta.find((c) =>
      c && (c.name === name || c.color === name || c.key === name ||
        String(c.label || "").toLowerCase() === String(name).toLowerCase()));
    if (found) return found.hex || found.value || found.css || found.color_hex || "#64748b";
  } else if (meta && typeof meta === "object") {
    const v = meta[name];
    if (typeof v === "string") return v;
    if (v && typeof v === "object") return v.hex || v.value || "#64748b";
  }
  return CORE_COLORS[String(name).toLowerCase()] || "#64748b";
}

function spliceTypeLabel(v) {
  if (!v) return "—";
  const found = SPLICE_TYPES.find((t) => t.value === v);
  return found ? found.label : label(v);
}

function fmtLoss(v) {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return Number.isFinite(n) ? `${n.toFixed(2)} dB` : "—";
}

function fieldFull(labelText, input, help) {
  const f = field(labelText, input, help);
  f.classList.add("full");
  return f;
}

export default async function render(el, _params, hit) {
  const view = {
    tab: hit?.query?.tab === "patch" ? "patch" : "splice",
    nodes: [],
    cables: [],
    splices: [],
    patches: null,
    patchLoading: false,
    patchError: null,
    nodeFilter: "",
    q: "",
    errorSplices: null,
  };

  clear(el);
  el.append(h("div", { class: "loading" }, "Memuat splice & patch…"));

  const [nRes, cRes, sRes] = await Promise.allSettled([
    api.get("/api/nodes", { limit: 500 }),
    api.get("/api/cables", { limit: 500 }),
    api.get("/api/splices", { limit: 500 }),
  ]);
  if (nRes.status === "fulfilled") view.nodes = nRes.value.items || [];
  if (cRes.status === "fulfilled") view.cables = cRes.value.items || [];
  if (sRes.status === "fulfilled") view.splices = sRes.value.items || [];
  else view.errorSplices = sRes.reason?.message || "Gagal memuat splice";

  const nodeById = new Map(view.nodes.map((n) => [String(n.id), n]));
  const spliceNodes = view.nodes
    .filter((n) => SPLICE_NODE_KINDS.includes(n.kind))
    .sort((a, b) => String(a.code || "").localeCompare(String(b.code || "")));

  const root = h("div", { class: "sp-page" });
  el.replaceChildren(root);

  function nodeCodeOf(splice) {
    return splice.node_code || nodeById.get(String(splice.node_id))?.code || `#${splice.node_id}`;
  }

  function coreCell(row, side) {
    const core = row[`core_${side}`] || {};
    const coreId = row[`core_${side}_id`];
    const sideVal = row[`core_${side}_side`];
    const number = core.number ?? row[`core_${side}_number`];
    const cable = core.cable_code ?? row[`core_${side}_cable`];
    const color = core.color;
    return h("div", { class: "sp-cell" },
      h("span", { class: "sp-core" },
        color ? colorDot(color, colorHex(color)) : null,
        number != null ? `#${number}` : coreId != null ? `#${coreId}` : "—",
        sideVal ? h("span", { class: "sp-side" }, String(sideVal).toUpperCase()) : null,
      ),
      h("span", { class: "tiny" }, cable || "—"),
    );
  }

  function filteredSplices() {
    const q = view.q.trim().toLowerCase();
    return view.splices.filter((s) => {
      if (view.nodeFilter && String(s.node_id) !== String(view.nodeFilter)) return false;
      if (!q) return true;
      const hay = [
        nodeCodeOf(s), s.tray, s.slot, s.technician, s.splice_type,
        s.core_a?.cable_code, s.core_b?.cable_code,
        s.core_a?.color, s.core_b?.color,
        s.core_a?.number != null ? `#${s.core_a.number}` : "",
        s.core_b?.number != null ? `#${s.core_b.number}` : "",
      ].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  async function loadSplices() {
    try {
      const data = await api.get("/api/splices", { limit: 500 });
      view.splices = data.items || [];
      view.errorSplices = null;
    } catch (e) {
      view.errorSplices = e.message || "Gagal memuat splice";
    }
  }

  async function loadPatches(force = false) {
    if (view.patchLoading) return;
    if (!force && view.patches) return;
    view.patchLoading = true;
    view.patchError = null;
    if (view.tab === "patch") renderPage();
    try {
      const data = await api.get("/api/patches", { limit: 500 });
      view.patches = data.items || [];
    } catch (e) {
      view.patchError = e.message || "Gagal memuat patch";
      view.patches = [];
    } finally {
      view.patchLoading = false;
      if (view.tab === "patch") renderPage();
    }
  }

  function renderPage() {
    const isSplice = view.tab === "splice";
    const allowed = isSplice ? can("field") : can("noc");
    const head = h("div", { class: "page-head" },
      h("div", {},
        h("h1", {}, "Splice & Patch"),
        h("p", {}, "Sambungan core di closure/ODC/ODP dan patch cord antar port ODF."),
      ),
      h("div", { class: "actions" },
        allowed
          ? h("button", {
              class: "btn primary", type: "button",
              onclick: () => (isSplice ? openSpliceCreate() : openPatchCreate()),
            }, icon("plus"), isSplice ? "Splice baru" : "Patch baru")
          : null,
      ),
    );
    const tabs = h("div", { class: "tabs", role: "tablist" },
      tabBtn("Splice", "splice"),
      tabBtn("Patch", "patch"),
    );
    const body = isSplice ? buildSpliceTab() : buildPatchTab();
    root.replaceChildren(head, h("div", { class: "card pad-0" }, tabs, body));
  }

  function tabBtn(text, key) {
    return h("button", {
      class: `tab ${view.tab === key ? "active" : ""}`,
      type: "button",
      role: "tab",
      "aria-selected": view.tab === key ? "true" : "false",
      onclick: () => {
        if (view.tab === key) return;
        view.tab = key;
        renderPage();
        if (key === "patch") loadPatches();
      },
    }, text);
  }

  /* ── Tab Splice ───────────────────────────────────────────────────────── */
  function buildSpliceTab() {
    const nodeSel = selectEl([
      { value: "", label: "Semua node" },
      ...spliceNodes.map((n) => ({ value: n.id, label: `${n.code} · ${label(n.kind)}` })),
    ], view.nodeFilter, { class: "sp-select", "aria-label": "Filter node splice" });

    const search = h("input", {
      type: "search", class: "sp-search", placeholder: "Cari tray, teknisi, kabel…",
      value: view.q, "aria-label": "Cari splice",
    });

    const count = h("span", { class: "chip" });
    const summary = h("div", { class: "sp-summary" });
    const tableHost = h("div", {});

    function updateBody() {
      const rows = filteredSplices();
      count.textContent = `${fmtInt(rows.length)} splice`;
      clear(summary);
      const groups = new Map();
      for (const s of rows) {
        const code = nodeCodeOf(s);
        groups.set(code, (groups.get(code) || 0) + 1);
      }
      for (const [code, total] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        summary.append(h("span", { class: "chip" }, `${code} · ${fmtInt(total)}`));
      }
      summary.hidden = groups.size === 0;
      if (view.errorSplices) {
        tableHost.replaceChildren(h("div", { style: { padding: "16px" } }, errorBox(view.errorSplices)));
        return;
      }
      tableHost.replaceChildren(buildSpliceTable(rows));
    }

    nodeSel.addEventListener("change", () => { view.nodeFilter = nodeSel.value; updateBody(); });
    search.addEventListener("input", () => { view.q = search.value; updateBody(); });

    const toolbar = h("div", { class: "sp-toolbar" },
      nodeSel,
      search,
      h("span", { class: "spacer" }),
      count,
      h("button", {
        class: "btn sm ghost", type: "button", title: "Muat ulang",
        onclick: async () => { await loadSplices(); renderPage(); },
      }, icon("refresh"), "Muat ulang"),
    );

    const wrap = h("div", {}, toolbar, summary, tableHost);
    updateBody();
    return wrap;
  }

  function buildSpliceTable(rows) {
    const columns = [
      { label: "Node", render: (s) => {
        const node = nodeById.get(String(s.node_id));
        return h("div", { class: "sp-cell" },
          h("span", { class: "mono" }, nodeCodeOf(s)),
          node ? h("span", { class: "tiny" }, label(node.kind)) : null,
        );
      } },
      { label: "Tray/Slot", render: (s) => h("span", { class: "mono" }, `${s.tray ?? "—"} / ${s.slot ?? "—"}`) },
      { label: "Core A", render: (s) => coreCell(s, "a") },
      { label: "Core B", render: (s) => coreCell(s, "b") },
      { label: "Tipe", render: (s) => spliceTypeLabel(s.splice_type) },
      { label: "Loss", cls: "num", render: (s) => fmtLoss(s.loss_db) },
      { label: "Teknisi", render: (s) => s.technician || "—" },
      { label: "Dibuat", render: (s) => h("span", { class: "tiny" }, fmtDT(s.created_at)) },
    ];
    if (can("noc")) {
      columns.push({
        label: "", cls: "num", render: (s) => h("button", {
          class: "btn sm danger", type: "button", title: "Hapus splice",
          "aria-label": `Hapus splice ${nodeCodeOf(s)}`,
          onclick: () => deleteSplice(s),
        }, icon("trash")),
      });
    }
    return table({ columns, rows, empty: "Belum ada splice tercatat" });
  }

  async function deleteSplice(s) {
    const ok = await confirmDialog(
      `Hapus splice di ${nodeCodeOf(s)} (core A sisi ${String(s.core_a_side || "?").toUpperCase()} ↔ core B sisi ${String(s.core_b_side || "?").toUpperCase()})?`,
      { title: "Hapus splice" },
    );
    if (!ok) return;
    try {
      await api.del(`/api/splices/${s.id}`);
      toast("Splice dihapus", "ok");
      await loadSplices();
      renderPage();
    } catch (e) {
      toast(e.message || "Gagal menghapus splice", "err");
    }
  }

  /* ── Modal splice baru ────────────────────────────────────────────────── */
  async function openSpliceCreate() {
    if (!spliceNodes.length) {
      toast("Belum ada node closure/ODC/ODP", "err");
      return;
    }
    if (!view.cables.length) {
      try {
        const data = await api.get("/api/cables", { limit: 500 });
        view.cables = data.items || [];
      } catch (e) {
        toast(e.message || "Gagal memuat kabel", "err");
        return;
      }
    }

    const err = h("div", { class: "error-box sp-err", hidden: true });
    const showErr = (msg) => { err.textContent = msg; err.hidden = false; err.scrollIntoView?.({ block: "nearest" }); };

    const nodeSel = selectEl([
      { value: "", label: "— pilih node —" },
      ...spliceNodes.map((n) => ({ value: n.id, label: `${n.code} · ${label(n.kind)}` })),
    ], "", { name: "node_id" });

    const aCable = selectEl([{ value: "", label: "— pilih kabel —" }], "", { name: "cable_a" });
    const aCore = selectEl([{ value: "", label: "— pilih core —" }], "", { name: "core_a_id" });
    const aSide = selectEl([{ value: "a", label: "Sisi A" }, { value: "b", label: "Sisi B" }], "a", { name: "core_a_side" });
    const bCable = selectEl([{ value: "", label: "— pilih kabel —" }], "", { name: "cable_b" });
    const bCore = selectEl([{ value: "", label: "— pilih core —" }], "", { name: "core_b_id" });
    const bSide = selectEl([{ value: "a", label: "Sisi A" }, { value: "b", label: "Sisi B" }], "a", { name: "core_b_side" });
    aCable.disabled = true;
    bCable.disabled = true;
    aCore.disabled = true;
    bCore.disabled = true;

    const trayInput = h("input", { name: "tray", placeholder: "mis. Tray 1", maxlength: "40" });
    const slotInput = h("input", { name: "slot", placeholder: "mis. Slot 3", maxlength: "40" });
    const typeSel = selectEl(SPLICE_TYPES.map((t) => ({ value: t.value, label: t.label })), "fusion", { name: "splice_type" });
    const lossInput = h("input", { type: "number", step: "0.01", min: "0", max: "5", placeholder: "0.10", name: "loss_db" });
    const techInput = h("input", { name: "technician", placeholder: "Nama teknisi", maxlength: "80", value: session.user?.name || "" });
    const notesInput = h("textarea", { name: "notes", rows: "3", placeholder: "Catatan (opsional)" });

    function cablesAtNode(nodeId) {
      return view.cables.filter((c) =>
        String(c.from_node_id) === String(nodeId) || String(c.to_node_id) === String(nodeId));
    }

    function setCableOptions(sel, list) {
      sel.replaceChildren(
        h("option", { value: "" }, "— pilih kabel —"),
        ...list.map((c) => h("option", { value: c.id }, `${c.code || `#${c.id}`}${c.cable_type ? ` · ${label(c.cable_type)}` : ""}`)),
      );
      sel.value = "";
      sel.disabled = !list.length;
    }

    function resetCore(sel) {
      sel.replaceChildren(h("option", { value: "" }, "— pilih core —"));
      sel.disabled = true;
    }

    function refreshSides(cableSel, sideSel, nodeId) {
      const cable = view.cables.find((c) => String(c.id) === String(cableSel.value));
      const sides = [];
      if (cable) {
        if (String(cable.from_node_id) === String(nodeId)) sides.push("a");
        if (String(cable.to_node_id) === String(nodeId)) sides.push("b");
      }
      const prev = sideSel.value;
      if (!sides.length) {
        sideSel.replaceChildren(h("option", { value: "" }, "—"));
        sideSel.value = "";
        return;
      }
      sideSel.replaceChildren(...sides.map((s) =>
        h("option", { value: s }, `Sisi ${s.toUpperCase()} (${s === "a" ? "asal" : "tujuan"})`)));
      sideSel.value = sides.includes(prev) ? prev : sides[0];
    }

    async function loadCores(cableSel, coreSel) {
      const cableId = cableSel.value;
      if (!cableId) {
        resetCore(coreSel);
        return;
      }
      coreSel.disabled = true;
      coreSel.replaceChildren(h("option", { value: "" }, "Memuat core…"));
      try {
        const data = await api.get("/api/cores", { cable_id: cableId, limit: 500 });
        if (String(cableSel.value) !== String(cableId)) return;
        const cores = data.items || [];
        coreSel.replaceChildren(
          h("option", { value: "" }, cores.length ? "— pilih core —" : "Tidak ada core"),
          ...cores.map((c) => h("option", { value: c.id }, `#${c.number} · ${c.color || "?"}${c.status ? ` · ${label(c.status)}` : ""}`)),
        );
        coreSel.disabled = !cores.length;
      } catch (e) {
        if (String(cableSel.value) !== String(cableId)) return;
        resetCore(coreSel);
        showErr(e.message || "Gagal memuat core kabel");
      }
    }

    nodeSel.addEventListener("change", () => {
      const nodeId = nodeSel.value;
      const list = nodeId ? cablesAtNode(nodeId) : [];
      setCableOptions(aCable, list);
      setCableOptions(bCable, list);
      resetCore(aCore);
      resetCore(bCore);
      refreshSides(aCable, aSide, nodeId);
      refreshSides(bCable, bSide, nodeId);
    });
    aCable.addEventListener("change", () => {
      refreshSides(aCable, aSide, nodeSel.value);
      loadCores(aCable, aCore);
    });
    bCable.addEventListener("change", () => {
      refreshSides(bCable, bSide, nodeSel.value);
      loadCores(bCable, bCore);
    });

    const body = h("div", {},
      err,
      h("p", { class: "sp-form-hint" }, "Kedua ujung core harus berada fisik di node yang sama. Sisi A = ujung kabel dari node asal, sisi B = ujung kabel di node tujuan."),
      h("div", { class: "form-grid" },
        fieldFull("Node", nodeSel, "Splice hanya boleh di closure/ODC/ODP tempat kedua ujung berada."),
        field("Kabel A", aCable),
        field("Core A", aCore),
        field("Sisi A", aSide),
        field("Kabel B", bCable),
        field("Core B", bCore),
        field("Sisi B", bSide),
        field("Tray", trayInput),
        field("Slot", slotInput),
        field("Tipe splice", typeSel),
        field("Loss (dB)", lossInput, "0 – 5 dB, boleh dikosongkan."),
        fieldFull("Teknisi", techInput),
        fieldFull("Catatan", notesInput),
      ),
    );

    async function submit() {
      err.hidden = true;
      const payload = {
        node_id: nodeSel.value ? Number(nodeSel.value) : null,
        core_a_id: aCore.value ? Number(aCore.value) : null,
        core_a_side: aSide.value || null,
        core_b_id: bCore.value ? Number(bCore.value) : null,
        core_b_side: bSide.value || null,
        tray: trayInput.value.trim() || null,
        slot: slotInput.value.trim() || null,
        splice_type: typeSel.value || null,
        loss_db: lossInput.value === "" ? null : Number(lossInput.value),
        technician: techInput.value.trim() || null,
        notes: notesInput.value.trim() || null,
      };
      if (!payload.node_id) return showErr("Pilih node terlebih dahulu."), false;
      if (!payload.core_a_id || !payload.core_b_id) return showErr("Pilih core A dan core B."), false;
      if (!payload.core_a_side || !payload.core_b_side) return showErr("Sisi core tidak valid untuk node ini."), false;
      if (payload.core_a_id === payload.core_b_id) return showErr("Core A dan core B tidak boleh sama."), false;
      if (payload.loss_db != null && (!Number.isFinite(payload.loss_db) || payload.loss_db < 0 || payload.loss_db > 5)) {
        return showErr("Loss harus antara 0 dan 5 dB."), false;
      }
      try {
        await api.post("/api/splices", payload);
        toast("Splice tersimpan", "ok");
        await loadSplices();
        renderPage();
        return true;
      } catch (e) {
        showErr(e.message || "Gagal menyimpan splice");
        return false;
      }
    }

    modal({
      title: "Splice baru", wide: true, body,
      actions: [
        { label: "Batal", class: "ghost" },
        { label: "Simpan splice", class: "primary", onClick: submit },
      ],
    });
  }

  /* ── Tab Patch ────────────────────────────────────────────────────────── */
  function buildPatchTab() {
    const count = h("span", { class: "chip" });
    const tableHost = h("div", {});

    const toolbar = h("div", { class: "sp-toolbar" },
      h("span", { class: "spacer" }),
      count,
      h("button", {
        class: "btn sm ghost", type: "button", title: "Muat ulang",
        onclick: () => loadPatches(true),
      }, icon("refresh"), "Muat ulang"),
    );

    const wrap = h("div", {}, toolbar, tableHost);

    if (view.patchLoading) {
      count.textContent = "Memuat…";
      tableHost.replaceChildren(h("div", { class: "loading" }, "Memuat patch…"));
      return wrap;
    }
    if (view.patchError) {
      count.textContent = "";
      tableHost.replaceChildren(h("div", { style: { padding: "16px" } }, errorBox(view.patchError)));
      return wrap;
    }
    const rows = view.patches || [];
    count.textContent = `${fmtInt(rows.length)} patch`;
    tableHost.replaceChildren(buildPatchTable(rows));
    return wrap;
  }

  function patchSide(row, side) {
    const obj = row[`port_${side}`] || {};
    const name = row[`port_${side}_name`] || row[`${side}_name`] ||
      obj.name || (row[`port_${side}_id`] != null ? `#${row[`port_${side}_id`]}` : "—");
    const node = row[`node_${side}_code`] || row[`${side}_node_code`] ||
      obj.node_code || (obj.node && obj.node.code) || "—";
    return { name, node };
  }

  function buildPatchTable(rows) {
    const columns = [
      { label: "Port A", render: (p) => {
        const a = patchSide(p, "a");
        return h("div", { class: "sp-cell" }, h("span", { class: "mono" }, a.name), h("span", { class: "tiny" }, a.node));
      } },
      { label: "Port B", render: (p) => {
        const b = patchSide(p, "b");
        return h("div", { class: "sp-cell" }, h("span", { class: "mono" }, b.name), h("span", { class: "tiny" }, b.node));
      } },
      { label: "Loss", cls: "num", render: (p) => fmtLoss(p.loss_db) },
      { label: "Catatan", render: (p) => p.notes || "—" },
      { label: "Dibuat", render: (p) => h("span", { class: "tiny" }, fmtDT(p.created_at)) },
    ];
    if (can("noc")) {
      columns.push({
        label: "", cls: "num", render: (p) => h("button", {
          class: "btn sm danger", type: "button", title: "Hapus patch", "aria-label": "Hapus patch",
          onclick: () => deletePatch(p),
        }, icon("trash")),
      });
    }
    return table({ columns, rows, empty: "Belum ada patch tercatat" });
  }

  async function deletePatch(p) {
    const a = patchSide(p, "a");
    const b = patchSide(p, "b");
    const ok = await confirmDialog(`Hapus patch ${a.name} ↔ ${b.name}?`, { title: "Hapus patch" });
    if (!ok) return;
    try {
      await api.del(`/api/patches/${p.id}`);
      toast("Patch dihapus", "ok");
      await loadPatches(true);
    } catch (e) {
      toast(e.message || "Gagal menghapus patch", "err");
    }
  }

  async function openPatchCreate() {
    let ports;
    try {
      const data = await api.get("/api/ports", { status: "free", limit: 500 });
      ports = data.items || [];
    } catch (e) {
      toast(e.message || "Gagal memuat port kosong", "err");
      return;
    }
    const patched = new Set();
    for (const p of view.patches || []) {
      if (p.port_a_id != null) patched.add(String(p.port_a_id));
      if (p.port_b_id != null) patched.add(String(p.port_b_id));
    }
    if (patched.size) ports = ports.filter((p) => !patched.has(String(p.id)));
    if (!ports.length) {
      toast("Tidak ada port kosong untuk dipatch", "err");
      return;
    }

    const err = h("div", { class: "error-box sp-err", hidden: true });
    const showErr = (msg) => { err.textContent = msg; err.hidden = false; };

    const portLabel = (p) => `${p.node_code || `node ${p.node_id}`} / ${p.name}${p.kind ? ` · ${label(p.kind)}` : ""}`;
    const portA = selectEl([
      { value: "", label: "— pilih port A —" },
      ...ports.map((p) => ({ value: p.id, label: portLabel(p) })),
    ], "", { name: "port_a_id" });
    const portB = selectEl([
      { value: "", label: "— pilih port B —" },
      ...ports.map((p) => ({ value: p.id, label: portLabel(p) })),
    ], "", { name: "port_b_id" });
    const lossInput = h("input", { type: "number", step: "0.01", min: "0", max: "5", placeholder: "0.30", name: "loss_db" });
    const notesInput = h("textarea", { rows: "3", placeholder: "Catatan (opsional)", name: "notes" });

    const body = h("div", {},
      err,
      h("p", { class: "sp-form-hint" }, "Pilih dua port kosong yang berbeda. Kedua port tidak boleh berada di device yang sama."),
      h("div", { class: "form-grid" },
        fieldFull("Port A", portA, "Label: node/port."),
        fieldFull("Port B", portB, "Label: node/port."),
        fieldFull("Loss (dB)", lossInput, "0 – 5 dB, boleh dikosongkan."),
        fieldFull("Catatan", notesInput),
      ),
    );

    async function submit() {
      err.hidden = true;
      if (!portA.value || !portB.value) return showErr("Pilih port A dan port B."), false;
      if (portA.value === portB.value) return showErr("Port A dan port B harus berbeda."), false;
      if (lossInput.value !== "") {
        const loss = Number(lossInput.value);
        if (!Number.isFinite(loss) || loss < 0 || loss > 5) return showErr("Loss harus antara 0 dan 5 dB."), false;
      }
      try {
        await api.post("/api/patches", {
          port_a_id: Number(portA.value),
          port_b_id: Number(portB.value),
          loss_db: lossInput.value === "" ? null : Number(lossInput.value),
          notes: notesInput.value.trim() || null,
        });
        toast("Patch tersimpan", "ok");
        await loadPatches(true);
        return true;
      } catch (e) {
        showErr(e.message || "Gagal menyimpan patch");
        return false;
      }
    }

    modal({
      title: "Patch baru", body,
      actions: [
        { label: "Batal", class: "ghost" },
        { label: "Simpan patch", class: "primary", onClick: submit },
      ],
    });
  }

  renderPage();
  if (view.tab === "patch") loadPatches();
}
