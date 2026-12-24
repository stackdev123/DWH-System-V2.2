# Panduan Migrasi Multi-Plant (Purwakarta & Bandung)

Arsitektur **Multi-Plant** menggunakan **1 project Supabase**, **1 database**, dan **1 Supabase client** dengan tabel operasional terpisah per plant:

- **Purwakarta (`PWK`)**: tabel existing tidak diubah (`products`, `stock_items`, `logs`, `simple_master_items`, `simple_transactions`, `opname_requests`).
- **Bandung (`BDG`)**: tabel baru dengan suffix `_bdg` (`products_bdg`, `stock_items_bdg`, `logs_bdg`, `simple_master_items_bdg`, `simple_transactions_bdg`, `opname_requests_bdg`), dimulai dalam kondisi kosong.
- **Tabel bersama**: `users` (existing) dan `user_plant_access` (baru).

> **Penting:** Tidak ada migrasi yang dijalankan otomatis ke database produksi. Anda wajib membuat backup terlebih dahulu dan menjalankan skrip SQL secara berurutan melalui **Supabase SQL Editor**.

---

## 1. Backup Sebelum Migrasi

1. Buka **Supabase Dashboard → Database → Backups** dan pastikan backup terbaru tersedia (atau buat manual snapshot).
2. Opsional: export dump skema & data via CLI:
   ```bash
   pg_dump "$DATABASE_URL" --schema=public -Fc -f backup_sebelum_multi_plant.dump
   ```

---

## 2. Urutan Eksekusi Skrip SQL

Jalankan file di folder `supabase/migrations/` **satu per satu secara berurutan** di **Supabase SQL Editor**:

1. **`01_inspect_schema.sql`** *(read-only)*
   Periksa struktur existing, tipe data `users.id`, foreign key, sequence, trigger, function, view, RLS policy, dan realtime publication.
   Jika terdapat tabel operasional tambahan selain 6 tabel utama, catat namanya untuk diduplikasi manual.
2. **`02_create_bandung_tables.sql`**
   Membuat 6 tabel `*_bdg` dalam kondisi kosong, memisahkan sequence `nextval(...)`, dan memetakan ulang foreign key agar tabel `*_bdg` hanya mengarah ke tabel `*_bdg`.
3. **`03_create_plant_access.sql`**
   Membuat tabel `user_plant_access` dengan tipe `user_id` otomatis mengikuti `public.users.id`, membuat unique constraint `(user_id, plant_code)`, dan memberikan akses **`PWK` saja** kepada seluruh user existing.
4. **`04_functions_and_triggers.sql`**
   Mengkloning trigger & function operasional PWK ke versi `*_bdg` (seluruh referensi tabel di-redirect ke `*_bdg`), serta membuat RPC bersama:
   - `dwh_authenticate_user(p_username, p_password)`
   - `dwh_get_my_plant_access(p_user_id)`
   - `dwh_set_user_plant_access(p_acting_user_id, p_target_user_id, p_plant_codes)`
5. **`05_security_policies.sql`**
   Menyamakan status RLS dan policy tabel `*_bdg` dengan PWK, serta mengaktifkan RLS pada `user_plant_access`.
6. **`06_realtime.sql`**
   Mendaftarkan seluruh tabel `*_bdg` dan `user_plant_access` ke publication `supabase_realtime`.
7. **`07_validation.sql`** *(read-only)*
   Pastikan:
   - Semua tabel `*_bdg` memiliki `row_count = 0`.
   - Query perbedaan kolom PWK vs BDG mengembalikan **0 baris**.
   - Tidak ada foreign key `*_bdg` yang mengarah ke tabel PWK.
   - Semua trigger `*_bdg` memanggil function `*_bdg`.
   - Ketiga RPC bersama terdaftar.
   - Seluruh user existing hanya memiliki akses `PWK`.
8. **`08_shared_catalog_and_rename.sql`** *(Opsi 1 — Katalog Bersama & Cascade Rename)*
   - Menyinkronkan item master katalog BDG yang belum ada di `products`/`simple_master_items` dengan saldo `0` (saldo PWK **tidak diubah**).
   - Membuat RPC atomik `dwh_rename_product_cascade(p_product_id, p_old_name, p_new_name)` sehingga perubahan nama produk di Master Data otomatis memperbarui `products`, `products_bdg`, `stock_items`, `stock_items_bdg`, `logs`, `logs_bdg`, `opname_requests`, dan `opname_requests_bdg` dalam 1 transaksi.
   - Memastikan `products` dan `simple_master_items` aktif pada publication `supabase_realtime`.
