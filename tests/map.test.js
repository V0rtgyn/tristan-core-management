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

  test("config mengumumkan PMTiles dan tile MapTiler lewat proxy", async () => {
    const r = await s.api("GET", "/api/map/config");
    expect(r.status).toBe(200);
    expect(r.data.pmtiles.available).toBe(true);
    expect(r.data.pmtiles.size).toBe(SIZE);
    expect(r.data.pmtiles.url).toBe("/api/map/basemap.pmtiles");
    expect(r.data.maptiler.proxied).toBe(true);
    expect(r.data.maptiler.key).toBeUndefined();
    expect(r.data.maptiler.maps.satellite).toBe("/api/map/tiles/satellite/{z}/{x}/{y}");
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

describe("proxy cache tile MapTiler", () => {
  const TILE = Buffer.alloc(512, 0x42);
  let mock;
  let calls;
  let cacheDir;

  beforeAll(async () => {
    calls = 0;
    cacheDir = join(s.dir, "tiles");
    mock = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const u = new URL(req.url);
        const m = /^\/maps\/satellite\/(\d+)\/(\d+)\/(\d+)\.jpg$/.exec(u.pathname);
        if (!m) return new Response("tidak ada", { status: 404 });
        if (m[1] === "5" && m[2] === "9") {
          return new Response("ditolak", { status: 403, headers: { statustext: "Key usage restricted" } });
        }
        calls += 1;
        return new Response(TILE, { headers: { "content-type": "image/jpeg" } });
      },
    });
    await saveSettings({
      map_maptiler_key: KEY,
      map_maptiler_base: `http://127.0.0.1:${mock.port}`,
      map_tiles_cache: cacheDir,
    });
  });
  afterAll(() => mock?.stop(true));

  const tile = (path) => fetch(s.base + path, { headers: { cookie: s.cookie(), referer: "http://localhost/" } });

  test("tile pertama diambil dari MapTiler, kedua dari cache", async () => {
    calls = 0;
    const r1 = await tile("/api/map/tiles/satellite/3/4/5");
    expect(r1.status).toBe(200);
    expect(r1.headers.get("x-tile-cache")).toBe("miss");
    expect(r1.headers.get("content-type")).toBe("image/jpeg");
    const b1 = Buffer.from(await r1.arrayBuffer());
    expect(b1.equals(TILE)).toBe(true);

    const r2 = await tile("/api/map/tiles/satellite/3/4/5");
    expect(r2.status).toBe(200);
    expect(r2.headers.get("x-tile-cache")).toBe("hit");
    const b2 = Buffer.from(await r2.arrayBuffer());
    expect(b2.equals(TILE)).toBe(true);
    expect(calls).toBe(1);
  });

  test("tile berbeda memakai permintaan upstream baru", async () => {
    calls = 0;
    const r = await tile("/api/map/tiles/satellite/3/5/5");
    expect(r.status).toBe(200);
    expect(r.headers.get("x-tile-cache")).toBe("miss");
    await r.arrayBuffer();
    expect(calls).toBe(1);
  });

  test("provider dan koordinat tidak valid ditolak", async () => {
    const p = await tile("/api/map/tiles/nope/1/0/0");
    expect(p.status).toBe(404);
    await p.arrayBuffer();

    const c = await tile("/api/map/tiles/satellite/1/9/0");
    expect(c.status).toBe(400);
    await c.arrayBuffer();

    const z = await tile("/api/map/tiles/satellite/23/0/0");
    expect(z.status).toBe(400);
    await z.arrayBuffer();
  });

  test("penolakan MapTiler dilaporkan tanpa menyimpan cache", async () => {
    const r = await tile("/api/map/tiles/satellite/5/9/9");
    expect(r.status).toBe(502);
    const body = await r.json();
    expect(body.error.message).toContain("Key usage restricted");

    const again = await tile("/api/map/tiles/satellite/5/9/9");
    expect(again.status).toBe(502);
    await again.arrayBuffer();
  });
});
