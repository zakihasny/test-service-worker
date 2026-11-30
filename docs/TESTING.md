# Pengujian dan kriteria penerimaan

## Lokal tanpa layanan eksternal

`pnpm check` memeriksa sintaks seluruh JavaScript serta entrypoint aset. `pnpm test` menggunakan Node test runner: validasi input/config/parser NATS, HTTP server pada loopback ephemeral port, autentikasi, Cron retry, processor ACK/NAK, transaksi/outbox, job dedup/retry dan migrator. Unit repository memakai scripted database adapter; itu **bukan** bukti SQL berjalan di MySQL 8.0.

Penyesuaian NEO menambah test dispatcher Web/Worker (subprocess dengan config kosong, tanpa koneksi eksternal), flag bootstrap opt-in, urutan startup/fail-fast dengan adapter, error hint tanpa secret, race bootstrap Queue, serta HTTP Cron tanpa body beserta regresi autentikasi/metode/JSON/ukuran request. Pemeriksaan ini tidak menguji scheduler NEO yang sebenarnya.

## Integrasi opt-in

Gunakan MySQL **8.0.46** dan NATS JetStream di layanan loopback disposable. Siapkan database kosong bernama `operations_test` atau `operations_test_<suffix>`. Test memeriksa semua tabel sebelum migrasi dan menggunakan namespace Queue unik.

1. Buat database kosong dan beri akun test izin DDL/DML pada database itu.
2. Set variable `RUN_INTEGRATION=1`, `TEST_DATABASE_URL` (contoh `mysql://operations:PASSWORD@127.0.0.1:53306/operations_test`) dan `TEST_NATS_URL` dalam environment terminal atau `.env` yang diabaikan Git.
3. Jalankan `pnpm test:integration`. Tanpa `RUN_INTEGRATION=1`, hasil adalah **skip**, bukan lulus integrasi.

Suite menguji pemulihan DDL yang gagal sebagian, pengulangan migrasi, bootstrap Queue, HTTP, submit concurrent, relay paralel, inventaris, failure/dead letter, retry generation, dan Cron scan/report. Fixture dapat diperiksa sampai operator membersihkan layanan disposable.

Workflow `.github/workflows/verify.yml` menyediakan MySQL 8.0.46 dan NATS disposable pada runner CI. Workflow belum dianggap berhasil sebelum benar-benar dijalankan di GitHub. Container aplikasi dan konfigurasi NEO masih perlu smoke test terpisah.

## Checklist smoke test container / NEO App

- [ ] Build Dockerfile berhasil pada target platform; user non-root dapat bind port 80.
- [ ] Migration dan queue bootstrap dengan hak admin berhasil, kemudian credential runtime terbatas juga berhasil.
- [ ] Bila memakai startup opt-in: satu initializer berhasil, restart idempotent, kedua flag dinonaktifkan dan startup dengan credential runtime tetap sehat.
- [ ] `/healthz` 200; `/health/ready` 200 hanya saat dependensi terhubung.
- [ ] Browser login, navigasi, empat form, detail/retry job, logout dan layout mobile diperiksa.
- [ ] Site → pegawai → device menyimpan referensi benar; duplikat gagal dengan aman.
- [ ] Hentikan Worker: job diterima tetapi queued; hidupkan kembali: selesai satu kali.
- [ ] Putus Queue: job/outbox tetap di DB; pulihkan: pesan terbit dan diproses.
- [ ] Restart MySQL dengan volume yang sama. Schema, inventaris, job, dan outbox pending tetap tersedia.
- [ ] Restart relay setelah publish sebelum commit. Pemrosesan ulang memakai job dan generation yang sama.
- [ ] Job gagal menghasilkan record DB dan dead stream; retry menaikkan generation.
- [ ] Dua panggilan Cron jenis/tanggal sama menghasilkan job ID sama.
- [ ] Cron HTTP dashboard mengirim POST tanpa body dan header Bearer; job diterima dan diselesaikan Worker.
- [ ] Domain HTTPS/ingress benar, monitoring backlog aktif, backup/restore diuji.

Jangan menandai item sebagai selesai dari unit test saja. Catat hasil dan batasan di RESUME.md setiap sesi.
