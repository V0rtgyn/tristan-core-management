// Uji modul laporan: summary, kapasitas, dampak gangguan, dan export.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { startServer, openDb } from "./helpers.js";

let s;

beforeAll(async () => {
  s = await startServer();
  await s.login();
});
afterAll(() => s?.stop());

// Resolve id via endpoint publik; fallback ke DB langsung selama modul inventory
// belum tersedia (pengembangan paralel antar agen).
async function lookupId(entity, code) {
  const path = entity === "cables" ? "/api/cables?limit=200" : "/api/nodes?limit=200";
  const r = await s.api("GET", path);
  if (r.status === 200 && Array.isArray(r.data?.items)) {
    const hit = r.data.items.find((x) => x.code === code);
    if (hit) return hit.id;
  }
  const db = await openDb(s.dbPath);
  try {
    const table = entity === "cables" ? "cables" : "nodes";
    return db.query(`SELECT id FROM ${table} WHERE code = ?`).get(code)?.id ?? null;
  } finally {
    db.close();
  }
}

describe("laporan", () => {
  test("summary memuat hitungan seed dan kapasitas", async () => {
    const r = await s.api("GET", "/api/reports/summary");
    expect(r.status).toBe(200);
    const { counts, capacity, recent_events, top_cables, generated_at } = r.data;
    expect(counts.nodes).toBeGreaterThanOrEqual(9);
    expect(counts.cables).toBeGreaterThanOrEqual(5);
    expect(counts.cores).toBeGreaterThanOrEqual(38);
    expect(capacity.core_total).toBeGreaterThanOrEqual(38);
    expect(capacity.core_used).toBeGreaterThanOrEqual(5);
    expect(capacity.core_spare).toBe(capacity.core_total - capacity.core_used);
    expect(capacity.odp_ports_total).toBeGreaterThanOrEqual(16);
    expect(Array.isArray(recent_events)).toBe(true);
    expect(recent_events.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(top_cables)).toBe(true);
    expect(top_cables.length).toBeLessThanOrEqual(5);
    expect(typeof generated_at).toBe("string");
  });

  test("capacity memuat kabel DST-MJL-001 dengan 12 core dan terpakai", async () => {
    const r = await s.api("GET", "/api/reports/capacity");
    expect(r.status).toBe(200);
    const dst = r.data.cables.find((c) => c.code === "DST-MJL-001");
    expect(dst).toBeTruthy();
    expect(dst.fiber_count).toBe(12);
    expect(dst.used).toBeGreaterThanOrEqual(1);
    expect(dst.used + dst.spare).toBe(dst.fiber_count);
    // urut menurun berdasarkan utilisasi
    for (let i = 1; i < r.data.cables.length; i++) {
      expect(r.data.cables[i - 1].used_pct).toBeGreaterThanOrEqual(r.data.cables[i].used_pct);
    }
    // hanya node ODP
    expect(r.data.odps.length).toBeGreaterThanOrEqual(2);
    expect(r.data.odps.every((o) => o.ports_total >= 0)).toBe(true);
    const spl = r.data.splitters.find((x) => x.code === "SPL-MJL-01");
    expect(spl).toBeTruthy();
    expect(spl.ratio).toBe(8);
  });

  test("impact kabel DST-MJL-001 mendampak CUST-001", async () => {
    const id = await lookupId("cables", "DST-MJL-001");
    expect(id).toBeTruthy();
    const r = await s.api("GET", `/api/reports/impact?cable_id=${id}`);
    expect(r.status).toBe(200);
    expect(r.data.count).toBeGreaterThanOrEqual(1);
    const codes = r.data.affected.map((a) => a.code);
    expect(codes).toContain("CUST-001");
    expect(codes).not.toContain("CUST-002");
    expect(r.data.reason).toBeTruthy();
  });

  test("impact node ODP-MJL-02 mendampak CUST-002", async () => {
    const id = await lookupId("nodes", "ODP-MJL-02");
    expect(id).toBeTruthy();
    const r = await s.api("GET", `/api/reports/impact?node_id=${id}`);
    expect(r.status).toBe(200);
    const codes = r.data.affected.map((a) => a.code);
    expect(codes).toContain("CUST-002");
    expect(r.data.affected.find((a) => a.code === "CUST-002").port_name).toBe("ODP-MJL-02/1");
  });

  test("impact tanpa selector ditolak 400", async () => {
    const r = await s.api("GET", "/api/reports/impact");
    expect(r.status).toBe(400);
  });

  test("export csv punya header dan content-type text/csv", async () => {
    const r = await s.api("GET", "/api/reports/export?entity=cables&format=csv");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type") || "").toContain("text/csv");
    const lines = String(r.data).trim().split("\n");
    expect(lines[0]).toContain("Kode");
    expect(lines[0]).toContain("Jumlah Core");
    expect(lines.length).toBeGreaterThanOrEqual(2); // header + minimal satu baris data
  });

  test("export json mengembalikan items", async () => {
    const r = await s.api("GET", "/api/reports/export?entity=nodes&format=json");
    expect(r.status).toBe(200);
    expect(r.data.entity).toBe("nodes");
    expect(Array.isArray(r.data.items)).toBe(true);
    expect(r.data.count).toBe(r.data.items.length);
    expect(r.data.items.find((n) => n.code === "POP-MJL")).toBeTruthy();
  });

  test("export entitas tidak dikenal ditolak 400", async () => {
    const r = await s.api("GET", "/api/reports/export?entity=foobar");
    expect(r.status).toBe(400);
  });
});
