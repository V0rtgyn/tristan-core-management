// Seed database: admin + data demo topologi FTTH kecil (POP → ODC → ODP → pelanggan)
// Jalankan: bun src/seed.js
import { db, all, get, run, migrate } from "./db.js";
import { hashPassword } from "./auth.js";
import { coreColor, tubeOf } from "./colors.js";

migrate();

function insert(table, obj) {
  const cols = Object.keys(obj);
  const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`;
  return Number(run(sql, cols.map((c) => obj[c])).lastInsertRowid);
}

function line(a, b) {
  const mid = [(a[0] + b[0]) / 2 + 0.0012, (a[1] + b[1]) / 2 - 0.0008];
  return JSON.stringify({
    type: "LineString",
    coordinates: [a, mid, b],
  });
}

const adminUser = process.env.SEED_ADMIN_USER || "admin";
const adminPass = process.env.SEED_ADMIN_PASSWORD || "admin12345";

if (!get("SELECT id FROM users WHERE role = 'admin' LIMIT 1")) {
  const id = insert("users", {
    username: adminUser,
    name: "Administrator",
    role: "admin",
    password_hash: await hashPassword(adminPass),
  });
  console.log(`✓ admin dibuat: ${adminUser} (id ${id})`);
}

if (get("SELECT id FROM nodes LIMIT 1")) {
  console.log("• data topologi sudah ada, seed demo dilewati");
  process.exit(0);
}

// ── Nodes ───────────────────────────────────────────────────────────────────
const pop = insert("nodes", {
  code: "POP-MJL", name: "POP Majalengka (HQ)", kind: "pop",
  lat: -6.8471, lng: 108.2319, address: "Lingk. Margaluyu No.31, Cicurug, Majalengka",
  status: "active", capacity_ports: 48, install_date: "2019-04-01",
  meta: JSON.stringify({ uplink: "10 Gbps", role: "core" }),
});
const odf = insert("nodes", {
  code: "ODF-MJL-01", name: "ODF Majalengka 01", kind: "odf",
  lat: -6.8471, lng: 108.2319, parent_id: pop, capacity_ports: 24,
  address: "Rak ODF POP Majalengka", status: "active",
});
const odc = insert("nodes", {
  code: "ODC-MJL-01", name: "ODC Majalengka 01", kind: "odc",
  lat: -6.8423, lng: 108.2384, parent_id: pop, capacity_ports: 8,
  address: "Jl. KH Abdul Halim, Majalengka", status: "active", install_date: "2021-08-12",
});
const odp1 = insert("nodes", {
  code: "ODP-MJL-01", name: "ODP Majalengka 01", kind: "odp",
  lat: -6.8389, lng: 108.2419, parent_id: odc, capacity_ports: 8,
  address: "Perum Griya Asri Blok A", status: "active", install_date: "2022-02-10",
});
const odp2 = insert("nodes", {
  code: "ODP-MJL-02", name: "ODP Majalengka 02", kind: "odp",
  lat: -6.8451, lng: 108.2352, parent_id: odc, capacity_ports: 8,
  address: "Jl. Gerbang Tol Cijati", status: "active", install_date: "2022-11-03",
});
const jc = insert("nodes", {
  code: "JC-MJL-01", name: "Joint Closure Majalengka 01", kind: "closure",
  lat: -6.8405, lng: 108.2369, parent_id: odc, capacity_ports: 48,
  address: "Patok FO Jl. Raya Cigasong", status: "active",
});
const pop2 = insert("nodes", {
  code: "POP-CGS", name: "POP Cigasong", kind: "pop",
  lat: -6.8289, lng: 108.2497, address: "Cigasong, Majalengka",
  status: "active", capacity_ports: 24, install_date: "2021-06-15",
  meta: JSON.stringify({ uplink: "1 Gbps", role: "distribution" }),
});
const blk1 = insert("nodes", {
  code: "BLK-001", name: "Rumah Bpk. Asep", kind: "building",
  lat: -6.8382, lng: 108.2426, parent_id: odp1, address: "Perum Griya Asri A-12",
});
const blk2 = insert("nodes", {
  code: "BLK-002", name: "Rumah Ibu Rina", kind: "building",
  lat: -6.8445, lng: 108.2360, parent_id: odp2, address: "Jl. Gerbang Tol No.8",
});

// ── Devices ─────────────────────────────────────────────────────────────────
const roCore = insert("devices", {
  code: "RO-CORE-MJL", name: "ro-bgp-aln-cgk-mjl", role: "core_router",
  vendor: "MikroTik", model: "CCR2004-1G-12S+2XS", mgmt_ip: "10.10.0.1",
  site_node_id: pop, snmp_version: "v2c", status: "active",
});
const olt = insert("devices", {
  code: "OLT-MJL-1", name: "OLT Majalengka 1", role: "olt",
  vendor: "ZTE", model: "C320", mgmt_ip: "10.10.0.11",
  site_node_id: pop, snmp_version: "v2c", status: "active",
  meta: JSON.stringify({ pon_ports: 16, firmware: "V2.1.0P3" }),
});
const roDist = insert("devices", {
  code: "RO-DIST-CGS", name: "ro-dist-aln-mjl-cgs", role: "distribution_router",
  vendor: "MikroTik", model: "CCR2004-1G-12S+2XS", mgmt_ip: "10.10.0.2",
  site_node_id: pop2, snmp_version: "v2c", status: "active",
});

// ── Kabel & core ────────────────────────────────────────────────────────────
function makeCores(cableId, count, perTube) {
  const ids = [];
  for (let n = 1; n <= count; n++) {
    ids.push(insert("cores", {
      cable_id: cableId, tube_number: tubeOf(n, perTube), number: n,
      color: coreColor(n), status: "spare",
    }));
  }
  return ids;
}

const feeder = insert("cables", {
  code: "FDR-MJL-001", name: "Feeder POP Majalengka → ODC Majalengka 01",
  cable_type: "trunk", from_node_id: pop, to_node_id: odc,
  fiber_count: 12, tube_count: 1, fibers_per_tube: 12, length_m: 2400,
  route_geojson: line([108.2319, -6.8471], [108.2384, -6.8423]),
  status: "in_service", owner: "Alinea Network", install_date: "2021-08-01",
});
const feederCores = makeCores(feeder, 12, 12);

const dist1 = insert("cables", {
  code: "DST-MJL-001", name: "Distribusi ODC Majalengka 01 → ODP Majalengka 01",
  cable_type: "distribution", from_node_id: odc, to_node_id: odp1,
  fiber_count: 12, tube_count: 1, fibers_per_tube: 12, length_m: 1100,
  route_geojson: line([108.2384, -6.8423], [108.2419, -6.8389]),
  status: "in_service", owner: "Alinea Network", install_date: "2022-02-01",
});
const dist1Cores = makeCores(dist1, 12, 12);

const dist2 = insert("cables", {
  code: "DST-MJL-002", name: "Distribusi ODC Majalengka 01 → ODP Majalengka 02",
  cable_type: "distribution", from_node_id: odc, to_node_id: odp2,
  fiber_count: 12, tube_count: 1, fibers_per_tube: 12, length_m: 900,
  route_geojson: line([108.2384, -6.8423], [108.2352, -6.8451]),
  status: "in_service", owner: "Alinea Network", install_date: "2022-10-20",
});
const dist2Cores = makeCores(dist2, 12, 12);

const drop1 = insert("cables", {
  code: "DRP-MJL-001", name: "Drop ODP Majalengka 01 → Rumah Bpk. Asep",
  cable_type: "drop", from_node_id: odp1, to_node_id: blk1,
  fiber_count: 1, tube_count: 1, fibers_per_tube: 1, length_m: 80,
  route_geojson: line([108.2419, -6.8389], [108.2426, -6.8382]),
  status: "in_service", install_date: "2022-03-04",
});
const drop1Cores = makeCores(drop1, 1, 1);

const drop2 = insert("cables", {
  code: "DRP-MJL-002", name: "Drop ODP Majalengka 02 → Rumah Ibu Rina",
  cable_type: "drop", from_node_id: odp2, to_node_id: blk2,
  fiber_count: 1, tube_count: 1, fibers_per_tube: 1, length_m: 120,
  route_geojson: line([108.2352, -6.8451], [108.2360, -6.8445]),
  status: "in_service", install_date: "2023-01-19",
});
const drop2Cores = makeCores(drop2, 1, 1);

// ── Splitter ODC 1:8 ────────────────────────────────────────────────────────
const spl = insert("splitters", {
  code: "SPL-MJL-01", node_id: odc, ratio: 8,
  input_core_id: feederCores[0], input_core_side: "b", status: "active",
  notes: "Splitter 1:8 feeder menuju distribusi",
});
insert("splitter_outputs", { splitter_id: spl, number: 1, core_id: dist1Cores[0], core_side: "a" });
insert("splitter_outputs", { splitter_id: spl, number: 2, core_id: dist2Cores[0], core_side: "a" });

// ── Terminasi & patch di POP ────────────────────────────────────────────────
const odfPort = insert("ports", {
  node_id: odf, name: "ODF-01", kind: "odf", core_id: feederCores[0], core_side: "a", status: "used",
});
const ponPort = insert("ports", {
  device_id: olt, name: "gpon-0/1/1", kind: "pon", status: "used",
});
insert("patches", { port_a_id: odfPort, port_b_id: ponPort, loss_db: 0.3 });

// ── Port ODP ────────────────────────────────────────────────────────────────
const odp1Port1 = insert("ports", {
  node_id: odp1, name: "ODP-MJL-01/1", kind: "odp",
  core_id: dist1Cores[0], core_side: "b", status: "used",
});
for (let i = 2; i <= 8; i++) {
  insert("ports", { node_id: odp1, name: `ODP-MJL-01/${i}`, kind: "odp", status: "free" });
}
const odp2Port1 = insert("ports", {
  node_id: odp2, name: "ODP-MJL-02/1", kind: "odp",
  core_id: dist2Cores[0], core_side: "b", status: "used",
});
for (let i = 2; i <= 8; i++) {
  insert("ports", { node_id: odp2, name: `ODP-MJL-02/${i}`, kind: "odp", status: "free" });
}
insert("ports", { node_id: odf, name: "ODF-02", kind: "odf", status: "free" });
for (let i = 3; i <= 8; i++) {
  insert("ports", { node_id: odf, name: `ODF-0${i}`, kind: "odf", status: "free" });
}

// ── Status core sesuai jalur aktif ──────────────────────────────────────────
for (const id of [feederCores[0], dist1Cores[0], dist2Cores[0], drop1Cores[0], drop2Cores[0]]) {
  run("UPDATE cores SET status = 'in_service' WHERE id = ?", [id]);
}
run("UPDATE cores SET purpose = 'Feeder splitter 1:8' WHERE id = ?", [feederCores[0]]);
run("UPDATE cores SET purpose = 'Distribusi ODP-MJL-01/' || 1 WHERE id = ?", [dist1Cores[0]]);
run("UPDATE cores SET purpose = 'Distribusi ODP-MJL-02/' || 1 WHERE id = ?", [dist2Cores[0]]);
run("UPDATE cores SET purpose = 'Drop CUST-001' WHERE id = ?", [drop1Cores[0]]);
run("UPDATE cores SET purpose = 'Drop CUST-002' WHERE id = ?", [drop2Cores[0]]);

// ── Pelanggan ───────────────────────────────────────────────────────────────
insert("customers", {
  code: "CUST-001", name: "Asep Sunandar", address: "Perum Griya Asri A-12, Majalengka",
  lat: -6.8382, lng: 108.2426, phone: "6281234567001", package_name: "Home Gold",
  bandwidth_mbps: 30, status: "active", port_id: odp1Port1,
  ont_serial: "ZTEGC8A1B2C3", installed_at: "2022-03-05",
});
insert("customers", {
  code: "CUST-002", name: "Rina Marlina", address: "Jl. Gerbang Tol No.8, Majalengka",
  lat: -6.8445, lng: 108.2360, phone: "6281234567002", package_name: "Home Silver",
  bandwidth_mbps: 20, status: "active", port_id: odp2Port1,
  ont_serial: "ZTEGD9E4F5G6", installed_at: "2023-01-20",
});

// ── Backbone ────────────────────────────────────────────────────────────────
insert("circuits", {
  code: "TRN-CGK-01", name: "Transit Jakarta 1 Gbps", circuit_type: "transit",
  a_device_id: roCore, a_interface: "sfp-sfpplus1", z_device_id: null, z_interface: null,
  capacity_mbps: 1000, provider: "PT Trans Data Prima", cost_idr: 12500000,
  status: "active", install_date: "2024-02-01",
});
insert("circuits", {
  code: "BHL-MJL-CGS", name: "Backhaul Majalengka ↔ Cigasong", circuit_type: "backhaul",
  a_device_id: roCore, a_interface: "sfp-sfpplus2", z_device_id: roDist, z_interface: "sfp-sfpplus1",
  capacity_mbps: 1000, provider: "Internal", cost_idr: 0, status: "active",
});
insert("circuits", {
  code: "IX-OPENIXP", name: "Peering OpenIXP 10 Gbps", circuit_type: "peering",
  a_device_id: roCore, a_interface: "sfp-sfpplus3", capacity_mbps: 10000,
  provider: "OpenIXP", status: "active",
});

insert("prefixes", { prefix: "103.147.8.0/24", vrf: "default", description: "Alokasi pelanggan", source: "own", asn: 64512 });
insert("prefixes", { prefix: "103.147.9.0/24", vrf: "default", description: "Infrastruktur", source: "own", asn: 64512 });
insert("prefixes", { prefix: "2001:db8:147::/48", vrf: "default", description: "IPv6 pelanggan", source: "own", asn: 64512 });

insert("bgp_peers", {
  device_id: roCore, name: "Transit TDP", peer_as: 7713, peer_ip: "103.147.7.1",
  session_type: "transit", status: "established", prefix_count: 920000,
});
insert("bgp_peers", {
  device_id: roCore, name: "OpenIXP Route Server", peer_as: 63591, peer_ip: "103.28.52.1",
  session_type: "ix", status: "established", prefix_count: 410000,
});
insert("bgp_peers", {
  device_id: roDist, name: "iBGP Cigasong", peer_as: 64512, peer_ip: "10.10.0.1",
  session_type: "internal", status: "established", prefix_count: 42,
});

insert("events", { level: "info", category: "system", message: "Database demo di-seed" });
insert("events", { level: "warn", category: "capacity", message: "ODP-MJL-01 port terpakai 1/8" });

console.log("✓ seed demo selesai");
console.log("  admin :", adminUser, "/", adminPass);
console.log("  nodes :", get("SELECT COUNT(*) n FROM nodes").n, "| cables:", get("SELECT COUNT(*) n FROM cables").n, "| cores:", get("SELECT COUNT(*) n FROM cores").n);
console.log("  trace demo: pelanggan CUST-001 → ODP-MJL-01/1 → DST-MJL-001 → SPL-MJL-01 → FDR-MJL-001 → OLT gpon-0/1/1");
process.exit(0);
