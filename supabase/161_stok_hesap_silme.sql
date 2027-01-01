-- ============================================================
-- TimeFlow Migration 161: Hesap silme, stok hareketi olan işletmede DÜŞMÜYOR
-- ============================================================
-- 2027-01-01 · 158'in canlı kuru koşusunda bulundu (regresyon adım 13):
--
--   insert or update on table "stock_movements" violates foreign key
--   constraint "stock_movements_created_by_fkey"
--
-- Sebep: 158'in silme tetikleyicileri, silinen seansın ve tahsilatın stok
-- satırını "rafa döndü" diye damgalıyor. Kullanıcı ZİNCİRLEME silinirken o
-- satır artık var olmayan kullanıcıyı (ya da işletmeyi) gösteriyor; aynı
-- işlemde ikinci kez değişen satırın bütün yabancı anahtarları yeniden
-- denetlendiği için BÜTÜN silme geri sarılıyor. 119'un stoktaki eşi.
-- Yerel deneme görmedi: anahtarların kuruluş sırası üretimden farklıydı.
--
-- Düzeltme, yalnız iki fonksiyonun gövdesi:
--   • İşletme ya da sahibi siliniyorsa stoğa dokunulmaz (hareketler de gider).
--   • İşletme duruyor, yalnız seansı yazan kişi siliniyorsa malzeme yine
--     döner; satırdaki silinmiş kişi boşaltılır.
-- Tablo, politika ve tetikleyiciler değişmiyor.
-- ============================================================

BEGIN;

-- İşletme duruyor mu, yoksa kendisi ya da sahibi mi siliniyor?
CREATE OR REPLACE FUNCTION public.stock_org_stays(p_org UUID)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.organizations o
         WHERE o.id = p_org
           AND (o.owner_id IS NULL OR EXISTS (SELECT 1 FROM auth.users u WHERE u.id = o.owner_id)));
$$;

CREATE OR REPLACE FUNCTION public.stock_release_session()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF public.stock_org_stays(OLD.organization_id) THEN
        UPDATE public.stock_movements m
           SET voided_at = now(), created_by = (SELECT u.id FROM auth.users u WHERE u.id = m.created_by)
         WHERE m.reservation_id = OLD.id AND m.type = 'usage' AND m.voided_at IS NULL;
    END IF;
    RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.stock_follow_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- Düzeltilen tahsilatın satışı yeni kayda geçer, stok oynamaz.
        IF NEW.corrected_from IS NOT NULL THEN
            UPDATE public.stock_movements SET payment_id = NEW.id WHERE payment_id = NEW.corrected_from;
            RETURN NULL;
        END IF;
        INSERT INTO public.stock_movements (organization_id, product_id, type, delta, note, payment_id, created_by, created_at)
        SELECT NEW.organization_id, p.id, 'sale', -1, left(concat_ws(' · ', 'Kasa', NULLIF(btrim(NEW.description), '')), 200), NEW.id, auth.uid(), clock_timestamp()
          FROM public.products p
         WHERE p.id = NEW.product_id AND p.organization_id = NEW.organization_id
           AND p.tracks_stock IS NOT FALSE AND p.is_active IS NOT FALSE
           AND NEW.type = 'product' AND NEW.reservation_id IS NULL;
        RETURN NULL;
    END IF;

    -- Silindi ya da geri alındı: ürün rafa döner.
    IF public.stock_org_stays(OLD.organization_id) THEN
        UPDATE public.stock_movements m
           SET voided_at = now(), created_by = (SELECT u.id FROM auth.users u WHERE u.id = m.created_by)
         WHERE m.payment_id = OLD.id AND m.type = 'sale' AND m.voided_at IS NULL;
    END IF;
    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.stock_org_stays(UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_release_session() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_follow_payment() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

-- Doğrulama: supabase/tests/158_stok_otomatik_regression.sql (ROLLBACK) bu
-- göçle birlikte "regression: ok" demeli. Geri alma: 158'deki iki gövde.
