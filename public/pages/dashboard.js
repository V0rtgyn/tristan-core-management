import { api } from "../assets/api.js";
import {
  h, icon, clear, fmtInt, fmtDT, errorBox,
} from "../assets/ui.js";
import { state, can } from "../assets/store.js";

const pct = (used, total) => {
  const t = Number(total) || 0;
  const u = Number(used) || 0;
  if (t <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((u / t) * 100)));
};

function progressBar(percent, warnAt = 85) {
  return h("div", { class: `progress ${percent >= warnAt ? "warn" : ""}` },
    h("i", { style: { width: `${percent}%` } }));
}

function statCard({ label, value, hint, accent = false, children }) {
  return h("div", { class: `card stat ${accent ? "accent" : ""}` },
    h("div", { class: "label" }, label),
    h("div", { class: "value" }, value),
    hint ? h("div", { class: "hint" }, hint) : null,
    children || null,
  );
}

function skeletonCard(extraClass = "") {
  return h("div", { class: `card ops-skeleton ${extraClass}` },
    h("div", { class: "sk-line w40" }),
    h("div", { class: "sk-line w70" }),
    h("div", { class: "sk-line w55" }),
  );
}

function pick(obj, keys, fallback) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return fallback;
}

function backboneSummary(status) {
  const s = status?.summary || {};
  const devices = Array.isArray(status?.devices) ? status.devices : [];
  const countUp = (v) => v === true || v === 1 || v === "up";
  let up = s.up, down = s.down, unknown = s.unknown;
  if (up === undefined) up = devices.filter((d) => countUp(d.up)).length;
  if (down === undefined) down = devices.filter((d) => d.up === false || d.up === 0 || d.up === "down").length;
  if (unknown === undefined) unknown = Math.max(0, devices.length - up - down);
  return { up: Number(up) || 0, down: Number(down) || 0, unknown: Number(unknown) || 0, total: devices.length };
}

function healthStrip(status) {
  if (!status) {
    return h("div", { class: "card ops-health muted" },
      h("div", { class: "ops-health-main" }, icon("backbone"), h("span", {}, "Status backbone tidak dapat dimuat.")),
      linkBtn("#/backbone", "Buka backbone", "ghost"),
    );
  }
  if (status.configured === false) {
    return h("div", { class: "card ops-health ops-health-idle" },
      h("div", { class: "ops-health-main" },
        icon("backbone"),
        h("div", {},
          h("strong", {}, "Prometheus belum dikonfigurasi"),
          h("p", { class: "tiny" }, "Hubungkan URL Prometheus untuk memantau kesehatan perangkat backbone."),
        ),
      ),
      can("admin") ? linkBtn("#/settings", "Atur di Pengaturan", "ghost") : null,
    );
  }
  if (status.reachable === false) {
    return h("div", { class: "card ops-health ops-health-warn" },
      h("div", { class: "ops-health-main" },
        icon("backbone"),
        h("div", {},
          h("strong", {}, "Prometheus tidak terjangkau"),
          h("p", { class: "tiny" }, "Server monitoring tidak merespons. Status perangkat mungkin tidak akurat."),
        ),
      ),
      h("div", { class: "ops-health-counts" }, h("span", { class: "ops-count unknown" }, "—")),
      linkBtn("#/backbone", "Detail", "ghost"),
    );
  }
  const { up, down, unknown, total } = backboneSummary(status);
  return h("div", { class: "card ops-health" },
    h("div", { class: "ops-health-main" },
      icon("backbone"),
      h("div", {},
        h("strong", {}, "Kesehatan backbone"),
        h("p", { class: "tiny" },
          total ? `${fmtInt(total)} perangkat dipantau` : "Semua perangkat terdaftar",
          status.checked_at ? ` · dicek ${fmtDT(status.checked_at)}` : "",
        ),
      ),
    ),
    h("div", { class: "ops-health-counts" },
      h("span", { class: "ops-count up" }, h("i", {}), `Up ${fmtInt(up)}`),
      h("span", { class: "ops-count down" }, h("i", {}), `Down ${fmtInt(down)}`),
      h("span", { class: "ops-count unknown" }, h("i", {}), `Unknown ${fmtInt(unknown)}`),
    ),
    linkBtn("#/backbone", "Detail", "ghost"),
  );
}

function linkBtn(href, text, cls = "") {
  return h("a", { class: `btn sm ${cls}`, href }, text);
}

