// Sinkronisasi pelanggan dari REST API RLRadius.
//
// RLRadius tidak menyediakan endpoint daftar pelanggan; API-nya portal per
// pelanggan (login memakai nomor HP). Karena itu sinkronisasi bekerja atas
// daftar nomor HP: dari pelanggan lokal yang belum tertaut, seluruh pelanggan,
// atau nomor yang diketik manual.
//
// Autentikasi (mengikuti dokumentasi tenant):
//   dataToSign = "{timestamp}.{nonce}.{apiKey}.{body}"
//   signature  = HMAC-SHA256(dataToSign, secretKey) hex lowercase
import { all, get, run, tx } from "../../db.js";
import { json, bad, int, HttpError } from "../../http.js";
import { audit, event } from "../../audit.js";
import { setting, setSetting } from "../system/routes.js";

const TIMEOUT_MS = 12000;
const MAX_PHONES = 150;
const CONCURRENCY = 4;

/* ── Klien RLRadius ──────────────────────────────────────────────────────── */

function config() {
  const base = String(setting("rlradius_base") || "").replace(/\/+$/, "");
  const apiKey = String(setting("rlradius_api_key") || "");
  const secretKey = String(setting("rlradius_secret_key") || "");
  return { base, apiKey, secretKey, configured: !!(base && apiKey && secretKey) };
}

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sign(secret, payload) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
}

