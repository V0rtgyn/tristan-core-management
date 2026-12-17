import { api } from "../assets/api.js";
import {
  h, clear, icon, badge, label, fmtInt, toast, errorBox,
} from "../assets/ui.js";

/* ── Gaya tiap jenis node ───────────────────────────────────────────────── */
const KIND_STYLE = {
  pop: { color: "#22d3ee", radius: 10 },
  olt: { color: "#a855f7", radius: 9 },
  odc: { color: "#34f5c5", radius: 8 },
  odp: { color: "#fbbf24", radius: 6 },
  closure: { color: "#f472b6", radius: 5.5 },
  odf: { color: "#64748b", radius: 5 },
  pole: { color: "#64748b", radius: 4 },
  manhole: { color: "#64748b", radius: 5 },
  building: { color: "#64748b", radius: 5 },
  other: { color: "#64748b", radius: 4.5 },
};

const KIND_ORDER = ["pop", "olt", "odc", "odp", "closure", "odf", "pole", "manhole", "building", "other"];

const CABLE_COLOR = { faulty: "#fb7185", planned: "#fbbf24", retired: "#64748b" };

function styleFor(kind) {
  return KIND_STYLE[kind] || KIND_STYLE.other;
}

function hasCoord(o) {
  return o && Number.isFinite(Number(o.lat)) && Number.isFinite(Number(o.lng)) &&
    o.lat !== null && o.lng !== null && o.lat !== "" && o.lng !== "";
}

function kv(rows) {
  const nodes = [];
  for (const [k, v] of rows) {
    nodes.push(h("dt", {}, k), h("dd", {}, v));
  }
  return h("dl", { class: "kv" }, nodes);
}

function fmtLen(m) {
  const n = Number(m);
  if (!Number.isFinite(n) || m === null || m === "") return "—";
  return n >= 1000
    ? `${(n / 1000).toLocaleString("id-ID", { maximumFractionDigits: 2 })} km`
    : `${fmtInt(n)} m`;
}

function cableLatLngs(cable, byId) {
  const raw = cable.route_geojson;
  if (raw) {
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      const geom = parsed && parsed.type === "Feature" ? parsed.geometry : parsed;
      if (geom && geom.type === "LineString" && Array.isArray(geom.coordinates)) {
        const pts = geom.coordinates
          .filter((c) => Array.isArray(c) && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1])))
          .map((c) => [Number(c[1]), Number(c[0])]);
        if (pts.length >= 2) return pts;
      }
    } catch { /* rute rusak → pakai garis lurus */ }
  }
  const a = byId.get(String(cable.from_node_id));
  const b = byId.get(String(cable.to_node_id));
  if (hasCoord(a) && hasCoord(b)) {
    return [[Number(a.lat), Number(a.lng)], [Number(b.lat), Number(b.lng)]];
  }
  return null;
}

function cableStyle(status) {
  if (status === "faulty") return { color: "#fb7185", weight: 3, opacity: 0.95 };
  if (status === "planned") return { color: "#fbbf24", weight: 2, opacity: 0.9, dashArray: "7 7" };
  if (status === "retired") return { color: "#64748b", weight: 2, opacity: 0.45 };
  return { color: "#22d3ee", weight: 2, opacity: 0.62 };
}

