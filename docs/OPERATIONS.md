# Operasional dan batasan

## Semantik pekerjaan

- Semua form membuat job; HTTP 202 berarti diterima, bukan inventaris sudah berubah. Frontend memperbarui tampilan setiap 10 detik. Buat site dahulu dan tunggu completed sebelum membuat pegawai/device terkait.
- `Idempotency-Key` sama + payload ternormalisasi sama mengembalikan job yang sama. Key sama dengan payload berbeda menghasilkan 409. Idempotensi Cron adalah satu job per jenis dan tanggal UTC. Retry otomatis Cron tidak menduplikasi job.
- Transaksi InnoDB menulis job, outbox, dan event secara atomik. Relay Web memilih row outbox dengan `FOR UPDATE SKIP LOCKED`, mengirim pesan, lalu mencatat PubAck sebelum commit. Jika Web mati setelah publish sebelum commit, pesan mungkin terbit ulang; DB job lock/status/generation menjaga efek bisnis tidak terulang.
- Worker membaca **payload dari DB**, bukan payload bisnis dalam Queue. Status DB: queued, completed, failed. Selama pemrosesan status tetap queued di luar transaksi; tidak ada indikator persentase progress.
- Batas business failure default 5; constraint/validasi permanen langsung failed. Jika DB tidak bisa dicapai untuk mencatat kegagalan, pesan di-NAK dan akan dicoba lagi, tidak dihitung sebagai business failure yang tersimpan. Tidak ada klaim exactly-once transport.
- Failed job + dead-letter outbox ditulis atomik; ACK boleh dilakukan setelah commit tersebut. Web masih harus hidup untuk mengirim dead-letter outbox. Dashboard failed jobs tetap bersumber dari DB.
- Retry manual hanya untuk failed, menaikkan generation, mengosongkan attempt/error dan membuat command outbox baru. Payload tidak diedit. Untuk typo/duplikat permanen buat permintaan baru yang benar; retry payload identik tidak memperbaiki konflik data.

## Penyimpanan Queue

Stream `<NAMESPACE>_COMMANDS`: WorkQueue, file storage, default 100 MiB, tanpa auto-expiry, discard **new** jika penuh. Publish akan gagal dan outbox tetap pending; pesan lama tidak dikorbankan karena kapasitas. Consumer durable `<namespace>-worker-v1`, explicit ACK, ack wait 60 detik, heartbeat processing 10 detik, unlimited broker redelivery. Batas business attempts ada di DB.

Stream `<NAMESPACE>_DEAD`: file storage, 100 MiB, retensi 7 hari, discard old. Ini archive diagnostik terbatas, bukan sumber kebenaran. Failed-job history tetap di DB. Malformed/unknown command hanya mengirim metadata sequence/error ke dead stream, tanpa menyalin raw payload sensitif. Tidak ada auto-replay dead stream; gunakan retry job dari API/dashboard.

Stream bootstrap tidak mengubah resource existing yang inkompatibel secara diam-diam. Jalankan sekali per namespace melalui one-off command atau startup opt-in pada satu initializer. Kedua flag startup default false; setelah berhasil, matikan flag dan kurangi hak credential runtime. Race pembuatan resource ditangani dengan membaca ulang dan memvalidasi resource, bukan update/delete. Semua replica Worker pada environment yang sama memakai durable **yang sama**. Production dan staging memerlukan DB/Queue/namespace terisolasi; namespace saja tidak mengisolasi DB.

## Diagnosis

