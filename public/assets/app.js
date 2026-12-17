import { api, setUnauthorizedHandler } from "./api.js";
import { state } from "./store.js";
import { h, icon, clear, toast, debounce } from "./ui.js";
import * as router from "./router.js";

import dashboard from "../pages/dashboard.js";
import mapPage from "../pages/map.js";
import cables from "../pages/cables.js";
import nodes from "../pages/nodes.js";
import splices from "../pages/splices.js";
import trace from "../pages/trace.js";
import customers from "../pages/customers.js";
import backbone from "../pages/backbone.js";
import reports from "../pages/reports.js";
import audit from "../pages/audit.js";
import settings from "../pages/settings.js";

const NAV = [
  { group: "Operasional", items: [
    { path: "/dashboard", label: "Dashboard", icon: "dashboard" },
    { path: "/map", label: "Peta Jaringan", icon: "map" },
    { path: "/trace", label: "Trace Core", icon: "trace" },
    { path: "/customers", label: "Pelanggan", icon: "customer" },
  ]},
  { group: "Infrastruktur", items: [
    { path: "/cables", label: "Kabel & Core", icon: "cable" },
    { path: "/nodes", label: "Node & ODP", icon: "node" },
    { path: "/splices", label: "Splice & Patch", icon: "splice" },
    { path: "/backbone", label: "Backbone", icon: "backbone" },
  ]},
  { group: "Sistem", items: [
    { path: "/reports", label: "Laporan", icon: "report" },
    { path: "/audit", label: "Audit Log", icon: "audit", roles: ["admin", "noc"] },
    { path: "/settings", label: "Pengaturan", icon: "settings", roles: ["admin"] },
  ]},
];

const PAGES = {
  "/dashboard": [dashboard, "Dashboard"],
  "/map": [mapPage, "Peta Jaringan"],
  "/cables": [cables, "Kabel & Core"],
  "/nodes": [nodes, "Node & ODP"],
  "/splices": [splices, "Splice & Patch"],
  "/trace": [trace, "Trace Core"],
  "/customers": [customers, "Pelanggan"],
  "/backbone": [backbone, "Backbone"],
  "/reports": [reports, "Laporan"],
  "/audit": [audit, "Audit Log"],
  "/settings": [settings, "Pengaturan"],
};

// Detail route memakai modul halaman yang sama.
const DETAIL_ROUTES = {
  "/cables/:id": cables,
  "/nodes/:id": nodes,
};

for (const [path, page] of Object.entries(PAGES)) router.register(path, page[0]);
for (const [path, handler] of Object.entries(DETAIL_ROUTES)) router.register(path, handler);

const appEl = document.getElementById("app");

function basePath(path) { return "/" + path.split("/").filter(Boolean)[0]; }

function renderLogin(message) {
  document.title = "Masuk — Alinea Core";
  clear(appEl);
  const err = h("div", { class: "error-box", hidden: !message }, message || "");
  const form = h("form", { class: "stack", novalidate: true },
    h("div", { class: "field" },
      h("label", { for: "username" }, "Username"),
      h("input", { id: "username", name: "username", autocomplete: "username", required: true, autofocus: true, placeholder: "admin" }),
    ),
    h("div", { class: "field" },
      h("label", { for: "password" }, "Password"),
      h("input", { id: "password", name: "password", type: "password", autocomplete: "current-password", required: true, placeholder: "••••••••" }),
    ),
    err,
    h("button", { class: "btn primary", type: "submit", style: { width: "100%" } }, "Masuk"),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.hidden = true;
    const btn = form.querySelector("button");
    btn.disabled = true;
    btn.textContent = "Memeriksa…";
    try {
      const data = await api.post("/api/auth/login", {
        username: form.username.value,
        password: form.password.value,
      });
      state.user = data.user;
      await boot();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      form.password.select();
    } finally {
      btn.disabled = false;
      btn.textContent = "Masuk";
    }
  });

  appEl.append(
    h("div", { class: "auth-wrap" },
      h("div", { class: "auth-card" },
        h("div", { class: "auth-logo" },
          h("img", { src: "/assets/favicon.svg", alt: "" }),
          h("div", {}, h("strong", {}, "Alinea Core"), h("span", {}, "Fiber & Backbone Ops")),
        ),
        h("h1", {}, "Masuk ke console"),
        h("p", { class: "sub" }, "Kelola core fiber, splice, ODP, dan backbone dalam satu sumber data."),
        form,
        h("div", { class: "auth-foot" }, "Akses terbatas — aktivitas dicatat dalam audit log."),
        h("div", { class: "auth-copy" }, "© " + new Date().getFullYear() + " Alinea Core · Powered by ", h("span", { class: "font-airstrip" }, "Tristan")),
      ),
    ),
  );
  setTimeout(() => form.username?.focus(), 30);
}

