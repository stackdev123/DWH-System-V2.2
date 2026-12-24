-- ============================================================================
-- 04_functions_and_triggers.sql
-- TUJUAN:
--   1. Mengkloning trigger & function operasional PWK ke versi *_bdg agar
--      seluruh perubahan data Bandung HANYA memodifikasi tabel Bandung.
--   2. Membuat RPC bersama yang dipanggil frontend:
--      - dwh_authenticate_user(p_username, p_password)
--      - dwh_get_my_plant_access(p_user_id)
--      - dwh_set_user_plant_access(p_acting_user_id, p_target_user_id, p_plant_codes)
-- ============================================================================

BEGIN;

-- Aktifkan pgcrypto jika tersedia (untuk dukungan hash bcrypt di masa depan)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- BAGIAN A: Kloning Function & Trigger Operasional dari PWK ke Bandung (_bdg)
-- ----------------------------------------------------------------------------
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
  v_trg record;
  v_dst_table text;
  v_fn_def text;
  v_fn_bdg_name text;
  v_fn_bdg_def text;
  v_new_trg_name text;
  v_t text;
  v_trg_def text;
BEGIN
  FOR v_trg IN
    SELECT DISTINCT
      c.relname AS src_table,
      t.tgname AS trg_name,
      t.tgfoid AS fn_oid,
      p.proname AS fn_name,
      pg_get_triggerdef(t.oid) AS trg_def
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE n.nspname = 'public'
      AND NOT t.tgisinternal
      AND c.relname = ANY(v_src_tables)
    ORDER BY c.relname, t.tgname
  LOOP
    v_dst_table := v_trg.src_table || '_bdg';
    IF to_regclass(format('public.%I', v_dst_table)) IS NULL THEN
      CONTINUE;
    END IF;

    -- 1. Buat salinan function dengan suffix _bdg dan arahkan semua nama tabel operasional ke *_bdg
    v_fn_bdg_name := left(v_trg.fn_name || '_bdg', 63);
    SELECT pg_get_functiondef(v_trg.fn_oid) INTO v_fn_def;

    v_fn_bdg_def := regexp_replace(
      v_fn_def,
      format('FUNCTION\s+(public\.)?"?%s"?\s*\(', v_trg.fn_name),
      format('FUNCTION public.%I(', v_fn_bdg_name),
      'i'
    );

    -- Redirect setiap referensi tabel operasional ke versi _bdg (hindari double _bdg_bdg)
    FOREACH v_t IN ARRAY v_src_tables LOOP
      v_fn_bdg_def := regexp_replace(
        v_fn_bdg_def,
        format('\m%s\M(?!_bdg)', v_t),
        v_t || '_bdg',
        'gi'
      );
    END LOOP;

    -- Eksekusi function clone
    EXECUTE v_fn_bdg_def;
    RAISE NOTICE 'Function Bandung dibuat: public.% (dari public.%)', v_fn_bdg_name, v_trg.fn_name;

    -- 2. Buat trigger pada tabel *_bdg menggunakan function _bdg
    v_new_trg_name := left(v_trg.trg_name || '_bdg', 63);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', v_new_trg_name, v_dst_table);

    v_trg_def := v_trg.trg_def;
    -- Ganti nama trigger
    v_trg_def := regexp_replace(
      v_trg_def,
      format('TRIGGER\s+"?%s"?', v_trg.trg_name),
      format('TRIGGER %I', v_new_trg_name),
      'i'
    );
    -- Ganti target ON tabel
    v_trg_def := regexp_replace(
      v_trg_def,
      format('\sON\s+(public\.)?"?%s"?\s', v_trg.src_table),
      format(' ON public.%I ', v_dst_table),
      'i'
    );
    -- Ganti nama function
    v_trg_def := regexp_replace(
      v_trg_def,
      format('EXECUTE\s+(FUNCTION|PROCEDURE)\s+(public\.)?"?%s"?\s*\(', v_trg.fn_name),
      format('EXECUTE FUNCTION public.%I(', v_fn_bdg_name),
      'i'
    );

    EXECUTE v_trg_def;
    RAISE NOTICE 'Trigger Bandung dibuat: % pada public.% -> public.%()', v_new_trg_name, v_dst_table, v_fn_bdg_name;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- BAGIAN B: RPC Autentikasi & Pengelolaan Akses Plant (Server-Side)
