-- ============================================================
-- TimeFlow Migration 152: Satış botu · sorulan sorular
-- ============================================================
-- 2026-12-07 · Karar: bir konuşmada aynı soru iki kez sorulmaz. Botun
-- gönderdiği her mesajdaki soruların konusu (salon_adi, sehir, ekip, sektor,
-- kullandigi, dert, eposta …) burada tutulur; modele "bir daha sorma" diye
-- verilir, kod da tekrar eden soru cümlesini atar.
--   • satis_adaylari.sorulanlar : konu listesi
-- Yalnız satis_* tablolarına dokunur. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS sorulanlar text[] NOT NULL DEFAULT '{}';

COMMIT;

-- Geri alma:
--   ALTER TABLE public.satis_adaylari DROP COLUMN sorulanlar;
