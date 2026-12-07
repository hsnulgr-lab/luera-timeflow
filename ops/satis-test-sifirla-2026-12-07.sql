-- Satış botu · Furkan'ın kendi test konuşmasını sıfırla (2026-12-07)
-- ============================================================
-- Silmez, ARŞİVLER: 905468158380'in aday kaydı ve mesajları
-- "arsiv-2026-12-07:905468158380" anahtarına taşınır. Böylece bot bir sonraki
-- mesajda konuşmayı sıfırdan başlar (eski botun bağlantı/görüşme mesajlarını
-- görmez). Mesaj kimlikleri (provider_msg_id) yerinde kaldığı için bekçi eski
-- mesajları "kaçan mesaj" sanıp yeniden cevaplamaz.
-- satis_turlar (maliyet) ve satis_olaylar dokunulmaz.
-- ============================================================

BEGIN;

UPDATE public.satis_adaylari
   SET telefon = 'arsiv-2026-12-07:905468158380', updated_at = now()
 WHERE telefon = '905468158380';

UPDATE public.satis_mesajlar
   SET telefon = 'arsiv-2026-12-07:905468158380'
 WHERE telefon = '905468158380';

SELECT 'aday' AS ne, count(*) FROM public.satis_adaylari WHERE telefon = 'arsiv-2026-12-07:905468158380'
UNION ALL
SELECT 'mesaj', count(*) FROM public.satis_mesajlar WHERE telefon = 'arsiv-2026-12-07:905468158380';

COMMIT;

-- Geri alma (yeni test konuşması yoksa):
--   UPDATE public.satis_adaylari SET telefon = '905468158380' WHERE telefon = 'arsiv-2026-12-07:905468158380';
--   UPDATE public.satis_mesajlar SET telefon = '905468158380' WHERE telefon = 'arsiv-2026-12-07:905468158380';
