-- ============================================================================
-- 09_superadmin_user_management.sql
-- TUJUAN:
--   RPC server-side agar SuperAdmin dapat mengelola akun user, role fitur,
--   reset password (terenkripsi bcrypt), dan akses plant (PWK / BDG) langsung
--   dari frontend secara aman.
--
--   RPC yang dibuat:
--     1. public.dwh_create_user(...)
--     2. public.dwh_update_user_access(...)
--     3. public.dwh_delete_user(...)
--
-- CATATAN:
--   - Aman dijalankan berulang kali (idempotent).
--   - Validasi role SuperAdmin dilakukan di sisi server.
--   - Password selalu di-hash menggunakan pgcrypto bcrypt (kompatibel dengan
--     dwh_authenticate_user pada migrasi 04).
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Tambah User Baru + Akses Plant
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dwh_create_user(
  p_acting_user_id text,
  p_username text,
  p_password text,
  p_role text,
  p_plant_codes text[]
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
DECLARE
  v_acting_role text;
  v_clean_username text := trim(COALESCE(p_username, ''));
  v_allowed_roles text[] := ARRAY[
    'SuperAdmin', 'Admin', 'AdminPPIC', 'User', 'UserMT', 'UserGA', 'UserHRGA', 'Viewer'
  ];
  v_user_id_type text;
  v_new_user_id text;
  v_code text;
  v_is_active boolean;
BEGIN
  -- Pastikan pelaku adalah SuperAdmin
  SELECT u.role::text INTO v_acting_role
  FROM public.users u
  WHERE u.id::text = p_acting_user_id
  LIMIT 1;

  IF v_acting_role IS DISTINCT FROM 'SuperAdmin' THEN
    RAISE EXCEPTION 'Akses ditolak: hanya SuperAdmin yang berwenang menambah user.';
  END IF;

  IF length(v_clean_username) < 3 THEN
    RAISE EXCEPTION 'Username minimal 3 karakter.';
  END IF;

  IF length(COALESCE(p_password, '')) < 4 THEN
    RAISE EXCEPTION 'Password minimal 4 karakter.';
  END IF;

  IF NOT (p_role = ANY(v_allowed_roles)) THEN
    RAISE EXCEPTION 'Role tidak valid: %', p_role;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.users u WHERE lower(trim(u.username)) = lower(v_clean_username)
  ) THEN
    RAISE EXCEPTION 'Username "%" sudah digunakan.', v_clean_username;
  END IF;

  -- Insert user baru dengan password terenkripsi bcrypt
  INSERT INTO public.users (username, password, role)
  VALUES (v_clean_username, crypt(p_password, gen_salt('bf')), p_role)
  RETURNING users.id::text INTO v_new_user_id;

  -- Deteksi tipe kolom user_id pada user_plant_access agar cast aman
  SELECT format_type(a.atttypid, a.atttypmod)
  INTO v_user_id_type
  FROM pg_attribute a
  WHERE a.attrelid = 'public.user_plant_access'::regclass
    AND a.attname = 'user_id';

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
    USING v_new_user_id, v_code, v_is_active;
  END LOOP;

  RETURN QUERY
  SELECT v_new_user_id, v_clean_username, p_role;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Ubah Role, Akses Plant, dan (Opsional) Reset Password User
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dwh_update_user_access(
  p_acting_user_id text,
  p_target_user_id text,
  p_role text,
  p_plant_codes text[],
  p_new_password text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_acting_role text;
  v_target_user_id_raw text;
  v_allowed_roles text[] := ARRAY[
    'SuperAdmin', 'Admin', 'AdminPPIC', 'User', 'UserMT', 'UserGA', 'UserHRGA', 'Viewer'
  ];
  v_user_id_type text;
  v_code text;
  v_is_active boolean;
BEGIN
  SELECT u.role::text INTO v_acting_role
  FROM public.users u
  WHERE u.id::text = p_acting_user_id
  LIMIT 1;

  IF v_acting_role IS DISTINCT FROM 'SuperAdmin' THEN
    RAISE EXCEPTION 'Akses ditolak: hanya SuperAdmin yang berwenang mengubah akses user.';
  END IF;

  IF NOT (p_role = ANY(v_allowed_roles)) THEN
    RAISE EXCEPTION 'Role tidak valid: %', p_role;
  END IF;

  SELECT u.id::text INTO v_target_user_id_raw
  FROM public.users u
  WHERE u.id::text = p_target_user_id
  LIMIT 1;

  IF v_target_user_id_raw IS NULL THEN
    RAISE EXCEPTION 'User tujuan tidak ditemukan.';
  END IF;

  IF p_new_password IS NOT NULL AND p_new_password <> '' THEN
    IF length(p_new_password) < 4 THEN
      RAISE EXCEPTION 'Password baru minimal 4 karakter.';
    END IF;
    UPDATE public.users
    SET role = p_role,
        password = crypt(p_new_password, gen_salt('bf'))
    WHERE id::text = v_target_user_id_raw;
  ELSE
    UPDATE public.users
    SET role = p_role
    WHERE id::text = v_target_user_id_raw;
  END IF;

  SELECT format_type(a.atttypid, a.atttypmod)
  INTO v_user_id_type
  FROM pg_attribute a
  WHERE a.attrelid = 'public.user_plant_access'::regclass
    AND a.attname = 'user_id';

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

-- ----------------------------------------------------------------------------
-- 3. Hapus User + Akses Plant
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dwh_delete_user(
  p_acting_user_id text,
  p_target_user_id text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_acting_role text;
BEGIN
  SELECT u.role::text INTO v_acting_role
  FROM public.users u
  WHERE u.id::text = p_acting_user_id
  LIMIT 1;

  IF v_acting_role IS DISTINCT FROM 'SuperAdmin' THEN
    RAISE EXCEPTION 'Akses ditolak: hanya SuperAdmin yang berwenang menghapus user.';
  END IF;

  IF p_acting_user_id = p_target_user_id THEN
    RAISE EXCEPTION 'Tidak dapat menghapus akun Anda sendiri yang sedang aktif.';
  END IF;

  DELETE FROM public.user_plant_access
  WHERE user_id::text = p_target_user_id;

  DELETE FROM public.users
  WHERE id::text = p_target_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.dwh_create_user(text, text, text, text, text[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dwh_update_user_access(text, text, text, text[], text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dwh_delete_user(text, text) TO anon, authenticated;

COMMIT;
