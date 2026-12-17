// Backbone inventory: devices, circuits, prefixes, BGP peers.
import { all, get, run } from "../../db.js";
import {
  json, bad, notFound, conflict, reqStr, optStr, int, oneOf, pagination, like, parseJsonField,
} from "../../http.js";
import { audit } from "../../audit.js";

const DEVICE_ROLES = ["core_router", "distribution_router", "switch", "olt", "server", "other"];
const DEVICE_STATUS = ["active", "maintenance", "offline", "retired"];
const CIRCUIT_TYPES = ["transit", "peering", "backhaul", "dark_fiber", "internal"];
const CIRCUIT_STATUS = ["planned", "active", "degraded", "down", "retired"];
const PREFIX_SOURCES = ["own", "transit", "ix", "customer"];
const BGP_SESSION_TYPES = ["transit", "ix", "customer", "internal"];
const BGP_STATUS = ["established", "idle", "connect", "active", "down"];
const ASN_MAX = 4294967295;

const WRITE = ["admin", "noc"];
const ADMIN = ["admin"];

// ── helpers ─────────────────────────────────────────────────────────────────

function toIntId(v, name) {
  if (v === null || v === undefined || v === "") return null;
  return int(v, name, { min: 1 });
}

function exists(table, id) {
  return !!get(`SELECT id FROM ${table} WHERE id = ?`, [id]);
}

function requireNode(id, name = "site_node_id") {
  if (id !== null && !exists("nodes", id)) throw bad(`${name} tidak ditemukan`);
  return id;
}

function requireDevice(id, name = "device_id") {
  if (!exists("devices", id)) throw bad(`${name} tidak ditemukan`);
  return id;
}

function metaIn(v) {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  return typeof v === "string" ? v : JSON.stringify(v);
}

function metaOut(v) {
  return parseJsonField(v, null);
}

function deviceOut(row) {
  return row ? { ...row, meta: metaOut(row.meta) } : row;
}

function findDevice(id) {
  const row = get(
    `SELECT d.*, n.code AS site_code
       FROM devices d LEFT JOIN nodes n ON n.id = d.site_node_id
      WHERE d.id = ?`,
    [id],
  );
  return deviceOut(row);
}

function codeTaken(table, code, exceptId = null) {
  const row = exceptId
    ? get(`SELECT id FROM ${table} WHERE code = ? AND id <> ?`, [code, exceptId])
    : get(`SELECT id FROM ${table} WHERE code = ?`, [code]);
  return !!row;
}

// Validasi CIDR IPv4/IPv6 sederhana (tanpa library eksternal).
function isCidr(value) {
  const s = String(value || "").trim();
  const slash = s.lastIndexOf("/");
  if (slash <= 0) return false;
  const addr = s.slice(0, slash);
  const maskStr = s.slice(slash + 1);
  if (!/^\d{1,3}$/.test(maskStr)) return false;
  const mask = Number(maskStr);

  if (addr.includes(":")) {
    // IPv6
    if (mask > 128) return false;
    if (!/^[0-9a-fA-F:]+$/.test(addr)) return false;
    if ((addr.match(/::/g) || []).length > 1) return false;
    return true;
  }

  // IPv4
  if (mask > 32) return false;
  const parts = addr.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

// ── devices ─────────────────────────────────────────────────────────────────

function deviceFields(body, { partial = false, id = null } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!partial || has("code")) {
    out.code = reqStr(body.code, "Kode perangkat", { max: 60 });
    if (codeTaken("devices", out.code, id)) throw conflict(`Kode perangkat sudah dipakai: ${out.code}`);
  }
  if (!partial || has("name")) out.name = reqStr(body.name, "Nama perangkat", { max: 200 });
  if (!partial || has("role")) out.role = oneOf(reqStr(body.role, "Role"), DEVICE_ROLES, "Role");
  if (!partial || has("vendor")) out.vendor = optStr(body.vendor, 120);
  if (!partial || has("model")) out.model = optStr(body.model, 120);
  if (!partial || has("mgmt_ip")) out.mgmt_ip = optStr(body.mgmt_ip, 64);
  if (!partial || has("site_node_id")) out.site_node_id = requireNode(toIntId(body.site_node_id, "site_node_id"));
  if (!partial || has("snmp_version")) out.snmp_version = optStr(body.snmp_version, 20);
  if (!partial || has("status")) out.status = oneOf(body.status ?? "active", DEVICE_STATUS, "Status");
  if (!partial || has("notes")) out.notes = optStr(body.notes);
  if (!partial || has("meta")) out.meta = metaIn(body.meta);
  return out;
}

