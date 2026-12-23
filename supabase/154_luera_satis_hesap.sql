-- ============================================================
-- TimeFlow Migration 154: Satış botu · deneme hesabını kendiliğinden açma
-- ============================================================
-- 2026-12-23 · Karar: kişi e-postasını yazıp adresi teyit edince deneme
-- hesabı kendiliğinden açılır, giriş bağlantısı aynı WhatsApp konuşmasına
-- gider. Özellik app_secrets.SATIS_HESAP_OTOMATIK ile açılır (yoksa kapalı).
--   • eposta_teyit    : "adres doğru mu?" diye sorulan e-posta
--   • hesap_damga     : bu adayın açtığı hesabın işareti; hesapta
--                       app_metadata.satis_hesap olarak durur. "Bu hesabı bot
--                       açtı"nın TEK kanıtı: damgasız hesaba bağlantı gitmez.
--   • hesap_user_id   : açılan hesap (kişi başına bir)
--   • hesap_acildi_at : açılış anı (günlük üst sınır buradan sayılır)
--   • baglanti_sayisi : kaç giriş bağlantısı verildi
-- Bağlantının kendisi hiçbir yere YAZILMAZ.
-- Yalnız satis_adaylari'na dokunur. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS eposta_teyit    text,
    ADD COLUMN IF NOT EXISTS hesap_damga     uuid,
    ADD COLUMN IF NOT EXISTS hesap_user_id   uuid,
    ADD COLUMN IF NOT EXISTS hesap_acildi_at timestamptz,
    ADD COLUMN IF NOT EXISTS baglanti_sayisi integer NOT NULL DEFAULT 0;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Geri alma (önce SATIS_HESAP_OTOMATIK kapatılır):
--   ALTER TABLE public.satis_adaylari DROP COLUMN eposta_teyit, DROP COLUMN hesap_damga,
--     DROP COLUMN hesap_user_id, DROP COLUMN hesap_acildi_at, DROP COLUMN baglanti_sayisi;
