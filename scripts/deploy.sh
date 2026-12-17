#!/usr/bin/env bash
# Deploy Tristan Core Management ke CT 166 (core.alineanetwork.id).
# Menyalin kode aplikasi (tanpa .env dan data/) lalu me-restart service.
#
# Pemakaian:
#   ./scripts/deploy.sh            # deploy
#   ./scripts/deploy.sh --restart  # restart saja tanpa menyalin kode
#
# Prasyarat: SSH key /root/.ssh/id_ed25519_pve dan akses root ke Proxmox.
set -euo pipefail

PVE_HOST="${PVE_HOST:-root@10.0.32.36}"
PVE_KEY="${PVE_KEY:-/root/.ssh/id_ed25519_pve}"
VMID="${VMID:-166}"
REMOTE_APP="/opt/tristan-core"
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

run_pve() { ssh -i "$PVE_KEY" -o BatchMode=yes "$PVE_HOST" "$@"; }

if [[ "${1:-}" == "--restart" ]]; then
  run_pve "pct exec $VMID -- systemctl restart tristan-core"
  echo "service di-restart"
  exit 0
fi

echo "→ membungkus aplikasi"
tar -czf /tmp/tcm-app.tgz -C "$ROOT_DIR" \
  --exclude=.git --exclude=node_modules --exclude=data --exclude=tests .

echo "→ menyalin ke Proxmox"
scp -i "$PVE_KEY" -o BatchMode=yes /tmp/tcm-app.tgz "$PVE_HOST:/tmp/tcm-app.tgz" >/dev/null

echo "→ memasang di CT $VMID"
run_pve "pct push $VMID /tmp/tcm-app.tgz /tmp/tcm-app.tgz && \
  pct exec $VMID -- bash -lc 'tar -xzf /tmp/tcm-app.tgz -C $REMOTE_APP && \
    rm -f /tmp/tcm-app.tgz && chown -R tristan:tristan $REMOTE_APP && \
    chmod 600 $REMOTE_APP/.env 2>/dev/null; systemctl restart tristan-core' && \
  rm -f /tmp/tcm-app.tgz"

echo "→ memeriksa basemap peta"
MAP_SRC="${MAP_PMTILES_SRC:-$ROOT_DIR/data/map/indonesia.pmtiles}"
MAP_DEST="$REMOTE_APP/data/map/indonesia.pmtiles"
if [[ -f "$MAP_SRC" ]]; then
  LOCAL_SIZE=$(stat -c %s "$MAP_SRC")
  REMOTE_SIZE=$(run_pve "pct exec $VMID -- stat -c %s $MAP_DEST 2>/dev/null || echo 0" | tr -d '[:space:]')
  if [[ "$LOCAL_SIZE" != "$REMOTE_SIZE" ]]; then
    echo "  mengunggah $(numfmt --to=iec "$LOCAL_SIZE") ke CT $VMID (sekali saja)"
    scp -i "$PVE_KEY" -o BatchMode=yes "$MAP_SRC" "$PVE_HOST:/tmp/tcm-map.pmtiles" >/dev/null
    run_pve "pct exec $VMID -- mkdir -p $(dirname "$MAP_DEST") && \
      pct push $VMID /tmp/tcm-map.pmtiles $MAP_DEST && \
      pct exec $VMID -- bash -lc 'chown tristan:tristan $MAP_DEST' && \
      rm -f /tmp/tcm-map.pmtiles"
  else
    echo "  basemap di server sudah sama, dilewati"
  fi
else
  echo "  tidak ada berkas lokal $MAP_SRC, dilewati"
fi

echo "→ memeriksa health"
sleep 2
run_pve "pct exec $VMID -- curl -fsS http://127.0.0.1:8787/api/health"
echo
echo "selesai — https://core.alineanetwork.id"
