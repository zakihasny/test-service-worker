# Rencana deployment NEO App

Dokumen ini adalah konfigurasi aplikasi yang disiapkan, bukan bukti deployment berhasil. Belum ada perubahan pada layanan cloud. Ketersediaan menu, MCP, quota, ingress dan permission pada organisasi tujuan harus dicek ketika user meminta deploy. Jangan menganggap endpoint MCP Web juga mendukung Worker/Cron.

## Service dan command

| Komponen | Command / konfigurasi | Dependensi |
|---|---|---|
| NEO DB | PostgreSQL **16**, database baru khusus aplikasi | Storage persisten dan backup |
| NEO Queue | NATS dengan JetStream aktif dan file storage | Quota stream dan consumer |
| Migration (one-off) | `node src/migrate.js` | DB; akun dengan hak DDL |
| Queue bootstrap (one-off) | `node src/queue-setup.js` | Queue; hak membuat stream dan consumer |
| Web Service | `node src/web.js` | DB + Queue |
| Worker | `node src/worker.js` | DB + Queue; durable consumer sudah ada |
| Cron scan | `node src/cron.js license.scan` | Web; token Cron |
| Cron laporan | `node src/cron.js report.generate` | Web; token Cron |

Gunakan root repository ini sebagai build context, Dockerfile yang sama dan command override per role. Web dan Worker adalah proses **berbeda**; jangan menjalankannya dalam satu command background. Worker/Cron tidak perlu domain, port publik, atau HTTP healthcheck. Jika NEO Cron hanya mendukung HTTP trigger, gunakan endpoint POST di bawah, bukan proses yang berjalan selamanya.

## Variable per role

| Variable | Web | Worker | Cron | Keterangan |
|---|---|---|---|---|
| `DATABASE_URL` | Wajib | Wajib | Tidak | URL PostgreSQL milik aplikasi ini |
| `NATS_URL` | Wajib | Wajib | Tidak | URL internal queue atau endpoint TLS yang benar |
| `API_TOKEN` | Wajib | Tidak | Tidak | Acak, minimum 32 karakter; operator dashboard |
| `CRON_SHARED_SECRET` | Wajib | Tidak | Wajib | Acak, minimum 32; **harus berbeda** dari API token |
| `QUEUE_NAMESPACE` | Sama | Sama | Tidak | Default `operations`; bedakan staging/production |
| `PORT` | `80` | Tidak | Tidak | Harus cocok dengan target port ingress |
| `HOST` | `0.0.0.0` | Tidak | Tidak | Bukan localhost dalam container |
| `WEB_BASE_URL` | Tidak | Tidak | Wajib | Origin Web, tanpa path/kredensial; HTTPS untuk endpoint publik |
| `DB_POOL_MAX` | Opsional | Opsional | Tidak | Default 10 per proses |
| `WORKER_CONCURRENCY` | Tidak dipakai | Opsional | Tidak | Default 2; batasi sesuai resource dan DB pool |
| `JOB_MAX_ATTEMPTS` | Tidak dipakai | Opsional | Tidak | Default 5 business failures sebelum terminal |
| `OUTBOX_INTERVAL_MS` | Opsional | Tidak dipakai | Tidak | Default 1000 ms saat antrean outbox kosong/gagal |

Migration hanya perlu `DATABASE_URL`. Bootstrap hanya perlu `NATS_URL` dan `QUEUE_NAMESPACE`. CLI membaca `.env` hanya melalui script pnpm; container memakai environment dashboard. Jangan memasukkan `.env` ke Git/image. Placeholder `REPLACE_WITH_...` sengaja ditolak.

Contoh **format**, bukan credential nyata:

```text
DATABASE_URL=postgresql://USER:URL_ENCODED_PASSWORD@DB_HOST:5432/employee_operations
NATS_URL=nats://URL_ENCODED_TOKEN@QUEUE_INTERNAL_HOST:4222
```

Parser juga mendukung `nats://user:password@host:4222`, `tls://token@host:port`, IPv6, dan beberapa host dipisahkan koma. Credential harus URL-encoded; token pada bagian sebelum `@` bukan username tanpa password. Jangan mengganti `nats://` menjadi `tls://` kecuali endpoint memang melayani TLS. Jangan mematikan validasi sertifikat. Untuk DB publik gunakan konfigurasi TLS/CA terverifikasi yang disediakan layanan, misalnya `sslmode=verify-full`; untuk CA privat, siapkan trust chain sebelum deploy.

## Urutan deployment

1. Buat DB dan Queue baru dalam project/environment tujuan; jangan memakai DB aplikasi lama. Aktifkan backup DB dan storage persisten Queue.
2. Jalankan migration dengan akun DDL sekali. Migrator memeriksa PostgreSQL major 16, serialisasi advisory lock dan checksum migration.
3. Jalankan queue bootstrap dengan akun manajemen. Default dua stream @100 MiB, satu durable consumer; pastikan quota account mencukupi (minimal total quota 200 MiB plus overhead atau sesuaikan source bootstrap sebelum provision). Single replica default, **bukan HA**. Jangan menaikkan quota cloud tanpa persetujuan biaya.
4. Beri Web/Worker credential runtime dengan hak minimum. Web: DML jobs/outbox, read inventory/status, publish commands/dead + receive PubAck. Worker: DML inventory/jobs/outbox/events/reports, read durable consumer, pull/ACK dan publish quarantine/dead. Prefix JetStream API/ACK dan inbox harus diizinkan oleh operator Queue; uji hak-hak ini dengan akun runtime, bukan hanya admin.
5. Deploy Web dan Worker dari revision/image yang sama. Samakan namespace. Total DB pool = jumlah replica Web × pool + jumlah replica Worker × pool + kebutuhan migration/operasi.
6. Web: target port **80**, protocol upstream **HTTP**, liveness **GET /healthz**; readiness **GET /health/ready** jika didukung. Terminasikan TLS di ingress. Dockerfile memberi kemampuan bind port 80 pada user non-root; jika kebijakan platform menghapus capability, gunakan port non-privileged dan sesuaikan ingress—kode tidak dapat memaksa konfigurasi platform.
7. Verifikasi HTTPS/domain, `/healthz`, `/health/ready`, lalu buat satu site sintetis melalui dashboard dan pastikan job completed. Readiness saat ini mengecek konektivitas DB/NATS, **bukan** semua izin stream, consumer atau kesegaran Worker. Gunakan job smoke test untuk bukti end-to-end.
8. Baru aktifkan dua jadwal Cron setelah Worker sehat. Contoh jika scheduler memakai UTC: `0 1 * * *` (08:00 WIB) untuk scan; `15 1 * * *` (08:15 WIB) untuk laporan. Konfirmasi zona waktu scheduler; tanggal idempotensi aplikasi menggunakan UTC.

HTTP Cron alternatif:

```text
POST /api/cron/license.scan
Authorization: Bearer <CRON_SHARED_SECRET>
Content-Type: application/json
Body: {}
```

Endpoint laporan: `POST /api/cron/report.generate`. Opsional body `{"asOf":"2026-09-16"}` untuk tanggal eksplisit. Secret tidak boleh diletakkan dalam URL. Jika scheduler tidak mendukung header rahasia atau body POST, gunakan finite runner image; jangan membuka endpoint tanpa autentikasi.

## Sebelum production

Jalankan integration suite dan smoke test container, cek restart/redelivery, backup/restore, TLS ingress dan hak runtime. Tetapkan monitoring backlog/failed jobs, batas kapasitas, kebijakan retensi data pribadi, secret rotation dan kebutuhan RBAC. Jangan menyebut siap production hanya karena container berstatus Active.
