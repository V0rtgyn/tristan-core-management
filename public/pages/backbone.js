import { api } from "../assets/api.js";
import {
  h, icon, clear, toast, modal, confirmDialog, table, field, selectEl, formData,
  fmtInt, fmtDT, errorBox, rupiah, badge, label,
} from "../assets/ui.js";
import { can } from "../assets/store.js";

const DEVICE_ROLES = ["core_router", "distribution_router", "switch", "olt", "server", "other"];
const DEVICE_STATUS = ["active", "maintenance", "offline", "retired"];
const SNMP_VERSIONS = ["none", "v1", "v2c", "v3"];
const CIRCUIT_TYPES = ["transit", "peering", "backhaul", "dark_fiber", "internal"];
const CIRCUIT_STATUS = ["planned", "active", "degraded", "down", "retired"];
const PREFIX_SOURCES = ["own", "transit", "ix", "customer"];
const BGP_TYPES = ["transit", "ix", "customer", "internal"];
const BGP_STATUS = ["established", "idle", "connect", "active", "down"];

const errText = (e) => {
  if (e?.status === 403) return "Akses ditolak: peran Anda tidak mengizinkan tindakan ini.";
  return e?.message || "Terjadi kesalahan";
};

const itemsOf = (res) => (Array.isArray(res) ? res : res?.items) || [];

function opts(list, labels) {
  return list.map((v) => ({ value: v, label: labels ? labels[v] || label(v) : label(v) }));
}

function filterRows(items, q, keys) {
  const s = String(q || "").trim().toLowerCase();
  if (!s) return items;
  return items.filter((it) => keys(it).some((v) => String(v ?? "").toLowerCase().includes(s)));
}

