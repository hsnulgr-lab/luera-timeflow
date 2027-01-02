-- ============================================================
-- TimeFlow Migration 162: Kasa tek kapı (2027-01-02)
-- ============================================================
-- Denemede görülen dört hata:
--   · İki bilgisayar aynı hesaba aynı anda bastı: 1.000 ₺ iki kez yazıldı.
--   · Telefon tahsil etti, haber bilgisayara ulaşmadan kasiyer de bastı: iki kez.
--   · Ödeme yazıldı, bağlantı koptu, hesap açık kaldı (iki ayrı istekti).
--   · 1.000 ₺ hizmet + 400 ₺ ürün gün sonunda 1.400 ₺ hizmet görünüyordu.
--
-- Çözüm: Kasa parayı artık satır satır yazmaz, `kasa_collect`e tek istek atar.
-- Fonksiyon hesabı kilitler, kasiyerin ekranında gördüğüyle veritabanındakini
-- karşılaştırır; aynıysa bütün satırları yazıp hesabı AYNI işlemde kapatır,
-- değilse hiçbir şey yazmaz ve nedenini söyler.
--
-- Sonuç (jsonb.status):
--   ok        yazıldı (`repeated`: aynı istek ikinci kez geldi, yeniden yazılmadı)
--   already   hesap zaten ödenmiş
--   changed   hesap ekrandakinden farklı (`reason`: bill | paid | group | plan)
--   code_used indirim kodu bu arada başka hesapta kullanılmış
--
-- SECURITY INVOKER: 022/087 (işletme + abonelik) ve 111 (damgalı satır görünmez)
-- politikaları geçerli kalır; fonksiyon kimseye yeni bir yetki vermez.
--
-- `payments`a "bu randevu zaten ödendi" tetikleyicisi BİLEREK konmadı: düzeltme
-- (111), bölünmüş ödeme, tedavi planı ve demo tohumu meşru olarak ikinci satır
-- yazıyor.
--
-- Sıra: ÖNCE bu göç, SONRA panelin Deploy'u. Yeni panel bu fonksiyon olmadan
-- tahsilat almaz. Eski panel ve telefon bu göçten etkilenmez.
-- Idempotent. `-U supabase_admin` ile uygulanır.
-- ============================================================

BEGIN;

-- ── Kolonlar ────────────────────────────────────────────────────────────────
ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS product_amount NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS request_id     UUID;

COMMENT ON COLUMN public.payments.product_amount IS
    'Tahsilatın ürün payı (162). 0 = ürün yok, NULL = bilinmiyor (162 öncesi kayıt).';
COMMENT ON COLUMN public.payments.request_id IS
    'Kasa''nın istek numarası (162): bağlantı koparsa aynı istek ikinci kez para yazmaz.';

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_product_amount_check;
ALTER TABLE public.payments
    ADD CONSTRAINT payments_product_amount_check
    CHECK (product_amount IS NULL OR (product_amount >= 0 AND product_amount <= amount));

CREATE INDEX IF NOT EXISTS idx_payments_request
    ON public.payments(request_id) WHERE request_id IS NOT NULL;

-- ── Hesabın para tarafı ─────────────────────────────────────────────────────
-- Adisyon kalemlerinin toplamı (fiyat × adet); istenirse yalnız ürünler.
CREATE OR REPLACE FUNCTION public.kasa_items_total(p_items JSONB, p_products_only BOOLEAN DEFAULT false)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
    SELECT COALESCE(sum((item ->> 'price')::numeric
                        * CASE WHEN jsonb_typeof(item -> 'qty') = 'number' THEN (item ->> 'qty')::numeric ELSE 1 END), 0)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END) AS item
     WHERE jsonb_typeof(item -> 'price') = 'number'
       AND (NOT p_products_only OR item ->> 'kind' = 'product');
$$;

