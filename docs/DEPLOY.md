# Deployment — Alinea Core (core.alineanetwork.id)

## Ringkasan

| Item | Nilai |
|---|---|
| Proxmox | `vps4-sma` (10.0.32.36) |
| CT | **166** · hostname `core` · unprivileged · nesting=1 · onboot=1 |
| OS | Debian 13 (trixie) |
| IP | `172.72.4.223/24`, gw `172.72.4.1`, bridge `Intranet` |
| Resource | 2 vCPU · 2048 MB RAM · 512 MB swap · 8 GB `local-lvm` |
| Runtime | Bun **1.4.5** (`/usr/local/bin/bun`) |
| App | `/opt/tristan-core`, user `tristan` |
| Service | `tristan-core.service` (systemd, enabled) |
| Listen | `127.0.0.1:8787` |
| Tunnel | Cloudflare `tristan-core` (`c6b517f4-4152-4688-a73a-f96adfa4f0ae`) |
| Domain | `https://core.alineanetwork.id` (CNAME proxied ke `<tunnel>.cfargotunnel.com`) |
| DB | `/opt/tristan-core/data/app.db` (SQLite WAL) |
| Prometheus | `http://172.72.4.204:9090` (dipakai halaman Backbone) |

Kredensial CT: `/root/tristan-core.ct-credentials` (lokal, 600).
Kredensial app + session secret: `/root/tristan-core.app-credentials` (lokal, 600).
Token tunnel: `/root/tristan-core-tunnel.json` (lokal, 600).

## Unit systemd

```ini
[Unit]
Description=Tristan Core Management
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/opt/tristan-core
EnvironmentFile=-/opt/tristan-core/.env
ExecStart=/usr/local/bin/bun server.js
User=tristan
Group=tristan
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/opt/tristan-core/data
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

## Update aplikasi

Dari mesin ini (repo di `/root/tristan-core-management`):

```bash
cd /root/tristan-core-management
tar -czf /tmp/tcm-app.tgz --exclude=.git --exclude=node_modules --exclude=data --exclude=tests .
scp -i /root/.ssh/id_ed25519_pve /tmp/tcm-app.tgz root@10.0.32.36:/tmp/
ssh -i /root/.ssh/id_ed25519_pve root@10.0.32.36 '
  pct push 166 /tmp/tcm-app.tgz /tmp/tcm-app.tgz &&
  pct exec 166 -- bash -lc "tar -xzf /tmp/tcm-app.tgz -C /opt/tristan-core && \
    rm /tmp/tcm-app.tgz && chown -R tristan:tristan /opt/tristan-core && \
    systemctl restart tristan-core"
'
```

Jangan menimpa `.env` atau `data/` (keduanya dikecualikan dari arsip).

## Backup

```bash
ssh -i /root/.ssh/id_ed25519_pve root@10.0.32.36 '
  pct exec 166 -- bash -lc "runuser -u tristan -- sqlite3 /opt/tristan-core/data/app.db \".backup /tmp/app.db\" && gzip -c /tmp/app.db" \
  > /root/backup-tristan-core-$(date +%F).db.gz
