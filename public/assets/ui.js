/* UI kit kecil tanpa dependensi. */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs && typeof attrs === "object" && !(attrs instanceof Node) && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "html") el.innerHTML = v;
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
  } else if (attrs !== undefined) {
    children.unshift(attrs);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

const ICONS = {
  dashboard: "M4 13h6V4H4v9Zm0 7h6v-5H4v5Zm9 0h7v-9h-7v9Zm0-11h7V4h-7v5Z",
  map: "M9 4 3 6v15l6-2 6 2 6-2V4l-6 2-6-2Zm0 2.2 5 1.7v11.9l-5-1.7V6.2Z",
  node: "M12 3 3 8v8l9 5 9-5V8l-9-5Zm0 2.3 6.5 3.6v6.2L12 18.7l-6.5-3.6V8.9L12 5.3Z",
  cable: "M5 7a3 3 0 0 1 3-3h1v3H8a1 1 0 0 0-1 1v2h6V7h2v3h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2v-2h2v-6h-2v2H7a2 2 0 0 1-2-2V7Z",
  splice: "M7 3v6a2 2 0 0 0 2 2h2v2H9a4 4 0 0 1-4-4V3h2Zm10 18v-6a2 2 0 0 0-2-2h-2v-2h2a4 4 0 0 1 4 4v6h-2Z",
  trace: "M4 6h4a4 4 0 0 1 4 4v4a2 2 0 0 0 2 2h6",
  customer: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-8 9a8 8 0 0 1 16 0H4Z",
  backbone: "M4 20h16M6 16V8m6 8V4m6 12v-4",
  report: "M6 3h9l4 4v14H6V3Zm8 1.5V8h3.5L14 4.5ZM9 12h6v1.5H9V12Zm0 4h6v1.5H9V16Z",
  audit: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 5v5.4l4 2.3-1 1.7-5-2.9V7h2Z",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm8.4 4c0 .5 0 1-.1 1.4l2 1.6-2 3.4-2.4-1a8 8 0 0 1-2.4 1.4l-.4 2.6h-4l-.4-2.6a8 8 0 0 1-2.4-1.4l-2.4 1-2-3.4 2-1.6a9 9 0 0 1 0-2.8l-2-1.6 2-3.4 2.4 1A8 8 0 0 1 10.7 4l.4-2.6h4l.4 2.6a8 8 0 0 1 2.4 1.4l2.4-1 2 3.4-2 1.6c.1.4.1.9.1 1.4Z",
  search: "M10 4a6 6 0 1 0 3.5 10.9l4.8 4.8 1.4-1.4-4.8-4.8A6 6 0 0 0 10 4Zm0 2a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z",
  plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z",
  x: "M6 6l12 12M18 6 6 18",
  menu: "M4 6h16M4 12h16M4 18h16",
  logout: "M10 4H5v16h5v-2H7V6h3V4Zm5 4 5 4-5 4v-3H9v-2h6V8Z",
  edit: "m4 16.5-.7 4.2 4.2-.7L20 7.5 16.5 4 4 16.5Z",
  trash: "M9 3h6l1 2h4v2H4V5h4l1-2ZM6 8h12l-1 13H7L6 8Z",
  refresh: "M12 4a8 8 0 1 1-7.5 10.6l1.9-.6A6 6 0 1 0 12 6V9L7 5l5-4v3Z",
  external: "M14 4h6v6h-2V7.4l-8.3 8.3-1.4-1.4L16.6 6H14V4ZM5 6h6v2H7v9h9v-4h2v6H5V6Z",
  expand: "M4 9V4h5v2H6v3H4Zm11-5h5v5h-2V6h-3V4ZM4 15h2v3h3v2H4v-5Zm14 0h2v5h-5v-2h3v-3Z",
  collapse: "M9 4h2v5H6V7h3V4Zm4 0h2v3h3v2h-5V4ZM6 15h5v5H9v-3H6v-2Zm7 0h5v2h-3v3h-2v-5Z",
};

export function icon(name, cls = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "currentColor");
  if (cls) svg.setAttribute("class", cls);
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", ICONS[name] || ICONS.node);
  svg.append(p);
  return svg;
}

const STATUS_LABEL = {
  active: "Aktif", free: "Kosong", used: "Terpakai", reserved: "Reservasi",
  faulty: "Gangguan", spare: "Spare", planned: "Rencana", in_service: "In service",
  installed: "Terpasang", retired: "Pensiun", maintenance: "Perawatan", offline: "Offline",
  down: "Down", degraded: "Degraded", prospect: "Prospek", isolated: "Isolasi",
  terminated: "Berhenti", established: "Established", idle: "Idle", critical: "Kritis",
  connect: "Connect", ok: "OK", warn: "Warn", fail: "Fail",
  pop: "POP", odc: "ODC", odp: "ODP", closure: "Closure", odf: "ODF", olt: "OLT",
  pole: "Tiang", manhole: "Manhole", building: "Bangunan", other: "Lainnya",
  core_router: "Core router", distribution_router: "Dist router", switch: "Switch",
  server: "Server", trunk: "Trunk", distribution: "Distribusi", drop: "Drop",
  backbone: "Backbone", internal: "Internal", transit: "Transit", peering: "Peering",
  backhaul: "Backhaul", dark_fiber: "Dark fiber", ix: "IX", customer: "Pelanggan",
  own: "Sendiri",
};

