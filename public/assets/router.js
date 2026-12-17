const routes = [];
let onRoute = null;

export function register(path, handler, meta = {}) {
  const keys = [];
  const re = new RegExp(
    "^" + path.split("/").map((s) => {
      if (s.startsWith(":")) { keys.push(s.slice(1)); return "([^/]+)"; }
      return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }).join("/") + "/?$",
  );
  routes.push({ path, handler, meta, re, keys });
}

export function current() {
  const raw = location.hash.replace(/^#/, "") || "/dashboard";
  const path = raw.split("?")[0];
  return path.startsWith("/") ? path : "/" + path;
}

export function query() {
  const raw = location.hash.replace(/^#/, "");
  const i = raw.indexOf("?");
  return Object.fromEntries(new URLSearchParams(i >= 0 ? raw.slice(i + 1) : ""));
}

export function navigate(path, replace = false) {
  if (replace) location.replace("#" + path);
  else location.hash = path;
}

export function parse(path = current()) {
  for (const r of routes) {
    const m = path.match(r.re);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    return { route: r, params, path };
  }
  return null;
}

export async function resolve() {
  const hit = parse();
  if (!hit) {
    navigate("/dashboard", true);
    return;
  }
  onRoute?.(hit);
  hit.query = query();
  await hit.route.handler(document.getElementById("main"), hit.params, hit);
}

export function start(handler) {
  onRoute = handler;
  window.addEventListener("hashchange", () => resolve().catch((e) => console.error(e)));
  resolve().catch((e) => console.error(e));
}
