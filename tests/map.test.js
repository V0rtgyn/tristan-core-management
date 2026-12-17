// Uji basemap peta: penyajian PMTiles dengan HTTP Range + konfigurasi MapTiler.
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer } from "./helpers.js";

const SIZE = 4096;
const BYTES = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++) BYTES[i] = i % 251;

const KEY = "maptiler-test-key";
let s;
let file;

beforeAll(async () => {
  s = await startServer();
  await s.login();
  file = join(s.dir, "basemap.pmtiles");
  writeFileSync(file, BYTES);
});
afterAll(() => s?.stop());

async function saveSettings(patch) {
  const r = await s.api("PATCH", "/api/settings", patch);
  expect(r.status).toBe(200);
}

function rangeReq(range) {
  return fetch(s.base + "/api/map/basemap.pmtiles", {
    headers: { ...(range ? { range } : {}), cookie: s.cookie() },
  });
}

describe("basemap peta", () => {
  test("kunci MapTiler tidak bocor di GET /settings", async () => {
    await saveSettings({ map_pmtiles_file: file, map_maptiler_key: KEY });
    const st = await s.api("GET", "/api/settings");
    expect(st.status).toBe(200);
    expect(st.data.settings.map_maptiler_key).toBeUndefined();
    expect(st.data.settings.map_maptiler_key_set).toBe(true);
    expect(st.data.integrations.maptiler).toBe(true);
    expect(st.data.settings.map_pmtiles_file).toBe(file);
  });

  test("config mengumumkan PMTiles dan MapTiler", async () => {
    const r = await s.api("GET", "/api/map/config");
    expect(r.status).toBe(200);
    expect(r.data.pmtiles.available).toBe(true);
    expect(r.data.pmtiles.size).toBe(SIZE);
    expect(r.data.pmtiles.url).toBe("/api/map/basemap.pmtiles");
    expect(r.data.maptiler.key).toBe(KEY);
    expect(r.data.maptiler.maps.satellite).toContain("api.maptiler.com");
  });

  test("permintaan tanpa Range mengembalikan berkas utuh", async () => {
    const res = await rangeReq(null);
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("application/vnd.pmtiles");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(SIZE);
    expect(body.equals(BYTES)).toBe(true);
  });

  test("Range bytes=0-99 mengembalikan 206 dengan potongan tepat", async () => {
    const res = await rangeReq("bytes=0-99");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 0-99/${SIZE}`);
    expect(res.headers.get("content-length")).toBe("100");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(100);
    expect(body.equals(BYTES.subarray(0, 100))).toBe(true);
  });

  test("Range terbuka bytes=1000- membaca sampai akhir", async () => {
    const res = await rangeReq("bytes=1000-");
    expect(res.status).toBe(206);
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(SIZE - 1000);
    expect(body.equals(BYTES.subarray(1000))).toBe(true);
  });

  test("Range melebihi ukuran dijepit ke akhir berkas", async () => {
    const res = await rangeReq("bytes=4000-99999");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 4000-${SIZE - 1}/${SIZE}`);
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(SIZE - 4000);
  });

  test("Range tidak valid menghasilkan 416", async () => {
    const res = await rangeReq(`bytes=${SIZE + 10}-`);
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe(`bytes */${SIZE}`);
    await res.arrayBuffer();
  });

  test("berkas belum diunggah → config jujur dan endpoint 404", async () => {
    await saveSettings({ map_pmtiles_file: join(s.dir, "tidak-ada.pmtiles") });
    const cfg = await s.api("GET", "/api/map/config");
    expect(cfg.status).toBe(200);
    expect(cfg.data.pmtiles.available).toBe(false);

    const res = await rangeReq("bytes=0-10");
    expect(res.status).toBe(404);
    await res.arrayBuffer();

    const status = await s.api("GET", "/api/map/status");
    expect(status.status).toBe(200);
    expect(status.data.available).toBe(false);
  });

  test("menghapus kunci MapTiler mematikan integrasi peta", async () => {
    await saveSettings({ map_maptiler_key: "" });
    const st = await s.api("GET", "/api/settings");
    expect(st.data.settings.map_maptiler_key_set).toBe(false);
    expect(st.data.integrations.maptiler).toBe(false);
    const cfg = await s.api("GET", "/api/map/config");
    expect(cfg.data.maptiler).toBeNull();
  });
});
