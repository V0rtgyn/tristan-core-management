# Kontrak API — v1

Semua endpoint di bawah `/api`, JSON, butuh sesi kecuali ditandai publik.
Error: `{ "error": { "code": "...", "message": "...", "details": ... } }`.

List: `{ items, total, limit, offset }` (default limit 50, max 500).

## Auth

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| POST | `/auth/login` | publik | `{username,password}` | `{user}` + cookie |
| POST | `/auth/logout` | publik | – | `{ok}` |
| GET | `/auth/me` | user | – | `{user}` |
| POST | `/auth/password` | user | `{current_password,new_password}` | `{ok}` |
| GET | `/users` | admin | – | `{users}` |
| POST | `/users` | admin | `{username,name,role,password}` | `{user}` 201 |
| PATCH | `/users/:id` | admin | `{name?,role?,active?}` | `{user}` |
| DELETE | `/users/:id` | admin | – | `{ok}` |
| POST | `/users/:id/password` | admin | `{password}` | `{ok}` |

User: `{id,username,name,role,active}`.

## System

| Method | Path | Role | Keterangan |
|---|---|---|---|
| GET | `/health` | publik | `{ok,service,time}` |
| GET | `/meta` | user | `{colors,node_kinds,cable_types,roles,org}` |
| GET | `/settings` | user | `{settings,integrations}` (API/secret key hanya ditandai `*_set`) |
| PATCH | `/settings` | admin | `{org_name?,org_tagline?,support_contact?,prometheus_url?,rlradius_base?,rlradius_api_key?,rlradius_secret_key?}` |
| GET | `/audit?limit&q` | admin,noc | `{entries:[{id,username,action,entity,entity_id,detail,created_at}]}` |
| GET | `/search?q` | user | `{nodes,cables,cores,customers}` |

## Nodes

Node field: `id, code, name, kind, lat, lng, address, parent_id, capacity_ports,
status, install_date, photo_url, notes, meta, created_at, updated_at`.
`kind`: `pop|olt|odc|odp|closure|odf|pole|manhole|building|other`

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| GET | `/nodes` | user | `?kind=&q=&status=&parent_id=&limit&offset` | list + `ports_total,ports_used` |
| GET | `/nodes/:id` | user | – | `{node,ports,splitters,cables,children,customers,stats}` |
| POST | `/nodes` | admin,noc | field wajib: `code,name,kind` | `{node}` 201 |
| PATCH | `/nodes/:id` | admin,noc | field parsial | `{node}` |
| DELETE | `/nodes/:id` | admin | – | `{ok}` / 409 bila dipakai |

`stats`: `{port_total,port_used,port_free,cable_count,customer_count}`.

## Cables

Cable field: `id, code, name, cable_type, from_node_id, to_node_id, fiber_count,
tube_count, fibers_per_tube, length_m, route_geojson, status, owner, install_date,
notes, meta, created_at, updated_at` + `from_code,to_code` pada list.

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| GET | `/cables` | user | `?q=&type=&status=&from_node_id=&to_node_id=&limit&offset` | list + `cores_total,cores_used,cores_spare` |
| GET | `/cables/:id` | user | – | `{cable,from_node,to_node,cores,stats,splitters}` |
| POST | `/cables` | admin,noc | `code,cable_type,from_node_id,to_node_id,fiber_count` (+opsional) | `{cable}` 201, core dibuat otomatis |
| PATCH | `/cables/:id` | admin,noc | parsial (kecuali `fiber_count`) | `{cable}` |
| DELETE | `/cables/:id` | admin | – | `{ok}` / 409 bila core dipakai |

`stats`: `{total,spare,reserved,in_service,faulty,retired,used_pct}`.
Core dibuat: `number=1..fiber_count`, `tube_number=ceil(number/fibers_per_tube||12)`,
`color` sesuai TIA-598 (`coreColor(number)`), `status='spare'`.

## Cores