-- ----------------------------------------------------------------------------

-- 1. Verifikasi login tanpa mengekspos kolom password ke browser
CREATE OR REPLACE FUNCTION public.dwh_authenticate_user(
  p_username text,
  p_password text
)
RETURNS TABLE (
  id text,
  username text,
  role text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  RETURN QUERY
  SELECT
    u.id::text AS id,
    u.username::text AS username,
    u.role::text AS role
  FROM public.users u
  WHERE u.username = trim(p_username)
    AND (
      -- Kompatibel dengan password bcrypt jika sudah di-hash
      (u.password LIKE '$2%' AND u.password = crypt(p_password, u.password))
      -- Kompatibilitas sementara untuk data password existing sebelum migrasi ke Auth / hash
      OR (u.password NOT LIKE '$2%' AND u.password = p_password)
    )
  LIMIT 1;
END;
$$;

-- 2. Ambil daftar plant aktif milik user
CREATE OR REPLACE FUNCTION public.dwh_get_my_plant_access(
  p_user_id text
)
RETURNS TABLE (
  plant_code text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT upa.plant_code
  FROM public.user_plant_access upa
  WHERE upa.user_id::text = p_user_id
    AND upa.is_active = true
  ORDER BY upa.plant_code;
$$;

-- 3. Ubah akses plant user — validasi SuperAdmin dilakukan di sisi server
CREATE OR REPLACE FUNCTION public.dwh_set_user_plant_access(
  p_acting_user_id text,
  p_target_user_id text,
  p_plant_codes text[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acting_role text;
  v_target_user_id_raw text;
  v_code text;
  v_user_id_type text;
  v_is_active boolean;
BEGIN
  -- Pastikan pelaku adalah SuperAdmin
  SELECT u.role::text INTO v_acting_role
  FROM public.users u
  WHERE u.id::text = p_acting_user_id
  LIMIT 1;

  IF v_acting_role IS DISTINCT FROM 'SuperAdmin' THEN
    RAISE EXCEPTION 'Akses ditolak: hanya SuperAdmin yang berwenang mengubah akses plant user.';
  END IF;

  -- Validasi target user ada
  SELECT u.id::text INTO v_target_user_id_raw
  FROM public.users u
  WHERE u.id::text = p_target_user_id
  LIMIT 1;

  IF v_target_user_id_raw IS NULL THEN
    RAISE EXCEPTION 'User tujuan tidak ditemukan.';
  END IF;

  -- Deteksi tipe kolom user_id pada user_plant_access agar cast aman
  SELECT format_type(a.atttypid, a.atttypmod)
  INTO v_user_id_type
  FROM pg_attribute a
  WHERE a.attrelid = 'public.user_plant_access'::regclass
    AND a.attname = 'user_id';

  -- Perbarui status PWK dan BDG berdasarkan checklist
  FOREACH v_code IN ARRAY ARRAY['PWK', 'BDG'] LOOP
    v_is_active := COALESCE(v_code = ANY(p_plant_codes), false);
    EXECUTE format(
      $sql$
        INSERT INTO public.user_plant_access (user_id, plant_code, is_active, updated_at)
        VALUES ($1::%s, $2, $3, now())
        ON CONFLICT (user_id, plant_code)
        DO UPDATE SET is_active = EXCLUDED.is_active, updated_at = now()
      $sql$,
      v_user_id_type
    )
    USING v_target_user_id_raw, v_code, v_is_active;
  END LOOP;
END;
$$;

-- Hak eksekusi RPC untuk client Supabase
GRANT EXECUTE ON FUNCTION public.dwh_authenticate_user(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dwh_get_my_plant_access(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dwh_set_user_plant_access(text, text, text[]) TO anon, authenticated;

COMMIT;
