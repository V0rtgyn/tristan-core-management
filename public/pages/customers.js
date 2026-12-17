import { api } from "../assets/api.js";
import { can } from "../assets/store.js";
import {
  h, clear, icon, badge, table, modal, confirmDialog, toast,
  fmtInt, fmtDate, label, loading, errorBox, debounce, selectEl, field, formData, pager,
} from "../assets/ui.js";

const STATUS_OPTIONS = [
  { value: "", label: "Semua status" },
  { value: "active", label: "Aktif" },
  { value: "prospect", label: "Prospek" },
  { value: "isolated", label: "Isolasi" },
  { value: "terminated", label: "Berhenti" },
];

const TRACE_STATUS = { ok: "OK", warn: "Warn", incomplete: "Belum lengkap" };

function errText(e) {
  let msg = e?.message || "Terjadi kesalahan";
  const d = e?.details;
  if (d && typeof d === "object" && !Array.isArray(d)) {
    const parts = Object.entries(d).map(([k, v]) => `${k}: ${v}`);
    if (parts.length) msg += ` (${parts.join(", ")})`;
  }
  return msg;
}

function kv(entries) {
  const dl = h("dl", { class: "kv" });
  for (const [k, v] of entries) {
    dl.append(h("dt", {}, k));
    dl.append(h("dd", {}, v === null || v === undefined || v === "" ? "—" : v));
  }
  return dl;
}

