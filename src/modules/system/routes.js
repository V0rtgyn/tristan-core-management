import { all, get, run } from "../../db.js";
import { json, int, reqStr, optStr, bad } from "../../http.js";
import { audit } from "../../audit.js";
import { FIBER_COLORS, COLOR_HEX, COLOR_LABEL } from "../../colors.js";

const DEFAULTS = {
  org_name: process.env.ORG_NAME || "Alinea Core",
  org_tagline: process.env.ORG_TAGLINE || "Core Fiber & Backbone Management",
  prometheus_url: process.env.PROMETHEUS_URL || "",
  rlradius_base: process.env.RLRADIUS_BASE || "",
  rlradius_api_key: process.env.RLRADIUS_API_KEY || "",
  rlradius_secret_key: process.env.RLRADIUS_SECRET_KEY || "",
  map_pmtiles_file: "data/map/indonesia.pmtiles",
  map_maptiler_key: process.env.MAPTILER_KEY || "",
  map_maptiler_base: process.env.MAPTILER_BASE || "https://api.maptiler.com",
  map_tiles_cache: "data/map/tiles",
  map_public_url: process.env.PUBLIC_URL || "",
  support_contact: "",
};

export function setting(key) {
  const row = get("SELECT value FROM settings WHERE key = ?", [key]);
  if (row) return row.value;
  return DEFAULTS[key] ?? "";
}

export function setSetting(key, value) {
  run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value],
  );
}

export const systemRoutes = [
  {
    method: "GET",
    path: "/api/health",
    auth: false,
    handler() {
      return json({ ok: true, service: "tristan-core-management", time: new Date().toISOString() });
    },
  },
  {
    method: "GET",
    path: "/api/meta",
    handler() {
      return json({
        colors: FIBER_COLORS.map((k) => ({ key: k, hex: COLOR_HEX[k], label: COLOR_LABEL[k] })),
        node_kinds: ["pop", "olt", "odc", "odp", "closure", "odf", "pole", "manhole", "building", "other"],
        cable_types: ["backbone", "trunk", "distribution", "drop", "internal"],
        roles: ["admin", "noc", "field", "viewer"],
        org: { name: setting("org_name"), tagline: setting("org_tagline") },
      });
    },
  },
  {
    method: "GET",
    path: "/api/settings",
    handler() {
      return json({
        settings: {
          org_name: setting("org_name"),
          org_tagline: setting("org_tagline"),
          support_contact: setting("support_contact"),
          prometheus_url: setting("prometheus_url"),
          rlradius_base: setting("rlradius_base"),
          // Rahasia tidak pernah dikirim ke browser; hanya status terisi.
          rlradius_api_key_set: !!setting("rlradius_api_key"),
          rlradius_secret_key_set: !!setting("rlradius_secret_key"),
          map_pmtiles_file: setting("map_pmtiles_file"),
          // Kunci peta dibaca browser lewat /api/map/config, bukan di sini.
          map_maptiler_key_set: !!setting("map_maptiler_key"),
        },
        integrations: {
          prometheus: !!setting("prometheus_url"),
          rlradius: !!(
            setting("rlradius_base") && setting("rlradius_api_key") && setting("rlradius_secret_key")
          ),
          rlradius_base: !!setting("rlradius_base"),
          maptiler: !!setting("map_maptiler_key"),
        },
      });
    },
  },
  {
    method: "PATCH",
    path: "/api/settings",
    roles: ["admin"],
    handler(ctx) {
      const allowed = [
        "org_name", "org_tagline", "support_contact", "prometheus_url", "rlradius_base",
        "rlradius_api_key", "rlradius_secret_key",
        "map_pmtiles_file", "map_maptiler_key", "map_maptiler_base", "map_tiles_cache",
        "map_public_url",
      ];
      const secret = new Set(["rlradius_api_key", "rlradius_secret_key", "map_maptiler_key"]);
      const changed = {};
      for (const [k, v] of Object.entries(ctx.body || {})) {
        if (!allowed.includes(k)) throw bad(`Setting tidak dikenal: ${k}`);
        const val = optStr(v, 1000) || "";
        setSetting(k, val);
        changed[k] = secret.has(k) ? (val ? "diperbarui" : "dihapus") : val;
      }
      audit(ctx, "update", "settings", null, changed);
      return json({ ok: true });
    },
  },
  {
    method: "GET",
    path: "/api/audit",
    roles: ["admin", "noc"],
    handler({ url }) {
      const limit = Math.min(int(url.searchParams.get("limit") || 100, "limit", { min: 1, max: 500 }), 500);
      const q = (url.searchParams.get("q") || "").trim();
      const rows = q
        ? all(
            `SELECT * FROM audit_log WHERE entity LIKE ? OR action LIKE ? OR username LIKE ? OR entity_id LIKE ?
             ORDER BY id DESC LIMIT ?`,
            [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, limit],
          )
        : all("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", [limit]);
      return json({
        entries: rows.map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null })),
      });
    },
  },
  {
    method: "GET",
    path: "/api/search",
    handler({ url }) {
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) return json({ nodes: [], cables: [], cores: [], customers: [] });
      const p = `%${q}%`;
      return json({
        nodes: all("SELECT id, code, name, kind, lat, lng FROM nodes WHERE code LIKE ? OR name LIKE ? LIMIT 8", [p, p]),
        cables: all("SELECT id, code, name, cable_type, fiber_count FROM cables WHERE code LIKE ? OR name LIKE ? LIMIT 8", [p, p]),
        cores: all(
          `SELECT c.id, c.number, c.color, c.status, cb.code AS cable_code
             FROM cores c JOIN cables cb ON cb.id = c.cable_id
            WHERE cb.code LIKE ? AND c.number = CAST(? AS INTEGER) LIMIT 8`,
          [p, q],
        ),
        customers: all("SELECT id, code, name, phone, status FROM customers WHERE code LIKE ? OR name LIKE ? OR phone LIKE ? LIMIT 8", [p, p, p]),
      });
    },
  },
];
