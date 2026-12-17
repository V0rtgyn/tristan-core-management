import * as router from "../assets/router.js";
import { api } from "../assets/api.js";
import {
  h, icon, table, modal, confirmDialog, toast, badge, label,
  fmtInt, fmtDate, loading, errorBox, field, selectEl, formData, pager, debounce,
} from "../assets/ui.js";
import { state, can } from "../assets/store.js";

/* ── Konstanta & util ──────────────────────────────────────────────────── */

const ALL_KINDS = ["pop", "olt", "odc", "odp", "closure", "odf", "pole", "manhole", "building", "other"];
const CHIP_KINDS = ["pop", "odc", "odp", "closure", "odf", "olt"];
const NODE_STATUS = ["planned", "active", "maintenance", "retired"];
const PORT_KINDS = ["odf", "odp", "pon", "ethernet", "splitter", "other"];
const PORT_STATUS = ["free", "used", "reserved", "faulty"];
const SPLITTER_RATIOS = [2, 4, 8, 16, 32, 64];
const PAGE_LIMIT = 50;

let mapSeq = 0;
let allNodesPromise = null;

function kinds() {
  const meta = state.meta?.node_kinds;
  return Array.isArray(meta) && meta.length ? meta : ALL_KINDS;
}

function dateVal(s) {
  return s ? String(s).slice(0, 10) : "";
}

function pageHead(title, sub, actions = []) {
  return h("div", { class: "page-head" },
    h("div", {}, h("h1", {}, title), sub ? h("p", {}, sub) : null),
    h("div", { class: "actions" }, actions),
  );
}

function retryCard(message, onRetry) {
  return h("div", { class: "card" },
    errorBox(message),
    h("div", { class: "row", style: { marginTop: "12px" } },
      h("button", { class: "btn sm", type: "button", onclick: onRetry }, icon("refresh"), "Coba lagi")),
  );
}

function statCard(labelText, value, hint, accent = false) {
  return h("div", { class: `card stat ${accent ? "accent" : ""}` },
    h("div", { class: "label" }, labelText),
    h("div", { class: "value" }, value),
    hint ? h("div", { class: "hint" }, hint) : null,
  );
}

function miniPort(used, total) {
  const t = Number(total) || 0;
  const u = Number(used) || 0;
  const pct = t ? Math.min(100, Math.round((u / t) * 100)) : 0;
  return h("div", { class: "mini-core", title: `${u} dari ${t} port terpakai` },
    h("div", { class: `progress ${pct >= 90 ? "warn" : ""}` }, h("i", { style: { width: `${pct}%` } })),
    h("span", { class: "tiny" }, `${fmtInt(u)}/${fmtInt(t)}`),
  );
}

/* api.js belum menyediakan PUT; helper kecil dengan semantik error yang sama. */
async function apiPut(path, body) {
  const res = await fetch(path, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    const message = (data && data.error && data.error.message)
      || (typeof data === "string" && data)
      || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    err.code = data && data.error ? data.error.code : "error";
    throw err;
  }
  return data;
}

