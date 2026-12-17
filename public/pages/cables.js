import * as router from "../assets/router.js";
import { api } from "../assets/api.js";
import {
  h, icon, table, modal, confirmDialog, toast, badge, label, colorDot,
  fmtInt, fmtDate, loading, errorBox, field, selectEl, formData, pager, debounce,
} from "../assets/ui.js";
import { state, can } from "../assets/store.js";

/* ── Konstanta & util ──────────────────────────────────────────────────── */

const CABLE_TYPES = ["backbone", "trunk", "distribution", "drop", "internal"];
const CABLE_STATUS = ["planned", "installed", "in_service", "faulty", "retired"];
const CORE_STATUS = ["spare", "reserved", "in_service", "faulty", "retired"];
const PAGE_LIMIT = 50;

const DEFAULT_COLORS = [
  { key: "blue", hex: "#2f6bff", label: "Biru" },
  { key: "orange", hex: "#ff8a2a", label: "Oranye" },
  { key: "green", hex: "#22c55e", label: "Hijau" },
  { key: "brown", hex: "#8b5e34", label: "Coklat" },
  { key: "slate", hex: "#64748b", label: "Abu-abu" },
  { key: "white", hex: "#f1f5f9", label: "Putih" },
  { key: "red", hex: "#ef4444", label: "Merah" },
  { key: "black", hex: "#111827", label: "Hitam" },
  { key: "yellow", hex: "#facc15", label: "Kuning" },
  { key: "violet", hex: "#a855f7", label: "Ungu" },
  { key: "rose", hex: "#fb7185", label: "Merah muda" },
  { key: "aqua", hex: "#22d3ee", label: "Aqua" },
];

let mapSeq = 0;

function colors() {
  const meta = state.meta?.colors;
  return Array.isArray(meta) && meta.length ? meta : DEFAULT_COLORS;
}

function hexOf(color) {
  return colors().find((c) => c.key === color)?.hex || "#8899aa";
}

function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#06121a";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? "#06121a" : "#f8fbff";
}

function colorLabel(color) {
  return colors().find((c) => c.key === color)?.label || color;
}

function opts(list, allLabel) {
  return [{ value: "", label: allLabel }, ...list.map((v) => ({ value: v, label: label(v) }))];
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

function miniCore(used, total) {
  const t = Number(total) || 0;
  const u = Number(used) || 0;
  const pct = t ? Math.min(100, Math.round((u / t) * 100)) : 0;
  return h("div", { class: "mini-core", title: `${u} dari ${t} core terpakai` },
    h("div", { class: `progress ${pct >= 90 ? "warn" : ""}` }, h("i", { style: { width: `${pct}%` } })),
    h("span", { class: "tiny" }, `${fmtInt(u)}/${fmtInt(t)}`),
  );
}

function validateRoute(text) {
  if (!text || !String(text).trim()) return null;
  let geo;
  try {
    geo = JSON.parse(text);
  } catch {
    throw new Error("Route GeoJSON bukan JSON yang valid.");
  }
  if (!geo || geo.type !== "LineString" || !Array.isArray(geo.coordinates)) {
    throw new Error("Route GeoJSON harus berupa LineString.");
  }
  if (geo.coordinates.length < 2) throw new Error("LineString butuh minimal 2 titik koordinat.");
  for (const p of geo.coordinates) {
    if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(Number(p[0])) || !Number.isFinite(Number(p[1]))) {
      throw new Error("Setiap koordinat LineString harus [lng, lat] berupa angka.");
    }
  }
  return JSON.stringify(geo);
}

async function fetchNodes() {
  const data = await api.get("/api/nodes", { limit: 500 });
  return data.items || [];
}

