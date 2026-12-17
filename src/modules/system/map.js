// Basemap peta: PMTiles self-host (offline, tanpa kuota) dan MapTiler (satelit).
//
// Berkas PMTiles disajikan dari disk dengan dukungan HTTP Range, karena klien
// PMTiles hanya mengambil potongan berkas yang dibutuhkan tiap tampilan.
//
// Tile MapTiler selalu lewat proxy backend ini dan disimpan di cache disk:
// kunci tidak pernah sampai ke browser, dan satu tile hanya diambil sekali
// dari MapTiler walaupun dibuka banyak teknisi.
import { mkdirSync, renameSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { json, notFound, bad, HttpError } from "../../http.js";
import { setting } from "./routes.js";

const APP_ROOT = resolve(import.meta.dir, "../../..");
const DEFAULT_PMTILES = "data/map/indonesia.pmtiles";
const TILES_DIR = "data/map/tiles";
const TILE_TIMEOUT_MS = 12000;
const MAX_TILE_ZOOM = 22;

// provider → path MapTiler + ekstensi berkas cache
const TILE_PROVIDERS = {
  satellite: { slug: "satellite", ext: "jpg" },
  satelliteLabels: { slug: "satellite-hybrid", ext: "jpg" },
  streets: { slug: "streets-v2", ext: "png" },
  dark: { slug: "dataviz-dark", ext: "png" },
};

const PROXIED_MAPS = Object.fromEntries(
  Object.keys(TILE_PROVIDERS).map((name) => [name, `/api/map/tiles/${name}/{z}/{x}/{y}`]),
);

const PMTILES_ATTRIBUTION =
  '<a href="https://protomaps.com">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const MAPTILER_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://www.maptiler.com/copyright/">MapTiler</a>';

function tilesDir() {
  const raw = String(setting("map_tiles_cache") || "").trim() || TILES_DIR;
  return raw.startsWith("/") ? raw : resolve(APP_ROOT, raw);
}

function pmtilesPath() {
  const raw = String(setting("map_pmtiles_file") || "").trim() || DEFAULT_PMTILES;
  return raw.startsWith("/") ? raw : resolve(APP_ROOT, raw);
}

function pmtilesInfo() {
  const path = pmtilesPath();
  try {
    const st = statSync(path);
    if (st.isFile() && st.size > 0) return { path, size: st.size };
  } catch { /* belum ada berkas */ }
  return { path, size: 0 };
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!m) return null;
  if (m[1] === "" && m[2] === "") return null;

  let start;
  let end;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return { invalid: true };
  }
  return { start, end };
}

