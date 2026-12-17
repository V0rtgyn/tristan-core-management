-- Alinea Core Management (Powered by Tristan) — skema SQLite
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ── Identitas & audit ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','noc','field','viewer')),
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  ip         TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp  ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER,
  username   TEXT,
  action     TEXT NOT NULL,          -- create | update | delete | login | logout | import
  entity     TEXT NOT NULL,
  entity_id  TEXT,
  detail     TEXT,                   -- JSON
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_entity  ON audit_log(entity, entity_id);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── Topologi fisik (passive) ────────────────────────────────────────────────
-- pop | olt | odc | odp | closure | odf | pole | manhole | building | other
CREATE TABLE IF NOT EXISTS nodes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  code           TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('pop','olt','odc','odp','closure','odf','pole','manhole','building','other')),
  lat            REAL,
  lng            REAL,
  address        TEXT,
  parent_id      INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
  capacity_ports INTEGER,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','maintenance','retired')),
  install_date   TEXT,
  photo_url      TEXT,
  notes          TEXT,
  meta           TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_nodes_kind   ON nodes(kind);
CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id);

-- ── Perangkat aktif (backbone / OLT) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS devices (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('core_router','distribution_router','switch','olt','server','other')),
  vendor       TEXT,
  model        TEXT,
  mgmt_ip      TEXT,
  site_node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
  snmp_version TEXT,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','offline','retired')),
  notes        TEXT,
  meta         TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_devices_site ON devices(site_node_id);

