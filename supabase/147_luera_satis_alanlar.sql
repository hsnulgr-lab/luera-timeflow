-- ============================================================
-- TimeFlow Migration 147: Satış botu · yeni aday alanları + otomatik mesaj
-- ============================================================
-- 2026-12-01 · "TimeFlow WhatsApp Botu · Bilgi ve Kurallar" belgesinden:
--   • Takip tablosu alanları: salon sahibi mi, şu an ne kullanıyor, en büyük
--     dert, kayıp nedeni.
--   • Aşamalar: görüşme ayarlandı, deneme, kayıp, salon sahibi değil.
--   • Meta'nın reklam karşılama mesajı Luera hattından kendiliğinden gider;
--     "Furkan elle yazdı" sayılmasın diye ayrı tür: yon = 'otomatik'.
--
-- Yalnız 146'nın satis_* tablolarına dokunur. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS salon_sahibi text,   -- evet / hayır / belirsiz
    ADD COLUMN IF NOT EXISTS kullandigi   text,   -- defter, telefon, başka program
    ADD COLUMN IF NOT EXISTS dert         text,   -- gelmeyen müşteri, telefon, seans takibi…
    ADD COLUMN IF NOT EXISTS kayip_nedeni text;   -- fiyat, Android, vakit yok…

ALTER TABLE public.satis_adaylari DROP CONSTRAINT IF EXISTS satis_adaylari_durum_check;
ALTER TABLE public.satis_adaylari ADD CONSTRAINT satis_adaylari_durum_check
    CHECK (durum IN ('yeni', 'bilgi_tamam', 'devredildi', 'gorusme', 'deneme', 'musteri',
                     'kayip', 'ilgisiz', 'salon_sahibi_degil'));

ALTER TABLE public.satis_mesajlar DROP CONSTRAINT IF EXISTS satis_mesajlar_yon_check;
ALTER TABLE public.satis_mesajlar ADD CONSTRAINT satis_mesajlar_yon_check
    CHECK (yon IN ('in', 'out', 'furkan', 'otomatik'));

COMMIT;

-- Geri alma: yeni kolonlar boş kalsa da zararsız. Kısıtları 146'daki hâline
-- döndürmeden önce 'otomatik' / yeni durumlu satırları güncelle.
