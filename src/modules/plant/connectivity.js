// Splices, patches, pelanggan, dan trace jalur fiber.
import { all, get, run, tx } from "../../db.js";
import {
  json, int, num, optStr, reqStr, bad, conflict, notFound, oneOf, pagination, like,
} from "../../http.js";
import { audit } from "../../audit.js";
import { resolveStart, walk, round } from "./graph.js";

const SIDES = ["a", "b"];
const SPLICE_TYPES = ["fusion", "mechanical", "connector"];
const CUSTOMER_STATUS = ["prospect", "active", "isolated", "terminated"];

function roundLoss(v) {
  return v === null || v === undefined ? null : round(v);
}

function checkLoss(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = num(v, "Loss");
  if (n < 0 || n > 5) throw bad("Loss harus antara 0 dan 5 dB");
  return round(n);
}

// ── Splices ─────────────────────────────────────────────────────────────────
const SPLICE_SELECT = `
  SELECT s.*, n.code AS node_code,
         c1.number AS a_number, c1.color AS a_color, cab1.code AS a_cable_code,
         c2.number AS b_number, c2.color AS b_color, cab2.code AS b_cable_code
    FROM splices s
    JOIN nodes n ON n.id = s.node_id
    JOIN cores c1 ON c1.id = s.core_a_id
    JOIN cables cab1 ON cab1.id = c1.cable_id
    JOIN cores c2 ON c2.id = s.core_b_id
    JOIN cables cab2 ON cab2.id = c2.cable_id`;

function mapSplice(row) {
  if (!row) return null;
  return {
    id: row.id,
    node_id: row.node_id,
    node_code: row.node_code,
    tray: row.tray,
    slot: row.slot,
    core_a_id: row.core_a_id,
    core_a_side: row.core_a_side,
    core_b_id: row.core_b_id,
    core_b_side: row.core_b_side,
    splice_type: row.splice_type,
    loss_db: row.loss_db,
    technician: row.technician,
    notes: row.notes,
    created_at: row.created_at,
    core_a: { number: row.a_number, color: row.a_color, cable_code: row.a_cable_code },
    core_b: { number: row.b_number, color: row.b_color, cable_code: row.b_cable_code },
  };
}

function getSplice(id) {
  return mapSplice(get(`${SPLICE_SELECT} WHERE s.id = ?`, [id]));
}

function coreEnd(id) {
  return get(
    `SELECT c.*, cb.code AS cable_code, cb.from_node_id, cb.to_node_id
       FROM cores c JOIN cables cb ON cb.id = c.cable_id WHERE c.id = ?`,
    [id],
  );
}

function endNodeOf(core, side) {
  return side === "a" ? core.from_node_id : core.to_node_id;
}

// Apakah ujung core sudah dipakai splice, port, atau splitter (input/output).
function endUsed(coreId, side) {
  if (get("SELECT id FROM splices WHERE (core_a_id = ? AND core_a_side = ?) OR (core_b_id = ? AND core_b_side = ?)", [coreId, side, coreId, side])) {
    return "splice";
  }
  if (get("SELECT id FROM ports WHERE core_id = ? AND core_side = ?", [coreId, side])) return "port";
  if (get("SELECT id FROM splitters WHERE input_core_id = ? AND input_core_side = ?", [coreId, side])) return "splitter";
  if (get("SELECT id FROM splitter_outputs WHERE core_id = ? AND core_side = ?", [coreId, side])) return "splitter";
  return null;
}

function validateSpliceEnd(label, core, side, nodeId) {
  const used = endUsed(core.id, side);
  if (used) {
    throw bad(`Ujung ${label} (${core.cable_code} core ${core.number} sisi ${side}) sudah dipakai oleh ${used}`);
  }
  const endNode = endNodeOf(core, side);
  if (endNode !== nodeId) {
    throw bad(`Ujung ${label} (${core.cable_code} core ${core.number} sisi ${side}) tidak berada di node ini`);
  }
}

