-- ============================================================
-- TimeFlow Migration 158: Stok kendiliğinden düşer, geri alınınca döner
-- ============================================================
-- 2027-01-01 · Kaynak: docs/stoklar-tasarim/ARASTIRMA-VE-PLAN.md
--
-- ── Kusur ───────────────────────────────────────────────────────────────────
-- Seans en az 16 yerden bitirilebiliyor; reçete bunların yalnız birinde
-- (kuaför paneli) stoktan düşüyordu. Telefondan alınan ve eski Kasa'dan
-- yapılan satış hiç düşmüyor, geri alınan seansın malzemesi dönmüyordu.
-- Ekran da en çok son 1.000 hareketi toplayabildiği için miktar yanlış
-- çıkıyordu. Kural artık ekranlarda değil, burada.
--
-- ── 1 · İŞLEMDE KULLANILAN (usage) ──────────────────────────────────────────
-- Seans "tamamlandı" olunca, AYNI işlemde, hizmetlerinin reçetesi düşer.
--   • Birden çok hizmet: `custom_fields.hizmetler`, yoksa "A + B" adı.
--   • `custom_fields.kf_sarf` gerçek miktardır, hepsini ezer (0 = kullanılmadı).
--   • Adisyona yazılan malzeme reçetedeki aynı ürünün YERİNE geçer. Telefon
--     yalnız ×1, ×2 yazabiliyor: adetle sayılan üründe adet, ötekilerde (ml,
--     gr, şişe) "bir uygulama", yani reçetedeki miktar.
--   • Seans geri alınır, iptal edilir ya da silinirse malzeme döner.
--   • Biten seansın malzemesi değişirse yalnız DEĞİŞEN ürün düzelir. Göçten
--     önce bitmiş seanslar bu yüzden geriye dönük düşmez.
-- Stoğu tutulmayan ve listeden kaldırılan ürün düşmez.
-- Stok yetmese de seans durmaz; eksiye düşer. Beklenmedik bir hata da seansı
-- durdurmaz ama SESSİZ kalmaz: `stock_failures`a yazılır, Stok sayfası uyarır
-- ve "Yeniden dene" der (`stock_retry`).
--
-- ── 2 · SATILAN (sale) ──────────────────────────────────────────────────────
--   • Adisyondaki ürün, hesap kapanınca (`is_paid`) düşer; hesap yeniden
--     açılınca döner. Masaüstü Kasa, telefon ve eski Kasa aynı yoldan geçer.
--   • Randevusuz ürün satışı (`payments.type = 'product'`) tahsilatla düşer,
--     silinince ya da geri alınınca döner. Tahsilat DÜZELTİLİNCE dönmez.
--   • Eski sekmede açık kalan Kasa aynı satışı bir de kendisi yazarsa o satır
--     atlanır (trg_158_skip_client_sale).
--
-- ── 3 · SAYIM SON SÖZDÜR ────────────────────────────────────────────────────
-- Rafta sayılan miktar gerçektir. Sayımdan ÖNCEYE ait bir hareket sonradan
-- yazılır ya da geri alınırsa farkı o sayım üstlenir, elde kalan değişmez.
-- Dünden kalan seansı bugün bitirmek, bu sabahki sayımı bozmaz. Aynı günün
-- seansı her zaman düşer. Ürünün stoku o gün henüz tutulmuyorsa hiç düşmez.
--
-- ── 4 · HAREKET SİLİNMEZ ────────────────────────────────────────────────────
-- Geri alınan hareket damgalanır (`voided_at`), toplama girmez, uygulamaya
-- gelmez (111'deki tahsilat izinin aynısı). Damgayı yalnız buradaki kurallar
-- ve `stock_undo` / `stock_correct` basar.
--
-- ── 5 · STOKLAR SAYFASI (RAF) ───────────────────────────────────────────────
-- Ürüne kap ölçüsü ("1 şişe = 1.000 ml"), barkod ve son kullanma tarihi gelir.
-- Mal girişi, raf sayımı ve geri alma tek işlemdir: yarısı yazılıp yarısı
-- kalmaz. Biten seansta giden miktar düzeltilince `kf_sarf`a yazılır; yani
-- düzeltme seansın kendisinde durur, sonradan reçete değişse de bozulmaz.
--
-- ── Uygulama sırası ─────────────────────────────────────────────────────────
--   1. staff-api yüklemesi  2. bu göç  3. Coolify Deploy
-- staff-api göçten önce de sonra da çalışır. Masaüstü bu göçten ÖNCE deploy
-- edilmemeli: yeni Kasa ve kuaför paneli stoğu kendileri düşmüyor.
-- Yeniden çalıştırılabilir. Var olan hareketlere dokunmaz.
-- Kuru koşu ve test: supabase/tests/158_stok_otomatik_regression.sql
-- ============================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.stock_movements
         WHERE type = 'sale' AND reservation_id IS NOT NULL
         GROUP BY reservation_id, product_id HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'stock_sale_duplicate_needs_human_decision'
            USING HINT = 'Aynı randevu ve ürün için birden çok satış satırı var. Toplamı koruyarak elle birleştirin, sonra göçü yeniden çalıştırın.';
    END IF;
END $$;

ALTER TABLE public.stock_movements
    ADD COLUMN IF NOT EXISTS voided_at   TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS voided_by   UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS happened_at TIMESTAMPTZ;

COMMENT ON COLUMN public.stock_movements.voided_at IS
    '158 · Dolu = geri alındı; toplama girmez, uygulamaya gelmez. Satır silinmez.';
COMMENT ON COLUMN public.stock_movements.happened_at IS
    '158 · Yalnız sonradan bitirilen geçmiş gün seansında: malzemenin gerçekten gittiği an. Boşsa created_at.';

-- ── Ürünün kabı, barkodu, son tarihi ────────────────────────────────────────
-- `cost` bir birimin (ml, gr, adet) alışıdır; ekranda şişe fiyatı yazılır.
-- Dört basamak 3.000 ml'lik şişede kuruş kaydırıyordu (560 → 560,10).
ALTER TABLE public.products
    ALTER COLUMN cost TYPE NUMERIC(14,6),
    ADD COLUMN IF NOT EXISTS pack_name  TEXT,
    ADD COLUMN IF NOT EXISTS pack_size  NUMERIC(12,2) CHECK (pack_size > 0),
    ADD COLUMN IF NOT EXISTS barcode    TEXT,
    ADD COLUMN IF NOT EXISTS expires_on DATE;
COMMENT ON COLUMN public.products.pack_size IS
    '158 · Bir kapta (pack_name: şişe, tüp, kutu) kaç birim var. Boşsa tek tek alınır.';

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_sale_reservation_product
    ON public.stock_movements (reservation_id, product_id)
    WHERE type = 'sale' AND reservation_id IS NOT NULL;
-- Seans ve tahsilat silinirken (FK SET NULL) tablo baştan sona okunmasın.
CREATE INDEX IF NOT EXISTS idx_stock_moves_reservation
    ON public.stock_movements (reservation_id) WHERE reservation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_moves_payment
    ON public.stock_movements (payment_id) WHERE payment_id IS NOT NULL;

-- Stoktan düşülemeyen seanslar. Boş olması beklenir; doluysa sayfa uyarır.
CREATE TABLE IF NOT EXISTS public.stock_failures (
    reservation_id  UUID PRIMARY KEY REFERENCES public.reservations(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    error           TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stock_failures_org ON public.stock_failures (organization_id);
ALTER TABLE public.stock_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_failures FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.stock_failures TO authenticated, service_role;
DROP POLICY IF EXISTS stock_failures_org_select ON public.stock_failures;
CREATE POLICY stock_failures_org_select ON public.stock_failures
    FOR SELECT TO authenticated USING (organization_id IN (SELECT public.auth_user_org_ids()));

-- ── Damgalı satır uygulamaya gelmez; hareket elle değişmez ve silinmez ──────
DROP POLICY IF EXISTS stock_movements_live_select ON public.stock_movements;
CREATE POLICY stock_movements_live_select ON public.stock_movements
    AS RESTRICTIVE FOR SELECT TO authenticated USING (voided_at IS NULL);

DROP POLICY IF EXISTS stock_movements_live_insert ON public.stock_movements;
CREATE POLICY stock_movements_live_insert ON public.stock_movements
    AS RESTRICTIVE FOR INSERT TO authenticated
    WITH CHECK (voided_at IS NULL AND voided_by IS NULL AND happened_at IS NULL);

DROP POLICY IF EXISTS stock_movements_no_update ON public.stock_movements;
CREATE POLICY stock_movements_no_update ON public.stock_movements
    AS RESTRICTIVE FOR UPDATE TO authenticated USING (false);

DROP POLICY IF EXISTS stock_movements_no_delete ON public.stock_movements;
CREATE POLICY stock_movements_no_delete ON public.stock_movements
    AS RESTRICTIVE FOR DELETE TO authenticated USING (false);

-- ── Küçük okuyucular ────────────────────────────────────────────────────────
-- 60 ya da "60" → 60; eksi, boş ve bozuk değer → NULL.
CREATE OR REPLACE FUNCTION public.stock_number(p_value JSONB)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT CASE
        WHEN p_value #>> '{}' ~ '^\d{1,7}(\.\d+)?$' THEN (p_value #>> '{}')::numeric
    END;
$$;

-- İstemci listeleri `custom_fields`e metin olarak yazıyor ("[{…}]").
CREATE OR REPLACE FUNCTION public.stock_json(p_value JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
    IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN
        RETURN p_value;
    END IF;
    RETURN (p_value #>> '{}')::jsonb;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;   -- bozuk kayıt: çağıran hizmet adına düşer
END;
$$;

-- ── Bir seans hangi üründen ne kadar götürür ────────────────────────────────
-- {"usage": {"<ürün>": 60}, "sale": {"<ürün>": 1}}
CREATE OR REPLACE FUNCTION public.stock_session_lines(
    p_org UUID, p_service TEXT, p_fields JSONB, p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_services JSONB := public.stock_json(p_fields -> 'hizmetler');
    v_exact    JSONB := public.stock_json(p_fields -> 'kf_sarf');
    v_items    JSONB := p_items;
    v_name     TEXT  := btrim(COALESCE(p_service, ''));
    v_out      JSONB;
BEGIN
    IF jsonb_typeof(v_exact) IS DISTINCT FROM 'object' THEN v_exact := '{}'::jsonb; END IF;
    IF jsonb_typeof(v_items) IS DISTINCT FROM 'array' THEN v_items := '[]'::jsonb; END IF;
    IF jsonb_typeof(v_services) IS DISTINCT FROM 'array' THEN v_services := '[]'::jsonb; END IF;

    IF v_services = '[]'::jsonb THEN
        -- Adında " + " geçen gerçek bir hizmet olabilir: önce bütün ad.
        IF EXISTS (SELECT 1 FROM public.services
                    WHERE organization_id = p_org AND btrim(name) = v_name) THEN
            v_services := jsonb_build_array(jsonb_build_object('name', v_name));
        ELSE
            SELECT COALESCE(jsonb_agg(jsonb_build_object('name', btrim(part))), '[]'::jsonb)
              INTO v_services
              FROM regexp_split_to_table(v_name, ' \+ ') AS part
             WHERE btrim(part) <> '';
        END IF;
    END IF;

    WITH picked AS (
        SELECT (SELECT s.recipe
                  FROM public.services s
                 WHERE s.organization_id = p_org
                   AND (s.id::text = line.v ->> 'id' OR btrim(s.name) = btrim(line.v ->> 'name'))
                 ORDER BY (s.id::text IS NOT DISTINCT FROM line.v ->> 'id') DESC,
                          (s.recipe IS DISTINCT FROM '[]'::jsonb) DESC, s.created_at, s.id
                 LIMIT 1) AS recipe
          FROM jsonb_array_elements(v_services) AS line(v)
    ), recipe AS (
        SELECT r.v ->> 'productId' AS pid, NULLIF(sum(public.stock_number(r.v -> 'quantity')), 0) AS qty
          FROM picked,
               jsonb_array_elements(CASE WHEN jsonb_typeof(picked.recipe) = 'array' THEN picked.recipe ELSE '[]'::jsonb END) AS r(v)
         GROUP BY 1
    ), item AS (
        SELECT i.v ->> 'productId' AS pid,
               i.v ->> 'kind' AS kind,
               COALESCE(public.stock_number(i.v -> 'qty'), 1) AS qty,
               COALESCE(public.stock_number(i.v -> 'price'), 0) AS price
          FROM jsonb_array_elements(v_items) AS i(v)
         WHERE i.v ->> 'kind' IN ('material', 'product') AND i.v ->> 'productId' IS NOT NULL
    ), line AS (
        SELECT p.id,
               p.unit,
               public.stock_number(v_exact -> p.id::text) AS exact,
               (SELECT r.qty FROM recipe r WHERE r.pid = p.id::text) AS recipe_qty,
               -- Ücretsiz sarf, eski istemcide `product` diye gelse de malzemedir.
               (SELECT sum(i.qty) FROM item i WHERE i.pid = p.id::text
                   AND (i.kind = 'material' OR (p.kind = 'consumable' AND i.price = 0))) AS used,
               (SELECT sum(i.qty) FROM item i WHERE i.pid = p.id::text
                   AND i.kind = 'product' AND NOT (p.kind = 'consumable' AND i.price = 0)) AS sold
          FROM public.products p
         WHERE p.organization_id = p_org
           AND p.tracks_stock IS NOT FALSE AND p.is_active IS NOT FALSE
           AND (p.id::text IN (SELECT pid FROM recipe)
                OR p.id::text IN (SELECT pid FROM item)
                OR v_exact ? p.id::text)
    ), total AS (
        SELECT l.id, l.sold,
               round(COALESCE(l.exact,
                   CASE
                       WHEN l.used IS NULL THEN l.recipe_qty
                       WHEN btrim(l.unit) IN ('adet', 'tane', 'çift') THEN l.used
                       -- "×1" bir uygulama: bu seansın reçetesi, yoksa ürünün
                       -- salondaki en sık reçete miktarı.
                       ELSE l.used * COALESCE(l.recipe_qty, (
                           SELECT mode() WITHIN GROUP (ORDER BY public.stock_number(r.v -> 'quantity'))
                             FROM public.services s,
                                  jsonb_array_elements(CASE WHEN jsonb_typeof(s.recipe) = 'array' THEN s.recipe ELSE '[]'::jsonb END) AS r(v)
                            WHERE s.organization_id = p_org
                              AND r.v ->> 'productId' = l.id::text
                              AND public.stock_number(r.v -> 'quantity') > 0), 1)
                   END), 2) AS qty
          FROM line l
    )
    SELECT jsonb_build_object(
               'usage', COALESCE(jsonb_object_agg(id, LEAST(qty, 9999999)) FILTER (WHERE qty > 0), '{}'::jsonb),
               'sale',  COALESCE(jsonb_object_agg(id, LEAST(sold, 9999999)) FILTER (WHERE sold > 0), '{}'::jsonb))
      INTO v_out
      FROM total;

    RETURN v_out;
END;
$$;

-- Göçten önce eski Kasa satışı randevuya değil tahsilata bağlıyordu. Hesap
-- yeniden açılır ya da ürünü değişirse o satırın yerini yeni satır alır.
CREATE OR REPLACE FUNCTION public.stock_legacy_sales(p_res public.reservations)
RETURNS SETOF public.stock_movements
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT m.*
      FROM public.payments pay
      JOIN public.stock_movements m ON m.payment_id = pay.id
     WHERE pay.reservation_id IN (SELECT r.id FROM public.reservations r
                                   WHERE r.id = p_res.id OR r.group_id = p_res.group_id)
       AND m.type = 'sale' AND m.reservation_id IS NULL AND m.voided_at IS NULL;
$$;

-- ── Seansın stok satırlarını istenen hâle getirir ───────────────────────────
-- Seans ve ürün başına TEK satır. p_from NULL: bütün satırlar p_to olur.
-- p_from dolu: yalnız ikisi arasında değişen ürünler düzelir.
CREATE OR REPLACE FUNCTION public.stock_session_sync(
    p_res public.reservations, p_type TEXT, p_from JSONB, p_to JSONB
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Europe/Istanbul')::date;
    v_past  TIMESTAMPTZ;   -- geçmiş günün seansı: o günün sonu
    r RECORD;
BEGIN
    IF p_res.date < v_today THEN
        v_past := (p_res.date + 1)::timestamp AT TIME ZONE 'Europe/Istanbul';
    END IF;

    FOR r IN
        SELECT k.pid::uuid AS product_id, (p_to ->> k.pid)::numeric AS qty, m.id
          FROM (SELECT jsonb_object_keys(p_to) AS pid
                UNION
                SELECT jsonb_object_keys(COALESCE(p_from, '{}'::jsonb))
                UNION
                SELECT live.product_id::text FROM public.stock_movements live
                 WHERE p_from IS NULL AND live.reservation_id = p_res.id AND live.type = p_type
                UNION
                SELECT product_id::text FROM public.stock_legacy_sales(p_res)
                 WHERE p_from IS NULL AND p_type = 'sale') k
          LEFT JOIN public.stock_movements m
            ON m.reservation_id = p_res.id AND m.type = p_type AND m.product_id = k.pid::uuid
         WHERE p_from IS NULL OR p_from -> k.pid IS DISTINCT FROM p_to -> k.pid
         ORDER BY 1
    LOOP
        IF p_type = 'sale' THEN
            UPDATE public.stock_movements SET voided_at = clock_timestamp(), voided_by = auth.uid()
             WHERE id IN (SELECT id FROM public.stock_legacy_sales(p_res) WHERE product_id = r.product_id);
        END IF;
        IF r.qty IS NULL THEN
            UPDATE public.stock_movements
               SET voided_at = clock_timestamp(), voided_by = auth.uid()
             WHERE id = r.id AND voided_at IS NULL;
        ELSIF r.id IS NOT NULL THEN
            UPDATE public.stock_movements m
               SET delta = -r.qty,
                   happened_at = CASE WHEN m.voided_at IS NULL THEN m.happened_at ELSE v_past END,
                   -- Yeniden biten seans şimdi düşer. Son sayım seans bitmişken
                   -- yapılıp seans ondan SONRA yanlışlıkla geri alınmışsa
                   -- malzeme o sayımda zaten eksikti: eski saatinde kalır.
                   created_at = CASE
                       WHEN m.voided_at IS NULL OR (
                           SELECT max(c.created_at) > m.created_at AND max(c.created_at) < m.voided_at
                             FROM public.stock_movements c
                            WHERE c.product_id = m.product_id AND c.type = 'count' AND c.voided_at IS NULL
                       ) THEN m.created_at
                       ELSE clock_timestamp() END,
                   voided_at = NULL, voided_by = NULL
             WHERE m.id = r.id AND (m.voided_at IS NOT NULL OR m.delta <> -r.qty);
        ELSIF v_past IS NULL OR EXISTS (
            -- O gün bu ürünün stoku tutuluyor muydu?
            SELECT 1 FROM public.stock_movements s
             WHERE s.product_id = r.product_id AND s.type IN ('in', 'count')
               AND s.voided_at IS NULL AND s.created_at <= v_past
        ) THEN
            INSERT INTO public.stock_movements
                (organization_id, product_id, type, delta, note, reservation_id, created_by, happened_at, created_at)
            VALUES (p_res.organization_id, r.product_id, p_type, -r.qty,
                    left(concat_ws(' · ', NULLIF(btrim(p_res.service), ''), NULLIF(btrim(p_res.customer_name), '')), 200),
                    p_res.id, auth.uid(), v_past, clock_timestamp())
            ON CONFLICT DO NOTHING;
        END IF;
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.stock_follow_session()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_new  JSONB;
    v_old  JSONB;
    v_done BOOLEAN := NEW.status = 'completed';
    v_paid BOOLEAN := COALESCE(NEW.is_paid, false);
    v_was_done BOOLEAN := false;
    v_was_paid BOOLEAN := false;
    v_failed BOOLEAN := EXISTS (SELECT 1 FROM public.stock_failures WHERE reservation_id = NEW.id);
BEGIN
    v_new := public.stock_session_lines(NEW.organization_id, NEW.service, NEW.custom_fields, NEW.adisyon_items);
    IF TG_OP = 'UPDATE' THEN
        v_was_done := OLD.status = 'completed';
        v_was_paid := COALESCE(OLD.is_paid, false);
        -- Daha önce düşülemediyse fark değil, seansın tamamı yazılır (v_old boş).
        IF NOT v_failed THEN
            v_old := public.stock_session_lines(OLD.organization_id, OLD.service, OLD.custom_fields, OLD.adisyon_items);
        END IF;
    END IF;

    IF v_done OR v_was_done THEN
        PERFORM public.stock_session_sync(NEW, 'usage',
            CASE WHEN v_done AND v_was_done THEN v_old -> 'usage' END,
            CASE WHEN v_done THEN v_new -> 'usage' ELSE '{}'::jsonb END);
    END IF;
    IF v_paid OR v_was_paid THEN
        PERFORM public.stock_session_sync(NEW, 'sale',
            CASE WHEN v_paid AND v_was_paid THEN v_old -> 'sale' END,
            CASE WHEN v_paid THEN v_new -> 'sale' ELSE '{}'::jsonb END);
    END IF;
    IF v_failed THEN
        DELETE FROM public.stock_failures WHERE reservation_id = NEW.id;
    END IF;
    RETURN NULL;
EXCEPTION
    -- Yarış: istemci hatayı görür ve yeniden dener.
    WHEN deadlock_detected OR serialization_failure THEN RAISE;
    -- Beklenmedik bir kayıt seansı bitirmeyi ya da tahsilatı engellemesin.
    WHEN OTHERS THEN
        RAISE WARNING '158 stok yazılamadı (randevu %): % %', NEW.id, SQLSTATE, SQLERRM;
        INSERT INTO public.stock_failures (reservation_id, organization_id, error)
        VALUES (NEW.id, NEW.organization_id, SQLSTATE || ' ' || SQLERRM)
        ON CONFLICT (reservation_id) DO UPDATE SET error = EXCLUDED.error, created_at = now();
        RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_158_stock_session_insert ON public.reservations;
CREATE TRIGGER trg_158_stock_session_insert
    AFTER INSERT ON public.reservations
    FOR EACH ROW
    WHEN (NEW.organization_id IS NOT NULL AND (NEW.status = 'completed' OR NEW.is_paid))
    EXECUTE FUNCTION public.stock_follow_session();

DROP TRIGGER IF EXISTS trg_158_stock_session_update ON public.reservations;
CREATE TRIGGER trg_158_stock_session_update
    AFTER UPDATE OF status, is_paid, service, custom_fields, adisyon_items ON public.reservations
    FOR EACH ROW
    WHEN (NEW.organization_id IS NOT NULL
          AND (OLD.status = 'completed' OR NEW.status = 'completed' OR OLD.is_paid OR NEW.is_paid)
          AND (OLD.status IS DISTINCT FROM NEW.status
               OR OLD.is_paid IS DISTINCT FROM NEW.is_paid
               OR OLD.service IS DISTINCT FROM NEW.service
               OR OLD.adisyon_items IS DISTINCT FROM NEW.adisyon_items
               OR OLD.custom_fields -> 'hizmetler' IS DISTINCT FROM NEW.custom_fields -> 'hizmetler'
               OR OLD.custom_fields -> 'kf_sarf' IS DISTINCT FROM NEW.custom_fields -> 'kf_sarf'))
    EXECUTE FUNCTION public.stock_follow_session();

-- Silinen seansın malzemesi döner (157'deki paket hakkı gibi). Satılan ürün
-- müşteride ve parası Kasa'da: o kalır. İşletme siliniyorsa dokunulmaz.
CREATE OR REPLACE FUNCTION public.stock_release_session()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.organization_id) THEN
        UPDATE public.stock_movements SET voided_at = now()
         WHERE reservation_id = OLD.id AND type = 'usage' AND voided_at IS NULL;
    END IF;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_158_stock_session_delete ON public.reservations;
CREATE TRIGGER trg_158_stock_session_delete
    BEFORE DELETE ON public.reservations
    FOR EACH ROW WHEN (OLD.status = 'completed')
    EXECUTE FUNCTION public.stock_release_session();

-- ── Randevusuz ürün satışı ──────────────────────────────────────────────────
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
    UPDATE public.stock_movements SET voided_at = now()
     WHERE payment_id = OLD.id AND type = 'sale' AND voided_at IS NULL;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_158_stock_payment_insert ON public.payments;
CREATE TRIGGER trg_158_stock_payment_insert
    AFTER INSERT ON public.payments
    FOR EACH ROW WHEN (NEW.type = 'product' OR NEW.corrected_from IS NOT NULL)
    EXECUTE FUNCTION public.stock_follow_payment();

DROP TRIGGER IF EXISTS trg_158_stock_payment_void ON public.payments;
CREATE TRIGGER trg_158_stock_payment_void
    AFTER UPDATE OF voided_at ON public.payments
    FOR EACH ROW WHEN (OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL AND NEW.void_reason = 'revert')
    EXECUTE FUNCTION public.stock_follow_payment();

DROP TRIGGER IF EXISTS trg_158_stock_payment_delete ON public.payments;
CREATE TRIGGER trg_158_stock_payment_delete
    BEFORE DELETE ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.stock_follow_payment();

-- Satışı artık yalnız yukarıdaki iki kural yazar. Yenilenmemiş bir sekmedeki
-- eski Kasa, hesabı kapattıktan sonra satışı bir de kendisi yazar; o satır
-- sessizce atlanır, yoksa aynı ürün iki kez düşerdi. Fonksiyon bilerek
-- SECURITY DEFINER değil: kimin yazdığını `current_user` söylüyor.
CREATE OR REPLACE FUNCTION public.stock_skip_client_sale()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF current_user = 'authenticated' THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_158_skip_client_sale ON public.stock_movements;
CREATE TRIGGER trg_158_skip_client_sale
    BEFORE INSERT ON public.stock_movements
    FOR EACH ROW WHEN (NEW.type = 'sale')
    EXECUTE FUNCTION public.stock_skip_client_sale();

-- ── Sayım son sözdür ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.stock_count_absorbs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    r RECORD;
BEGIN
    -- Sayımın farkı yalnız aşağıdaki satırla değişir: zincirleme yürümesin.
    IF TG_OP = 'UPDATE' AND NEW.type = 'count' AND OLD.voided_at IS NOT DISTINCT FROM NEW.voided_at THEN
        RETURN NULL;
    END IF;

    FOR r IN
        SELECT OLD.product_id AS product_id, OLD.id AS id, COALESCE(OLD.happened_at, OLD.created_at) AS at, -OLD.delta AS diff
         WHERE TG_OP <> 'INSERT' AND OLD.voided_at IS NULL
        UNION ALL
        SELECT NEW.product_id, NEW.id, COALESCE(NEW.happened_at, NEW.created_at), NEW.delta
         WHERE TG_OP <> 'DELETE' AND NEW.voided_at IS NULL
    LOOP
        UPDATE public.stock_movements c
           SET delta = c.delta - r.diff
         WHERE c.id = (SELECT n.id FROM public.stock_movements n
                        WHERE n.product_id = r.product_id AND n.type = 'count'
                          AND n.voided_at IS NULL AND n.created_at > r.at AND n.id <> r.id
                        ORDER BY n.created_at, n.id LIMIT 1);
    END LOOP;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_158_count_absorbs ON public.stock_movements;
CREATE TRIGGER trg_158_count_absorbs
    AFTER INSERT OR DELETE OR UPDATE OF delta, voided_at ON public.stock_movements
    FOR EACH ROW EXECUTE FUNCTION public.stock_count_absorbs();

-- ── Uygulamanın çağırdıkları ────────────────────────────────────────────────
-- Ürün başına elde kalan. Yetki RLS'ten gelir.
CREATE OR REPLACE FUNCTION public.stock_levels(p_org UUID)
RETURNS TABLE (product_id UUID, qty NUMERIC, first_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT m.product_id, sum(m.delta), min(m.created_at)
      FROM public.stock_movements m
     WHERE m.organization_id = p_org AND m.voided_at IS NULL
     GROUP BY m.product_id
     ORDER BY m.product_id;
$$;

-- Gün gün ne geldi, ne gitti (salonun günüyle). 'session' biten seansta, 'usage'
-- elle çıkarılandır. Satır sayısı seansla değil ürünle büyür: yoğun salonda da
-- tek sayfa. `happened_at` o günün SONU olduğu için bir saniye geri alınır.
CREATE OR REPLACE FUNCTION public.stock_days(p_org UUID, p_from DATE)
RETURNS TABLE (product_id UUID, day DATE, kind TEXT, n INTEGER, qty NUMERIC)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
    SELECT x.product_id, x.day, x.kind, count(*)::int, sum(x.delta)
      FROM (SELECT m.product_id, m.delta,
                   (COALESCE(m.happened_at - interval '1 second', m.created_at) AT TIME ZONE 'Europe/Istanbul')::date AS day,
                   CASE WHEN m.type = 'usage' AND m.reservation_id IS NOT NULL THEN 'session' ELSE m.type END AS kind
              FROM public.stock_movements m
             WHERE m.organization_id = p_org AND m.voided_at IS NULL
               AND m.created_at >= p_from::timestamp AT TIME ZONE 'Europe/Istanbul') x
     WHERE x.day >= p_from
     GROUP BY 1, 2, 3
     ORDER BY 1, 2, 3;
$$;

-- Sayım: farkı ekrandaki (bayat olabilen) sayı değil, kayıt anı belirler.
-- Fark yoksa da yazılır; sayımın kendisi bilgidir.
CREATE OR REPLACE FUNCTION public.stock_count(p_product UUID, p_counted NUMERIC, p_note TEXT DEFAULT NULL)
RETURNS public.stock_movements
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_org UUID;
    v_row public.stock_movements;
BEGIN
    IF p_counted IS NULL OR p_counted < 0 OR p_counted > 9999999 THEN
        RAISE EXCEPTION 'bad_count' USING ERRCODE = '22023';
    END IF;
    -- Ürün kilitlenir: aynı anda yazılan hareket sayımın önüne ya da arkasına
    -- geçer, ortasında kalmaz.
    SELECT organization_id INTO v_org FROM public.products WHERE id = p_product FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'product_not_found' USING ERRCODE = 'P0002';
    END IF;
    -- Sayım, gördüğü bütün hareketlerin arkasında durur.
    INSERT INTO public.stock_movements (organization_id, product_id, type, delta, note, created_by, created_at)
    SELECT v_org, p_product, 'count', round(p_counted, 2) - COALESCE(sum(m.delta), 0),
           NULLIF(btrim(p_note), ''), auth.uid(),
           GREATEST(clock_timestamp(), max(m.created_at) + interval '1 microsecond')
      FROM public.stock_movements m
     WHERE m.product_id = p_product AND m.voided_at IS NULL
    RETURNING * INTO v_row;
    RETURN v_row;
END;
$$;

-- Raf sayımı: [{"product": "<ürün>", "counted": 12}]. Hepsi ya da hiçbiri.
CREATE OR REPLACE FUNCTION public.stock_count_many(p_counts JSONB)
RETURNS SETOF public.stock_movements
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    r RECORD;
BEGIN
    -- Ürün sırası sabit: iki kişi aynı anda sayarsa birbirini kilitlemez.
    FOR r IN SELECT (c ->> 'product')::uuid AS pid, (c ->> 'counted')::numeric AS counted
               FROM jsonb_array_elements(p_counts) AS c ORDER BY 1
    LOOP
        RETURN NEXT public.stock_count(r.pid, r.counted);
    END LOOP;
END;
$$;

-- Bir ürünün bir hizmette seans başına ne kadar gittiği (0 = bağı kaldır).
-- Ayarlar · Hizmetler'deki reçetenin aynısı; yalnız bu ürünün satırı değişir.
CREATE OR REPLACE FUNCTION public.stock_bind(p_service UUID, p_product UUID, p_qty NUMERIC)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_org    UUID;
    v_recipe JSONB;
    v_qty    NUMERIC := trim_scale(round(p_qty, 2));
BEGIN
    IF v_qty IS NULL OR v_qty < 0 OR v_qty > 9999999 THEN
        RAISE EXCEPTION 'bad_quantity' USING ERRCODE = '22023';
    END IF;
    SELECT organization_id, CASE WHEN jsonb_typeof(recipe) = 'array' THEN recipe ELSE '[]'::jsonb END
      INTO v_org, v_recipe FROM public.services WHERE id = p_service FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'service_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product AND organization_id = v_org) THEN
        RAISE EXCEPTION 'product_not_found' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.services SET recipe = (
        SELECT COALESCE(jsonb_agg(line.v ORDER BY line.i), '[]'::jsonb)
          FROM (SELECT CASE WHEN e.v ->> 'productId' = p_product::text
                            THEN e.v || jsonb_build_object('quantity', v_qty) ELSE e.v END AS v, e.i
                  FROM jsonb_array_elements(v_recipe) WITH ORDINALITY AS e(v, i)
                 WHERE v_qty > 0 OR e.v ->> 'productId' IS DISTINCT FROM p_product::text
                UNION ALL
                SELECT jsonb_build_object('productId', p_product, 'quantity', v_qty), 2147483647
                 WHERE v_qty > 0 AND NOT EXISTS (
                     SELECT 1 FROM jsonb_array_elements(v_recipe) AS o WHERE o ->> 'productId' = p_product::text)) AS line
    ) WHERE id = p_service;
END;
$$;

-- Mal geldi. Satır: {"id": "<hareket>", "product": "<ürün>", "qty": 1000,
-- "cost": 0.56, "expires": "2027-06-01", "new": {ürün bilgisi}, "bind":
-- [{"service": "<hizmet>", "qty": 12}]}. Numaraları ekran verir: bağlantı kopup
-- aynı istek yeniden gelirse mal iki kez girmez. Listeden kaldırılmış ürün,
-- malı gelince listeye döner.
CREATE OR REPLACE FUNCTION public.stock_receive(p_org UUID, p_lines JSONB)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v      JSONB;
    v_new  JSONB;
    v_pid  UUID;
    v_qty  NUMERIC;
BEGIN
    FOR v IN SELECT l FROM jsonb_array_elements(p_lines) AS l ORDER BY l ->> 'product' LOOP
        v_pid := (v ->> 'product')::uuid;
        v_new := v -> 'new';
        v_qty := round((v ->> 'qty')::numeric, 2);
        IF v_qty IS NULL OR v_qty <= 0 OR v_qty > 9999999 THEN
            RAISE EXCEPTION 'bad_quantity' USING ERRCODE = '22023';
        END IF;
        IF jsonb_typeof(v_new) = 'object' THEN
            INSERT INTO public.products (id, organization_id, name, kind, unit, price, category, pack_name, pack_size, barcode)
            VALUES (v_pid, p_org, btrim(v_new ->> 'name'), v_new ->> 'kind', v_new ->> 'unit',
                    COALESCE((v_new ->> 'price')::numeric, 0), NULLIF(btrim(v_new ->> 'category'), ''),
                    NULLIF(btrim(v_new ->> 'packName'), ''), (v_new ->> 'packSize')::numeric, NULLIF(btrim(v_new ->> 'barcode'), ''))
            ON CONFLICT (id) DO NOTHING;
        END IF;
        UPDATE public.products
           SET cost = COALESCE((v ->> 'cost')::numeric, cost),
               expires_on = COALESCE((v ->> 'expires')::date, expires_on),
               is_active = true, tracks_stock = true
         WHERE id = v_pid AND organization_id = p_org;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'product_not_found' USING ERRCODE = 'P0002';
        END IF;
        INSERT INTO public.stock_movements (id, organization_id, product_id, type, delta, created_by, created_at)
        VALUES ((v ->> 'id')::uuid, p_org, v_pid, 'in', v_qty, auth.uid(), clock_timestamp())
        ON CONFLICT (id) DO NOTHING;
        PERFORM public.stock_bind((b ->> 'service')::uuid, v_pid, (b ->> 'qty')::numeric)
           FROM jsonb_array_elements(COALESCE(v -> 'bind', '[]'::jsonb)) AS b;
    END LOOP;
END;
$$;

-- Elle yazılan giriş, çıkış, fire ve sayımı geri alır. Seansa ya da tahsilata
-- bağlı hareket buradan değil, seansın ya da tahsilatın kendisinden döner.
CREATE OR REPLACE FUNCTION public.stock_undo(p_movement UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row public.stock_movements;
BEGIN
    SELECT * INTO v_row FROM public.stock_movements
     WHERE id = p_movement AND organization_id IN (SELECT public.auth_user_org_ids())
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'movement_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF public.has_timeflow_access(v_row.organization_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'subscription_inactive' USING ERRCODE = '42501';
    END IF;
    IF v_row.voided_at IS NOT NULL THEN
        RETURN;   -- ikinci basış hata değil
    END IF;
    IF v_row.reservation_id IS NOT NULL OR v_row.payment_id IS NOT NULL THEN
        RAISE EXCEPTION 'linked_movement' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.stock_movements SET voided_at = now(), voided_by = auth.uid() WHERE id = v_row.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.stock_undo_many(p_movements UUID[])
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
    SELECT public.stock_undo(m) FROM unnest(p_movements) AS m ORDER BY m;
$$;

-- "Gerçekte ne kadardı?" Elle yazılanın miktarı düzelir; 0 geri alır, 0'dan
-- sonra yazılan miktar yeniden geçerli olur. Seansta giden, seansın kendi
-- gerçek miktarına (`kf_sarf`) yazılır. Sayım yeniden sayılarak, satış Kasa'dan
-- düzelir.
CREATE OR REPLACE FUNCTION public.stock_correct(p_movement UUID, p_qty NUMERIC)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row   public.stock_movements;
    v_res   public.reservations;
    v_exact JSONB;
    v_qty   NUMERIC := trim_scale(round(p_qty, 2));
    v_one   JSONB;
BEGIN
    IF v_qty IS NULL OR v_qty < 0 OR v_qty > 9999999 THEN
        RAISE EXCEPTION 'bad_quantity' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_row FROM public.stock_movements
     WHERE id = p_movement AND organization_id IN (SELECT public.auth_user_org_ids());
    IF NOT FOUND THEN
        RAISE EXCEPTION 'movement_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF public.has_timeflow_access(v_row.organization_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'subscription_inactive' USING ERRCODE = '42501';
    END IF;
    IF v_row.type IN ('sale', 'count') OR v_row.payment_id IS NOT NULL THEN
        RAISE EXCEPTION 'linked_movement' USING ERRCODE = 'P0001';
    END IF;

    IF v_row.reservation_id IS NULL THEN
        UPDATE public.stock_movements
           SET delta = CASE WHEN v_qty = 0 THEN delta WHEN type = 'in' THEN v_qty ELSE -v_qty END,
               voided_at = CASE WHEN v_qty = 0 THEN COALESCE(voided_at, now()) END,
               voided_by = CASE WHEN v_qty = 0 THEN auth.uid() END
         WHERE id = v_row.id;
        RETURN;
    END IF;

    -- Kilit sırası seansı bitirmekle aynı: önce randevu, sonra hareket.
    SELECT * INTO v_res FROM public.reservations WHERE id = v_row.reservation_id FOR UPDATE;
    IF v_res.status IS DISTINCT FROM 'completed' THEN
        RAISE EXCEPTION 'session_not_done' USING ERRCODE = 'P0001';
    END IF;
    v_exact := public.stock_json(v_res.custom_fields -> 'kf_sarf');
    IF jsonb_typeof(v_exact) IS DISTINCT FROM 'object' THEN v_exact := '{}'::jsonb; END IF;
    v_one := jsonb_build_object(v_row.product_id, v_qty);
    -- İstemci metin yazıyor ("{…}"); okuyanlar ikisini de tanıyor.
    UPDATE public.reservations
       SET custom_fields = COALESCE(custom_fields, '{}'::jsonb) || jsonb_build_object('kf_sarf', (v_exact || v_one)::text)
     WHERE id = v_res.id;
    -- Reçete arada değiştiyse tetikleyici fark görmeyebilir: bu ürün kesin yazılır.
    PERFORM public.stock_session_sync(v_res, 'usage', jsonb_build_object(v_row.product_id, -1),
                                      CASE WHEN v_qty > 0 THEN v_one ELSE '{}'::jsonb END);
END;
$$;

-- Düşülemeyen seansı yeniden yazar. Yine olmazsa hata döner, kayıt durur.
CREATE OR REPLACE FUNCTION public.stock_retry(p_reservation UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res   public.reservations;
    v_lines JSONB;
BEGIN
    SELECT r.* INTO v_res
      FROM public.reservations r
      JOIN public.stock_failures f ON f.reservation_id = r.id
     WHERE r.id = p_reservation AND r.organization_id IN (SELECT public.auth_user_org_ids())
       FOR UPDATE OF r;
    IF NOT FOUND THEN
        RETURN;   -- bu arada düzelmiş
    END IF;
    IF public.has_timeflow_access(v_res.organization_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'subscription_inactive' USING ERRCODE = '42501';
    END IF;
    v_lines := public.stock_session_lines(v_res.organization_id, v_res.service, v_res.custom_fields, v_res.adisyon_items);
    PERFORM public.stock_session_sync(v_res, 'usage', NULL, CASE WHEN v_res.status = 'completed' THEN v_lines -> 'usage' ELSE '{}'::jsonb END);
    PERFORM public.stock_session_sync(v_res, 'sale', NULL, CASE WHEN v_res.is_paid THEN v_lines -> 'sale' ELSE '{}'::jsonb END);
    DELETE FROM public.stock_failures WHERE reservation_id = v_res.id;
END;
$$;

-- staff-api: bu seansta kaç ürün düştü? −1 = düşülemedi (stock_failures).
-- Fonksiyonun varlığı, düşümü artık veritabanının yaptığını da söyler.
CREATE OR REPLACE FUNCTION public.session_stock(p_org UUID, p_reservation UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT CASE
        WHEN EXISTS (SELECT 1 FROM public.stock_failures WHERE reservation_id = p_reservation) THEN -1
        ELSE (SELECT count(*)::int FROM public.stock_movements
               WHERE organization_id = p_org AND reservation_id = p_reservation
                 AND type = 'usage' AND voided_at IS NULL) END;
$$;

-- ── Yetkiler ────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.stock_number(JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_json(JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_session_lines(UUID, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_legacy_sales(public.reservations) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_session_sync(public.reservations, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_follow_session() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_release_session() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_follow_payment() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_skip_client_sale() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.stock_count_absorbs() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.stock_levels(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_days(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_count_many(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_bind(UUID, UUID, NUMERIC) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_receive(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_undo_many(UUID[]) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.stock_correct(UUID, NUMERIC) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.stock_count(UUID, NUMERIC, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stock_undo(UUID) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.stock_retry(UUID) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.session_stock(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_levels(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_days(UUID, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_count_many(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_bind(UUID, UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_receive(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_undo_many(UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_correct(UUID, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_count(UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_undo(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_retry(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.session_stock(UUID, UUID) TO service_role;

-- ── Canlı haber ─────────────────────────────────────────────────────────────
-- Telefonda biten seansın malzemesi, açık duran Stoklar sayfasında da düşsün.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime' AND NOT puballtables)
       AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'stock_movements') THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.stock_movements;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Doğrulama (yalnız okur, sekiz satır dönmeli):
--   SELECT tgname FROM pg_trigger WHERE tgname LIKE 'trg_158_%' ORDER BY 1;
--
-- Geri alma: önce eski masaüstü ve staff-api geri yüklenir, sonra:
--   DROP TRIGGER trg_158_stock_session_insert ON public.reservations;
--   DROP TRIGGER trg_158_stock_session_update ON public.reservations;
--   DROP TRIGGER trg_158_stock_session_delete ON public.reservations;
--   DROP TRIGGER trg_158_stock_payment_insert ON public.payments;
--   DROP TRIGGER trg_158_stock_payment_void ON public.payments;
--   DROP TRIGGER trg_158_stock_payment_delete ON public.payments;
--   DROP TRIGGER trg_158_skip_client_sale ON public.stock_movements;
--   DROP TRIGGER trg_158_count_absorbs ON public.stock_movements;
--   Sütunlar, stock_failures ve okuma politikası kalır: damgalı satırlar toplama geri girmesin.