Core field: `id, cable_id, tube_number, number, color, status, purpose, notes` +
`cable_code, cable_name, fiber_count`.

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| GET | `/cores` | user | `?cable_id=&status=&q=&limit&offset` | list |
| GET | `/cores/:id` | user | – | `{core,cable,ends:{a:{splice,port,splitter_output},b:{...}},trace}` |
| PATCH | `/cores/:id` | admin,noc,field | `{status?,purpose?,notes?}` | `{core}` |

## Ports

Port field: `id, node_id, device_id, name, kind, core_id, core_side, status, notes`
+ `node_code, device_name, core_number, cable_code, customer_id, customer_name`.

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| GET | `/ports` | user | `?node_id=&device_id=&kind=&status=&q=&limit&offset` | list |
| POST | `/ports` | admin,noc | `{node_id|device_id,name,kind,core_id?,core_side?,status?}` | `{port}` 201 |
| POST | `/ports/bulk` | admin,noc | `{node_id,kind,name_prefix,start,count}` | `{ports}` 201 |
| PATCH | `/ports/:id` | admin,noc | `{name?,kind?,core_id?,core_side?,status?,notes?}` | `{port}` |
| DELETE | `/ports/:id` | admin | – | `{ok}` / 409 bila ada patch/customer |

## Splitters

Splitter: `{id,node_id,code,ratio,input_core_id,input_core_side,parent_splitter_id,
status,notes,outputs:[{id,number,core_id,core_side,port_id,core?,port?}]}`

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| GET | `/splitters?node_id=` | user | – | `{items}` |
| POST | `/splitters` | admin,noc | `{node_id,code,ratio,input_core_id?,input_core_side?}` | `{splitter}` 201 (output 1..ratio) |
| PATCH | `/splitters/:id` | admin,noc | parsial | `{splitter}` |
| DELETE | `/splitters/:id` | admin | – | `{ok}` |
| PUT | `/splitters/:id/outputs/:number` | admin,noc | `{core_id?,core_side?,port_id?}` (null = lepas) | `{output}` |

## Splices

Splice: `{id,node_id,tray,slot,core_a_id,core_a_side,core_b_id,core_b_side,
splice_type,loss_db,technician,notes,created_at}` + `core_a:{number,color,cable_code}`,
`core_b:{...}`, `node_code`.

| Method | Path | Role | Body | Response |
|---|---|---|---|---|
| GET | `/splices?node_id=&cable_id=&limit&offset` | user | – | list |
| POST | `/splices` | admin,noc,field | `{node_id,core_a_id,core_a_side,core_b_id,core_b_side,tray?,slot?,splice_type?,loss_db?}` | `{splice}` 201 |
| PATCH | `/splices/:id` | admin,noc,field | `{tray?,slot?,splice_type?,loss_db?,technician?,notes?}` | `{splice}` |
| DELETE | `/splices/:id` | admin,noc | – | `{ok}` |

Validasi POST (semua 400 dengan pesan jelas):
- core ada; `side ∈ {a,b}`; `core_a_id ≠ core_b_id`;
- kedua ujung berada di `node_id`;
- ujung belum disambung/diterminasi;
- `loss_db` 0–5 bila diisi.
Setelah splice dibuat, core `spare` → `in_service`.

## Patches

| Method | Path | Role | Body |
|---|---|---|---|
| GET | `/patches?node_id=` | user | – |
| POST | `/patches` | admin,noc | `{port_a_id,port_b_id,loss_db?,notes?}` |
| DELETE | `/patches/:id` | admin,noc | – |

Port harus beda, belum punya patch, dan tidak boleh dua port di device yang sama.

## Customers

Customer: `{id,code,name,address,lat,lng,phone,package_name,bandwidth_mbps,status,
port_id,ont_serial,rlradius_id,installed_at,notes}` + `port_name,node_id,node_code`.

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| GET | `/customers` | user | `?q=&status=&odp_id=&limit&offset` | list |
| GET | `/customers/:id` | user | – | `{customer,port,node,trace}` |
| POST | `/customers` | admin,noc | `{code,name,...}` | `{customer}` 201 |
| PATCH | `/customers/:id` | admin,noc | parsial | `{customer}` |
| DELETE | `/customers/:id` | admin | – | `{ok}` |

