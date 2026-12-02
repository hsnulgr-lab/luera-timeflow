-- ============================================================
-- TimeFlow Migration 149: Satış botu · sıcak aday, yeni konuşma, takip
-- ============================================================
-- 2026-12-03 · Gerçek konuşmadan (Işıl, 2 Aralık): sıcak aday görüşme saati
-- vermeden sustu, Furkan'a bildirim gitmedi, 7 saat sonra fark edildi.
--   • sicak_bildirildi_at : "Sıcak aday" bildirimi bir kez gider.
--   • takip_at            : cevapsız kalan kişiye TEK takip mesajı gitti.
-- Yalnız satis_adaylari'ya kolon ekler. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS sicak_bildirildi_at timestamptz,
    ADD COLUMN IF NOT EXISTS takip_at            timestamptz;

CREATE INDEX IF NOT EXISTS satis_adaylari_takip_idx
    ON public.satis_adaylari (son_mesaj_at) WHERE takip_at IS NULL;

COMMIT;

-- Geri alma: ALTER TABLE public.satis_adaylari DROP COLUMN sicak_bildirildi_at, DROP COLUMN takip_at;
