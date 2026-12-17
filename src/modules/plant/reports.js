// Laporan: ringkasan, kapasitas, dampak gangguan, export CSV/JSON.
import { all, get } from "../../db.js";
import { bad, notFound, json, int, optStr, reqStr, oneOf, csv, csvResponse } from "../../http.js";
import { walk } from "./graph.js";

const pct = (used, total) => {
  const t = Number(total) || 0;
  if (t <= 0) return 0;
  return Math.round((Number(used) || 0) / t * 10000) / 100;
};

const generatedAt = () => new Date().toISOString();

// ── Kapasitas core per kabel (dipakai summary.top_cables & capacity.cables) ──
function cableCapacityRows() {
  const rows = all(
    `SELECT cb.id, cb.code, cb.name, cb.fiber_count,
            COUNT(c.id) AS total,
            COALESCE(SUM(CASE WHEN c.status = 'spare'      THEN 1 ELSE 0 END), 0) AS spare,
            COALESCE(SUM(CASE WHEN c.status = 'reserved'   THEN 1 ELSE 0 END), 0) AS reserved,
            COALESCE(SUM(CASE WHEN c.status = 'in_service' THEN 1 ELSE 0 END), 0) AS in_service,
            COALESCE(SUM(CASE WHEN c.status = 'faulty'     THEN 1 ELSE 0 END), 0) AS faulty,
            COALESCE(SUM(CASE WHEN c.status = 'retired'    THEN 1 ELSE 0 END), 0) AS retired
       FROM cables cb
       LEFT JOIN cores c ON c.cable_id = cb.id
      GROUP BY cb.id
      ORDER BY cb.code`,
  );
  return rows
    .map((r) => {
      const used = r.total - r.spare;
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        fiber_count: r.fiber_count,
        used,
        total: r.total,
        spare: r.spare,
        reserved: r.reserved,
        in_service: r.in_service,
        faulty: r.faulty,
        retired: r.retired,
        used_pct: pct(used, r.total),
      };
    })
    .sort((a, b) => b.used_pct - a.used_pct || a.code.localeCompare(b.code));
}

function coreCapacity() {
  const r = get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'spare' THEN 1 ELSE 0 END), 0) AS spare
       FROM cores`,
  );
  const total = r?.total || 0;
  const spare = r?.spare || 0;
  return { core_total: total, core_used: total - spare, core_spare: spare };
}

function odpPortCapacity() {
  const r = get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'used' THEN 1 ELSE 0 END), 0) AS used
       FROM ports WHERE kind = 'odp'`,
  );
  return { odp_ports_total: r?.total || 0, odp_ports_used: r?.used || 0 };
}

function summaryHandler() {
  const counts = get(
    `SELECT
       (SELECT COUNT(*) FROM nodes)     AS nodes,
       (SELECT COUNT(*) FROM cables)    AS cables,
       (SELECT COUNT(*) FROM cores)     AS cores,
       (SELECT COUNT(*) FROM customers) AS customers,
       (SELECT COUNT(*) FROM devices)   AS devices,
       (SELECT COUNT(*) FROM circuits)  AS circuits`,
  );
  const core = coreCapacity();
  const odp = odpPortCapacity();
  const splitters = get("SELECT COUNT(*) AS n FROM splitters")?.n || 0;

  const recent_events = all(
    `SELECT id, level, category, message, entity, entity_id, created_at
       FROM events ORDER BY created_at DESC, id DESC LIMIT 8`,
  );

  const top_cables = cableCapacityRows()
    .slice(0, 5)
    .map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      fiber_count: c.fiber_count,
      used: c.used,
      used_pct: c.used_pct,
    }));

  return json({
    counts,
    capacity: {
      core_total: core.core_total,
      core_used: core.core_used,
      core_spare: core.core_spare,
      odp_ports_total: odp.odp_ports_total,
      odp_ports_used: odp.odp_ports_used,
      splitters,
    },
    recent_events,
    top_cables,
    generated_at: generatedAt(),
  });
}