function fillNodeOptions(sel, nodes, value, excludeId) {
  const list = nodes.filter((n) => Number(n.id) !== Number(excludeId));
  sel.replaceChildren(
    ...[{ value: "", label: "— pilih node —" }, ...list.map((n) => ({
      value: n.id, label: `${n.code} — ${n.name}`,
    }))].map((o) => {
      const opt = h("option", { value: o.value }, o.label);
      if (String(o.value) === String(value ?? "")) opt.selected = true;
      return opt;
    }),
  );
}

/* ── Daftar kabel ──────────────────────────────────────────────────────── */

async function renderList(el, hit) {
  el.replaceChildren();
  const qs = hit?.query || router.query() || {};
  let q = qs.q || "";
  let type = CABLE_TYPES.includes(qs.type) ? qs.type : "";
  let status = CABLE_STATUS.includes(qs.status) ? qs.status : "";
  let offset = 0;

  const tableHost = h("div");
  const pagerHost = h("div");
  const card = h("div", { class: "card pad-0" }, tableHost, pagerHost);

  const search = h("input", { type: "search", placeholder: "Cari kode atau nama kabel…", value: q, "aria-label": "Cari kabel" });
  const typeSel = selectEl(opts(CABLE_TYPES, "Semua tipe"), type);
  const statusSel = selectEl(opts(CABLE_STATUS, "Semua status"), status);

  const toolbar = h("div", { class: "toolbar" },
    search,
    typeSel,
    statusSel,
    h("span", { class: "grow" }),
    h("button", { class: "btn sm ghost", type: "button", onclick: () => load() }, icon("refresh"), "Muat ulang"),
  );

  el.append(
    pageHead("Kabel & Core", "Inventaris kabel fiber, rute, kapasitas, dan status tiap core.", [
      can("noc") ? h("button", { class: "btn primary", type: "button", onclick: () => openCableForm(null, load) }, icon("plus"), "Kabel baru") : null,
    ]),
    toolbar,
    card,
  );

  search.addEventListener("input", debounce(() => {
    q = search.value.trim();
    offset = 0;
    load();
  }, 300));
  typeSel.addEventListener("change", () => { type = typeSel.value; offset = 0; load(); });
  statusSel.addEventListener("change", () => { status = statusSel.value; offset = 0; load(); });

  async function load() {
    tableHost.replaceChildren(h("div", { class: "loading" }, "Memuat kabel"));
    pagerHost.replaceChildren();
    try {
      const data = await api.get("/api/cables", { q, type, status, limit: PAGE_LIMIT, offset });
      const items = data.items || [];
      const filtered = Boolean(q || type || status);
      tableHost.replaceChildren(table({
        columns: [
          { label: "Kode", render: (c) => h("span", { class: "mono" }, c.code) },
          { label: "Nama", render: (c) => h("span", {}, c.name || "—") },
          { label: "Tipe", render: (c) => h("span", { class: "chip" }, label(c.cable_type)) },
          {
            label: "Dari → Ke",
            render: (c) => h("span", { class: "mono" }, `${c.from_code || "—"} → ${c.to_code || "—"}`),
          },
          {
            label: "Core terpakai",
            render: (c) => miniCore(c.cores_used ?? 0, c.cores_total ?? c.fiber_count ?? 0),
          },
          { label: "Status", render: (c) => badge(c.status) },
        ],
        rows: items,
        empty: filtered
          ? "Tidak ada kabel yang cocok dengan filter."
          : "Belum ada kabel. Tambahkan kabel pertama untuk mulai mencatat core.",
        onRow: (c) => router.navigate(`/cables/${c.id}`),
      }));
      pagerHost.replaceChildren(pager({
        total: Number(data.total) || 0,
        limit: Number(data.limit) || PAGE_LIMIT,
        offset: Number(data.offset) || offset,
        onChange: (o) => { offset = o; load(); },
      }));
    } catch (ex) {
      tableHost.replaceChildren(h("div", { style: { padding: "16px" } },
        retryCard(ex.message, load),
      ));
    }
  }

  load();
}

/* ── Form kabel (create / edit) ────────────────────────────────────────── */

