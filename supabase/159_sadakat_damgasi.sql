-- ============================================================
-- TimeFlow Migration 159: Sadakat damgası · gelinen her gün bir damga
-- ============================================================
-- 2027-01-01 · Kaynak: docs/sadakat-karti-tasarim/OKU.md
--
-- ── Kusur ───────────────────────────────────────────────────────────────────
-- Damgayı 029'un tetikleyicisi basıyordu: randevu "tamamlandı" olunca +1.
--   • Geri dönüşü yoktu: geri alınan, iptal edilen ya da silinen seansın
--     damgası müşteride kalıyordu.
--   • Randevu başınaydı: aynı gün iki işlem yaptıran müşteri iki damga alıyordu.
--     Kart "ziyaret" diyor, Müşteriler sayfası da aynı günü bir ziyaret sayıyor.
--   • Yalnız durum değişince çalışıyordu: müşterisi sonradan bağlanan bitmiş
--     seans hiç damga almıyordu, yanlış müşteriye yazılan damga orada kalıyordu.
--
-- ── Kural ───────────────────────────────────────────────────────────────────
-- Müşterinin o gün bitmiş en az bir seansı varsa o gün BİR damga eder.
-- Son bitmiş seans da ortadan kalkınca (geri alma, iptal, silme, başka güne ya
-- da başka müşteriye taşıma) o günün damgası geri alınır.
--   • Damgası basılan gün `loyalty_days`e yazılır. Anahtar müşteri + gün olduğu
--     için ikinci damga, iki telefondan aynı anda bitirilse bile basılamaz.
--   • Damga eksiye düşmez. Hediyede harcanmış damganın günü silinmez: seans
--     yeniden bitince karşılıksız yeni damga doğmasın.
--   • Paket seansı ve ücretsiz seans bugünkü gibi damga eder.
--
-- Kural bütün sektörlerde ortaktır (029 gibi). Birikmiş damgalara DOKUNMAZ;
-- eskiden basılmış günler yalnız bir daha basılmasın diye işaretlenir.
-- `reservations.loyalty_counted` artık yazılmaz, kolon durur.
-- Edge function değişmez, yükleme gerekmez.
-- Test ve kuru koşu: supabase/tests/159_sadakat_damgasi_regression.sql
-- ============================================================

BEGIN;

-- Önce eski kural durur: aşağıdaki işaretleme sürerken damga basılmasın.
DROP TRIGGER IF EXISTS trg_bump_loyalty ON public.reservations;
DROP FUNCTION IF EXISTS public.bump_loyalty();

-- ── Damgası basılmış günler ─────────────────────────────────────────────────
-- İşaretleme yalnız tablo ilk kurulurken yapılır: göç ikinci kez çalışırsa
-- sonradan geri alınmış günleri geri getirmesin.
DO $$
BEGIN
    IF to_regclass('public.loyalty_days') IS NOT NULL THEN
        RETURN;
    END IF;

    CREATE TABLE public.loyalty_days (
        customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
        day         DATE NOT NULL,
        PRIMARY KEY (customer_id, day)
    );

    -- Duruma bakılmaz: geri alınmış ama damgası kalmış eski seans yeniden
    -- bitirilirse ikinci damgayı almasın.
    INSERT INTO public.loyalty_days (customer_id, day)
    SELECT DISTINCT r.customer_id, r.date
      FROM public.reservations r
     WHERE r.loyalty_counted
       AND r.customer_id IS NOT NULL
       AND r.date IS NOT NULL
    ON CONFLICT DO NOTHING;
END;
$$;

-- Yalnız tetikleyici yazar; istemci okumaz da.
ALTER TABLE public.loyalty_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loyalty_days FROM PUBLIC, anon, authenticated;

-- ── Kural ───────────────────────────────────────────────────────────────────
-- AFTER: bir grup seans tek komutla iptal edilince her biri ötekilerin son
-- hâlini görür. Müşteri satırı önce kilitlenir; aynı günün iki seansı aynı anda
-- değişirse sıraya girerler.
CREATE OR REPLACE FUNCTION public.sync_loyalty_day()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_was    BOOLEAN := false;
    v_is     BOOLEAN := false;
    v_stamps INTEGER;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        v_was := COALESCE(OLD.status = 'completed', false) AND OLD.customer_id IS NOT NULL AND OLD.date IS NOT NULL;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        v_is := COALESCE(NEW.status = 'completed', false) AND NEW.customer_id IS NOT NULL AND NEW.date IS NOT NULL;
    END IF;

    -- Aynı müşterinin aynı günü: değişen bir şey yok (not, ödeme, saat).
    IF v_was AND v_is AND OLD.customer_id = NEW.customer_id AND OLD.date = NEW.date THEN
        RETURN NULL;
    END IF;

    IF v_was THEN
        -- İşletme ya da müşteri siliniyorsa satır bulunmaz, geçilir.
        SELECT COALESCE(c.loyalty_stamps, 0) INTO v_stamps
          FROM public.customers c
          JOIN public.organizations o ON o.id = c.organization_id
         WHERE c.id = OLD.customer_id AND c.organization_id = OLD.organization_id
           FOR NO KEY UPDATE OF c;

        IF FOUND AND v_stamps > 0 AND NOT EXISTS (
            SELECT 1 FROM public.reservations r
             WHERE r.customer_id = OLD.customer_id AND r.date = OLD.date AND r.status = 'completed'
        ) THEN
            DELETE FROM public.loyalty_days WHERE customer_id = OLD.customer_id AND day = OLD.date;
            IF FOUND THEN
                UPDATE public.customers SET loyalty_stamps = v_stamps - 1 WHERE id = OLD.customer_id;
            END IF;
        END IF;
    END IF;

    IF v_is THEN
        PERFORM 1 FROM public.customers
          WHERE id = NEW.customer_id AND organization_id = NEW.organization_id
            FOR NO KEY UPDATE;

        IF FOUND THEN
            INSERT INTO public.loyalty_days (customer_id, day) VALUES (NEW.customer_id, NEW.date)
            ON CONFLICT DO NOTHING;
            IF FOUND THEN
                UPDATE public.customers SET loyalty_stamps = COALESCE(loyalty_stamps, 0) + 1 WHERE id = NEW.customer_id;
            END IF;
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_loyalty_day() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_159_loyalty_day ON public.reservations;
CREATE TRIGGER trg_159_loyalty_day
    AFTER INSERT OR UPDATE OF status, customer_id, date OR DELETE ON public.reservations
    FOR EACH ROW
    EXECUTE FUNCTION public.sync_loyalty_day();

COMMIT;
