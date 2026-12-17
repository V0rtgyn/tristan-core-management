// Inventaris plant: nodes, cables, cores, ports, splitters.
import { all, get, run, tx } from "../../db.js";
import {
  json, int, num, optStr, reqStr, oneOf, bad, notFound, conflict, pagination, like, parseJsonField,
} from "../../http.js";
import { audit } from "../../audit.js";
import { coreColor, tubeOf } from "../../colors.js";
import { walk } from "./graph.js";

const NODE_KINDS = ["pop", "olt", "odc", "odp", "closure", "odf", "pole", "manhole", "building", "other"];
const NODE_STATUS = ["planned", "active", "maintenance", "retired"];
const CABLE_TYPES = ["backbone", "trunk", "distribution", "drop", "internal"];
const CABLE_STATUS = ["planned", "installed", "in_service", "faulty", "retired"];
const CORE_STATUS = ["spare", "reserved", "in_service", "faulty", "retired"];
const PORT_KINDS = ["odf", "odp", "pon", "ethernet", "splitter", "other"];
const PORT_STATUS = ["free", "used", "reserved", "faulty"];
const SPLITTER_RATIOS = [2, 4, 8, 16, 32, 64];
const SPLITTER_STATUS = ["planned", "active", "faulty", "retired"];

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function isUniqueError(err) {
  return /UNIQUE constraint failed/i.test(String(err?.message || ""));
}

function insertRow(table, obj) {
  const cols = Object.keys(obj);
  const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  return Number(run(sql, cols.map((c) => obj[c])).lastInsertRowid);
}

function updateRow(table, id, obj, { touch = false } = {}) {
  const cols = Object.keys(obj);
  if (!cols.length && !touch) return;
  const sets = cols.map((c) => `${c} = ?`);
  if (touch) sets.push("updated_at = datetime('now')");
  run(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`, [...cols.map((c) => obj[c]), id]);
}

function coord(v, name, min, max) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${name} harus berupa angka`);
  if (n < min || n > max) throw bad(`${name} harus antara ${min} dan ${max}`);
  return n;
}

function metaWrite(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "object") return JSON.stringify(v);
  try {
    return JSON.stringify(JSON.parse(v));
  } catch {
    throw bad("meta bukan JSON yang valid");
  }
}

function parseRoute(v) {
  if (v === null || v === undefined || v === "") return null;
  let obj = v;
  if (typeof v === "string") {
    try {
      obj = JSON.parse(v);
    } catch {
      throw bad("route_geojson bukan JSON yang valid");
    }
  }
  if (!obj || typeof obj !== "object" || obj.type !== "LineString") {
    throw bad("route_geojson harus berupa GeoJSON LineString");
  }
  if (!Array.isArray(obj.coordinates) || obj.coordinates.length < 2) {
    throw bad("route_geojson minimal memiliki 2 titik");
  }
  for (const pt of obj.coordinates) {
    if (!Array.isArray(pt) || pt.length < 2) throw bad("Titik route_geojson tidak valid");
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) throw bad("Longitude route_geojson di luar rentang");
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw bad("Latitude route_geojson di luar rentang");
  }
  return JSON.stringify(obj);
}

const withMeta = (row) => (row ? { ...row, meta: parseJsonField(row.meta, null) } : row);
const withRoute = (row) =>
  row ? { ...row, route_geojson: parseJsonField(row.route_geojson, null), meta: parseJsonField(row.meta, null) } : row;

// ── Nodes ───────────────────────────────────────────────────────────────────

function nodeOr404(id) {
  const node = get("SELECT * FROM nodes WHERE id = ?", [id]);
  if (!node) throw notFound("Node tidak ditemukan");
  return node;
}

const NODE_PORT_JOIN = `
  SELECT p.*, n.code AS node_code, d.name AS device_name, c.number AS core_number, cb.code AS cable_code,
         cu.id AS customer_id, cu.name AS customer_name
    FROM ports p
    LEFT JOIN nodes n ON n.id = p.node_id
    LEFT JOIN devices d ON d.id = p.device_id
    LEFT JOIN cores c ON c.id = p.core_id
    LEFT JOIN cables cb ON cb.id = c.cable_id
    LEFT JOIN customers cu ON cu.port_id = p.id`;

function fetchPort(id) {
  const port = get(`${NODE_PORT_JOIN} WHERE p.id = ?`, [id]);
  if (!port) throw notFound("Port tidak ditemukan");
  return port;
}

function fetchSplitter(id) {
  const row = get("SELECT * FROM splitters WHERE id = ?", [id]);
  if (!row) throw notFound("Splitter tidak ditemukan");
  return attachOutputs([row])[0];
}

function attachOutputs(splitters) {
  if (!splitters.length) return [];
  const ids = splitters.map((s) => s.id);
  const ph = ids.map(() => "?").join(",");
  const outs = all(
    `SELECT so.id, so.splitter_id, so.number, so.core_id, so.core_side, so.port_id,
            c.number AS core_number, c.color AS core_color, cb.code AS core_cable,
            p.name AS port_name, p.kind AS port_kind
       FROM splitter_outputs so
       LEFT JOIN cores c ON c.id = so.core_id
       LEFT JOIN cables cb ON cb.id = c.cable_id
       LEFT JOIN ports p ON p.id = so.port_id
      WHERE so.splitter_id IN (${ph})
      ORDER BY so.number`,
    ids,
  );
  const inputIds = splitters.map((s) => s.input_core_id).filter((v) => v != null);
  const inputMap = new Map();
  if (inputIds.length) {
    const iph = inputIds.map(() => "?").join(",");
    const rows = all(
      `SELECT c.id, c.number, c.color, cb.code AS cable_code
         FROM cores c JOIN cables cb ON cb.id = c.cable_id
        WHERE c.id IN (${iph})`,
      inputIds,
    );
    for (const r of rows) inputMap.set(r.id, r);
  }
  return splitters.map((s) => ({
    ...s,
    input_core: s.input_core_id != null ? inputMap.get(s.input_core_id) || null : null,
    outputs: outs
      .filter((o) => o.splitter_id === s.id)
      .map((o) => ({
        id: o.id,
        number: o.number,
        core_id: o.core_id,
        core_side: o.core_side,
        port_id: o.port_id,
        core: o.core_id
          ? { id: o.core_id, number: o.core_number, color: o.core_color, cable_code: o.core_cable }
          : null,
        port: o.port_id ? { id: o.port_id, name: o.port_name, kind: o.port_kind } : null,
      })),
  }));
}

