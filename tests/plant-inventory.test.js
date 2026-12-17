// Test inventaris plant: nodes, cables, cores, ports, splitters.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { startServer } from "./helpers.js";

let srv;
let nodeA;
let nodeB;
let cable;
let cores;
let portCoreEnd;

beforeAll(async () => {
  srv = await startServer();
  await srv.login();
}, 30000);

afterAll(() => {
  srv?.stop();
});

const api = (...args) => srv.api(...args);

describe("plant inventory", () => {
  test("create node", async () => {
    const res = await api("POST", "/api/nodes", {
      code: "TST-POP-1", name: "Test POP", kind: "pop", lat: -6.8, lng: 108.2,
      meta: { uplink: "10G" },
    });
    expect(res.status).toBe(201);
    expect(res.data.node.code).toBe("TST-POP-1");
    expect(res.data.node.meta).toEqual({ uplink: "10G" });
    nodeA = res.data.node;

    const resB = await api("POST", "/api/nodes", {
      code: "TST-ODC-1", name: "Test ODC", kind: "odc", parent_id: nodeA.id,
    });
    expect(resB.status).toBe(201);
    nodeB = resB.data.node;
    expect(nodeB.parent_id).toBe(nodeA.id);

    const list = await api("GET", "/api/nodes?kind=pop&q=TST-POP");
    expect(list.status).toBe(200);
    expect(list.data.items.length).toBe(1);
    expect(list.data.items[0].ports_total).toBe(0);
    expect(list.data.items[0].ports_used).toBe(0);
  });

  test("duplicate node code returns 409", async () => {
    const res = await api("POST", "/api/nodes", { code: "TST-POP-1", name: "Dup", kind: "pop" });
    expect(res.status).toBe(409);
  });

  test("invalid node rejected (kind/lat)", async () => {
    expect((await api("POST", "/api/nodes", { code: "TST-X", name: "X", kind: "nope" })).status).toBe(400);
    expect((await api("POST", "/api/nodes", { code: "TST-X", name: "X", kind: "pop", lat: 99 })).status).toBe(400);
  });

  test("create cable generates 12 cores with TIA-598 colors and tube numbers", async () => {
    const res = await api("POST", "/api/cables", {
      code: "TST-CBL-1",
      name: "Test Cable",
      cable_type: "distribution",
      from_node_id: nodeA.id,
      to_node_id: nodeB.id,
      fiber_count: 12,
      fibers_per_tube: 6,
      length_m: 1200,
      route_geojson: { type: "LineString", coordinates: [[108.2, -6.8], [108.21, -6.81]] },
    });
    expect(res.status).toBe(201);
    cable = res.data.cable;
    expect(cable.fiber_count).toBe(12);
    expect(cable.tube_count).toBe(2);
    expect(cable.route_geojson.type).toBe("LineString");

    const detail = await api("GET", `/api/cables/${cable.id}`);
    expect(detail.status).toBe(200);
    cores = detail.data.cores;
    expect(cores.length).toBe(12);
    expect(cores.map((c) => c.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(cores.map((c) => c.color)).toEqual([
      "blue", "orange", "green", "brown", "slate", "white",
      "red", "black", "yellow", "violet", "rose", "aqua",
    ]);
    expect(cores.map((c) => c.tube_number)).toEqual([1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(cores.every((c) => c.status === "spare")).toBe(true);
    expect(cores[0].ends.a.type).toBe("free");
    expect(cores[0].ends.b.type).toBe("free");
  });

  test("cable detail stats", async () => {
    const detail = await api("GET", `/api/cables/${cable.id}`);
    expect(detail.data.stats).toMatchObject({
      total: 12, spare: 12, reserved: 0, in_service: 0, faulty: 0, retired: 0, used_pct: 0,
    });
    expect(detail.data.from_node.code).toBe("TST-POP-1");
    expect(detail.data.to_node.code).toBe("TST-ODC-1");
    expect(detail.data.splitters).toEqual([]);
  });

  test("invalid fiber_count returns 400", async () => {
    const base = {
      code: "TST-CBL-BAD", cable_type: "distribution",
      from_node_id: nodeA.id, to_node_id: nodeB.id,
    };
    expect((await api("POST", "/api/cables", { ...base, fiber_count: 0 })).status).toBe(400);
    expect((await api("POST", "/api/cables", { ...base, fiber_count: 1153 })).status).toBe(400);
    expect((await api("POST", "/api/cables", {
      ...base, fiber_count: 12, route_geojson: { type: "Point", coordinates: [1, 2] },
    })).status).toBe(400);
  });

  test("node delete blocked when ports exist", async () => {
    const auto = await api("POST", "/api/nodes", { code: "TST-ODP-A", name: "Temporary ODP", kind: "odp" });
    const temp = auto.data.node;
    const port = await api("POST", "/api/ports", { node_id: temp.id, name: "P1", kind: "odp" });
    expect(port.status).toBe(201);
    const del = await api("DELETE", `/api/nodes/${temp.id}`);
    expect(del.status).toBe(409);
    expect(del.data.error.message).toContain("port");
  });

  test("port create with core termination, duplicate core end returns 409", async () => {
    const core1 = cores[0];
    const res = await api("POST", "/api/ports", {
      node_id: nodeA.id, name: "ODF-TST-01", kind: "odf", core_id: core1.id, core_side: "a",
    });
    expect(res.status).toBe(201);
    expect(res.data.port.core_number).toBe(1);
    expect(res.data.port.cable_code).toBe("TST-CBL-1");
    portCoreEnd = res.data.port;

    const dup = await api("POST", "/api/ports", {
      node_id: nodeA.id, name: "ODF-TST-02", kind: "odf", core_id: core1.id, core_side: "a",
    });
    expect(dup.status).toBe(409);

    // wrong physical end
    const wrong = await api("POST", "/api/ports", {
      node_id: nodeA.id, name: "ODF-TST-03", kind: "odf", core_id: cores[1].id, core_side: "b",
    });
    expect(wrong.status).toBe(400);
  });

  test("bulk ports creates requested count", async () => {
    const res = await api("POST", "/api/ports/bulk", {
      node_id: nodeA.id, kind: "odp", name_prefix: "TST-ODP-", start: 1, count: 4,
    });
    expect(res.status).toBe(201);
    expect(res.data.ports.length).toBe(4);
    expect(res.data.ports.map((p) => p.name)).toEqual(["TST-ODP-1", "TST-ODP-2", "TST-ODP-3", "TST-ODP-4"]);

    const list = await api("GET", `/api/ports?node_id=${nodeA.id}&q=TST-ODP`);
    expect(list.data.total).toBe(4);
  });

  test("splitter create with 8 outputs", async () => {
    const res = await api("POST", "/api/splitters", {
      node_id: nodeA.id, code: "SPL-TST-1", ratio: 8,
      input_core_id: cores[2].id, input_core_side: "a",
    });
    expect(res.status).toBe(201);
    expect(res.data.splitter.ratio).toBe(8);
    expect(res.data.splitter.outputs.length).toBe(8);
    expect(res.data.splitter.outputs.map((o) => o.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(res.data.splitter.input_core.number).toBe(3);
  });

  test("assign output core", async () => {
    const splitter = (await api("GET", `/api/splitters?node_id=${nodeA.id}`)).data.items[0];
    const res = await api("PUT", `/api/splitters/${splitter.id}/outputs/1`, {
      core_id: cores[1].id, core_side: "a",
    });
    expect(res.status).toBe(200);
    expect(res.data.output.core.number).toBe(2);
    expect(res.data.output.core_id).toBe(cores[1].id);

    // same core end on another output must conflict
    const dup = await api("PUT", `/api/splitters/${splitter.id}/outputs/2`, {
      core_id: cores[1].id, core_side: "a",
    });
    expect(dup.status).toBe(409);

    const blocked = await api("DELETE", `/api/splitters/${splitter.id}`);
    expect(blocked.status).toBe(409);

    // clearing works
    const clear = await api("PUT", `/api/splitters/${splitter.id}/outputs/1`, { core_id: null });
    expect(clear.status).toBe(200);
    expect(clear.data.output.core_id).toBeNull();
  });

  test("cable delete blocked when core used", async () => {
    const del = await api("DELETE", `/api/cables/${cable.id}`);
    expect(del.status).toBe(409);
    expect(del.data.error.message).toContain("core");
  });

  test("core PATCH status (and retire refused when connected)", async () => {
    const res = await api("PATCH", `/api/cores/${cores[3].id}`, { status: "reserved", purpose: "Test purpose" });
    expect(res.status).toBe(200);
    expect(res.data.core.status).toBe("reserved");
    expect(res.data.core.purpose).toBe("Test purpose");

    const retire = await api("PATCH", `/api/cores/${cores[0].id}`, { status: "retired" });
    expect(retire.status).toBe(409);

    const list = await api("GET", `/api/cores?cable_id=${cable.id}&status=reserved`);
    expect(list.data.total).toBe(1);
    expect(list.data.items[0].cable_code).toBe("TST-CBL-1");
  });

  test("core detail includes ends and trace", async () => {
    const res = await api("GET", `/api/cores/${cores[0].id}`);
    expect(res.status).toBe(200);
    expect(res.data.cable.code).toBe("TST-CBL-1");
    expect(res.data.ends.a.node_code).toBe("TST-POP-1");
    expect(res.data.ends.a.port.name).toBe("ODF-TST-01");
    expect(res.data.ends.b.port).toBeNull();
    expect(res.data.trace).toBeDefined();
    expect(Array.isArray(res.data.trace.hops)).toBe(true);
  });

  test("ports/bulk validation", async () => {
    expect((await api("POST", "/api/ports/bulk", { node_id: nodeA.id, kind: "odp", name_prefix: "X", count: 0 })).status).toBe(400);
    expect((await api("POST", "/api/ports/bulk", { node_id: nodeA.id, kind: "odp", name_prefix: "X", count: 129 })).status).toBe(400);
  });
});
