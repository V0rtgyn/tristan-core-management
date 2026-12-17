// Router minimal: pola "/api/nodes/:id" → params.
export function compile(routes) {
  return routes.map((r) => {
    const keys = [];
    const re = new RegExp(
      "^" +
        r.path
          .split("/")
          .map((seg) => {
            if (seg.startsWith(":")) {
              keys.push(seg.slice(1));
              return "([^/]+)";
            }
            return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          })
          .join("/") +
        "/?$",
    );
    return { ...r, re, keys };
  });
}

export function match(method, pathname, compiled) {
  for (const r of compiled) {
    if (r.method !== method) continue;
    const m = pathname.match(r.re);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    return { route: r, params };
  }
  return null;
}