function renderShell() {
  clear(appEl);
  const nav = h("nav", {});
  for (const g of NAV) {
    const items = g.items.filter((i) => !i.roles || i.roles.includes(state.user.role));
    if (!items.length) continue;
    const group = h("div", { class: "nav-group" }, h("span", {}, g.group));
    for (const item of items) {
      group.append(h("a", {
        class: "nav-item", href: "#" + item.path, dataset: { path: item.path },
      }, icon(item.icon), item.label));
    }
    nav.append(group);
  }

  const ini = (state.user.name || state.user.username).split(/\s+/).map((s) => s[0]).slice(0, 2).join("").toUpperCase();
  const sidebar = h("aside", { class: "sidebar", id: "sidebar" },
    h("div", { class: "brand" },
      h("img", { src: "/assets/favicon.svg", alt: "" }),
      h("div", {}, h("strong", {}, state.meta?.org?.name || "Alinea Core"), h("small", {}, "Core Management")),
    ),
    nav,
    h("div", { class: "sidebar-foot" },
      h("div", { class: "user-chip" },
        h("div", { class: "avatar" }, ini),
        h("div", { class: "who" }, h("strong", {}, state.user.name), h("span", {}, state.user.role)),
        h("button", { class: "icon-btn", title: "Keluar", onclick: logout }, icon("logout")),
      ),
      h("div", { class: "sidebar-copy" }, "© " + new Date().getFullYear() + " Alinea Core · Powered by ", h("span", { class: "font-airstrip" }, "Tristan")),
    ),
  );

  const searchInput = h("input", { placeholder: "Cari kode, kabel, core, pelanggan…", "aria-label": "Pencarian global" });
  const results = h("div", { class: "search-results", hidden: true });
  const searchWrap = h("div", { class: "search-wrap" }, icon("search"), searchInput, results);
  const runSearch = debounce(async () => {
    const q = searchInput.value.trim();
    if (q.length < 2) { results.hidden = true; return; }
    try {
      const data = await api.get("/api/search", { q });
      clear(results);
      const add = (title, items, renderItem) => {
        if (!items.length) return;
        results.append(h("div", { class: "k", style: { padding: "8px 12px 2px" } }, title));
        for (const it of items) results.append(renderItem(it));
      };
      add("Node", data.nodes, (n) => h("a", { href: `#/nodes/${n.id}` }, h("span", { class: "k" }, n.kind), `${n.code} — ${n.name}`));
      add("Kabel", data.cables, (c) => h("a", { href: `#/cables/${c.id}` }, h("span", { class: "k" }, `${c.fiber_count}F`), `${c.code} — ${c.name || c.cable_type}`));
      add("Pelanggan", data.customers, (c) => h("a", { href: `#/customers?q=${encodeURIComponent(c.code)}` }, h("span", { class: "k" }, c.status), `${c.code} — ${c.name}`));
      if (!results.children.length) results.append(h("div", { class: "empty" }, "Tidak ada hasil"));
      results.hidden = false;
    } catch { results.hidden = true; }
  }, 260);
  searchInput.addEventListener("input", runSearch);
  searchInput.addEventListener("focus", () => { if (searchInput.value.trim().length >= 2) runSearch(); });
  document.addEventListener("click", (e) => {
    if (!searchWrap.contains(e.target)) results.hidden = true;
  });
  results.addEventListener("click", () => { results.hidden = true; searchInput.value = ""; });

  const topbar = h("header", { class: "topbar" },
    h("button", { class: "icon-btn menu-toggle", "aria-label": "Menu", onclick: () => sidebar.classList.toggle("open") }, icon("menu")),
    h("h2", { id: "page-title" }, "Dashboard"),
    h("span", { class: "crumb", id: "page-crumb" }),
    searchWrap,
  );

  const main = h("main", { class: "content", id: "main" });
  const footer = h("footer", { class: "app-footer" },
    h("span", {}, "© " + new Date().getFullYear() + " Alinea Core — Alinea Network. Seluruh hak dilindungi."),
    h("span", {}, "Powered by ", h("span", { class: "font-airstrip" }, "Tristan")),
  );
  appEl.append(h("div", { class: "app-shell" }, sidebar, h("div", { class: "main" }, topbar, main, footer)));

  document.querySelectorAll(".nav-item").forEach((a) => a.addEventListener("click", () => sidebar.classList.remove("open")));

  markActive();
  router.start((hit) => {
    const base = basePath(hit.path);
    const page = PAGES[base];
    const title = page ? page[1] : "Alinea Core";
    document.title = `${title} — Alinea Core`;
    const t = document.getElementById("page-title");
    if (t) t.textContent = title;
    markActive();
  });
}

function markActive() {
  const base = basePath(router.current());
  document.querySelectorAll(".nav-item").forEach((a) => {
    a.classList.toggle("active", a.dataset.path === base);
  });
}

async function logout() {
  try { await api.post("/api/auth/logout"); } catch {}
  state.user = null;
  renderLogin();
  toast("Anda telah keluar", "ok");
}

async function boot() {
  if (!state.user) {
    try {
      const me = await api.get("/api/auth/me");
      state.user = me.user;
    } catch {
      renderLogin();
      return;
    }
  }
  try {
    state.meta = await api.get("/api/meta");
  } catch { state.meta = { org: {} }; }
  if (!location.hash) location.hash = "#/dashboard";
  renderShell();
}

setUnauthorizedHandler(() => {
  if (state.user) {
    state.user = null;
    renderLogin("Sesi berakhir. Silakan masuk kembali.");
  }
});

boot();
