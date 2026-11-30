# Pemeriksaan kompatibilitas NEO App — 2026-09-16

Catatan historis untuk branch `main` berbasis PostgreSQL. Gunakan [konfigurasi Redis 7.2](NEO_APP.md) untuk branch `redisdb`.

Scope: menyesuaikan source lokal berdasarkan MCP dan dashboard. Perbedaan identitas MCP/browser bukan blocker sesuai instruksi user. Kemampuan MCP dan konfigurasi project pada browser dicatat terpisah; resource lintas identitas tidak diasumsikan sama. Tidak ada commit, push, deploy, submit pembuatan resource, perubahan credential atau binding pada sesi ini.

## Bukti yang tersedia

| Area | Hasil inspeksi | Dampak aplikasi |
|---|---|---|
| MCP | Tool list_projects, list_sites, deployment_status, deploy_web_service, deploy_static_site tersedia; panggilan list berhasil | Jangan mengasumsikan MCP menyediakan Worker/Cron/one-off/resource binding |
| MCP Web | Parameter env, command, port (default 80), buildType (default Railpack; Dockerfile tersedia), contextDir, repoUrl, branch, environment | Gunakan Dockerfile secara eksplisit, command default dispatcher, env sesuai role |
| Browser codex-test | Web service-utama, DB database dan Queue message tersedia pada production | Target observasi dashboard, bukan resource yang diasumsikan dapat diakses MCP |
| Managed resources | DB/Queue connection string diinjeksi sebagai environment; Connected services menunjukkan binding Web | Gunakan DATABASE_URL/NATS_URL; jangan hardcode credential/host/nama DB |
| Web Build file | Root directory, Dockerfile path; compute berisi variable PORT=80 dan NODE_ENV=production | Root '.', Dockerfile; Web mendengar HTTP 80 dengan HOST=0.0.0.0 |
| Web bootstrap | Tidak terlihat field one-off/pre-deploy pada source/compute yang diperiksa | Tambahkan opsi startup opt-in; bukan klaim seluruh platform tidak memiliki kemampuan one-off |
| Worker | Start command, Queue binding, Concurrency, env, Managed resources | APP_ROLE=worker atau command langsung; attach DB dan Queue, set WORKER_CONCURRENCY eksplisit |
| Cron HTTP | URL, metode HTTP, request headers; tidak ada field body | Terima POST kosong terautentikasi; pertahankan POST, secret terpisah, validasi dan idempotensi |
| Cron Service command | Pilihan service + command; label berjalan dalam container service terpilih | CLI finite tetap tersedia; env/runner perlu validasi live |
| Cron schedule | Run every, cron expression, timezone Asia/Jakarta/Asia/Bangkok/UTC; Allow/Forbid/Replace; timeout | Panduan jadwal harian memakai Asia/Jakarta dan Forbid |
| Queue create form | Retention 24h/72h/7d, Retry 3/5/10, DLQ, public endpoint | Tidak ada bukti field tersebut memetakan konfigurasi custom stream/consumer aplikasi |

Form pembuatan hanya ditelusuri sampai konfigurasi draft, tanpa submit deployment atau pembuatan resource. Nilai rahasia tidak disalin ke source/dokumentasi.

## Batas platform dan diagnosis yang tidak diubah oleh kode

- Binding DB yang diperiksa mengarah ke database bernama `app`, PostgreSQL 16. Nama ini kompatibel; `employee_operations` hanya nama pada contoh lokal. Kode membaca URL dari environment tanpa fallback credential.
- Log runtime yang sebelumnya terlihat untuk service-utama memuat `web_start_failed` dengan kode `28P01` (autentikasi DB). Kode baru menambahkan petunjuk aman, bukan memperbaiki password. Status UI Active bukan bukti credential atau health aplikasi sudah benar.
- Queue internal memakai NATS port 4222. Gunakan URL internal asli dari binding. Jangan menukar scheme ke TLS hanya karena Web diakses HTTPS. Public Queue menyebut TLS-handshake-first dan CA pinning; belum ada konfigurasi aplikasi/validasi live untuk mode khusus itu.
- Custom stream aplikasi tetap COMMANDS (WorkQueue, 100 MiB, tanpa expiry, discard-new) dan DEAD (100 MiB, 7 hari), satu durable consumer. Retry bisnis tetap JOB_MAX_ATTEMPTS di DB; jangan menyamakannya dengan pilihan Retry policy dashboard. Perubahan ini tidak meminta quota baru atau mengubah stream yang sudah ada secara diam-diam.
- Port 8080 pernah muncul pada label internal networking, sedangkan env Web dan default build form menunjukkan PORT=80. Gunakan nilai listener dan target ingress yang benar-benar dikonfigurasi; jangan menebak dari label saja. TLS/ingress adalah konfigurasi platform, bukan efek flag migrasi.
- Belum ada Docker build, eksekusi migration/Queue bootstrap pada NEO atau smoke test job live untuk perubahan ini. Unit test dan inspeksi form bukan bukti deployment berhasil.

## Perubahan lokal

1. Dispatcher APP_ROLE=web|worker untuk Docker CMD / pnpm start; command langsung tetap valid.
2. RUN_MIGRATIONS_ON_START dan QUEUE_AUTO_SETUP, default false, divalidasi ketat. Startup mengerjakan tahap yang diaktifkan secara berurutan dan berhenti saat gagal.
3. Migrasi mempertahankan advisory lock/checksum. Bootstrap Queue membaca ulang resource setelah kegagalan create untuk menangani race antar replica, memvalidasi kesesuaian dan tidak mengubah resource existing.
4. Cron POST kosong menggunakan tanggal UTC server. JSON nonkosong tetap divalidasi dan dibatasi 32 KiB; endpoint job umum tetap mewajibkan JSON.
5. Petunjuk startup berdasarkan kode aman tanpa Error.message, connection string, password atau request body.

Langkah dan variable lengkap: [NEO_APP.md](NEO_APP.md). Status pengujian/kelanjutan: [RESUME.md](RESUME.md).
