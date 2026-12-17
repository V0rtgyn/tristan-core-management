import { api } from "../assets/api.js";
import {
  h, icon, toast, table, errorBox, fmtInt, selectEl,
} from "../assets/ui.js";

const num = (v) => (v === null || v === undefined || v === "" ? 0 : Number(v) || 0);
const pctOf = (used, total) => (total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0);
const fmtPct = (p) => `${(Math.round(p * 10) / 10).toLocaleString("id-ID")}%`;
const dash = (v) => (v === null || v === undefined || v === "" ? "—" : v);

function statCard(label, value, hint, accent = false) {
  return h("div", { class: `card stat${accent ? " accent" : ""}` },
    h("div", { class: "label" }, label),
    h("div", { class: "value" }, value),
    hint ? h("div", { class: "hint" }, hint) : null,
  );
}

// Bar utilisasi: hijau <70, amber 70–90, merah >90.
function utilBar(pct) {
  const p = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  const tone = p > 90 ? "red" : p >= 70 ? "amber" : "green";
  const bar = h("div", { class: `util-bar ${tone}`, role: "progressbar", "aria-valuenow": Math.round(p), "aria-valuemin": "0", "aria-valuemax": "100" },
    h("i", { style: { width: `${p}%` } }),
  );
  return h("div", { class: "util" }, bar, h("span", { class: "util-pct" }, fmtPct(p)));
}

function codeLink(href, text) {
  if (href) return h("a", { href, class: "mono" }, text);
  return h("span", { class: "mono" }, text);
}

