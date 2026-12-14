# Benchmark End-to-End (Grafana k6)

Suite uji beban otomatis untuk alur ujian `rushless-exam`:

1. **Provisioning** — membuat kelas, siswa massal, ujian, dan 10 soal.
2. **Load & stress (2 menit/siswa)** — tiap VU: login → cek sesi → daftar ujian →
   load settings → mulai → ambil soal + jawaban sementara → loop 120 detik
   dengan jeda 3–6 detik (heartbeat `online`, autosave `temporary-answer`, log
   `exams/logs`, status `attempt-details`) → submit → logout.
3. **Cleanup** — menghapus ujian, siswa, dan kelas benchmark, termasuk key Redis
   (presence, session, buffer jawaban, log) yang terkait.

## Prasyarat

- Target benchmark default: `https://benchrush.kodealab.web.id`.
- Untuk pengujian lokal, override `BASE_URL=http://localhost:3000`.
- Grafana k6 terpasang:

```powershell
winget install k6 --source winget
```

- Kredensial admin benchmark. Tambahkan ke environment atau `.env.local`
  (opsional; fallback `admin`/`admin`):

```env
ADMIN_USER=nama_admin
ADMIN_PASS=password_admin
```

> Catatan: pembuatan 1000 user mengikuti kuota lisensi aplikasi. Jika lisensi
> membatasi jumlah user, turunkan `TOTAL_STUDENTS` (mis. 100) atau aktifkan
> lisensi yang sesuai.

## Menjalankan

```powershell
npm run benchmark
```

Konfigurasi lewat environment variable (opsional):

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `BASE_URL` | `https://benchrush.kodealab.web.id` | Target aplikasi (HTTPS) |
| `TARGET_URL` | alias `BASE_URL` | Alternatif override target |
| `TOTAL_STUDENTS` | `1000` | Jumlah akun siswa yang dibuat |
| `MAX_VUS` | `1000` | Puncak VU (stage diskalakan otomatis) |
| `EXAM_DURATION_SECONDS` | `120` | Lama loop aktivitas ujian per VU |
| `STUDENT_PASS` | `BenchPass123!` | Password seragam siswa |
| `ADMIN_USER` / `ADMIN_PASS` | `admin` / `admin` | Kredensial admin |
| `IMPORT_CHUNK` | `100` | Jumlah user per request bulk import |
| `SKIP_PRECLEAN` | `0` | Set `1` untuk melewati pembersihan sisa run lama |
| `RUN_ID` | timestamp | Suffix unik `BENCH_AUTO_<RUN_ID>` |

Contoh PowerShell:

```powershell
# Target default HTTPS
npm run benchmark

# Override target lokal
$env:BASE_URL="http://localhost:3000"; npm run benchmark

# Atau memakai alias TARGET_URL
$env:TARGET_URL="https://benchrush.kodealab.web.id"; npm run benchmark

# 1.200 VUs
$env:TOTAL_STUDENTS=1200; $env:MAX_VUS=1200; npm run benchmark

# 1.500 VUs
$env:TOTAL_STUDENTS=1500; $env:MAX_VUS=1500; npm run benchmark
```

## Output

- Ringkasan di terminal: total request, throughput RPS, P95 response time,
  rincian P95 per langkah, dan estimasi kapasitas user serentak.
- Data mentah k6: `tests/benchmark-summary.json`.

## Catatan cleanup

`teardown()` k6 berjalan otomatis saat benchmark selesai maupun dihentikan
dengan `Ctrl+C` setelah fase setup. Bila proses terhenti paksa saat setup,
jalankan ulang `npm run benchmark`; setup akan menyapu sisa kelas/ujian dengan
prefix `BENCH_AUTO_` terlebih dahulu (`SKIP_PRECLEAN=0`).