export default async function render(el, params, hit) {
  // ── State ───────────────────────────────────────────────────────────────
  let q = hit?.query?.q ? String(hit.query.q) : "";
  let status = "";
  let odpId = "";
  let offset = 0;
  let total = 0;
  const limit = 50;

  // ── Header ──────────────────────────────────────────────────────────────
  const head = h("div", { class: "page-head" },
    h("div", {},
      h("h1", {}, "Pelanggan"),
      h("p", {}, "Data pelanggan FTTH, paket, port ODP terpasang, dan jalur trace-nya."),
    ),
  );

  // ── Toolbar ─────────────────────────────────────────────────────────────
  const searchInput = h("input", {
    type: "search", value: q, placeholder: "Cari kode, nama, telepon, alamat…",
    "aria-label": "Cari pelanggan",
  });
  const statusSelect = selectEl(STATUS_OPTIONS, status, { "aria-label": "Filter status" });
  const odpSel = h("select", { "aria-label": "Filter ODP" });
  odpSel.append(h("option", { value: "" }, "Semua ODP"));

  const newBtn = can("noc")
    ? h("button", { class: "btn primary cust-new", type: "button" },
      icon("plus"), "Pelanggan baru")
    : null;
  if (newBtn) newBtn.addEventListener("click", () => openForm(null));

  const syncBtn = can("noc")
    ? h("button", { class: "btn ghost", type: "button" },
      icon("refresh"), "Sinkron RLRadius")
    : null;
  if (syncBtn) syncBtn.addEventListener("click", () => openSync());

  const toolbar = h("div", { class: "card cust-toolbar" },
    h("div", { class: "cust-toolbar-row" },
      h("div", { class: "cust-search" }, icon("search"), searchInput),
      statusSelect,
      odpSel,
      newBtn,
      syncBtn,
    ),
  );

  const tableWrap = h("div", {});
  const pagerWrap = h("div", {});
  const tableCard = h("div", { class: "card pad-0 cust-table-card" }, tableWrap, pagerWrap);

  el.replaceChildren(head, toolbar, tableCard);
  loading(tableWrap, "Memuat pelanggan");

  // ── Filters ─────────────────────────────────────────────────────────────
  searchInput.addEventListener("input", debounce(() => {
    q = searchInput.value.trim();
    offset = 0;
    load();
  }, 320));

  statusSelect.addEventListener("change", () => {
    status = statusSelect.value;
    offset = 0;
    load();
  });

  odpSel.addEventListener("change", () => {
    odpId = odpSel.value;
    offset = 0;
    load();
  });

  api.get("/api/nodes", { kind: "odp", limit: 500 })
    .then((d) => {
      for (const n of d.items || []) {
        odpSel.append(h("option", { value: String(n.id) }, `${n.code} — ${n.name}`));
      }
      odpSel.value = odpId;
    })
    .catch(() => { /* filter ODP tetap opsional */ });

  // ── List ────────────────────────────────────────────────────────────────
  function emptyText() {
    return (q || status || odpId)
      ? "Tidak ada pelanggan yang cocok dengan filter."
      : "Belum ada pelanggan. Tambahkan pelanggan baru untuk mulai.";
  }

  function columns() {
    return [
      { label: "Kode", render: (r) => h("span", { class: "mono" }, r.code) },
      {
        label: "Nama",
        render: (r) => h("div", { class: "cust-name" },
          h("strong", {}, r.name),
          r.address ? h("div", { class: "tiny cust-addr" }, r.address) : null,
        ),
      },
      {
        label: "Paket / Bandwidth",
        render: (r) => r.package_name || r.bandwidth_mbps
          ? h("div", {},
            r.package_name ? h("div", {}, r.package_name) : null,
            r.bandwidth_mbps ? h("div", { class: "tiny" }, `${fmtInt(r.bandwidth_mbps)} Mbps`) : null,
          )
          : h("span", { class: "muted" }, "—"),
      },
      {
        label: "Port / Node",
        render: (r) => r.port_name
          ? h("div", {},
            h("span", { class: "mono" }, r.port_name),
            r.node_code ? h("div", { class: "tiny" }, r.node_code) : null,
          )
          : h("span", { class: "badge idle" }, "Belum terpasang"),
      },
      { label: "Status", render: (r) => badge(r.status) },
      {
        label: "Telepon",
        render: (r) => r.phone
          ? h("a", { href: `tel:${r.phone}` }, r.phone)
          : h("span", { class: "muted" }, "—"),
      },
    ];
  }

  async function load() {
    loading(tableWrap, "Memuat pelanggan");
    clear(pagerWrap);
    try {
      const data = await api.get("/api/customers", {
        q: q || undefined,
        status: status || undefined,
        odp_id: odpId || undefined,
        limit,
        offset,
      });
      total = Number(data.total) || 0;
      const rows = data.items || [];
      if (!rows.length && offset > 0 && total > 0) {
        offset = Math.max(0, offset - limit);
        return load();
      }
      clear(tableWrap);
      tableWrap.append(table({
        columns: columns(),
        rows,
        onRow: openDetail,
        empty: emptyText(),
      }));
      pagerWrap.append(pager({
        total, limit, offset,
        onChange: (o) => { offset = o; load(); },
      }));
    } catch (e) {
      clear(tableWrap);
      tableWrap.append(h("div", { class: "cust-error" },
        errorBox(errText(e)),
        e.status === 403
          ? h("p", { class: "tiny" }, "Anda tidak memiliki akses untuk melihat data pelanggan.")
          : null,
      ));
    }
  }

  // ── Detail ──────────────────────────────────────────────────────────────
  function miniTrace(trace, traceErr) {
    const box = h("div", { class: "cust-trace" });
    if (trace && Array.isArray(trace.hops)) {
      box.append(h("div", { class: "row" },
        badge(trace.status, TRACE_STATUS[trace.status] || label(trace.status)),
        h("span", { class: "chip" }, `${Number(trace.total_loss_db || 0).toFixed(2)} dB`),
        h("span", { class: "chip" }, `${fmtInt(trace.hops.length)} hop`),
      ));
      box.append(h("div", { class: "tiny" },
        "Berhenti di: ", trace.terminated_at?.label || "belum berakhir"));
      const list = h("div", { class: "cust-trace-list" });
      trace.hops.slice(0, 6).forEach((hop) => {
        list.append(h("span", { class: "chip" }, hop.label || hop.type || "hop"));
      });
      if (trace.hops.length > 6) list.append(h("span", { class: "chip" }, `+${trace.hops.length - 6}`));
      box.append(list);
    } else {
      box.append(h("p", { class: "muted" },
        traceErr || "Belum ada jalur trace untuk pelanggan ini."));
    }
    return box;
  }

  async function openDetail(c) {
    const body = h("div", { class: "stack" }, h("div", { class: "loading" }, "Memuat detail…"));
    const m = modal({
      title: `${c.code} — ${c.name}`,
      wide: true,
      body,
      actions: [{ label: "Tutup", class: "ghost" }],
    });

    let data;
    try {
      data = await api.get(`/api/customers/${c.id}`);
    } catch (e) {
      clear(body);
      body.append(errorBox(errText(e)));
      return;
    }
    const cust = data.customer || c;
    const port = data.port || null;
    const node = data.node || null;

    let trace = data.trace || null;
    let traceErr = "";
    if (!trace) {
      try {
        trace = await api.get("/api/trace", { customer_id: cust.id });
      } catch (e) {
        traceErr = errText(e);
      }
    }

    const actions = h("div", { class: "row cust-detail-actions" },
      h("a", {
        class: "btn sm primary",
        href: `#/trace?customer_id=${cust.id}`,
        onclick: () => m.close(),
      }, "Trace penuh"),
      can("noc")
        ? h("button", {
          class: "btn sm", type: "button",
          onclick: () => { m.close(); openForm(cust); },
        }, "Edit")
        : null,
      can("admin")
        ? h("button", {
          class: "btn sm danger", type: "button",
          onclick: () => { m.close(); removeCustomer(cust); },
        }, "Hapus")
        : null,
    );

    const portText = cust.port_name
      ? `${cust.port_name}${cust.node_code ? ` · ${cust.node_code}` : ""}`
      : port
        ? `${port.name}${port.node_code ? ` · ${port.node_code}` : ""}`
        : "Belum terpasang";
    const nodeCode = node?.code || cust.node_code || port?.node_code || "";

    clear(body);
    body.append(
      actions,
      h("div", { class: "grid cols-2 cust-detail-grid" },
        h("div", {},
          h("h4", { class: "cust-section-title" }, "Informasi pelanggan"),
          kv([
            ["Kode", h("span", { class: "mono" }, cust.code)],
            ["Nama", cust.name],
            ["Status", badge(cust.status)],
            ["Paket", cust.package_name],
            ["Bandwidth", cust.bandwidth_mbps ? `${fmtInt(cust.bandwidth_mbps)} Mbps` : null],
            ["Telepon", cust.phone],
            ["Alamat", cust.address],
            ["Koordinat", cust.lat != null && cust.lng != null ? `${cust.lat}, ${cust.lng}` : null],
            ["Terpasang", fmtDate(cust.installed_at)],
            ["ONT serial", cust.ont_serial ? h("span", { class: "mono" }, cust.ont_serial) : null],
            ["RLRadius ID", cust.rlradius_id ? h("span", { class: "mono" }, cust.rlradius_id) : null],
            ["Port ODP", portText],
            ["Node", nodeCode || null],
            ["Catatan", cust.notes],
          ]),
        ),
        h("div", {},
          h("h4", { class: "cust-section-title" }, "Trace ringkas"),
          miniTrace(trace, traceErr),
        ),
      ),
    );
  }

  // ── Form create/edit ────────────────────────────────────────────────────
  function txt(name, value, attrs = {}) {
    return h("input", { ...attrs, name, value: value ?? "" });
  }

  function textOpts(name, value, rows = 3) {
    const ta = h("textarea", { name, rows: String(rows) }, value ?? "");
    return ta;
  }

  async function openForm(customer) {
    let ports = [];
    let portsErr = "";
    try {
      const d = await api.get("/api/ports", { kind: "odp", limit: 500 });
      ports = d.items || [];
    } catch (e) {
      portsErr = errText(e);
    }

    const portOpts = [h("option", { value: "" }, "— Tanpa port —")];
    let ownFound = false;
    for (const p of ports) {
      const isOwn = customer?.port_id && String(p.id) === String(customer.port_id);
      if (isOwn) ownFound = true;
      const node = p.node_code || p.device_name || "";
      const pname = String(p.name || "");
      const labelText = node && !pname.startsWith(node) ? `${node}/${pname}` : pname;
      portOpts.push(h("option", {
        value: String(p.id),
        disabled: !isOwn && p.status === "used" ? true : null,
      }, `${labelText} · ${label(p.status)}${isOwn ? " (saat ini)" : ""}`));
    }
    if (customer?.port_id && !ownFound) {
      portOpts.push(h("option", { value: String(customer.port_id) },
        `${customer.port_name || `Port #${customer.port_id}`}${customer.node_code ? ` · ${customer.node_code}` : ""} (saat ini)`));
    }
    const portSel = h("select", { name: "port_id" }, portOpts);
    portSel.value = customer?.port_id ? String(customer.port_id) : "";

    const errBox = h("div", { class: "error-box cust-form-err", hidden: true });

    const form = h("form", { class: "form-grid", autocomplete: "off" },
      field("Kode pelanggan", txt("code", customer?.code, {
        required: true, placeholder: "CUST-003", maxlength: "40",
      }), "Kode unik yang dipakai di lapangan."),
      field("Nama", txt("name", customer?.name, {
        required: true, placeholder: "Nama pelanggan",
      })),
      field("Telepon", txt("phone", customer?.phone, {
        placeholder: "62812…", inputmode: "tel",
      })),
      field("Paket", txt("package_name", customer?.package_name, {
        placeholder: "Home Gold",
      })),
      field("Bandwidth (Mbps)", txt("bandwidth_mbps", customer?.bandwidth_mbps, {
        type: "number", min: "0", step: "1", placeholder: "20",
      })),
      field("Status", selectEl(STATUS_OPTIONS.slice(1), customer?.status || "active", { name: "status" })),
      h("div", { class: "full" },
        field("Port ODP", portSel,
          portsErr
            ? `Gagal memuat port: ${portsErr}`
            : "Hanya port ODP kosong yang dapat dipilih. Port terpakai dinonaktifkan."),
      ),
      h("div", { class: "full" },
        field("Alamat", textOpts("address", customer?.address, 2)),
      ),
      field("ONT serial", txt("ont_serial", customer?.ont_serial, { placeholder: "ZTEG…" })),
      field("RLRadius ID", txt("rlradius_id", customer?.rlradius_id)),
      field("Latitude", txt("lat", customer?.lat, { type: "number", step: "any", placeholder: "-6.8389" })),
      field("Longitude", txt("lng", customer?.lng, { type: "number", step: "any", placeholder: "108.2419" })),
      field("Tanggal terpasang", txt("installed_at", customer?.installed_at ? String(customer.installed_at).slice(0, 10) : "", { type: "date" })),
      h("div", { class: "full" },
        field("Catatan", textOpts("notes", customer?.notes, 3)),
      ),
      h("div", { class: "full" }, errBox),
    );

    let saving = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (saving) return;
      saving = true;
      errBox.hidden = true;
      const saveBtn = m.box.querySelector(".modal-foot .btn.primary");
      if (saveBtn) saveBtn.disabled = true;
      const payload = formData(form);
      if (payload.port_id) payload.port_id = Number(payload.port_id);
      try {
        if (customer) await api.patch(`/api/customers/${customer.id}`, payload);
        else await api.post("/api/customers", payload);
        toast(customer ? "Perubahan pelanggan disimpan." : "Pelanggan baru dibuat.", "ok");
        m.close();
        if (!customer) offset = 0;
        load();
      } catch (ex) {
        errBox.textContent = errText(ex);
        errBox.hidden = false;
        if (saveBtn) saveBtn.disabled = false;
      } finally {
        saving = false;
      }
    });

    const m = modal({
      title: customer ? `Edit ${customer.code}` : "Pelanggan baru",
      wide: true,
      body: h("div", {}, form),
      actions: [
        { label: "Batal", class: "ghost" },
        {
          label: customer ? "Simpan perubahan" : "Buat pelanggan",
          class: "primary",
          onClick: () => { form.requestSubmit(); return false; },
        },
      ],
    });
  }

  // ── Delete ──────────────────────────────────────────────────────────────
  async function removeCustomer(c) {
    const ok = await confirmDialog(
      `Hapus pelanggan ${c.code} — ${c.name}? Port ODP akan dilepas dan tindakan ini tidak dapat dibatalkan.`,
      { title: "Hapus pelanggan" },
    );
    if (!ok) return;
    try {
      await api.del(`/api/customers/${c.id}`);
      toast("Pelanggan dihapus.", "ok");
      load();
    } catch (e) {
      toast(errText(e), "err", 5200);
    }
  }

  // ── Sinkron RLRadius ────────────────────────────────────────────────────
  function openSync() {
    const err = h("div", { class: "error-box", hidden: true });
    const resultHost = h("div", {});
    const scopeSel = selectEl([
      { value: "unlinked", label: "Pelanggan yang belum tertaut RLRadius" },
      { value: "all", label: "Semua pelanggan yang punya nomor HP" },
      { value: "manual", label: "Nomor HP tertentu" },
    ], "unlinked", { name: "scope" });
    const phones = h("textarea", {
      name: "phones", rows: "4",
      placeholder: "081234567890, 081298765432 (pisahkan koma atau baris baru)",
    });
    const phonesWrap = h("div", { class: "field", hidden: true },
      h("label", {}, "Nomor HP pelanggan RLRadius"),
      phones,
      h("span", { class: "help" }, "Maksimal 150 nomor per proses. Nomor dinormalisasi otomatis (62… → 0…)."),
    );
    scopeSel.addEventListener("change", () => { phonesWrap.hidden = scopeSel.value !== "manual"; });

    const previewBtn = h("button", { class: "btn", type: "button" }, icon("search"), "Pratinjau");
    const saveBtn = h("button", { class: "btn primary", type: "button", disabled: true }, icon("refresh"), "Simpan ke database");
    const statusNote = h("span", { class: "tiny" }, "Pratinjau dulu untuk melihat perubahan sebelum menyimpan.");

    const payload = () => {
      const body = { scope: scopeSel.value };
      if (scopeSel.value === "manual") {
        body.phones = phones.value.split(/[\s,;]+/).filter(Boolean);
      }
      return body;
    };

    function actionChip(action) {
      const map = { create: ["Baru", "ok"], update: ["Diperbarui", "warn"], skip: ["Sama", "muted"], error: ["Gagal", "err"] };
      const [text, kind] = map[action] || [action, "muted"];
      return h("span", { class: `chip ${kind}` }, text);
    }

    function renderResult(data, saved) {
      resultHost.replaceChildren();
      const s = data.summary || {};
      const counts = h("div", { class: "row wrap", style: { gap: "8px", margin: "12px 0 8px" } },
        h("span", { class: "chip ok" }, `${s.create || 0} baru`),
        h("span", { class: "chip warn" }, `${s.update || 0} diperbarui`),
        h("span", { class: "chip muted" }, `${s.skip || 0} sama`),
        h("span", { class: "chip err" }, `${s.error || 0} gagal`),
        h("span", { class: "tiny" }, `${s.total || 0} nomor`),
      );
      const rows = (data.results || []).map((r) => h("tr", {},
        h("td", { class: "mono" }, r.phone),
        h("td", {}, actionChip(r.action)),
        h("td", {},
          r.customer?.code ? h("div", {}, h("span", { class: "mono tiny" }, r.customer.code), " ", r.customer.name) :
          r.proposed?.code ? h("div", {}, h("span", { class: "mono tiny" }, r.proposed.code), " ", r.proposed.name) :
          r.rl?.name || "—",
        ),
        h("td", {}, r.rl?.package || "—"),
        h("td", {}, r.rl?.status ? label(r.rl.status) : "—"),
        h("td", { class: "tiny" },
          r.action === "error" ? r.message :
          r.changes?.length ? r.changes.join(", ") :
          r.message || "—",
        ),
      ));
      resultHost.append(counts);
      if (data.warnings?.length) {
        resultHost.append(h("div", { class: "help" }, data.warnings.join(" · ")));
      }
      if (rows.length) {
        resultHost.append(h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {},
            h("th", {}, "Nomor"), h("th", {}, "Aksi"), h("th", {}, "Pelanggan"),
            h("th", {}, "Paket"), h("th", {}, "Status"), h("th", {}, "Keterangan"),
          )),
          h("tbody", {}, rows),
        )));
      } else {
        resultHost.append(h("div", { class: "empty" }, "Tidak ada pelanggan yang perlu disinkronkan."));
      }
      if (saved) {
        resultHost.append(h("div", { class: "help", style: { marginTop: "8px" } },
          `Disimpan ${new Date().toLocaleString("id-ID")} · ${s.create || 0} pelanggan baru, ${s.update || 0} diperbarui.`));
      }
    }

    async function call(write) {
      err.hidden = true;
      const btns = [previewBtn, saveBtn];
      const old = btns.map((b) => b.textContent);
      btns.forEach((b) => { b.disabled = true; });
      (write ? saveBtn : previewBtn).textContent = write ? "Menyimpan…" : "Mengambil data…";
      statusNote.textContent = "Menghubungi RLRadius…";
      try {
        const data = await api.post(write ? "/api/rlradius/sync" : "/api/rlradius/preview", payload());
        renderResult(data, write);
        saveBtn.disabled = !(data.summary?.create || data.summary?.update);
        statusNote.textContent = write
          ? "Sinkronisasi selesai."
          : "Periksa hasil pratinjau, lalu simpan bila sesuai.";
        if (write) {
          toast(`Sinkron RLRadius: ${data.summary.create} baru, ${data.summary.update} diperbarui.`, "ok");
          if (data.summary.create || data.summary.update) load();
        }
      } catch (ex) {
        err.textContent = errText(ex);
        err.hidden = false;
        const notConfigured = /belum dikonfigurasi/i.test(errText(ex));
        statusNote.textContent = notConfigured
          ? "Lengkapi URL, API key, dan secret key di halaman Pengaturan."
          : "Gagal menghubungi RLRadius.";
        saveBtn.disabled = true;
      } finally {
        btns.forEach((b, i) => { b.disabled = i === 1 && saveBtn.disabled; b.textContent = old[i]; });
      }
    }

    previewBtn.addEventListener("click", () => call(false));
    saveBtn.addEventListener("click", () => call(true));

    const body = h("div", { class: "stack" },
      h("p", { class: "muted" },
        "Menarik data pelanggan dari portal RLRadius (nama, alamat, paket, status, koordinat, tanggal pasang) " +
        "lalu menautkannya ke pelanggan di sini. Port ODP, ONT, dan catatan lokal tidak diubah."),
      h("div", { class: "field" }, h("label", {}, "Cakupan"), scopeSel),
      phonesWrap,
      h("div", { class: "row wrap", style: { gap: "8px" } }, previewBtn, saveBtn, statusNote),
      err,
      resultHost,
    );

    const m = modal({
      title: "Sinkron pelanggan dari RLRadius",
      wide: true,
      body,
      actions: [{ label: "Tutup", class: "ghost" }],
    });
    void m;
  }

  await load();
}