-- Tutarı belirleyen her şey. Fiyatsız malzeme ya da not eklenince değişmez:
-- Kasa yalnız para değiştiyse durur.
CREATE OR REPLACE FUNCTION public.kasa_bill_key(p_status TEXT, p_service TEXT, p_items JSONB, p_fields JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
    SELECT jsonb_build_array(
        p_status,
        btrim(COALESCE(p_service, '')),
        public.kasa_items_total(p_items),
        public.kasa_items_total(p_items, true),
        NULLIF(btrim(COALESCE(p_fields ->> 'hizmetler', '')), ''),
        NULLIF(btrim(COALESCE(p_fields ->> 'paket_plan_id', '')), ''),
        CASE WHEN jsonb_typeof(p_fields -> 'cash_discount_amount') = 'number'
             THEN (p_fields ->> 'cash_discount_amount')::numeric ELSE 0 END,
        CASE WHEN jsonb_typeof(p_fields -> 'cash_discount_percent') = 'number'
             THEN (p_fields ->> 'cash_discount_percent')::numeric ELSE 0 END);
$$;

-- ── Tek kapı ────────────────────────────────────────────────────────────────
-- p_reservations  hesabın randevuları; ilki satırların bağlanacağı randevu
-- p_plan          paket tahsilatında plan (p_reservations boş)
-- p_rows          [{amount, method, type, description, staff_id, product_id,
--                   product_amount, treatment_plan_id, reservation_id, customer_id}]
-- p_close         true = bu ödemeyle hesap kapanır
-- p_seen          kasiyerin gördüğü: {paid, total, group,
--                   members: [{id, status, service, adisyon_items, custom_fields}]}
-- p_fields        ilk randevunun custom_fields'ına eklenecekler (son indirim tutarı)
-- p_code          bu ödemeyle kullanılmış sayılacak indirim kodu
CREATE OR REPLACE FUNCTION public.kasa_collect(
    p_org          UUID,
    p_request      UUID,
    p_reservations UUID[],
    p_plan         UUID,
    p_rows         JSONB,
    p_close        BOOLEAN,
    p_seen         JSONB,
    p_fields       JSONB DEFAULT NULL,
    p_code         UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ids      UUID[] := COALESCE(p_reservations, '{}');
    v_rep      UUID := p_reservations[1];
    v_locked   UUID[];
    v_group    UUID;
    v_customer UUID;
    v_plan     RECORD;
    v_row      JSONB;
    v_amount   NUMERIC;
    v_product  NUMERIC;
    v_paid     NUMERIC := 0;
    v_total    NUMERIC := round((p_seen ->> 'total')::numeric, 2);
    v_due      NUMERIC;
    v_sum      NUMERIC := 0;
    v_pay      UUID;
    v_first    UUID;
    v_repeated BOOLEAN := false;
BEGIN
    IF p_org IS NULL OR p_org NOT IN (SELECT public.auth_user_org_ids()) THEN
        RAISE EXCEPTION 'kasa_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF public.has_timeflow_access(p_org) IS NOT TRUE THEN
        RAISE EXCEPTION 'subscription_inactive' USING ERRCODE = '42501';
    END IF;
    IF p_request IS NULL
       OR (cardinality(v_ids) = 0) = (p_plan IS NULL)
       OR jsonb_typeof(COALESCE(p_rows, '[]'::jsonb)) <> 'array' THEN
        RAISE EXCEPTION 'kasa_bad_request' USING ERRCODE = '22023';
    END IF;

    -- Aynı istek ikinci kez geldiyse (yanıt yolda kayboldu) ilkinin sonucu döner.
    PERFORM pg_advisory_xact_lock(hashtextextended('kasa_collect:' || p_request::text, 0));
    v_repeated := EXISTS (SELECT 1 FROM public.payments WHERE organization_id = p_org AND request_id = p_request);

    IF NOT v_repeated THEN
        IF cardinality(v_ids) > 0 THEN
            -- Telefon (staff_collect_payment, 142) ve geri alma (111) da randevu
            -- satırını kilitliyor: hesabı aynı anda yalnız biri değiştirir.
            SELECT array_agg(locked.id) INTO v_locked
              FROM (SELECT r.id FROM public.reservations r
                     WHERE r.id = ANY (v_ids) AND r.organization_id = p_org
                     ORDER BY r.id FOR UPDATE) AS locked;
            IF COALESCE(cardinality(v_locked), 0) <> cardinality(v_ids) THEN
                RETURN jsonb_build_object('status', 'changed', 'reason', 'group');
            END IF;

            SELECT COALESCE(sum(amount), 0) INTO v_paid
              FROM public.payments
             WHERE organization_id = p_org AND reservation_id = ANY (v_ids) AND voided_at IS NULL;

            IF NOT EXISTS (SELECT 1 FROM public.reservations WHERE id = ANY (v_ids) AND is_paid IS NOT TRUE) THEN
                RETURN jsonb_build_object('status', 'already', 'paid', v_paid, 'last', (
                    SELECT jsonb_build_object('amount', p.amount, 'method', p.method, 'paid_at', p.paid_at)
                      FROM public.payments p
                     WHERE p.organization_id = p_org AND p.reservation_id = ANY (v_ids) AND p.voided_at IS NULL
                     ORDER BY p.paid_at DESC, p.created_at DESC LIMIT 1));
            END IF;

            SELECT group_id, customer_id INTO v_group, v_customer FROM public.reservations WHERE id = v_rep;
            IF v_group IS NOT NULL AND COALESCE((p_seen ->> 'group')::boolean, false) AND EXISTS (
                SELECT 1 FROM public.reservations
                 WHERE organization_id = p_org AND group_id = v_group
                   AND status <> 'cancelled' AND id <> ALL (v_ids)) THEN
                RETURN jsonb_build_object('status', 'changed', 'reason', 'group');
            END IF;

            IF EXISTS (
                SELECT 1
                  FROM public.reservations r
                  LEFT JOIN jsonb_array_elements(COALESCE(p_seen -> 'members', '[]'::jsonb)) AS seen
                         ON seen ->> 'id' = r.id::text
                 WHERE r.id = ANY (v_ids)
                   AND (seen IS NULL OR
                        public.kasa_bill_key(r.status, r.service, r.adisyon_items, r.custom_fields)
                        IS DISTINCT FROM
                        public.kasa_bill_key(seen ->> 'status', seen ->> 'service', seen -> 'adisyon_items', seen -> 'custom_fields'))
            ) THEN
                RETURN jsonb_build_object('status', 'changed', 'reason', 'bill');
            END IF;
        ELSE
            SELECT customer_id, status, total_amount INTO v_plan
              FROM public.treatment_plans
             WHERE id = p_plan AND organization_id = p_org
               FOR UPDATE;
            IF NOT FOUND OR v_plan.status = 'cancelled' THEN
                RETURN jsonb_build_object('status', 'changed', 'reason', 'plan');
            END IF;
            v_customer := v_plan.customer_id;
            SELECT COALESCE(sum(amount), 0) INTO v_paid
              FROM public.payments
             WHERE treatment_plan_id = p_plan AND voided_at IS NULL;
            IF v_paid >= v_plan.total_amount THEN
                RETURN jsonb_build_object('status', 'already', 'paid', v_paid);
            END IF;
        END IF;

        IF v_paid IS DISTINCT FROM round((p_seen ->> 'paid')::numeric, 2) THEN
            RETURN jsonb_build_object('status', 'changed', 'reason', 'paid', 'paid', v_paid);
        END IF;

        -- Kod ödemeyle birlikte yanar; ödeme yazılmazsa o da geri döner.
        IF p_code IS NOT NULL THEN
            UPDATE public.discount_codes SET redeemed_at = now()
             WHERE id = p_code AND organization_id = p_org AND redeemed_at IS NULL;
            IF NOT FOUND THEN
                RETURN jsonb_build_object('status', 'code_used');
            END IF;
        END IF;

        FOR v_row IN SELECT value FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) LOOP
            v_amount := round((v_row ->> 'amount')::numeric, 2);
            IF v_amount IS NULL OR v_amount <= 0 THEN
                RAISE EXCEPTION 'kasa_bad_amount' USING ERRCODE = '22023';
            END IF;
            v_product := LEAST(v_amount, GREATEST(0, round((v_row ->> 'product_amount')::numeric, 2)));
            v_pay := NULL;
            INSERT INTO public.payments
                (organization_id, customer_id, reservation_id, product_id, staff_id, treatment_plan_id,
                 type, description, amount, method, paid_at, created_by, product_amount, request_id)
            VALUES (
                p_org,
                COALESCE(v_customer, (v_row ->> 'customer_id')::uuid),
                CASE WHEN (v_row ->> 'reservation_id')::uuid = ANY (v_ids)
                     THEN (v_row ->> 'reservation_id')::uuid ELSE v_rep END,
                (v_row ->> 'product_id')::uuid,
                (v_row ->> 'staff_id')::uuid,
                COALESCE(p_plan, (v_row ->> 'treatment_plan_id')::uuid),
                COALESCE(v_row ->> 'type', 'service'),
                NULLIF(btrim(v_row ->> 'description'), ''),
                v_amount, v_row ->> 'method', clock_timestamp(), auth.uid(),
                v_product, p_request)
            RETURNING id INTO v_pay;
            v_first := COALESCE(v_first, v_pay);
            v_sum := v_sum + v_amount;
        END LOOP;

        -- Kapanan hesap tam kalan kadar, kısmi ödeme en çok kalan kadar olur.
        -- Plan tahsilatında tavanı 061 koruyor.
        IF p_plan IS NULL THEN
            v_due := GREATEST(0, v_total - v_paid);
            IF v_due IS NULL OR (p_close AND v_sum <> v_due) OR (NOT p_close AND (v_sum <= 0 OR v_sum > v_due)) THEN
                RAISE EXCEPTION 'kasa_total_mismatch' USING ERRCODE = '22023',
                    DETAIL = jsonb_build_object('total', v_total, 'paid', v_paid, 'rows', v_sum)::text;
            END IF;
        ELSIF v_sum <= 0 THEN
            RAISE EXCEPTION 'kasa_bad_amount' USING ERRCODE = '22023';
        END IF;

        IF p_code IS NOT NULL AND v_first IS NOT NULL THEN
            UPDATE public.discount_codes SET redeemed_payment_id = v_first WHERE id = p_code;
        END IF;
        -- Önce kapanış: canlı haberde hesap bir an bile "açık" görünmesin.
        IF p_close AND cardinality(v_ids) > 0 THEN
            UPDATE public.reservations SET is_paid = true
             WHERE id = ANY (v_ids) AND is_paid IS NOT TRUE;
        END IF;
        IF p_fields IS NOT NULL AND v_rep IS NOT NULL THEN
            UPDATE public.reservations
               SET custom_fields = COALESCE(custom_fields, '{}'::jsonb) || p_fields
             WHERE id = v_rep;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'status', 'ok',
        'repeated', v_repeated,
        'payments', (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.paid_at), '[]'::jsonb)
                       FROM public.payments p
                      WHERE p.organization_id = p_org AND p.request_id = p_request),
        'reservations', (SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
                           FROM public.reservations r
                          WHERE r.id = ANY (v_ids)));