-- ── Kabel & core ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cables (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  code           TEXT NOT NULL UNIQUE,
  name           TEXT,
  cable_type     TEXT NOT NULL DEFAULT 'distribution' CHECK (cable_type IN ('backbone','trunk','distribution','drop','internal')),
  from_node_id   INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
  to_node_id     INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
  fiber_count    INTEGER NOT NULL CHECK (fiber_count > 0 AND fiber_count <= 1152),
  tube_count     INTEGER,
  fibers_per_tube INTEGER,
  length_m       REAL,
  route_geojson  TEXT,
  status         TEXT NOT NULL DEFAULT 'in_service' CHECK (status IN ('planned','installed','in_service','faulty','retired')),
  owner          TEXT,
  install_date   TEXT,
  notes          TEXT,
  meta           TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cables_from ON cables(from_node_id);
CREATE INDEX IF NOT EXISTS idx_cables_to   ON cables(to_node_id);

CREATE TABLE IF NOT EXISTS cores (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cable_id    INTEGER NOT NULL REFERENCES cables(id) ON DELETE CASCADE,
  tube_number INTEGER,
  number      INTEGER NOT NULL,
  color       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'spare' CHECK (status IN ('spare','reserved','in_service','faulty','retired')),
  purpose     TEXT,
  notes       TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (cable_id, number)
);
CREATE INDEX IF NOT EXISTS idx_cores_cable  ON cores(cable_id);
CREATE INDEX IF NOT EXISTS idx_cores_status ON cores(status);

-- ── Splice (core ↔ core di dalam closure/ODC/ODP) ───────────────────────────
CREATE TABLE IF NOT EXISTS splices (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id      INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  tray         TEXT,
  slot         TEXT,
  core_a_id    INTEGER NOT NULL REFERENCES cores(id) ON DELETE CASCADE,
  core_a_side  TEXT NOT NULL CHECK (core_a_side IN ('a','b')),
  core_b_id    INTEGER NOT NULL REFERENCES cores(id) ON DELETE CASCADE,
  core_b_side  TEXT NOT NULL CHECK (core_b_side IN ('a','b')),
  splice_type  TEXT NOT NULL DEFAULT 'fusion' CHECK (splice_type IN ('fusion','mechanical','connector')),
  loss_db      REAL,
  technician   TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (core_a_id <> core_b_id)
);
-- Satu ujung core hanya boleh disambung sekali (global).
CREATE UNIQUE INDEX IF NOT EXISTS uq_splice_end_a ON splices(core_a_id, core_a_side);
CREATE UNIQUE INDEX IF NOT EXISTS uq_splice_end_b ON splices(core_b_id, core_b_side);
CREATE INDEX IF NOT EXISTS idx_splices_node ON splices(node_id);

-- ── Splitter pasif ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS splitters (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id         INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  code            TEXT NOT NULL,
  ratio           INTEGER NOT NULL CHECK (ratio IN (2,4,8,16,32,64)),
  input_core_id   INTEGER REFERENCES cores(id) ON DELETE SET NULL,
  input_core_side TEXT CHECK (input_core_side IN ('a','b')),
  parent_splitter_id INTEGER REFERENCES splitters(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','faulty','retired')),
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (node_id, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_splitter_input
  ON splitters(input_core_id, input_core_side)
  WHERE input_core_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS splitter_outputs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  splitter_id INTEGER NOT NULL REFERENCES splitters(id) ON DELETE CASCADE,
  number     INTEGER NOT NULL,
  core_id    INTEGER REFERENCES cores(id) ON DELETE SET NULL,
  core_side  TEXT CHECK (core_side IN ('a','b')),
  port_id    INTEGER REFERENCES ports(id) ON DELETE SET NULL,
  UNIQUE (splitter_id, number)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_splitter_out_core
  ON splitter_outputs(core_id, core_side) WHERE core_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_splitter_out_port
  ON splitter_outputs(port_id) WHERE port_id IS NOT NULL;

-- ── Port / terminasi ────────────────────────────────────────────────────────
-- Port pasif menempel ke node (ODF/ODP/closure); port aktif menempel ke device (PON/ethernet).
CREATE TABLE IF NOT EXISTS ports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id     INTEGER REFERENCES nodes(id) ON DELETE CASCADE,
  device_id   INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('odf','odp','pon','ethernet','splitter','other')),
  core_id     INTEGER REFERENCES cores(id) ON DELETE SET NULL,
  core_side   TEXT CHECK (core_side IN ('a','b')),
  status      TEXT NOT NULL DEFAULT 'free' CHECK (status IN ('free','used','reserved','faulty')),
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((node_id IS NOT NULL) <> (device_id IS NOT NULL)),
  CHECK ((core_id IS NULL) = (core_side IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_port_node_name   ON ports(node_id, name)   WHERE node_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_port_device_name ON ports(device_id, name) WHERE device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ports_node ON ports(node_id);
CREATE INDEX IF NOT EXISTS idx_ports_core ON ports(core_id);

-- Patch cord antar port (ODF ↔ PON, ODF ↔ ODF)
CREATE TABLE IF NOT EXISTS patches (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  port_a_id INTEGER NOT NULL REFERENCES ports(id) ON DELETE CASCADE,
  port_b_id INTEGER NOT NULL REFERENCES ports(id) ON DELETE CASCADE,
  loss_db   REAL,
  notes     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (port_a_id <> port_b_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patch_a ON patches(port_a_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_patch_b ON patches(port_b_id);

-- ── Pelanggan ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS customers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  address     TEXT,
  lat         REAL,
  lng         REAL,
  phone       TEXT,
  package_name TEXT,
  bandwidth_mbps INTEGER,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('prospect','active','isolated','terminated')),
  port_id     INTEGER REFERENCES ports(id) ON DELETE SET NULL,
  ont_serial  TEXT,
  rlradius_id TEXT,
  installed_at TEXT,
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_port ON customers(port_id) WHERE port_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status);

-- ── Backbone: sirkuit, prefix, BGP ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS circuits (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  code         TEXT NOT NULL UNIQUE,
  name         TEXT,
  circuit_type TEXT NOT NULL CHECK (circuit_type IN ('transit','peering','backhaul','dark_fiber','internal')),
  a_device_id  INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  a_interface  TEXT,
  z_device_id  INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  z_interface  TEXT,
  capacity_mbps INTEGER,
  provider     TEXT,
  cost_idr     INTEGER,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','degraded','down','retired')),
  install_date TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_circuits_type ON circuits(circuit_type);

CREATE TABLE IF NOT EXISTS prefixes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  prefix      TEXT NOT NULL,
  vrf         TEXT NOT NULL DEFAULT 'default',
  description TEXT,
  source      TEXT NOT NULL DEFAULT 'own' CHECK (source IN ('own','transit','ix','customer')),
  asn         INTEGER,
  valid_from  TEXT,
  notes       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (prefix, vrf)
);

CREATE TABLE IF NOT EXISTS bgp_peers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id    INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  peer_as      INTEGER,
  peer_ip      TEXT,
  session_type TEXT NOT NULL CHECK (session_type IN ('transit','ix','customer','internal')),
  status       TEXT NOT NULL DEFAULT 'established' CHECK (status IN ('established','idle','connect','active','down')),
  prefix_count INTEGER,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bgp_device ON bgp_peers(device_id);

-- ── event log operasional (dipakai dashboard) ───────────────────────────────
CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  level      TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info','warn','critical')),
  category   TEXT NOT NULL,
  message    TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at DESC);