export const mapRoutes = [
  {
    method: "GET",
    path: "/api/map/config",
    handler() {
      const info = pmtilesInfo();
      const configured = !!String(setting("map_maptiler_key") || "").trim();
      return json({
        pmtiles: {
          available: info.size > 0,
          url: "/api/map/basemap.pmtiles",
          size: info.size,
          attribution: PMTILES_ATTRIBUTION,
        },
        // Kunci MapTiler tetap di server; browser hanya menerima URL proxy.
        maptiler: configured
          ? { proxied: true, maps: PROXIED_MAPS, attribution: MAPTILER_ATTRIBUTION }
          : null,
      });
    },
  },
  {
    method: "GET",
    path: "/api/map/status",
    roles: ["admin"],
    handler() {
      const info = pmtilesInfo();
      return json({
        path: info.path,
        available: info.size > 0,
        size: info.size,
        maptiler_key_set: !!String(setting("map_maptiler_key") || "").trim(),
        tiles_cache_dir: tilesDir(),
      });
    },
  },
  {
    method: "GET",
    path: "/api/map/basemap.pmtiles",
    handler({ req }) {
      const info = pmtilesInfo();
      if (!info.size) {
        throw notFound("Basemap PMTiles belum tersedia. Unggah berkas ke server lalu isi pengaturan peta.");
      }
      const file = Bun.file(info.path);
      const size = info.size;
      const headers = {
        "content-type": "application/vnd.pmtiles",
        "accept-ranges": "bytes",
        "cache-control": "private, max-age=3600",
      };

      const rangeHeader = req.headers.get("range");
      if (!rangeHeader) {
        return new Response(file, { status: 200, headers: { ...headers, "content-length": String(size) } });
      }

      const range = parseRange(rangeHeader, size);
      if (!range || range.invalid) {
        return new Response(null, {
          status: 416,
          headers: { ...headers, "content-range": `bytes */${size}` },
        });
      }

      const length = range.end - range.start + 1;
      return new Response(file.slice(range.start, range.end + 1), {
        status: 206,
        headers: {
          ...headers,
          "content-length": String(length),
          "content-range": `bytes ${range.start}-${range.end}/${size}`,
        },
      });
    },
  },
  {
    method: "GET",
    path: "/api/map/tiles/:provider/:z/:x/:y",
    async handler({ req, params }) {
      const provider = TILE_PROVIDERS[params.provider];
      if (!provider) throw notFound("Provider tile tidak dikenal");

      const z = Number(params.z);
      const x = Number(params.x);
      const y = Number(params.y);
      if (!Number.isInteger(z) || z < 0 || z > MAX_TILE_ZOOM) throw bad("Zoom tile tidak valid");
      const max = 2 ** z;
      if (!Number.isInteger(x) || x < 0 || x >= max || !Number.isInteger(y) || y < 0 || y >= max) {
        throw bad("Koordinat tile tidak valid");
      }

      const key = String(setting("map_maptiler_key") || "").trim();
      if (!key) throw notFound("Kunci MapTiler belum diatur");

      const cachePath = resolve(tilesDir(), params.provider, String(z), String(x), `${y}.${provider.ext}`);
      const cacheRel = `${params.provider}/${z}/${x}/${y}.${provider.ext}`;
      const headers = {
        "content-type": provider.ext === "jpg" ? "image/jpeg" : "image/png",
        "cache-control": "private, max-age=604800",
        "x-tile-cache": "hit",
      };

      if (cachedFile(cachePath)) {
        return new Response(Bun.file(cachePath), { status: 200, headers });
      }

      const base = String(setting("map_maptiler_base") || "https://api.maptiler.com").replace(/\/+$/, "");
      const upstream = `${base}/maps/${provider.slug}/${z}/${x}/${y}.${provider.ext}?key=${encodeURIComponent(key)}`;
      const referer = upstreamReferer(req);

      await fetchTile(cacheRel, cachePath, upstream, referer);

      return new Response(Bun.file(cachePath), {
        status: 200,
        headers: { ...headers, "x-tile-cache": "miss" },
      });
    },
  },
];

/* ── Cache tile ─────────────────────────────────────────────────────────── */

const inflight = new Map();

function cachedFile(path) {
  try {
    const st = statSync(path);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

function upstreamReferer(req) {
  // URL publik (bila diisi) menang agar pembatasan domain MapTiler konsisten,
  // termasuk saat diuji dari CLI/port lokal.
  const configured = String(setting("map_public_url") || "").trim();
  if (configured) return configured.replace(/\/+$/, "") + "/";
  return req.headers.get("referer") || req.headers.get("origin") || "";
}

async function fetchTile(cacheRel, cachePath, upstream, referer) {
  const key = cacheRel;
  if (!inflight.has(key)) {
    const job = (async () => {
      const headers = {
        accept: "image/jpeg,image/png,image/*;q=0.8",
        "user-agent": "AlineaCore/1.0 (tile cache)",
      };
      if (referer) headers.referer = referer;

      let res;
      try {
        res = await fetch(upstream, { headers, signal: AbortSignal.timeout(TILE_TIMEOUT_MS) });
      } catch (e) {
        throw new HttpError(502, "tile_unreachable", `Tidak dapat menghubungi MapTiler: ${e.message}`);
      }
      if (res.status === 404) throw notFound("Tile tidak tersedia di MapTiler");
      if (!res.ok) {
        const msg = res.headers.get("statustext") || `HTTP ${res.status}`;
        throw new HttpError(502, "tile_upstream", `MapTiler menolak permintaan tile (${msg})`);
      }
      const type = res.headers.get("content-type") || "";
      if (!type.startsWith("image/")) {
        throw new HttpError(502, "tile_upstream", `Respons MapTiler bukan gambar (${type || "tanpa tipe"})`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!bytes.length) throw new HttpError(502, "tile_upstream", "MapTiler mengirim tile kosong");

      try {
        mkdirSync(resolve(cachePath, ".."), { recursive: true });
      } catch { /* dibuat oleh penulis lain */ }

      const tmp = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try {
        await writeFile(tmp, bytes);
        renameSync(tmp, cachePath);
      } catch (e) {
        try { await Bun.write(cachePath, bytes); } catch { /* biarkan cache miss berikutnya mencoba lagi */ }
      }
    })().finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  await inflight.get(key);
}
