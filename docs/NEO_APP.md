# Rencana deployment NEO App

Dokumen ini adalah konfigurasi aplikasi yang disiapkan, bukan bukti deployment berhasil. MCP dan form dashboard diperiksa pada 2026-09-16, tanpa deploy atau menyimpan perubahan service. Lihat [hasil pemeriksaan](NEO_COMPATIBILITY.md). Jangan menganggap endpoint MCP Web juga mendukung Worker/Cron.

Branch `redisdb` memerlukan endpoint Redis 7.2.x standalone yang dapat ditulis, dengan volume persisten, AOF, `appendfsync always`, dan `maxmemory-policy noeviction`. Gunakan Redis baru untuk branch ini dan namespace JetStream terpisah dari branch `main`.

## Service dan command

| Komponen | Command / konfigurasi | Dependensi |
|---|---|---|
| Storage | Redis standalone **7.2.x**, instance baru khusus aplikasi | AOF, volume persisten, backup |
| NEO Queue | NATS dengan JetStream aktif dan file storage | Quota stream dan consumer |
| Migration (one-off) | `node src/migrate.js` | Redis; izin menulis key schema |
| Queue bootstrap (one-off) | `node src/queue-setup.js` | Queue; hak membuat stream dan consumer |
| Web Service | Default image `node src/start.js`, `APP_ROLE=web` | DB + Queue |
| Worker | `node src/start.js`, `APP_ROLE=worker`; alternatif `node src/worker.js` | DB + Queue; durable consumer sudah ada |
| Cron scan | `node src/cron.js license.scan` | Web; token Cron |
| Cron laporan | `node src/cron.js report.generate` | Web; token Cron |

Gunakan root repository ini sebagai build context dan Dockerfile yang sama. Docker CMD dan `pnpm start` membaca `APP_ROLE` (hanya `web` atau `worker`). Command langsung `node src/web.js` / `node src/worker.js` tetap menetapkan role sendiri, mengabaikan `APP_ROLE`. Web dan Worker adalah proses **berbeda**; jangan menjalankannya dalam satu command background. Worker/Cron tidak perlu domain, port publik, atau HTTP healthcheck. Dashboard NEO Cron yang diperiksa menyediakan HTTP endpoint dan Service command; HTTP direkomendasikan karena tidak memerlukan executable tambahan di scheduler.

## Variable per role

| Variable | Web | Worker | Cron | Keterangan |
|---|---|---|---|---|
| `APP_ROLE` | `web` | `worker` | Tidak | Untuk default image / `pnpm start`; bukan untuk CLI Cron |
| `REDIS_URL` | Wajib | Wajib | Tidak | URL Redis milik aplikasi ini |
| `REDIS_KEY_PREFIX` | Sama | Sama | Tidak | Default `operations_redis` |
| `NATS_URL` | Wajib | Wajib | Tidak | URL internal queue atau endpoint TLS yang benar |
| `API_TOKEN` | Wajib | Tidak | Tidak | Acak, minimum 32 karakter; operator dashboard |
| `CRON_SHARED_SECRET` | Wajib | Tidak | Wajib | Acak, minimum 32; **harus berbeda** dari API token |
| `QUEUE_NAMESPACE` | Sama | Sama | Tidak | Default `operations_redis`. Bedakan staging/production |
| `PORT` | `80` | Tidak | Tidak | Harus cocok dengan target port ingress |
| `HOST` | `0.0.0.0` | Tidak | Tidak | Bukan localhost dalam container |
| `WEB_BASE_URL` | Hanya untuk Cron service-command | Tidak | Wajib untuk CLI | HTTP-mode Cron memakai field Endpoint URL, bukan variable ini |
| `WORKER_CONCURRENCY` | Tidak dipakai | Opsional | Tidak | Default 2; batasi sesuai kapasitas Redis dan Queue |
| `JOB_MAX_ATTEMPTS` | Tidak dipakai | Opsional | Tidak | Default 5 business failures sebelum terminal |
| `OUTBOX_INTERVAL_MS` | Opsional | Tidak dipakai | Tidak | Default 1000 ms saat antrean outbox kosong/gagal |
| `RUN_MIGRATIONS_ON_START` | Default `false` | Default `false` | Tidak | `true` pada initializer dengan izin menulis schema Redis |
| `QUEUE_AUTO_SETUP` | Default `false` | Default `false` | Tidak | `true` hanya pada initializer; butuh hak manajemen stream/consumer |

