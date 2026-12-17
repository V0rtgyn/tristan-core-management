// Backbone monitoring: status perangkat via Prometheus + topologi.
import { all } from "../../db.js";
import { json } from "../../http.js";
import { setting } from "../system/routes.js";

const CACHE_TTL_MS = 15_000;
const QUERY_TIMEOUT_MS = 3000;
let cache = null; // { url, at, result }

function nowIso() {
  return new Date().toISOString();
}

function baseDevices() {
  return all(
    `SELECT d.id, d.code, d.name, d.role, d.mgmt_ip, d.site_node_id, d.status, n.code AS site_code
       FROM devices d LEFT JOIN nodes n ON n.id = d.site_node_id
      ORDER BY d.code`,
  );
}

function summarize(devices) {
  let up = 0;
  let down = 0;
  let unknown = 0;
  for (const d of devices) {
    if (d.up === true) up++;
    else if (d.up === false) down++;
    else unknown++;
  }
  return { total: devices.length, up, down, unknown };
}

function mapDevices(devices, byInstance = null) {
  return devices.map((d) => {
    let up = null;
    if (byInstance && d.mgmt_ip && byInstance.has(d.mgmt_ip)) {
      up = byInstance.get(d.mgmt_ip) === "1";
    }
    return {
      device_id: d.id,
      code: d.code,
      name: d.name,
      role: d.role,
      mgmt_ip: d.mgmt_ip,
      site_code: d.site_code,
      status: d.status,
      up,
    };
  });
}

function unconfiguredResult(devices, checkedAt) {
  const mapped = mapDevices(devices);
  return {
    configured: false,
    reachable: false,
    checked_at: checkedAt,
    devices: mapped,
    summary: summarize(mapped),
  };
}

function unreachableResult(devices, checkedAt, error) {
  const mapped = mapDevices(devices);
  return {
    configured: true,
    reachable: false,
    checked_at: checkedAt,
    error,
    devices: mapped,
    summary: summarize(mapped),
  };
}

// Buang port dari label instance Prometheus: "10.10.0.1:9100" -> "10.10.0.1".
function stripPort(instance) {
  if (!instance) return null;
  let s = String(instance).trim();
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    return end > 0 ? s.slice(1, end) : s;
  }
  const i = s.lastIndexOf(":");
  if (i > 0 && /^\d+$/.test(s.slice(i + 1))) s = s.slice(0, i);
  return s;
}

async function queryPrometheus(prometheusUrl, devices, checkedAt) {
  const base = prometheusUrl.replace(/\/$/, "");
  const url = `${base}/api/v1/query?query=up`;

  let payload;
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
    });
    if (!res.ok) {
      return unreachableResult(devices, checkedAt, `Prometheus menjawab HTTP ${res.status}`);
    }
    payload = await res.json();
  } catch (err) {
    const message = err?.name === "TimeoutError" ? "Prometheus timeout (3 detik)" : err?.message || "Gagal menghubungi Prometheus";
    return unreachableResult(devices, checkedAt, message);
  }

  // Map instance -> value ("1" = up).
  const byInstance = new Map();
  const results = payload?.data?.result;
  if (Array.isArray(results)) {
    for (const r of results) {
      const instance = stripPort(r?.metric?.instance);
      if (!instance) continue;
      const v = r?.value?.[1] ?? (Array.isArray(r?.values) ? r.values[r.values.length - 1]?.[1] : null);
      if (v === undefined || v === null) continue;
      byInstance.set(instance, String(v));
    }
  }

  const mapped = mapDevices(devices, byInstance);

  return {
    configured: true,
    reachable: true,
    checked_at: checkedAt,
    devices: mapped,
    summary: summarize(mapped),
  };
}

export const monitoringRoutes = [
  {
    method: "GET",
    path: "/api/backbone/status",
    async handler({ url }) {
      const prometheusUrl = String(setting("prometheus_url") || "").trim();
      const refresh = ["1", "true", "yes"].includes(String(url.searchParams.get("refresh") || "").toLowerCase());
      const devices = baseDevices();

      if (!prometheusUrl) {
        return json(unconfiguredResult(devices, nowIso()));
      }

      const t = Date.now();
      if (!refresh && cache && cache.url === prometheusUrl && t - cache.at < CACHE_TTL_MS) {
        return json(cache.result);
      }

      const result = await queryPrometheus(prometheusUrl, devices, nowIso());
      cache = { url: prometheusUrl, at: t, result };
      return json(result);
    },
  },
  {
    method: "GET",
    path: "/api/backbone/topology",
    handler() {
      const nodes = all(
        `SELECT d.id, d.code, d.name, d.role, d.status, d.site_node_id, n.lat, n.lng
           FROM devices d LEFT JOIN nodes n ON n.id = d.site_node_id
          ORDER BY d.code`,
      );
      const links = all(
        `SELECT c.id, c.code, c.circuit_type, c.status, c.capacity_mbps,
                c.a_device_id, c.z_device_id, ad.code AS a_code, zd.code AS z_code
           FROM circuits c
           LEFT JOIN devices ad ON ad.id = c.a_device_id
           LEFT JOIN devices zd ON zd.id = c.z_device_id
          ORDER BY c.code`,
      );
      return json({ nodes, links });
    },
  },
];