| Gejala | Pemeriksaan aman |
|---|---|
| Web startup gagal | Variable wajib, MySQL 8.0.16+ dalam seri 8.0, migration 001 sudah diterapkan, koneksi MySQL, port bind |
| Startup ER_ACCESS_DENIED_ERROR | Periksa kredensial akun di DATABASE_URL |
| Startup ER_BAD_DB_ERROR / SCHEMA_MISSING | Periksa nama database di DATABASE_URL, lalu jalankan inisialisasi schema |
| Startup QUEUE_INCOMPATIBLE | Periksa konfigurasi resource yang sudah ada; bootstrap sengaja tidak menimpa resource |
| Cron 415 / 400 | Gunakan source terbaru untuk POST kosong; jika body nonkosong, wajib objek JSON dengan Content-Type application/json |
| Liveness 200, readiness 503 | Koneksi/credential DB dan Queue, protokol nats/tls, private DNS, firewall |
| Readiness 200, job tidak selesai | Worker aktif, namespace/consumer cocok, hak publish/pull/ACK; readiness bukan worker health |
| pending_outbox bertambah | Web publisher, stream quota/disk penuh, hak publish dan balasan PubAck |
| queued bertambah tetapi outbox published | Worker stopped/backlog, consumer/pull rights, koneksi DB Worker |
| failed bertambah | Detail job/event; duplicate key, site mismatch, invalid reference atau error pemrosesan |
| TLS/Bad Request saat URL dibuka | DNS/cert/ingress dan upstream HTTP port 80; bukan otomatis masalah aplikasi atau queue |

Log hanya menampilkan event, identifier dan kode error aman. Hindari mencetak environment atau connection string. Untuk detail lebih lanjut gunakan diagnostik operator dengan redaksi secret. Rate limit login dalam proses memakai socket peer, bukan X-Forwarded-For yang tak dipercaya; di balik ingress beberapa user dapat berbagi batas ini. Untuk layanan publik gunakan rate limit ingress dan identity provider yang sesuai.

## Keamanan dan batas MVP

- API_TOKEN merupakan akses operator penuh; tidak ada akun per-user, audit aktor, RBAC atau multi-tenant. Jangan memakai token ini untuk frontend publik tanpa login. Token hanya di memori browser, dihapus saat logout/reload; tidak ada localStorage/cookie token.
- Semua data API lewat backend; credential DB/Queue tidak pernah dikirim ke browser. TLS produksi wajib; jangan menaruh token di URL/log.
- UI hanya list/create, bukan edit/delete. Maksimum 200 item per daftar inventaris, 100 job, 30 alert, 10 laporan; belum ada pagination/pencarian skala besar. Dropdown juga terbatas 200.
- Scan memasukkan lisensi expired dan lisensi dalam threshold 30 hari. Scan tanggal berbeda bisa membuat alert historis baru. Hasil laporan adalah snapshot jumlah, bukan data historis penuh.
- Belum ada email, CSV import/export, attachment/object storage, SSO, HA orchestration atau backup otomatis dalam aplikasi.
- Data pribadi pegawai dan payload job tersimpan di DB; tetapkan kebijakan retensi sebelum penggunaan riil. Tidak ada cleanup otomatis yang berpotensi menghapus data.
- Batas body JSON 32 KiB; jobs didesain pendek. Batas koneksi 5 detik, tunggu row lock InnoDB 5 detik, dan deadline command klien 25 detik. Koneksi yang timeout saat menjalankan command dikeluarkan dari pool. Untuk bulk processing/migration besar, desain chunking dan sesuaikan timeout serta graceful shutdown secara terukur.
- Migration dilindungi checksum dan berjalan di bawah lock per database. MySQL dapat melakukan implicit commit pada DDL. Ulangi inisialisasi untuk menyelesaikan DDL idempotent yang baru diterapkan sebagian. Jangan edit migration yang sudah dipakai. Tambahkan migration baru; backup sebelum perubahan schema. Rollback image hanya aman bila schema kompatibel.

Referensi desain: [locking reads MySQL](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html), [acknowledgment JetStream](https://docs.nats.io/learn/jetstream/acknowledgment), [konfigurasi NATS](https://docs.nats.io/reference/config/), [urutan startup Compose](https://docs.docker.com/compose/how-tos/startup-order/).