function fetchSplitters({ nodeId = null } = {}) {
  const rows = nodeId == null
    ? all("SELECT * FROM splitters ORDER BY code")
    : all("SELECT * FROM splitters WHERE node_id = ? ORDER BY code", [nodeId]);
  return attachOutputs(rows);
}

// ── Core end helpers ────────────────────────────────────────────────────────

function coreEndUsage(coreId, side, { excludePortId = null, excludeSplitterId = null, excludeOutputId = null } = {}) {
  const port = get("SELECT id, name FROM ports WHERE core_id = ? AND core_side = ? AND id <> ?", [
    coreId, side, excludePortId == null ? -1 : excludePortId,
  ]);
  const splice = get(
    `SELECT id, node_id, tray, slot FROM splices
      WHERE (core_a_id = ? AND core_a_side = ?) OR (core_b_id = ? AND core_b_side = ?)`,
    [coreId, side, coreId, side],
  );
  const splitterInput = get(
    "SELECT id, code FROM splitters WHERE input_core_id = ? AND input_core_side = ? AND id <> ?",
    [coreId, side, excludeSplitterId == null ? -1 : excludeSplitterId],
  );
  const splitterOutput = get(
    `SELECT so.id, so.number, s.code
       FROM splitter_outputs so JOIN splitters s ON s.id = so.splitter_id
      WHERE so.core_id = ? AND so.core_side = ? AND so.id <> ?`,
    [coreId, side, excludeOutputId == null ? -1 : excludeOutputId],
  );
  return { port, splice, splitterInput, splitterOutput };
}

function coreEndUsageParts(usage) {
  const parts = [];
  if (usage.port) parts.push(`port ${usage.port.name}`);
  if (usage.splice) parts.push("splice");
  if (usage.splitterInput) parts.push(`input splitter ${usage.splitterInput.code}`);
  if (usage.splitterOutput) parts.push(`output splitter ${usage.splitterOutput.code} #${usage.splitterOutput.number}`);
  return parts;
}

function validateCoreEndAtNode(coreId, side, nodeId, opts = {}) {
  const core = get(
    `SELECT c.id, c.number, cb.code, cb.from_node_id, cb.to_node_id
       FROM cores c JOIN cables cb ON cb.id = c.cable_id WHERE c.id = ?`,
    [coreId],
  );
  if (!core) throw notFound("Core tidak ditemukan");
  const endNode = side === "a" ? core.from_node_id : core.to_node_id;
  if (endNode == null || endNode !== nodeId) {
    throw bad(`Ujung ${side} ${core.code} core ${core.number} tidak berada di node ini`);
  }
  const usage = coreEndUsage(coreId, side, opts);
  const parts = coreEndUsageParts(usage);
  if (parts.length) throw conflict(`Ujung core sudah dipakai (${parts.join(", ")})`);
  return core;
}

function hasCoreConnection(coreId) {
  if (get("SELECT 1 FROM splices WHERE core_a_id = ? OR core_b_id = ? LIMIT 1", [coreId, coreId])) return true;
  if (get("SELECT 1 FROM ports WHERE core_id = ? LIMIT 1", [coreId])) return true;
  if (get("SELECT 1 FROM splitters WHERE input_core_id = ? LIMIT 1", [coreId])) return true;
  if (get("SELECT 1 FROM splitter_outputs WHERE core_id = ? LIMIT 1", [coreId])) return true;
  return false;
}

function coreStats(cores) {
  const stats = { total: cores.length, spare: 0, reserved: 0, in_service: 0, faulty: 0, retired: 0 };
  for (const c of cores) if (stats[c.status] !== undefined) stats[c.status]++;
  const used = stats.in_service + stats.reserved;
  stats.used_pct = stats.total ? Math.round((used / stats.total) * 1000) / 10 : 0;
  return stats;
}

function cableEndSummaries(coreIds) {
  const ends = new Map();
  if (!coreIds.length) return ends;
  const free = () => ({ type: "free", label: "Tersedia" });
  for (const id of coreIds) {
    ends.set(`${id}:a`, free());
    ends.set(`${id}:b`, free());
  }
  const ph = coreIds.map(() => "?").join(",");

  const splices = all(
    `SELECT s.*, ca.number AS a_number, cba.code AS a_cable, cb.number AS b_number, cbb.code AS b_cable
       FROM splices s
       JOIN cores ca ON ca.id = s.core_a_id JOIN cables cba ON cba.id = ca.cable_id
       JOIN cores cb ON cb.id = s.core_b_id JOIN cables cbb ON cbb.id = cb.cable_id
      WHERE s.core_a_id IN (${ph}) OR s.core_b_id IN (${ph})`,
    [...coreIds, ...coreIds],
  );
  for (const s of splices) {
    if (ends.has(`${s.core_a_id}:${s.core_a_side}`)) {
      ends.set(`${s.core_a_id}:${s.core_a_side}`, {
        type: "splice", label: `Splice ${s.b_cable} #${s.b_number}`, splice_id: s.id, node_id: s.node_id,
      });
    }
    if (ends.has(`${s.core_b_id}:${s.core_b_side}`)) {
      ends.set(`${s.core_b_id}:${s.core_b_side}`, {
        type: "splice", label: `Splice ${s.a_cable} #${s.a_number}`, splice_id: s.id, node_id: s.node_id,
      });
    }
  }

  const ports = all(`SELECT id, name, core_id, core_side FROM ports WHERE core_id IN (${ph})`, coreIds);
  for (const p of ports) {
    if (ends.has(`${p.core_id}:${p.core_side}`)) {
      ends.set(`${p.core_id}:${p.core_side}`, {
        type: "port", label: p.name, port_id: p.id,
      });
    }
  }

  const inputs = all(
    `SELECT id, code, ratio, input_core_id, input_core_side FROM splitters WHERE input_core_id IN (${ph})`,
    coreIds,
  );
  for (const s of inputs) {
    if (ends.has(`${s.input_core_id}:${s.input_core_side}`)) {
      ends.set(`${s.input_core_id}:${s.input_core_side}`, {
        type: "splitter_input", label: `${s.code} 1:${s.ratio} input`, splitter_id: s.id,
      });
    }
  }

  const outputs = all(
    `SELECT so.number, so.core_id, so.core_side, s.id AS splitter_id, s.code, s.ratio
       FROM splitter_outputs so JOIN splitters s ON s.id = so.splitter_id
      WHERE so.core_id IN (${ph})`,
    coreIds,
  );
  for (const o of outputs) {
    if (ends.has(`${o.core_id}:${o.core_side}`)) {
      ends.set(`${o.core_id}:${o.core_side}`, {
        type: "splitter_output",
        label: `${o.code} 1:${o.ratio} output ${o.number}`,
        splitter_id: o.splitter_id,
        output_number: o.number,
      });
    }
  }
  return ends;
}