Migration standalone memerlukan `REDIS_URL` dan menerima `REDIS_KEY_PREFIX`. Bootstrap standalone hanya perlu `NATS_URL` dan `QUEUE_NAMESPACE`. CLI membaca `.env` hanya melalui script pnpm; container memakai environment dashboard. Jangan memasukkan `.env` ke Git/image. Placeholder `REPLACE_WITH_...` sengaja ditolak. Flag startup menerima tepat `true` / `false`, bukan `1`, `yes` atau nilai kosong.

Contoh **format**, bukan credential nyata:

```text
REDIS_URL=rediss://USER:URL_ENCODED_PASSWORD@REDIS_HOST:6379/0
NATS_URL=nats://URL_ENCODED_TOKEN@QUEUE_INTERNAL_HOST:4222
```

Gunakan `redis://` untuk koneksi privat yang tidak menggunakan TLS dan `rediss://` untuk koneksi dengan sertifikat terverifikasi. Path opsional memilih indeks numerik Redis dan default-nya adalah `0`. Gunakan endpoint yang dapat dijangkau oleh Web dan Worker. Masukkan URL dan token melalui konfigurasi secret platform.

Parser juga mendukung `nats://user:password@host:4222`, `tls://token@host:port`, IPv6, dan beberapa host dipisahkan koma. Credential harus URL-encoded; token pada bagian sebelum `@` bukan username tanpa password. Gunakan endpoint internal `nats://...:4222` yang disediakan resource untuk skenario ini. Jangan mengganti `nats://` menjadi `tls://` hanya karena situs Web menggunakan HTTPS. Validasi sertifikat tidak boleh dimatikan. Dukungan scheme `tls://` bukan bukti kompatibilitas dengan public gateway NEO yang meminta TLS-handshake-first/pin CA; mode khusus itu belum dikonfigurasi atau diuji oleh aplikasi ini.

## Urutan deployment

1. Siapkan instance Redis dan namespace Queue terpisah dalam environment tujuan. Aktifkan backup Redis dan storage persisten Queue.
2. Jalankan migration sekali. Migrator memeriksa Redis 7.2.x standalone dan menulis key schema `001` dengan checksum secara atomik.
3. Jalankan queue bootstrap dengan akun manajemen. Default dua stream @100 MiB, satu durable consumer; pastikan quota account mencukupi (minimal total quota 200 MiB plus overhead atau sesuaikan source bootstrap sebelum provision). Single replica default, **bukan HA**. Jangan menaikkan quota cloud tanpa persetujuan biaya.
4. Batasi akun Redis pada prefix aplikasi (contoh `~operations_redis:*`). Izin command yang digunakan mencakup `PING`, `INFO`, `SELECT` untuk database non-default, `EVAL`, `TYPE`, `TIME`, `EXISTS`, `HGET`, `HGETALL`, `HEXISTS`, `HMGET`, `HLEN`, `HSET`, `LPUSH`, `LRANGE`, `SADD`, `SREM`, `SCARD`, `ZADD`, `ZRANGE`, `ZRANGEBYLEX`, `ZRANGEBYSCORE`, `ZSCORE`, `ZCARD`, `ZLEXCOUNT`, `ZREM`, `MULTI`, dan `EXEC`. Beri Web izin publish commands/dead dan terima PubAck. Beri Worker izin baca durable consumer, pull/ACK, dan publish quarantine/dead. Uji credential runtime pada fixture.
5. Deploy Web dan Worker dari revision/image yang sama. Samakan prefix Redis dan namespace Queue. Setiap proses membuka satu koneksi Redis.
6. Web: target port **80**, protocol upstream **HTTP**, liveness **GET /healthz**; readiness **GET /health/ready** jika didukung. Terminasikan TLS di ingress. Dockerfile memberi kemampuan bind port 80 pada user non-root; jika kebijakan platform menghapus capability, gunakan port non-privileged dan sesuaikan ingress—kode tidak dapat memaksa konfigurasi platform.
7. Verifikasi HTTPS/domain, `/healthz`, `/health/ready`, lalu buat satu site sintetis melalui dashboard dan pastikan job completed. Readiness saat ini mengecek konektivitas DB/NATS, **bukan** semua izin stream, consumer atau kesegaran Worker. Gunakan job smoke test untuk bukti end-to-end.
8. Baru aktifkan dua jadwal Cron setelah Worker sehat. Contoh jika scheduler memakai UTC: `0 1 * * *` (08:00 WIB) untuk scan; `15 1 * * *` (08:15 WIB) untuk laporan. Konfirmasi zona waktu scheduler; tanggal idempotensi aplikasi menggunakan UTC.