export function label(v) { return STATUS_LABEL[v] || (v ?? "—"); }

export function badge(status, text) {
  return h("span", { class: `badge ${status || ""}` }, text || label(status));
}

export function colorDot(color, hex) {
  return h("span", { class: "dot", style: { background: hex || "#888" }, title: color || "" });
}

export function toast(message, type = "ok", ms = 3600) {
  const root = document.getElementById("toast-root");
  const el = h("div", { class: `toast ${type}` }, message);
  root.append(el);
  setTimeout(() => { el.style.opacity = "0"; setTimeout(() => el.remove(), 250); }, ms);
}

export function modal({ title, body, actions = [], wide = false, onClose }) {
  const prev = document.activeElement;
  const overlay = h("div", { class: "overlay" });
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    if (prev && prev.focus) prev.focus();
    onClose?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);

  const foot = h("div", { class: "modal-foot" },
    actions.map((a) =>
      h("button", {
        class: `btn ${a.class || ""}`,
        type: "button",
        onclick: async (e) => {
          if (a.onClick) {
            const r = await a.onClick(e, close);
            if (r === false) return;
          }
          if (a.close !== false) close();
        },
      }, a.label),
    ),
  );
  const box = h("div", { class: `modal ${wide ? "wide" : ""}`, role: "dialog", "aria-modal": "true" },
    h("div", { class: "modal-head" }, h("h3", {}, title), h("button", { class: "icon-btn", onclick: close, "aria-label": "Tutup" }, icon("x"))),
    h("div", { class: "modal-body" }, body),
    actions.length ? foot : null,
  );
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  overlay.append(box);
  document.getElementById("modal-root").append(overlay);
  setTimeout(() => box.querySelector("input,select,textarea,button")?.focus(), 30);
  return { close, box };
}

export function confirmDialog(message, { title = "Konfirmasi", danger = true } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const m = modal({
      title,
      body: h("p", { class: "muted" }, message),
      actions: [
        { label: "Batal", class: "ghost", onClick: () => finish(false) },
        { label: "Lanjutkan", class: danger ? "danger" : "primary", onClick: () => finish(true) },
      ],
      onClose: () => finish(false),
    });
  });
}

export function table({ columns, rows, onRow, empty = "Belum ada data", rowClass }) {
  const wrap = h("div", { class: "table-wrap" });
  if (!rows || !rows.length) {
    wrap.append(h("div", { class: "empty" }, empty));
    return wrap;
  }
  const thead = h("thead", {}, h("tr", {}, columns.map((c) =>
    h("th", { class: c.cls || "" }, c.label))));
  const tbody = h("tbody", {});
  for (const row of rows) {
    const tr = h("tr", { class: `${onRow ? "clickable" : ""} ${rowClass ? rowClass(row) : ""}`.trim() });
    for (const c of columns) {
      const val = c.render ? c.render(row) : row[c.key];
      tr.append(h("td", { class: c.cls || "" }, val));
    }
    if (onRow) tr.addEventListener("click", (e) => {
      if (e.target.closest("button,a,input,select")) return;
      onRow(row);
    });
    tbody.append(tr);
  }
  wrap.append(h("table", { class: "table" }, thead, tbody));
  return wrap;
}

export function pager({ total, limit, offset, onChange }) {
  return h("div", { class: "pager" },
    h("span", {}, `${total ? offset + 1 : 0}–${Math.min(offset + limit, total)} dari ${total}`),
    h("button", { class: "btn sm ghost", disabled: offset <= 0, onclick: () => onChange(Math.max(0, offset - limit)) }, "← Sebelumnya"),
    h("button", { class: "btn sm ghost", disabled: offset + limit >= total, onclick: () => onChange(offset + limit) }, "Berikutnya →"),
  );
}

export function fmtInt(n) {
  if (n === null || n === undefined || n === "") return "—";
  return Number(n).toLocaleString("id-ID");
}

export function fmtDate(s) {
  if (!s) return "—";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
}

export function fmtDT(s) {
  if (!s) return "—";
  const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString("id-ID", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function rupiah(n) {
  if (n === null || n === undefined) return "—";
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(n);
}

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function loading(el, text = "Memuat data") {
  clear(el);
  el.append(h("div", { class: "loading" }, text));
}

export function errorBox(message) {
  return h("div", { class: "error-box" }, message);
}

export function field(labelText, input, help) {
  return h("div", { class: "field" },
    h("label", {}, labelText), input, help ? h("span", { class: "help" }, help) : null);
}

export function selectEl(options, value, attrs = {}) {
  const sel = h("select", attrs);
  for (const o of options) {
    const opt = h("option", { value: o.value }, o.label);
    if (String(o.value) === String(value ?? "")) opt.selected = true;
    sel.append(opt);
  }
  return sel;
}

export function formData(form) {
  const data = {};
  for (const el of form.querySelectorAll("input[name],select[name],textarea[name]")) {
    if (el.type === "checkbox") data[el.name] = el.checked;
    else if (el.type === "number") data[el.name] = el.value === "" ? null : Number(el.value);
    else data[el.name] = el.value === "" ? null : el.value;
  }
  return data;
}