// ── Node routes ─────────────────────────────────────────────────────────────

const nodeRoutes = [
  {
    method: "GET",
    path: "/api/nodes",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const kind = url.searchParams.get("kind");
      const status = url.searchParams.get("status");
      const parentId = url.searchParams.get("parent_id");
      const q = (url.searchParams.get("q") || "").trim();
      if (kind) { where.push("n.kind = ?"); params.push(kind); }
      if (status) { where.push("n.status = ?"); params.push(status); }
      if (parentId !== null && parentId !== "") { where.push("n.parent_id = ?"); params.push(int(parentId, "parent_id", { min: 1 })); }
      if (q) { where.push("(n.code LIKE ? OR n.name LIKE ? OR n.address LIKE ?)"); const p = like(q); params.push(p, p, p); }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM nodes n ${clause}`, params).n;
      const items = all(
        `SELECT n.*,
                (SELECT COUNT(*) FROM ports p WHERE p.node_id = n.id) AS ports_total,
                (SELECT COUNT(*) FROM ports p WHERE p.node_id = n.id AND p.status = 'used') AS ports_used
           FROM nodes n ${clause}
          ORDER BY n.code
          LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      ).map(withMeta);
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/nodes/:id",
    handler({ params }) {
      const id = int(params.id, "id node", { min: 1 });
      const node = withMeta(nodeOr404(id));
      const ports = all(`${NODE_PORT_JOIN} WHERE p.node_id = ? ORDER BY p.name`, [id]);
      const splitters = fetchSplitters({ nodeId: id });
      const cables = all(
        `SELECT c.*, fn.code AS from_code, tn.code AS to_code
           FROM cables c
           LEFT JOIN nodes fn ON fn.id = c.from_node_id
           LEFT JOIN nodes tn ON tn.id = c.to_node_id
          WHERE c.from_node_id = ? OR c.to_node_id = ?
          ORDER BY c.code`,
        [id, id],
      ).map(withRoute);
      const children = all("SELECT * FROM nodes WHERE parent_id = ? ORDER BY code", [id]).map(withMeta);
      const customers = all(
        `SELECT cu.*, p.name AS port_name
           FROM customers cu JOIN ports p ON p.id = cu.port_id
          WHERE p.node_id = ? ORDER BY cu.name`,
        [id],
      );
      const portTotal = ports.length;
      const portUsed = ports.filter((p) => p.status === "used").length;
      const stats = {
        port_total: portTotal,
        port_used: portUsed,
        port_free: portTotal - portUsed,
        cable_count: cables.length,
        customer_count: customers.length,
      };
      return json({ node, ports, splitters, cables, children, customers, stats });
    },
  },
  {
    method: "POST",
    path: "/api/nodes",
    roles: ["admin", "noc"],
    handler(ctx) {
      const b = ctx.body || {};
      const code = reqStr(b.code, "Kode node", { max: 60 });
      const name = reqStr(b.name, "Nama node");
      const kind = oneOf(b.kind, NODE_KINDS, "Jenis node");
      const lat = coord(b.lat, "Latitude", -90, 90);
      const lng = coord(b.lng, "Longitude", -180, 180);
      const parentId = b.parent_id == null || b.parent_id === "" ? null : int(b.parent_id, "Parent node", { min: 1 });
      if (parentId != null && !get("SELECT id FROM nodes WHERE id = ?", [parentId])) {
        throw notFound("Parent node tidak ditemukan");
      }
      const status = b.status == null ? "active" : oneOf(b.status, NODE_STATUS, "Status node");
      const capacity = b.capacity_ports == null || b.capacity_ports === ""
        ? null : int(b.capacity_ports, "Kapasitas port", { min: 0, max: 100000 });
      let id;
      try {
        id = insertRow("nodes", {
          code, name, kind, lat, lng,
          address: optStr(b.address, 1000),
          parent_id: parentId,
          capacity_ports: capacity,
          status,
          install_date: optStr(b.install_date, 40),
          photo_url: optStr(b.photo_url, 500),
          notes: optStr(b.notes, 4000),
          meta: metaWrite(b.meta),
        });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Kode node sudah dipakai");
        throw err;
      }
      audit(ctx, "create", "node", id, { code, kind });
      return json({ node: withMeta(get("SELECT * FROM nodes WHERE id = ?", [id])) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/nodes/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "id node", { min: 1 });
      const existing = nodeOr404(id);
      const b = ctx.body || {};
      const fields = {};
      if (has(b, "code")) fields.code = reqStr(b.code, "Kode node", { max: 60 });
      if (has(b, "name")) fields.name = reqStr(b.name, "Nama node");
      if (has(b, "kind")) fields.kind = oneOf(b.kind, NODE_KINDS, "Jenis node");
      if (has(b, "lat")) fields.lat = coord(b.lat, "Latitude", -90, 90);
      if (has(b, "lng")) fields.lng = coord(b.lng, "Longitude", -180, 180);
      if (has(b, "address")) fields.address = optStr(b.address, 1000);
      if (has(b, "parent_id")) {
        const parentId = b.parent_id == null || b.parent_id === "" ? null : int(b.parent_id, "Parent node", { min: 1 });
        if (parentId === id) throw bad("Parent node tidak boleh dirinya sendiri");
        if (parentId != null && !get("SELECT id FROM nodes WHERE id = ?", [parentId])) {
          throw notFound("Parent node tidak ditemukan");
        }
        fields.parent_id = parentId;
      }
      if (has(b, "capacity_ports")) {
        fields.capacity_ports = b.capacity_ports == null || b.capacity_ports === ""
          ? null : int(b.capacity_ports, "Kapasitas port", { min: 0, max: 100000 });
      }
      if (has(b, "status")) fields.status = oneOf(b.status, NODE_STATUS, "Status node");
      if (has(b, "install_date")) fields.install_date = optStr(b.install_date, 40);
      if (has(b, "photo_url")) fields.photo_url = optStr(b.photo_url, 500);
      if (has(b, "notes")) fields.notes = optStr(b.notes, 4000);
      if (has(b, "meta")) fields.meta = metaWrite(b.meta);
      try {
        updateRow("nodes", id, fields, { touch: true });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Kode node sudah dipakai");
        throw err;
      }
      audit(ctx, "update", "node", id, { fields: Object.keys(fields) });
      return json({ node: withMeta(get("SELECT * FROM nodes WHERE id = ?", [id])) });
    },
  },
  {
    method: "DELETE",
    path: "/api/nodes/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "id node", { min: 1 });
      const node = nodeOr404(id);
      const checks = [
        ["child node", get("SELECT 1 AS x FROM nodes WHERE parent_id = ? LIMIT 1", [id])],
        ["port", get("SELECT 1 AS x FROM ports WHERE node_id = ? LIMIT 1", [id])],
        ["kabel", get("SELECT 1 AS x FROM cables WHERE from_node_id = ? OR to_node_id = ? LIMIT 1", [id, id])],
        ["splitter", get("SELECT 1 AS x FROM splitters WHERE node_id = ? LIMIT 1", [id])],
        ["pelanggan", get(
          "SELECT 1 AS x FROM customers cu JOIN ports p ON p.id = cu.port_id WHERE p.node_id = ? LIMIT 1",
          [id],
        )],
      ];
      const used = checks.filter(([, row]) => row).map(([label]) => label);
      if (used.length) throw conflict(`Node masih dipakai oleh ${used.join(", ")}`);
      run("DELETE FROM nodes WHERE id = ?", [id]);
      audit(ctx, "delete", "node", id, { code: node.code });
      return json({ ok: true });
    },
  },
];

