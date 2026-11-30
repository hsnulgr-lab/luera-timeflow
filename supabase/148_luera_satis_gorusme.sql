-- ============================================================
-- TimeFlow Migration 148: Satış botu · önerilen paket, özet, görüşme anı
-- ============================================================
-- 2026-12-01 · Furkan'a giden "Görüşme ayarlandı" bildirimine:
--   • önerilen paket, • tek cümlelik konuşma özeti,
--   • görüşmeden 15 dk önce ntfy hatırlatması (gorusme_at gerekir).
-- Yalnız satis_adaylari'ya kolon ekler. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS onerilen_paket text,         -- Tek kişilik / Ekip / İşletme
    ADD COLUMN IF NOT EXISTS ozet           text,         -- tek cümle, her kayıtta güncellenir
    ADD COLUMN IF NOT EXISTS gorusme_at     timestamptz;  -- kurulum görüşmesinin anı

COMMIT;

-- Geri alma: ALTER TABLE public.satis_adaylari DROP COLUMN onerilen_paket, DROP COLUMN ozet, DROP COLUMN gorusme_at;