`port_id` opsional; bila diisi harus port `kind='odp'` yang belum dipakai pelanggan lain.
Saat pelanggan dipasang ke port: `ports.status='used'`. Saat dilepas: kembali `free`.

## Trace

`GET /api/trace?customer_id=…` atau `?port_id=…` atau `?core_id=…&core_side=a`

Response:

```json
{
  "start": {"type":"customer","id":1,"label":"CUST-001 — Asep"},
  "hops": [
    {"type":"port","label":"ODP-MJL-01/1","node_code":"ODP-MJL-01","loss_db":0.3,
     "detail":"Port ODP"},
    {"type":"core","label":"DST-MJL-001 core 1","cable_code":"DST-MJL-001",
     "color":"blue","length_m":1100,"loss_db":0.385},
    {"type":"splitter","label":"SPL-MJL-01 1:8","loss_db":10.5},
    {"type":"patch","label":"ODF-01 ↔ gpon-0/1/1","loss_db":0.3}
  ],
  "fiber_length_m": 2400,
  "total_loss_db": 15.2,
  "status": "ok",           // ok | warn | incomplete
  "warnings": [],
  "terminated_at": {"type":"pon","label":"OLT gpon-0/1/1"}
}
```

`warn` bila `total_loss_db > 28` (GPON kelas B+), `incomplete` bila jalur berhenti
di ujung core tanpa sambungan.

## Reports

| Method | Path | Response |
|---|---|---|
| GET | `/reports/summary` | `{counts,capacity,recent_events,top_cables}` |
| GET | `/reports/capacity` | `{cables:[...],odps:[...],splitters:[...]}` |
| GET | `/reports/impact?cable_id=|core_id=|node_id=` | `{affected,count}` |
| GET | `/reports/export?entity=cables|cores|customers|nodes|splices&format=csv|json` | file/JSON |

`summary.counts`: `{nodes,cables,cores,customers,devices,circuits}`.
`capacity`: `{core_total,core_used,core_spare,odp_ports_total,odp_ports_used,splitters}`.

## Peta dasar

| Method | Path | Role | Keterangan |
|---|---|---|---|
| GET | `/map/config` | user | `{pmtiles:{available,url,size,attribution}, maptiler:{proxied,maps,attribution}\|null}` |
| GET | `/map/status` | admin | `{path,available,size,maptiler_key_set,tiles_cache_dir}` |
| GET | `/map/basemap.pmtiles` | user | Berkas PMTiles; mendukung **HTTP Range** (206/416) |
| GET | `/map/tiles/:provider/:z/:x/:y` | user | Tile MapTiler lewat proxy; `provider` = `satellite`, `satelliteLabels`, `streets`, `dark` |

- Klien memakai PMTiles JS + Protomaps Leaflet (di-vendor di `public/vendor/`), tanpa CDN.
- PMTiles disajikan dari berkas di server (default `data/map/indonesia.pmtiles`),
  sehingga tidak ada kuota tile dan tetap berjalan saat internet terbatas.
- Kunci MapTiler **tidak pernah** dikirim ke browser. `/map/config` hanya
  mengembalikan URL proxy `/api/map/tiles/...`.
- Proxy meneruskan `Referer` pengguna ke MapTiler (agar pembatasan domain tetap
  berlaku) dan menyimpan tile di disk (`data/map/tiles`), sehingga satu tile
  hanya diambil sekali dari MapTiler. Header `x-tile-cache: hit|miss` menandai
  asal tile. Penolakan MapTiler (403/kuota) dikembalikan sebagai **502** tanpa
  menyimpan cache.
- Bila berkas atau kunci belum ada, frontend otomatis memakai CARTO/OSM.

## RLRadius (sinkron pelanggan)

RLRadius tidak punya endpoint daftar pelanggan; API-nya portal per pelanggan
(login dengan nomor HP). Karena itu sinkronisasi menerima daftar nomor atau
memakai nomor yang sudah tersimpan di pelanggan lokal.

