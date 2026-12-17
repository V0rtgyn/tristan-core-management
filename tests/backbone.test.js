// Uji modul backbone: devices, circuits, prefixes, BGP peers, status, topologi.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { startServer } from "./helpers.js";

let s;

beforeAll(async () => {
  s = await startServer();
  await s.login();
});
afterAll(() => s?.stop());

async function items(path) {
  const r = await s.api("GET", path);
  expect(r.status).toBe(200);
  return r.data.items;
}

describe("backbone inventory", () => {
  test("list perangkat seed", async () => {
    const list = await items("/api/devices");
    expect(list.length).toBeGreaterThanOrEqual(3);
    const core = list.find((d) => d.code === "RO-CORE-MJL");
    expect(core).toBeTruthy();
    expect(core.role).toBe("core_router");
    expect(core.site_code).toBe("POP-MJL");
  });

  test("buat perangkat baru + detail", async () => {
    const core = (await items("/api/devices")).find((d) => d.code === "RO-CORE-MJL");
    const r = await s.api("POST", "/api/devices", {
      code: "TST-SW-01",
      name: "Switch Test",
      role: "switch",
      vendor: "Cisco",
      mgmt_ip: "10.99.0.1",
      site_node_id: core.site_node_id,
      status: "active",
    });
    expect(r.status).toBe(201);
    expect(r.data.device.code).toBe("TST-SW-01");
    expect(r.data.device.site_code).toBe("POP-MJL");

    const detail = await s.api("GET", `/api/devices/${r.data.device.id}`);
    expect(detail.status).toBe(200);
    expect(detail.data.device.mgmt_ip).toBe("10.99.0.1");

    const patch = await s.api("PATCH", `/api/devices/${r.data.device.id}`, { status: "maintenance" });
    expect(patch.status).toBe(200);
    expect(patch.data.device.status).toBe("maintenance");
  });

  test("kode perangkat duplikat ditolak 409", async () => {
    const dup = await s.api("POST", "/api/devices", {
      code: "RO-CORE-MJL",
      name: "Duplikat",
      role: "core_router",
    });
    expect(dup.status).toBe(409);
    expect(dup.data.error.code).toBe("conflict");
  });

  test("role perangkat tidak valid ditolak 400", async () => {
    const r = await s.api("POST", "/api/devices", { code: "TST-BAD-ROLE", name: "X", role: "router" });
    expect(r.status).toBe(400);
  });

  test("site_node_id harus ada", async () => {
    const r = await s.api("POST", "/api/devices", {
      code: "TST-NO-SITE", name: "X", role: "server", site_node_id: 999999,
    });
    expect(r.status).toBe(400);
  });

  test("buat sirkuit + filter", async () => {
    const devices = await items("/api/devices");
    const a = devices.find((d) => d.code === "RO-CORE-MJL");
    const z = devices.find((d) => d.code === "RO-DIST-CGS");
    const r = await s.api("POST", "/api/circuits", {
      code: "TST-CKT-01",
      name: "Backhaul test",
      circuit_type: "backhaul",
      a_device_id: a.id,
      a_interface: "sfp1",
      z_device_id: z.id,
      z_interface: "sfp2",
      capacity_mbps: 2000,
      cost_idr: 0,
      status: "active",
    });
    expect(r.status).toBe(201);
    expect(r.data.circuit.capacity_mbps).toBe(2000);

    const list = await items("/api/circuits?type=backhaul");
    const found = list.find((c) => c.code === "TST-CKT-01");
    expect(found).toBeTruthy();
    expect(found.a_device_code).toBe("RO-CORE-MJL");
    expect(found.z_device_code).toBe("RO-DIST-CGS");

    const bad = await s.api("POST", "/api/circuits", {
      code: "TST-CKT-02", circuit_type: "metro",
    });
    expect(bad.status).toBe(400);

    const badDev = await s.api("POST", "/api/circuits", {
      code: "TST-CKT-03", circuit_type: "transit", a_device_id: 999999,
    });
    expect(badDev.status).toBe(400);
  });

  test("buat prefix + validasi CIDR + duplikat", async () => {
    const r = await s.api("POST", "/api/prefixes", {
      prefix: "10.99.0.0/24", vrf: "default", source: "own", asn: 64512, description: "Test",
    });
    expect(r.status).toBe(201);
    expect(r.data.prefix.prefix).toBe("10.99.0.0/24");

    const dup = await s.api("POST", "/api/prefixes", {
      prefix: "10.99.0.0/24", vrf: "default",
    });
    expect(dup.status).toBe(409);

    const bad = await s.api("POST", "/api/prefixes", { prefix: "bukan-prefix", vrf: "default" });
    expect(bad.status).toBe(400);

    const v6 = await s.api("POST", "/api/prefixes", {
      prefix: "2001:db8:99::/48", source: "transit", asn: 7713,
    });
    expect(v6.status).toBe(201);

    const filtered = await items("/api/prefixes?source=own");
    expect(filtered.every((p) => p.source === "own")).toBe(true);
  });

  test("buat BGP peer + validasi", async () => {
    const devices = await items("/api/devices");
    const dev = devices.find((d) => d.code === "RO-CORE-MJL");
    const r = await s.api("POST", "/api/bgp-peers", {
      device_id: dev.id,
      name: "Peer Test",
      peer_as: 65001,
      peer_ip: "10.99.0.2",
      session_type: "transit",
    });
    expect(r.status).toBe(201);
    expect(r.data.peer.peer_as).toBe(65001);

    const list = await items(`/api/bgp-peers?device_id=${dev.id}`);
    expect(list.find((p) => p.name === "Peer Test").device_code).toBe("RO-CORE-MJL");

    const badAs = await s.api("POST", "/api/bgp-peers", {
      device_id: dev.id, name: "Bad AS", peer_as: 4294967296, session_type: "transit",
    });
    expect(badAs.status).toBe(400);

    const badDev = await s.api("POST", "/api/bgp-peers", {
      device_id: 999999, name: "No device", peer_as: 1, session_type: "ix",
    });
    expect(badDev.status).toBe(400);
  });

  test("hapus perangkat yang dipakai sirkuit ditolak 409", async () => {
    const devices = await items("/api/devices");
    const dev = devices.find((d) => d.code === "RO-CORE-MJL");
    const r = await s.api("DELETE", `/api/devices/${dev.id}`);
    expect(r.status).toBe(409);
  });
});