function coordText(node) {
  if (node?.lat == null || node?.lng == null) return "—";
  const lat = Number(node.lat);
  const lng = Number(node.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return "—";
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function fillOptions(sel, options, value) {
  sel.replaceChildren(...options.map((o) => {
    const opt = h("option", { value: o.value }, o.label);
    if (String(o.value) === String(value ?? "")) opt.selected = true;
    return opt;
  }));
}

function loadAllNodes(force = false) {
  if (force) allNodesPromise = null;
  if (!allNodesPromise) {
    allNodesPromise = api.get("/api/nodes", { limit: 500 })
      .then((d) => d.items || [])
      .catch((e) => { allNodesPromise = null; throw e; });
  }
  return allNodesPromise;
}

async function fetchCables() {
  const data = await api.get("/api/cables", { limit: 500 });
  return data.items || [];
}

function cableOptions(list) {
  return [
    { value: "", label: "— pilih kabel —" },
    ...list.map((c) => ({ value: c.id, label: `${c.code} — ${c.name || label(c.cable_type)}` })),
  ];
}

/* Picker core: kabel → core + sisi. */
function corePicker({ cables, initialCableId = "", initialCoreId = "", initialSide = "a" }) {
  const cableSel = selectEl(cableOptions(cables), initialCableId);
  const coreSel = selectEl([{ value: "", label: "— pilih core —" }], initialCoreId);
  const sideSel = selectEl([{ value: "a", label: "Sisi A (dari)" }, { value: "b", label: "Sisi B (ke)" }], initialSide || "a");

  async function loadCores(cableId, keep = "") {
    if (!cableId) {
      fillOptions(coreSel, [{ value: "", label: "— pilih core —" }], keep);
      return;
    }
    fillOptions(coreSel, [{ value: "", label: "Memuat core…" }], "");
    try {
      const d = await api.get("/api/cores", { cable_id: cableId, limit: 500 });
      if (String(cableSel.value) !== String(cableId)) return;
      fillOptions(coreSel, [
        { value: "", label: "— pilih core —" },
        ...(d.items || []).map((c) => ({
          value: c.id,
          label: `#${c.number} · ${label(c.color)} · ${label(c.status)}`,
        })),
      ], keep);
    } catch {
      if (String(cableSel.value) !== String(cableId)) return;
      fillOptions(coreSel, [{ value: "", label: "— gagal memuat core —" }], "");
    }
  }

  cableSel.addEventListener("change", () => loadCores(cableSel.value));
  if (initialCableId) loadCores(initialCableId, initialCoreId);

  return { cableSel, coreSel, sideSel };
}

/* ── Daftar node ───────────────────────────────────────────────────────── */

async function renderList(el, hit) {
  el.replaceChildren();
  const qs = hit?.query || {};
  let kind = ALL_KINDS.includes(qs.kind) ? qs.kind : "";
  let status = NODE_STATUS.includes(qs.status) ? qs.status : "";
  let q = qs.q || "";
  let offset = 0;

  const tableHost = h("div");
  const pagerHost = h("div");
  const card = h("div", { class: "card pad-0" }, tableHost, pagerHost);

  const search = h("input", { type: "search", placeholder: "Cari kode, nama, alamat…", value: q, "aria-label": "Cari node" });
  const statusSel = selectEl(
    [{ value: "", label: "Semua status" }, ...NODE_STATUS.map((s) => ({ value: s, label: label(s) }))],
    status,
  );

  const chipRow = h("div", { class: "chip-row" });
  const chips = [["", "Semua"], ...CHIP_KINDS.map((k) => [k, label(k)])];
  for (const [val, text] of chips) {
    const btn = h("button", {
      type: "button",
      class: `chip-btn ${kind === val ? "active" : ""}`,
      dataset: { kind: val },
    }, text);
    btn.addEventListener("click", () => {
      kind = val;
      chipRow.querySelectorAll(".chip-btn").forEach((b) => b.classList.toggle("active", b.dataset.kind === val));
      offset = 0;
      load();
    });
    chipRow.append(btn);
  }

  const toolbar = h("div", { class: "toolbar" },
    chipRow,
    h("span", { class: "grow" }),
    search,
    statusSel,
    h("button", { class: "btn sm ghost", type: "button", onclick: () => load() }, icon("refresh"), "Muat ulang"),
  );

  el.append(
    pageHead("Node & ODP", "POP, OLT, ODC, ODP, closure, dan ODF beserta port serta splitter-nya.", [
      can("noc") ? h("button", { class: "btn primary", type: "button", onclick: () => openNodeForm(null, () => { loadAllNodes(true); load(); }) }, icon("plus"), "Node baru") : null,
    ]),
    toolbar,
    card,
  );

  search.addEventListener("input", debounce(() => {
    q = search.value.trim();
    offset = 0;
    load();
  }, 300));
  statusSel.addEventListener("change", () => { status = statusSel.value; offset = 0; load(); });

  async function load() {
    tableHost.replaceChildren(h("div", { class: "loading" }, "Memuat node"));
    pagerHost.replaceChildren();
    try {
      const [data, allNodes] = await Promise.all([
        api.get("/api/nodes", { kind, q, status, limit: PAGE_LIMIT, offset }),
        loadAllNodes().catch(() => []),
      ]);
      const parentMap = new Map((allNodes || []).map((n) => [Number(n.id), n]));
      const items = data.items || [];
      const filtered = Boolean(q || kind || status);
      tableHost.replaceChildren(table({
        columns: [
          { label: "Kode", render: (n) => h("span", { class: "mono" }, n.code) },
          { label: "Nama", render: (n) => h("span", {}, n.name || "—") },
          { label: "Kind", render: (n) => h("span", { class: "chip node-kind" }, label(n.kind)) },
          {
            label: "Parent",
            render: (n) => {
              if (!n.parent_id) return "—";
              const p = parentMap.get(Number(n.parent_id));
              return p
                ? h("a", { href: `#/nodes/${p.id}`, class: "mono" }, p.code)
                : h("span", { class: "mono tiny" }, `#${n.parent_id}`);
            },
          },
          { label: "Port terpakai", render: (n) => miniPort(n.ports_used ?? 0, n.ports_total ?? n.capacity_ports ?? 0) },
          { label: "Status", render: (n) => badge(n.status) },
          { label: "Koordinat", cls: "mono", render: (n) => h("span", { class: "tiny" }, coordText(n)) },
        ],
        rows: items,
        empty: filtered
          ? "Tidak ada node yang cocok dengan filter."
          : "Belum ada node. Tambahkan POP, ODC, atau ODP pertama.",
        onRow: (n) => router.navigate(`/nodes/${n.id}`),
      }));
      pagerHost.replaceChildren(pager({
        total: Number(data.total) || 0,
        limit: Number(data.limit) || PAGE_LIMIT,
        offset: Number(data.offset) || offset,
        onChange: (o) => { offset = o; load(); },
      }));
    } catch (ex) {
      tableHost.replaceChildren(h("div", { style: { padding: "16px" } }, retryCard(ex.message, load)));
    }
  }

  load();
}

/* ── Form node ─────────────────────────────────────────────────────────── */

async function openNodeForm(node, onSaved) {
  const isEdit = Boolean(node);
  const v = node || {};
  let allNodes = [];
  try {
    allNodes = await loadAllNodes(true);
  } catch {
    allNodes = [];
  }

  const err = h("div", { class: "error-box", hidden: true });
  const parentSel = selectEl(
    [{ value: "", label: allNodes.length ? "— tanpa parent —" : "— parent tidak tersedia —" }],
    v.parent_id ?? "",
    { name: "parent_id" },
  );
  fillOptions(parentSel, [
    { value: "", label: "— tanpa parent —" },
    ...allNodes
      .filter((n) => Number(n.id) !== Number(v.id))
      .map((n) => ({ value: n.id, label: `${n.code} — ${n.name}` })),
  ], v.parent_id ?? "");

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "form-grid" },
      field("Kode *", h("input", { name: "code", value: v.code || "", required: true, autocomplete: "off", placeholder: "ODP-MJL-03" })),
      field("Nama *", h("input", { name: "name", value: v.name || "", required: true, placeholder: "ODP Majalengka 03" })),
      field("Kind *", selectEl(kinds().map((k) => ({ value: k, label: label(k) })), v.kind || "odp", { name: "kind" })),
      field("Status", selectEl(NODE_STATUS.map((s) => ({ value: s, label: label(s) })), v.status || "active", { name: "status" })),
      field("Parent", parentSel),
      field("Kapasitas port", h("input", { name: "capacity_ports", type: "number", min: "0", value: v.capacity_ports ?? "" })),
      field("Latitude", h("input", { name: "lat", type: "number", step: "any", min: "-90", max: "90", value: v.lat ?? "", placeholder: "-6.8389" })),
      field("Longitude", h("input", { name: "lng", type: "number", step: "any", min: "-180", max: "180", value: v.lng ?? "", placeholder: "108.2419" })),
      field("Tanggal pasang", h("input", { name: "install_date", type: "date", value: dateVal(v.install_date) })),
    ),
    h("div", { class: "field" }, h("label", {}, "Alamat"), h("textarea", { name: "address", rows: "2" }, v.address || "")),
    h("div", { class: "field" }, h("label", {}, "Catatan"), h("textarea", { name: "notes" }, v.notes || "")),
    err,
  );

  async function submit(e, close) {
    const btn = e?.currentTarget;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Menyimpan…"; }
    err.hidden = true;
    try {
      const data = formData(form);
      const payload = {
        code: (data.code || "").trim(),
        name: (data.name || "").trim(),
        kind: data.kind,
        status: data.status,
        parent_id: data.parent_id ? Number(data.parent_id) : null,
        capacity_ports: data.capacity_ports,
        lat: data.lat,
        lng: data.lng,
        address: (data.address || "").trim() || null,
        install_date: data.install_date || null,
        notes: (data.notes || "").trim() || null,
      };
      if (!payload.code) throw new Error("Kode node wajib diisi.");
      if (!payload.name) throw new Error("Nama node wajib diisi.");
      if (payload.parent_id && payload.parent_id === Number(v.id)) throw new Error("Node tidak boleh menjadi parent dirinya sendiri.");
      if (payload.lat != null && (payload.lat < -90 || payload.lat > 90)) throw new Error("Latitude harus antara -90 dan 90.");
      if (payload.lng != null && (payload.lng < -180 || payload.lng > 180)) throw new Error("Longitude harus antara -180 dan 180.");

      const saved = isEdit
        ? await api.patch(`/api/nodes/${node.id}`, payload)
        : await api.post("/api/nodes", payload);
      toast(isEdit ? "Node diperbarui" : "Node baru dibuat", "ok");
      loadAllNodes(true);
      onSaved?.(saved?.node || saved);
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || (isEdit ? "Simpan perubahan" : "Buat node"); }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  modal({
    title: isEdit ? `Edit node ${v.code}` : "Node baru",
    body: form,
    wide: true,
    actions: [
      { label: "Batal", class: "ghost" },
      { label: isEdit ? "Simpan perubahan" : "Buat node", class: "primary", onClick: submit },
    ],
  });
}

