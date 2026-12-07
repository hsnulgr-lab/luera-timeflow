-- Satış botu · 7 Aralık telefon denemelerinin iki kaydını arşivle (2026-12-08)
-- ============================================================
-- Silmez, ARŞİVLER: Furkan'ın iki deneme numarası (905468158380 ve
-- 905426026048) "arsiv-2026-12-08:<numara>" anahtarına taşınır. Bot bir sonraki
-- mesajda konuşmayı sıfırdan başlar. provider_msg_id yerinde kaldığı için
-- bekçi eski mesajları yeniden cevaplamaz. satis_turlar / satis_olaylar dokunulmaz.
-- ============================================================

BEGIN;

UPDATE public.satis_adaylari
   SET telefon = 'arsiv-2026-12-08:' || telefon, updated_at = now()
 WHERE telefon IN ('905468158380', '905426026048');

UPDATE public.satis_mesajlar
   SET telefon = 'arsiv-2026-12-08:' || telefon
 WHERE telefon IN ('905468158380', '905426026048');

SELECT 'aday' AS ne, count(*) FROM public.satis_adaylari WHERE telefon LIKE 'arsiv-2026-12-08:%'
UNION ALL
SELECT 'mesaj', count(*) FROM public.satis_mesajlar WHERE telefon LIKE 'arsiv-2026-12-08:%';

COMMIT;

-- Geri alma (yeni test konuşması yoksa):
--   UPDATE public.satis_adaylari SET telefon = replace(telefon, 'arsiv-2026-12-08:', '') WHERE telefon LIKE 'arsiv-2026-12-08:%';
--   UPDATE public.satis_mesajlar SET telefon = replace(telefon, 'arsiv-2026-12-08:', '') WHERE telefon LIKE 'arsiv-2026-12-08:%';
