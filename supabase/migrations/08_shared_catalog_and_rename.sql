-- ============================================================================
-- 08_shared_catalog_and_rename.sql
-- TUJUAN:
--   1. Mendukung Opsi 1 (Katalog Master Data Bersama, Saldo Terpisah Per Plant):
--      - public.products menjadi sumber katalog tunggal (id, name, category, unit, is_active)
--        sekaligus tetap menyimpan saldo milik PWK (initial_stock, safety_stock, stock).
--      - public.products_bdg menyimpan saldo terpisah milik BDG.
--      - public.simple_master_items menjadi katalog tunggal MT/GA/HR
--        sekaligus menyimpan initial_stock milik PWK.
--      - public.simple_master_items_bdg menyimpan initial_stock terpisah milik BDG.
--   2. Membuat RPC atomik public.dwh_rename_product_cascade(...) agar perubahan nama
--      produk di Master Data otomatis ikut memperbarui:
--      - products & products_bdg
--      - stock_items & stock_items_bdg
--      - logs & logs_bdg
--      - opname_requests & opname_requests_bdg
--      dalam satu transaksi database.
--
-- CATATAN:
--   - Aman dijalankan berulang kali (idempotent).
--   - TIDAK mengubah saldo (initial_stock, safety_stock, stock) PWK maupun BDG.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- BAGIAN A: Backfill Aman Katalog BDG -> Katalog Bersama (saldo PWK tetap 0)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.products') IS NOT NULL
     AND to_regclass('public.products_bdg') IS NOT NULL THEN
    INSERT INTO public.products (id, name, category, unit, initial_stock, safety_stock, stock, is_active)
    SELECT
      b.id,
      b.name,
      b.category,
      b.unit,
      0,
      0,
      0,
      COALESCE(b.is_active, true)
    FROM public.products_bdg b
    WHERE NOT EXISTS (
      SELECT 1 FROM public.products p WHERE p.id = b.id
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  IF to_regclass('public.simple_master_items') IS NOT NULL
     AND to_regclass('public.simple_master_items_bdg') IS NOT NULL THEN
    INSERT INTO public.simple_master_items (name, unit, module, initial_stock)
    SELECT
      b.name,
      b.unit,
      b.module,
      0
    FROM public.simple_master_items_bdg b
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.simple_master_items s
      WHERE lower(trim(s.name)) = lower(trim(b.name))
        AND s.module = b.module
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- BAGIAN B: RPC Atomik Rename Produk (Cascade ke Kedua Plant: PWK & BDG)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dwh_rename_product_cascade(
  p_product_id text,
  p_old_name text,
  p_new_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id text := trim(COALESCE(p_product_id, ''));
  v_old text := trim(COALESCE(p_old_name, ''));
  v_new text := trim(COALESCE(p_new_name, ''));
  v_old_lower text := lower(trim(COALESCE(p_old_name, '')));
  v_count bigint := 0;
  v_summary jsonb := '{}'::jsonb;
BEGIN
  IF v_id = '' OR v_old = '' OR v_new = '' THEN
    RAISE EXCEPTION 'Parameter product_id, old_name, dan new_name wajib diisi.';
  END IF;

  IF v_old = v_new THEN
    RETURN jsonb_build_object('status', 'unchanged', 'product_id', v_id, 'name', v_new);
  END IF;

  -- 1. Update katalog utama PWK
  IF to_regclass('public.products') IS NOT NULL THEN
    UPDATE public.products
    SET name = v_new
    WHERE id = v_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{products}', to_jsonb(v_count));
  END IF;

  -- 2. Update metadata nama di tabel saldo BDG (saldo BDG tidak diubah)
  IF to_regclass('public.products_bdg') IS NOT NULL THEN
    UPDATE public.products_bdg
    SET name = v_new
    WHERE id = v_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{products_bdg}', to_jsonb(v_count));
  END IF;

  -- 3. Update stock_items (PWK)
  IF to_regclass('public.stock_items') IS NOT NULL THEN
    UPDATE public.stock_items
    SET product_name = v_new
    WHERE product_id = v_id
       OR lower(trim(product_name)) = v_old_lower;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{stock_items}', to_jsonb(v_count));
  END IF;

  -- 4. Update stock_items_bdg (BDG)
  IF to_regclass('public.stock_items_bdg') IS NOT NULL THEN
    UPDATE public.stock_items_bdg
    SET product_name = v_new
    WHERE product_id = v_id
       OR lower(trim(product_name)) = v_old_lower;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{stock_items_bdg}', to_jsonb(v_count));
  END IF;

  -- 5. Update logs (PWK)
  IF to_regclass('public.logs') IS NOT NULL THEN
    UPDATE public.logs
    SET product_name = v_new
    WHERE lower(trim(product_name)) = v_old_lower;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{logs}', to_jsonb(v_count));
  END IF;

  -- 6. Update logs_bdg (BDG)
  IF to_regclass('public.logs_bdg') IS NOT NULL THEN
    UPDATE public.logs_bdg
    SET product_name = v_new
    WHERE lower(trim(product_name)) = v_old_lower;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{logs_bdg}', to_jsonb(v_count));
  END IF;

  -- 7. Update opname_requests (PWK)
  IF to_regclass('public.opname_requests') IS NOT NULL THEN
    UPDATE public.opname_requests
    SET product_name = v_new
    WHERE product_id = v_id
       OR lower(trim(product_name)) = v_old_lower;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{opname_requests}', to_jsonb(v_count));
  END IF;

  -- 8. Update opname_requests_bdg (BDG)
  IF to_regclass('public.opname_requests_bdg') IS NOT NULL THEN
    UPDATE public.opname_requests_bdg
    SET product_name = v_new
    WHERE product_id = v_id
       OR lower(trim(product_name)) = v_old_lower;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_summary := jsonb_set(v_summary, '{opname_requests_bdg}', to_jsonb(v_count));
  END IF;

  RETURN jsonb_build_object(
    'status', 'updated',
    'product_id', v_id,
    'old_name', v_old,
    'new_name', v_new,
    'rows', v_summary
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.dwh_rename_product_cascade(text, text, text) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- BAGIAN C: Pastikan katalog bersama tetap memicu realtime bila belum aktif
-- (idempotent; aman jika sudah ditambahkan di 06_realtime.sql)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF to_regclass('public.products') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'products'
       ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.products;
    END IF;

    IF to_regclass('public.simple_master_items') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'simple_master_items'
       ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.simple_master_items;
    END IF;
  END IF;
END $$;

COMMIT;
