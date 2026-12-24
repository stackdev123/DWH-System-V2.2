-- ============================================================================
-- 06_realtime.sql
-- TUJUAN: Mendaftarkan seluruh tabel Bandung (*_bdg) dan user_plant_access
--         ke publication supabase_realtime agar perubahan data real-time
--         dan pencabutan akses plant langsung diterima oleh klien aktif.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_tables text[] := ARRAY[
    'products_bdg',
    'stock_items_bdg',
    'logs_bdg',
    'simple_master_items_bdg',
    'simple_transactions_bdg',
    'opname_requests_bdg',
    'user_plant_access'
  ];
  v_tbl text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE NOTICE 'Publication supabase_realtime tidak ditemukan. Lewati pendaftaran realtime.';
    RETURN;
  END IF;

  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF to_regclass(format('public.%I', v_tbl)) IS NULL THEN
      RAISE NOTICE 'Lewati realtime: public.% belum ada.', v_tbl;
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = v_tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
      RAISE NOTICE 'Ditambahkan ke supabase_realtime: public.%', v_tbl;
    ELSE
      RAISE NOTICE 'Sudah terdaftar di supabase_realtime: public.%', v_tbl;
    END IF;
  END LOOP;
END $$;

COMMIT;