9. **`09_superadmin_user_management.sql`** *(Manajemen User & Akses dari Frontend)*
   - Membuat RPC server-side untuk SuperAdmin: `dwh_create_user`, `dwh_update_user_access` (role + akses plant + reset password bcrypt), dan `dwh_delete_user`.
   - Seluruh operasi divalidasi hanya untuk role `SuperAdmin` dan password baru selalu dienkripsi menggunakan `pgcrypto` bcrypt.

---

## 3. Cara Mengatur Akses Plant User

Setelah migrasi selesai:

1. Login ke aplikasi menggunakan akun **SuperAdmin** (otomatis masuk ke **Purwakarta** pada login pertama).
2. Buka menu **`Akses User`** langsung di navigasi utama (atau ikon **Pengaturan** di pojok kanan atas).
3. Di sana SuperAdmin dapat menambah user baru, mengubah role, mereset password, menghapus user, serta mencentang akses **`Purwakarta`** dan/atau **`Bandung`**, lalu klik **Simpan**.
   - 1 centang (`PWK` saja atau `BDG` saja) → user langsung masuk ke plant tersebut.
   - 2 centang (`PWK` dan `BDG`) → user melihat modal pilihan plant setelah login dan dropdown pindah plant di header.
   - 0 centang → akses aplikasi ditolak dengan pesan jelas.

Atau via SQL manual (contoh mengaktifkan akses Bandung untuk user tertentu):
```sql
INSERT INTO public.user_plant_access (user_id, plant_code, is_active)
SELECT id, 'BDG', true
FROM public.users
WHERE username = 'nama_user'
ON CONFLICT (user_id, plant_code)
DO UPDATE SET is_active = true, updated_at = now();
```

---

## 4. Uji Coba Isolasi Data (Wajib Setelah Migrasi)

1. Berikan akses `PWK` & `BDG` ke akun SuperAdmin untuk pengujian.
2. Pindah ke **Plant Bandung**, tambah 1 produk master & 1 transaksi inbound 100 pcs.
3. Pastikan data muncul di `products_bdg`, `stock_items_bdg`, dan `logs_bdg`.
4. Pindah ke **Plant Purwakarta**, pastikan produk/stok Purwakarta **tidak berubah sama sekali**.
5. Uji modul MT/HRGA, Stock Opname, Kartu Stok, Label QR, Export PDF/XLSX, dan Online Users di kedua plant.

---

## 5. Checklist Hardening Keamanan (Tahap Berikutnya — Supabase Auth)

1. Aktifkan **Supabase Auth** (`auth.users`) dan hubungkan `public.users.auth_user_id uuid`.
2. Migrasi password plaintext menjadi hash bcrypt (RPC `dwh_authenticate_user` sudah mendukung format `$2*` bcrypt).
3. Ganti policy `TO anon, authenticated` dengan policy berbasis `auth.uid()` yang memeriksa `EXISTS (SELECT 1 FROM user_plant_access WHERE ... AND is_active = true)`.
4. Hapus policy `user_plant_access_write_compat_policy` setelah seluruh mutasi akses plant berjalan melalui role Supabase Auth SuperAdmin.
5. Atur `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` melalui file environment (`.env`) pada deployment produksi.

---

## 6. Menambah Plant Baru di Masa Depan

1. Tambahkan kode plant baru pada `types.ts` (`PlantCode`) dan `services/plantConfig.ts` (`PLANTS` & `PLANT_TABLES`).
2. Duplikasi skrip migrasi `02`–`06` untuk suffix baru (misal `_sby`).
3. Tambahkan kode plant ke `CHECK (plant_code IN (...))` pada `user_plant_access`.
4. Berikan akses user melalui menu **Pengaturan → Manajemen Akses Plant User**.

---

## 7. Prosedur Rollback

Karena tabel & data **Purwakarta (`PWK`) tidak pernah diubah**, rollback sangat aman:

1. **Hentikan akses Bandung sementara**:
   ```sql
   UPDATE public.user_plant_access SET is_active = false WHERE plant_code = 'BDG';
   ```
2. **Rollback aplikasi**: deploy ulang versi frontend sebelumnya (sebelum perubahan Multi-Plant). Tabel PWK tetap utuh 100%.
3. **Jika ingin menghapus objek migrasi** *(hanya jika Bandung belum dipakai produksi)*:
   - Hapus tabel `user_plant_access` dan RPC `dwh_authenticate_user`, `dwh_get_my_plant_access`, `dwh_set_user_plant_access`.
   - Hapus tabel `*_bdg` dan function `*_bdg` (pastikan ada backup terlebih dahulu).