/* ── Detail node ──────────────────────────────────────────────────────── */

async function renderDetail(el, id, activeTab = "port") {
  el.replaceChildren(h("div", { class: "loading" }, "Memuat detail node"));
  let data;
  let splitterList = null;
  try {
    [data, splitterList] = await Promise.all([
      api.get(`/api/nodes/${encodeURIComponent(id)}`),
      api.get("/api/splitters", { node_id: id }).then((r) => r.items || []).catch(() => null),
    ]);
  } catch (ex) {
    el.replaceChildren(
      pageHead("Node", "Detail node tidak dapat dimuat."),
      h("div", { class: "row", style: { marginBottom: "12px" } },
        h("a", { href: "#/nodes", class: "btn sm ghost" }, "← Kembali ke daftar")),
      retryCard(ex.message, () => renderDetail(el, id, activeTab)),
    );
    return;
  }

  const node = data.node || {};
  const ports = Array.isArray(data.ports) ? data.ports.slice() : [];
  const detailSplitters = Array.isArray(data.splitters) ? data.splitters : [];
  const splitters = (Array.isArray(splitterList) && splitterList.length ? splitterList : detailSplitters).slice();
  const cables = Array.isArray(data.cables) ? data.cables.slice() : [];
  const children = Array.isArray(data.children) ? data.children.slice() : [];
  const customers = Array.isArray(data.customers) ? data.customers.slice() : [];
  const stats = data.stats || {};

  ports.sort((a, b) => String(a.name).localeCompare(String(b.name), "id", { numeric: true }));
  splitters.sort((a, b) => String(a.code).localeCompare(String(b.code), "id", { numeric: true }));
  cables.sort((a, b) => String(a.code).localeCompare(String(b.code), "id", { numeric: true }));
  children.sort((a, b) => String(a.code).localeCompare(String(b.code), "id", { numeric: true }));

  const refresh = (tab = activeTab) => renderDetail(el, id, tab);

  const portTotal = Number(stats.port_total ?? ports.length) || 0;
  const portUsed = Number(stats.port_used ?? ports.filter((p) => p.status === "used").length) || 0;
  const portFree = Number(stats.port_free ?? Math.max(0, portTotal - portUsed)) || 0;
  const cableCount = Number(stats.cable_count ?? cables.length) || 0;
  const customerCount = Number(stats.customer_count ?? customers.length) || 0;

  const head = h("div", { class: "page-head" },
    h("div", {},
      h("a", { href: "#/nodes", class: "tiny" }, "← Node & ODP"),
      h("h1", {}, node.code || `Node #${id}`),
      h("p", {}, `${node.name || "Tanpa nama"} · ${label(node.kind)}${node.address ? ` · ${node.address}` : ""}`),
    ),
    h("div", { class: "actions" },
      h("span", { class: "chip node-kind" }, label(node.kind)),
      badge(node.status),
      can("noc")
        ? h("button", { class: "btn", type: "button", onclick: () => openNodeForm(node, () => refresh()) }, icon("edit"), "Edit")
        : null,
      can("admin")
        ? h("button", { class: "btn danger", type: "button", onclick: () => deleteNode(node) }, icon("trash"), "Hapus")
        : null,
    ),
  );

  const statsGrid = h("div", { class: "stat-grid" },
    statCard("Total port", fmtInt(portTotal), node.capacity_ports ? `Kapasitas ${fmtInt(node.capacity_ports)}` : null),
    statCard("Port terpakai", fmtInt(portUsed), "Terhubung pelanggan/core", true),
    statCard("Port kosong", fmtInt(portFree), "Siap dipakai"),
    statCard("Kabel", fmtInt(cableCount), "Melintas / terminasi"),
    statCard("Pelanggan", fmtInt(customerCount), "Terpasang di node"),
  );

  const hasCoord = node.lat != null && node.lng != null
    && Number.isFinite(Number(node.lat)) && Number.isFinite(Number(node.lng));

  let parent = data.parent || null;
  if (node.parent_id && !parent) {
    try {
      const all = await loadAllNodes();
      parent = all.find((n) => Number(n.id) === Number(node.parent_id)) || null;
    } catch {
      parent = null;
    }
  }

  const infoCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Informasi node")),
    h("dl", { class: "kv kv-compact" },
      h("dt", {}, "Kode"), h("dd", { class: "mono" }, node.code || "—"),
      h("dt", {}, "Nama"), h("dd", {}, node.name || "—"),
      h("dt", {}, "Kind"), h("dd", {}, label(node.kind)),
      h("dt", {}, "Status"), h("dd", {}, badge(node.status)),
      h("dt", {}, "Parent"), h("dd", {}, parent
        ? h("a", { href: `#/nodes/${parent.id}` }, `${parent.code} — ${parent.name || ""}`)
        : (node.parent_id ? `#${node.parent_id}` : "—")),
      h("dt", {}, "Kapasitas port"), h("dd", {}, node.capacity_ports != null ? fmtInt(node.capacity_ports) : "—"),
      h("dt", {}, "Koordinat"), h("dd", { class: "mono" }, coordText(node)),
      h("dt", {}, "Alamat"), h("dd", {}, node.address || "—"),
      h("dt", {}, "Tanggal pasang"), h("dd", {}, fmtDate(node.install_date)),
      h("dt", {}, "Catatan"), h("dd", {}, node.notes || "—"),
    ),
  );

  el.append(head, statsGrid);
  if (hasCoord) {
    const mapDiv = h("div", { class: "map-mini small", id: `node-map-${++mapSeq}` });
    el.append(h("div", { class: "grid cols-2", style: { marginTop: "16px" } },
      infoCard,
      h("div", { class: "card" },
        h("div", { class: "card-head" }, h("h3", {}, "Lokasi"), h("span", { class: "tiny" }, `${Number(node.lat).toFixed(5)}, ${Number(node.lng).toFixed(5)}`)),
        mapDiv,
      ),
    ));
    setTimeout(() => initNodeMap(mapDiv, node), 30);
  } else {
    el.append(h("div", { style: { marginTop: "16px" } }, infoCard));
  }

  /* Tab bar */
  const tabDefs = [
    { key: "port", label: `Port (${ports.length})` },
    { key: "splitter", label: `Splitter (${splitters.length})` },
    { key: "related", label: "Anak node · Kabel · Pelanggan" },
  ];
  const tabBar = h("div", { class: "tabs", style: { marginTop: "20px" } });
  const panel = h("div");
  for (const t of tabDefs) {
    const btn = h("button", { type: "button", class: `tab ${t.key === activeTab ? "active" : ""}`, dataset: { tab: t.key } }, t.label);
    btn.addEventListener("click", () => {
      activeTab = t.key;
      tabBar.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === t.key));
      paint();
    });
    tabBar.append(btn);
  }
  el.append(tabBar, panel);

  function paint() {
    if (activeTab === "splitter") panel.replaceChildren(splitterPanel());
    else if (activeTab === "related") panel.replaceChildren(relatedPanel());
    else panel.replaceChildren(portsPanel());
  }

  /* ── Panel port ── */
  function portsPanel() {
    const actions = [];
    if (can("noc")) {
      actions.push(h("button", { class: "btn sm", type: "button", onclick: () => openPortForm(node, () => refresh("port")) }, icon("plus"), "Tambah port"));
      actions.push(h("button", { class: "btn sm ghost", type: "button", onclick: () => openBulkPortForm(node, () => refresh("port")) }, icon("plus"), "Bulk port"));
    }
    return h("div", {},
      h("div", { class: "section-head" }, h("h3", {}, `Port (${ports.length})`), h("div", { class: "actions" }, actions)),
      h("div", { class: "card pad-0" }, table({
        columns: [
          { label: "Nama", render: (p) => h("span", { class: "mono" }, p.name) },
          { label: "Kind", render: (p) => h("span", { class: "chip" }, label(p.kind)) },
          {
            label: "Core",
            render: (p) => p.core_id
              ? h("span", { class: "mono" }, `${p.cable_code ? `${p.cable_code} ` : ""}#${p.core_number ?? p.core_id}${p.core_side ? ` · ${String(p.core_side).toUpperCase()}` : ""}`)
              : "—",
          },
          { label: "Kabel", render: (p) => h("span", { class: "mono" }, p.cable_code || "—") },
          {
            label: "Pelanggan",
            render: (p) => {
              if (!p.customer_id) return "—";
              return h("a", { href: `#/customers?q=${encodeURIComponent(p.customer_name || p.customer_id)}` }, p.customer_name || `#${p.customer_id}`);
            },
          },
          { label: "Status", render: (p) => badge(p.status) },
          {
            label: "",
            cls: "actions-col",
            render: (p) => can("admin")
              ? h("button", {
                class: "btn sm ghost", type: "button", title: "Hapus port",
                onclick: () => removePort(p),
              }, icon("trash"))
              : null,
          },
        ],
        rows: ports,
        empty: "Belum ada port di node ini.",
      })),
    );
  }

  async function removePort(p) {
    const ok = await confirmDialog(`Hapus port ${p.name}? Tindakan tidak dapat dibatalkan.`, { title: "Hapus port" });
    if (!ok) return;
    try {
      await api.del(`/api/ports/${p.id}`);
      toast("Port dihapus", "ok");
      refresh("port");
    } catch (ex) {
      toast(ex.message, "err", 6500);
    }
  }

  /* ── Panel splitter ── */
  function splitterPanel() {
    const actions = can("noc")
      ? [h("button", { class: "btn sm", type: "button", onclick: () => openSplitterForm(node, () => refresh("splitter")) }, icon("plus"), "Tambah splitter")]
      : [];
    const body = splitters.length
      ? h("div", {}, splitters.map(splitterCard))
      : h("div", { class: "card" }, h("div", { class: "empty" }, "Belum ada splitter di node ini."));
    return h("div", {},
      h("div", { class: "section-head" }, h("h3", {}, `Splitter (${splitters.length})`), h("div", { class: "actions" }, actions)),
      body,
    );
  }

  function splitterCard(s) {
    const outs = Array.isArray(s.outputs) ? s.outputs : [];
    const usedOut = outs.filter((o) => o.core_id || o.port_id).length;
    const headRow = h("div", { class: "sp-head" },
      h("strong", { class: "mono" }, s.code),
      badge(s.status),
      h("span", { class: "chip" }, `1:${s.ratio}`),
      h("span", { class: "tiny" }, `Input: ${inputCoreText(s)}`),
      h("span", { class: "tiny" }, `Output ${usedOut}/${s.ratio}`),
    );
    const outGrid = h("div", { class: "out-grid" });
    for (let number = 1; number <= Number(s.ratio || 0); number++) {
      const out = outs.find((o) => Number(o.number) === number) || null;
      outGrid.append(h("div", { class: "output-chip" },
        h("span", { class: "num" }, String(number)),
        h("span", { class: "grow" }, outputText(out)),
        can("noc")
          ? h("button", {
            class: "btn sm ghost", type: "button", title: `Atur output ${number}`,
            onclick: () => openOutputModal(node, s, number, out, ports, () => refresh("splitter")),
          }, icon("edit"))
          : null,
      ));
    }
    return h("div", { class: "splitter-card" }, headRow, outGrid);
  }

  /* ── Panel relasi ── */
  function relatedPanel() {
    return h("div", { class: "stack" },
      h("div", { class: "card" },
        h("div", { class: "card-head" }, h("h3", {}, `Anak node (${children.length})`)),
        table({
          columns: [
            { label: "Kode", render: (c) => h("a", { href: `#/nodes/${c.id}`, class: "mono" }, c.code) },
            { label: "Nama", render: (c) => c.name || "—" },
            { label: "Kind", render: (c) => h("span", { class: "chip" }, label(c.kind)) },
            { label: "Status", render: (c) => badge(c.status) },
          ],
          rows: children,
          empty: "Tidak ada node anak.",
        }),
      ),
      h("div", { class: "card" },
        h("div", { class: "card-head" }, h("h3", {}, `Kabel terhubung (${cables.length})`)),
        table({
          columns: [
            { label: "Kode", render: (c) => h("a", { href: `#/cables/${c.id}`, class: "mono" }, c.code) },
            { label: "Tipe", render: (c) => h("span", { class: "chip" }, label(c.cable_type)) },
            { label: "Rute", render: (c) => h("span", { class: "mono" }, `${c.from_code || "—"} → ${c.to_code || "—"}`) },
            { label: "Core", cls: "num", render: (c) => fmtInt(c.fiber_count) },
            { label: "Status", render: (c) => badge(c.status) },
          ],
          rows: cables,
          empty: "Tidak ada kabel pada node ini.",
        }),
      ),
      h("div", { class: "card" },
        h("div", { class: "card-head" }, h("h3", {}, `Pelanggan (${customers.length})`)),
        table({
          columns: [
            {
              label: "Kode",
              render: (c) => h("a", { href: `#/customers?q=${encodeURIComponent(c.code || c.id)}`, class: "mono" }, c.code || `#${c.id}`),
            },
            { label: "Nama", render: (c) => c.name || "—" },
            { label: "Port", render: (c) => h("span", { class: "mono" }, c.port_name || "—") },
            { label: "Status", render: (c) => badge(c.status) },
          ],
          rows: customers,
          empty: "Belum ada pelanggan di node ini.",
        }),
      ),
    );
  }

  paint();
}

