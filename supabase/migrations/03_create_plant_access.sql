-- ============================================================================
-- 03_create_plant_access.sql
-- TUJUAN: Membuat tabel bersama user_plant_access yang kompatibel dengan
--         tipe data public.users.id existing, lalu memberikan akses PWK
--         secara otomatis ke seluruh user existing (HANYA PWK).
-- AMAN:   Tidak mengubah struktur atau isi tabel public.users.
--         Tidak memberikan akses BDG otomatis berdasarkan role.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_user_id_type text;
BEGIN
  -- 1. Pastikan tabel public.users ada dan deteksi tipe kolom id
  SELECT format_type(a.atttypid, a.atttypmod)
  INTO v_user_id_type
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'users'
    AND a.attname = 'id'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_user_id_type IS NULL THEN
    RAISE EXCEPTION 'Tabel public.users atau kolom public.users.id tidak ditemukan. Cek 01_inspect_schema.sql terlebih dahulu.';
  END IF;

  RAISE NOTICE 'Tipe data terdeteksi untuk public.users.id: %', v_user_id_type;

  -- 2. Buat tabel user_plant_access dengan tipe user_id yang persis sama
  IF to_regclass('public.user_plant_access') IS NULL THEN
    EXECUTE format($sql$
      CREATE TABLE public.user_plant_access (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id %s NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        plant_code text NOT NULL CHECK (plant_code IN ('PWK', 'BDG')),
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_plant_access_user_plant_unique UNIQUE (user_id, plant_code)
      )
    $sql$, v_user_id_type);

    RAISE NOTICE 'Tabel public.user_plant_access berhasil dibuat.';
  ELSE
    RAISE NOTICE 'Tabel public.user_plant_access sudah ada (tidak dibuat ulang).';
  END IF;

  -- 3. Index untuk mempercepat lookup akses plant per user
  CREATE INDEX IF NOT EXISTS idx_user_plant_access_user_id
    ON public.user_plant_access (user_id);

  CREATE INDEX IF NOT EXISTS idx_user_plant_access_plant_active
    ON public.user_plant_access (plant_code, is_active);

  -- 4. Backfill seluruh user existing agar otomatis memiliki akses PWK saja
  --    (Idempotent: ON CONFLICT DO NOTHING agar tidak menimpa pengaturan manual)
  INSERT INTO public.user_plant_access (user_id, plant_code, is_active)
  SELECT u.id, 'PWK', true
  FROM public.users u
  ON CONFLICT (user_id, plant_code) DO NOTHING;

  RAISE NOTICE 'Backfill selesai: seluruh user existing telah dipastikan memiliki akses PWK saja.';
END $$;

-- Trigger updated_at otomatis untuk user_plant_access
CREATE OR REPLACE FUNCTION public.dwh_touch_user_plant_access_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_plant_access_updated_at ON public.user_plant_access;
CREATE TRIGGER trg_user_plant_access_updated_at
  BEFORE UPDATE ON public.user_plant_access
  FOR EACH ROW
  EXECUTE FUNCTION public.dwh_touch_user_plant_access_updated_at();

COMMIT;
