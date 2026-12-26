-- ============================================================
-- TimeFlow Migration 155: Satış botu · test hesabı işareti
-- ============================================================
-- 2026-12-27 · Karar: otomatik deneme herkese açılıyor; Furkan'ın kendi deneme
-- hesapları gerçek denemelerle karışmasın. İşaret AYRI tabloda durur: hesaba,
-- işletmeye, deneme süresine ve satis_adaylari'na dokunmaz; deneme bitiş mesajı
-- aynen gider, yalnız Furkan'a gelen bildirimin başında "TEST" yazar.
-- Bugüne kadar bottan açılan hesaplar (yalnız Furkan'ın numarasına açıkken,
-- 28 Aralık 2026'dan önce) kendiliğinden işaretlenir; ötekiler
-- ops/satis-hesap.sh isaretle ile elle seçilir. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.satis_test_hesaplari (
    user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.satis_test_hesaplari ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.satis_test_hesaplari FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.satis_test_hesaplari TO service_role;

INSERT INTO public.satis_test_hesaplari (user_id)
SELECT u.id FROM public.satis_adaylari a JOIN auth.users u ON u.id = a.hesap_user_id
WHERE a.hesap_acildi_at < '2026-12-28 00:00+03'
  -- Anahtar herkese açıldıktan sonra çalıştırılırsa gerçek salonu işaretlemesin.
  AND NOT EXISTS (SELECT 1 FROM public.app_secrets s WHERE s.key = 'SATIS_HESAP_OTOMATIK' AND lower(trim(s.value)) IN ('acik', 'açık'))
ON CONFLICT (user_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

SELECT count(*) AS test_isaretli FROM public.satis_test_hesaplari;

-- Geri alma: DROP TABLE public.satis_test_hesaplari;
