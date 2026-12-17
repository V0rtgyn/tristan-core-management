import { test, beforeAll, afterAll, expect } from "bun:test";
import { startServer, openDb } from "./helpers.js";

let srv;
let db;

beforeAll(async () => {
  srv = await startServer();
  await srv.login();
  db = await openDb(srv.dbPath);
});

afterAll(() => {
  try { db?.close(); } catch {}
  srv?.stop();
});

const one = (sql, ...params) => db.query(sql).get(...params);

const nodeId = (code) => one("SELECT id FROM nodes WHERE code = ?", code).id;

const coreId = (cableCode, number) =>
  one(
    `SELECT c.id FROM cores c JOIN cables cb ON cb.id = c.cable_id
      WHERE cb.code = ? AND c.number = ?`,
    cableCode,
    number,
  ).id;

const portId = (name) => one("SELECT id FROM ports WHERE name = ?", name).id;

test("trace pelanggan CUST-001 sesuai kontrak seed", async () => {
  const r = await srv.api("GET", "/api/trace?customer_id=1");
  expect(r.status).toBe(200);
  expect(r.data.start.type).toBe("customer");
  expect(r.data.start.id).toBe(1);
  expect(r.data.start.label).toBe("CUST-001 — Asep Sunandar");
  expect(r.data.total_loss_db).toBe(12.93);
  expect(r.data.fiber_length_m).toBe(3500);
  expect(r.data.status).toBe("ok");
  expect(r.data.terminated_at.type).toBe("pon");
  const splitters = r.data.hops.filter((h) => h.type === "splitter");
  expect(splitters.length).toBe(1);
  expect(splitters[0].label).toContain("SPL-MJL-01");
});

test("trace berdasarkan port_id", async () => {
  const pid = portId("ODP-MJL-01/1");
  const r = await srv.api("GET", `/api/trace?port_id=${pid}`);
  expect(r.status).toBe(200);
  expect(r.data.start.type).toBe("port");
  expect(r.data.start.id).toBe(pid);
  expect(r.data.start.label).toBe("ODP-MJL-01/1");
  expect(r.data.status).toBe("ok");
  expect(r.data.total_loss_db).toBe(12.93);
  expect(r.data.terminated_at.type).toBe("pon");
});

test("splice ditolak bila ujung tidak berada di node", async () => {
  const r = await srv.api("POST", "/api/splices", {
    node_id: nodeId("ODP-MJL-02"),
    core_a_id: coreId("DST-MJL-001", 2),
    core_a_side: "b",
    core_b_id: coreId("DRP-MJL-001", 1),
    core_b_side: "a",
  });
  expect(r.status).toBe(400);
  expect(r.data.error.message).toContain("tidak berada di node");
});

test("splice ditolak bila core sama", async () => {
  const id = coreId("DST-MJL-001", 2);
  const r = await srv.api("POST", "/api/splices", {
    node_id: nodeId("ODP-MJL-01"),
    core_a_id: id,
    core_a_side: "b",
    core_b_id: id,
    core_b_side: "a",
  });
  expect(r.status).toBe(400);
  expect(r.data.error.message).toContain("tidak boleh sama");
});

test("splice ditolak bila ujung core sudah dipakai port", async () => {
  const r = await srv.api("POST", "/api/splices", {
    node_id: nodeId("ODP-MJL-01"),
    core_a_id: coreId("DST-MJL-001", 1),
    core_a_side: "b",
    core_b_id: coreId("DRP-MJL-001", 1),
    core_b_side: "a",
  });
  expect(r.status).toBe(400);
  expect(r.data.error.message).toContain("sudah dipakai");
});

test("splice valid di ODP-MJL-01 lalu ujung ganda ditolak", async () => {
  const payload = {
    node_id: nodeId("ODP-MJL-01"),
    core_a_id: coreId("DST-MJL-001", 2),
    core_a_side: "b",
    core_b_id: coreId("DRP-MJL-001", 1),
    core_b_side: "a",
    tray: "T1",
    slot: "S2",
    loss_db: 0.1,
  };
  const r = await srv.api("POST", "/api/splices", payload);
  expect(r.status).toBe(201);
  expect(r.data.node_code).toBe("ODP-MJL-01");
  expect(r.data.core_a.cable_code).toBe("DST-MJL-001");
  expect(r.data.core_a.number).toBe(2);
  expect(r.data.core_b.cable_code).toBe("DRP-MJL-001");
  expect(r.data.loss_db).toBe(0.1);

  const dup = await srv.api("POST", "/api/splices", payload);
  expect(dup.status).toBe(400);
  expect(dup.data.error.message).toContain("sudah dipakai");

  const core = one("SELECT status FROM cores WHERE id = ?", payload.core_a_id);
  expect(core.status).toBe("in_service");
});

test("patch dibuat dan duplikat ditolak", async () => {
  const a = portId("ODF-02");
  const b = portId("ODF-03");
  const r = await srv.api("POST", "/api/patches", { port_a_id: a, port_b_id: b, loss_db: 0.3 });
  expect(r.status).toBe(201);
  expect(r.data.port_a.id).toBe(a);
  expect(r.data.port_b.id).toBe(b);
  expect(r.data.loss_db).toBe(0.3);

  const dup = await srv.api("POST", "/api/patches", { port_a_id: a, port_b_id: portId("ODF-04") });
  expect(dup.status).toBe(400);
  expect(dup.data.error.message).toContain("sudah memiliki patch");

  const list = await srv.api("GET", `/api/patches?node_id=${nodeId("ODF-MJL-01")}`);
  expect(list.status).toBe(200);
  expect(list.data.items.some((p) => p.id === r.data.id)).toBe(true);
});

test("pelanggan baru memakai port ODP bebas, konflik, dan hapus membebaskan port", async () => {
  const freePort = portId("ODP-MJL-01/2");
  const create = await srv.api("POST", "/api/customers", {
    code: "CUST-TEST-01",
    name: "Pelanggan Uji",
    port_id: freePort,
    bandwidth_mbps: 20,
    status: "active",
  });
  expect(create.status).toBe(201);
  expect(create.data.port_id).toBe(freePort);
  expect(create.data.port_name).toBe("ODP-MJL-01/2");
  expect(create.data.node_code).toBe("ODP-MJL-01");
  expect(one("SELECT status FROM ports WHERE id = ?", freePort).status).toBe("used");

  const clash = await srv.api("POST", "/api/customers", {
    code: "CUST-TEST-02",
    name: "Pelanggan Lain",
    port_id: freePort,
  });
  expect(clash.status).toBe(409);

  const detail = await srv.api("GET", `/api/customers/${create.data.id}`);
  expect(detail.status).toBe(200);
  expect(detail.data.trace).not.toBeNull();

  const del = await srv.api("DELETE", `/api/customers/${create.data.id}`);
  expect(del.status).toBe(200);
  expect(one("SELECT status FROM ports WHERE id = ?", freePort).status).toBe("free");
});

test("trace core spare berstatus incomplete", async () => {
  const cid = coreId("DST-MJL-001", 3);
  const r = await srv.api("GET", `/api/trace?core_id=${cid}&core_side=a`);
  expect(r.status).toBe(200);
  expect(r.data.start.type).toBe("core");
  expect(r.data.start.label).toBe("DST-MJL-001 core 3");
  expect(r.data.status).toBe("incomplete");
  expect(r.data.terminated_at).toBeNull();
  expect(r.data.hops.length).toBe(1);
  expect(r.data.hops[0].type).toBe("core");
});