export default async function render(el, params, hit) {
  el.replaceChildren();

  const summaryWrap = h("div", { class: "grid cols-4 report-summary" });
  const capBody = h("div", {});
  const tabsEl = h("div", { class: "tabs", role: "tablist" });
  const capNote = h("div", { class: "tiny report-note" },
    "Diurutkan dari yang paling penuh. Utilisasi hijau <70%, amber 70–90%, merah >90%.");

  let capacity = { cables: [], odps: [], splitters: [] };
  let activeTab = "cables";

  const TABS = [
    { key: "cables", label: "Kabel" },
    { key: "odps", label: "ODP" },
    { key: "splitters", label: "Splitter" },
  ];

  const pageHead = h("div", { class: "page-head" },
    h("div", {},
      h("h1", {}, "Laporan"),
      h("p", {}, "Kapasitas jaringan, analisis dampak gangguan, dan export data."),
    ),
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "button", onclick: refresh }, icon("refresh"), "Muat ulang"),
    ),
  );

  /* ── Ringkasan ────────────────────────────────────────────────────────── */
  async function loadSummary() {
    summaryWrap.replaceChildren(h("div", { class: "card", style: { gridColumn: "1 / -1" } },
      h("div", { class: "loading" }, "Memuat ringkasan")));
    try {
      const data = await api.get("/api/reports/summary");
      const counts = data.counts || {};
      const cap = data.capacity || {};
      const coreTotal = num(cap.core_total ?? counts.cores);
      const coreUsed = num(cap.core_used);
      const coreSpare = cap.core_spare != null ? num(cap.core_spare) : Math.max(0, coreTotal - coreUsed);
      const odpTotal = num(cap.odp_ports_total);
      const odpUsed = num(cap.odp_ports_used);
      const odpFree = Math.max(0, odpTotal - odpUsed);

      summaryWrap.replaceChildren(
        statCard("Core fiber terpakai", `${fmtInt(coreUsed)} / ${fmtInt(coreTotal)}`,
          `${fmtInt(coreSpare)} spare · ${fmtPct(pctOf(coreUsed, coreTotal))} terpakai`, true),
        statCard("Port ODP terpakai", `${fmtInt(odpUsed)} / ${fmtInt(odpTotal)}`,
          `${fmtInt(odpFree)} port kosong · ${fmtPct(pctOf(odpUsed, odpTotal))} terpakai`),
        statCard("Kabel", fmtInt(counts.cables), `${fmtInt(counts.nodes)} node terdaftar`),
        statCard("Pelanggan", fmtInt(counts.customers), `${fmtInt(counts.devices)} perangkat backbone`),
      );
    } catch (ex) {
      summaryWrap.replaceChildren(h("div", { style: { gridColumn: "1 / -1" } }, errorBox(ex.message)));
    }
  }

  /* ── Kapasitas ────────────────────────────────────────────────────────── */
  function renderTabs() {
    tabsEl.replaceChildren(...TABS.map((t) =>
      h("button", {
        class: `tab${activeTab === t.key ? " active" : ""}`,
        type: "button", role: "tab", "aria-selected": activeTab === t.key ? "true" : "false",
        onclick: () => { activeTab = t.key; renderTabs(); renderCapacityTable(); },
      }, t.label),
    ));
  }

  function renderCapacityTable() {
    const rows = capacity[activeTab] || [];
    if (activeTab === "cables") {
      capBody.replaceChildren(table({
        columns: [
          { label: "Kode", render: (r) => codeLink(r.id != null ? `#/cables/${r.id}` : null, dash(r.code)) },
          { label: "Nama", render: (r) => dash(r.name) },
          { label: "Core", cls: "num", render: (r) => fmtInt(num(r.fiber_count ?? r.cores_total ?? r.total)) },
          { label: "Terpakai", cls: "num", render: (r) => fmtInt(num(r.used ?? r.cores_used)) },
          { label: "Spare", cls: "num", render: (r) => {
            const total = num(r.fiber_count ?? r.cores_total ?? r.total);
            const used = num(r.used ?? r.cores_used);
            return fmtInt(r.spare ?? r.cores_spare ?? Math.max(0, total - used));
          } },
          { label: "Utilisasi", render: (r) => {
            const total = num(r.fiber_count ?? r.cores_total ?? r.total);
            const used = num(r.used ?? r.cores_used);
            return utilBar(r.used_pct != null ? num(r.used_pct) : pctOf(used, total));
          } },
        ],
        rows,
        empty: "Belum ada data kabel.",
      }));
    } else if (activeTab === "odps") {
      capBody.replaceChildren(table({
        columns: [
          { label: "Kode", render: (r) => codeLink(r.id != null || r.node_id != null ? `#/nodes/${r.node_id ?? r.id}` : null, dash(r.code)) },
          { label: "Nama", render: (r) => dash(r.name) },
          { label: "Port", cls: "num", render: (r) => fmtInt(num(r.ports_total ?? r.total)) },
          { label: "Terpakai", cls: "num", render: (r) => fmtInt(num(r.ports_used ?? r.used)) },
          { label: "Kosong", cls: "num", render: (r) => {
            const total = num(r.ports_total ?? r.total);
            const used = num(r.ports_used ?? r.used);
            return fmtInt(r.ports_free ?? Math.max(0, total - used));
          } },
          { label: "Utilisasi", render: (r) => {
            const total = num(r.ports_total ?? r.total);
            const used = num(r.ports_used ?? r.used);
            return utilBar(r.used_pct != null ? num(r.used_pct) : pctOf(used, total));
          } },
        ],
        rows,
        empty: "Belum ada data ODP.",
      }));
    } else {
      capBody.replaceChildren(table({
        columns: [
          { label: "Kode", render: (r) => h("span", { class: "mono" }, dash(r.code)) },
          { label: "Node", render: (r) => dash(r.node ?? r.node_code ?? r.node_name) },
          { label: "Rasio", render: (r) => dash(r.ratio) },
          { label: "Output", cls: "num", render: (r) => {
            const used = num(r.outputs_used ?? r.used);
            const total = num(r.outputs_total ?? r.total);
            return `${fmtInt(used)} / ${fmtInt(total)}`;
          } },
          { label: "Utilisasi", render: (r) => {
            const used = num(r.outputs_used ?? r.used);
            const total = num(r.outputs_total ?? r.total);
            return utilBar(r.used_pct != null ? num(r.used_pct) : pctOf(used, total));
          } },
        ],
        rows,
        empty: "Belum ada data splitter.",
      }));
    }
  }

  async function loadCapacity() {
    capBody.replaceChildren(h("div", { class: "loading" }, "Memuat kapasitas"));
    try {
      const data = await api.get("/api/reports/capacity");
      capacity = {
        cables: Array.isArray(data.cables) ? data.cables : [],
        odps: Array.isArray(data.odps) ? data.odps : [],
        splitters: Array.isArray(data.splitters) ? data.splitters : [],
      };
      renderTabs();
      renderCapacityTable();
    } catch (ex) {
      capBody.replaceChildren(errorBox(ex.message));
    }
  }

  /* ── Analisis dampak gangguan ─────────────────────────────────────────── */
  const typeSel = selectEl([
    { value: "cable", label: "Kabel" },
    { value: "core", label: "Core" },
    { value: "node", label: "Node" },
  ], "cable", { "aria-label": "Jenis entitas" });

  const entWrap = h("div", { class: "impact-entities" });
  const impactBtn = h("button", { class: "btn primary", type: "button", disabled: true }, "Analisis dampak");
  const impactOut = h("div", { class: "impact-result-slot" });

  let cables = [];
  let nodes = [];
  let listsError = null;

  function entityField(labelText, input) {
    return h("div", { class: "field" }, h("label", {}, labelText), input);
  }

  function cableOptions() {
    return [{ value: "", label: "— Pilih kabel —" }].concat(
      cables.map((c) => ({ value: c.id, label: `${c.code}${c.name ? " — " + c.name : ""}` })),
    );
  }

  function renderEntities() {
    const type = typeSel.value;
    entWrap.replaceChildren();
    impactBtn.disabled = true;
    impactOut.replaceChildren();
    const onPick = () => { impactOut.replaceChildren(); };
    if (listsError) {
      entWrap.append(h("p", { class: "tiny" }, `Daftar entitas belum bisa dimuat: ${listsError}`));
      return;
    }
    if (type === "node") {
      const sel = selectEl([{ value: "", label: "— Pilih node —" }].concat(
        nodes.map((n) => ({ value: n.id, label: `${n.code}${n.name ? " — " + n.name : ""} (${n.kind || "node"})` })),
      ), "", { "data-role": "node", "aria-label": "Pilih node" });
      sel.addEventListener("change", () => { impactBtn.disabled = !sel.value; onPick(); });
      entWrap.append(entityField("Node", sel));
    } else if (type === "cable") {
      const sel = selectEl([{ value: "", label: "— Pilih kabel —" }].concat(
        cables.map((c) => ({ value: c.id, label: `${c.code}${c.name ? " — " + c.name : ""}` })),
      ), "", { "data-role": "cable", "aria-label": "Pilih kabel" });
      sel.addEventListener("change", () => { impactBtn.disabled = !sel.value; onPick(); });
      entWrap.append(entityField("Kabel", sel));
    } else {
      const cableSel = selectEl(cableOptions(), "", { "data-role": "core-cable", "aria-label": "Kabel untuk core" });
      const coreSel = h("select", { "data-role": "core", disabled: true, "aria-label": "Pilih core" },
        h("option", { value: "" }, "Pilih kabel dulu"));
      cableSel.addEventListener("change", async () => {
        impactBtn.disabled = true;
        onPick();
        coreSel.disabled = true;
        coreSel.replaceChildren(h("option", { value: "" }, "Memuat core…"));
        if (!cableSel.value) {
          coreSel.replaceChildren(h("option", { value: "" }, "Pilih kabel dulu"));
          return;
        }
        try {
          const d = await api.get(`/api/cables/${cableSel.value}`);
          const cores = Array.isArray(d.cores) ? d.cores : [];
          coreSel.replaceChildren(h("option", { value: "" }, cores.length ? "— Pilih core —" : "Tidak ada core"),
            ...cores.map((c) => h("option", { value: c.id },
              `Core ${c.number}${c.color ? " · " + c.color : ""}${c.status ? " · " + c.status : ""}`)));
          coreSel.disabled = !cores.length;
        } catch (ex) {
          coreSel.replaceChildren(h("option", { value: "" }, "Gagal memuat core"));
          coreSel.disabled = true;
          entWrap.append(h("p", { class: "tiny" }, ex.message));
        }
      });
      coreSel.addEventListener("change", () => { impactBtn.disabled = !coreSel.value; onPick(); });
      entWrap.append(entityField("Kabel", cableSel), entityField("Core", coreSel));
    }
  }

  function impactPayload() {
    const type = typeSel.value;
    const el = type === "cable"
      ? entWrap.querySelector('[data-role="cable"]')
      : type === "node"
        ? entWrap.querySelector('[data-role="node"]')
        : entWrap.querySelector('[data-role="core"]');
    if (!el || !el.value) return null;
    return {
      cable: { cable_id: el.value },
      node: { node_id: el.value },
      core: { core_id: el.value },
    }[type];
  }

  function renderImpact(data) {
    const list = Array.isArray(data.affected) ? data.affected : [];
    const count = data.count != null ? data.count : list.length;
    impactOut.replaceChildren(
      h("div", { class: "impact-result" },
        h("div", { class: "impact-head" },
          h("strong", {}, `${fmtInt(count)} pelanggan terdampak`),
          h("span", { class: "tiny" }, "Ditinjau dari port ODP → core → splitter → OLT"),
        ),
        list.length
          ? table({
              columns: [
                { label: "Pelanggan", render: (r) => {
                  const code = r.code ?? r.customer_code ?? r.customer ?? "—";
                  const name = r.name ?? r.customer_name;
                  const href = `#/customers?q=${encodeURIComponent(code)}`;
                  return h("div", {},
                    h("a", { href }, h("span", { class: "mono" }, code)),
                    name ? h("div", { class: "tiny" }, name) : null,
                  );
                } },
                { label: "Telepon", render: (r) => dash(r.phone ?? r.customer_phone) },
                { label: "Port", render: (r) => h("span", { class: "mono" }, dash(r.port_name ?? r.port)) },
                { label: "Node", render: (r) => dash(r.node_code ?? r.node_name ?? r.node) },
                { label: "", cls: "num", render: (r) => {
                  const id = r.id ?? r.customer_id;
                  return id != null
                    ? h("a", { class: "btn sm ghost", href: `#/trace?customer_id=${id}` }, "Trace")
                    : "—";
                } },
              ],
              rows: list,
            })
          : h("div", { class: "empty" }, "Tidak ada pelanggan terdampak pada entitas ini."),
      ),
    );
  }

  impactBtn.addEventListener("click", async () => {
    const payload = impactPayload();
    if (!payload) return;
    impactBtn.disabled = true;
    const label = impactBtn.textContent;
    impactBtn.textContent = "Menganalisis…";
    impactOut.replaceChildren(h("div", { class: "loading" }, "Menghitung pelanggan terdampak"));
    try {
      const data = await api.get("/api/reports/impact", payload);
      renderImpact(data);
    } catch (ex) {
      impactOut.replaceChildren(errorBox(ex.message));
    } finally {
      impactBtn.disabled = false;
      impactBtn.textContent = label;
    }
  });

  typeSel.addEventListener("change", renderEntities);

  async function loadEntityLists() {
    listsError = null;
    try {
      const [cabRes, nodeRes] = await Promise.all([
        api.get("/api/cables", { limit: 500 }),
        api.get("/api/nodes", { limit: 500 }),
      ]);
      cables = Array.isArray(cabRes.items) ? cabRes.items : [];
      nodes = Array.isArray(nodeRes.items) ? nodeRes.items : [];
    } catch (ex) {
      listsError = ex.message;
    }
    renderEntities();
  }

  const impactCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Analisis dampak gangguan")),
    h("p", { class: "tiny", style: { marginBottom: "12px" } },
      "Pilih kabel, core, atau node untuk melihat pelanggan yang berpotensi terdampak."),
    h("div", { class: "impact-form" },
      entityField("Jenis entitas", typeSel),
      entWrap,
      h("div", {}, impactBtn),
    ),
    impactOut,
  );

  /* ── Export CSV ───────────────────────────────────────────────────────── */
  const EXPORTS = [
    { entity: "cables", label: "Kabel" },
    { entity: "cores", label: "Core" },
    { entity: "customers", label: "Pelanggan" },
    { entity: "nodes", label: "Node" },
    { entity: "splices", label: "Splice" },
    { entity: "ports", label: "Port" },
  ];

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }

  async function downloadCsv(entity, btn) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Mengunduh…";
    try {
      const res = await fetch(
        `/api/reports/export?entity=${encodeURIComponent(entity)}&format=csv`,
        { credentials: "same-origin" },
      );
      if (!res.ok) {
        let msg = `Gagal mengunduh (HTTP ${res.status})`;
        try {
          const data = await res.json();
          if (data?.error?.message) msg = data.error.message;
        } catch { /* respons bukan JSON */ }
        throw new Error(msg);
      }
      const blob = await res.blob();
      let filename = `alinea-core-${entity}-${stamp()}.csv`;
      const cd = res.headers.get("content-disposition") || "";
      const m = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd);
      if (m) {
        try { filename = decodeURIComponent(m[1].replace(/"/g, "").trim()); } catch { /* pakai default */ }
      }
      const url = URL.createObjectURL(blob);
      const a = h("a", { href: url, download: filename, style: { display: "none" } });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast(`Export ${entity}.csv diunduh`, "ok");
    } catch (ex) {
      toast(ex.message || "Gagal mengunduh CSV", "err");
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  const exportCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Export CSV")),
    h("p", { class: "tiny", style: { marginBottom: "12px" } },
      "Unduh data inventaris dalam format CSV (UTF-8) untuk laporan atau arsip."),
    h("div", { class: "export-grid" },
      EXPORTS.map((x) => h("button", {
        class: "btn sm", type: "button",
        onclick: (e) => downloadCsv(x.entity, e.currentTarget),
      }, icon("report"), ` ${x.label}`)),
    ),
  );

  function refresh() {
    loadSummary();
    loadCapacity();
  }

  el.append(
    pageHead,
    summaryWrap,
    h("div", { class: "card report-tabs-card", style: { marginTop: "16px" } },
      h("div", { class: "card-head" },
        h("h3", {}, "Kapasitas & utilisasi"),
        h("div", { class: "actions" },
          h("button", { class: "btn sm ghost", type: "button", onclick: loadCapacity }, icon("refresh"), "Muat ulang"),
        ),
      ),
      tabsEl,
      capBody,
      capNote,
    ),
    h("div", { class: "grid cols-2", style: { marginTop: "16px" } }, impactCard, exportCard),
  );

  renderTabs();
  await Promise.all([loadSummary(), loadCapacity(), loadEntityLists()]);
}