// ── Cable routes ────────────────────────────────────────────────────────────

function cableOr404(id) {
  const cable = get("SELECT * FROM cables WHERE id = ?", [id]);
  if (!cable) throw notFound("Kabel tidak ditemukan");
  return cable;
}

function validateNodesPair(fromId, toId) {
  if (fromId == null || toId == null) throw bad("Node asal dan node tujuan wajib diisi");
  if (fromId === toId) throw bad("Node asal dan node tujuan harus berbeda");
  if (!get("SELECT id FROM nodes WHERE id = ?", [fromId])) throw notFound("Node asal tidak ditemukan");
  if (!get("SELECT id FROM nodes WHERE id = ?", [toId])) throw notFound("Node tujuan tidak ditemukan");
}

const cableRoutes = [
  {
    method: "GET",
    path: "/api/cables",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const q = (url.searchParams.get("q") || "").trim();
      const type = url.searchParams.get("type");
      const status = url.searchParams.get("status");
      const fromNode = url.searchParams.get("from_node_id");
      const toNode = url.searchParams.get("to_node_id");
      if (q) { where.push("(c.code LIKE ? OR c.name LIKE ? OR c.owner LIKE ?)"); const p = like(q); params.push(p, p, p); }
      if (type) { where.push("c.cable_type = ?"); params.push(type); }
      if (status) { where.push("c.status = ?"); params.push(status); }
      if (fromNode !== null && fromNode !== "") { where.push("c.from_node_id = ?"); params.push(int(fromNode, "from_node_id", { min: 1 })); }
      if (toNode !== null && toNode !== "") { where.push("c.to_node_id = ?"); params.push(int(toNode, "to_node_id", { min: 1 })); }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM cables c ${clause}`, params).n;
      const items = all(
        `SELECT c.*, fn.code AS from_code, tn.code AS to_code,
                (SELECT COUNT(*) FROM cores co WHERE co.cable_id = c.id) AS cores_total,
                (SELECT COUNT(*) FROM cores co WHERE co.cable_id = c.id AND co.status IN ('in_service','reserved')) AS cores_used,
                (SELECT COUNT(*) FROM cores co WHERE co.cable_id = c.id AND co.status = 'spare') AS cores_spare
           FROM cables c
           LEFT JOIN nodes fn ON fn.id = c.from_node_id
           LEFT JOIN nodes tn ON tn.id = c.to_node_id
           ${clause}
          ORDER BY c.code
          LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      ).map(withRoute);
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/cables/:id",
    handler({ params }) {
      const id = int(params.id, "id kabel", { min: 1 });
      const cable = withRoute(cableOr404(id));
      const fromNode = cable.from_node_id ? get("SELECT * FROM nodes WHERE id = ?", [cable.from_node_id]) : null;
      const toNode = cable.to_node_id ? get("SELECT * FROM nodes WHERE id = ?", [cable.to_node_id]) : null;
      const coresRaw = all("SELECT * FROM cores WHERE cable_id = ? ORDER BY number", [id]);
      const ends = cableEndSummaries(coresRaw.map((c) => c.id));
      const cores = coresRaw.map((c) => ({
        ...c,
        ends: {
          a: ends.get(`${c.id}:a`) || { type: "free", label: "Tersedia" },
          b: ends.get(`${c.id}:b`) || { type: "free", label: "Tersedia" },
        },
      }));
      const splitterRows = all(
        `SELECT DISTINCT s.* FROM splitters s
          WHERE s.input_core_id IN (SELECT id FROM cores WHERE cable_id = ?)
             OR EXISTS (
               SELECT 1 FROM splitter_outputs so JOIN cores c ON c.id = so.core_id
                WHERE so.splitter_id = s.id AND c.cable_id = ?
             )
          ORDER BY s.code`,
        [id, id],
      );
      return json({
        cable,
        from_node: fromNode ? withMeta(fromNode) : null,
        to_node: toNode ? withMeta(toNode) : null,
        cores,
        stats: coreStats(coresRaw),
        splitters: attachOutputs(splitterRows),
      });
    },
  },
  {
    method: "POST",
    path: "/api/cables",
    roles: ["admin", "noc"],
    handler(ctx) {
      const b = ctx.body || {};
      const code = reqStr(b.code, "Kode kabel", { max: 60 });
      const cableType = oneOf(b.cable_type ?? "distribution", CABLE_TYPES, "Jenis kabel");
      const fromId = int(b.from_node_id, "Node asal", { min: 1 });
      const toId = int(b.to_node_id, "Node tujuan", { min: 1 });
      validateNodesPair(fromId, toId);
      const fiberCount = int(b.fiber_count, "Jumlah core", { min: 1, max: 1152 });
      const fibersPerTube = b.fibers_per_tube == null || b.fibers_per_tube === ""
        ? 12 : int(b.fibers_per_tube, "Core per tube", { min: 1, max: fiberCount });
      const tubeCount = b.tube_count == null || b.tube_count === ""
        ? Math.ceil(fiberCount / fibersPerTube) : int(b.tube_count, "Jumlah tube", { min: 1, max: 1152 });
      const lengthM = b.length_m == null || b.length_m === "" ? null : num(b.length_m, "Panjang kabel");
      if (lengthM != null && lengthM < 0) throw bad("Panjang kabel minimal 0");
      const route = parseRoute(b.route_geojson);
      const status = b.status == null ? "in_service" : oneOf(b.status, CABLE_STATUS, "Status kabel");
      let cableId;
      try {
        tx(() => {
          cableId = insertRow("cables", {
            code,
            name: optStr(b.name, 200),
            cable_type: cableType,
            from_node_id: fromId,
            to_node_id: toId,
            fiber_count: fiberCount,
            tube_count: tubeCount,
            fibers_per_tube: fibersPerTube,
            length_m: lengthM,
            route_geojson: route,
            status,
            owner: optStr(b.owner, 200),
            install_date: optStr(b.install_date, 40),
            notes: optStr(b.notes, 4000),
            meta: metaWrite(b.meta),
          });
          for (let n = 1; n <= fiberCount; n++) {
            insertRow("cores", {
              cable_id: cableId,
              tube_number: tubeOf(n, fibersPerTube),
              number: n,
              color: coreColor(n),
              status: "spare",
            });
          }
        });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Kode kabel sudah dipakai");
        throw err;
      }
      audit(ctx, "create", "cable", cableId, { code, fiber_count: fiberCount });
      return json({ cable: withRoute(get("SELECT * FROM cables WHERE id = ?", [cableId])) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/cables/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "id kabel", { min: 1 });
      const existing = cableOr404(id);
      const b = ctx.body || {};
      if (has(b, "fiber_count") && int(b.fiber_count, "Jumlah core", { min: 1, max: 1152 }) !== existing.fiber_count) {
        throw bad("Jumlah core tidak dapat diubah setelah kabel dibuat");
      }
      const fields = {};
      if (has(b, "code")) fields.code = reqStr(b.code, "Kode kabel", { max: 60 });
      if (has(b, "name")) fields.name = optStr(b.name, 200);
      if (has(b, "cable_type")) fields.cable_type = oneOf(b.cable_type, CABLE_TYPES, "Jenis kabel");
      const fromId = has(b, "from_node_id") ? int(b.from_node_id, "Node asal", { min: 1 }) : existing.from_node_id;
      const toId = has(b, "to_node_id") ? int(b.to_node_id, "Node tujuan", { min: 1 }) : existing.to_node_id;
      if (has(b, "from_node_id") || has(b, "to_node_id")) {
        validateNodesPair(fromId, toId);
        fields.from_node_id = fromId;
        fields.to_node_id = toId;
      }
      if (has(b, "tube_count")) fields.tube_count = b.tube_count == null || b.tube_count === "" ? null : int(b.tube_count, "Jumlah tube", { min: 1, max: 1152 });
      if (has(b, "fibers_per_tube")) fields.fibers_per_tube = b.fibers_per_tube == null || b.fibers_per_tube === "" ? null : int(b.fibers_per_tube, "Core per tube", { min: 1, max: 1152 });
      if (has(b, "length_m")) {
        const v = b.length_m == null || b.length_m === "" ? null : num(b.length_m, "Panjang kabel");
        if (v != null && v < 0) throw bad("Panjang kabel minimal 0");
        fields.length_m = v;
      }
      if (has(b, "route_geojson")) fields.route_geojson = parseRoute(b.route_geojson);
      if (has(b, "status")) fields.status = oneOf(b.status, CABLE_STATUS, "Status kabel");
      if (has(b, "owner")) fields.owner = optStr(b.owner, 200);
      if (has(b, "install_date")) fields.install_date = optStr(b.install_date, 40);
      if (has(b, "notes")) fields.notes = optStr(b.notes, 4000);
      if (has(b, "meta")) fields.meta = metaWrite(b.meta);
      try {
        updateRow("cables", id, fields, { touch: true });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Kode kabel sudah dipakai");
        throw err;
      }
      audit(ctx, "update", "cable", id, { fields: Object.keys(fields) });
      return json({ cable: withRoute(get("SELECT * FROM cables WHERE id = ?", [id])) });
    },
  },
  {
    method: "DELETE",
    path: "/api/cables/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "id kabel", { min: 1 });
      const cable = cableOr404(id);
      const coreFilter = "SELECT id FROM cores WHERE cable_id = ?";
      const used = [
        ["splice", get(`SELECT 1 AS x FROM splices WHERE core_a_id IN (${coreFilter}) OR core_b_id IN (${coreFilter}) LIMIT 1`, [id, id])],
        ["port", get(`SELECT 1 AS x FROM ports WHERE core_id IN (${coreFilter}) LIMIT 1`, [id])],
        ["splitter", get(`SELECT 1 AS x FROM splitters WHERE input_core_id IN (${coreFilter}) LIMIT 1`, [id])],
        ["splitter", get(`SELECT 1 AS x FROM splitter_outputs WHERE core_id IN (${coreFilter}) LIMIT 1`, [id])],
      ].filter(([, row]) => row).map(([label]) => label);
      if (used.length) throw conflict(`Kabel tidak dapat dihapus karena core masih dipakai oleh ${[...new Set(used)].join(", ")}`);
      tx(() => {
        run("DELETE FROM cores WHERE cable_id = ?", [id]);
        run("DELETE FROM cables WHERE id = ?", [id]);
      });
      audit(ctx, "delete", "cable", id, { code: cable.code });
      return json({ ok: true });
    },
  },
];

