# Spesifikasi Produk — Alinea Core (Powered by Tristan)

Sistem operasi jaringan untuk ISP: mengelola **core/helai fiber optic** sampai level
splice dan port, sekaligus inventaris **backbone** (perangkat, sirkuit, prefix, BGP),
dengan peta, trace jalur, kapasitas, dan audit.

## Masalah

ISP FTTH skala kecil–menengah biasanya mendokumentasikan core fiber di spreadsheet,
Google My Maps, dan grup WhatsApp. Akibatnya:

- core terpakai tidak diketahui → instalasi baru menebak-nebak;
- splice tidak tercatat → gangguan sulit dilacak;
- kapasitas ODP/ODC tidak terlihat → sales menjanjikan area yang sudah penuh;
- data pelanggan, port ODP, dan perangkat tidak terhubung;
- saat kabel putus, tidak tahu pelanggan mana yang terdampak.

## Persona

| Persona | Kebutuhan utama |
|---|---|
| **NOC** | trace jalur, dampak gangguan, status backbone, kapasitas |
| **Teknisi lapangan** | cari ODP/closure, catat splice & port, lihat foto/koordinat |
| **Admin/owner** | laporan kapasitas, audit perubahan, kelola user |
| **Sales/survey** | cek ketersediaan port/core sebelum menjual |

## Lingkup MVP

1. **Inventaris topologi** — POP, ODC, ODP, closure, ODF, tiang/manhole, bangunan.
2. **Kabel & core** — jumlah core, tube, warna TIA-598, rute peta, status per core.
3. **Splice & patch** — sambungan core di closure, patch cord di ODF; validasi anti-dobel.
4. **Splitter** — input/output, relasi ke core dan port ODP.
5. **Pelanggan** — terhubung ke port ODP, paket, ONT, status.
6. **Trace** — dari pelanggan sampai PON OLT, dengan loss budget dan peringatan.
7. **Peta** — node + kabel + pelanggan, filter layer, klik detail.
8. **Kapasitas & dampak** — utilisasi core per kabel, port per ODP, daftar pelanggan
   terdampak bila kabel/core/node bermasalah.
9. **Backbone** — perangkat, sirkuit, prefix, BGP peer + status Prometheus.
10. **Auth & audit** — 4 role, audit log semua mutasi.

## Non-goals (fase berikut)

- Billing/invoice dan RADIUS (tetap di RLRadius).
- Provisioning ONU/OLT (GenieACS/SmartOLT) — disiapkan sebagai integrasi.
- Pemetaan duct/subduct 3D atau OTDR.
- Aplikasi mobile native.

## User story & kriteria terima

| # | Story | Kriteria |
|---|---|---|
| 1 | Sebagai NOC, saya ingin melihat jalur dari pelanggan ke OLT | Trace menampilkan setiap hop (port, core, splice, splitter, patch) + total loss; jalur demo CUST-001 berakhir di `gpon-0/1/1` |
| 2 | Sebagai teknisi, saya ingin mencatat splice | Splice ditolak bila ujung core sudah dipakai, beda node, atau core sama; loss tersimpan |
| 3 | Sebagai admin, saya ingin tahu kapasitas | Laporan menampilkan core terpakai/spare per kabel dan port per ODP, urut paling penuh |
| 4 | Sebagai NOC, saya ingin dampak gangguan | Memilih kabel/core/node menampilkan pelanggan terdampak |
| 5 | Sebagai sales, saya ingin cek ketersediaan | Detail ODP menampilkan port kosong dan core ke arah ODC |
| 6 | Sebagai owner, saya ingin audit | Setiap create/update/delete tercatat dengan user & waktu |
| 7 | Sebagai NOC, saya ingin peta | Peta menampilkan POP/ODC/ODP/closure + rute kabel + pelanggan, filter per layer |
| 8 | Sebagai admin, saya ingin status backbone | Halaman backbone menampilkan device/sirkuit/BGP dan status Prometheus (atau "belum dikonfigurasi") |

## Aturan bisnis

- Satu ujung core hanya boleh punya **satu** sambungan (splice/port/splitter).
- Splice hanya di node tempat kedua ujung berada.
- Port pelanggan harus `kind='odp'`; satu port satu pelanggan aktif.
- Kode entitas unik dan tidak boleh diubah sembarangan (dipakai di lapangan).
- Hapus entitas yang masih dipakai → 409 dengan penjelasan.
- Semua nominal dB memakai 2 desimal; panjang kabel meter.

## Metrik keberhasilan

- 100% core pada jaringan baru tercatat sebelum layanan aktif.
- Waktu trace gangguan < 30 detik (vs. menebak dari spreadsheet).
- Tidak ada splice ganda pada ujung yang sama.
- Laporan kapasitas tersedia tanpa kunjungan lapangan.
