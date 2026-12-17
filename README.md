# Alinea Core

**Alinea Core** — sistem manajemen core fiber optic & backbone untuk ISP, dipersembahkan oleh **Tristan** (Alinea Network).

Sistem pengelolaan **core fiber optic** dan **backbone** untuk ISP. Mencatat topologi
sampai level helai/core, splice, port ODP, dan pelanggan — lalu menelusuri jalur dari
rumah pelanggan sampai port PON OLT lengkap dengan loss budget.

Dibangun dengan **Bun + SQLite + Leaflet**, tanpa framework dan tanpa CDN.

## Fitur

- **Topologi**: POP, OLT, ODC, ODP, closure, ODF, tiang/manhole, bangunan.
- **Kabel & core**: jumlah core/tube, warna TIA-598, rute GeoJSON, status per core.
- **Splice & patch**: validasi ujung core, tray/slot, loss terukur, anti sambungan ganda.
- **Splitter**: rasio 1:2–1:64, input/output terhubung ke core atau port.
- **Pelanggan**: terhubung ke port ODP, paket, ONT, status layanan.
- **Trace core**: hop-by-hop + total redaman + peringatan jalur.
- **Peta**: node, kabel, pelanggan; filter layer; panel detail.
- **Laporan**: utilisasi core/port, pelanggan terdampak gangguan, export CSV.
- **Backbone**: perangkat, sirkuit, prefix, BGP peer, status Prometheus.
- **Keamanan**: 4 role, sesi cookie HttpOnly, audit log semua mutasi.

## Mulai

```bash
bun install          # tidak ada dependency runtime, hanya menyiapkan lockfile
cp .env.example .env # isi SESSION_SECRET
bun src/seed.js      # admin + data demo
bun server.js        # http://127.0.0.1:8787
```

Login demo: `admin` / `admin12345` (ubah lewat `SEED_ADMIN_PASSWORD` atau halaman Pengaturan).

## Peran

| Role | Akses |
|---|---|
| `viewer` | lihat semua |
| `field` | lihat + update splice/port/core |
| `noc` | CRUD inventaris, pelanggan, laporan |
| `admin` | semua + user, settings, hapus |

## Struktur

```
server.js              server + auth + static
src/                   backend (db, auth, modul plant & backbone)
public/                SPA (assets + pages)
docs/                  SPEC, ARCHITECTURE, API
tests/                 bun test
data/                  SQLite (gitignored)
```

Dokumentasi: [Spesifikasi](docs/SPEC.md) · [Arsitektur](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Deployment](docs/DEPLOY.md).

## Uji

```bash
bun test              # 56 tes: inventaris, konektivitas, laporan, backbone, smoke
```

## Endpoint penting

```
POST /api/auth/login
GET  /api/nodes            GET /api/cables         GET /api/cores
GET  /api/splices          GET /api/ports          GET /api/splitters
GET  /api/customers        GET /api/trace?customer_id=1
GET  /api/reports/summary  GET /api/reports/capacity
GET  /api/backbone/status  GET /api/search?q=ODP
```

## Deploy

Produksi berjalan di CT 166 Proxmox (`vps4-sma`) dengan domain
**https://core.alineanetwork.id** lewat Cloudflare Tunnel. Detail lengkap,
termasuk perintah update dan backup, ada di [docs/DEPLOY.md](docs/DEPLOY.md).

Untuk server sendiri:

```ini
# /etc/systemd/system/tristan-core.service
[Unit]
Description=Tristan Core Management
After=network.target

[Service]
WorkingDirectory=/opt/tristan-core
EnvironmentFile=/opt/tristan-core/.env
ExecStart=/usr/local/bin/bun server.js
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

Taruh di belakang reverse proxy (Nginx/Cloudflare Tunnel) dengan HTTPS, lalu set
`COOKIE_SECURE=1`. Backup cukup menyalin `data/app.db` (hentikan service atau pakai
`sqlite3 .backup`).

## Integrasi

- **Prometheus** — isi `prometheus_url` di Pengaturan untuk status backbone.
- **RLRadius** — sinkron pelanggan dua arah baca: tarik nama, alamat, paket,
  status, koordinat, dan tanggal pasang dari portal RLRadius, lalu tautkan ke
  pelanggan lokal lewat `rlradius_id` / nomor HP. Atur URL, API key, dan secret
  key di **Pengaturan → Integrasi**, lalu pakai **Pelanggan → Sinkron RLRadius**
  (pratinjau dulu, baru simpan). Port ODP, ONT, dan catatan lokal tidak diubah.
- **Peta dasar** — PMTiles self-host (`data/map/indonesia.pmtiles`, disajikan
  aplikasi dengan HTTP Range) untuk layer gelap tanpa kuota, plus MapTiler
  (opsional) untuk layer satelit/jalan. Atur di **Pengaturan → Peta dasar**.
  Tile MapTiler diproksi dan di-cache di server, jadi kunci tidak sampai ke
  browser dan kuota hemat. Tombol **layar penuh** di peta membesar ke seluruh
  layar (fallback pseudo-fullscreen untuk browser yang memblokir Fullscreen API).
- **GenieACS** — belum diaktifkan; lihat `GENIEACS_URL` di `.env.example`.

## Lisensi

Internal — Tristan / Alinea Network.
