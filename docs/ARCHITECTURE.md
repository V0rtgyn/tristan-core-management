# Arsitektur — Alinea Core (Powered by Tristan)

## Stack

| Lapisan | Pilihan | Alasan |
|---|---|---|
| Runtime | **Bun** | Sama dengan stack Alinea; cepat, tanpa build step |
| Server | `Bun.serve` + router mini (`src/router.js`) | Tanpa framework, mudah diaudit |
| DB | **SQLite** (`bun:sqlite`, WAL) | Satu file, backup mudah, cukup untuk ribuan core |
| Auth | Cookie sesi HttpOnly + argon2id (`Bun.password`) | Tidak ada token di browser |
| Frontend | Vanilla ES modules + Leaflet | Tanpa bundler; CSP ketat `script-src 'self'` |
| Peta | Leaflet + tile OSM/Carto | Vendor lokal, tetap jalan saat offline (basemap gagal) |

## Struktur

```
server.js                  bootstrap, static, auth guard, error handling
src/
  db.js  schema.sql        koneksi + migrasi idempoten
  http.js                  json/error/validasi/csv
  auth.js  audit.js        sesi, role, audit log
  colors.js                TIA-598
  router.js                pattern matcher
  seed.js                  admin + data demo
  modules/
    auth/routes.js         login, logout, me, users
    system/routes.js       health, meta, settings, audit, search
    plant/
      index.js             gabungan route (sudah ada)
      inventory.js         nodes, cables, cores, ports, splitters
      connectivity.js      splices, patches, customers, trace, reports, export
    backbone/
      index.js             gabungan route (sudah ada)
      inventory.js         devices, circuits, prefixes, bgp peers
      monitoring.js        status Prometheus
public/
  index.html  assets/{app.css,app.js,api.js,ui.js,router.js,store.js}
  pages/*.js               satu modul per halaman
  vendor/leaflet/          vendor lokal
tests/                     bun test
```

## Peran

| Role | Hak |
|---|---|
| `viewer` | baca semua data |
| `field` | baca + update port/core/splice (pekerjaan lapangan) |
| `noc` | field + CRUD inventaris, pelanggan, splice, import |
| `admin` | semua + user, settings, hapus data |

Route menulis memakai `roles: ["admin","noc"]`; hapus `["admin"]`; kecuali disebut lain.

## Model data inti

```
nodes (POP/OLT/ODC/ODP/closure/ODF/tiang/manhole/building)
  └─ ports (ODF/ODP/PON)  ── patches ──  ports
devices (core router, distribution, OLT, switch)
cables (fiber_count, tube_count, fibers_per_tube, route GeoJSON)
  └─ cores (number 1..N, warna TIA-598, status)
        ├─ splices   (core end ↔ core end, di satu node/closure)
        ├─ ports     (terminasi core end di ODF/ODP)
        └─ splitters (input core end → N output → core/port)
customers ── port ODP
```

### Sisi core (`a` / `b`)

Sebuah core punya dua ujung:

- `side = 'a'` berada di `cables.from_node_id`
- `side = 'b'` berada di `cables.to_node_id`

Splice/terminasi selalu menyebut `(core_id, side)`. Aturan integritas:

- satu ujung core hanya boleh disambung **sekali** (unique index di `splices`);
- satu ujung core hanya boleh diterminasi **sekali** (port / splitter input / splitter output — divalidasi service);
- splice hanya boleh di node tempat kedua ujung berada;
- splitter input/output hanya boleh di node yang sama dengan ujung core.

### Trace

`GET /api/trace?customer_id=…` menelusuri **hulu** (pelanggan → OLT):

1. port pelanggan (ODP) → bila port punya `core_id`, lanjut ke core tersebut;
2. core → ujung seberang;
3. di ujung seberang: splice → core berikutnya; atau port → patch → port; atau
   splitter output → input splitter → core input;
4. berhenti di port `pon` (OLT) atau saat tidak ada sambungan.

Loss budget = Σ panjang kabel × redaman (0,35 dB/km) + splice (default 0,1 dB) +
konektor (0,3 dB/port) + splitter (3,5 dB per tahap 1:2) + margin.

## Konvensi backend

Setiap file route mengekspor array:

```js
export const xRoutes = [
  { method: "GET", path: "/api/x", roles: ["admin"], handler(ctx) { ... } },
];
```

`ctx = { req, url, params, body, user, ip }`. Handler mengembalikan objek (otomatis
di-JSON-kan) atau `Response`. Error memakai `throw bad()/notFound()/conflict()/forbidden()`
dari `src/http.js` — server mengubahnya menjadi `{error:{code,message,details}}`.

Validasi wajib memakai helper `reqStr/optStr/int/num/oneOf/parseJsonField` dan
`pagination(url)`. Semua mutasi memanggil `audit(ctx, action, entity, id, detail)`.

List endpoint selalu `{ items, total, limit, offset }`.

## Konvensi frontend

- Halaman: `public/pages/<nama>.js`, `export default async function render(el, params)`.
- Ambil data dengan `api.get/post/patch/del` dari `../assets/api.js`.
- Bangun DOM dengan `h()` dari `../assets/ui.js` (tanpa innerHTML untuk data user).
- Modal/konfirmasi/toast/table/pager memakai helper `ui.js`.
- Jangan menambah dependency eksternal/CDN (CSP).
- Nomor & tanggal: `fmtInt`, `fmtDate`, `fmtDT`, `rupiah`.

## Keamanan

- CSP ketat, `script-src 'self'`, tanpa inline script.
- Cookie `HttpOnly; SameSite=Lax`, `Secure` bila `COOKIE_SECURE=1`.
- Cek origin untuk POST/PATCH/DELETE.
- Rate limit login 8 percobaan/menit/IP.
- Semua query parameterized; tidak ada string SQL dari input.
- Audit log untuk setiap mutasi.