function inputCoreText(s) {
  if (!s.input_core_id) return "—";
  const num = s.input_core?.number ?? s.input_core_id;
  const cab = s.input_core?.cable_code ? `${s.input_core.cable_code} ` : "";
  const side = s.input_core_side ? ` · ${String(s.input_core_side).toUpperCase()}` : "";
  return `${cab}#${num}${side}`;
}

function outputText(out) {
  if (!out || (!out.core_id && !out.port_id)) return "Kosong";
  if (out.core_id) {
    const num = out.core?.number ?? out.core_id;
    const cab = out.core?.cable_code ? `${out.core.cable_code} ` : "";
    const side = out.core_side ? ` · ${String(out.core_side).toUpperCase()}` : "";
    return `Core ${cab}#${num}${side}`;
  }
  return `Port ${out.port?.name || `#${out.port_id}`}`;
}

function initNodeMap(div, node) {
  if (!div.isConnected) return;
  const L = window.L;
  if (!L) {
    div.replaceChildren(h("div", { class: "map-empty" }, "Leaflet tidak tersedia."));
    return;
  }
  try {
    const lat = Number(node.lat);
    const lng = Number(node.lng);
    const map = L.map(div, { zoomControl: true, scrollWheelZoom: false }).setView([lat, lng], 16);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      maxZoom: 19, subdomains: "abcd", attribution: "© OpenStreetMap · © CARTO",
    }).addTo(map);
    const marker = L.circleMarker([lat, lng], {
      radius: 8, color: "#34f5c5", weight: 2, fillColor: "#22d3ee", fillOpacity: 0.3,
    }).addTo(map);
    marker.bindPopup(h("div", {},
      h("strong", {}, node.code || "Node"),
      h("div", { class: "tiny" }, node.name || ""),
      h("div", { class: "tiny" }, `${label(node.kind)} · ${coordText(node)}`),
    ));
    setTimeout(() => map.invalidateSize(), 100);
  } catch (ex) {
    div.replaceChildren(h("div", { class: "map-empty" }, `Peta tidak dapat dimuat: ${ex.message}`));
  }
}