// ── Patches ─────────────────────────────────────────────────────────────────
const PATCH_SELECT = `
  SELECT p.*,
         pa.name AS port_a_name, pa.node_id AS port_a_node_id, pa.device_id AS port_a_device_id,
         na.code AS port_a_node_code, da.name AS port_a_device_name,
         pb.name AS port_b_name, pb.node_id AS port_b_node_id, pb.device_id AS port_b_device_id,
         nb.code AS port_b_node_code, db.name AS port_b_device_name
    FROM patches p
    JOIN ports pa ON pa.id = p.port_a_id
    LEFT JOIN nodes na ON na.id = pa.node_id
    LEFT JOIN devices da ON da.id = pa.device_id
    JOIN ports pb ON pb.id = p.port_b_id
    LEFT JOIN nodes nb ON nb.id = pb.node_id
    LEFT JOIN devices db ON db.id = pb.device_id`;

function mapPatch(row) {
  if (!row) return null;
  return {
    id: row.id,
    port_a_id: row.port_a_id,
    port_b_id: row.port_b_id,
    loss_db: row.loss_db,
    notes: row.notes,
    created_at: row.created_at,
    port_a: {
      id: row.port_a_id,
      name: row.port_a_name,
      node_id: row.port_a_node_id,
      node_code: row.port_a_node_code,
      device_id: row.port_a_device_id,
      device_name: row.port_a_device_name,
    },
    port_b: {
      id: row.port_b_id,
      name: row.port_b_name,
      node_id: row.port_b_node_id,
      node_code: row.port_b_node_code,
      device_id: row.port_b_device_id,
      device_name: row.port_b_device_name,
    },
  };
}

// ── Customers ───────────────────────────────────────────────────────────────
const CUSTOMER_SELECT = `
  SELECT cu.*, p.name AS port_name, p.node_id AS node_id, n.code AS node_code
    FROM customers cu
    LEFT JOIN ports p ON p.id = cu.port_id
    LEFT JOIN nodes n ON n.id = p.node_id`;

function getCustomer(id) {
  return get(`${CUSTOMER_SELECT} WHERE cu.id = ?`, [id]);
}

function portOf(id) {
  return get(
    `SELECT p.*, n.code AS node_code FROM ports p LEFT JOIN nodes n ON n.id = p.node_id WHERE p.id = ?`,
    [id],
  );
}

// Validasi port pelanggan: kind odp, bebas / sudah dipakai pelanggan ini.
function validateCustomerPort(portId, customerId = null) {
  const port = get("SELECT * FROM ports WHERE id = ?", [portId]);
  if (!port) throw bad("Port tidak ditemukan");
  if (port.kind !== "odp") throw bad("Port pelanggan harus berjenis ODP");
  const holder = get("SELECT id FROM customers WHERE port_id = ?", [portId]);
  if (holder && holder.id !== customerId) throw conflict("Port sudah dipakai pelanggan lain");
  if (!holder && port.status !== "free") {
    throw conflict(`Port tidak tersedia (status ${port.status})`);
  }
  return port;
}

function customerTrace(customerId) {
  const res = resolveStart({ customer_id: customerId });
  if (res.error) return null;
  return walk(res.start);
}

function validateBandwidth(v) {
  if (v === null || v === undefined || v === "") return null;
  return int(v, "Bandwidth", { min: 0 });
}

