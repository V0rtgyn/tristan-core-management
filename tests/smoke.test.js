// Uji integrasi lintas modul: auth, plant, trace, reports, backbone, RBAC.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { startServer } from "./helpers.js";

let s;

beforeAll(async () => {
  s = await startServer();
  await s.login();
});
afterAll(() => s?.stop());

async function getItems(path) {
  const r = await s.api("GET", path);
  expect(r.status).toBe(200);
  return r.data.items;
}

describe("integrasi", () => {
  test("health publik", async () => {
    const fresh = await fetch(s.base + "/api/health");
    expect(fresh.status).toBe(200);
    expect((await fresh.json()).ok).toBe(true);
  });

  test("login salah ditolak", async () => {
    const r = await fetch(s.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "salah" }),
    });
    expect(r.status).toBe(401);
  });

  test("meta & settings", async () => {
    const meta = await s.api("GET", "/api/meta");
    expect(meta.status).toBe(200);
    expect(meta.data.colors.length).toBe(12);
    const st = await s.api("GET", "/api/settings");
    expect(st.status).toBe(200);
    expect(st.data.settings.org_name).toBeTruthy();
  });

  test("seed trace CUST-001 sampai PON", async () => {
    const customers = await getItems("/api/customers?limit=10");
    const cust = customers.find((c) => c.code === "CUST-001");
    expect(cust).toBeTruthy();
    const t = await s.api("GET", `/api/trace?customer_id=${cust.id}`);
    expect(t.status).toBe(200);
    expect(t.data.terminated_at?.type).toBe("pon");
    expect(t.data.total_loss_db).toBeGreaterThan(10);
    expect(t.data.fiber_length_m).toBeGreaterThan(1000);
    expect(t.data.hops.some((h) => h.type === "splitter")).toBe(true);
    expect(t.data.hops.some((h) => h.type === "patch")).toBe(true);
  });

  test("laporan summary & kapasitas", async () => {
    const sum = await s.api("GET", "/api/reports/summary");
    expect(sum.status).toBe(200);
    expect(sum.data.counts.cables).toBeGreaterThanOrEqual(5);
    expect(sum.data.capacity.core_total).toBeGreaterThan(30);

    const cap = await s.api("GET", "/api/reports/capacity");
    expect(cap.status).toBe(200);
    const dst = cap.data.cables.find((c) => c.code === "DST-MJL-001");
    expect(dst.fiber_count).toBe(12);
    expect(dst.used).toBeGreaterThanOrEqual(1);
  });

  test("dampak kabel distribusi", async () => {
    const cables = await getItems("/api/cables?limit=50");
    const dst = cables.find((c) => c.code === "DST-MJL-001");
    const imp = await s.api("GET", `/api/reports/impact?cable_id=${dst.id}`);
    expect(imp.status).toBe(200);
    expect(imp.data.count).toBeGreaterThanOrEqual(1);
    expect(imp.data.affected[0].code).toBe("CUST-001");
  });

  test("export csv", async () => {
    const r = await s.api("GET", "/api/reports/export?entity=cables&format=csv");
    expect(r.status).toBe(200);
    expect(String(r.data)).toContain("Kode");
  });

  test("buat node + kabel + core otomatis + hapus", async () => {
    const node = await s.api("POST", "/api/nodes", {
      code: "TST-ODP-01", name: "ODP Test", kind: "odp", lat: -6.8, lng: 108.2, capacity_ports: 8,
    });
    expect([200, 201]).toContain(node.status);
    const nodeId = node.data.node?.id || node.data.id;

    const pop = (await getItems("/api/nodes?kind=pop")).find((n) => n.code === "POP-MJL");
    const cable = await s.api("POST", "/api/cables", {
      code: "TST-CBL-01", name: "Kabel test", cable_type: "distribution",
      from_node_id: pop.id, to_node_id: nodeId, fiber_count: 6, fibers_per_tube: 6, length_m: 500,
    });
    expect([200, 201]).toContain(cable.status);
    const cableId = cable.data.cable?.id || cable.data.id;

    const detail = await s.api("GET", `/api/cables/${cableId}`);
    expect(detail.status).toBe(200);
    expect(detail.data.cores.length).toBe(6);
    expect(detail.data.cores[0].color).toBe("blue");

    const del = await s.api("DELETE", `/api/cables/${cableId}`);
    expect(del.status).toBe(200);
    const delNode = await s.api("DELETE", `/api/nodes/${nodeId}`);
    expect(delNode.status).toBe(200);
  });

  test("splice ganda pada ujung core ditolak", async () => {
    const cables = await getItems("/api/cables?limit=50");
    const d1 = cables.find((c) => c.code === "DST-MJL-001");
    const odp1 = (await getItems("/api/nodes?kind=odp")).find((n) => n.code === "ODP-MJL-01");
    const c1 = await getItems(`/api/cores?cable_id=${d1.id}`);
    // Kedua core dari kabel yang sama: ujung 'b' keduanya berada di ODP-MJL-01.
    const coreA = c1.find((c) => c.number === 5);
    const coreB = c1.find((c) => c.number === 6);

    const first = await s.api("POST", "/api/splices", {
      node_id: odp1.id, core_a_id: coreA.id, core_a_side: "b", core_b_id: coreB.id, core_b_side: "b",
      tray: "T1", slot: "1",
    });
    expect([200, 201]).toContain(first.status);

    const dup = await s.api("POST", "/api/splices", {
      node_id: odp1.id, core_a_id: coreA.id, core_a_side: "b", core_b_id: coreB.id, core_b_side: "b",
    });
    expect([400, 409]).toContain(dup.status);
  });

  test("backbone status & topology", async () => {
    const st = await s.api("GET", "/api/backbone/status");
    expect(st.status).toBe(200);
    expect(typeof st.data.configured).toBe("boolean");
    const topo = await s.api("GET", "/api/backbone/topology");
    expect(topo.status).toBe(200);
    expect(topo.data.nodes.length).toBeGreaterThanOrEqual(3);
    expect(topo.data.links.length).toBeGreaterThanOrEqual(1);
  });

  test("RBAC: viewer tidak boleh membuat node", async () => {
    const u = await s.api("POST", "/api/users", {
      username: "viewer1", name: "Viewer", role: "viewer", password: "viewer12345",
    });
    expect([200, 201]).toContain(u.status);
    const r = await fetch(s.base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "viewer1", password: "viewer12345" }),
    });
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const tryCreate = await fetch(s.base + "/api/nodes", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ code: "X", name: "X", kind: "odp" }),
    });
    expect(tryCreate.status).toBe(403);
  });

  test("Halaman SPA disajikan", async () => {
    const r = await fetch(s.base + "/");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Alinea Core");
    const p = await fetch(s.base + "/pages/dashboard.js");
    expect(p.status).toBe(200);
  });
});