function openCableForm(cable, onSaved) {
  const isEdit = Boolean(cable);
  const v = cable || {};

  const err = h("div", { class: "error-box", hidden: true });
  const nodeNote = h("div", { class: "help", hidden: true });

  const fromSel = selectEl([{ value: "", label: "Memuat node…" }], v.from_node_id ?? "");
  const toSel = selectEl([{ value: "", label: "Memuat node…" }], v.to_node_id ?? "");
  fromSel.name = "from_node_id";
  toSel.name = "to_node_id";

  fetchNodes()
    .then((nodes) => {
      fillNodeOptions(fromSel, nodes, v.from_node_id);
      fillNodeOptions(toSel, nodes, v.to_node_id);
      if (!nodes.length) {
        nodeNote.textContent = "Belum ada node. Kabel tetap bisa dibuat tanpa node asal/tujuan.";
        nodeNote.hidden = false;
      }
    })
    .catch(() => {
      fromSel.replaceChildren(h("option", { value: "" }, "— tidak dapat memuat node —"));
      toSel.replaceChildren(h("option", { value: "" }, "— tidak dapat memuat node —"));
      nodeNote.textContent = "Daftar node gagal dimuat. Kabel tetap bisa disimpan tanpa node asal/tujuan.";
      nodeNote.hidden = false;
    });

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "form-grid" },
      field("Kode kabel *", h("input", { name: "code", value: v.code || "", required: true, autocomplete: "off", placeholder: "DST-MJL-001" })),
      field("Nama", h("input", { name: "name", value: v.name || "", placeholder: "Distribusi ODC → ODP" })),
      field("Tipe kabel *", selectEl(CABLE_TYPES.map((t) => ({ value: t, label: label(t) })), v.cable_type || "distribution", { name: "cable_type" })),
      field("Status", selectEl(CABLE_STATUS.map((s) => ({ value: s, label: label(s) })), v.status || "in_service", { name: "status" })),
      field("Dari node", fromSel),
      field("Ke node", toSel),
      field(
        isEdit ? "Jumlah core (tetap)" : "Jumlah core *",
        h("input", { name: "fiber_count", type: "number", min: "1", max: "1152", value: v.fiber_count ?? 12, required: !isEdit, disabled: isEdit }),
        isEdit ? "Jumlah core tidak dapat diubah setelah kabel dibuat." : null,
      ),
      field("Core per tube", h("input", { name: "fibers_per_tube", type: "number", min: "1", max: "48", value: v.fibers_per_tube ?? 12 })),
      field("Jumlah tube", h("input", { name: "tube_count", type: "number", min: "1", value: v.tube_count ?? "" })),
      field("Panjang (meter)", h("input", { name: "length_m", type: "number", min: "0", step: "0.1", value: v.length_m ?? "" })),
      field("Owner", h("input", { name: "owner", value: v.owner || "", placeholder: "Alinea Network" })),
      field("Tanggal pasang", h("input", { name: "install_date", type: "date", value: dateVal(v.install_date) })),
    ),
    h("div", { class: "field" }, h("label", {}, "Catatan"), h("textarea", { name: "notes" }, v.notes || "")),
    h("div", { class: "field" },
      h("label", {}, "Route GeoJSON (opsional)"),
      h("textarea", { name: "route_geojson", class: "mono", placeholder: '{"type":"LineString","coordinates":[[108.23,-6.84],[108.24,-6.83]]}' }, v.route_geojson || ""),
      h("span", { class: "help" }, "LineString [lng, lat] untuk menggambar rute kabel di peta."),
    ),
    nodeNote,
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
        name: (data.name || "").trim() || null,
        cable_type: data.cable_type,
        status: data.status,
        from_node_id: data.from_node_id ? Number(data.from_node_id) : null,
        to_node_id: data.to_node_id ? Number(data.to_node_id) : null,
        fibers_per_tube: data.fibers_per_tube,
        tube_count: data.tube_count,
        length_m: data.length_m,
        owner: (data.owner || "").trim() || null,
        install_date: data.install_date || null,
        notes: (data.notes || "").trim() || null,
        route_geojson: null,
      };
      if (!payload.code) throw new Error("Kode kabel wajib diisi.");
      if (payload.from_node_id && payload.from_node_id === payload.to_node_id) {
        throw new Error("Node asal dan node tujuan tidak boleh sama.");
      }
      if (!isEdit) {
        if (!data.fiber_count || data.fiber_count < 1) throw new Error("Jumlah core minimal 1.");
        if (data.fiber_count > 1152) throw new Error("Jumlah core maksimal 1152.");
        payload.fiber_count = data.fiber_count;
      }
      payload.route_geojson = validateRoute(data.route_geojson);

      const saved = isEdit
        ? await api.patch(`/api/cables/${cable.id}`, payload)
        : await api.post("/api/cables", payload);
      toast(isEdit ? "Kabel diperbarui" : "Kabel baru dibuat", "ok");
      onSaved?.(saved?.cable || saved);
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old || (isEdit ? "Simpan perubahan" : "Buat kabel"); }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  modal({
    title: isEdit ? `Edit kabel ${v.code}` : "Kabel baru",
    body: form,
    wide: true,
    actions: [
      { label: "Batal", class: "ghost" },
      { label: isEdit ? "Simpan perubahan" : "Buat kabel", class: "primary", onClick: submit },
    ],
  });
}

