# Pengujian dan kriteria penerimaan

## Lokal tanpa layanan eksternal

`pnpm check` memeriksa sintaks seluruh JavaScript serta entrypoint aset. `pnpm test` menggunakan Node test runner: validasi input/config/parser NATS, HTTP server pada loopback ephemeral port, autentikasi, Cron retry, processor ACK/NAK, transaksi/outbox, job dedup/retry dan migrator. Unit repository memakai scripted database adapter; itu **bukan** bukti SQL berjalan di PostgreSQL.

Penyesuaian NEO menambah test dispatcher Web/Worker (subprocess dengan config kosong, tanpa koneksi eksternal), flag bootstrap opt-in, urutan startup/fail-fast dengan adapter, error hint tanpa secret, race bootstrap Queue, serta HTTP Cron tanpa body beserta regresi autentikasi/metode/JSON/ukuran request. Pemeriksaan ini tidak menguji scheduler NEO yang sebenarnya.

## Integrasi opt-in

Prasyarat PostgreSQL **16** dan NATS JetStream aktif. Gunakan DB kosong khusus testing, nama `operations_test` atau `operations_test_<suffix>`. Test menolak nama lain maupun DB yang sudah memiliki schema operations. Jangan mengarahkannya ke database production/staging/sibling aplikasi.

1. Siapkan DB kosong terisolasi dengan pemilik yang boleh membuat schema dan tabel.
2. Set variable `RUN_INTEGRATION=1`, `TEST_DATABASE_URL`, `TEST_NATS_URL` dalam environment terminal atau `.env` yang diabaikan Git.
3. Jalankan `pnpm test:integration`. Tanpa `RUN_INTEGRATION=1`, hasil adalah **skip**, bukan lulus integrasi.

Test menerapkan migration dua kali, bootstrap Queue dua kali, menjalankan HTTP nyata, menerima job concurrent dengan key sama, menyalurkan outbox melalui JetStream nyata, menjalankan processor, memeriksa inventaris/duplikasi/failure/dead-letter/retry generation serta Cron scan/report. Namespace Queue unik per run. Tidak memakai atau menghapus resource existing; fixture DB dan Queue ditinggalkan untuk inspeksi. Untuk run berikutnya gunakan DB testing kosong baru. Penghapusan fixture/volume harus dilakukan operator setelah memastikan target tepat, bukan oleh test otomatis.

Workflow `.github/workflows/verify.yml` menyediakan PostgreSQL dan NATS disposable pada runner CI. Workflow belum dianggap berhasil sebelum benar-benar dijalankan di GitHub. Container aplikasi dan konfigurasi NEO masih perlu smoke test terpisah.

## Checklist smoke test container / NEO App

- [ ] Build Dockerfile berhasil pada target platform; user non-root dapat bind port 80.
- [ ] Migration dan queue bootstrap dengan hak admin berhasil, kemudian credential runtime terbatas juga berhasil.
- [ ] Bila memakai startup opt-in: satu initializer berhasil, restart idempotent, kedua flag dinonaktifkan dan startup dengan credential runtime tetap sehat.
- [ ] `/healthz` 200; `/health/ready` 200 hanya saat dependensi terhubung.
- [ ] Browser login, navigasi, empat form, detail/retry job, logout dan layout mobile diperiksa.
- [ ] Site → pegawai → device menyimpan referensi benar; duplikat gagal dengan aman.
- [ ] Hentikan Worker: job diterima tetapi queued; hidupkan kembali: selesai satu kali.
- [ ] Putus Queue: job/outbox tetap di DB; pulihkan: pesan terbit dan diproses.
- [ ] Restart setelah publish sebelum ACK: tidak ada duplikasi inventaris.
- [ ] Job gagal menghasilkan record DB dan dead stream; retry menaikkan generation.
- [ ] Dua panggilan Cron jenis/tanggal sama menghasilkan job ID sama.
- [ ] Cron HTTP dashboard mengirim POST tanpa body dan header Bearer; job diterima dan diselesaikan Worker.
- [ ] Domain HTTPS/ingress benar, monitoring backlog aktif, backup/restore diuji.

Jangan menandai item sebagai selesai dari unit test saja. Catat hasil dan batasan di RESUME.md setiap sesi.
