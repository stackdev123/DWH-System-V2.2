-- ============================================================================
-- 02_create_bandung_tables.sql
-- TUJUAN: Membuat tabel operasional Bandung (suffix _bdg) dalam kondisi KOSONG
--         dengan struktur identik terhadap tabel Purwakarta (PWK).
-- AMAN:   TIDAK mengubah nama, struktur, ataupun data tabel Purwakarta.
--         TIDAK menyalin data operasional Purwakarta ke Bandung.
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
  v_col record;
  v_seq_name text;
  v_new_seq text;
  v_fk record;
  v_ref_bdg text;
  v_fk_def text;
  v_new_fk_name text;
BEGIN
  -- 1. Buat tabel *_bdg dari tabel existing PWK (LIKE termasuk default, constraint, index)
  FOREACH v_src IN ARRAY v_src_tables LOOP
    v_dst := v_src || '_bdg';

    IF to_regclass(format('public.%I', v_src)) IS NULL THEN
      RAISE NOTICE 'Lewati: tabel sumber public.% tidak ditemukan.', v_src;
      CONTINUE;
    END IF;

    IF to_regclass(format('public.%I', v_dst)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE public.%I (LIKE public.%I INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)',
        v_dst,
        v_src
      );
      RAISE NOTICE 'Dibuat: public.% (kosong, identik dengan public.%)', v_dst, v_src;
    ELSE
      RAISE NOTICE 'Sudah ada: public.% (tidak diubah)', v_dst;
    END IF;

    -- 2. Pisahkan sequence default agar BDG TIDAK berbagi sequence dengan PWK
    FOR v_col IN
      SELECT
        a.attname AS col_name,
        pg_get_expr(ad.adbin, ad.adrelid) AS col_default
      FROM pg_attribute a
      JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
      WHERE a.attrelid = to_regclass(format('public.%I', v_dst))
        AND a.attnum > 0
        AND NOT a.attisdropped
        AND pg_get_expr(ad.adbin, ad.adrelid) LIKE 'nextval(%'
    LOOP
      v_seq_name := substring(v_col.col_default from 'nextval\(''([^'']+)''');
      v_new_seq := format('%s_%s_seq', v_dst, v_col.col_name);

      IF v_seq_name IS NOT NULL AND v_seq_name NOT LIKE '%_bdg_%' THEN
        IF to_regclass(format('public.%I', v_new_seq)) IS NULL THEN
          EXECUTE format('CREATE SEQUENCE public.%I START WITH 1 INCREMENT BY 1', v_new_seq);
        END IF;
        EXECUTE format(
          'ALTER SEQUENCE public.%I OWNED BY public.%I.%I',
          v_new_seq, v_dst, v_col.col_name
        );
        EXECUTE format(
          'ALTER TABLE public.%I ALTER COLUMN %I SET DEFAULT nextval(''public.%I''::regclass)',
          v_dst, v_col.col_name, v_new_seq
        );
        RAISE NOTICE 'Sequence terpisah dibuat: public.% untuk public.%.%', v_new_seq, v_dst, v_col.col_name;
      END IF;
    END LOOP;
  END LOOP;

  -- 3. Duplikasi seluruh Foreign Key dari tabel PWK ke tabel *_bdg,
  --    dan arahkan FK operasional ke tabel *_bdg (BUKAN ke tabel PWK).
  FOR v_fk IN
    SELECT
      src.relname AS src_table,
      con.conname AS fk_name,
      ref.relname AS ref_table,
      pg_get_constraintdef(con.oid) AS fk_def
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = src.relnamespace
    JOIN pg_class ref ON ref.oid = con.confrelid
    WHERE n.nspname = 'public'
      AND con.contype = 'f'
      AND src.relname = ANY(v_src_tables)
  LOOP
    v_dst := v_fk.src_table || '_bdg';

    IF to_regclass(format('public.%I', v_dst)) IS NULL THEN
      CONTINUE;
    END IF;

    v_new_fk_name := left(v_fk.fk_name || '_bdg', 63);

    -- Lewati jika FK dengan nama ini sudah ada di tabel Bandung
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = to_regclass(format('public.%I', v_dst))
        AND conname = v_new_fk_name
    ) THEN
      CONTINUE;
    END IF;

    v_fk_def := v_fk.fk_def;
    v_ref_bdg := v_fk.ref_table || '_bdg';

    -- Jika tabel referensi adalah tabel operasional PWK, redirect FK ke versi *_bdg
    IF v_fk.ref_table = ANY(v_src_tables) AND to_regclass(format('public.%I', v_ref_bdg)) IS NOT NULL THEN
      v_fk_def := regexp_replace(
        v_fk_def,
        format('REFERENCES\s+(public\.)?"?%s"?\s*\(', v_fk.ref_table),
        format('REFERENCES public.%I(', v_ref_bdg),
        'i'
      );
    END IF;

    EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s', v_dst, v_new_fk_name, v_fk_def);
    RAISE NOTICE 'FK dibuat pada public.%: % -> %', v_dst, v_new_fk_name, v_fk_def;
  END LOOP;

  -- 4. Peringatan jika ada tabel operasional tambahan di schema public
  FOR v_col IN
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name NOT IN (
        'users', 'user_plant_access',
        'products', 'stock_items', 'logs', 'simple_master_items', 'simple_transactions', 'opname_requests',
        'products_bdg', 'stock_items_bdg', 'logs_bdg', 'simple_master_items_bdg', 'simple_transactions_bdg', 'opname_requests_bdg'
      )
      AND table_name NOT LIKE '%_bdg'
    ORDER BY table_name
  LOOP
    RAISE NOTICE 'PERHATIAN: Tabel tambahan ditemukan (belum diduplikasi otomatis): public.%. Review apakah perlu versi %_bdg.',
      v_col.table_name, v_col.table_name;
  END LOOP;
END $$;

COMMIT;