function capacityHandler() {
  const cables = cableCapacityRows().map((c) => ({
    id: c.id,
    code: c.code,
    name: c.name,
    fiber_count: c.fiber_count,
    used: c.used,
    spare: c.spare,
    reserved: c.reserved,
    in_service: c.in_service,
    faulty: c.faulty,
    used_pct: c.used_pct,
  }));

  const odps = all(
    `SELECT n.id, n.code, n.name,
            COUNT(p.id) AS ports_total,
            COALESCE(SUM(CASE WHEN p.status = 'used' THEN 1 ELSE 0 END), 0) AS ports_used,
            COALESCE(SUM(CASE WHEN p.status = 'free' THEN 1 ELSE 0 END), 0) AS ports_free
       FROM nodes n
       LEFT JOIN ports p ON p.node_id = n.id AND p.kind = 'odp'
      WHERE n.kind = 'odp'
      GROUP BY n.id
      ORDER BY n.code`,
  )
    .map((r) => ({ ...r, used_pct: pct(r.ports_used, r.ports_total) }))
    .sort((a, b) => b.used_pct - a.used_pct || a.code.localeCompare(b.code));

  const splitters = all(
    `SELECT s.id, s.code, n.code AS node_code, s.ratio,
            COUNT(so.id) AS outputs_total,
            COALESCE(SUM(CASE WHEN so.core_id IS NOT NULL OR so.port_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS outputs_used
       FROM splitters s
       JOIN nodes n ON n.id = s.node_id
       LEFT JOIN splitter_outputs so ON so.splitter_id = s.id
      GROUP BY s.id
      ORDER BY n.code, s.code`,
  ).map((r) => ({ ...r, used_pct: pct(r.outputs_used, r.outputs_total) }));

  return json({ cables, odps, splitters, generated_at: generatedAt() });
}

// ── Dampak gangguan ─────────────────────────────────────────────────────────
function impactHandler({ url }) {
  const raw = {
    cable_id: url.searchParams.get("cable_id"),
    core_id: url.searchParams.get("core_id"),
    node_id: url.searchParams.get("node_id"),
  };
  const present = Object.entries(raw).filter(([, v]) => v !== null && String(v).trim() !== "");
  if (present.length !== 1) {
    throw bad("Sertakan tepat satu: cable_id, core_id, atau node_id");
  }
  const [kind, rawId] = present[0];
  const id = int(rawId, kind, { min: 1 });

  let reason;
  let cableCode = null;
  let nodeSet = null;

  if (kind === "cable_id") {
    const cable = get("SELECT id, code FROM cables WHERE id = ?", [id]);
    if (!cable) throw notFound("Kabel tidak ditemukan");
    reason = `Kabel ${cable.code}`;
    cableCode = cable.code;
  } else if (kind === "core_id") {
    const core = get(
      `SELECT c.id, c.number, cb.code AS cable_code
         FROM cores c JOIN cables cb ON cb.id = c.cable_id WHERE c.id = ?`,
      [id],
    );
    if (!core) throw notFound("Core tidak ditemukan");
    reason = `Core ${core.cable_code} #${core.number}`;
    cableCode = core.cable_code;
  } else {
    const node = get("SELECT id, code, name FROM nodes WHERE id = ?", [id]);
    if (!node) throw notFound("Node tidak ditemukan");
    reason = `Node ${node.code}`;
    const descendants = all(
      `WITH RECURSIVE sub(id) AS (
         SELECT ?
         UNION ALL
         SELECT n.id FROM nodes n JOIN sub ON n.parent_id = sub.id
       )
       SELECT id FROM sub`,
      [id],
    );
    nodeSet = new Set(descendants.map((r) => r.id));
  }

  const customers = all(
    `SELECT c.id AS customer_id, c.code, c.name, c.phone, c.status,
            p.id AS port_id, p.name AS port_name, p.kind AS port_kind,
            p.node_id AS port_node_id, p.core_id AS port_core_id, p.core_side AS port_core_side,
            p.device_id AS port_device_id, n.code AS node_code, d.name AS device_name
       FROM customers c
       JOIN ports p ON p.id = c.port_id
       LEFT JOIN nodes n ON n.id = p.node_id
       LEFT JOIN devices d ON d.id = p.device_id
      ORDER BY c.code`,
  );

  const affected = [];
  for (const r of customers) {
    const port = {
      id: r.port_id,
      name: r.port_name,
      kind: r.port_kind,
      node_id: r.port_node_id,
      node_code: r.node_code,
      core_id: r.port_core_id,
      core_side: r.port_core_side,
      device_id: r.port_device_id,
      device_name: r.device_name,
    };
    const via = walk({ type: "port", port, entry: "start" }).via;

    let hit = false;
    if (kind === "cable_id") {
      hit = via.cable_ids.includes(id);
    } else if (kind === "core_id") {
      hit = via.core_ids.includes(id);
    } else {
      hit = via.node_ids.some((nid) => nodeSet.has(nid)) ||
        (r.port_node_id != null && nodeSet.has(r.port_node_id));
    }
    if (!hit) continue;

    affected.push({
      customer_id: r.customer_id,
      code: r.code,
      name: r.name,
      phone: r.phone,
      status: r.status,
      port_name: r.port_name,
      node_code: r.node_code,
      cable_code: cableCode,
    });
  }

  return json({ count: affected.length, reason, affected, generated_at: generatedAt() });
}