function eventList(events) {
  if (!events?.length) {
    return h("div", { class: "empty" }, "Belum ada aktivitas terbaru.");
  }
  return h("div", { class: "ops-event-list" },
    events.slice(0, 8).map((e) => {
      const level = String(e.level || e.severity || "info").toLowerCase();
      const chipCls = level === "error" || level === "critical" ? "error"
        : level === "warn" || level === "warning" ? "warn" : "info";
      const msg = e.message || e.detail || e.action || e.title || "Aktivitas";
      const time = e.created_at || e.time || e.at;
      return h("div", { class: "ops-event" },
        h("span", { class: `badge ${chipCls} ops-event-level` }, level === "warning" ? "warn" : level),
        h("span", { class: "ops-event-msg" }, String(msg)),
        h("span", { class: "ops-event-time muted tiny" }, time ? fmtDT(time) : "—"),
      );
    }),
  );
}

function topCablesCard(cables) {
  const rows = (cables || []).slice(0, 6);
  return h("div", { class: "card" },
    h("div", { class: "card-head" },
      h("h3", {}, "Kabel paling terpakai"),
      h("div", { class: "actions" }, linkBtn("#/reports", "Laporan", "ghost")),
    ),
    rows.length
      ? h("div", { class: "table-wrap" },
        h("table", { class: "table ops-top-table" },
          h("thead", {}, h("tr", {},
            h("th", {}, "Kabel"),
            h("th", { class: "num" }, "Core"),
            h("th", { style: { width: "34%" } }, "Utilisasi"),
          )),
          h("tbody", {}, rows.map((c) => {
            const code = c.code || c.cable_code || `#${c.id}`;
            const total = pick(c, ["cores_total", "total", "fiber_count"], 0);
            const used = pick(c, ["cores_used", "used", "used_cores"], 0);
            const p = c.used_pct !== undefined ? Number(c.used_pct) : pct(used, total);
            return h("tr", {},
              h("td", {}, h("a", { href: `#/cables/${c.id ?? c.cable_id}` }, code)),
              h("td", { class: "num mono" }, `${fmtInt(used)}/${fmtInt(total)}`),
              h("td", {},
                h("div", { class: "ops-util" },
                  progressBar(p),
                  h("span", { class: "tiny mono" }, `${p}%`),
                ),
              ),
            );
          })),
        ),
      )
      : h("div", { class: "empty" }, "Belum ada kabel tercatat."),
  );
}

function capacityCard(capacity) {
  const coreTotal = Number(capacity?.core_total) || 0;
  const coreUsed = Number(capacity?.core_used) || 0;
  const portTotal = Number(capacity?.odp_ports_total) || 0;
  const portUsed = Number(capacity?.odp_ports_used) || 0;
  const splitters = capacity?.splitters;
  const corePct = pct(coreUsed, coreTotal);
  const portPct = pct(portUsed, portTotal);

  const meter = (label, used, total, p) => h("div", { class: "ops-meter" },
    h("div", { class: "spread ops-meter-head" },
      h("span", {}, label),
      h("span", { class: "mono tiny" }, `${fmtInt(used)} / ${fmtInt(total)} · ${p}%`),
    ),
    progressBar(p),
  );

  return h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Kapasitas jaringan")),
    h("div", { class: "stack ops-meters" },
      meter("Core", coreUsed, coreTotal, corePct),
      meter("Port ODP", portUsed, portTotal, portPct),
      h("div", { class: "divider" }),
      h("div", { class: "spread" },
        h("span", { class: "muted" }, "Splitter terpasang"),
        h("span", { class: "chip" }, `${fmtInt(splitters)} unit`),
      ),
    ),
  );
}