function formatMbps(n) {
  if (n === null || n === undefined || n === "") return "—";
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  if (v >= 1000 && v % 1000 === 0) return `${v / 1000} Gbps`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)} Gbps`;
  return `${fmtInt(v)} Mbps`;
}

function loadingCard() {
  return h("div", { class: "card ops-skeleton" },
    h("div", { class: "sk-line w40" }),
    h("div", { class: "sk-line w80" }),
    h("div", { class: "sk-line w70" }),
    h("div", { class: "sk-line w60" }),
  );
}

function retryCard(message, onRetry) {
  return h("div", { class: "card" },
    h("div", { class: "stack" },
      errorBox(message),
      h("div", {}, h("button", { class: "btn sm ghost", type: "button", onclick: onRetry }, "Coba lagi")),
    ),
  );
}

function inputField(name, { label: lbl, value, type = "text", placeholder, help, required, full, min }) {
  const input = h("input", {
    name, type, value: value ?? "", placeholder: placeholder || null,
    required: required || false, min: min ?? null,
  });
  const f = field(lbl, input, help);
  if (full) f.classList.add("full");
  return f;
}

function selectField(name, options, value, { label: lbl, help, full } = {}) {
  const f = field(lbl, selectEl(options, value, { name }), help);
  if (full) f.classList.add("full");
  return f;
}

function textField(name, value, { label: lbl, full, placeholder } = {}) {
  const t = h("textarea", { name, placeholder: placeholder || null });
  t.value = value ?? "";
  const f = field(lbl, t);
  if (full) f.classList.add("full");
  return f;
}

function formModal({ title, fields, onSubmit, submitLabel = "Simpan", wide = true }) {
  const err = h("div", { class: "error-box", hidden: true });
  const form = h("form", { class: "form-grid", novalidate: true },
    ...fields,
    h("div", { class: "full" }, err),
  );
  let m;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    m?.box.querySelector(".modal-foot .btn.primary")?.click();
  });
  m = modal({
    title,
    wide,
    body: form,
    actions: [
      { label: "Batal", class: "ghost" },
      {
        label: submitLabel,
        class: "primary",
        onClick: async () => {
          err.hidden = true;
          const data = formData(form);
          if (data.code !== undefined && !String(data.code || "").trim()) {
            err.textContent = "Kode wajib diisi.";
            err.hidden = false;
            return false;
          }
          try {
            await onSubmit(data);
            toast(submitLabel === "Tambah" ? "Data ditambahkan" : "Data tersimpan", "ok");
            return true;
          } catch (ex) {
            err.textContent = errText(ex);
            err.hidden = false;
            if (ex?.status === 403) toast(errText(ex), "err");
            return false;
          }
        },
      },
    ],
  });
  return m;
}

async function confirmDelete(path, name, after) {
  const ok = await confirmDialog(`Hapus ${name}? Tindakan ini tidak dapat dibatalkan.`);
  if (!ok) return;
  try {
    await api.del(path);
    toast("Data dihapus", "ok");
    after?.();
  } catch (e) {
    toast(errText(e), "err");
  }
}

function actionsCell(editFn, deleteFn) {
  const wrap = h("div", { class: "row-actions" });
  if (editFn && can("noc")) {
    wrap.append(h("button", {
      class: "icon-btn", type: "button", title: "Ubah", "aria-label": "Ubah",
      onclick: (e) => { e.stopPropagation(); editFn(); },
    }, icon("edit")));
  }
  if (deleteFn && can("admin")) {
    wrap.append(h("button", {
      class: "icon-btn danger-icon", type: "button", title: "Hapus", "aria-label": "Hapus",
      onclick: (e) => { e.stopPropagation(); deleteFn(); },
    }, icon("trash")));
  }
  return wrap;
}

function toolbar({ placeholder, onSearch, onNew, newLabel }) {
  const input = h("input", { type: "search", placeholder, "aria-label": placeholder });
  input.addEventListener("input", () => onSearch(input.value));
  return h("div", { class: "ops-toolbar" },
    h("div", { class: "ops-search" }, icon("search"), input),
    h("div", { class: "actions" },
      can("noc") && onNew
        ? h("button", { class: "btn primary sm", type: "button", onclick: onNew }, icon("plus"), newLabel || "Baru")
        : null,
    ),
  );
}

function liveChip(statusData, deviceId) {
  if (!statusData || statusData.configured === false) {
    return h("span", { class: "muted tiny" }, "—");
  }
  const dev = (statusData.devices || []).find((d) => Number(d.device_id) === Number(deviceId));
  if (!dev || dev.up === null || dev.up === undefined) {
    return h("span", { class: "ops-live unknown" }, h("i", {}), "unknown");
  }
  const up = dev.up === true || dev.up === 1 || dev.up === "up";
  return h("span", { class: `ops-live ${up ? "up" : "down"}` }, h("i", {}), up ? "up" : "down");
}

export default async function render(el, params, hit) {
  clear(el);

  const tabFromQuery = hit?.query?.tab;
  let tab = ["devices", "circuits", "prefixes", "bgp"].includes(tabFromQuery) ? tabFromQuery : "devices";
  let seq = 0;

  const cache = { devices: null, nodes: null, status: null };

  const bannerWrap = h("div", { class: "ops-banner" });
  const panel = h("div", { class: "ops-panel" });
  const tabBar = h("div", { class: "tabs" });

  el.append(
    h("div", { class: "page-head" },
      h("div", {},
        h("h1", {}, "Backbone"),
        h("p", {}, "Perangkat, sirkuit, prefix, dan sesi BGP beserta status monitoring."),
      ),
      h("div", { class: "actions" },
        h("button", {
          class: "btn sm ghost", type: "button", id: "backbone-refresh",
          onclick: () => refreshStatus(true),
        }, icon("refresh"), "Refresh status"),
      ),
    ),
    bannerWrap,
    tabBar,
    panel,
  );

  const TABS = [
    { key: "devices", label: "Perangkat" },
    { key: "circuits", label: "Sirkuit" },
    { key: "prefixes", label: "Prefix" },
    { key: "bgp", label: "BGP" },
  ];

  function drawTabs() {
    clear(tabBar);
    for (const t of TABS) {
      tabBar.append(h("button", {
        class: `tab ${t.key === tab ? "active" : ""}`,
        type: "button",
        onclick: () => {
          if (tab === t.key) return;
          tab = t.key;
          drawTabs();
          renderTab();
        },
      }, t.label));
    }
  }

  function renderTab() {
    const token = ++seq;
    if (tab === "devices") devicesTab(token);
    else if (tab === "circuits") circuitsTab(token);
    else if (tab === "prefixes") prefixesTab(token);
    else bgpTab(token);
  }

  // ── Status ──────────────────────────────────────────────────────────────
  async function refreshStatus(showToast) {
    bannerWrap.replaceChildren(loadingCard());
    try {
      const st = await api.get("/api/backbone/status", showToast ? { refresh: 1 } : undefined);
      cache.status = st;
      bannerWrap.replaceChildren(statusBanner(st));
      if (showToast) toast("Status backbone diperbarui", "ok");
      if (tab === "devices") renderTab();
    } catch (e) {
      cache.status = null;
      bannerWrap.replaceChildren(h("div", { class: "card ops-status-banner err" },
        h("div", { class: "ops-status-main" },
          h("span", { class: "ops-status-dot err" }),
          h("div", {},
            h("strong", {}, "Status backbone gagal dimuat"),
            h("p", { class: "tiny" }, errText(e)),
          ),
        ),
        h("button", { class: "btn sm ghost", type: "button", onclick: () => refreshStatus(true) }, "Coba lagi"),
      ));
    }
  }

  function statusBanner(st) {
    const configured = st?.configured !== false;
    const reachable = st?.reachable !== false;
    const cls = !configured ? "idle" : !reachable ? "warn" : "ok";
    const title = !configured
      ? "Prometheus belum dikonfigurasi"
      : !reachable
        ? "Prometheus tidak terjangkau"
        : "Monitoring backbone aktif";
    const sub = !configured
      ? "Isi URL Prometheus di Pengaturan untuk menampilkan status live perangkat."
      : !reachable
        ? "Server monitoring tidak merespons; status perangkat mungkin tidak akurat."
        : st?.checked_at
          ? `Terakhir dicek ${fmtDT(st.checked_at)}`
          : "Status live tersedia.";

    const s = st?.summary || {};
    const devices = Array.isArray(st?.devices) ? st.devices : [];
    const up = Number(s.up ?? devices.filter((d) => d.up === true || d.up === 1 || d.up === "up").length) || 0;
    const down = Number(s.down ?? devices.filter((d) => d.up === false || d.up === 0 || d.up === "down").length) || 0;
    const unknown = Number(s.unknown ?? Math.max(0, devices.length - up - down)) || 0;

    return h("div", { class: `card ops-status-banner ${cls}` },
      h("div", { class: "ops-status-main" },
        h("span", { class: `ops-status-dot ${cls}` }),
        h("div", {},
          h("strong", {}, title),
          h("p", { class: "tiny" }, sub),
        ),
      ),
      configured && reachable
        ? h("div", { class: "ops-health-counts" },
          h("span", { class: "ops-count up" }, h("i", {}), `Up ${fmtInt(up)}`),
          h("span", { class: "ops-count down" }, h("i", {}), `Down ${fmtInt(down)}`),
          h("span", { class: "ops-count unknown" }, h("i", {}), `Unknown ${fmtInt(unknown)}`),
        )
        : h("div", { class: "ops-health-counts" },
          h("span", { class: `chip ${!configured ? "" : "ops-chip-warn"}` }, configured ? "tidak terjangkau" : "belum aktif"),
        ),
      !configured && can("admin")
        ? h("a", { class: "btn sm ghost", href: "#/settings" }, "Pengaturan")
        : null,
    );
  }

  // ── Data helpers ────────────────────────────────────────────────────────
  async function ensureDevices(force) {
    if (cache.devices && !force) return cache.devices;
    const res = await api.get("/api/devices", { limit: 500 });
    cache.devices = itemsOf(res);
    return cache.devices;
  }

  async function ensureNodes() {
    if (cache.nodes) return cache.nodes;
    const res = await api.get("/api/nodes", { limit: 500 });
    cache.nodes = itemsOf(res);
    return cache.nodes;
  }

  function deviceSelectOptions(devices) {
    return [
      { value: "", label: "— pilih perangkat —" },
      ...(devices || []).map((d) => ({ value: d.id, label: `${d.code}${d.name ? " — " + d.name : ""}` })),
    ];
  }

  // ── Devices ─────────────────────────────────────────────────────────────
  async function devicesTab(token) {
    panel.replaceChildren(loadingCard());
    let items;
    try {
      const res = await api.get("/api/devices", { limit: 500 });
      items = itemsOf(res);
      cache.devices = items;
    } catch (e) {
      if (token !== seq) return;
      panel.replaceChildren(retryCard(`Gagal memuat perangkat: ${errText(e)}`, () => devicesTab(++seq)));
      return;
    }
    if (token !== seq) return;

    let q = "";
    const tableWrap = h("div", {});

    const draw = () => {
      const rows = filterRows(items, q, (d) => [d.code, d.name, d.role, d.vendor, d.model, d.mgmt_ip, d.site_code, d.status]);
      tableWrap.replaceChildren(table({
        columns: [
          { label: "Kode", render: (d) => h("span", { class: "mono" }, d.code) },
          { label: "Nama", render: (d) => d.name || "—" },
          { label: "Role", render: (d) => badge("info", label(d.role)) },
          { label: "Vendor / Model", render: (d) => [d.vendor, d.model].filter(Boolean).join(" / ") || "—" },
          { label: "Mgmt IP", render: (d) => d.mgmt_ip ? h("span", { class: "mono" }, d.mgmt_ip) : "—" },
          { label: "Site", render: (d) => d.site_code || d.site_name || "—" },
          { label: "Status", render: (d) => badge(d.status) },
          { label: "Live", render: (d) => liveChip(cache.status, d.id) },
          {
            label: "", cls: "num", render: (d) => actionsCell(
              () => deviceForm(d, () => devicesTab(++seq)),
              () => confirmDelete(`/api/devices/${d.id}`, `perangkat ${d.code}`, () => devicesTab(++seq)),
            ),
          },
        ],
        rows,
        empty: q ? "Tidak ada perangkat yang cocok." : "Belum ada perangkat backbone. Tambahkan perangkat pertama.",
      }));
    };

    panel.replaceChildren(h("div", { class: "card pad-0 ops-tab-card" },
      toolbar({
        placeholder: "Cari kode, nama, IP, vendor…",
        onSearch: (v) => { q = v; draw(); },
        onNew: () => deviceForm(null, () => devicesTab(++seq)),
        newLabel: "Perangkat baru",
      }),
      tableWrap,
    ));
    draw();
  }

  async function deviceForm(device, after) {
    let nodes = [];
    try { nodes = await ensureNodes(); } catch { /* site select opsional */ }
    const nodeOptions = [
      { value: "", label: "— tanpa site —" },
      ...nodes.map((n) => ({ value: n.id, label: `${n.code}${n.name ? " — " + n.name : ""}` })),
    ];

    formModal({
      title: device ? `Ubah perangkat ${device.code}` : "Perangkat baru",
      fields: [
        inputField("code", { label: "Kode", value: device?.code, required: true, placeholder: "RTR-CORE-01" }),
        inputField("name", { label: "Nama", value: device?.name, placeholder: "Core Router Jakarta" }),
        selectField("role", opts(DEVICE_ROLES), device?.role || "core_router", { label: "Role" }),
        inputField("vendor", { label: "Vendor", value: device?.vendor, placeholder: "Cisco / MikroTik / Juniper" }),
        inputField("model", { label: "Model", value: device?.model }),
        inputField("mgmt_ip", { label: "Management IP", value: device?.mgmt_ip, placeholder: "10.0.0.1" }),
        selectField("site_node_id", nodeOptions, device?.site_node_id, { label: "Site node" }),
        selectField("snmp_version", opts(SNMP_VERSIONS, { none: "Tanpa SNMP" }), device?.snmp_version || "v2c", { label: "SNMP" }),
        selectField("status", opts(DEVICE_STATUS), device?.status || "active", { label: "Status" }),
        textField("notes", device?.notes, { label: "Catatan", full: true }),
      ],
      submitLabel: device ? "Simpan" : "Tambah",
      onSubmit: async (data) => {
        const payload = {
          ...data,
          site_node_id: data.site_node_id ? Number(data.site_node_id) : null,
        };
        if (device) await api.patch(`/api/devices/${device.id}`, payload);
        else await api.post("/api/devices", payload);
        cache.devices = null;
        after?.();
      },
    });
  }

  // ── Circuits ────────────────────────────────────────────────────────────
  async function circuitsTab(token) {
    panel.replaceChildren(loadingCard());
    let items = [];
    let devices = [];
    try {
      const [res, devs] = await Promise.all([
        api.get("/api/circuits", { limit: 500 }),
        ensureDevices().catch(() => []),
      ]);
      items = itemsOf(res);
      devices = devs || [];
    } catch (e) {
      if (token !== seq) return;
      panel.replaceChildren(retryCard(`Gagal memuat sirkuit: ${errText(e)}`, () => circuitsTab(++seq)));
      return;
    }
    if (token !== seq) return;

    const devMap = new Map(devices.map((d) => [Number(d.id), d]));
    const devName = (id, code) => {
      if (code) return code;
      const d = devMap.get(Number(id));
      return d ? d.code : id ? `#${id}` : "—";
    };

    let q = "";
    const tableWrap = h("div", {});
    const draw = () => {
      const rows = filterRows(items, q, (c) => [
        c.code, c.name, c.circuit_type, c.provider, c.status,
        devName(c.a_device_id, c.a_device_code), devName(c.z_device_id, c.z_device_code),
      ]);
      tableWrap.replaceChildren(table({
        columns: [
          { label: "Kode", render: (c) => h("span", { class: "mono" }, c.code) },
          { label: "Tipe", render: (c) => badge("info", label(c.circuit_type)) },
          {
            label: "A → Z",
            render: (c) => h("span", { class: "ops-az" },
              h("span", {}, devName(c.a_device_id, c.a_device_code)),
              c.a_interface ? h("small", { class: "mono muted" }, c.a_interface) : null,
              h("span", { class: "ops-arrow" }, "→"),
              h("span", {}, devName(c.z_device_id, c.z_device_code)),
              c.z_interface ? h("small", { class: "mono muted" }, c.z_interface) : null,
            ),
          },
          { label: "Kapasitas", cls: "num mono", render: (c) => formatMbps(c.capacity_mbps ?? c.capacity) },
          { label: "Provider", render: (c) => c.provider || "—" },
          { label: "Biaya", cls: "num", render: (c) => {
            const cost = c.cost_idr ?? c.cost;
            return cost !== null && cost !== undefined ? rupiah(cost) : "—";
          } },
          { label: "Status", render: (c) => badge(c.status) },
          {
            label: "", cls: "num", render: (c) => actionsCell(
              () => circuitForm(c, devices, () => circuitsTab(++seq)),
              () => confirmDelete(`/api/circuits/${c.id}`, `sirkuit ${c.code}`, () => circuitsTab(++seq)),
            ),
          },
        ],
        rows,
        empty: q ? "Tidak ada sirkuit yang cocok." : "Belum ada sirkuit. Tambahkan sirkuit backbone.",
      }));
    };

    panel.replaceChildren(h("div", { class: "card pad-0 ops-tab-card" },
      toolbar({
        placeholder: "Cari kode, provider, perangkat…",
        onSearch: (v) => { q = v; draw(); },
        onNew: () => circuitForm(null, devices, () => circuitsTab(++seq)),
        newLabel: "Sirkuit baru",
      }),
      tableWrap,
    ));
    draw();
  }

  async function circuitForm(circuit, devices, after) {
    if (!devices?.length) {
      try { devices = await ensureDevices(true); } catch { devices = []; }
    }
    const devOptions = deviceSelectOptions(devices || []);

    formModal({
      title: circuit ? `Ubah sirkuit ${circuit.code}` : "Sirkuit baru",
      fields: [
        inputField("code", { label: "Kode", value: circuit?.code, required: true, placeholder: "CKT-BB-001" }),
        selectField("circuit_type", opts(CIRCUIT_TYPES), circuit?.circuit_type || "backhaul", { label: "Tipe" }),
        selectField("a_device_id", devOptions, circuit?.a_device_id || "", { label: "Perangkat A" }),
        inputField("a_interface", { label: "Interface A", value: circuit?.a_interface, placeholder: "TenGigE0/0/0/1" }),
        selectField("z_device_id", deviceSelectOptions(devices || []), circuit?.z_device_id || "", { label: "Perangkat Z" }),
        inputField("z_interface", { label: "Interface Z", value: circuit?.z_interface, placeholder: "TenGigE0/0/0/2" }),
        inputField("capacity_mbps", { label: "Kapasitas (Mbps)", type: "number", min: 0, value: circuit?.capacity_mbps ?? circuit?.capacity }),
        inputField("provider", { label: "Provider", value: circuit?.provider, placeholder: "Telia / Moratel" }),
        inputField("cost_idr", { label: "Biaya (IDR / bulan)", type: "number", min: 0, value: circuit?.cost_idr ?? circuit?.cost }),
        inputField("install_date", { label: "Tanggal pasang", type: "date", value: circuit?.install_date ? String(circuit.install_date).slice(0, 10) : "" }),
        selectField("status", opts(CIRCUIT_STATUS), circuit?.status || "active", { label: "Status" }),
        textField("notes", circuit?.notes, { label: "Catatan", full: true }),
      ],
      submitLabel: circuit ? "Simpan" : "Tambah",
      onSubmit: async (data) => {
        const payload = {
          ...data,
          a_device_id: data.a_device_id ? Number(data.a_device_id) : null,
          z_device_id: data.z_device_id ? Number(data.z_device_id) : null,
        };
        if (circuit) await api.patch(`/api/circuits/${circuit.id}`, payload);
        else await api.post("/api/circuits", payload);
        after?.();
      },
    });
  }

  // ── Prefixes ────────────────────────────────────────────────────────────
  async function prefixesTab(token) {
    panel.replaceChildren(loadingCard());
    let items;
    try {
      const res = await api.get("/api/prefixes", { limit: 500 });
      items = itemsOf(res);
    } catch (e) {
      if (token !== seq) return;
      panel.replaceChildren(retryCard(`Gagal memuat prefix: ${errText(e)}`, () => prefixesTab(++seq)));
      return;
    }
    if (token !== seq) return;

    let q = "";
    const tableWrap = h("div", {});
    const draw = () => {
      const rows = filterRows(items, q, (p) => [p.prefix, p.vrf, p.source, p.asn, p.description]);
      tableWrap.replaceChildren(table({
        columns: [
          { label: "Prefix", render: (p) => h("span", { class: "mono" }, p.prefix) },
          { label: "VRF", render: (p) => p.vrf || h("span", { class: "muted" }, "default") },
          { label: "Sumber", render: (p) => p.source ? badge("info", label(p.source)) : "—" },
          { label: "ASN", cls: "num mono", render: (p) => p.asn ? `AS${p.asn}` : "—" },
          { label: "Deskripsi", render: (p) => p.description || "—" },
          {
            label: "", cls: "num", render: (p) => actionsCell(
              () => prefixForm(p, () => prefixesTab(++seq)),
              () => confirmDelete(`/api/prefixes/${p.id}`, `prefix ${p.prefix}`, () => prefixesTab(++seq)),
            ),
          },
        ],
        rows,
        empty: q ? "Tidak ada prefix yang cocok." : "Belum ada prefix terdaftar.",
      }));
    };

    panel.replaceChildren(h("div", { class: "card pad-0 ops-tab-card" },
      toolbar({
        placeholder: "Cari prefix, VRF, ASN…",
        onSearch: (v) => { q = v; draw(); },
        onNew: () => prefixForm(null, () => prefixesTab(++seq)),
        newLabel: "Prefix baru",
      }),
      tableWrap,
    ));
    draw();
  }

  function prefixForm(prefix, after) {
    formModal({
      title: prefix ? `Ubah prefix ${prefix.prefix}` : "Prefix baru",
      fields: [
        inputField("prefix", { label: "Prefix (CIDR)", value: prefix?.prefix, required: true, placeholder: "103.10.20.0/24" }),
        inputField("vrf", { label: "VRF", value: prefix?.vrf, placeholder: "default" }),
        selectField("source", opts(PREFIX_SOURCES), prefix?.source || "own", { label: "Sumber" }),
        inputField("asn", { label: "ASN", type: "number", min: 0, value: prefix?.asn, placeholder: "64512" }),
        textField("description", prefix?.description, { label: "Deskripsi", full: true, placeholder: "Alokasi pelanggan / transit" }),
      ],
      submitLabel: prefix ? "Simpan" : "Tambah",
      onSubmit: async (data) => {
        const payload = { ...data, asn: data.asn ? Number(data.asn) : null };
        if (prefix) await api.patch(`/api/prefixes/${prefix.id}`, payload);
        else await api.post("/api/prefixes", payload);
        after?.();
      },
    });
  }

  // ── BGP ─────────────────────────────────────────────────────────────────
  async function bgpTab(token) {
    panel.replaceChildren(loadingCard());
    let items = [];
    let devices = [];
    try {
      const [res, devs] = await Promise.all([
        api.get("/api/bgp-peers", { limit: 500 }),
        ensureDevices().catch(() => []),
      ]);
      items = itemsOf(res);
      devices = devs || [];
    } catch (e) {
      if (token !== seq) return;
      panel.replaceChildren(retryCard(`Gagal memuat BGP peer: ${errText(e)}`, () => bgpTab(++seq)));
      return;
    }
    if (token !== seq) return;

    const devMap = new Map(devices.map((d) => [Number(d.id), d]));
    const devName = (id, code) => code || devMap.get(Number(id))?.code || (id ? `#${id}` : "—");

    let q = "";
    const tableWrap = h("div", {});
    const draw = () => {
      const rows = filterRows(items, q, (b) => [
        b.name, b.peer_as, b.peer_ip, b.session_type, b.type, b.status,
        devName(b.device_id, b.device_code),
      ]);
      tableWrap.replaceChildren(table({
        columns: [
          { label: "Perangkat", render: (b) => h("span", { class: "mono" }, devName(b.device_id, b.device_code)) },
          { label: "Nama", render: (b) => b.name || "—" },
          { label: "Peer AS", cls: "num mono", render: (b) => b.peer_as ? `AS${b.peer_as}` : "—" },
          { label: "Peer IP", render: (b) => b.peer_ip ? h("span", { class: "mono" }, b.peer_ip) : "—" },
          { label: "Tipe", render: (b) => badge(b.session_type === "ix" ? "violet" : "info", label(b.session_type || b.type)) },
          { label: "Status", render: (b) => badge(b.status) },
          { label: "Prefix", cls: "num mono", render: (b) => b.prefix_count !== null && b.prefix_count !== undefined ? fmtInt(b.prefix_count) : "—" },
          {
            label: "", cls: "num", render: (b) => actionsCell(
              () => bgpForm(b, devices, () => bgpTab(++seq)),
              () => confirmDelete(`/api/bgp-peers/${b.id}`, `peer ${b.name || b.peer_ip}`, () => bgpTab(++seq)),
            ),
          },
        ],
        rows,
        empty: q ? "Tidak ada peer yang cocok." : "Belum ada sesi BGP.",
      }));
    };

    panel.replaceChildren(h("div", { class: "card pad-0 ops-tab-card" },
      toolbar({
        placeholder: "Cari nama, peer AS, IP…",
        onSearch: (v) => { q = v; draw(); },
        onNew: () => bgpForm(null, devices, () => bgpTab(++seq)),
        newLabel: "Peer baru",
      }),
      tableWrap,
    ));
    draw();
  }

  async function bgpForm(peer, devices, after) {
    if (!devices?.length) {
      try { devices = await ensureDevices(true); } catch { devices = []; }
    }
    formModal({
      title: peer ? `Ubah peer ${peer.name || peer.peer_ip}` : "BGP peer baru",
      fields: [
        selectField("device_id", deviceSelectOptions(devices || []), peer?.device_id || "", { label: "Perangkat", full: true }),
        inputField("name", { label: "Nama", value: peer?.name, placeholder: "Transit Telia" }),
        inputField("peer_as", { label: "Peer AS", type: "number", min: 0, value: peer?.peer_as, placeholder: "64512" }),
        inputField("peer_ip", { label: "Peer IP", value: peer?.peer_ip, placeholder: "103.10.20.1" }),
        selectField("session_type", opts(BGP_TYPES), peer?.session_type || peer?.type || "transit", { label: "Tipe sesi" }),
        selectField("status", opts(BGP_STATUS), peer?.status || "established", { label: "Status" }),
        inputField("prefix_count", { label: "Jumlah prefix", type: "number", min: 0, value: peer?.prefix_count }),
        textField("notes", peer?.notes, { label: "Catatan", full: true }),
      ],
      submitLabel: peer ? "Simpan" : "Tambah",
      onSubmit: async (data) => {
        const payload = {
          ...data,
          device_id: data.device_id ? Number(data.device_id) : null,
          peer_as: data.peer_as ? Number(data.peer_as) : null,
        };
        if (peer) await api.patch(`/api/bgp-peers/${peer.id}`, payload);
        else await api.post("/api/bgp-peers", payload);
        after?.();
      },
    });
  }

  // ── Start ───────────────────────────────────────────────────────────────
  drawTabs();
  refreshStatus(false);
  renderTab();
}
