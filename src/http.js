// Helper HTTP: response, validasi, parsing body, cookie, CSV.

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const bad = (msg, details) => new HttpError(400, "bad_request", msg, details);
export const unauthorized = (msg = "Silakan login") => new HttpError(401, "unauthorized", msg);
export const forbidden = (msg = "Akses ditolak") => new HttpError(403, "forbidden", msg);
export const notFound = (msg = "Data tidak ditemukan") => new HttpError(404, "not_found", msg);
export const conflict = (msg, details) => new HttpError(409, "conflict", msg, details);

export async function readJson(req, limit = 2 * 1024 * 1024) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > limit) throw bad("Body terlalu besar");
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw bad("Body bukan JSON yang valid");
  }
}

export function cookie(req, name) {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      return decodeURIComponent(part.slice(i + 1).trim());
    }
  }
  return null;
}

export function clientIp(req) {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || "local";
}

export function int(v, name = "nilai", { min, max } = {}) {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n)) throw bad(`${name} harus berupa angka`);
  if (min !== undefined && n < min) throw bad(`${name} minimal ${min}`);
  if (max !== undefined && n > max) throw bad(`${name} maksimal ${max}`);
  return n;
}

export function num(v, name = "nilai") {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${name} harus berupa angka`);
  return n;
}

export function optStr(v, max = 2000) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (s.length > max) throw bad(`Teks maksimal ${max} karakter`);
  return s;
}

export function reqStr(v, name, { max = 200 } = {}) {
  const s = optStr(v, max);
  if (!s) throw bad(`${name} wajib diisi`);
  return s;
}

export function oneOf(v, allowed, name = "nilai") {
  if (!allowed.includes(v)) throw bad(`${name} harus salah satu: ${allowed.join(", ")}`);
  return v;
}

export function bool(v, dflt = false) {
  if (v === undefined || v === null) return dflt;
  if (typeof v === "boolean") return v;
  return ["1", "true", "yes", "on"].includes(String(v).toLowerCase());
}

export function pagination(url, dflt = 50, max = 500) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || dflt, 10) || dflt, 1), max);
  const offset = Math.max(parseInt(url.searchParams.get("offset") || 0, 10) || 0, 0);
  return { limit, offset };
}

export function like(q) {
  return `%${String(q).replace(/[%_]/g, (m) => "\\" + m)}%`;
}

export function csv(rows, columns) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map((c) => esc(c.label || c.key)).join(",");
  const body = rows.map((r) => columns.map((c) => esc(r[c.key])).join(",")).join("\n");
  return head + "\n" + body + (rows.length ? "\n" : "");
}

export function csvResponse(text, filename) {
  return new Response(text, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}

export function parseJsonField(v, fallback = null) {
  if (v === null || v === undefined || v === "") return fallback;
  if (typeof v === "object") return v;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}
