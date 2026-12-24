-- ============================================================================
-- 05_security_policies.sql
-- TUJUAN:
--   1. Menyamakan status RLS dan policy tabel Bandung (*_bdg) dengan PWK.
--   2. Mengaktifkan RLS pada public.user_plant_access.
-- CATATAN KEAMANAN PENTING:
--   Selama aplikasi masih menggunakan tabel public.users (belum Supabase Auth),
--   policy mengikuti pola akses project existing agar aplikasi tetap berjalan.
--   Lihat /supabase/README_MULTI_PLANT.md untuk checklist hardening menuju
--   Supabase Auth + RLS berbasis auth.uid() dan pengecekan user_plant_access.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_src_tables text[] := ARRAY[
    'products',
    'stock_items',
    'logs',
    'simple_master_items',
    'simple_transactions',
    'opname_requests'
  ];
  v_src text;
  v_dst text;
  v_rls_enabled boolean;
  v_pol record;
  v_new_pol_name text;
  v_roles_sql text;
  v_sql text;
BEGIN
  FOREACH v_src IN ARRAY v_src_tables LOOP
    v_dst := v_src || '_bdg';

    IF to_regclass(format('public.%I', v_src)) IS NULL OR to_regclass(format('public.%I', v_dst)) IS NULL THEN
      CONTINUE;
    END IF;

    -- Samakan status ENABLE / DISABLE RLS
    SELECT c.relrowsecurity INTO v_rls_enabled
    FROM pg_class c
    WHERE c.oid = to_regclass(format('public.%I', v_src));

    IF v_rls_enabled THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_dst);
      RAISE NOTICE 'RLS diaktifkan pada public.%', v_dst;
    END IF;

    -- Salin seluruh policy dari tabel PWK ke tabel *_bdg
    FOR v_pol IN
      SELECT policyname, permissive, roles, cmd, qual, with_check
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename = v_src
    LOOP
      v_new_pol_name := left(v_pol.policyname || '_bdg', 63);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_new_pol_name, v_dst);

      SELECT string_agg(quote_ident(r), ', ')
      INTO v_roles_sql
      FROM unnest(v_pol.roles) AS r;

      v_sql := format(
        'CREATE POLICY %I ON public.%I AS %s FOR %s TO %s',
        v_new_pol_name,
        v_dst,
        v_pol.permissive,
        v_pol.cmd,
        COALESCE(v_roles_sql, 'PUBLIC')
      );

      IF v_pol.qual IS NOT NULL THEN
        v_sql := v_sql || format(' USING (%s)', v_pol.qual);
      END IF;

      IF v_pol.with_check IS NOT NULL THEN
        v_sql := v_sql || format(' WITH CHECK (%s)', v_pol.with_check);
      END IF;

      EXECUTE v_sql;
      RAISE NOTICE 'Policy disalin ke public.%: %', v_dst, v_new_pol_name;
    END LOOP;
  END LOOP;
END $$;

-- RLS untuk tabel user_plant_access
ALTER TABLE public.user_plant_access ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_plant_access_read_policy ON public.user_plant_access;
CREATE POLICY user_plant_access_read_policy
  ON public.user_plant_access
  FOR SELECT
  TO anon, authenticated
  USING (true);

-- Perubahan akses plant diarahkan melalui RPC dwh_set_user_plant_access (validasi SuperAdmin server-side).
-- Policy write hanya dibuka sebagai kompatibilitas jika RPC belum dipakai;
-- DISARANKAN hapus policy write ini setelah migrasi ke Supabase Auth selesai.
DROP POLICY IF EXISTS user_plant_access_write_compat_policy ON public.user_plant_access;
CREATE POLICY user_plant_access_write_compat_policy
  ON public.user_plant_access
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);

COMMIT;