| Method | Path | Role | Body / Query | Response |
|---|---|---|---|---|
| GET | `/rlradius/status` | admin,noc | – | `{configured,base,api_key_set,secret_key_set,linked_customers,last_sync,last_summary}` |
| POST | `/rlradius/preview` | admin,noc | `{scope:"unlinked"\|"all"\|"manual", phones?:[]}` | `{configured,scope,summary,results,warnings}` |
| POST | `/rlradius/sync` | admin,noc | sama dengan preview | `{...,summary,results,synced_at}` (menulis) |
| GET | `/rlradius/customers?q&limit` | admin,noc | – | pelanggan yang punya `rlradius_id` |

`scope`
- `unlinked` (default): pelanggan lokal dengan nomor HP dan `rlradius_id` kosong.
- `all`: semua pelanggan lokal yang punya nomor HP.
- `manual`: `phones` wajib, maksimal **150** nomor.

`results[]`: `{phone, action:"create"|"update"|"skip"|"error", rl:{id,name,address,lat,lng,package,status,installed_at,services[]}, customer, proposed, changes, message}`.

Aturan
- Pencocokan: `rlradius_id` dulu, lalu nomor HP ternormalisasi (62… → 0…).
- Status RLRadius `tglisolir` lewat → `isolated`, selain itu `active`.
- Pelanggan berstatus `terminated` tidak diaktifkan ulang oleh sinkronisasi.
- Field lokal yang tidak dikirim RLRadius tidak dihapus (`COALESCE`-style).
- Pelanggan baru diberi kode `RLR-<id RLRadius>` (atau nomor HP) dan catatan
  "Disinkronkan dari RLRadius".
- Semua kegagalan per nomor dikembalikan sebagai `action:"error"` (HTTP 200);
  400 bila integrasi belum dikonfigurasi, 502 bila RLRadius tidak dapat dihubungi
  saat seluruh permintaan gagal.
- Mutasi dicatat di audit (`action=sync`, `entity=customers`).

## Backbone

Device: `{id,code,name,role,vendor,model,mgmt_ip,site_node_id,snmp_version,status,
notes,meta}` + `site_code`; `role`: `core_router|distribution_router|switch|olt|server|other`.

| Method | Path | Role | Body |
|---|---|---|---|
| GET/POST | `/devices` | user / admin,noc | – / `{code,name,role,...}` |
| GET/PATCH/DELETE | `/devices/:id` | user / admin,noc / admin | – |
| GET/POST | `/circuits` | user / admin,noc | `?type=&status=` / `{code,circuit_type,...}` |
| PATCH/DELETE | `/circuits/:id` | admin,noc / admin | – |
| GET/POST | `/prefixes` | user / admin,noc | `?q=` / `{prefix,vrf?,source?,asn?}` |
| PATCH/DELETE | `/prefixes/:id` | admin,noc / admin | – |
| GET/POST | `/bgp-peers` | user / admin,noc | `?device_id=` / `{device_id,name,peer_as,peer_ip,session_type}` |
| PATCH/DELETE | `/bgp-peers/:id` | admin,noc / admin | – |
| GET | `/backbone/status` | user | `{configured,reachable,checked_at,devices:[{device_id,up,...}],summary}` |
| GET | `/backbone/topology` | user | `{nodes,links}` |

Status Prometheus: ambil `setting('prometheus_url')`; query `up` dan
`snmp_uptime`/`ifOperStatus` bila ada; timeout 3 detik; cache 15 detik; jika gagal
kembalikan `reachable:false` tanpa error 500.

## Format GeoJSON

`cables.route_geojson` = string GeoJSON `LineString` `[lng,lat]`.
Node menyimpan `lat/lng` terpisah. Frontend menampilkan lewat Leaflet.

## Seed demo

`bun src/seed.js` membuat admin (`SEED_ADMIN_USER`/`SEED_ADMIN_PASSWORD`, default
`admin`/`admin12345`) dan topologi contoh POP → ODC → ODP → 2 pelanggan + backbone.