'
```

## Operasional

```bash
# status & log
ssh -i /root/.ssh/id_ed25519_pve root@10.0.32.36 'pct exec 166 -- systemctl status tristan-core --no-pager'
ssh -i /root/.ssh/id_ed25519_pve root@10.0.32.36 'pct exec 166 -- journalctl -u tristan-core -n 100 --no-pager'
# tunnel
ssh -i /root/.ssh/id_ed25519_pve root@10.0.32.36 'pct exec 166 -- systemctl status cloudflared --no-pager'
```

## Basemap peta (PMTiles + MapTiler)

Peta memakai dua sumber:

1. **PMTiles self-host** (default, "Gelap") — berkas `data/map/indonesia.pmtiles`
   di CT 166, disajikan aplikasi lewat `/api/map/basemap.pmtiles` dengan HTTP
   Range. `scripts/deploy.sh` otomatis mengunggah berkas bila ukurannya berbeda
   dari yang ada di server.
2. **MapTiler** (opsional, "Satelit"/"Jalan") — cukup isi kunci di
   **Pengaturan → Peta dasar**. Batasi kunci ke domain `core.alineanetwork.id`
   pada dashboard MapTiler. Tanpa kunci, tombol layer tersebut tidak muncul.

Semua tile MapTiler lewat **proxy cache** aplikasi (`/api/map/tiles/...`):

- Kunci hanya ada di server; browser tidak pernah menerimanya.
- Tile disimpan di `data/map/tiles/<provider>/<z>/<x>/<y>.<ext>` dan dipakai
  ulang oleh semua pengguna. Satu tile = satu permintaan ke MapTiler.
- `Referer` pengguna diteruskan ke MapTiler agar pembatasan domain bekerja.
  Untuk akses non-browser (uji curl) set `map_public_url` di tabel settings.
- Kosongkan cache bila ingin menarik ulang citra:
  `pct exec 166 -- rm -rf /opt/tristan-core/data/map/tiles`.
- Lokasi cache bisa dipindah lewat setting `map_tiles_cache`; sumber upstream
  lewat `map_maptiler_base` (default `https://api.maptiler.com`).

Membuat ulang berkas PMTiles (di mesin dengan internet baik):

```bash
# sekali saja: unduh CLI go-pmtiles
curl -sL -o pmtiles.tar.gz https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Linux_x86_64.tar.gz
tar -xzf pmtiles.tar.gz

# ambil wilayah Indonesia (bbox lon/lat) sampai zoom 13, ±416 MB
./pmtiles extract https://build.protomaps.com/20251215.pmtiles \
  data/map/indonesia.pmtiles --bbox=94,-11.5,141.5,6.5 --maxzoom=13
```

Catatan:

- Berkas .pmtiles **tidak** masuk git (`.gitignore: data/map/`), tetapi ikut
  diunggah oleh `deploy.sh`.
- Aplikasi memasang CSP `img-src`/`connect-src` untuk `api.maptiler.com`; ganti
  domain itu di `server.js` bila memakai penyedia tile lain.
- Klien PMTiles/Protomaps di-vendor di `public/vendor/` (tanpa CDN), sehingga
  peta tetap tampil meski internet keluar terputus.

## Integrasi RLRadius

Kredensial **tidak** disimpan di `.env` produksi, melainkan di tabel `settings`
SQLite (`rlradius_base`, `rlradius_api_key`, `rlradius_secret_key`). Isi lewat
**Pengaturan → Integrasi** sebagai admin:

1. Basis: `https://alineanetwork.rlradius.app`
2. API key dan secret key dari portal RLRadius (menu integrasi/API).
3. Simpan, lalu uji di **Pelanggan → Sinkron RLRadius** dengan satu nomor.

Endpoint yang dipakai aplikasi (HMAC-SHA256, signature per request):
`POST /rest/v1/client/login`, `GET /rest/v1/client/dashboard`,
`GET /rest/v1/client/layanan/:nomor`.

Catatan operasional:

- Browser tidak pernah menerima API/secret key; GET `/api/settings` hanya
  mengembalikan flag `rlradius_api_key_set` / `rlradius_secret_key_set`.
- Audit log mencatat setiap sinkronisasi (`action=sync`, `entity=customers`)
  beserta ringkasan jumlah.
- Sinkronisasi tidak mengubah port ODP, ONT, atau catatan lokal.
- Batas 150 nomor per proses (portal RLRadius hanya menyediakan login per nomor).
- Backup `data/app.db` sudah mencakup kredensial; jaga kerahasiaan berkas backup.

## Catatan

- App hanya listen di loopback; akses publik lewat cloudflared (tidak ada port terbuka).
- `COOKIE_SECURE=1` karena selalu HTTPS di edge Cloudflare.
- Seed admin hanya berjalan saat tabel `users` kosong; password awal ada di kredensial lokal.
- Prometheus harus reachable dari CT 166 (`172.72.4.204:9090`).
