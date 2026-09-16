# Employee - Asset Operations

Aplikasi independen untuk operasi pegawai dan aset di NEO App: Web, Worker, PostgreSQL 16, NATS JetStream dan Cron. Tidak menggunakan source, konfigurasi rahasia, database, atau runtime dari `FE-neo-app` maupun `web-with-db`.

## Fitur baseline

- Dashboard ringkasan; form tambah site, pegawai, device dan lisensi.
- Pemrosesan asinkron: permintaan mengembalikan job ID; perubahan inventaris dilakukan Worker.
- Job history, detail hasil/error dan retry job gagal.
- Scan lisensi kedaluwarsa/mendekati kedaluwarsa; laporan jumlah inventaris disimpan sebagai JSON.
- Autentikasi operator dengan API token; token Cron terpisah. Ini MVP satu organisasi/operator, bukan sistem SSO/RBAC.
- Migrasi eksplisit atau startup opt-in, transactional outbox, ACK setelah commit, bounded business retry, dead-letter stream.

```text
Browser ──HTTPS──> Web/API ──transaksi──> NEO DB: jobs + outbox
                    │                         ▲
                    └─outbox publisher─> NEO Queue ─> Worker
                                             │           │
                                             └── ACK <───┴─ commit inventaris/hasil ke DB
NEO Cron ──POST terautentikasi──> Web/API
Browser <── status/hasil dari DB melalui Web/API
```

Web membutuhkan DB dan Queue; Worker membutuhkan keduanya; Cron hanya membutuhkan Web. Satu image memakai `node src/start.js`: `APP_ROLE=web` (default) atau `APP_ROLE=worker`. Command langsung per role tetap didukung. Worker tidak menyediakan situs atau HTTP listener.

Penyesuaian dashboard NEO App (2026-09-16): tersedia startup migration/Queue bootstrap **opt-in**, serta endpoint Cron yang menerima POST kosong dengan header Bearer. Lihat [konfigurasi per role](docs/NEO_APP.md) dan [hasil pemeriksaan MCP/browser](docs/NEO_COMPATIBILITY.md). Kode tidak mengganti credential binding atau mengatur TLS ingress secara otomatis.

## Menjalankan lokal

Prasyarat: Docker dengan Compose v2; atau Node.js 22+, pnpm 11.19.0, PostgreSQL 16 dan NATS dengan JetStream. Container lokal adalah konfigurasi development, bukan cluster HA.

1. Salin `.env.example` menjadi `.env`. Ganti semua placeholder dengan secret acak yang berbeda. Untuk Compose gunakan secret URL-safe. Untuk perintah Node langsung, isikan juga credential yang sama pada `DATABASE_URL` dan `NATS_URL` (tidak ada ekspansi variabel dalam `.env`).
2. Jalankan berurutan:

```sh
docker compose up -d db queue
docker compose build web
docker compose run --rm migrate
docker compose run --rm queue-setup
docker compose up -d web worker
```

3. Buka `http://127.0.0.1:8080`; masukkan `API_TOKEN`. Buat site terlebih dahulu, tunggu job completed, kemudian pegawai/device. Lisensi dapat tanpa site. Tidak ada seed otomatis.
4. Jalankan job terjadwal secara manual untuk pengujian:

```sh
docker compose run --rm cron
docker compose run --rm cron node src/cron.js report.generate
```

Compose tidak menjadwalkan Cron otomatis. Kedua command di atas selesai setelah Web menerima job, bukan setelah Worker menyelesaikannya. `docker compose stop` menghentikan layanan tanpa menghapus volume.

Tanpa container aplikasi: `pnpm install --frozen-lockfile`, `pnpm migrate`, `pnpm queue:setup`, lalu `pnpm start` dan `pnpm worker` pada terminal terpisah. `pnpm cron license.scan` atau `pnpm cron report.generate` untuk pemicu finite. Semua memakai `.env` lokal. `PORT=8080` menghindari kebutuhan privileged port pada host.

## Pengujian

```sh
pnpm check
pnpm test
pnpm test:integration
```

Integration secara default SKIP. Baca [panduan testing](docs/TESTING.md) untuk environment terisolasi; jangan gunakan DB aplikasi nyata. `pnpm build` memvalidasi sintaks dan aset; frontend berupa HTML/CSS/JS statis, tidak ada bundling. Web/Worker tetap membutuhkan runtime Node dan dependency, bukan sekadar upload folder public sebagai pengganti backend.

## Dokumen

- [Kontrak proyek / skills.md](skills.md)
- [Konfigurasi NEO App](docs/NEO_APP.md)
- [Kesesuaian MCP dan dashboard NEO](docs/NEO_COMPATIBILITY.md)
- [ZIP Local File untuk Web Service](docs/LOCAL_FILE.md)
- [Operasional dan batasan](docs/OPERATIONS.md)
- [Checkpoint untuk melanjutkan](docs/RESUME.md)
- [Catatan development](docs/DEVELOPMENT_LOG.md)

Repository GitHub tujuan: [zakihasny/test-service-worker](https://github.com/zakihasny/test-service-worker), branch `main`. Versi ini memuat penyesuaian NEO di atas baseline `375829e`, dikemas dalam pengiriman source yang diminta user. Riwayat commit dan kecocokan HEAD lokal/remote adalah bukti pengiriman; lihat checkpoint untuk hasil pemeriksaan. ZIP lokal, node_modules dan credential tidak masuk Git. Tidak ada perintah redeploy NEO App dalam proses push ini; jika platform sudah memasang auto-deploy, push dapat memicu workflow tersebut. Hasil verifikasi aktual bukan diasumsikan dari tersedianya Dockerfile.