async function rlRequest(cfg, method, path, body = null, bearer = null) {
  const upper = method.toUpperCase();
  const raw = body === null || ["GET", "HEAD", "DELETE"].includes(upper)
    ? ""
    : JSON.stringify(body);

  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const signature = await sign(cfg.secretKey, `${timestamp}.${nonce}.${cfg.apiKey}.${raw}`);

  const headers = {
    "content-type": "application/json",
    "accept": "application/json",
    "x-api-key": cfg.apiKey,
    "x-timestamp": timestamp,
    "x-nonce": nonce,
    "x-signature": signature,
  };
  if (bearer) headers.authorization = `Bearer ${bearer}`;

  let res;
  try {
    res = await fetch(cfg.base + path, {
      method: upper,
      headers,
      body: raw || undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new HttpError(502, "rlradius_unreachable", `Tidak dapat menghubungi RLRadius: ${e.message}`);
  }

  let payload = null;
  try { payload = await res.json(); } catch { /* respons bukan JSON */ }
  if (!payload || typeof payload !== "object") {
    throw new HttpError(502, "rlradius_bad_response", `Respons RLRadius tidak valid (HTTP ${res.status})`);
  }
  return {
    status: !!payload.status,
    code: Number(payload.code || res.status),
    message: String(payload.message || ""),
    data: payload.data ?? [],
  };
}

function digits(phone) {
  return String(phone || "").replace(/\D+/g, "");
}

export function normalizePhone(phone) {
  let d = digits(phone);
  if (!d) return "";
  if (d.startsWith("62")) d = "0" + d.slice(2);
  else if (d.startsWith("8")) d = "0" + d;
  return d;
}

function parseLatLng(value) {
  const [lat, lng] = String(value || "").split(",").map((s) => Number(String(s).trim()));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { lat: null, lng: null };
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return { lat: null, lng: null };
  return { lat, lng };
}

function isoDate(value) {
  const s = String(value || "").trim();
  if (!s) return null;
  const d = new Date(s.replace(" ", "T"));
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

function mapStatus(detail, layanan) {
  const isolir = String(detail?.tglisolir ?? layanan?.tglisolir ?? "");
  if (isolir) {
    const t = new Date(isolir.replace(" ", "T"));
    if (!Number.isNaN(t.getTime()) && t.getTime() < Date.now()) return "isolated";
  }
  const flag = String(detail?.status ?? layanan?.status ?? "").toLowerCase();
  if (/isolir|suspend|nonaktif|berhenti/.test(flag)) return "isolated";
  return "active";
}

// Ambil satu pelanggan + layanannya dari RLRadius. Melempar error bila login
// atau permintaan gagal; pemanggil menangkapnya per nomor.
async function fetchOne(cfg, phone) {
  const login = await rlRequest(cfg, "POST", "/rest/v1/client/login", { phone: normalizePhone(phone) || phone });
  const token = login.data?.token;
  if (!login.status || !token) {
    throw new Error(login.message || "Login RLRadius gagal (nomor tidak dikenal atau bukan pelanggan aktif)");
  }

  const pelanggan = login.data?.pelanggan || {};
  const dashboard = await rlRequest(cfg, "GET", "/rest/v1/client/dashboard", null, token);
  let layanans = Array.isArray(dashboard.data?.layanans) ? dashboard.data.layanans : [];
  if (!layanans.length) {
    const list = await rlRequest(cfg, "GET", "/rest/v1/client/layanan", null, token);
    layanans = Array.isArray(list.data) ? list.data : [];
  }

  let detail = {};
  const services = [];
  for (const layanan of layanans.slice(0, 5)) {
    const no = String(layanan?.nolayanan ?? "");
    if (!no) continue;
    let d = {};
    try {
      const res = await rlRequest(cfg, "GET", `/rest/v1/client/layanan/${encodeURIComponent(no)}`, null, token);
      d = res.data && typeof res.data === "object" ? res.data : {};
    } catch { /* detail opsional */ }
    if (!Object.keys(detail).length) detail = d;
    services.push({
      number: no,
      username: String(d.username ?? ""),
      package: String(layanan.namaprofile ?? d.namaprofile ?? ""),
      online: d.online === true || d.online === 1,
      ip: String(d.lastipaddress ?? ""),
    });
  }

  const { lat, lng } = parseLatLng(detail.latlong);
  const address = String(detail.alamatpemasangan ?? layanans[0]?.alamatpemasangan ?? "").trim();
  return {
    rl_id: pelanggan.id != null ? String(pelanggan.id) : "",
    name: String(pelanggan.namapelanggan ?? "").trim(),
    phone: normalizePhone(phone),
    address: address || null,
    lat,
    lng,
    package: services.find((s) => s.package)?.package || String(layanans[0]?.namaprofile ?? "") || null,
    status: mapStatus(detail, layanans[0]),
    installed_at: isoDate(detail.tgldaftar),
    services,
  };
}

/* ── Perencanaan sinkronisasi ───────────────────────────────────────────── */

function loadCustomers() {
  return all("SELECT id, code, name, phone, status, rlradius_id, address, package_name FROM customers");
}

function pickPhones(scope, body) {
  if (scope === "manual") {
    const raw = Array.isArray(body.phones) ? body.phones : [];
    const clean = [...new Set(raw.map((p) => String(p ?? "").trim()).filter(Boolean))];
    if (!clean.length) throw bad("Isi minimal satu nomor HP pelanggan RLRadius");
    if (clean.length > MAX_PHONES) throw bad(`Maksimal ${MAX_PHONES} nomor per sinkronisasi`);
    return { entries: clean.map((p) => ({ phone: p, customer: null })), available: clean.length };
  }

  const customers = loadCustomers().filter((c) => normalizePhone(c.phone));
  let picked;
  if (scope === "all") picked = customers;
  else if (scope === "unlinked") {
    picked = customers.filter((c) => !String(c.rlradius_id || "").trim());
  } else {
    throw bad("scope harus 'unlinked', 'all', atau 'manual'");
  }
  const available = picked.length;
  return {
    entries: picked.slice(0, MAX_PHONES).map((c) => ({ phone: c.phone, customer: c })),
    available,
  };
}

function planFor(cfg, entry, byPhone, byRlId) {
  const norm = normalizePhone(entry.phone);
  const rl = entry.rl;
  let existing = null;
  if (rl.rl_id && byRlId.has(rl.rl_id)) existing = byRlId.get(rl.rl_id);
  if (!existing && norm && byPhone.has(norm)) existing = byPhone.get(norm);
  if (!existing && entry.customer) existing = entry.customer;

  if (!existing) {
    return {
      action: "create",
      customer: null,
      proposed: {
        code: nextCode(rl.rl_id || norm),
        name: rl.name || entry.phone,
        address: rl.address,
        phone: norm,
        package_name: rl.package,
        status: rl.status,
        rlradius_id: rl.rl_id || null,
        installed_at: rl.installed_at,
      },
      changes: ["buat pelanggan baru"],
    };
  }

  const changes = [];
  const same = (a, b) => String(a ?? "") === String(b ?? "");
  if (rl.name && !same(rl.name, existing.name)) changes.push("nama");
  if (rl.address && !same(rl.address, existing.address)) changes.push("alamat");
  if (rl.package && !same(rl.package, existing.package_name)) changes.push("paket");
  if (rl.rl_id && !same(rl.rl_id, existing.rlradius_id)) changes.push("tautan RLRadius");
  if (existing.status !== "terminated" && rl.status && !same(rl.status, existing.status)) changes.push("status");

  return {
    action: changes.length ? "update" : "skip",
    customer: { id: existing.id, code: existing.code, name: existing.name, status: existing.status },
    changes,
  };
}

function nextCode(seed) {
  const base = "RLR-" + String(seed || Date.now()).replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
  let code = base;
  let n = 2;
  while (get("SELECT 1 FROM customers WHERE code = ?", [code])) {
    code = `${base}-${n++}`;
  }
  return code;
}

async function pool(items, worker, size = CONCURRENCY) {
  const out = new Array(items.length);
  let i = 0;
  async function runOne() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, runOne));
  return out;
}

async function prepare(ctx, { write }) {
  const cfg = config();
  if (!cfg.configured) {
    throw bad("Integrasi RLRadius belum dikonfigurasi (URL, API key, dan secret key)");
  }
  const scope = String(ctx.body?.scope || "unlinked");
  const { entries, available } = pickPhones(scope, ctx.body || {});
  const truncated = Math.max(0, available - entries.length);
  if (!entries.length) {
    return {
      cfg, scope, truncated, results: [],
      summary: { create: 0, update: 0, skip: 0, error: 0, total: 0 },
    };
  }

  const customers = loadCustomers();
  const byPhone = new Map();
  const byRlId = new Map();
  for (const c of customers) {
    const n = normalizePhone(c.phone);
    if (n && !byPhone.has(n)) byPhone.set(n, c);
    if (c.rlradius_id) byRlId.set(String(c.rlradius_id), c);
  }

  const fetched = await pool(entries, async (entry) => {
    try {
      const rl = await fetchOne(cfg, entry.phone);
      return { entry, rl };
    } catch (e) {
      return { entry, error: e.message || "Gagal mengambil data RLRadius" };
    }
  });

  const results = fetched.map((row) => {
    const phone = normalizePhone(row.entry.phone) || row.entry.phone;
    if (row.error) {
      return { phone, action: "error", message: row.error, rl: null, customer: row.entry.customer ?? null, changes: [] };
    }
    const plan = planFor(cfg, { ...row.entry, rl: row.rl }, byPhone, byRlId);
    return {
      phone,
      action: plan.action,
      message: plan.action === "skip" ? "Data sudah sinkron" : undefined,
      rl: {
        id: row.rl.rl_id || null,
        name: row.rl.name,
        address: row.rl.address,
        lat: row.rl.lat,
        lng: row.rl.lng,
        package: row.rl.package,
        status: row.rl.status,
        installed_at: row.rl.installed_at,
        services: row.rl.services,
      },
      customer: plan.customer,
      proposed: plan.proposed,
      changes: plan.changes,
    };
  });

  const summary = { create: 0, update: 0, skip: 0, error: 0, total: results.length };
  for (const r of results) summary[r.action]++;

  if (write) {
    applyResults(ctx, results, byPhone);
    const now = new Date().toISOString();
    setSetting("rlradius_last_sync", now);
    setSetting("rlradius_last_summary", JSON.stringify(summary));
    audit(ctx, "sync", "customers", null, { source: "rlradius", scope, summary });
    event(
      summary.error > 0 ? "warn" : "info",
      "integrasi",
      `Sinkron RLRadius (${scope}): ${summary.create} baru, ${summary.update} diperbarui, ${summary.skip} tetap, ${summary.error} gagal`,
      "customers",
      null,
    );
    return { cfg, scope, truncated, results, summary, synced_at: now };
  }

  return { cfg, scope, truncated, results, summary, previewed_at: new Date().toISOString() };
}

function applyResults(ctx, results, byPhone) {
  tx(() => {
    for (const r of results) {
      if (r.action === "error" || r.action === "skip" || !r.rl) continue;
      const rl = r.rl;
      if (r.action === "create") {
        const p = r.proposed || {};
        const code = nextCode(rl.id || normalizePhone(r.phone));
        run(
          `INSERT INTO customers
             (code, name, address, lat, lng, phone, package_name, status, rlradius_id, installed_at, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            code,
            p.name || r.phone,
            p.address || null,
            p.lat ?? null,
            p.lng ?? null,
            p.phone || normalizePhone(r.phone) || null,
            p.package_name || null,
            ["active", "isolated", "prospect", "terminated"].includes(p.status) ? p.status : "active",
            p.rlradius_id || null,
            p.installed_at || null,
            "Disinkronkan dari RLRadius",
          ],
        );
        r.created = { code };
        continue;
      }

      if (r.action === "update" && r.customer?.id) {
        const cur = get("SELECT * FROM customers WHERE id = ?", [r.customer.id]);
        if (!cur) continue;
        const status = cur.status === "terminated" ? cur.status : (rl.status || cur.status);
        run(
          `UPDATE customers SET
             name = ?, address = ?, lat = ?, lng = ?, phone = ?, package_name = ?,
             status = ?, rlradius_id = ?, installed_at = ?, updated_at = datetime('now')
           WHERE id = ?`,
          [
            rl.name || cur.name,
            rl.address || cur.address,
            rl.lat ?? cur.lat,
            rl.lng ?? cur.lng,
            normalizePhone(r.phone) || cur.phone,
            rl.package || cur.package_name,
            status,
            rl.id || cur.rlradius_id,
            rl.installed_at || cur.installed_at,
            cur.id,
          ],
        );
      }
    }
  });
}

/* ── Routes ────────────────────────────────────────────────────────────── */

function publicResult(result) {
  return {
    configured: true,
    base: result.cfg.base,
    scope: result.scope,
    summary: result.summary,
    results: result.results,
    previewed_at: result.previewed_at ?? null,
    synced_at: result.synced_at ?? null,
    truncated: result.truncated || 0,
    warnings: [
      ...(result.truncated ? [`${result.truncated} nomor lain tidak diproses (batas ${MAX_PHONES} per proses)`] : []),
      ...(result.summary.error ? [`${result.summary.error} nomor gagal diambil dari RLRadius`] : []),
    ],
  };
}

export const rlradiusRoutes = [
  {
    method: "GET",
    path: "/api/rlradius/status",
    roles: ["admin", "noc"],
    handler(ctx) {
      const cfg = config();
      let lastSummary = null;
      try { lastSummary = JSON.parse(setting("rlradius_last_summary") || "null"); } catch { /* abaikan */ }
      const counts = get("SELECT COUNT(*) AS n FROM customers WHERE rlradius_id IS NOT NULL AND rlradius_id <> ''");
      return json({
        configured: cfg.configured,
        base: cfg.base,
        api_key_set: !!cfg.apiKey,
        secret_key_set: !!cfg.secretKey,
        linked_customers: counts?.n ?? 0,
        last_sync: setting("rlradius_last_sync") || null,
        last_summary: lastSummary,
      });
    },
  },
  {
    method: "POST",
    path: "/api/rlradius/preview",
    roles: ["admin", "noc"],
    async handler(ctx) {
      const result = await prepare(ctx, { write: false });
      return json(publicResult(result));
    },
  },
  {
    method: "POST",
    path: "/api/rlradius/sync",
    roles: ["admin", "noc"],
    async handler(ctx) {
      const result = await prepare(ctx, { write: true });
      return json(publicResult(result));
    },
  },
  {
    method: "GET",
    path: "/api/rlradius/customers",
    roles: ["admin", "noc"],
    handler({ url }) {
      const q = (url.searchParams.get("q") || "").trim();
      const limit = Math.min(int(url.searchParams.get("limit") || 20, "limit", { min: 1, max: 100 }), 100);
      const rows = q
        ? all(
            `SELECT id, code, name, phone, status, rlradius_id FROM customers
              WHERE rlradius_id IS NOT NULL AND rlradius_id <> ''
                AND (code LIKE ? OR name LIKE ? OR phone LIKE ? OR rlradius_id LIKE ?)
              ORDER BY updated_at DESC LIMIT ?`,
            [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, limit],
          )
        : all(
            `SELECT id, code, name, phone, status, rlradius_id FROM customers
              WHERE rlradius_id IS NOT NULL AND rlradius_id <> ''
              ORDER BY updated_at DESC LIMIT ?`,
            [limit],
          );
      return json({ items: rows, total: rows.length });
    },
  },
];