END;
$$;

COMMENT ON FUNCTION public.kasa_collect(UUID, UUID, UUID[], UUID, JSONB, BOOLEAN, JSONB, JSONB, UUID) IS
    '162 · Kasa tahsilatı: hesabı kilitler, ekranda görülenle karşılaştırır, ödemeyi ve kapanışı tek işlemde yazar.';

-- ── Telefon: ürün payı ──────────────────────────────────────────────────────
-- 142'nin gövdesi; tek fark `product_amount`. Telefon adisyonun tamamını tek
-- satırda alır, indirimli/kısmi hesap zaten Kasa'ya düşer (staff-api).
CREATE OR REPLACE FUNCTION public.staff_collect_payment(
    p_org uuid,
    p_reservation uuid,
    p_customer uuid,
    p_description text,
    p_amount numeric,
    p_method text,
    p_staff uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_found boolean;
    v_product numeric;
    v_pay jsonb;
BEGIN
    SELECT true, public.kasa_items_total(adisyon_items, true) INTO v_found, v_product
      FROM public.reservations
     WHERE id = p_reservation AND organization_id = p_org
       FOR UPDATE;
    IF v_found IS NULL THEN
        RETURN jsonb_build_object('status', 'not_found');
    END IF;

    -- Kilit altında yeniden bak: eşzamanlı ikinci istek ilkinin kaydını görür.
    SELECT jsonb_build_object('id', id, 'amount', amount, 'method', method, 'paid_at', paid_at)
      INTO v_pay
      FROM public.payments
     WHERE organization_id = p_org
       AND reservation_id = p_reservation
       AND voided_at IS NULL
     ORDER BY paid_at
     LIMIT 1;
    IF v_pay IS NOT NULL THEN
        -- `paid`: geri alınmamış tahsilatların toplamı. Kısmi ödeme (kapora)
        -- "zaten alındı" değildir; kararı çağıran tutarla karşılaştırıp verir.
        RETURN jsonb_build_object(
            'status', 'exists',
            'payment', v_pay,
            'paid', (SELECT coalesce(sum(amount), 0) FROM public.payments
                      WHERE organization_id = p_org AND reservation_id = p_reservation
                        AND voided_at IS NULL));
    END IF;

    INSERT INTO public.payments
        (organization_id, customer_id, reservation_id, type, description, amount, method, staff_id, product_amount)
    VALUES
        (p_org, p_customer, p_reservation, 'service', p_description, p_amount, p_method, p_staff,
         least(p_amount, greatest(0, round(v_product, 2))))
    RETURNING jsonb_build_object('id', id, 'amount', amount, 'method', method, 'paid_at', paid_at)
      INTO v_pay;

    RETURN jsonb_build_object('status', 'inserted', 'payment', v_pay);
END;
$$;

REVOKE ALL ON FUNCTION public.staff_collect_payment(uuid, uuid, uuid, text, numeric, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.staff_collect_payment(uuid, uuid, uuid, text, numeric, text, uuid) TO service_role;

-- ── Düzeltme: ürün payı yeni tutara oranlanır ───────────────────────────────
-- 111'in gövdesi; tek fark `product_amount`. Oranlanmazsa 1.400 → 300 düzeltmesi
-- 400 ₺ ürün payıyla kalır ve yukarıdaki kısıt düzeltmeyi reddederdi.
CREATE OR REPLACE FUNCTION public.correct_payment(
    p_payment UUID,
    p_amount  NUMERIC,
    p_method  TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
    v_old    public.payments%ROWTYPE;
    v_amount NUMERIC;
    v_new    UUID;
BEGIN
    SELECT payment.* INTO v_old
      FROM public.payments AS payment
     WHERE payment.id = p_payment
       AND payment.organization_id IN (SELECT public.auth_user_org_ids())
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'payment_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF public.has_timeflow_access(v_old.organization_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'subscription_inactive' USING ERRCODE = '42501';
    END IF;
    IF v_old.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'already_voided' USING ERRCODE = 'P0001';
    END IF;

    v_amount := round(p_amount, 2);
    IF v_amount IS NULL OR v_amount <= 0 THEN
        RAISE EXCEPTION 'zero_amount' USING ERRCODE = 'P0001';
    END IF;
    IF p_method IS NULL
       OR (p_method NOT IN ('cash', 'card', 'transfer') AND p_method IS DISTINCT FROM v_old.method) THEN
        RAISE EXCEPTION 'bad_method' USING ERRCODE = 'P0001';
    END IF;
    IF v_amount = v_old.amount AND p_method = v_old.method THEN
        RAISE EXCEPTION 'no_change' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.payments
       SET voided_at   = now(),
           voided_by   = auth.uid(),
           void_reason = 'correction'
     WHERE id = v_old.id;

    INSERT INTO public.payments
    SELECT copy.*
      FROM jsonb_populate_record(
               NULL::public.payments,
               to_jsonb(v_old) || jsonb_build_object(
                   'id',             gen_random_uuid(),
                   'amount',         v_amount,
                   'method',         p_method,
                   'created_at',     now(),
                   'created_by',     auth.uid(),
                   'voided_at',      NULL,
                   'voided_by',      NULL,
                   'void_reason',    NULL,
                   'corrected_from', v_old.id,
                   'product_amount', CASE WHEN v_old.amount > 0
                                          THEN least(v_amount, round(v_old.product_amount * v_amount / v_old.amount, 2)) END
               )
           ) AS copy
    RETURNING id INTO v_new;

    RETURN v_new;
END;
$function$;

REVOKE ALL ON FUNCTION public.correct_payment(UUID, NUMERIC, TEXT)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.correct_payment(UUID, NUMERIC, TEXT) TO authenticated;

-- ── İzinler (094'ün dersi: varsayılan EXECUTE herkese açık) ─────────────────
REVOKE ALL ON FUNCTION public.kasa_items_total(JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kasa_bill_key(TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kasa_collect(UUID, UUID, UUID[], UUID, JSONB, BOOLEAN, JSONB, JSONB, UUID)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kasa_items_total(JSONB, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kasa_bill_key(TEXT, TEXT, JSONB, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.kasa_collect(UUID, UUID, UUID[], UUID, JSONB, BOOLEAN, JSONB, JSONB, UUID) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Doğrulama: supabase/tests/162_kasa_tek_kapi_regression.sql (ROLLBACK).
-- Geri alma: panelin eski sürümünü yayınla, sonra 142 ve 111'deki iki gövdeyi
-- yeniden çalıştır. Kolonlar kalabilir; eski panel onları okumaz.