// ── Export ──────────────────────────────────────────────────────────────────
const EXPORTS = {
  cables: {
    itemLabel: "Kabel",
    sql: `SELECT cb.id, cb.code, cb.name, cb.cable_type,
                 f.code AS from_code, t.code AS to_code,
                 cb.fiber_count, cb.tube_count, cb.length_m,
                 cb.status, cb.owner, cb.install_date
            FROM cables cb
            LEFT JOIN nodes f ON f.id = cb.from_node_id
            LEFT JOIN nodes t ON t.id = cb.to_node_id
           ORDER BY cb.code`,
    columns: [
      ["code", "Kode"], ["name", "Nama"], ["cable_type", "Tipe"],
      ["from_code", "Dari Node"], ["to_code", "Ke Node"],
      ["fiber_count", "Jumlah Core"], ["tube_count", "Jumlah Tube"],
      ["length_m", "Panjang (m)"], ["status", "Status"],
      ["owner", "Pemilik"], ["install_date", "Tanggal Pasang"],
    ],
  },
  cores: {
    itemLabel: "Core",
    sql: `SELECT c.id, cb.code AS cable_code, c.number, c.tube_number,
                 c.color, c.status, c.purpose
            FROM cores c JOIN cables cb ON cb.id = c.cable_id
           ORDER BY cb.code, c.number`,
    columns: [
      ["cable_code", "Kode Kabel"], ["number", "Nomor Core"],
      ["tube_number", "Tube"], ["color", "Warna"], ["status", "Status"],
      ["purpose", "Peruntukan"],
    ],
  },
  customers: {
    itemLabel: "Pelanggan",
    sql: `SELECT c.id, c.code, c.name, c.phone, c.address, c.package_name,
                 c.bandwidth_mbps, c.status, n.code AS node_code, p.name AS port_name
            FROM customers c
            LEFT JOIN ports p ON p.id = c.port_id
            LEFT JOIN nodes n ON n.id = p.node_id
           ORDER BY c.code`,
    columns: [
      ["code", "Kode"], ["name", "Nama"], ["phone", "Telepon"],
      ["address", "Alamat"], ["package_name", "Paket"],
      ["bandwidth_mbps", "Bandwidth (Mbps)"], ["status", "Status"],
      ["node_code", "Node ODP"], ["port_name", "Port"],
    ],
  },
  nodes: {
    itemLabel: "Node",
    sql: `SELECT n.id, n.code, n.name, n.kind, n.lat, n.lng, n.address,
                 parent.code AS parent_code, n.capacity_ports, n.status, n.install_date
            FROM nodes n
            LEFT JOIN nodes parent ON parent.id = n.parent_id
           ORDER BY n.code`,
    columns: [
      ["code", "Kode"], ["name", "Nama"], ["kind", "Jenis"],
      ["lat", "Latitude"], ["lng", "Longitude"], ["address", "Alamat"],
      ["parent_code", "Node Induk"], ["capacity_ports", "Kapasitas Port"],
      ["status", "Status"], ["install_date", "Tanggal Pasang"],
    ],
  },
  splices: {
    itemLabel: "Splice",
    sql: `SELECT s.id, n.code AS node_code, s.tray, s.slot,
                 cba.code AS cable_a_code, ca.number AS core_a_number, s.core_a_side,
                 cbb.code AS cable_b_code, cb.number AS core_b_number, s.core_b_side,
                 s.splice_type, s.loss_db, s.technician, s.created_at
            FROM splices s
            JOIN nodes n ON n.id = s.node_id
            JOIN cores ca ON ca.id = s.core_a_id
            JOIN cables cba ON cba.id = ca.cable_id
            JOIN cores cb ON cb.id = s.core_b_id
            JOIN cables cbb ON cbb.id = cb.cable_id
           ORDER BY s.id`,
    columns: [
      ["node_code", "Node"], ["tray", "Tray"], ["slot", "Slot"],
      ["cable_a_code", "Kabel A"], ["core_a_number", "Core A"], ["core_a_side", "Sisi A"],
      ["cable_b_code", "Kabel B"], ["core_b_number", "Core B"], ["core_b_side", "Sisi B"],
      ["splice_type", "Tipe"], ["loss_db", "Loss (dB)"],
      ["technician", "Teknisi"], ["created_at", "Dibuat"],
    ],
  },
  ports: {
    itemLabel: "Port",
    sql: `SELECT p.id, n.code AS node_code, d.code AS device_code, p.name, p.kind,
                 p.status, cb.code AS cable_code, c.number AS core_number,
                 p.core_side, cu.code AS customer_code
            FROM ports p
            LEFT JOIN nodes n ON n.id = p.node_id
            LEFT JOIN devices d ON d.id = p.device_id
            LEFT JOIN cores c ON c.id = p.core_id
            LEFT JOIN cables cb ON cb.id = c.cable_id
            LEFT JOIN customers cu ON cu.port_id = p.id
           ORDER BY p.id`,
    columns: [
      ["node_code", "Node"], ["device_code", "Perangkat"], ["name", "Nama Port"],
      ["kind", "Jenis"], ["status", "Status"], ["cable_code", "Kabel"],
      ["core_number", "Core"], ["core_side", "Sisi"], ["customer_code", "Pelanggan"],
    ],
  },
  circuits: {
    itemLabel: "Sirkuit",
    sql: `SELECT ci.id, ci.code, ci.name, ci.circuit_type,
                 ad.code AS a_device_code, ci.a_interface,
                 zd.code AS z_device_code, ci.z_interface,
                 ci.capacity_mbps, ci.provider, ci.cost_idr, ci.status, ci.install_date
            FROM circuits ci
            LEFT JOIN devices ad ON ad.id = ci.a_device_id
            LEFT JOIN devices zd ON zd.id = ci.z_device_id
           ORDER BY ci.code`,
    columns: [
      ["code", "Kode"], ["name", "Nama"], ["circuit_type", "Tipe"],
      ["a_device_code", "Perangkat A"], ["a_interface", "Interface A"],
      ["z_device_code", "Perangkat Z"], ["z_interface", "Interface Z"],
      ["capacity_mbps", "Kapasitas (Mbps)"], ["provider", "Penyedia"],
      ["cost_idr", "Biaya (IDR)"], ["status", "Status"],
      ["install_date", "Tanggal Pasang"],
    ],
  },
  devices: {
    itemLabel: "Perangkat",
    sql: `SELECT d.id, d.code, d.name, d.role, d.vendor, d.model, d.mgmt_ip,
                 n.code AS site_code, d.snmp_version, d.status
            FROM devices d
            LEFT JOIN nodes n ON n.id = d.site_node_id
           ORDER BY d.code`,
    columns: [
      ["code", "Kode"], ["name", "Nama"], ["role", "Peran"],
      ["vendor", "Vendor"], ["model", "Model"], ["mgmt_ip", "IP Manajemen"],
      ["site_code", "Site"], ["snmp_version", "SNMP"], ["status", "Status"],
    ],
  },
};

function exportHandler({ url }) {
  const entity = reqStr(url.searchParams.get("entity"), "entity", { max: 40 }).toLowerCase();
  const def = EXPORTS[entity];
  if (!def) throw bad(`Entitas tidak dikenal: ${entity}`);
  const format = oneOf(
    (optStr(url.searchParams.get("format"), 10) || "csv").toLowerCase(),
    ["csv", "json"],
    "format",
  );

  const items = all(def.sql);

  if (format === "json") {
    return json({ entity, count: items.length, generated_at: generatedAt(), items });
  }

  const columns = def.columns.map(([key, label]) => ({ key, label }));
  const text = csv(items, columns);
  const stamp = new Date().toISOString().slice(0, 10);
  return csvResponse(text, `alinea-core-${entity}-${stamp}.csv`);
}

export const reportsRoutes = [
  { method: "GET", path: "/api/reports/summary", handler: summaryHandler },
  { method: "GET", path: "/api/reports/capacity", handler: capacityHandler },
  { method: "GET", path: "/api/reports/impact", handler: impactHandler },
  { method: "GET", path: "/api/reports/export", handler: exportHandler },
];
