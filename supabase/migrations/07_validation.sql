-- ============================================================================
-- 07_validation.sql
-- TUJUAN: Validasi menyeluruh pasca-migrasi Multi-Plant (READ-ONLY)
--         Pastikan seluruh pemeriksaan menunjukkan hasil sesuai ekspektasi.
-- ============================================================================

-- 1. Cek jumlah baris: seluruh tabel *_bdg HARUS kosong (0) saat migrasi awal
SELECT
  t AS table_name,
  CASE
    WHEN to_regclass('public.' || t) IS NULL THEN 'MISSING'
    ELSE 'EXISTS'
  END AS status,
  CASE
    WHEN to_regclass('public.' || t) IS NULL THEN NULL
    ELSE (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM public.%I', t), false, true, '')))[1]::text::int
  END AS row_count
FROM unnest(ARRAY[
  'products', 'products_bdg',
  'stock_items', 'stock_items_bdg',
  'logs', 'logs_bdg',
  'simple_master_items', 'simple_master_items_bdg',
  'simple_transactions', 'simple_transactions_bdg',
  'opname_requests', 'opname_requests_bdg',
  'users', 'user_plant_access'
]) AS t;

-- 2. Cek kesamaan kolom PWK vs BDG (HARUS mengembalikan 0 baris perbedaan)
WITH pwk_cols AS (
  SELECT table_name, column_name, data_type, is_nullable
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name IN ('products', 'stock_items', 'logs', 'simple_master_items', 'simple_transactions', 'opname_requests')
),
bdg_cols AS (
  SELECT regexp_replace(table_name, '_bdg$', '') AS base_table, column_name, data_type, is_nullable
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name IN ('products_bdg', 'stock_items_bdg', 'logs_bdg', 'simple_master_items_bdg', 'simple_transactions_bdg', 'opname_requests_bdg')
)
SELECT
  COALESCE(p.table_name, b.base_table) AS base_table,
  COALESCE(p.column_name, b.column_name) AS column_name,
  p.data_type AS pwk_type,
  b.data_type AS bdg_type,
  p.is_nullable AS pwk_nullable,
  b.is_nullable AS bdg_nullable
FROM pwk_cols p
FULL OUTER JOIN bdg_cols b
  ON p.table_name = b.base_table AND p.column_name = b.column_name
WHERE p.column_name IS NULL
   OR b.column_name IS NULL
   OR p.data_type IS DISTINCT FROM b.data_type
   OR p.is_nullable IS DISTINCT FROM b.is_nullable;

-- 3. Cek isolasi Foreign Key tabel *_bdg
--    PASTIKAN tidak ada foreign_table_name yang mengarah ke tabel PWK tanpa suffix _bdg!
SELECT
  src.relname AS bdg_table,
  con.conname AS fk_name,
  ref.relname AS target_table
FROM pg_constraint con
JOIN pg_class src ON src.oid = con.conrelid
JOIN pg_namespace n ON n.oid = src.relnamespace
JOIN pg_class ref ON ref.oid = con.confrelid
WHERE n.nspname = 'public'
  AND con.contype = 'f'
  AND src.relname LIKE '%_bdg'
ORDER BY src.relname, con.conname;

-- 4. Cek isolasi Trigger & Function tabel *_bdg
--    PASTIKAN seluruh trigger *_bdg memanggil function *_bdg
SELECT
  event_object_table AS table_name,
  trigger_name,
  action_statement
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND event_object_table LIKE '%_bdg'
ORDER BY event_object_table, trigger_name;

-- 5. Cek apakah RPC bersama sudah terpasang
SELECT
  p.proname AS rpc_name,
  pg_get_function_identity_arguments(p.oid) AS arguments
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'dwh_authenticate_user',
    'dwh_get_my_plant_access',
    'dwh_set_user_plant_access'
  )
ORDER BY p.proname;

-- 6. Cek status RLS pada seluruh tabel
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND (
    c.relname IN ('products', 'stock_items', 'logs', 'simple_master_items', 'simple_transactions', 'opname_requests', 'users', 'user_plant_access')
    OR c.relname LIKE '%_bdg'
  )
ORDER BY c.relname;

-- 7. Cek membership supabase_realtime
SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
ORDER BY tablename;

-- 8. Cek backfill user_plant_access (user existing seharusnya hanya memiliki PWK)
SELECT
  u.username,
  u.role,
  COALESCE(array_agg(upa.plant_code ORDER BY upa.plant_code) FILTER (WHERE upa.is_active), ARRAY[]::text[]) AS active_plants
FROM public.users u
LEFT JOIN public.user_plant_access upa ON upa.user_id = u.id
GROUP BY u.id, u.username, u.role
ORDER BY u.username;
