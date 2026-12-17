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

## Catatan

- App hanya listen di loopback; akses publik lewat cloudflared (tidak ada port terbuka).
- `COOKIE_SECURE=1` karena selalu HTTPS di edge Cloudflare.
- Seed admin hanya berjalan saat tabel `users` kosong; password awal ada di kredensial lokal.
- Prometheus harus reachable dari CT 166 (`172.72.4.204:9090`).
