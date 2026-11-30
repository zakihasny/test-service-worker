# Pengujian dan kriteria penerimaan

## Lokal tanpa layanan eksternal

`pnpm check` memeriksa sintaks seluruh JavaScript serta entrypoint aset. `pnpm test` menggunakan Node test runner: validasi input/config/parser NATS, HTTP server pada loopback ephemeral port, autentikasi, Cron retry, processor ACK/NAK, outbox, job dedup/retry dan migrator. Jalankan suite integrasi untuk mengeksekusi skrip dengan Redis dan JetStream yang sebenarnya.

Penyesuaian NEO menambah test dispatcher Web/Worker (subprocess dengan config kosong, tanpa koneksi eksternal), flag bootstrap opt-in, urutan startup/fail-fast dengan adapter, error hint tanpa secret, race bootstrap Queue, serta HTTP Cron tanpa body beserta regresi autentikasi/metode/JSON/ukuran request. Pemeriksaan ini tidak menguji scheduler NEO yang sebenarnya.

## Integrasi opt-in

Gunakan Redis **7.2.x** standalone dan NATS JetStream pada endpoint loopback khusus testing. Pilih Redis database **15**. Setiap fixture menghasilkan prefix Redis dan namespace Queue yang unik.

1. Mulai Redis 7.2.17 dan NATS JetStream pada fixture disposable. Gunakan AOF dan `appendfsync always` untuk uji persistensi restart.
2. Set variable `RUN_INTEGRATION=1`, `TEST_REDIS_URL` (contoh `redis://:PASSWORD@127.0.0.1:56379/15`), dan `TEST_NATS_URL` dalam environment terminal atau `.env` yang diabaikan Git.
3. Jalankan `pnpm test:integration`. Tanpa `RUN_INTEGRATION=1`, hasil adalah **skip**, bukan lulus integrasi.

Suite menerapkan migration dan bootstrap Queue berulang, menjalankan HTTP, menguji job concurrent dan duplikat, menyalurkan outbox lewat JetStream, dan memeriksa inventaris, dead letter, retry generation, scan dan laporan Cron, serta pemulihan claim outbox. Fixture tetap tersedia untuk inspeksi sampai operator menghapus layanan disposable.

Workflow `.github/workflows/verify.yml` menyediakan Redis 7.2.17 dan NATS disposable pada runner CI. Workflow belum dianggap berhasil sebelum benar-benar dijalankan di GitHub. Container aplikasi dan konfigurasi NEO masih perlu smoke test terpisah.

## Checklist smoke test container / NEO App

- [ ] Build Dockerfile berhasil pada target platform; user non-root dapat bind port 80.
- [ ] Migration dan queue bootstrap dengan hak admin berhasil, kemudian credential runtime terbatas juga berhasil.
- [ ] Bila memakai startup opt-in: satu initializer berhasil, restart idempotent, kedua flag dinonaktifkan dan startup dengan credential runtime tetap sehat.
- [ ] `/healthz` 200; `/health/ready` 200 hanya saat dependensi terhubung.
- [ ] Browser login, navigasi, empat form, detail/retry job, logout dan layout mobile diperiksa.
- [ ] Site → pegawai → device menyimpan referensi benar; duplikat gagal dengan aman.
- [ ] Hentikan Worker: job diterima tetapi queued; hidupkan kembali: selesai satu kali.
- [ ] Putus Queue: job/outbox tetap di DB; pulihkan: pesan terbit dan diproses.
- [ ] Restart Redis dengan volume yang sama: schema, inventaris, job, dan outbox pending tetap tersedia.
- [ ] Hentikan relay setelah claim dan sebelum PubAck: relay lain mengambil alih setelah lease berakhir tanpa menduplikasi inventaris.
- [ ] Job gagal menghasilkan record DB dan dead stream; retry menaikkan generation.
- [ ] Dua panggilan Cron jenis/tanggal sama menghasilkan job ID sama.
- [ ] Cron HTTP dashboard mengirim POST tanpa body dan header Bearer; job diterima dan diselesaikan Worker.
- [ ] Domain HTTPS/ingress benar, monitoring backlog aktif, backup/restore diuji.

Jangan menandai item sebagai selesai dari unit test saja. Catat hasil dan batasan di RESUME.md setiap sesi.