describe("backbone monitoring", () => {
  test("status tanpa prometheus: configured false", async () => {
    const r = await s.api("GET", "/api/backbone/status");
    expect(r.status).toBe(200);
    expect(r.data.configured).toBe(false);
    expect(r.data.reachable).toBe(false);
    expect(r.data.devices.length).toBeGreaterThanOrEqual(3);
    expect(r.data.devices.every((d) => d.up === null)).toBe(true);
    expect(r.data.summary.unknown).toBe(r.data.summary.total);
    expect(r.data.summary.up).toBe(0);
    expect(typeof r.data.checked_at).toBe("string");
  });

  test("prometheus tidak terjangkau: 200 reachable false", async () => {
    const patch = await s.api("PATCH", "/api/settings", { prometheus_url: "http://127.0.0.1:1" });
    expect(patch.status).toBe(200);

    const r = await s.api("GET", "/api/backbone/status?refresh=1");
    expect(r.status).toBe(200);
    expect(r.data.configured).toBe(true);
    expect(r.data.reachable).toBe(false);
    expect(typeof r.data.error).toBe("string");
    expect(r.data.devices.every((d) => d.up === null)).toBe(true);
    expect(r.data.summary.unknown).toBe(r.data.summary.total);
  });

  test("topologi berisi perangkat & sirkuit seed", async () => {
    const r = await s.api("GET", "/api/backbone/topology");
    expect(r.status).toBe(200);
    expect(r.data.nodes.some((n) => n.code === "RO-CORE-MJL")).toBe(true);
    expect(r.data.links.some((l) => l.code === "TRN-CGK-01")).toBe(true);

    const node = r.data.nodes.find((n) => n.code === "RO-CORE-MJL");
    expect(node.lat).toBeCloseTo(-6.8471, 4);
    expect(node.lng).toBeCloseTo(108.2319, 4);

    const link = r.data.links.find((l) => l.code === "TRN-CGK-01");
    expect(link.circuit_type).toBe("transit");
    expect(link.a_code).toBe("RO-CORE-MJL");
  });
});