async function deleteNode(node) {
  const ok = await confirmDialog(
    `Hapus node ${node.code}? Node yang masih dipakai kabel, port, atau pelanggan tidak dapat dihapus.`,
    { title: "Hapus node" },
  );
  if (!ok) return;
  try {
    await api.del(`/api/nodes/${node.id}`);
    toast("Node dihapus", "ok");
    loadAllNodes(true);
    router.navigate("/nodes", true);
  } catch (ex) {
    toast(ex.message, "err", 7000);
  }
}

/* ── Modal port ────────────────────────────────────────────────────────── */

async function openPortForm(node, onSaved) {
  let cables = [];
  try {
    cables = await fetchCables();
  } catch {
    cables = [];
  }

  const err = h("div", { class: "error-box", hidden: true });
  const defaultKind = node.kind === "odp" ? "odp" : node.kind === "olt" ? "pon" : "odf";
  const picker = corePicker({ cables });

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "form-grid" },
      field("Nama port *", h("input", { name: "name", required: true, autocomplete: "off", placeholder: "ODP-MJL-03/1" })),
      field("Kind", selectEl(PORT_KINDS.map((k) => ({ value: k, label: label(k) })), defaultKind, { name: "kind" })),
      field("Status", selectEl(PORT_STATUS.map((s) => ({ value: s, label: label(s) })), "free", { name: "status" })),
    ),
    h("div", { class: "field" },
      h("label", {}, "Kabel (opsional, untuk terminasi core)"),
      picker.cableSel,
      h("span", { class: "help" }, cables.length ? "Pilih kabel lalu core pada ujung yang diterminasi." : "Daftar kabel tidak dapat dimuat; port tetap bisa dibuat tanpa core."),
    ),
    h("div", { class: "form-grid" },
      field("Core (opsional)", picker.coreSel),
      field("Sisi core", picker.sideSel),
    ),
    h("div", { class: "field" }, h("label", {}, "Catatan"), h("textarea", { name: "notes" })),
    err,
  );

  async function submit(e, close) {
    const btn = e?.currentTarget;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Menyimpan…"; }
    err.hidden = true;
    try {
      const data = formData(form);
      const name = (data.name || "").trim();
      if (!name) throw new Error("Nama port wajib diisi.");
      const coreId = picker.coreSel.value ? Number(picker.coreSel.value) : null;
      const payload = {
        node_id: node.id,
        name,
        kind: data.kind,
        status: data.status,
        core_id: coreId,
        core_side: coreId ? picker.sideSel.value : null,
        notes: (data.notes || "").trim() || null,
      };
      await api.post("/api/ports", payload);
      toast("Port ditambahkan", "ok");
      onSaved?.();
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "Tambah port"; }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  modal({
    title: `Tambah port — ${node.code}`,
    body: form,
    actions: [
      { label: "Batal", class: "ghost" },
      { label: "Tambah port", class: "primary", onClick: submit },
    ],
  });
}

