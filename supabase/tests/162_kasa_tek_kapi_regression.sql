-- ============================================================
-- 162_kasa_tek_kapi.sql için işlem içi regresyon testi
-- ============================================================
-- Göç uygulandıktan SONRA çalıştırılır; her fikstür sonda geri sarılır.
-- KURU KOŞU (göçü uygulamadan dene, hepsini geri sar):
--   { echo 'BEGIN;';
--     sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/162_kasa_tek_kapi.sql;
--     sed -e '/^BEGIN;$/d' supabase/tests/162_kasa_tek_kapi_regression.sql; } | psql … -f -
--
-- Kanıtlanan sözler:
--   0. Yapı: kapı yalnız oturum açmış kullanıcıya, telefon fonksiyonu yalnız sunucuya açık.
--   1. Ödeme ve kapanış birlikte yazılır; ürün payı ve kuruş korunur.
--   2. Aynı istek iki kez gelirse para bir kez yazılır.
--   3. İkinci bilgisayar "zaten ödendi" alır; telefonun ödemesi görülmeden yazılmaz.
--   4. Hesap ekrandakinden farklıysa yazılmaz; fiyatsız malzeme alarm vermez.
--   5. Grupta eksik hizmet varsa yazılmaz; iptal edilen sayılmaz.
--   6. Kısmi ödeme kapatmaz; tutar tutmazsa hiçbir şey yazılmaz.
--   7. Önceden ödenmiş hesap para yazmadan kapanır.
--   8. Son indirim hesaba yazılır, öteki alanlar durur; kod bir kez yanar.
--   9. Paket: taksit yazılır, bayat ekran ve tavan aşımı yazamaz.
--  10. Başka işletmenin hesabına dokunulamaz.
--  11. Telefon tahsilatı ve düzeltme ürün payını doğru taşır.
-- ============================================================

BEGIN;

DO $$
DECLARE
    f_kapi TEXT := 'public.kasa_collect(uuid,uuid,uuid[],uuid,jsonb,boolean,jsonb,jsonb,uuid)';
    f_tel  TEXT := 'public.staff_collect_payment(uuid,uuid,uuid,text,numeric,text,uuid)';
    f_duz  TEXT := 'public.correct_payment(uuid,numeric,text)';
BEGIN
    IF to_regprocedure(f_kapi) IS NULL THEN RAISE EXCEPTION '0: kapı yok'; END IF;
    IF NOT has_function_privilege('authenticated', f_kapi, 'EXECUTE') OR has_function_privilege('anon', f_kapi, 'EXECUTE') THEN
        RAISE EXCEPTION '0: kapının yetkisi yanlış';
    END IF;
    IF has_function_privilege('authenticated', f_tel, 'EXECUTE') OR NOT has_function_privilege('service_role', f_tel, 'EXECUTE') THEN
        RAISE EXCEPTION '0: telefon fonksiyonunun yetkisi yanlış';
    END IF;
    IF NOT has_function_privilege('authenticated', f_duz, 'EXECUTE') OR has_function_privilege('anon', f_duz, 'EXECUTE') THEN
        RAISE EXCEPTION '0: düzeltmenin yetkisi yanlış';
    END IF;
END;
$$;

-- ── Fikstürler ──────────────────────────────────────────────────────────────
INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
)
SELECT '00000000-0000-0000-0000-000000000000', ('16200000-0000-4000-8000-00000000000' || n)::UUID,
       'authenticated', 'authenticated', 'kasa-162-' || n || '@timeflow.test', '', now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
  FROM generate_series(1, 2) n;
SELECT set_config('t162.u', '16200000-0000-4000-8000-000000000001', true);
SELECT set_config('t162.o', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '16200000-0000-4000-8000-000000000001'), true);
SELECT set_config('t162.o2', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '16200000-0000-4000-8000-000000000002'), true);

DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        INSERT INTO public.org_entitlement (organization_id, state, plan, last_event)
        SELECT o::UUID, 'active', 'pro', 't162' FROM unnest(ARRAY[current_setting('t162.o'), current_setting('t162.o2')]) o
        ON CONFLICT (organization_id) DO UPDATE
            SET state = 'active', expires_at = NULL, grace_until = NULL, last_event = 't162';
    END IF;
