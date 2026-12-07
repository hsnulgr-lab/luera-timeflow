-- Satış botu · Furkan'ın K1 deneme konuşmasını arşivle (2026-12-08, ikinci)
-- ============================================================
-- Silmez, ARŞİVLER: 905468158380'in kaydı ve mesajları
-- "arsiv-2026-12-08b:905468158380" anahtarına taşınır; bot bir sonraki mesajda
-- yeni müşteri gibi başlar. provider_msg_id yerinde kaldığı için bekçi eski
-- mesajları yeniden cevaplamaz. satis_turlar / satis_olaylar dokunulmaz.
-- ============================================================

BEGIN;

UPDATE public.satis_adaylari
   SET telefon = 'arsiv-2026-12-08b:' || telefon, updated_at = now()
 WHERE telefon = '905468158380';

UPDATE public.satis_mesajlar
   SET telefon = 'arsiv-2026-12-08b:' || telefon
 WHERE telefon = '905468158380';

SELECT 'aday' AS ne, count(*) FROM public.satis_adaylari WHERE telefon = 'arsiv-2026-12-08b:905468158380'
UNION ALL
SELECT 'mesaj', count(*) FROM public.satis_mesajlar WHERE telefon = 'arsiv-2026-12-08b:905468158380';

COMMIT;

-- Geri alma (yeni test konuşması yoksa):
--   UPDATE public.satis_adaylari SET telefon = '905468158380' WHERE telefon = 'arsiv-2026-12-08b:905468158380';
--   UPDATE public.satis_mesajlar SET telefon = '905468158380' WHERE telefon = 'arsiv-2026-12-08b:905468158380';
