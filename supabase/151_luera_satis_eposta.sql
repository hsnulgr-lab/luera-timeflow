-- ============================================================
-- TimeFlow Migration 151: Satış botu · kartsız deneme için e-posta
-- ============================================================
-- 2026-12-07 · Karar: bot denemek isteyene satın alma bağlantısı yollamaz;
-- e-posta adresini ister. E-posta gelince Furkan'a "Sıcak aday · deneme
-- istiyor" bildirimi gider (salon adı, telefon, e-posta), Furkan hesabı
-- açıp uygulama linkini WhatsApp'tan gönderir.
--   • satis_adaylari.eposta : adayın deneme hesabı için verdiği e-posta.
-- Yalnız satis_* tablolarına dokunur. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS eposta text;

COMMIT;

-- Geri alma:
--   ALTER TABLE public.satis_adaylari DROP COLUMN eposta;