export default async function render(el) {
  clear(el);
  el.append(h("div", { class: "loading" }, "Memuat peta jaringan…"));

  if (!window.L) {
    clear(el);
    el.append(errorBox("Leaflet tidak tersedia. Peta tidak dapat ditampilkan."));
    return;
  }

  let nodes = [];
  let cables = [];
  let customers = [];
  const failed = [];

  const [nRes, cRes, custRes, mapCfgRes] = await Promise.allSettled([
    api.get("/api/nodes", { limit: 500 }),
    api.get("/api/cables", { limit: 500 }),
    api.get("/api/customers", { limit: 500 }),
    api.get("/api/map/config"),
  ]);
  if (nRes.status === "fulfilled") nodes = nRes.value.items || [];
  else failed.push("node");
  if (cRes.status === "fulfilled") cables = cRes.value.items || [];
  else failed.push("kabel");
  if (custRes.status === "fulfilled") customers = custRes.value.items || [];
  else failed.push("pelanggan");

  const byId = new Map(nodes.map((n) => [String(n.id), n]));

  const nodePoints = nodes.filter(hasCoord);
  const customerPoints = customers.filter(hasCoord);
  const cablePoints = new Map();
  for (const c of cables) {
    const pts = cableLatLngs(c, byId);
    if (pts) cablePoints.set(String(c.id), pts);
  }

  clear(el);

  const mapEl = h("div", { id: "map", role: "application", "aria-label": "Peta jaringan fiber" });
  const drawerTitle = h("strong", {}, "Detail");
  const drawerBody = h("div", { class: "map-drawer-body" });
  const drawer = h("div", {
    class: "map-drawer",
    "aria-hidden": "true",
    "aria-label": "Panel detail peta",
  },
    h("div", { class: "map-drawer-head" }, drawerTitle,
      h("button", { class: "icon-btn", type: "button", "aria-label": "Tutup panel", onclick: () => closeDrawer() }, icon("x"))),
    drawerBody,
  );

  const banner = h("div", { class: "map-banner", hidden: true });
  const countEl = h("div", { class: "map-count" });
  const filterBody = h("div", { class: "map-filter-body" });

  const filterPanel = h("div", { class: "map-panel map-filter" },
    h("div", { class: "map-panel-head" },
      h("strong", {}, "Layer"),
      h("button", {
        class: "icon-btn", type: "button", "aria-label": "Ringkas panel layer",
        onclick: () => filterPanel.classList.toggle("collapsed"),
      }, icon("menu")),
    ),
    filterBody,
    countEl,
  );

  const shell = h("div", { class: "map-shell map-page" }, mapEl, filterPanel, drawer, banner);
  el.append(shell);

  /* ── Peta dasar ───────────────────────────────────────────────────────── */
  const map = L.map(mapEl, {
    zoomControl: false,
    attributionControl: true,
    preferCanvas: true,
  }).setView([-2.5, 118], 5);

  const mapCfg = mapCfgRes.status === "fulfilled" ? mapCfgRes.value : null;
  const pmCfg = mapCfg?.pmtiles || null;
  const mtCfg = mapCfg?.maptiler || null;

  let tiles = null;
  let usedFallback = false;
  let currentBase = "dark";
  const layerCache = new Map();
  const cartoUrl = "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png";
  const osmUrl = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

  function showBanner(message) {
    banner.textContent = message;
    banner.hidden = false;
  }

  function cartoLayer() {
    const layer = L.tileLayer(cartoUrl, {
      subdomains: "abcd",
      maxZoom: 20,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
    });
    let errors = 0;
    layer.on("tileerror", () => {
      errors += 1;
      if (!usedFallback && errors >= 2) {
        usedFallback = true;
        showBanner("Basemap CARTO gagal dimuat — beralih ke OpenStreetMap.");
        setBase("osm", { remember: false });
      }
    });
    return layer;
  }

  function osmLayer() {
    const layer = L.tileLayer(osmUrl, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
    let errors = 0;
    layer.on("tileerror", () => {
      errors += 1;
      if (errors >= 2) showBanner("Basemap tidak dapat dimuat — data jaringan tetap ditampilkan.");
    });
    return layer;
  }

  function pmtilesLayer() {
    const layer = window.protomapsL.leafletLayer({
      url: pmCfg.url,
      flavor: "dark",
      lang: "id",
      maxZoom: 19,
      attribution: pmCfg.attribution,
    });
    let errors = 0;
    layer.on("tileerror", () => {
      errors += 1;
      if (errors >= 3 && currentBase === "dark") {
        showBanner("Basemap offline bermasalah — beralih ke CARTO.");
        setBase("carto", { remember: false });
      }
    });
    return layer;
  }

  function maptilerLayer(kind) {
    const template = mtCfg.maps[kind];
    const layer = L.tileLayer(template, {
      maxZoom: 20,
      attribution: mtCfg.attribution,
    });
    let errors = 0;
    layer.on("tileerror", () => {
      errors += 1;
      if (errors >= 2) {
        showBanner("Layer MapTiler gagal dimuat — periksa kunci dan kuota, lalu pilih peta gelap.");
      }
    });
    return layer;
  }

  function buildBase(kind) {
    if (layerCache.has(kind)) return layerCache.get(kind);
    let layer;
    if (kind === "dark") {
      layer = pmCfg?.available && window.protomapsL ? pmtilesLayer() : cartoLayer();
    } else if (kind === "satellite" || kind === "streets") {
      layer = maptilerLayer(kind);
    } else if (kind === "osm") {
      layer = osmLayer();
    } else {
      layer = cartoLayer();
    }
    layerCache.set(kind, layer);
    return layer;
  }

  function setBase(kind, { remember = true } = {}) {
    if (kind === "dark" && pmCfg?.available && !window.protomapsL) kind = "carto";
    if ((kind === "satellite" || kind === "streets") && !mtCfg) kind = "dark";
    const next = buildBase(kind);
    if (tiles && tiles !== next) map.removeLayer(tiles);
    if (!map.hasLayer(next)) next.addTo(map);
    tiles = next;
    currentBase = kind;
    for (const b of baseButtons) {
      const on = b.dataset.base === kind || (b.dataset.base === "dark" && kind === "carto");
      b.setAttribute("aria-pressed", String(on));
    }
    if (remember) {
      try { localStorage.setItem("alinea.map.basemap", kind); } catch { /* mode privat */ }
    }
  }

  if (failed.length) {
    toast(`Sebagian data gagal dimuat: ${failed.join(", ")}`, "err", 6000);
  }

  const nodeLayer = L.layerGroup().addTo(map);
  const cableLayer = L.layerGroup().addTo(map);
  const customerLayer = L.layerGroup().addTo(map);

  const filters = { kinds: {}, cables: true, customers: true };
  const visible = { nodes: 0, cables: 0, customers: 0 };
  let lastBounds = null;

  const kindCounts = {};
  for (const n of nodePoints) kindCounts[n.kind] = (kindCounts[n.kind] || 0) + 1;

  /* ── Panel filter ─────────────────────────────────────────────────────── */
  const presentKinds = KIND_ORDER.filter((k) => kindCounts[k]);
  for (const k of Object.keys(kindCounts)) {
    if (!presentKinds.includes(k)) presentKinds.push(k);
  }
  if (!presentKinds.length) presentKinds.push("pop", "odc", "odp", "closure");

  for (const kind of presentKinds) {
    filters.kinds[kind] = true;
    const cb = h("input", {
      type: "checkbox", checked: true, "aria-label": `Tampilkan ${label(kind)}`,
      onchange: () => {
        filters.kinds[kind] = cb.checked;
        renderLayers();
      },
    });
    filterBody.append(h("label", { class: "map-check" },
      h("span", { class: "dot", style: { background: styleFor(kind).color } }),
      h("span", {}, label(kind)),
      h("span", { class: "ct" }, fmtInt(kindCounts[kind] || 0)),
      cb,
    ));
  }

  const cableCb = h("input", {
    type: "checkbox", checked: true, "aria-label": "Tampilkan kabel",
    onchange: () => { filters.cables = cableCb.checked; renderLayers(); },
  });
  filterBody.append(h("label", { class: "map-check" },
    h("span", { class: "legend-line" }), h("span", {}, "Kabel"),
    h("span", { class: "ct" }, fmtInt(cablePoints.size)), cableCb,
  ));

  const custCb = h("input", {
    type: "checkbox", checked: true, "aria-label": "Tampilkan pelanggan",
    onchange: () => { filters.customers = custCb.checked; renderLayers(); },
  });
  filterBody.append(h("label", { class: "map-check" },
    h("span", { class: "dot", style: { background: "#f472b6" } }), h("span", {}, "Pelanggan"),
    h("span", { class: "ct" }, fmtInt(customerPoints.length)), custCb,
  ));

  filterBody.append(
    h("div", { class: "map-legend" },
      h("span", { class: "legend-item" }, h("span", { class: "legend-line" }), "Aktif"),
      h("span", { class: "legend-item" }, h("span", { class: "legend-line faulty" }), "Gangguan"),
      h("span", { class: "legend-item" }, h("span", { class: "legend-line planned" }), "Rencana"),
    ),
  );

  if (!nodePoints.length) {
    showBanner("Belum ada node dengan koordinat. Isi lat/lng node agar tampil di peta.");
  }

  /* ── Kontrol kanan ────────────────────────────────────────────────────── */
  /* ── Layar penuh ──────────────────────────────────────────────────────── */
  const fsBtn = h("button", {
    class: "btn sm map-fs-btn", type: "button",
    title: "Layar penuh", "aria-label": "Layar penuh", "aria-pressed": "false",
  }, icon("expand"));

  const fullscreenAvailable = !!(
    document.fullscreenEnabled !== false &&
    (shell.requestFullscreen || shell.webkitRequestFullscreen)
  );

  const isFullscreen = () =>
    document.fullscreenElement === shell || shell.classList.contains("map-fs");

  const syncFullscreen = () => {
    const on = isFullscreen();
    fsBtn.setAttribute("aria-pressed", String(on));
    fsBtn.replaceChildren(icon(on ? "collapse" : "expand"));
    const text = on ? "Keluar layar penuh" : "Layar penuh";
    fsBtn.title = text;
    fsBtn.setAttribute("aria-label", text);
    // Ukur ulang peta setelah transisi layar penuh selesai.
    setTimeout(() => map.invalidateSize(), 120);
    setTimeout(() => map.invalidateSize(), 450);
  };

  const onFsKey = (e) => {
    if (e.key === "Escape" && shell.classList.contains("map-fs")) {
      shell.classList.remove("map-fs");
      document.removeEventListener("keydown", onFsKey);
      syncFullscreen();
    }
  };

  async function toggleFullscreen() {
    if (isFullscreen()) {
      if (document.fullscreenElement) await document.exitFullscreen?.();
      shell.classList.remove("map-fs");
      document.removeEventListener("keydown", onFsKey);
      syncFullscreen();
      return;
    }
    if (fullscreenAvailable) {
      try {
        const req = shell.requestFullscreen || shell.webkitRequestFullscreen;
        await req.call(shell, { navigationUI: "hide" });
        syncFullscreen();
        return;
      } catch { /* jatuh ke mode pseudo-fullscreen */ }
    }
    shell.classList.add("map-fs");
    document.addEventListener("keydown", onFsKey);
    syncFullscreen();
  }

  fsBtn.addEventListener("click", toggleFullscreen);
  const fsAbort = new AbortController();
  const onFsChange = () => {
    if (!shell.isConnected) { fsAbort.abort(); return; }
    syncFullscreen();
  };
  document.addEventListener("fullscreenchange", onFsChange, { signal: fsAbort.signal });
  document.addEventListener("webkitfullscreenchange", onFsChange, { signal: fsAbort.signal });

  const tools = h("div", { class: "map-tools" },
    h("button", { class: "btn sm", type: "button", title: "Perbesar", "aria-label": "Perbesar", onclick: () => map.zoomIn() }, "+"),
    h("button", { class: "btn sm", type: "button", title: "Perkecil", "aria-label": "Perkecil", onclick: () => map.zoomOut() }, "−"),
    h("button", { class: "btn sm", type: "button", title: "Fit ke seluruh jaringan", onclick: () => fitAll() }, "Fit jaringan"),
    fsBtn,
  );
  shell.append(tools);

  /* ── Pemilih basemap ──────────────────────────────────────────────────── */
  const baseOptions = [
    {
      id: "dark",
      label: "Gelap",
      hint: pmCfg?.available ? "PMTiles offline" : "CARTO",
    },
    ...(mtCfg ? [{ id: "satellite", label: "Satelit", hint: "MapTiler" }] : []),
    ...(mtCfg ? [{ id: "streets", label: "Jalan", hint: "MapTiler" }] : []),
  ];
  const baseButtons = baseOptions.map((opt) => h("button", {
    class: "map-base-btn", type: "button", "data-base": opt.id,
    title: `${opt.label} — ${opt.hint}`, "aria-pressed": "false",
    onclick: () => setBase(opt.id),
  }, opt.label));
  shell.append(h("div", { class: "map-basemap", role: "group", "aria-label": "Peta dasar" },
    ...baseButtons));

  let storedBase = "dark";
  try { storedBase = localStorage.getItem("alinea.map.basemap") || "dark"; } catch { /* abaikan */ }
  setBase(storedBase, { remember: false });
  if (storedBase === "satellite" && !mtCfg) {
    showBanner("Pilihan satelit tidak tersedia (kunci MapTiler belum diisi).");
  }
  if (storedBase === "dark" && pmCfg && !pmCfg.available) {
    showBanner("Basemap offline belum diunggah — memakai CARTO.");
  }

  if (window.matchMedia("(max-width: 700px)").matches) filterPanel.classList.add("collapsed");

  map.on("click", () => closeDrawer());

  /* ── Layer ────────────────────────────────────────────────────────────── */
  function renderLayers() {
    nodeLayer.clearLayers();
    cableLayer.clearLayers();
    customerLayer.clearLayers();
    visible.nodes = 0;
    visible.cables = 0;
    visible.customers = 0;
    const bounds = L.latLngBounds([]);

    if (filters.cables) {
      for (const c of cables) {
        const pts = cablePoints.get(String(c.id));
        if (!pts) continue;
        const line = L.polyline(pts, { ...cableStyle(c.status), bubblingMouseEvents: false }).addTo(cableLayer);
        line.bindTooltip(h("span", {}, `${c.code || `#${c.id}`} · ${label(c.status)}`), {
          sticky: true, className: "map-tip",
        });
        line.on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          openCable(c);
        });
        visible.cables += 1;
        for (const p of pts) bounds.extend(p);
      }
    }

    if (filters.kinds) {
      for (const n of nodePoints) {
        if (filters.kinds[n.kind] === false) continue;
        const st = styleFor(n.kind);
        const marker = L.circleMarker([Number(n.lat), Number(n.lng)], {
          radius: st.radius,
          color: "#05070d",
          weight: 1.5,
          fillColor: st.color,
          fillOpacity: 0.9,
          bubblingMouseEvents: false,
        }).addTo(nodeLayer);
        marker.bindTooltip(h("span", {}, `${n.code} — ${n.name || label(n.kind)}`), {
          direction: "top", offset: [0, -4], className: "map-tip",
        });
        marker.on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          openNode(n);
        });
        visible.nodes += 1;
        bounds.extend([Number(n.lat), Number(n.lng)]);
      }
    }

    if (filters.customers) {
      for (const c of customerPoints) {
        const marker = L.circleMarker([Number(c.lat), Number(c.lng)], {
          radius: 3.2,
          color: "#0b1220",
          weight: 1,
          fillColor: "#f472b6",
          fillOpacity: 0.92,
          bubblingMouseEvents: false,
        }).addTo(customerLayer);
        marker.bindTooltip(h("span", {}, `${c.code} — ${c.name || ""}`), {
          direction: "top", offset: [0, -3], className: "map-tip",
        });
        marker.on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          openCustomer(c);
        });
        visible.customers += 1;
        bounds.extend([Number(c.lat), Number(c.lng)]);
      }
    }

    lastBounds = bounds.isValid() ? bounds : null;
    countEl.textContent = `${fmtInt(visible.nodes)} node · ${fmtInt(visible.cables)} kabel · ${fmtInt(visible.customers)} pelanggan`;
  }

  function fitAll() {
    if (lastBounds && lastBounds.isValid()) {
      map.fitBounds(lastBounds, { padding: [40, 40], maxZoom: 15 });
    } else {
      map.setView([-2.5, 118], 5);
    }
  }

  /* ── Detail drawer ────────────────────────────────────────────────────── */
  function openDrawer(title, content) {
    drawerTitle.textContent = title;
    drawerBody.replaceChildren(content);
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }

  function openNode(node) {
    const parent = node.parent_id != null ? byId.get(String(node.parent_id)) : null;
    const used = node.ports_used ?? node.port_used;
    const total = node.ports_total ?? node.port_total ?? node.capacity_ports;
    const portText = used == null && total == null
      ? "—"
      : `${fmtInt(used ?? 0)} / ${fmtInt(total ?? 0)} port`;
    const actions = h("div", { class: "row map-drawer-actions" },
      h("a", { class: "btn sm primary", href: `#/nodes/${node.id}` }, "Detail node"),
      node.kind === "odp" && Number(used) > 0
        ? h("a", { class: "btn sm", href: `#/customers?odp_id=${node.id}` }, "Pelanggan")
        : null,
    );
    openDrawer("Node", h("div", { class: "stack" },
      h("div", {},
        h("div", { class: "map-drawer-code" }, node.code || `#${node.id}`),
        h("div", { class: "muted" }, node.name || "—"),
      ),
      h("div", { class: "pill-row" }, badge(node.kind), badge(node.status)),
      kv([
        ["Jenis", label(node.kind)],
        ["Status", label(node.status)],
        ["Parent", parent ? `${parent.code} (${label(parent.kind)})` : "—"],
        ["Port", portText],
        ["Alamat", node.address || "—"],
        ["Koordinat", hasCoord(node) ? `${Number(node.lat).toFixed(5)}, ${Number(node.lng).toFixed(5)}` : "—"],
      ]),
      actions,
    ));
  }

  function openCable(cable) {
    const from = cable.from_code || byId.get(String(cable.from_node_id))?.code;
    const to = cable.to_code || byId.get(String(cable.to_node_id))?.code;
    openDrawer("Kabel", h("div", { class: "stack" },
      h("div", {},
        h("div", { class: "map-drawer-code" }, cable.code || `#${cable.id}`),
        h("div", { class: "muted" }, cable.name || label(cable.cable_type)),
      ),
      h("div", { class: "pill-row" }, badge(cable.status), h("span", { class: "badge info" }, label(cable.cable_type))),
      kv([
        ["Tipe", label(cable.cable_type)],
        ["Core", cable.fiber_count != null ? `${fmtInt(cable.fiber_count)} core` : "—"],
        ["Dari", from || "—"],
        ["Ke", to || "—"],
        ["Panjang", fmtLen(cable.length_m)],
        ["Status", label(cable.status)],
      ]),
      h("div", { class: "row map-drawer-actions" },
        h("a", { class: "btn sm primary", href: `#/cables/${cable.id}` }, "Detail kabel"),
      ),
    ));
  }

  function openCustomer(c) {
    openDrawer("Pelanggan", h("div", { class: "stack" },
      h("div", {},
        h("div", { class: "map-drawer-code" }, c.code || `#${c.id}`),
        h("div", { class: "muted" }, c.name || "—"),
      ),
      h("div", { class: "pill-row" }, badge(c.status)),
      kv([
        ["Paket", c.package_name || "—"],
        ["Bandwidth", c.bandwidth_mbps ? `${fmtInt(c.bandwidth_mbps)} Mbps` : "—"],
        ["Port", c.port_name || "—"],
        ["Node", c.node_code || "—"],
        ["Status", label(c.status)],
      ]),
      h("div", { class: "row map-drawer-actions" },
        h("a", { class: "btn sm primary", href: `#/trace?customer_id=${c.id}` }, "Trace"),
      ),
    ));
  }

  renderLayers();
  if (lastBounds) map.fitBounds(lastBounds, { padding: [40, 40], maxZoom: 15 });

  setTimeout(() => map.invalidateSize(), 150);
  setTimeout(() => map.invalidateSize(), 500);
}