// ── Core routes ─────────────────────────────────────────────────────────────

const coreRoutes = [
  {
    method: "GET",
    path: "/api/cores",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const cableId = url.searchParams.get("cable_id");
      const status = url.searchParams.get("status");
      const q = (url.searchParams.get("q") || "").trim();
      if (cableId !== null && cableId !== "") { where.push("c.cable_id = ?"); params.push(int(cableId, "cable_id", { min: 1 })); }
      if (status) { where.push("c.status = ?"); params.push(status); }
      if (q) {
        where.push("(cb.code LIKE ? OR cb.name LIKE ? OR c.purpose LIKE ? OR CAST(c.number AS TEXT) LIKE ?)");
        const p = like(q);
        params.push(p, p, p, p);
      }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(`SELECT COUNT(*) AS n FROM cores c JOIN cables cb ON cb.id = c.cable_id ${clause}`, params).n;
      const items = all(
        `SELECT c.*, cb.code AS cable_code, cb.name AS cable_name, cb.fiber_count
           FROM cores c JOIN cables cb ON cb.id = c.cable_id
           ${clause}
          ORDER BY cb.code, c.number
          LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/cores/:id",
    handler({ params }) {
      const id = int(params.id, "id core", { min: 1 });
      const core = get("SELECT * FROM cores WHERE id = ?", [id]);
      if (!core) throw notFound("Core tidak ditemukan");
      const cable = withRoute(get("SELECT * FROM cables WHERE id = ?", [core.cable_id]));
      const ends = {};
      for (const side of ["a", "b"]) {
        const nodeId = side === "a" ? cable.from_node_id : cable.to_node_id;
        const node = nodeId ? get("SELECT id, code, name FROM nodes WHERE id = ?", [nodeId]) : null;
        const splice = get(
          `SELECT s.*, ca.number AS a_number, cba.code AS a_cable, cb.number AS b_number, cbb.code AS b_cable
             FROM splices s
             JOIN cores ca ON ca.id = s.core_a_id JOIN cables cba ON cba.id = ca.cable_id
             JOIN cores cb ON cb.id = s.core_b_id JOIN cables cbb ON cbb.id = cb.cable_id
            WHERE (s.core_a_id = ? AND s.core_a_side = ?) OR (s.core_b_id = ? AND s.core_b_side = ?)`,
          [id, side, id, side],
        );
        const port = get(
          `SELECT p.id, p.name, p.kind, p.node_id, p.device_id, p.status
             FROM ports p WHERE p.core_id = ? AND p.core_side = ?`,
          [id, side],
        );
        const splitterOutput = get(
          `SELECT so.id, so.number, so.port_id, s.id AS splitter_id, s.code AS splitter_code, s.ratio
             FROM splitter_outputs so JOIN splitters s ON s.id = so.splitter_id
            WHERE so.core_id = ? AND so.core_side = ?`,
          [id, side],
        );
        ends[side] = {
          node_id: nodeId,
          node_code: node ? node.code : null,
          node_name: node ? node.name : null,
          splice,
          port,
          splitter_output: splitterOutput,
        };
      }
      const trace = walk({ type: "core", coreId: core.id, side: "a" });
      return json({ core, cable, ends, trace });
    },
  },
  {
    method: "PATCH",
    path: "/api/cores/:id",
    roles: ["admin", "noc", "field"],
    handler(ctx) {
      const id = int(ctx.params.id, "id core", { min: 1 });
      const core = get("SELECT * FROM cores WHERE id = ?", [id]);
      if (!core) throw notFound("Core tidak ditemukan");
      const b = ctx.body || {};
      const fields = {};
      if (has(b, "status")) {
        const status = oneOf(b.status, CORE_STATUS, "Status core");
        if (status === "retired" && hasCoreConnection(id)) {
          throw conflict("Core masih terhubung, tidak dapat di-retire");
        }
        fields.status = status;
      }
      if (has(b, "purpose")) fields.purpose = optStr(b.purpose, 200);
      if (has(b, "notes")) fields.notes = optStr(b.notes, 4000);
      updateRow("cores", id, fields, { touch: true });
      audit(ctx, "update", "core", id, { fields: Object.keys(fields) });
      return json({ core: get("SELECT * FROM cores WHERE id = ?", [id]) });
    },
  },
];

// ── Port routes ─────────────────────────────────────────────────────────────

function portNodeId(body) {
  const hasNode = body.node_id != null && body.node_id !== "";
  const hasDevice = body.device_id != null && body.device_id !== "";
  if (hasNode === hasDevice) throw bad("Port harus menempel ke tepat satu node atau device");
  if (hasNode) {
    const nodeId = int(body.node_id, "Node", { min: 1 });
    if (!get("SELECT id FROM nodes WHERE id = ?", [nodeId])) throw notFound("Node tidak ditemukan");
    return { nodeId, deviceId: null };
  }
  const deviceId = int(body.device_id, "Device", { min: 1 });
  if (!get("SELECT id FROM devices WHERE id = ?", [deviceId])) throw notFound("Device tidak ditemukan");
  return { nodeId: null, deviceId };
}

function validatePortCore(coreIdRaw, sideRaw, { nodeId, excludePortId = null }) {
  if (nodeId == null) throw bad("Port perangkat tidak dapat menterminasi core");
  const coreId = int(coreIdRaw, "Core", { min: 1 });
  const side = optStr(sideRaw, 5);
  if (side !== "a" && side !== "b") throw bad("Sisi core harus a atau b");
  validateCoreEndAtNode(coreId, side, nodeId, { excludePortId });
  return { coreId, side };
}

const portRoutes = [
  {
    method: "GET",
    path: "/api/ports",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const nodeId = url.searchParams.get("node_id");
      const deviceId = url.searchParams.get("device_id");
      const kind = url.searchParams.get("kind");
      const status = url.searchParams.get("status");
      const q = (url.searchParams.get("q") || "").trim();
      if (nodeId !== null && nodeId !== "") { where.push("p.node_id = ?"); params.push(int(nodeId, "node_id", { min: 1 })); }
      if (deviceId !== null && deviceId !== "") { where.push("p.device_id = ?"); params.push(int(deviceId, "device_id", { min: 1 })); }
      if (kind) { where.push("p.kind = ?"); params.push(kind); }
      if (status) { where.push("p.status = ?"); params.push(status); }
      if (q) {
        where.push("(p.name LIKE ? OR n.code LIKE ? OR n.name LIKE ? OR d.name LIKE ? OR cb.code LIKE ? OR cu.name LIKE ? OR cu.code LIKE ?)");
        const p = like(q);
        params.push(p, p, p, p, p, p, p);
      }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const total = get(
        `SELECT COUNT(*) AS n FROM ports p
           LEFT JOIN nodes n ON n.id = p.node_id
           LEFT JOIN devices d ON d.id = p.device_id
           LEFT JOIN cores c ON c.id = p.core_id
           LEFT JOIN cables cb ON cb.id = c.cable_id
           LEFT JOIN customers cu ON cu.port_id = p.id
         ${clause}`,
        params,
      ).n;
      const items = all(
        `${NODE_PORT_JOIN}
         ${clause}
         ORDER BY n.code, d.name, p.name
         LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items, total, limit, offset });
    },
  },
  {
    method: "POST",
    path: "/api/ports",
    roles: ["admin", "noc"],
    handler(ctx) {
      const b = ctx.body || {};
      const { nodeId, deviceId } = portNodeId(b);
      const name = reqStr(b.name, "Nama port", { max: 100 });
      const kind = oneOf(b.kind, PORT_KINDS, "Jenis port");
      const status = b.status == null ? "free" : oneOf(b.status, PORT_STATUS, "Status port");
      let coreId = null;
      let coreSide = null;
      if (b.core_id != null && b.core_id !== "") {
        ({ coreId, side: coreSide } = validatePortCore(b.core_id, b.core_side, { nodeId }));
      } else if (b.core_side != null && b.core_side !== "") {
        throw bad("Sisi core diisi tanpa core");
      }
      let id;
      try {
        id = insertRow("ports", {
          node_id: nodeId,
          device_id: deviceId,
          name,
          kind,
          core_id: coreId,
          core_side: coreSide,
          status,
          notes: optStr(b.notes, 2000),
        });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Nama port sudah dipakai pada node/device ini");
        throw err;
      }
      audit(ctx, "create", "port", id, { name, kind, node_id: nodeId, device_id: deviceId });
      return json({ port: fetchPort(id) }, 201);
    },
  },
  {
    method: "POST",
    path: "/api/ports/bulk",
    roles: ["admin", "noc"],
    handler(ctx) {
      const b = ctx.body || {};
      const nodeId = int(b.node_id, "Node", { min: 1 });
      if (!get("SELECT id FROM nodes WHERE id = ?", [nodeId])) throw notFound("Node tidak ditemukan");
      const kind = oneOf(b.kind, PORT_KINDS, "Jenis port");
      const prefix = reqStr(b.name_prefix, "Prefix nama port", { max: 80 });
      const start = b.start == null || b.start === "" ? 1 : int(b.start, "Nomor awal", { min: 0, max: 1_000_000 });
      const count = int(b.count, "Jumlah port", { min: 1, max: 128 });
      const ids = [];
      try {
        tx(() => {
          for (let i = 0; i < count; i++) {
            ids.push(insertRow("ports", {
              node_id: nodeId,
              device_id: null,
              name: `${prefix}${start + i}`,
              kind,
              status: "free",
            }));
          }
        });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Sebagian nama port sudah dipakai pada node ini");
        throw err;
      }
      audit(ctx, "create", "port", null, { bulk: true, node_id: nodeId, count, prefix, start });
      return json({ ports: ids.map(fetchPort) }, 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/ports/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "id port", { min: 1 });
      const existing = get("SELECT * FROM ports WHERE id = ?", [id]);
      if (!existing) throw notFound("Port tidak ditemukan");
      const b = ctx.body || {};
      const fields = {};
      if (has(b, "name")) fields.name = reqStr(b.name, "Nama port", { max: 100 });
      if (has(b, "kind")) fields.kind = oneOf(b.kind, PORT_KINDS, "Jenis port");
      if (has(b, "status")) fields.status = oneOf(b.status, PORT_STATUS, "Status port");
      if (has(b, "notes")) fields.notes = optStr(b.notes, 2000);
      if (has(b, "core_id") || has(b, "core_side")) {
        if (b.core_id == null || b.core_id === "") {
          fields.core_id = null;
          fields.core_side = null;
        } else {
          const { coreId, side } = validatePortCore(b.core_id, has(b, "core_side") ? b.core_side : existing.core_side, {
            nodeId: existing.node_id,
            excludePortId: id,
          });
          fields.core_id = coreId;
          fields.core_side = side;
        }
      }
      try {
        updateRow("ports", id, fields);
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Nama port sudah dipakai pada node/device ini");
        throw err;
      }
      audit(ctx, "update", "port", id, { fields: Object.keys(fields) });
      return json({ port: fetchPort(id) });
    },
  },
  {
    method: "DELETE",
    path: "/api/ports/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "id port", { min: 1 });
      const port = get("SELECT * FROM ports WHERE id = ?", [id]);
      if (!port) throw notFound("Port tidak ditemukan");
      const checks = [
        ["patch", get("SELECT 1 AS x FROM patches WHERE port_a_id = ? OR port_b_id = ? LIMIT 1", [id, id])],
        ["pelanggan", get("SELECT 1 AS x FROM customers WHERE port_id = ? LIMIT 1", [id])],
        ["output splitter", get("SELECT 1 AS x FROM splitter_outputs WHERE port_id = ? LIMIT 1", [id])],
      ];
      const used = checks.filter(([, row]) => row).map(([label]) => label);
      if (used.length) throw conflict(`Port masih dipakai oleh ${used.join(", ")}`);
      run("DELETE FROM ports WHERE id = ?", [id]);
      audit(ctx, "delete", "port", id, { name: port.name });
      return json({ ok: true });
    },
  },
];