/* ── Modal edit core ───────────────────────────────────────────────────── */

function openCoreModal(core, cable, onSaved) {
  const editable = can("field");
  const err = h("div", { class: "error-box", hidden: true });
  const isUsed = ["in_service", "reserved", "faulty"].includes(core.status);

  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "spread" },
      h("div", { class: "row" },
        colorDot(core.color, hexOf(core.color)),
        h("strong", {}, `Core ${core.number}`),
        h("span", { class: "tiny" }, `Tube ${core.tube_number ?? "—"} · ${colorLabel(core.color)}`),
      ),
      badge(core.status),
    ),
    editable ? h("div", { class: "form-grid" },
      field("Status", selectEl(CORE_STATUS.map((s) => ({ value: s, label: label(s) })), core.status, { name: "status" })),
      field("Peruntukan", h("input", { name: "purpose", value: core.purpose || "", placeholder: "Feeder ODC-A → ODP-01" })),
    ) : null,
    editable
      ? h("div", { class: "field" }, h("label", {}, "Catatan"), h("textarea", { name: "notes" }, core.notes || ""))
      : null,
    !editable ? h("p", { class: "muted" }, "Peran Anda hanya dapat melihat data core.") : null,
    isUsed && editable ? h("p", { class: "help" }, "Core berstatus terpakai dapat diubah, tetapi perubahan status memengaruhi trace jalur.") : null,
    err,
  );

  async function submit(e, close) {
    const btn = e?.currentTarget;
    const old = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Menyimpan…"; }
    err.hidden = true;
    try {
      const data = formData(form);
      await api.patch(`/api/cores/${core.id}`, {
        status: data.status,
        purpose: (data.purpose || "").trim() || null,
        notes: (data.notes || "").trim() || null,
      });
      toast(`Core ${core.number} diperbarui`, "ok");
      onSaved?.();
      return true;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      return false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = old; }
    }
  }

  form.addEventListener("submit", (e) => { e.preventDefault(); });

  const actions = [{ label: editable ? "Batal" : "Tutup", class: "ghost" }];
  if (editable) actions.push({ label: "Simpan", class: "primary", onClick: submit });

  modal({ title: `Core ${core.number} — ${cable.code}`, body: form, actions });
}

/* ── Detail kabel ──────────────────────────────────────────────────────── */