HTTP Cron alternatif:

```text
POST /api/cron/license.scan
Authorization: Bearer <CRON_SHARED_SECRET>
(tanpa body)
```

Endpoint laporan: `POST /api/cron/report.generate`. POST kosong diterima, tanpa kewajiban Content-Type. Jika mengirim body, wajib objek JSON dan `Content-Type: application/json`, misalnya `{"asOf":"2026-09-16"}`. Body `{}` juga valid. Body kosong memakai tanggal UTC saat server menerima request; satu job per jenis/tanggal UTC. Jangan memakai interval pendek dengan ekspektasi job baru setiap panggilan. GET tidak menjalankan job. Secret tidak boleh diletakkan dalam URL. Jika scheduler tidak mendukung header rahasia, gunakan runner yang dapat menjaga secret; jangan membuka endpoint tanpa autentikasi.

## Langkah pada dashboard yang tersedia

### 1. Web `service-utama`

1. Source GitHub repository `https://github.com/zakihasny/test-service-worker`, branch/revision yang sudah memuat perubahan ini. **Perubahan lokal tidak otomatis tersedia di GitHub atau deployment.** Untuk build yang eksplisit pilih **Build file**, root `.`, Dockerfile `Dockerfile`; jangan mengandalkan deteksi framework. Image yang sama juga bisa dipakai Worker.
2. Isi `REDIS_URL` sebagai secret untuk endpoint Redis yang sudah disiapkan. Attach Queue `message` atau isi `NATS_URL` sesuai environment.
3. Set `APP_ROLE=web`, `PORT=80`, `HOST=0.0.0.0`, `NODE_ENV=production`, `REDIS_KEY_PREFIX=operations_redis`, dan `QUEUE_NAMESPACE=operations_redis`. Isi `API_TOKEN` dan `CRON_SHARED_SECRET` dengan dua secret berbeda, minimum 32 karakter. Default `OUTBOX_INTERVAL_MS` adalah 1000.
4. Jika tidak ada one-off/pre-deploy command, set `RUN_MIGRATIONS_ON_START=true` dan `QUEUE_AUTO_SETUP=true` pada satu initializer Web. Startup menginisialisasi Redis, memverifikasi schema, lalu menyiapkan dua stream dan durable consumer. Gunakan akun yang memiliki izin inisialisasi Redis dan manajemen Queue.
5. Tunggu log `startup_migration_completed`, `startup_queue_setup_completed`, `web_ready`. Bila gagal, startup berhenti; perbaiki penyebab, jangan menghapus schema/stream. Error `WRONGPASS` atau `NOAUTH` menunjukkan credential Redis perlu diperiksa.
6. Setelah berhasil, ubah kedua flag menjadi `false` dan gunakan hak runtime minimum sesuai model credential platform. Simpan/redeploy perubahan variable bila diwajibkan dashboard. Untuk upgrade migration berikutnya, jalankan one-off atau aktifkan kembali flag migration secara sadar.
7. Target ingress tetap HTTP port 80, healthcheck `/healthz`. Cek `/health/ready`, lalu uji job setelah Worker tersedia. Kode tidak mengubah domain/TLS/target port NEO secara otomatis.