function openBulkPortForm(node, onSaved) {
  const err = h("div", { class: "error-box", hidden: true });
  const defaultKind = node.kind === "odp" ? "odp" : node.kind === "olt" ? "pon" : "odf";

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "form-grid" },
      field("Prefix nama *", h("input", { name: "name_prefix", required: true, autocomplete: "off", placeholder: `${node.code}/` })),
      field("Kind", selectEl(PORT_KINDS.map((k) => ({ value: k, label: label(k) })), defaultKind, { name: "kind" })),
      field("Mulai nomor", h("input", { name: "start", type: "number", min: "1", value: 1 })),
      field("Jumlah", h("input", { name: "count", type: "number", min: "1", max: "128", value: 8 })),
    ),
    h("p", { class: "help" }, "Port dibuat bernomor urut dari prefix + nomor, mis. ODP-01/1 … ODP-01/8."),
    err,
  );

  async function submit(e, close) {
    const btn = e?.currentTarget;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Membuat…"; }
    err.hidden = true;
    try {
      const data = formData(form);
      const prefix = (data.name_prefix || "").trim();
      if (!prefix) throw new Error("Prefix nama wajib diisi.");
      if (!data.count || data.count < 1) throw new Error("Jumlah port minimal 1.");
      await api.post("/api/ports/bulk", {
        node_id: node.id,
        kind: data.kind,
        name_prefix: prefix,
        start: data.start || 1,
        count: data.count,
      });
      toast(`${data.count} port dibuat`, "ok");
      onSaved?.();
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "Buat port"; }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  modal({
    title: `Bulk port — ${node.code}`,
    body: form,
    actions: [
      { label: "Batal", class: "ghost" },
      { label: "Buat port", class: "primary", onClick: submit },
    ],
  });
}