// ── Splitter routes ─────────────────────────────────────────────────────────

function splitterOr404(id) {
  const row = get("SELECT * FROM splitters WHERE id = ?", [id]);
  if (!row) throw notFound("Splitter tidak ditemukan");
  return row;
}

const splitterRoutes = [
  {
    method: "GET",
    path: "/api/splitters",
    handler({ url }) {
      const nodeId = url.searchParams.get("node_id");
      const items = fetchSplitters({
        nodeId: nodeId !== null && nodeId !== "" ? int(nodeId, "node_id", { min: 1 }) : null,
      });
      return json({ items });
    },
  },
  {
    method: "POST",
    path: "/api/splitters",
    roles: ["admin", "noc"],
    handler(ctx) {
      const b = ctx.body || {};
      const nodeId = int(b.node_id, "Node", { min: 1 });
      if (!get("SELECT id FROM nodes WHERE id = ?", [nodeId])) throw notFound("Node tidak ditemukan");
      const code = reqStr(b.code, "Kode splitter", { max: 60 });
      const ratio = oneOf(int(b.ratio, "Rasio", { min: 2, max: 64 }), SPLITTER_RATIOS, "Rasio splitter");
      let inputCoreId = null;
      let inputCoreSide = null;
      if (b.input_core_id != null && b.input_core_id !== "") {
        inputCoreId = int(b.input_core_id, "Core input", { min: 1 });
        inputCoreSide = optStr(b.input_core_side, 5);
        if (inputCoreSide !== "a" && inputCoreSide !== "b") throw bad("Sisi core input harus a atau b");
        validateCoreEndAtNode(inputCoreId, inputCoreSide, nodeId);
      } else if (b.input_core_side != null && b.input_core_side !== "") {
        throw bad("Sisi core input diisi tanpa core input");
      }
      const status = b.status == null ? "active" : oneOf(b.status, SPLITTER_STATUS, "Status splitter");
      let id;
      try {
        tx(() => {
          id = insertRow("splitters", {
            node_id: nodeId,
            code,
            ratio,
            input_core_id: inputCoreId,
            input_core_side: inputCoreSide,
            parent_splitter_id: null,
            status,
            notes: optStr(b.notes, 2000),
          });
          for (let n = 1; n <= ratio; n++) {
            insertRow("splitter_outputs", { splitter_id: id, number: n });
          }
        });
      } catch (err) {
        if (isUniqueError(err)) {
          throw conflict("Kode splitter sudah dipakai pada node ini atau ujung core sudah terpakai");
        }
        throw err;
      }
      audit(ctx, "create", "splitter", id, { node_id: nodeId, code, ratio });
      return json({ splitter: fetchSplitter(id) }, 201);
    },
  },
  {
    method: "PUT",
    path: "/api/splitters/:id/outputs/:number",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "id splitter", { min: 1 });
      const number = int(ctx.params.number, "Nomor output", { min: 1 });
      const splitter = splitterOr404(id);
      const output = get("SELECT * FROM splitter_outputs WHERE splitter_id = ? AND number = ?", [id, number]);
      if (!output) throw notFound("Output splitter tidak ditemukan");
      const b = ctx.body || {};

      let coreId = has(b, "core_id") ? (b.core_id == null || b.core_id === "" ? null : int(b.core_id, "Core", { min: 1 })) : output.core_id;
      let coreSide = coreId == null ? null : (has(b, "core_side") ? optStr(b.core_side, 5) : output.core_side);
      if (coreId != null && coreSide !== "a" && coreSide !== "b") throw bad("Sisi core harus a atau b");
      if (coreId != null) {
        validateCoreEndAtNode(coreId, coreSide, splitter.node_id, { excludeOutputId: output.id });
      }
      let portId = has(b, "port_id") ? (b.port_id == null || b.port_id === "" ? null : int(b.port_id, "Port", { min: 1 })) : output.port_id;
      if (portId != null) {
        const port = get("SELECT id, name, node_id FROM ports WHERE id = ?", [portId]);
        if (!port) throw notFound("Port tidak ditemukan");
        if (port.node_id == null || port.node_id !== splitter.node_id) {
          throw bad("Port harus berada di node yang sama dengan splitter");
        }
        const other = get("SELECT id FROM splitter_outputs WHERE port_id = ? AND id <> ?", [portId, output.id]);
        if (other) throw conflict(`Port ${port.name} sudah dipakai output splitter lain`);
      }
      try {
        tx(() => {
          run("UPDATE splitter_outputs SET core_id = NULL, core_side = NULL, port_id = NULL WHERE id = ?", [output.id]);
          run("UPDATE splitter_outputs SET core_id = ?, core_side = ?, port_id = ? WHERE id = ?", [
            coreId, coreSide, portId, output.id,
          ]);
        });
      } catch (err) {
        if (isUniqueError(err)) throw conflict("Ujung core atau port sudah dipakai output splitter lain");
        throw err;
      }
      audit(ctx, "update", "splitter_output", output.id, { splitter_id: id, number, core_id: coreId, core_side: coreSide, port_id: portId });
      return json({ output: fetchSplitter(id).outputs.find((o) => o.number === number) });
    },
  },
  {
    method: "PATCH",
    path: "/api/splitters/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "id splitter", { min: 1 });
      splitterOr404(id);
      const b = ctx.body || {};
      const fields = {};
      if (has(b, "status")) fields.status = oneOf(b.status, SPLITTER_STATUS, "Status splitter");
      if (has(b, "notes")) fields.notes = optStr(b.notes, 2000);
      if (has(b, "parent_splitter_id")) {
        const parentId = b.parent_splitter_id == null || b.parent_splitter_id === ""
          ? null : int(b.parent_splitter_id, "Parent splitter", { min: 1 });
        if (parentId === id) throw bad("Parent splitter tidak boleh dirinya sendiri");
        if (parentId != null && !get("SELECT id FROM splitters WHERE id = ?", [parentId])) {
          throw notFound("Parent splitter tidak ditemukan");
        }
        fields.parent_splitter_id = parentId;
      }
      updateRow("splitters", id, fields);
      audit(ctx, "update", "splitter", id, { fields: Object.keys(fields) });
      return json({ splitter: fetchSplitter(id) });
    },
  },
  {
    method: "DELETE",
    path: "/api/splitters/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "id splitter", { min: 1 });
      const splitter = splitterOr404(id);
      const connected = get(
        "SELECT 1 AS x FROM splitter_outputs WHERE splitter_id = ? AND (core_id IS NOT NULL OR port_id IS NOT NULL) LIMIT 1",
        [id],
      );
      if (connected) throw conflict("Splitter masih memiliki output terhubung");
      tx(() => {
        run("DELETE FROM splitter_outputs WHERE splitter_id = ?", [id]);
        run("DELETE FROM splitters WHERE id = ?", [id]);
      });
      audit(ctx, "delete", "splitter", id, { code: splitter.code });
      return json({ ok: true });
    },
  },
];

export const inventoryRoutes = [
  ...nodeRoutes,
  ...cableRoutes,
  ...coreRoutes,
  ...portRoutes,
  ...splitterRoutes,
];
