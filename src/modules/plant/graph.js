// Graf jalur fiber: dari port/core menelusuri hulu sampai PON.
// Dipakai oleh endpoint /api/trace dan analisis dampak gangguan.
import { get } from "../../db.js";

export const LOSS = {
  fiberPerKm: 0.35,   // dB/km @1310nm
  splice: 0.1,
  connector: 0.3,
  patch: 0.3,
  splitter: { 2: 3.5, 4: 7.0, 8: 10.5, 16: 13.8, 32: 17.0, 64: 20.5 },
};

export function splitterLoss(ratio) {
  return LOSS.splitter[Number(ratio)] ?? 3.5 * Math.log2(Number(ratio) || 2);
}

const nodeCode = (id) => (id == null ? null : get("SELECT code FROM nodes WHERE id = ?", [id])?.code ?? null);

function coreRow(id) {
  return get(
    `SELECT c.*, cb.code AS cable_code, cb.name AS cable_name, cb.length_m,
            cb.from_node_id, cb.to_node_id, cb.cable_type
       FROM cores c JOIN cables cb ON cb.id = c.cable_id WHERE c.id = ?`,
    [id],
  );
}

function portRow(id) {
  return get(
    `SELECT p.*, n.code AS node_code, d.name AS device_name, d.code AS device_code
       FROM ports p
       LEFT JOIN nodes n ON n.id = p.node_id
       LEFT JOIN devices d ON d.id = p.device_id
      WHERE p.id = ?`,
    [id],
  );
}

function spliceAt(coreId, side) {
  return get(
    `SELECT * FROM splices
      WHERE (core_a_id = ? AND core_a_side = ?) OR (core_b_id = ? AND core_b_side = ?)`,
    [coreId, side, coreId, side],
  );
}

function portAtCoreEnd(coreId, side) {
  return get("SELECT id FROM ports WHERE core_id = ? AND core_side = ?", [coreId, side]);
}

function splitterOutputAtCore(coreId, side) {
  return get(
    `SELECT so.*, s.code AS splitter_code, s.ratio, s.input_core_id, s.input_core_side, s.node_id
       FROM splitter_outputs so JOIN splitters s ON s.id = so.splitter_id
      WHERE so.core_id = ? AND so.core_side = ?`,
    [coreId, side],
  );
}

function splitterOutputAtPort(portId) {
  return get(
    `SELECT so.*, s.code AS splitter_code, s.ratio, s.input_core_id, s.input_core_side, s.node_id
       FROM splitter_outputs so JOIN splitters s ON s.id = so.splitter_id
      WHERE so.port_id = ?`,
    [portId],
  );
}

function patchAt(portId) {
  return get("SELECT * FROM patches WHERE port_a_id = ? OR port_b_id = ?", [portId, portId]);
}

export function resolveStart({ customer_id, port_id, core_id, core_side }) {
  if (customer_id) {
    const customer = get("SELECT * FROM customers WHERE id = ?", [customer_id]);
    if (!customer) return { error: "Pelanggan tidak ditemukan", code: "not_found" };
    if (!customer.port_id) return { error: "Pelanggan belum terhubung ke port ODP", code: "bad_request" };
    const port = portRow(customer.port_id);
    if (!port) return { error: "Port pelanggan tidak ditemukan", code: "not_found" };
    return { customer, start: { type: "port", port, entry: "start" } };
  }
  if (port_id) {
    const port = portRow(port_id);
    if (!port) return { error: "Port tidak ditemukan", code: "not_found" };
    return { start: { type: "port", port, entry: "start" } };
  }
  if (core_id) {
    const core = coreRow(core_id);
    if (!core) return { error: "Core tidak ditemukan", code: "not_found" };
    const side = core_side === "b" ? "b" : "a";
    return { start: { type: "core", coreId: core.id, side } };
  }
  return { error: "Sertakan customer_id, port_id, atau core_id", code: "bad_request" };
}