/* ── Modal splitter ────────────────────────────────────────────────────── */

async function openSplitterForm(node, onSaved) {
  let cables = [];
  try {
    cables = await fetchCables();
  } catch {
    cables = [];
  }

  const err = h("div", { class: "error-box", hidden: true });
  const picker = corePicker({ cables });

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "form-grid" },
      field("Kode splitter *", h("input", { name: "code", required: true, autocomplete: "off", placeholder: "SPL-MJL-02" })),
      field("Rasio *", selectEl(SPLITTER_RATIOS.map((r) => ({ value: r, label: `1:${r}` })), 8, { name: "ratio" })),
    ),
    h("div", { class: "field" },
      h("label", {}, "Input core (opsional)"),
      picker.cableSel,
      h("span", { class: "help" }, "Kosongkan bila splitter belum memiliki input core."),
    ),
    h("div", { class: "form-grid" },
      field("Core input", picker.coreSel),
      field("Sisi core", picker.sideSel),
    ),
    err,
  );

  async function submit(e, close) {
    const btn = e?.currentTarget;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Menyimpan…"; }
    err.hidden = true;
    try {
      const data = formData(form);
      const code = (data.code || "").trim();
      if (!code) throw new Error("Kode splitter wajib diisi.");
      const inputCoreId = picker.coreSel.value ? Number(picker.coreSel.value) : null;
      await api.post("/api/splitters", {
        node_id: node.id,
        code,
        ratio: data.ratio,
        input_core_id: inputCoreId,
        input_core_side: inputCoreId ? picker.sideSel.value : null,
      });
      toast("Splitter dibuat", "ok");
      onSaved?.();
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "Buat splitter"; }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  modal({
    title: `Splitter — ${node.code}`,
    body: form,
    actions: [
      { label: "Batal", class: "ghost" },
      { label: "Buat splitter", class: "primary", onClick: submit },
    ],
  });
}

