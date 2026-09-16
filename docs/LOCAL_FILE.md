# Paket ZIP untuk Web Service NEO App

Nama: `employeeassetoperation-localfile.zip`, disimpan di root folder proyek ini. Ini adalah **source build bundle**, bukan Docker image yang sudah di-build dan bukan static-site-only bundle.

## Isi dan pembuatan ulang

Dockerfile, package.json dan pnpm-lock.yaml berada langsung pada root ZIP, tanpa folder pembungkus. Paket berisi source Web/Worker/Cron, aset UI, migration, test, script build dan dokumentasi. Tidak berisi `.git`, `node_modules`, `.env` aktual, private key, log atau ZIP lain. `.env.example` berisi placeholder saja dan tidak dimasukkan ke image Docker.

Pada Windows dengan PowerShell 7, Node.js dan pnpm tersedia:

```powershell
pwsh -NoProfile -File scripts/package-local.ps1
```

Script memeriksa source, menjalankan unit test, membuat ZIP dan membandingkan SHA-256 setiap file hasil dekompresi dengan source. Jika ZIP sebelumnya sudah ada, script berhenti; gunakan parameter `-Replace` untuk menyimpan ZIP lama sebagai backup bertimestamp dan membangun ulang. Script tidak menjalankan deployment atau menyalin credential lokal.

## Konfigurasi upload

Di dashboard pilih Web Service dengan source Local File, lalu unggah ZIP ini. Gunakan **Dockerfile build**, build context/root `.`, Dockerfile `Dockerfile`. Bila tidak ada deteksi otomatis, pilih Dockerfile secara eksplisit sesuai kontrol dashboard yang tersedia. Belum ada verifikasi upload/ingress pada environment NEO tujuan dalam pekerjaan packaging ini.

- Start command: default Dockerfile `node src/web.js` (boleh dibiarkan tanpa override).
- Port aplikasi / target ingress: `80`, upstream HTTP.
- Liveness: `GET /healthz`; readiness opsional `GET /health/ready`.
- Environment wajib: `DATABASE_URL`, `NATS_URL`, `API_TOKEN`, `CRON_SHARED_SECRET`.
- `API_TOKEN` dan `CRON_SHARED_SECRET`: masing-masing acak minimum 32 karakter, harus berbeda.
- `PORT=80`, `HOST=0.0.0.0` sudah default di image. Jika diisi dashboard, samakan nilainya.
- `QUEUE_NAMESPACE` harus sama dengan bootstrap dan Worker (default `operations`). Jangan samakan DB/namespace staging dengan production.

Isikan credential melalui dashboard, bukan dengan menaruh `.env` dalam ZIP. Akses build memerlukan registry image Node/Alpine dan registry dependency; dependency dipasang di dalam image menggunakan lockfile. Jangan memilih deployment Static Site karena aplikasi memerlukan backend Node.js.

## Dependensi sebelum Web dinyalakan

1. Siapkan PostgreSQL **16** dan Queue NATS dengan JetStream aktif/persistent storage.
2. Jalankan `node src/migrate.js` sekali dengan DATABASE_URL dan hak DDL. Web akan gagal startup jika schema belum ada.
3. Jalankan `node src/queue-setup.js` sekali dengan NATS_URL, namespace dan hak manajemen Queue.
4. Deploy Web. Jalankan Worker **sebagai service terpisah** dengan image/source yang sama dan command `node src/worker.js`. Tanpa Worker, job yang diterima Web tetap menunggu.
5. Setelah Web/Worker teruji, atur Cron jika diperlukan. ZIP tidak otomatis membuat DB, Queue, Worker, scheduler, domain ataupun TLS ingress.

Bootstrap bisa dijalankan pada runner yang mempunyai koneksi privat yang sama. Jika dashboard tidak menyediakan one-off command, siapkan runner terpisah; jangan mengubah Web menjadi gabungan migration/worker tanpa desain tambahan.

Detail variable, izin, quota Queue dan urutan deployment: [NEO_APP.md](NEO_APP.md). Verifikasi hash ZIP dan unit test tidak menggantikan build container, integration test atau smoke test pada NEO App. Docker tidak tersedia pada komputer saat paket pertama disiapkan; hasil container/live deployment belum diverifikasi.