END;
$$;

INSERT INTO public.customers (id, user_id, organization_id, name, phone) VALUES
    ('16200000-0000-4000-8000-000000000401', current_setting('t162.u')::UUID, current_setting('t162.o')::UUID, 'Kasa Deneme', '05000001621');

CREATE FUNCTION pg_temp.r(k INT) RETURNS UUID LANGUAGE sql AS $$ SELECT ('16200000-0000-4000-8000-0000000003' || lpad(k::TEXT, 2, '0'))::UUID $$;
CREATE FUNCTION pg_temp.q(k INT) RETURNS UUID LANGUAGE sql AS $$ SELECT ('16200000-0000-4000-8000-0000000005' || lpad(k::TEXT, 2, '0'))::UUID $$;

-- Biten, ödenmemiş seans. Kalemler: 400 ₺ ürün, 50,50 ₺ × 2 ek hizmet, fiyatsız sarf.
CREATE FUNCTION pg_temp.seans(k INT, p_items JSONB DEFAULT '[]', p_cf JSONB DEFAULT '{}', p_group UUID DEFAULT NULL, p_status TEXT DEFAULT 'completed') RETURNS void
LANGUAGE sql AS $$
    INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone, date, start_time, end_time, service, status, custom_fields, adisyon_items, group_id)
    VALUES (pg_temp.r(k), current_setting('t162.u')::UUID, current_setting('t162.o')::UUID, '16200000-0000-4000-8000-000000000401', 'Kasa Deneme', '05000001621',
            (now() AT TIME ZONE 'Europe/Istanbul')::date, '00:00'::TIME + k * interval '10 minutes', '00:08'::TIME + k * interval '10 minutes', 'Cilt Bakımı', p_status, p_cf, p_items, p_group);
$$;
SELECT pg_temp.seans(1, '[{"name":"Krem","price":400,"kind":"product"},{"name":"Maske","price":50.5,"qty":2,"kind":"service"},{"name":"Pamuk","kind":"consumable"}]');
SELECT pg_temp.seans(k) FROM generate_series(2, 5) k;
SELECT pg_temp.seans(6, '[]', '{}', '16200000-0000-4000-8000-000000000601');
SELECT pg_temp.seans(7, '[]', '{}', '16200000-0000-4000-8000-000000000601');
SELECT pg_temp.seans(8, '[]', '{}', '16200000-0000-4000-8000-000000000601', 'cancelled');
SELECT pg_temp.seans(9);
SELECT pg_temp.seans(10, '[]', '{"oda":"2","cash_discount_percent":10}');
SELECT pg_temp.seans(11);
SELECT pg_temp.seans(12, '[{"name":"Krem","price":400,"kind":"product"}]');

INSERT INTO public.treatment_plans (id, organization_id, customer_id, title, total_amount) VALUES
    ('16200000-0000-4000-8000-000000000701', current_setting('t162.o')::UUID, '16200000-0000-4000-8000-000000000401', 'Paket 162', 1000);
INSERT INTO public.discount_codes (id, organization_id, code, percent) VALUES
    ('16200000-0000-4000-8000-000000000801', current_setting('t162.o')::UUID, 'KASA162', 10);

-- Kasiyerin ekranında gördüğü: satırların o anki hâli
CREATE FUNCTION pg_temp.gor(p_ids INT[], p_total NUMERIC, p_paid NUMERIC DEFAULT 0) RETURNS JSONB LANGUAGE sql AS $$
    SELECT jsonb_build_object('total', p_total, 'paid', p_paid, 'group', true, 'members',
        (SELECT jsonb_agg(jsonb_build_object('id', id, 'status', status, 'service', service, 'adisyon_items', adisyon_items, 'custom_fields', custom_fields))
           FROM public.reservations WHERE id IN (SELECT pg_temp.r(k) FROM unnest(p_ids) k)));