async function openOutputModal(node, splitter, number, out, ports, onSaved) {
  let cables = [];
  try {
    cables = await fetchCables();
  } catch {
    cables = [];
  }

  const err = h("div", { class: "error-box", hidden: true });
  const modeSel = selectEl([
    { value: "none", label: "Kosongkan output" },
    { value: "core", label: "Hubungkan ke core" },
    { value: "port", label: "Hubungkan ke port" },
  ], out?.core_id ? "core" : out?.port_id ? "port" : "none", { name: "mode" });

  let initialCableId = out?.core?.cable_id ?? "";

  // Core pada output mungkin tidak menyertakan cable_id; ambil dari detail core.
  if (out?.core_id && !initialCableId) {
    try {
      const coreDetail = await api.get(`/api/cores/${out.core_id}`);
      initialCableId = coreDetail?.core?.cable_id ?? coreDetail?.cable?.id ?? "";
    } catch {
      initialCableId = "";
    }
  }

  const picker = corePicker({
    cables,
    initialCableId,
    initialCoreId: out?.core_id ?? "",
    initialSide: out?.core_side || "a",
  });

  const portSel = selectEl([
    { value: "", label: "— pilih port —" },
    ...ports.map((p) => ({ value: p.id, label: `${p.name} · ${label(p.kind)} · ${label(p.status)}` })),
  ], out?.port_id ?? "");

  const coreWrap = h("div", { class: "stack" },
    h("div", { class: "field" },
      h("label", {}, "Kabel"),
      picker.cableSel,
      h("span", { class: "help" }, "Pilih kabel untuk memuat daftar core."),
    ),
    h("div", { class: "form-grid" },
      field("Core", picker.coreSel),
      field("Sisi core", picker.sideSel),
    ),
  );
  const portWrap = h("div", { class: "field" },
    h("label", {}, "Port"),
    portSel,
    h("span", { class: "help" }, "Daftar port pada node ini."),
  );

  const toggle = () => {
    coreWrap.hidden = modeSel.value !== "core";
    portWrap.hidden = modeSel.value !== "port";
  };
  modeSel.addEventListener("change", toggle);

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "splitter-card", style: { marginBottom: "0" } },
      h("div", { class: "sp-head" },
        h("strong", { class: "mono" }, splitter.code),
        h("span", { class: "chip" }, `1:${splitter.ratio}`),
        h("span", { class: "tiny" }, `Output #${number}`),
        h("span", { class: "tiny" }, `Saat ini: ${outputText(out)}`),
      ),
    ),
    field("Aksi", modeSel),
    coreWrap,
    portWrap,
    err,
  );
  toggle();

  async function submit(e, close) {
    const btn = e?.currentTarget;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Menyimpan…"; }
    err.hidden = true;
    try {
      const mode = modeSel.value;
      const payload = { core_id: null, core_side: null, port_id: null };
      if (mode === "core") {
        if (!picker.coreSel.value) throw new Error("Pilih core terlebih dahulu.");
        payload.core_id = Number(picker.coreSel.value);
        payload.core_side = picker.sideSel.value;
      } else if (mode === "port") {
        if (!portSel.value) throw new Error("Pilih port terlebih dahulu.");
        payload.port_id = Number(portSel.value);
      }
      await apiPut(`/api/splitters/${splitter.id}/outputs/${number}`, payload);
      toast(`Output ${number} diperbarui`, "ok");
      onSaved?.();
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || "Simpan output"; }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  modal({
    title: `${splitter.code} — output ${number}`,
    body: form,
    actions: [
      { label: "Batal", class: "ghost" },
      { label: "Simpan output", class: "primary", onClick: submit },
    ],
  });
}

/* ── Entry point ───────────────────────────────────────────────────────── */

export default async function render(el, params = {}, hit) {
  if (params && params.id) {
    await renderDetail(el, params.id);
  } else {
    await renderList(el, hit);
  }
}

