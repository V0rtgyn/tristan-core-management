import { serve } from "bun";
import { join, normalize, extname } from "node:path";
import { migrate } from "./src/db.js";
import { compile, match } from "./src/router.js";
import { json, readJson, HttpError, clientIp } from "./src/http.js";
import { currentUser, requireRole } from "./src/auth.js";
import { authRoutes } from "./src/modules/auth/routes.js";
import { systemRoutes } from "./src/modules/system/routes.js";
import { mapRoutes } from "./src/modules/system/map.js";
import { plantRoutes } from "./src/modules/plant/index.js";
import { backboneRoutesList } from "./src/modules/backbone/index.js";

migrate();

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC_DIR = new URL("./public/", import.meta.url).pathname;
const MAX_BODY = 4 * 1024 * 1024;

const routes = compile([
  ...authRoutes, ...systemRoutes, ...mapRoutes, ...plantRoutes, ...backboneRoutesList,
]);

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://*.basemaps.cartocdn.com https://api.maptiler.com",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' https://static.cloudflareinsights.com",
  "connect-src 'self' https://api.maptiler.com https://cloudflareinsights.com",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "geolocation=(self), camera=(), microphone=()",
};

function withHeaders(res) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

function originOk(req, url) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return true;
  const origin = req.headers.get("origin");
  if (!origin) return true; // CLI / same-origin non-browser
  try {
    return new URL(origin).host === req.headers.get("host");
  } catch {
    return false;
  }
}

async function handleApi(req, url) {
  const hit = match(req.method, url.pathname, routes);
  if (!hit) return json({ error: { code: "not_found", message: "Endpoint tidak ditemukan" } }, 404);
  const { route, params } = hit;

  if (!originOk(req, url)) {
    return json({ error: { code: "forbidden", message: "Origin tidak diizinkan" } }, 403);
  }

  try {
    let user = null;
    if (route.auth !== false) {
      user = currentUser(req);
      if (!user) return json({ error: { code: "unauthorized", message: "Silakan login" } }, 401);
      requireRole(user, route.roles);
    }
    let body = {};
    if (["POST", "PATCH", "PUT"].includes(req.method)) body = await readJson(req, MAX_BODY);
    const ctx = { req, url, params, body, user, ip: clientIp(req) };
    const out = await route.handler(ctx);
    if (out instanceof Response) return out;
    return json(out);
  } catch (err) {
    if (err instanceof HttpError || err?.status) {
      return json(
        { error: { code: err.code || "error", message: err.message, details: err.details } },
        err.status || 400,
      );
    }
    console.error(`[api] ${req.method} ${url.pathname}`, err);
    return json({ error: { code: "internal", message: "Terjadi kesalahan server" } }, 500);
  }
}

async function handleStatic(url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";
  const safe = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let filePath = join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) return new Response("Forbidden", { status: 403 });

  let file = Bun.file(filePath);
  if (!(await file.exists())) {
    // SPA fallback untuk route hash-less
    if (!extname(pathname)) {
      file = Bun.file(join(PUBLIC_DIR, "index.html"));
      filePath = join(PUBLIC_DIR, "index.html");
    } else {
      return new Response("Not found", { status: 404 });
    }
  }
  const isHtml = filePath.endsWith(".html");
  const isVendor = filePath.includes("/vendor/");
  return new Response(file, {
    headers: {
      "content-type": file.type || "application/octet-stream",
      "cache-control": isHtml ? "no-cache" : isVendor ? "public, max-age=604800" : "public, max-age=300",
    },
  });
}

const server = serve({
  port: PORT,
  hostname: HOST,
  maxRequestBodySize: MAX_BODY,
  async fetch(req) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith("/api/")) return withHeaders(await handleApi(req, url));
      if (req.method !== "GET" && req.method !== "HEAD") {
        return withHeaders(new Response("Method not allowed", { status: 405 }));
      }
      return withHeaders(await handleStatic(url));
    } catch (err) {
      console.error("[server]", err);
      return withHeaders(new Response("Internal error", { status: 500 }));
    }
  },
});

console.log(`▲ Alinea Core — Powered by Tristan — http://${HOST}:${PORT}`);
console.log(`  db: ${process.env.DB_PATH || "./data/app.db"} | routes: ${routes.length}`);