$$;
CREATE FUNCTION pg_temp.al(p_req INT, p_ids INT[], p_rows JSONB, p_seen JSONB, p_close BOOLEAN DEFAULT true, p_fields JSONB DEFAULT NULL, p_code UUID DEFAULT NULL) RETURNS JSONB LANGUAGE sql AS $$
    SELECT public.kasa_collect(current_setting('t162.o')::UUID, pg_temp.q(p_req), ARRAY(SELECT pg_temp.r(k) FROM unnest(p_ids) WITH ORDINALITY u(k, n) ORDER BY n), NULL, p_rows, p_close, p_seen, p_fields, p_code);
$$;
-- "satır sayısı / toplam / kapalı mı"
CREATE FUNCTION pg_temp.hal(k INT) RETURNS TEXT LANGUAGE sql AS $$
    SELECT (SELECT count(*) || ' / ' || COALESCE(sum(amount), 0)::numeric(10,2) FROM public.payments WHERE reservation_id = pg_temp.r(k))
        || ' / ' || (SELECT CASE WHEN is_paid THEN 'kapalı' ELSE 'açık' END FROM public.reservations WHERE id = pg_temp.r(k));
$$;
CREATE FUNCTION pg_temp.esit(p_ad TEXT, p_got TEXT, p_want TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF p_got IS DISTINCT FROM p_want THEN RAISE EXCEPTION '%: "%" bekleniyordu, "%" bulundu', p_ad, p_want, p_got; END IF;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"16200000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

-- ── 1–2) Yaz ve kapat · aynı istek bir kez daha ─────────────────────────────
DO $$
DECLARE v JSONB; v_rows JSONB := '[{"amount":1000.5,"method":"card","type":"service","description":"Cilt Bakımı","product_amount":266.13},{"amount":500.5,"method":"cash","type":"service","product_amount":133.87}]';
BEGIN
    PERFORM pg_temp.esit('1a kalem toplamı', public.kasa_items_total((SELECT adisyon_items FROM public.reservations WHERE id = pg_temp.r(1)))::numeric(10,2)::text, '501.00');
    PERFORM pg_temp.esit('1a ürün toplamı', public.kasa_items_total((SELECT adisyon_items FROM public.reservations WHERE id = pg_temp.r(1)), true)::numeric(10,2)::text, '400.00');
    v := pg_temp.al(1, '{1}', v_rows, pg_temp.gor('{1}', 1501));
    PERFORM pg_temp.esit('1b durum', v ->> 'status', 'ok');
    PERFORM pg_temp.esit('1b hâl', pg_temp.hal(1), '2 / 1501.00 / kapalı');
    PERFORM pg_temp.esit('1c ürün payı', (SELECT sum(product_amount)::text FROM public.payments WHERE reservation_id = pg_temp.r(1)), '400.00');
    PERFORM pg_temp.esit('1d müşteri ve kişi', (SELECT count(*)::text FROM public.payments WHERE reservation_id = pg_temp.r(1)
        AND customer_id = '16200000-0000-4000-8000-000000000401' AND created_by = current_setting('t162.u')::UUID), '2');
    PERFORM pg_temp.esit('1e dönen satırlar', jsonb_array_length(v -> 'payments') || '-' || (v #>> '{reservations,0,is_paid}'), '2-true');
    v := pg_temp.al(1, '{1}', v_rows, pg_temp.gor('{1}', 1501));
    PERFORM pg_temp.esit('2a durum', (v ->> 'status') || ' ' || (v ->> 'repeated'), 'ok true');
    PERFORM pg_temp.esit('2b hâl', pg_temp.hal(1), '2 / 1501.00 / kapalı');
END;
$$;

-- ── 3) İkinci bilgisayar · telefonun ödemesi ────────────────────────────────
DO $$
DECLARE v JSONB; v_seen JSONB := pg_temp.gor('{2}', 1000); v_row JSONB := '[{"amount":1000,"method":"cash"}]';
BEGIN
    PERFORM pg_temp.al(2, '{2}', v_row, v_seen);
    v := pg_temp.al(3, '{2}', v_row, v_seen);
    PERFORM pg_temp.esit('3a ikinci bilgisayar', (v ->> 'status') || ' ' || (v #>> '{last,method}'), 'already cash');
    PERFORM pg_temp.esit('3b hâl', pg_temp.hal(2), '1 / 1000.00 / kapalı');
    -- Telefon parayı yazdı, hesabı henüz kapatmadı
    INSERT INTO public.payments (organization_id, reservation_id, customer_id, amount, method)
    VALUES (current_setting('t162.o')::UUID, pg_temp.r(3), '16200000-0000-4000-8000-000000000401', 300, 'card');
    v := pg_temp.al(4, '{3}', v_row, pg_temp.gor('{3}', 1000));
    PERFORM pg_temp.esit('3c telefonun ödemesi', (v ->> 'status') || ' ' || (v ->> 'reason') || ' ' || (v ->> 'paid')::numeric::int, 'changed paid 300');
    PERFORM pg_temp.esit('3d hâl', pg_temp.hal(3), '1 / 300.00 / açık');
    v := pg_temp.al(4, '{3}', '[{"amount":700,"method":"cash"}]', pg_temp.gor('{3}', 1000, 300));
    PERFORM pg_temp.esit('3e kalan alındı', (v ->> 'status') || ' ' || pg_temp.hal(3), 'ok 2 / 1000.00 / kapalı');
END;
$$;

-- ── 4) Hesap bu arada değişti ───────────────────────────────────────────────
DO $$
DECLARE v JSONB; v_seen JSONB := pg_temp.gor('{4}', 1000); v_row JSONB := '[{"amount":1000,"method":"cash"}]';
BEGIN
    UPDATE public.reservations SET adisyon_items = '[{"name":"Krem","price":400,"kind":"product"}]' WHERE id = pg_temp.r(4);
    v := pg_temp.al(5, '{4}', v_row, v_seen);
    PERFORM pg_temp.esit('4a kalem eklendi', (v ->> 'status') || ' ' || (v ->> 'reason'), 'changed bill');
    UPDATE public.reservations SET adisyon_items = '[]', status = 'confirmed' WHERE id = pg_temp.r(4);
    v := pg_temp.al(5, '{4}', v_row, v_seen);
    PERFORM pg_temp.esit('4b seans geri açıldı', (v ->> 'status') || ' ' || (v ->> 'reason'), 'changed bill');
    PERFORM pg_temp.esit('4c hâl', pg_temp.hal(4), '0 / 0.00 / açık');
    UPDATE public.reservations SET adisyon_items = '[{"name":"Pamuk","qty":2,"kind":"consumable"}]', status = 'completed', custom_fields = '{"not":"x"}' WHERE id = pg_temp.r(4);
    v := pg_temp.al(5, '{4}', v_row, v_seen);
    PERFORM pg_temp.esit('4d fiyatsız malzeme', (v ->> 'status') || ' ' || pg_temp.hal(4), 'ok 1 / 1000.00 / kapalı');
END;
$$;

-- ── 5) Grup ─────────────────────────────────────────────────────────────────
DO $$
DECLARE v JSONB;
BEGIN
    v := pg_temp.al(6, '{6}', '[{"amount":1000,"method":"cash"}]', pg_temp.gor('{6}', 1000));
    PERFORM pg_temp.esit('5a eksik hizmet', (v ->> 'status') || ' ' || (v ->> 'reason'), 'changed group');
    v := pg_temp.al(6, '{7,6}', '[{"amount":2000,"method":"cash"}]', pg_temp.gor('{6,7}', 2000));
    PERFORM pg_temp.esit('5b iptal sayılmaz', (v ->> 'status') || ' ' || pg_temp.hal(7) || ' · ' || pg_temp.hal(6) || ' · ' || pg_temp.hal(8),
        'ok 1 / 2000.00 / kapalı · 0 / 0.00 / kapalı · 0 / 0.00 / açık');
END;
$$;

-- ── 6–7) Kısmi, tutmayan, önceden ödenmiş ───────────────────────────────────
DO $$
DECLARE v JSONB; v_case RECORD;
BEGIN
    FOR v_case IN SELECT * FROM (VALUES
        ('eksik kapanış', '[{"amount":999.99,"method":"cash"}]'::jsonb, true),
        ('fazla kapanış', '[{"amount":1000.01,"method":"cash"}]', true),
        ('fazla kısmi',   '[{"amount":1000.01,"method":"cash"}]', false),
        ('boş kısmi',     '[]', false),
        ('eksi satır',    '[{"amount":1100,"method":"cash"},{"amount":-100,"method":"cash"}]', true)) t(ad, satir, kapat)
    LOOP
        BEGIN
            PERFORM pg_temp.al(7, '{5}', v_case.satir, pg_temp.gor('{5}', 1000), v_case.kapat);
            RAISE EXCEPTION '6a: % yazıldı', v_case.ad;
        EXCEPTION WHEN invalid_parameter_value THEN NULL;
        END;
    END LOOP;
    PERFORM pg_temp.esit('6b iz yok', pg_temp.hal(5), '0 / 0.00 / açık');
    v := pg_temp.al(8, '{5}', '[{"amount":250.25,"method":"cash"}]', pg_temp.gor('{5}', 1000), false);
    PERFORM pg_temp.esit('6c kısmi', (v ->> 'status') || ' ' || pg_temp.hal(5), 'ok 1 / 250.25 / açık');
    v := pg_temp.al(9, '{5}', '[{"amount":749.75,"method":"cash"}]', pg_temp.gor('{5}', 1000, 250.25), false);
    PERFORM pg_temp.esit('7a hepsi ödendi', (v ->> 'status') || ' ' || pg_temp.hal(5), 'ok 2 / 1000.00 / açık');
    v := pg_temp.al(10, '{5}', '[]', pg_temp.gor('{5}', 1000, 1000));
    PERFORM pg_temp.esit('7b para yazmadan kapanır', (v ->> 'status') || ' ' || pg_temp.hal(5), 'ok 2 / 1000.00 / kapalı');