export const connectivityRoutes = [
  // ── Splices ───────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/splices",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const nodeId = url.searchParams.get("node_id");
      const cableId = url.searchParams.get("cable_id");
      if (nodeId) {
        where.push("s.node_id = ?");
        params.push(int(nodeId, "node_id"));
      }
      if (cableId) {
        where.push("(c1.cable_id = ? OR c2.cable_id = ?)");
        params.push(int(cableId, "cable_id"), int(cableId, "cable_id"));
      }
      const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const total = get(
        `SELECT COUNT(*) AS n FROM splices s
           JOIN cores c1 ON c1.id = s.core_a_id
           JOIN cores c2 ON c2.id = s.core_b_id${clause}`,
        params,
      ).n;
      const rows = all(
        `${SPLICE_SELECT}${clause} ORDER BY s.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items: rows.map(mapSplice), total, limit, offset });
    },
  },
  {
    method: "POST",
    path: "/api/splices",
    roles: ["admin", "noc", "field"],
    handler(ctx) {
      const { body } = ctx;
      const nodeId = int(body.node_id, "Node", { min: 1 });
      const node = get("SELECT id FROM nodes WHERE id = ?", [nodeId]);
      if (!node) throw bad("Node tidak ditemukan");

      const coreAId = int(body.core_a_id, "Core A", { min: 1 });
      const coreBId = int(body.core_b_id, "Core B", { min: 1 });
      const sideA = oneOf(body.core_a_side, SIDES, "Sisi core A");
      const sideB = oneOf(body.core_b_side, SIDES, "Sisi core B");

      if (coreAId === coreBId) throw bad("Core A dan core B tidak boleh sama");

      const coreA = coreEnd(coreAId);
      if (!coreA) throw bad("Core A tidak ditemukan");
      const coreB = coreEnd(coreBId);
      if (!coreB) throw bad("Core B tidak ditemukan");

      validateSpliceEnd("core A", coreA, sideA, nodeId);
      validateSpliceEnd("core B", coreB, sideB, nodeId);

      const spliceType = body.splice_type === undefined || body.splice_type === null || body.splice_type === ""
        ? "fusion"
        : oneOf(body.splice_type, SPLICE_TYPES, "Tipe splice");
      const lossDb = checkLoss(body.loss_db);

      const id = tx(() => {
        const res = run(
          `INSERT INTO splices (node_id, tray, slot, core_a_id, core_a_side, core_b_id, core_b_side,
                                splice_type, loss_db, technician, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            nodeId, optStr(body.tray, 100), optStr(body.slot, 100),
            coreAId, sideA, coreBId, sideB,
            spliceType, lossDb, optStr(body.technician, 200), optStr(body.notes),
          ],
        );
        const newId = Number(res.lastInsertRowid);
        for (const idCore of [coreAId, coreBId]) {
          run("UPDATE cores SET status = 'in_service', updated_at = datetime('now') WHERE id = ? AND status = 'spare'", [idCore]);
        }
        return newId;
      });

      audit(ctx, "create", "splice", id, { node_id: nodeId, core_a_id: coreAId, core_b_id: coreBId });
      return json(getSplice(id), 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/splices/:id",
    roles: ["admin", "noc", "field"],
    handler(ctx) {
      const id = int(ctx.params.id, "ID splice", { min: 1 });
      const existing = get("SELECT * FROM splices WHERE id = ?", [id]);
      if (!existing) throw notFound("Splice tidak ditemukan");
      const { body } = ctx;
      const sets = [];
      const params = [];

      for (const key of ["tray", "slot", "technician", "notes"]) {
        if (body[key] !== undefined) {
          sets.push(`${key} = ?`);
          params.push(optStr(body[key], key === "notes" ? 2000 : 200));
        }
      }
      if (body.splice_type !== undefined) {
        sets.push("splice_type = ?");
        params.push(oneOf(body.splice_type, SPLICE_TYPES, "Tipe splice"));
      }
      if (body.loss_db !== undefined) {
        sets.push("loss_db = ?");
        params.push(checkLoss(body.loss_db));
      }
      if (!sets.length) throw bad("Tidak ada perubahan");
      params.push(id);
      run(`UPDATE splices SET ${sets.join(", ")} WHERE id = ?`, params);
      audit(ctx, "update", "splice", id, body);
      return json(getSplice(id));
    },
  },
  {
    method: "DELETE",
    path: "/api/splices/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "ID splice", { min: 1 });
      const row = get("SELECT * FROM splices WHERE id = ?", [id]);
      if (!row) throw notFound("Splice tidak ditemukan");
      run("DELETE FROM splices WHERE id = ?", [id]);
      audit(ctx, "delete", "splice", id, { node_id: row.node_id });
      return json({ ok: true });
    },
  },

  // ── Patches ───────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/patches",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const nodeId = url.searchParams.get("node_id");
      if (nodeId) {
        where.push("(pa.node_id = ? OR pb.node_id = ?)");
        const n = int(nodeId, "node_id");
        params.push(n, n);
      }
      const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const total = get(
        `SELECT COUNT(*) AS n FROM patches p
           JOIN ports pa ON pa.id = p.port_a_id
           JOIN ports pb ON pb.id = p.port_b_id${clause}`,
        params,
      ).n;
      const rows = all(`${PATCH_SELECT}${clause} ORDER BY p.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
      return json({ items: rows.map(mapPatch), total, limit, offset });
    },
  },
  {
    method: "POST",
    path: "/api/patches",
    roles: ["admin", "noc"],
    handler(ctx) {
      const { body } = ctx;
      const portAId = int(body.port_a_id, "Port A", { min: 1 });
      const portBId = int(body.port_b_id, "Port B", { min: 1 });
      if (portAId === portBId) throw bad("Port A dan port B tidak boleh sama");

      const portA = get("SELECT * FROM ports WHERE id = ?", [portAId]);
      if (!portA) throw bad("Port A tidak ditemukan");
      const portB = get("SELECT * FROM ports WHERE id = ?", [portBId]);
      if (!portB) throw bad("Port B tidak ditemukan");

      if (portA.device_id != null && portA.device_id === portB.device_id) {
        throw bad("Tidak boleh menyambung dua port pada perangkat yang sama");
      }
      const patched = get(
        "SELECT id FROM patches WHERE port_a_id IN (?, ?) OR port_b_id IN (?, ?)",
        [portAId, portBId, portAId, portBId],
      );
      if (patched) throw bad("Salah satu port sudah memiliki patch");

      const lossDb = checkLoss(body.loss_db);
      const res = run(
        "INSERT INTO patches (port_a_id, port_b_id, loss_db, notes) VALUES (?, ?, ?, ?)",
        [portAId, portBId, lossDb, optStr(body.notes)],
      );
      const id = Number(res.lastInsertRowid);
      audit(ctx, "create", "patch", id, { port_a_id: portAId, port_b_id: portBId });
      return json(mapPatch(get(`${PATCH_SELECT} WHERE p.id = ?`, [id])), 201);
    },
  },
  {
    method: "DELETE",
    path: "/api/patches/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "ID patch", { min: 1 });
      const row = get("SELECT * FROM patches WHERE id = ?", [id]);
      if (!row) throw notFound("Patch tidak ditemukan");
      run("DELETE FROM patches WHERE id = ?", [id]);
      audit(ctx, "delete", "patch", id, { port_a_id: row.port_a_id, port_b_id: row.port_b_id });
      return json({ ok: true });
    },
  },

  // ── Customers ─────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/customers",
    handler({ url }) {
      const { limit, offset } = pagination(url);
      const where = [];
      const params = [];
      const q = (url.searchParams.get("q") || "").trim();
      const status = url.searchParams.get("status");
      const odpId = url.searchParams.get("odp_id");
      if (q) {
        where.push("(cu.code LIKE ? OR cu.name LIKE ? OR cu.phone LIKE ? OR cu.address LIKE ?)");
        const p = like(q);
        params.push(p, p, p, p);
      }
      if (status) {
        where.push("cu.status = ?");
        params.push(oneOf(status, CUSTOMER_STATUS, "Status"));
      }
      if (odpId) {
        where.push("p.node_id = ?");
        params.push(int(odpId, "odp_id"));
      }
      const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const total = get(
        `SELECT COUNT(*) AS n FROM customers cu LEFT JOIN ports p ON p.id = cu.port_id${clause}`,
        params,
      ).n;
      const rows = all(
        `${CUSTOMER_SELECT}${clause} ORDER BY cu.code ASC LIMIT ? OFFSET ?`,
        [...params, limit, offset],
      );
      return json({ items: rows, total, limit, offset });
    },
  },
  {
    method: "GET",
    path: "/api/customers/:id",
    handler({ params }) {
      const id = int(params.id, "ID pelanggan", { min: 1 });
      const customer = getCustomer(id);
      if (!customer) throw notFound("Pelanggan tidak ditemukan");
      const port = customer.port_id ? portOf(customer.port_id) : null;
      const node = port && port.node_id ? get("SELECT * FROM nodes WHERE id = ?", [port.node_id]) : null;
      return json({ customer, port, node, trace: customerTrace(id) });
    },
  },
  {
    method: "POST",
    path: "/api/customers",
    roles: ["admin", "noc"],
    handler(ctx) {
      const { body } = ctx;
      const code = reqStr(body.code, "Kode pelanggan", { max: 50 });
      if (get("SELECT id FROM customers WHERE code = ?", [code])) {
        throw conflict("Kode pelanggan sudah dipakai");
      }
      const name = reqStr(body.name, "Nama pelanggan");
      const status = body.status === undefined || body.status === null || body.status === ""
        ? "active"
        : oneOf(body.status, CUSTOMER_STATUS, "Status");
      const bandwidth = validateBandwidth(body.bandwidth_mbps);

      let portId = null;
      if (body.port_id !== undefined && body.port_id !== null && body.port_id !== "") {
        portId = int(body.port_id, "Port", { min: 1 });
        validateCustomerPort(portId, null);
      }

      const id = tx(() => {
        const res = run(
          `INSERT INTO customers (code, name, address, lat, lng, phone, package_name, bandwidth_mbps,
                                  status, port_id, ont_serial, rlradius_id, installed_at, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            code, name, optStr(body.address, 500),
            num(body.lat, "Latitude"), num(body.lng, "Longitude"),
            optStr(body.phone, 50), optStr(body.package_name, 100), bandwidth,
            status, portId, optStr(body.ont_serial, 100), optStr(body.rlradius_id, 100),
            optStr(body.installed_at, 50), optStr(body.notes),
          ],
        );
        const newId = Number(res.lastInsertRowid);
        if (portId) {
          run("UPDATE ports SET status = 'used' WHERE id = ?", [portId]);
        }
        return newId;
      });
      audit(ctx, "create", "customer", id, { code, port_id: portId });
      return json(getCustomer(id), 201);
    },
  },
  {
    method: "PATCH",
    path: "/api/customers/:id",
    roles: ["admin", "noc"],
    handler(ctx) {
      const id = int(ctx.params.id, "ID pelanggan", { min: 1 });
      const existing = get("SELECT * FROM customers WHERE id = ?", [id]);
      if (!existing) throw notFound("Pelanggan tidak ditemukan");
      const { body } = ctx;
      const sets = [];
      const params = [];

      if (body.code !== undefined) {
        const code = reqStr(body.code, "Kode pelanggan", { max: 50 });
        const dup = get("SELECT id FROM customers WHERE code = ? AND id <> ?", [code, id]);
        if (dup) throw conflict("Kode pelanggan sudah dipakai");
        sets.push("code = ?");
        params.push(code);
      }
      if (body.name !== undefined) {
        sets.push("name = ?");
        params.push(reqStr(body.name, "Nama pelanggan"));
      }
      if (body.status !== undefined) {
        sets.push("status = ?");
        params.push(oneOf(body.status, CUSTOMER_STATUS, "Status"));
      }
      if (body.bandwidth_mbps !== undefined) {
        sets.push("bandwidth_mbps = ?");
        params.push(validateBandwidth(body.bandwidth_mbps));
      }
      if (body.address !== undefined) {
        sets.push("address = ?");
        params.push(optStr(body.address, 500));
      }
      if (body.phone !== undefined) {
        sets.push("phone = ?");
        params.push(optStr(body.phone, 50));
      }
      if (body.package_name !== undefined) {
        sets.push("package_name = ?");
        params.push(optStr(body.package_name, 100));
      }
      if (body.ont_serial !== undefined) {
        sets.push("ont_serial = ?");
        params.push(optStr(body.ont_serial, 100));
      }
      if (body.rlradius_id !== undefined) {
        sets.push("rlradius_id = ?");
        params.push(optStr(body.rlradius_id, 100));
      }
      if (body.installed_at !== undefined) {
        sets.push("installed_at = ?");
        params.push(optStr(body.installed_at, 50));
      }
      if (body.notes !== undefined) {
        sets.push("notes = ?");
        params.push(optStr(body.notes));
      }
      if (body.lat !== undefined) {
        sets.push("lat = ?");
        params.push(num(body.lat, "Latitude"));
      }
      if (body.lng !== undefined) {
        sets.push("lng = ?");
        params.push(num(body.lng, "Longitude"));
      }

      let newPortId = existing.port_id;
      let portChanged = false;
      if (body.port_id !== undefined) {
        if (body.port_id === null || body.port_id === "") {
          newPortId = null;
        } else {
          newPortId = int(body.port_id, "Port", { min: 1 });
          validateCustomerPort(newPortId, id);
        }
        if (newPortId !== existing.port_id) {
          portChanged = true;
          sets.push("port_id = ?");
          params.push(newPortId);
        }
      }

      if (!sets.length) throw bad("Tidak ada perubahan");
      sets.push("updated_at = datetime('now')");
      params.push(id);

      tx(() => {
        run(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`, params);
        if (portChanged) {
          if (existing.port_id) {
            run(
              "UPDATE ports SET status = 'free' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM customers WHERE port_id = ?)",
              [existing.port_id, existing.port_id],
            );
          }
          if (newPortId) run("UPDATE ports SET status = 'used' WHERE id = ?", [newPortId]);
        }
      });
      audit(ctx, "update", "customer", id, body);
      return json(getCustomer(id));
    },
  },
  {
    method: "DELETE",
    path: "/api/customers/:id",
    roles: ["admin"],
    handler(ctx) {
      const id = int(ctx.params.id, "ID pelanggan", { min: 1 });
      const row = get("SELECT * FROM customers WHERE id = ?", [id]);
      if (!row) throw notFound("Pelanggan tidak ditemukan");
      tx(() => {
        run("DELETE FROM customers WHERE id = ?", [id]);
        if (row.port_id) {
          run(
            "UPDATE ports SET status = 'free' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM customers WHERE port_id = ?)",
            [row.port_id, row.port_id],
          );
        }
      });
      audit(ctx, "delete", "customer", id, { code: row.code, port_id: row.port_id });
      return json({ ok: true });
    },
  },

  // ── Trace ─────────────────────────────────────────────────────────────────
  {
    method: "GET",
    path: "/api/trace",
    handler({ url }) {
      const rawCustomer = url.searchParams.get("customer_id");
      const rawPort = url.searchParams.get("port_id");
      const rawCore = url.searchParams.get("core_id");
      const rawSide = url.searchParams.get("core_side");

      const customerId = rawCustomer ? int(rawCustomer, "customer_id", { min: 1 }) : null;
      const portId = rawPort ? int(rawPort, "port_id", { min: 1 }) : null;
      const coreId = rawCore ? int(rawCore, "core_id", { min: 1 }) : null;
      let coreSide = null;
      if (rawSide) coreSide = oneOf(rawSide, SIDES, "core_side");

      const resolved = resolveStart({
        customer_id: customerId,
        port_id: portId,
        core_id: coreId,
        core_side: coreSide,
      });
      if (resolved.error) {
        if (resolved.code === "not_found") throw notFound(resolved.error);
        throw bad(resolved.error);
      }

      let start;
      if (customerId) {
        const c = resolved.customer;
        start = { type: "customer", id: c.id, label: `${c.code} — ${c.name}` };
      } else if (portId) {
        const p = resolved.start.port;
        start = { type: "port", id: p.id, label: p.name };
      } else {
        const core = get(
          `SELECT c.*, cb.code AS cable_code FROM cores c JOIN cables cb ON cb.id = c.cable_id WHERE c.id = ?`,
          [coreId],
        );
        start = { type: "core", id: core.id, label: `${core.cable_code} core ${core.number}` };
      }

      return json({ start, ...walk(resolved.start) });
    },
  },
];