function hopCore(core, side) {
  const fromId = side === "a" ? core.from_node_id : core.to_node_id;
  const toId = side === "a" ? core.to_node_id : core.from_node_id;
  const length = Number(core.length_m) || 0;
  return {
    type: "core",
    label: `${core.cable_code} core ${core.number}`,
    cable_id: core.cable_id,
    cable_code: core.cable_code,
    core_id: core.id,
    core_number: core.number,
    color: core.color,
    from_node_id: fromId,
    to_node_id: toId,
    from_node_code: nodeCode(fromId),
    to_node_code: nodeCode(toId),
    length_m: length,
    loss_db: round(length / 1000 * LOSS.fiberPerKm),
    detail: `${core.cable_type} · tube ${core.tube_number ?? "-"} · ${length} m`,
  };
}

function hopPort(port, lossDb) {
  return {
    type: "port",
    label: port.name,
    port_id: port.id,
    port_kind: port.kind,
    node_id: port.node_id,
    node_code: port.node_code,
    device_id: port.device_id,
    device_name: port.device_name,
    loss_db: round(lossDb),
    detail: port.device_name ? `Port perangkat ${port.device_name}` : `Port ${port.kind.toUpperCase()}`,
  };
}

export function round(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function walk(start, { maxHops = 250 } = {}) {
  const hops = [];
  const warnings = [];
  const visited = new Set();
  const seenCables = new Set();
  const seenCores = new Set();
  const seenNodes = new Set();
  let loss = 0;
  let length = 0;
  let terminated = null;

  const push = (h) => {
    hops.push(h);
    if (h.loss_db) loss += h.loss_db;
    if (h.type === "core") {
      length += Number(h.length_m) || 0;
      if (h.cable_id) seenCables.add(h.cable_id);
      if (h.core_id) seenCores.add(h.core_id);
      if (h.from_node_id) seenNodes.add(h.from_node_id);
      if (h.to_node_id) seenNodes.add(h.to_node_id);
    }
    if (h.type === "port" && h.node_id) seenNodes.add(h.node_id);
  };

  let cur = start;
  let guard = 0;

  while (cur && guard++ < maxHops) {
    if (cur.type === "port") {
      const p = cur.port;
      const key = `port:${p.id}`;
      if (visited.has(key)) {
        warnings.push(`Loop terdeteksi pada port ${p.name}`);
        break;
      }
      visited.add(key);
      push(hopPort(p, LOSS.connector));

      if (p.kind === "pon") {
        terminated = {
          type: "pon",
          label: p.name + (p.device_name ? ` · ${p.device_name}` : ""),
          port_id: p.id,
          device_id: p.device_id,
        };
        break;
      }

      if (cur.entry === "core") {
        // Sinyal datang dari core yang berakhir di port ini → lanjut patch.
        const patch = patchAt(p.id);
        if (patch) {
          push(hopPatch(patch, p.id));
          cur = { type: "port", port: portRow(otherPatchPort(patch, p.id)), entry: "patch" };
          continue;
        }
        warnings.push(`Core berakhir di ${p.name} tanpa patch`);
        break;
      }

      // entry start / patch: utamakan splitter output, lalu terminasi core, lalu patch.
      const so = splitterOutputAtPort(p.id);
      if (so) {
        push(hopSplitter(so));
        cur = so.input_core_id
          ? { type: "core", coreId: so.input_core_id, side: so.input_core_side || "a" }
          : null;
        if (!cur) warnings.push(`Splitter ${so.splitter_code} belum punya input core`);
        continue;
      }
      if (p.core_id) {
        cur = { type: "core", coreId: p.core_id, side: p.core_side || "a" };
        continue;
      }
      const patch = patchAt(p.id);
      if (patch) {
        push(hopPatch(patch, p.id));
        cur = { type: "port", port: portRow(otherPatchPort(patch, p.id)), entry: "patch" };
        continue;
      }
      warnings.push(`Port ${p.name} belum terhubung ke core mana pun`);
      break;
    }

    // ── core ────────────────────────────────────────────────────────────
    const core = coreRow(cur.coreId);
    if (!core) {
      warnings.push("Core tidak ditemukan");
      break;
    }
    const key = `core:${core.id}:${cur.side}`;
    if (visited.has(key)) {
      warnings.push(`Loop terdeteksi pada ${core.cable_code} core ${core.number}`);
      break;
    }
    visited.add(key);
    push(hopCore(core, cur.side));

    const other = cur.side === "a" ? "b" : "a";
    const endNode = other === "a" ? core.from_node_id : core.to_node_id;

    const sp = spliceAt(core.id, other);
    if (sp) {
      const otherCoreId = sp.core_a_id === core.id && sp.core_a_side === other ? sp.core_b_id : sp.core_a_id;
      const otherSide = sp.core_a_id === core.id && sp.core_a_side === other ? sp.core_b_side : sp.core_a_side;
      push({
        type: "splice",
        label: `Splice ${sp.tray || "-"} / ${sp.slot || "-"}`,
        splice_id: sp.id,
        node_id: sp.node_id,
        node_code: nodeCode(sp.node_id),
        loss_db: round(sp.loss_db ?? LOSS.splice),
        detail: `${sp.splice_type}${sp.technician ? " · " + sp.technician : ""}`,
      });
      cur = { type: "core", coreId: otherCoreId, side: otherSide };
      continue;
    }

    const portAtEnd = portAtCoreEnd(core.id, other);
    if (portAtEnd) {
      cur = { type: "port", port: portRow(portAtEnd.id), entry: "core" };
      continue;
    }

    const so = splitterOutputAtCore(core.id, other);
    if (so) {
      push(hopSplitter(so));
      cur = so.input_core_id
        ? { type: "core", coreId: so.input_core_id, side: so.input_core_side || "a" }
        : null;
      if (!cur) warnings.push(`Splitter ${so.splitter_code} belum punya input core`);
      continue;
    }

    const sin = get("SELECT * FROM splitters WHERE input_core_id = ? AND input_core_side = ?", [core.id, other]);
    if (sin) {
      warnings.push(`Jalur berakhir di input splitter ${sin.code} (arah hilir)`);
      break;
    }

    warnings.push(
      `Ujung ${core.cable_code} core ${core.number} sisi ${other} di ${nodeCode(endNode) || "node tidak diketahui"} belum tersambung`,
    );
    break;
  }

  if (guard >= maxHops) warnings.push("Batas maksimum hop tercapai");
  const total = round(loss);
  let status = "ok";
  if (!terminated) status = "incomplete";
  else if (total > 28) status = "warn";

  return {
    hops,
    fiber_length_m: Math.round(length),
    total_loss_db: total,
    status,
    warnings,
    terminated_at: terminated,
    via: {
      cable_ids: [...seenCables],
      core_ids: [...seenCores],
      node_ids: [...seenNodes],
    },
  };
}

function hopPatch(patch, fromPortId) {
  const otherId = patch.port_a_id === fromPortId ? patch.port_b_id : patch.port_a_id;
  const other = get("SELECT name FROM ports WHERE id = ?", [otherId]);
  return {
    type: "patch",
    label: `Patch ${other?.name || otherId}`,
    patch_id: patch.id,
    port_id: otherId,
    loss_db: round(patch.loss_db ?? LOSS.patch),
    detail: "Patch cord",
  };
}

function hopSplitter(so) {
  return {
    type: "splitter",
    label: `${so.splitter_code} 1:${so.ratio}`,
    splitter_id: so.splitter_id,
    output_number: so.number,
    node_id: so.node_id,
    node_code: nodeCode(so.node_id),
    loss_db: round(splitterLoss(so.ratio)),
    detail: `Splitter ${so.ratio} · output ${so.number}`,
  };
}

function otherPatchPort(patch, portId) {
  return patch.port_a_id === portId ? patch.port_b_id : patch.port_a_id;
}