async function renderDetail(el, id) {
  el.replaceChildren(h("div", { class: "loading" }, "Memuat detail kabel"));
  let data;
  try {
    data = await api.get(`/api/cables/${encodeURIComponent(id)}`);
  } catch (ex) {
    el.replaceChildren(
      pageHead("Kabel", "Detail kabel tidak dapat dimuat."),
      h("div", { class: "row", style: { marginBottom: "12px" } },
        h("a", { href: "#/cables", class: "btn sm ghost" }, "← Kembali ke daftar")),
      retryCard(ex.message, () => renderDetail(el, id)),
    );
    return;
  }

  const cable = data.cable || {};
  const from = data.from_node || null;
  const to = data.to_node || null;
  const cores = Array.isArray(data.cores) ? data.cores : [];
  const splitters = Array.isArray(data.splitters) ? data.splitters : [];
  const stats = data.stats || {};

  const count = (s) => cores.filter((c) => c.status === s).length;
  const total = Number(stats.total ?? cores.length) || 0;
  const spare = Number(stats.spare ?? count("spare")) || 0;
  const inService = Number(stats.in_service ?? count("in_service")) || 0;
  const faulty = Number(stats.faulty ?? count("faulty")) || 0;
  const usedPct = stats.used_pct != null
    ? Number(stats.used_pct)
    : (total ? Math.round(((total - spare) / total) * 100) : 0);

  const head = h("div", { class: "page-head" },
    h("div", {},
      h("a", { href: "#/cables", class: "tiny" }, "← Kabel & Core"),
      h("h1", {}, cable.code || `Kabel #${id}`),
      h("p", {}, [
        cable.name || "Tanpa nama",
        label(cable.cable_type),
        cable.owner ? cable.owner : null,
      ].filter(Boolean).join(" · ")),
    ),
    h("div", { class: "actions" },
      badge(cable.status),
      can("noc")
        ? h("button", { class: "btn", type: "button", onclick: () => openCableForm(cable, () => renderDetail(el, id)) }, icon("edit"), "Edit")
        : null,
      can("admin")
        ? h("button", { class: "btn danger", type: "button", onclick: () => deleteCable(cable) }, icon("trash"), "Hapus")
        : null,
    ),
  );

  const statsGrid = h("div", { class: "stat-grid" },
    statCard("Total core", fmtInt(total), `${fmtInt(cable.fiber_count ?? total)} fiber`),
    statCard("Spare", fmtInt(spare), "Siap dipakai"),
    statCard("In service", fmtInt(inService), "Aktif melayani"),
    statCard("Gangguan", fmtInt(faulty), faulty ? "Perlu tindakan" : "Tidak ada gangguan"),
    statCard("Panjang", cable.length_m != null ? `${fmtInt(cable.length_m)} m` : "—", cable.length_m != null ? `${(Number(cable.length_m) / 1000).toFixed(2)} km` : null),
    statCard("Utilisasi", `${usedPct}%`, "Core terpakai", true),
  );

  const colorCounts = {};
  for (const c of cores) colorCounts[c.color] = (colorCounts[c.color] || 0) + 1;

  const coreGrid = cores.length
    ? h("div", { class: "core-grid" }, cores.map((core) => h("button", {
      type: "button",
      class: `core-cell ${core.status}`,
      style: { background: hexOf(core.color), color: textOn(hexOf(core.color)) },
      title: `Core ${core.number} · ${colorLabel(core.color)} · ${label(core.status)}${core.purpose ? ` · ${core.purpose}` : ""}`,
      onclick: () => openCoreModal(core, cable, () => renderDetail(el, id)),
    }, String(core.number))))
    : h("div", { class: "empty" }, "Belum ada core pada kabel ini.");

  const legend = h("div", { class: "core-legend" },
    colors().filter((c) => colorCounts[c.key]).map((c) =>
      h("span", { class: "legend-chip" },
        colorDot(c.key, c.hex),
        c.label,
        h("span", { class: "tiny" }, `×${colorCounts[c.key]}`),
      )),
  );

  const coreSection = h("div", {},
    h("div", { class: "section-head" },
      h("h3", {}, "Core"),
      h("span", { class: "tiny" }, `${fmtInt(cores.length)} core · klik sel untuk mengubah status`),
    ),
    h("div", { class: "card" }, coreGrid, cores.length ? legend : null),
  );

  /* Info kabel */
  const nodeLink = (node, fallbackId) => {
    if (node) return h("a", { href: `#/nodes/${node.id}` }, `${node.code} — ${node.name || ""}`);
    return fallbackId ? `#${fallbackId}` : "—";
  };

  const infoCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Informasi kabel")),
    h("dl", { class: "kv kv-compact" },
      h("dt", {}, "Kode"), h("dd", { class: "mono" }, cable.code || "—"),
      h("dt", {}, "Nama"), h("dd", {}, cable.name || "—"),
      h("dt", {}, "Tipe"), h("dd", {}, label(cable.cable_type)),
      h("dt", {}, "Status"), h("dd", {}, badge(cable.status)),
      h("dt", {}, "Dari"), h("dd", {}, nodeLink(from, cable.from_node_id)),
      h("dt", {}, "Ke"), h("dd", {}, nodeLink(to, cable.to_node_id)),
      h("dt", {}, "Tube"), h("dd", {}, `${fmtInt(cable.tube_count)} tube × ${fmtInt(cable.fibers_per_tube)} core`),
      h("dt", {}, "Panjang"), h("dd", {}, cable.length_m != null ? `${fmtInt(cable.length_m)} m` : "—"),
      h("dt", {}, "Owner"), h("dd", {}, cable.owner || "—"),
      h("dt", {}, "Tanggal pasang"), h("dd", {}, fmtDate(cable.install_date)),
      h("dt", {}, "Catatan"), h("dd", {}, cable.notes || "—"),
    ),
  );

  const hasRoute = typeof cable.route_geojson === "string" && cable.route_geojson.trim();
  let infoGrid;
  if (hasRoute) {
    const mapDiv = h("div", { class: "map-mini", id: `cable-map-${++mapSeq}` });
    const mapCard = h("div", { class: "card" },
      h("div", { class: "card-head" }, h("h3", {}, "Rute kabel"), h("span", { class: "tiny" }, "GeoJSON LineString")),
      mapDiv,
    );
    infoGrid = h("div", { class: "grid cols-2" }, infoCard, mapCard);
    setTimeout(() => initRouteMap(mapDiv, cable.route_geojson, from, to), 30);
  } else {
    infoGrid = h("div", { class: "grid cols-2" }, infoCard, h("div", { class: "card" },
      h("div", { class: "card-head" }, h("h3", {}, "Rute kabel")),
      h("div", { class: "empty" }, "Belum ada rute GeoJSON untuk kabel ini."),
    ));
  }

  el.append(head, statsGrid, coreSection, infoGrid);

  if (splitters.length) {
    const splitterCard = h("div", { class: "card pad-0" }, table({
      columns: [
        { label: "Kode", render: (s) => h("span", { class: "mono" }, s.code) },
        {
          label: "Node",
          render: (s) => (s.node_id
            ? h("a", { href: `#/nodes/${s.node_id}` }, s.node_code || `Node #${s.node_id}`)
            : "—"),
        },
        { label: "Rasio", render: (s) => h("span", { class: "chip" }, `1:${s.ratio}`) },
        {
          label: "Input core",
          render: (s) => {
            if (!s.input_core_id) return "—";
            const num = s.input_core?.number ?? s.input_core_id;
            const cab = s.input_core?.cable_code ? `${s.input_core.cable_code} ` : "";
            return h("span", { class: "mono" }, `${cab}#${num}${s.input_core_side ? ` · ${String(s.input_core_side).toUpperCase()}` : ""}`);
          },
        },
        {
          label: "Output terpakai",
          render: (s) => {
            const outs = Array.isArray(s.outputs) ? s.outputs : [];
            const usedOut = outs.filter((o) => o.core_id || o.port_id).length;
            return h("span", {}, `${usedOut}/${s.ratio}`);
          },
        },
        { label: "Status", render: (s) => badge(s.status) },
      ],
      rows: splitters,
      empty: "Tidak ada splitter.",
    }));
    el.append(
      h("div", { class: "section-head" }, h("h3", {}, "Splitter pada node kabel"), h("span", { class: "tiny" }, "Dipakai core di sisi node kabel")),
      splitterCard,
    );
  }
}