END;
$$;

-- ── 8) Son indirim ve kod ───────────────────────────────────────────────────
DO $$
DECLARE v JSONB; v_code UUID := '16200000-0000-4000-8000-000000000801';
BEGIN
    -- Ödeme yazılamazsa kod yanmaz
    BEGIN
        PERFORM pg_temp.al(11, '{10}', '[{"amount":1,"method":"cash"}]', pg_temp.gor('{10}', 900), true, NULL, v_code);
        RAISE EXCEPTION '8a: yanlış tutar yazıldı';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
    PERFORM pg_temp.esit('8a kod yerinde', (SELECT redeemed_at IS NULL FROM public.discount_codes WHERE id = v_code)::text, 'true');
    v := pg_temp.al(11, '{10}', '[{"amount":900,"method":"cash"}]', pg_temp.gor('{10}', 900), true, '{"cash_discount_amount":100}', v_code);
    PERFORM pg_temp.esit('8b alanlar', (SELECT custom_fields::text FROM public.reservations WHERE id = pg_temp.r(10)),
        '{"oda":"2","cash_discount_amount":100,"cash_discount_percent":10}'::jsonb::text);
    PERFORM pg_temp.esit('8c kod yandı', (SELECT (redeemed_at IS NOT NULL AND redeemed_payment_id = (v #>> '{payments,0,id}')::uuid) FROM public.discount_codes WHERE id = v_code)::text, 'true');
    v := pg_temp.al(12, '{11}', '[{"amount":900,"method":"cash"}]', pg_temp.gor('{11}', 900), true, NULL, v_code);
    PERFORM pg_temp.esit('8d kod ikinci kez', (v ->> 'status') || ' ' || pg_temp.hal(11), 'code_used 0 / 0.00 / açık');
END;
$$;

-- ── 9) Paket ────────────────────────────────────────────────────────────────
DO $$
DECLARE v JSONB; v_org UUID := current_setting('t162.o')::UUID; v_plan UUID := '16200000-0000-4000-8000-000000000701';
BEGIN
    v := public.kasa_collect(v_org, pg_temp.q(20), '{}', v_plan, '[{"amount":400,"method":"card"}]', false, '{"paid":0,"total":1000}');
    PERFORM pg_temp.esit('9a taksit', (v ->> 'status') || ' ' || (v #>> '{payments,0,treatment_plan_id}'), 'ok ' || v_plan);
    v := public.kasa_collect(v_org, pg_temp.q(21), '{}', v_plan, '[{"amount":400,"method":"card"}]', false, '{"paid":0,"total":1000}');
    PERFORM pg_temp.esit('9b bayat ekran', (v ->> 'status') || ' ' || (v ->> 'reason'), 'changed paid');
    BEGIN
        PERFORM public.kasa_collect(v_org, pg_temp.q(22), '{}', v_plan, '[{"amount":600,"method":"card"},{"amount":1,"method":"cash"}]', false, '{"paid":400,"total":1000}');
        RAISE EXCEPTION '9c: tavan aşıldı';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    PERFORM pg_temp.esit('9d toplam', (SELECT sum(amount)::text FROM public.payments WHERE treatment_plan_id = v_plan), '400.00');
    PERFORM public.kasa_collect(v_org, pg_temp.q(23), '{}', v_plan, '[{"amount":600,"method":"card"}]', false, '{"paid":400,"total":1000}');
    v := public.kasa_collect(v_org, pg_temp.q(24), '{}', v_plan, '[{"amount":1,"method":"card"}]', false, '{"paid":1000,"total":1000}');
    PERFORM pg_temp.esit('9e biten paket', v ->> 'status', 'already');
END;
$$;

-- ── 10) Başka işletme ───────────────────────────────────────────────────────
DO $$
BEGIN
    BEGIN
        PERFORM public.kasa_collect(current_setting('t162.o2')::UUID, pg_temp.q(30), ARRAY[pg_temp.r(11)], NULL, '[{"amount":1,"method":"cash"}]', false, '{"paid":0,"total":1}');
        RAISE EXCEPTION '10a: başka işletmeye yazıldı';
    EXCEPTION WHEN no_data_found THEN NULL;
    END;
    PERFORM set_config('request.jwt.claims', '{"sub":"16200000-0000-4000-8000-000000000002","role":"authenticated"}', true);
    PERFORM pg_temp.esit('10b yabancı hesap', public.kasa_collect(current_setting('t162.o2')::UUID, pg_temp.q(30), ARRAY[pg_temp.r(11)], NULL,
        '[{"amount":1,"method":"cash"}]', false, '{"paid":0,"total":1}') ->> 'status', 'changed');
    PERFORM set_config('request.jwt.claims', '{"sub":"16200000-0000-4000-8000-000000000001","role":"authenticated"}', true);
    PERFORM pg_temp.esit('10c hâl', pg_temp.hal(11), '0 / 0.00 / açık');
END;
$$;

-- ── 11) Telefon ve düzeltme ─────────────────────────────────────────────────
RESET ROLE;
DO $$
DECLARE v JSONB; v_new UUID;
BEGIN
    v := public.staff_collect_payment(current_setting('t162.o')::UUID, pg_temp.r(12), '16200000-0000-4000-8000-000000000401', 'Cilt Bakımı', 1400, 'cash', NULL);
    PERFORM pg_temp.esit('11a telefon', (v ->> 'status') || ' ' || (SELECT product_amount::text FROM public.payments WHERE reservation_id = pg_temp.r(12)), 'inserted 400.00');
    v := public.staff_collect_payment(current_setting('t162.o')::UUID, pg_temp.r(12), '16200000-0000-4000-8000-000000000401', 'Cilt Bakımı', 1400, 'cash', NULL);
    PERFORM pg_temp.esit('11b telefon ikinci kez', (v ->> 'status') || ' ' || (v ->> 'paid')::numeric::int, 'exists 1400');
    v_new := public.correct_payment((SELECT id FROM public.payments WHERE reservation_id = pg_temp.r(12)), 350, 'card');
    PERFORM pg_temp.esit('11c düzeltme', (SELECT amount || ' ' || product_amount || ' ' || method FROM public.payments WHERE id = v_new), '350.00 100.00 card');
    v_new := public.correct_payment((SELECT id FROM public.payments WHERE reservation_id = pg_temp.r(2)), 900, 'cash');
    PERFORM pg_temp.esit('11d ürünsüz düzeltme', (SELECT amount || ' ' || COALESCE(product_amount::text, 'yok') FROM public.payments WHERE id = v_new), '900.00 0.00');
END;
$$;

SELECT 'kasa tek kapı (162) regression: ok' AS result;

ROLLBACK;