export default async function render(el) {
  const now = new Date();
  const hour = now.getHours();
  const greet = hour < 11 ? "Selamat pagi" : hour < 15 ? "Selamat siang" : hour < 19 ? "Selamat sore" : "Selamat malam";
  const fullName = state.user?.name || state.user?.username || "Operator";
  const firstName = fullName.split(/\s+/)[0];
  const dateStr = now.toLocaleDateString("id-ID", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });

  clear(el);
  el.append(
    h("div", { class: "page-head" },
      h("div", {},
        h("h1", {}, `${greet}, ${firstName}`),
        h("p", {}, `${dateStr} · ringkasan operasional jaringan fiber & backbone`),
      ),
      h("div", { class: "actions" },
        linkBtn("#/map", "Peta", "ghost"),
        linkBtn("#/trace", "Trace", "ghost"),
        can("noc") ? linkBtn("#/cables?new=1", "Kabel baru", "primary") : null,
        linkBtn("#/customers", "Pelanggan", "ghost"),
      ),
    ),
  );

  const body = h("div", { class: "stack ops-dash" });
  body.append(
    h("div", { class: "grid cols-4" },
      skeletonCard("stat"), skeletonCard("stat"), skeletonCard("stat"), skeletonCard("stat")),
    h("div", { class: "grid cols-2" }, skeletonCard(), skeletonCard()),
    skeletonCard(),
    h("div", { class: "grid cols-2" }, skeletonCard(), skeletonCard()),
  );
  el.append(body);

  const [sumR, statusR, odpR, custR] = await Promise.allSettled([
    api.get("/api/reports/summary"),
    api.get("/api/backbone/status"),
    api.get("/api/nodes", { kind: "odp", limit: 1 }),
    api.get("/api/customers", { status: "active", limit: 1 }),
  ]);

  const summary = sumR.status === "fulfilled" ? sumR.value : null;
  const status = statusR.status === "fulfilled" ? statusR.value : null;
  const odpCount = odpR.status === "fulfilled" ? Number(odpR.value?.total) || 0 : null;
  const activeCustomers = custR.status === "fulfilled" ? Number(custR.value?.total) || 0 : null;

  const counts = summary?.counts || {};
  const capacity = summary?.capacity || {};

  const coreTotal = Number(capacity.core_total) || 0;
  const coreUsed = Number(capacity.core_used) || 0;
  const corePct = pct(coreUsed, coreTotal);

  const sections = h("div", { class: "stack ops-dash" });

  if (!summary) {
    sections.append(errorBox("Laporan ringkasan tidak dapat dimuat. Sebagian data mungkin belum tersedia."));
  }

  sections.append(
    h("div", { class: "grid cols-4" },
      statCard({
        label: "Node jaringan",
        value: fmtInt(counts.nodes),
        hint: odpCount === null ? "ODP tidak diketahui" : `${fmtInt(odpCount)} ODP terdaftar`,
      }),
      statCard({
        label: "Kabel",
        value: fmtInt(counts.cables),
        hint: `${fmtInt(counts.cores)} core tercatat`,
      }),
      statCard({
        label: "Core terpakai",
        value: `${fmtInt(coreUsed)} / ${fmtInt(coreTotal)}`,
        hint: `${corePct}% dari total core`,
        accent: true,
        children: h("div", { class: "ops-stat-bar" }, progressBar(corePct)),
      }),
      statCard({
        label: "Pelanggan aktif",
        value: fmtInt(activeCustomers === null ? counts.customers : activeCustomers),
        hint: activeCustomers === null ? "Total pelanggan terdaftar" : "Status layanan aktif",
      }),
    ),
    h("div", { class: "grid cols-2" },
      capacityCard(capacity),
      topCablesCard(summary?.top_cables),
    ),
    healthStrip(status),
    h("div", { class: "grid cols-2" },
      h("div", { class: "card" },
        h("div", { class: "card-head" },
          h("h3", {}, "Aktivitas terbaru"),
          h("div", { class: "actions" }, can("noc") ? linkBtn("#/audit", "Audit log", "ghost") : null),
        ),
        eventList(summary?.recent_events),
      ),
      h("div", { class: "card" },
        h("div", { class: "card-head" }, h("h3", {}, "Akses cepat")),
        h("div", { class: "ops-quick" },
          quickLink("#/map", "map", "Peta jaringan", "Lihat topologi & rute kabel"),
          quickLink("#/trace", "trace", "Trace core", "Telusuri jalur pelanggan → OLT"),
          quickLink("#/nodes", "node", "Node & ODP", "Inventaris POP, ODC, ODP"),
          quickLink("#/backbone", "backbone", "Backbone", "Perangkat, sirkuit, BGP"),
        ),
      ),
    ),
  );

  body.replaceWith(sections);
}

function quickLink(href, iconName, title, sub) {
  return h("a", { class: "ops-quick-link", href },
    h("span", { class: "ops-quick-icon" }, icon(iconName)),
    h("span", {},
      h("strong", {}, title),
      h("small", { class: "muted tiny" }, sub),
    ),
  );
}