function initRouteMap(div, routeText, from, to) {
  if (!div.isConnected) return;
  const L = window.L;
  if (!L) {
    div.replaceChildren(h("div", { class: "map-empty" }, "Leaflet tidak tersedia. Rute tidak dapat digambar."));
    return;
  }
  try {
    const geo = JSON.parse(routeText);
    if (!geo || geo.type !== "LineString" || !Array.isArray(geo.coordinates) || geo.coordinates.length < 2) {
      div.replaceChildren(h("div", { class: "map-empty" }, "Rute GeoJSON tidak valid atau kurang dari 2 titik."));
      return;
    }
    const latlngs = geo.coordinates
      .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[1])) && Number.isFinite(Number(p[0])))
      .map((p) => [Number(p[1]), Number(p[0])]);
    if (latlngs.length < 2) {
      div.replaceChildren(h("div", { class: "map-empty" }, "Koordinat rute tidak dapat dibaca."));
      return;
    }
    const map = L.map(div, { zoomControl: true, scrollWheelZoom: false });
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      maxZoom: 19, subdomains: "abcd", attribution: "© OpenStreetMap · © CARTO",
    }).addTo(map);
    L.polyline(latlngs, { color: "#22d3ee", weight: 3, opacity: 0.9 }).addTo(map);

    const boundsPoints = latlngs.slice();

    const marker = (node, fallback, fallbackLabel) => {
      let ll = fallback;
      if (node && node.lat != null && node.lng != null && Number.isFinite(Number(node.lat)) && Number.isFinite(Number(node.lng))) {
        ll = [Number(node.lat), Number(node.lng)];
      }
      if (!ll) return;
      boundsPoints.push(ll);
      const m = L.circleMarker(ll, { radius: 6, color: "#34f5c5", weight: 2, fillColor: "#05070d", fillOpacity: 1 }).addTo(map);
      const popup = h("div", {},
        h("strong", {}, node ? node.code : fallbackLabel),
        h("div", { class: "tiny" }, node ? (node.name || "") : ""),
      );
      m.bindPopup(popup);
    };
    marker(from, latlngs[0], "Awal rute");
    marker(to, latlngs[latlngs.length - 1], "Akhir rute");

    map.fitBounds(L.latLngBounds(boundsPoints), { padding: [24, 24], maxZoom: 16 });
    setTimeout(() => map.invalidateSize(), 100);
  } catch (ex) {
    div.replaceChildren(h("div", { class: "map-empty" }, `Rute tidak dapat digambar: ${ex.message}`));
  }
}

async function deleteCable(cable) {
  const ok = await confirmDialog(
    `Hapus kabel ${cable.code}? Seluruh core pada kabel ini ikut terhapus dan tindakan tidak dapat dibatalkan.`,
    { title: "Hapus kabel" },
  );
  if (!ok) return;
  try {
    await api.del(`/api/cables/${cable.id}`);
    toast("Kabel dihapus", "ok");
    router.navigate("/cables", true);
  } catch (ex) {
    toast(ex.message, "err", 6500);
  }
}

/* ── Entry point ───────────────────────────────────────────────────────── */

export default async function render(el, params = {}, hit) {
  if (params && params.id) {
    await renderDetail(el, params.id);
  } else {
    await renderList(el, hit);
  }
}

