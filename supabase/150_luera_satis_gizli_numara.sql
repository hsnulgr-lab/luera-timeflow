-- ============================================================
-- TimeFlow Migration 150: Satış botu · numarası gizli kişi + olay defteri
-- ============================================================
-- 2026-12-03 · Gerçek olay (NUR, @carkcinur): WhatsApp kullanıcı adıyla
-- yazan kişinin numarası gizliydi; bot "numara yok" deyip mesajı sessizce
-- attı, Furkan'a bildirim de gitmedi, sunucu logları boş olduğu için iz de
-- kalmadı.
--   • satis_adaylari.aranacak_telefon : numarası gizli kişinin görüşme için
--     verdiği numara (anahtar "lid:<kimlik>" olur, onu arayamayız).
--   • satis_olaylar : botun takıldığı her an (cevap veremedi, gönderemedi,
--     bekçinin yakaladığı kaçan mesaj). Loglar kaybolsa da iz kalır.
-- Yalnız satis_* tablolarına dokunur. Yeniden çalıştırılabilir.
-- ============================================================

BEGIN;

ALTER TABLE public.satis_adaylari
    ADD COLUMN IF NOT EXISTS aranacak_telefon text;

CREATE TABLE IF NOT EXISTS public.satis_olaylar (
    id          bigserial PRIMARY KEY,
    created_at  timestamptz NOT NULL DEFAULT now(),
    tur         text NOT NULL,          -- numara_yok · kayit · isle · gonderim · kira · bekci
    telefon     text,
    ayrinti     text
);
CREATE INDEX IF NOT EXISTS satis_olaylar_zaman_idx ON public.satis_olaylar (created_at DESC);
CREATE INDEX IF NOT EXISTS satis_olaylar_kisi_idx  ON public.satis_olaylar (telefon, tur, created_at DESC);

ALTER TABLE public.satis_olaylar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.satis_olaylar FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.satis_olaylar TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.satis_olaylar_id_seq TO service_role;

COMMIT;

-- Geri alma:
--   DROP TABLE public.satis_olaylar;
--   ALTER TABLE public.satis_adaylari DROP COLUMN aranacak_telefon;
