import { api } from "../assets/api.js";
import { can } from "../assets/store.js";
import {
  h, icon, table, errorBox, badge, fmtDT, debounce,
} from "../assets/ui.js";

const ACTION_CLASS = {
  create: "free",
  update: "used",
  delete: "faulty",
  login: "info",
  logout: "idle",
  import: "violet",
};

function actionBadge(action) {
  return badge(ACTION_CLASS[action] || "info", action || "—");
}

function detailCell(detail) {
  if (detail === null || detail === undefined || detail === "") return h("span", { class: "muted" }, "—");
  let text;
  try {
    text = typeof detail === "string" ? detail : JSON.stringify(detail, null, 2);
  } catch {
    text = String(detail);
  }
  const pre = h("pre", {});
  pre.textContent = text; // jangan pernah innerHTML untuk data audit
  return h("details", { class: "audit-json" },
    h("summary", {}, "Lihat detail"),
    pre,
  );
}

export default async function render(el, params, hit) {
  el.replaceChildren();

  if (!can("noc")) {
    el.append(
      h("div", { class: "page-head" },
        h("div", {},
          h("h1", {}, "Audit Log"),
          h("p", {}, "Riwayat seluruh perubahan data, user, dan pengaturan sistem."),
        ),
      ),
      h("div", { class: "card" },
        h("div", { class: "empty" },
          h("strong", {}, "Akses khusus NOC / Admin"),
          h("p", { class: "tiny", style: { marginTop: "6px" } }, "Audit log hanya dapat dibaca oleh role NOC dan Admin."),
        ),
      ),
    );
    return;
  }

  const searchInput = h("input", {
    type: "search",
    placeholder: "Cari user, aksi, entitas, atau ID…",
    "aria-label": "Cari audit log",
    autocomplete: "off",
  });

  const pageHead = h("div", { class: "page-head" },
    h("div", {},
      h("h1", {}, "Audit Log"),
      h("p", {}, "Riwayat seluruh perubahan data, user, dan pengaturan sistem."),
    ),
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "button", onclick: () => load(searchInput.value.trim()) },
        icon("refresh"), "Muat ulang"),
    ),
  );
  const searchWrap = h("div", { class: "search-field" }, icon("search"), searchInput);
  const totalChip = h("span", { class: "tiny" }, "");
  const body = h("div", {});

  const card = h("div", { class: "card pad-0" },
    h("div", { class: "card-head", style: { padding: "16px 18px 12px", margin: 0 } },
      h("h3", {}, "Riwayat aktivitas"),
      totalChip,
      h("div", { class: "actions" }, searchWrap),
    ),
    body,
  );

  el.append(pageHead, card);

  let seq = 0;

  async function load(q) {
    const mine = ++seq;
    body.replaceChildren(h("div", { class: "loading" }, "Memuat audit log"));
    try {
      const data = await api.get("/api/audit", { q: q || undefined, limit: 200 });
      if (mine !== seq) return;
      const entries = Array.isArray(data.entries) ? data.entries : [];
      totalChip.textContent = `${entries.length} entri`;
      body.replaceChildren(table({
        columns: [
          { label: "Waktu", render: (r) => {
            const span = h("span", { class: "tiny" }, fmtDT(r.created_at));
            return span;
          } },
          { label: "User", render: (r) => h("span", { class: "mono" }, r.username || "sistem") },
          { label: "Aksi", render: (r) => actionBadge(r.action) },
          { label: "Entitas", render: (r) => (r.entity ? labelize(r.entity) : "—") },
          { label: "ID", render: (r) => h("span", { class: "mono" }, r.entity_id ?? "—") },
          { label: "Detail", render: (r) => detailCell(r.detail) },
        ],
        rows: entries,
        empty: q ? `Tidak ada entri yang cocok dengan “${q}”.` : "Belum ada aktivitas tercatat.",
      }));
    } catch (ex) {
      if (mine !== seq) return;
      totalChip.textContent = "";
      if (ex.status === 403) {
        body.replaceChildren(errorBox("Anda tidak memiliki akses ke audit log (hanya NOC dan Admin)."));
      } else {
        body.replaceChildren(errorBox(ex.message));
      }
    }
  }

  const runSearch = debounce(() => load(searchInput.value.trim()), 300);
  searchInput.addEventListener("input", runSearch);
  searchInput.addEventListener("search", () => load(searchInput.value.trim()));

  await load("");
}

function labelize(entity) {
  const map = {
    settings: "pengaturan", user: "user", cable: "kabel", node: "node", core: "core",
    splice: "splice", port: "port", customer: "pelanggan", splitter: "splitter",
    device: "perangkat", circuit: "sirkuit", prefix: "prefix", bgp_peer: "BGP peer",
  };
  return map[entity] || entity;
}