function insertRow(table, obj) {
  const cols = Object.keys(obj);
  const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  return Number(run(sql, cols.map((c) => obj[c])).lastInsertRowid);
}

function updateRow(table, id, obj) {
  const cols = Object.keys(obj);
  if (!cols.length) return;
  const sets = cols.map((c) => `${c} = ?`).join(", ");
  run(`UPDATE ${table} SET ${sets}, updated_at = datetime('now') WHERE id = ?`, [
    ...cols.map((c) => obj[c]),
    id,
  ]);
}

export const backboneRoutes = [
  // ── Devices ───────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/devices",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const role = url.searchParams.get("role");
      if (role) {
        oneOf(role, DEVICE_ROLES, "Role");
        where.push("d.role = ?");
        params.push(role);
      }
      const site = url.searchParams.get("site_node_id");
      if (site) {
        where.push("d.site_node_id = ?");
        params.push(int(site, "site_node_id", { min: 1 }));
      }
      const q = (url.searchParams.get("q") || "").trim();
      if (q) {
        where.push("(d.code LIKE ? ESCAPE '\\' OR d.name LIKE ? ESCAPE '\\' OR d.mgmt_ip LIKE ? ESCAPE '\\')");
        const p = like(q);
        params.push(p, p, p);
      }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM devices d ${w}`, params).n;
      const rows = all(
        `SELECT d.*, n.code AS site_code
           FROM devices d LEFT JOIN nodes n ON n.id = d.site_node_id
           ${w}
          ORDER BY d.code LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items: rows.map(deviceOut), total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/devices/:id",
    handler({ params }) {
      const device = findDevice(int(params.id, "id", { min: 1 }));
      if (!device) throw notFound("Perangkat tidak ditemukan");
      return json({ device });
    },
  },
  {
    method: "POST",
    path: "/api/devices",
    roles: WRITE,
    handler(ctx) {
      const data = deviceFields(ctx.body || {});
      const id = insertRow("devices", data);
      audit(ctx, "create", "device", id, { code: data.code });
      return json({ device: findDevice(id) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/devices/:id",
    roles: WRITE,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      const before = findDevice(id);
      if (!before) throw notFound("Perangkat tidak ditemukan");
      const data = deviceFields(ctx.body || {}, { partial: true, id });
      updateRow("devices", id, data);
      audit(ctx, "update", "device", id, data);
      return json({ device: findDevice(id) });
    },
  },
  {
    method: "DELETE",
    path: "/api/devices/:id",
    roles: ADMIN,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      const device = findDevice(id);
      if (!device) throw notFound("Perangkat tidak ditemukan");
      const circuits = get(
        "SELECT COUNT(*) AS n FROM circuits WHERE a_device_id = ? OR z_device_id = ?",
        [id, id],
      ).n;
      if (circuits > 0) throw conflict("Perangkat masih dipakai oleh sirkuit");
      const peers = get("SELECT COUNT(*) AS n FROM bgp_peers WHERE device_id = ?", [id]).n;
      if (peers > 0) throw conflict("Perangkat masih dipakai oleh BGP peer");
      run("DELETE FROM devices WHERE id = ?", [id]);
      audit(ctx, "delete", "device", id, { code: device.code });
      return json({ ok: true });
    },
  },

  // ── Circuits ──────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/circuits",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const type = url.searchParams.get("type");
      if (type) {
        oneOf(type, CIRCUIT_TYPES, "Tipe");
        where.push("c.circuit_type = ?");
        params.push(type);
      }
      const status = url.searchParams.get("status");
      if (status) {
        oneOf(status, CIRCUIT_STATUS, "Status");
        where.push("c.status = ?");
        params.push(status);
      }
      const q = (url.searchParams.get("q") || "").trim();
      if (q) {
        where.push("(c.code LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
        const p = like(q);
        params.push(p, p);
      }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM circuits c ${w}`, params).n;
      const items = all(
        `SELECT c.*, ad.code AS a_device_code, zd.code AS z_device_code
           FROM circuits c
           LEFT JOIN devices ad ON ad.id = c.a_device_id
           LEFT JOIN devices zd ON zd.id = c.z_device_id
           ${w}
          ORDER BY c.code LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/circuits/:id",
    handler({ params }) {
      const id = int(params.id, "id", { min: 1 });
      const circuit = get(
        `SELECT c.*, ad.code AS a_device_code, zd.code AS z_device_code
           FROM circuits c
           LEFT JOIN devices ad ON ad.id = c.a_device_id
           LEFT JOIN devices zd ON zd.id = c.z_device_id
          WHERE c.id = ?`,
        [id],
      );
      if (!circuit) throw notFound("Sirkuit tidak ditemukan");
      return json({ circuit });
    },
  },
  {
    method: "POST",
    path: "/api/circuits",
    roles: WRITE,
    handler(ctx) {
      const data = circuitFields(ctx.body || {});
      const id = insertRow("circuits", data);
      audit(ctx, "create", "circuit", id, { code: data.code });
      return json({ circuit: get("SELECT * FROM circuits WHERE id = ?", [id]) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/circuits/:id",
    roles: WRITE,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      if (!get("SELECT id FROM circuits WHERE id = ?", [id])) throw notFound("Sirkuit tidak ditemukan");
      const data = circuitFields(ctx.body || {}, { partial: true, id });
      updateRow("circuits", id, data);
      audit(ctx, "update", "circuit", id, data);
      return json({ circuit: get("SELECT * FROM circuits WHERE id = ?", [id]) });
    },
  },
  {
    method: "DELETE",
    path: "/api/circuits/:id",
    roles: ADMIN,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      const circuit = get("SELECT code FROM circuits WHERE id = ?", [id]);
      if (!circuit) throw notFound("Sirkuit tidak ditemukan");
      run("DELETE FROM circuits WHERE id = ?", [id]);
      audit(ctx, "delete", "circuit", id, { code: circuit.code });
      return json({ ok: true });
    },
  },

  // ── Prefixes ──────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/prefixes",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const source = url.searchParams.get("source");
      if (source) {
        oneOf(source, PREFIX_SOURCES, "Sumber");
        where.push("source = ?");
        params.push(source);
      }
      const q = (url.searchParams.get("q") || "").trim();
      if (q) {
        where.push("(prefix LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR vrf LIKE ? ESCAPE '\\')");
        const p = like(q);
        params.push(p, p, p);
      }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM prefixes ${w}`, params).n;
      const items = all(
        `SELECT * FROM prefixes ${w} ORDER BY prefix, vrf LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/prefixes/:id",
    handler({ params }) {
      const id = int(params.id, "id", { min: 1 });
      const prefix = get("SELECT * FROM prefixes WHERE id = ?", [id]);
      if (!prefix) throw notFound("Prefix tidak ditemukan");
      return json({ prefix });
    },
  },
  {
    method: "POST",
    path: "/api/prefixes",
    roles: WRITE,
    handler(ctx) {
      const data = prefixFields(ctx.body || {});
      const id = insertRow("prefixes", data);
      audit(ctx, "create", "prefix", id, { prefix: data.prefix, vrf: data.vrf });
      return json({ prefix: get("SELECT * FROM prefixes WHERE id = ?", [id]) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/prefixes/:id",
    roles: WRITE,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      const before = get("SELECT * FROM prefixes WHERE id = ?", [id]);
      if (!before) throw notFound("Prefix tidak ditemukan");
      const data = prefixFields(ctx.body || {}, { partial: true, id });
      updateRow("prefixes", id, data);
      audit(ctx, "update", "prefix", id, data);
      return json({ prefix: get("SELECT * FROM prefixes WHERE id = ?", [id]) });
    },
  },
  {
    method: "DELETE",
    path: "/api/prefixes/:id",
    roles: ADMIN,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      const prefix = get("SELECT prefix, vrf FROM prefixes WHERE id = ?", [id]);
      if (!prefix) throw notFound("Prefix tidak ditemukan");
      run("DELETE FROM prefixes WHERE id = ?", [id]);
      audit(ctx, "delete", "prefix", id, { prefix: prefix.prefix, vrf: prefix.vrf });
      return json({ ok: true });
    },
  },

  // ── BGP peers ─────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/bgp-peers",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const deviceId = url.searchParams.get("device_id");
      if (deviceId) {
        where.push("p.device_id = ?");
        params.push(int(deviceId, "device_id", { min: 1 }));
      }
      const sessionType = url.searchParams.get("session_type");
      if (sessionType) {
        oneOf(sessionType, BGP_SESSION_TYPES, "Tipe sesi");
        where.push("p.session_type = ?");
        params.push(sessionType);
      }
      const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM bgp_peers p ${w}`, params).n;
      const items = all(
        `SELECT p.*, d.code AS device_code
           FROM bgp_peers p JOIN devices d ON d.id = p.device_id
           ${w}
          ORDER BY p.name LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/bgp-peers/:id",
    handler({ params }) {
      const id = int(params.id, "id", { min: 1 });
      const peer = get(
        `SELECT p.*, d.code AS device_code
           FROM bgp_peers p JOIN devices d ON d.id = p.device_id
          WHERE p.id = ?`,
        [id],
      );
      if (!peer) throw notFound("BGP peer tidak ditemukan");
      return json({ peer });
    },
  },
  {
    method: "POST",
    path: "/api/bgp-peers",
    roles: WRITE,
    handler(ctx) {
      const data = peerFields(ctx.body || {});
      const id = insertRow("bgp_peers", data);
      audit(ctx, "create", "bgp_peer", id, { name: data.name, device_id: data.device_id });
      return json({ peer: get("SELECT * FROM bgp_peers WHERE id = ?", [id]) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/bgp-peers/:id",
    roles: WRITE,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      if (!get("SELECT id FROM bgp_peers WHERE id = ?", [id])) throw notFound("BGP peer tidak ditemukan");
      const data = peerFields(ctx.body || {}, { partial: true });
      updateRow("bgp_peers", id, data);
      audit(ctx, "update", "bgp_peer", id, data);
      return json({ peer: get("SELECT * FROM bgp_peers WHERE id = ?", [id]) });
    },
  },
  {
    method: "DELETE",
    path: "/api/bgp-peers/:id",
    roles: ADMIN,
    handler(ctx) {
      const id = int(ctx.params.id, "id", { min: 1 });
      const peer = get("SELECT name FROM bgp_peers WHERE id = ?", [id]);
      if (!peer) throw notFound("BGP peer tidak ditemukan");
      run("DELETE FROM bgp_peers WHERE id = ?", [id]);
      audit(ctx, "delete", "bgp_peer", id, { name: peer.name });
      return json({ ok: true });
    },
  },
];

// ── field normalizers ───────────────────────────────────────────────────────

function circuitFields(body, { partial = false, id = null } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!partial || has("code")) {
    out.code = reqStr(body.code, "Kode sirkuit", { max: 60 });
    if (codeTaken("circuits", out.code, id)) throw conflict(`Kode sirkuit sudah dipakai: ${out.code}`);
  }
  if (!partial || has("name")) out.name = optStr(body.name, 200);
  if (!partial || has("circuit_type")) {
    out.circuit_type = oneOf(reqStr(body.circuit_type, "Tipe sirkuit"), CIRCUIT_TYPES, "Tipe sirkuit");
  }
  if (!partial || has("a_device_id")) {
    const a = toIntId(body.a_device_id, "a_device_id");
    out.a_device_id = a === null ? null : requireDevice(a, "a_device_id");
  }
  if (!partial || has("a_interface")) out.a_interface = optStr(body.a_interface, 120);
  if (!partial || has("z_device_id")) {
    const z = toIntId(body.z_device_id, "z_device_id");
    out.z_device_id = z === null ? null : requireDevice(z, "z_device_id");
  }
  if (!partial || has("z_interface")) out.z_interface = optStr(body.z_interface, 120);
  if (!partial || has("capacity_mbps")) {
    out.capacity_mbps = body.capacity_mbps === null || body.capacity_mbps === "" || body.capacity_mbps === undefined
      ? null
      : int(body.capacity_mbps, "Kapasitas", { min: 0 });
  }
  if (!partial || has("provider")) out.provider = optStr(body.provider, 200);
  if (!partial || has("cost_idr")) {
    out.cost_idr = body.cost_idr === null || body.cost_idr === "" || body.cost_idr === undefined
      ? null
      : int(body.cost_idr, "Biaya", { min: 0 });
  }
  if (!partial || has("status")) out.status = oneOf(body.status ?? "active", CIRCUIT_STATUS, "Status");
  if (!partial || has("install_date")) out.install_date = optStr(body.install_date, 20);
  if (!partial || has("notes")) out.notes = optStr(body.notes);
  return out;
}

function prefixFields(body, { partial = false, id = null } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!partial || has("prefix")) {
    out.prefix = reqStr(body.prefix, "Prefix", { max: 64 });
    if (!isCidr(out.prefix)) throw bad("Prefix harus dalam format CIDR IPv4/IPv6, mis. 103.147.8.0/24");
  }
  if (!partial || has("vrf")) out.vrf = optStr(body.vrf, 64) || "default";
  if (!partial || has("description")) out.description = optStr(body.description);
  if (!partial || has("source")) out.source = oneOf(body.source ?? "own", PREFIX_SOURCES, "Sumber");
  if (!partial || has("asn")) {
    out.asn = body.asn === null || body.asn === "" || body.asn === undefined
      ? null
      : int(body.asn, "ASN", { min: 0, max: ASN_MAX });
  }
  if (!partial || has("valid_from")) out.valid_from = optStr(body.valid_from, 20);
  if (!partial || has("notes")) out.notes = optStr(body.notes);

  const vrf = out.vrf ?? (get("SELECT vrf FROM prefixes WHERE id = ?", [id])?.vrf);
  const prefix = out.prefix ?? (get("SELECT prefix FROM prefixes WHERE id = ?", [id])?.prefix);
  if (prefix && vrf) {
    const dup = id
      ? get("SELECT id FROM prefixes WHERE prefix = ? AND vrf = ? AND id <> ?", [prefix, vrf, id])
      : get("SELECT id FROM prefixes WHERE prefix = ? AND vrf = ?", [prefix, vrf]);
    if (dup) throw conflict(`Prefix ${prefix} pada VRF ${vrf} sudah ada`);
  }
  return out;
}

function peerFields(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (!partial || has("device_id")) {
    out.device_id = requireDevice(int(body.device_id, "device_id", { min: 1 }), "device_id");
  }
  if (!partial || has("name")) out.name = reqStr(body.name, "Nama peer", { max: 200 });
  if (!partial || has("peer_as")) {
    out.peer_as = body.peer_as === null || body.peer_as === "" || body.peer_as === undefined
      ? null
      : int(body.peer_as, "peer_as", { min: 0, max: ASN_MAX });
  }
  if (!partial || has("peer_ip")) out.peer_ip = optStr(body.peer_ip, 64);
  if (!partial || has("session_type")) {
    out.session_type = oneOf(reqStr(body.session_type, "Tipe sesi"), BGP_SESSION_TYPES, "Tipe sesi");
  }
  if (!partial || has("status")) out.status = oneOf(body.status ?? "established", BGP_STATUS, "Status");
  if (!partial || has("prefix_count")) {
    out.prefix_count = body.prefix_count === null || body.prefix_count === "" || body.prefix_count === undefined
      ? null
      : int(body.prefix_count, "Jumlah prefix", { min: 0 });
  }
  if (!partial || has("notes")) out.notes = optStr(body.notes);
  return out;
}