### 2. Worker

1. **Add service → Worker**, source GitHub/revision atau image yang sama dengan Web. Isikan **Start command** `node src/start.js` dan `APP_ROLE=worker`; alternatif command eksplisit `node src/worker.js`.
2. Pilih Queue binding `message`. Isi `REDIS_URL` dan pastikan `NATS_URL` tersedia di runtime Worker.
3. Set prefix Redis dan namespace Queue yang sama dengan Web. Default `WORKER_CONCURRENCY=2` dan `JOB_MAX_ATTEMPTS=5`. Atur `RUN_MIGRATIONS_ON_START=false` dan `QUEUE_AUTO_SETUP=false` setelah inisialisasi.
4. Isi Concurrency dashboard sesuai kebutuhan, tetapi tetap set `WORKER_CONCURRENCY` secara eksplisit: belum ada bukti field dashboard otomatis dipetakan ke variable aplikasi. Perhitungkan total replica × concurrency dan kapasitas Redis.
5. Jalankan setelah schema/stream/consumer siap. Verifikasi `worker_ready` dan sebuah job sintetis berubah dari queued ke completed. Active saja belum membuktikan pemrosesan berjalan.

### 3. NEO Cron

Buat dua Cron melalui **Add service → NEO Cron**, setelah Web dan Worker sehat:

| Field | Scan lisensi | Laporan inventaris |
|---|---|---|
| Run mode | HTTP endpoint | HTTP endpoint |
| Endpoint URL | `https://<domain-web>/api/cron/license.scan` | `https://<domain-web>/api/cron/report.generate` |
| Method | POST | POST |
| Request header | `Authorization: Bearer <CRON_SHARED_SECRET>` | Sama |
| Timezone | Asia/Jakarta | Asia/Jakarta |
| Schedule (cron) | `0 8 * * *` | `15 8 * * *` |
| Concurrency | Forbid | Forbid |
| Timeout (seconds) | 30 | 30 |

Gunakan Schedule, jangan mengaktifkan Run every bersamaan. Tidak perlu body; form yang diperiksa memang tidak punya kolom body. Jadwal Asia/Jakarta tidak mengubah perhitungan tanggal UTC aplikasi. Respons 202 berarti job diterima, bukan pekerjaan Worker sudah selesai. Pastikan akses/log konfigurasi header dibatasi; jangan menaruh secret pada URL atau command.

Alternatif **Service command**: pilih Web `service-utama`, command `node src/cron.js license.scan` atau `node src/cron.js report.generate`. CLI ini memerlukan `WEB_BASE_URL` (origin Web yang dapat dijangkau runner) dan `CRON_SHARED_SECRET` pada environment container yang dipilih. Form mengatakan command berjalan di container service terpilih; pewarisan environment dan perilaku runner masih perlu uji live. Jangan menggunakan `pnpm start` sebagai Cron karena itu proses yang terus berjalan.

## Catatan MCP

Tool Web yang tersedia menerima `repoUrl`, `branch`, `buildType`, `contextDir`, `command`, `port`, `env`, `project` dan `environment`, antara lain. Untuk repo ini gunakan `buildType=dockerfile`, `contextDir=.`, `command=["node","src/start.js"]`, port 80 dan variable Web di atas. Tidak ditemukan tool khusus Worker, Cron, resource binding atau one-off bootstrap dalam koneksi MCP yang diperiksa. Gunakan dashboard untuk bagian itu; jangan memanggil deploy_web_service dengan asumsi menghasilkan Worker.

## Sebelum production

Jalankan integration suite dan smoke test container, cek restart/redelivery, backup/restore, TLS ingress dan hak runtime. Tetapkan monitoring backlog/failed jobs, batas kapasitas, kebijakan retensi data pribadi, secret rotation dan kebutuhan RBAC. Jangan menyebut siap production hanya karena container berstatus Active.
