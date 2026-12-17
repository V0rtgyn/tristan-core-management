// Basemap peta: PMTiles self-host (offline, tanpa kuota) dan MapTiler (satelit).
//
// Berkas PMTiles disajikan dari disk dengan dukungan HTTP Range, karena klien
// PMTiles hanya mengambil potongan berkas yang dibutuhkan tiap tampilan.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { json, notFound } from "../../http.js";
import { setting } from "./routes.js";

const APP_ROOT = resolve(import.meta.dir, "../../..");
const DEFAULT_PMTILES = "data/map/indonesia.pmtiles";

const MAPTILER_MAPS = {
  satellite: "https://api.maptiler.com/maps/satellite/{z}/{x}/{y}.jpg",
  satelliteLabels: "https://api.maptiler.com/maps/satellite-hybrid/{z}/{x}/{y}.jpg",
  streets: "https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png",
  dark: "https://api.maptiler.com/maps/dataviz-dark/{z}/{x}/{y}.png",
};

const PMTILES_ATTRIBUTION =
  '<a href="https://protomaps.com">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const MAPTILER_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://www.maptiler.com/copyright/">MapTiler</a>';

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
      const key = String(setting("map_maptiler_key") || "").trim();
      return json({
        pmtiles: {
          available: info.size > 0,
          url: "/api/map/basemap.pmtiles",
          size: info.size,
          attribution: PMTILES_ATTRIBUTION,
        },
        maptiler: key
          ? { key, maps: MAPTILER_MAPS, attribution: MAPTILER_ATTRIBUTION }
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
];
