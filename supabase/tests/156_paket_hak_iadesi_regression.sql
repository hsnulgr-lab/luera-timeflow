-- ============================================================
-- 156_paket_hak_iadesi.sql için işlem içi regresyon testi
-- ============================================================
-- Göç uygulandıktan SONRA çalıştırılır; her fikstür sonda geri sarılır.
-- KURU KOŞU (göçü uygulamadan dene, hepsini geri sar):
--   { echo 'BEGIN;';
--     sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/156_paket_hak_iadesi.sql;
--     sed -e '/^BEGIN;$/d' supabase/tests/156_paket_hak_iadesi_regression.sql; } | psql … -f -
--
-- Kanıtlanan sözler:
--   0. Yapı: tetikleyici var; fonksiyonlar istemciye kapalı ve SECURITY
--      DEFINER (seansı geri alan kişinin paket yetkisine bağlı kalmasın).
--   1. Biten paket seansı iptal edilince hak geri gelir, deftere yazılır,
--      bitmiş paket yeniden açılır.
--   2. "Bitir"i geri almak da hakkı geri verir; yeniden bitince yine 1 düşer.
--   3. İptali geri alıp yeniden bitirmek hakkı bir kez düşürür.
--   4. Hakkı düşmemiş seansın (paket bitmişti) iptali hak ÜRETMEZ.
--   5. Bitmemiş seansta hak düşmez (geç kalan istek).
--   6. Eski kopyayla yazılan alanlar sayılmış işaretini ve bağı silemez.
--   7. İptal edilmiş paket geri açılmaz; bağsız seans hiçbir şeye dokunmaz.
--   8. Oturumlu kullanıcı kendi randevusunu iptal edince de çalışır.
-- ============================================================

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_156_return_package_right'
                     AND tgrelid = 'public.reservations'::regclass) THEN
        RAISE EXCEPTION '0: trg_156_return_package_right yok';
    END IF;
    IF NOT (SELECT bool_and(prosecdef) FROM pg_proc
             WHERE oid IN ('public.return_package_right()'::regprocedure,
                           'public.consume_plan_session_core(uuid,uuid,uuid)'::regprocedure)) THEN
        RAISE EXCEPTION '0: fonksiyonlar SECURITY DEFINER değil';
    END IF;
    IF has_function_privilege('authenticated', 'public.return_package_right()', 'EXECUTE')
       OR has_function_privilege('anon', 'public.return_package_right()', 'EXECUTE') THEN
        RAISE EXCEPTION '0: return_package_right istemciye açık';
    END IF;
    IF has_function_privilege('authenticated', 'public.consume_plan_session_core(uuid,uuid,uuid)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.consume_plan_session_core(uuid,uuid,uuid)', 'EXECUTE')
       OR has_function_privilege('service_role', 'public.consume_plan_session_core(uuid,uuid,uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION '0: consume_plan_session_core dışarıya açık';
    END IF;
END;
$$;

-- ── Fikstürler ──────────────────────────────────────────────────────────────
INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
) VALUES (
    '00000000-0000-0000-0000-000000000000', '15600000-0000-4000-8000-000000000001',
    'authenticated', 'authenticated', 'paket-156@timeflow.test', '', now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
);
SELECT set_config('t156.u', '15600000-0000-4000-8000-000000000001', true);
SELECT set_config('t156.o', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '15600000-0000-4000-8000-000000000001'), true);

INSERT INTO public.customers (id, user_id, organization_id, name, phone)
VALUES ('15600000-0000-4000-8000-000000000101', current_setting('t156.u')::UUID, current_setting('t156.o')::UUID, 'Paket İade', '05000001561');

DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        INSERT INTO public.org_entitlement (organization_id, state, plan, last_event)
        VALUES (current_setting('t156.o')::UUID, 'active', 'pro', 't156')
        ON CONFLICT (organization_id) DO UPDATE
            SET state = 'active', expires_at = NULL, grace_until = NULL, last_event = 't156';
    END IF;
END;
$$;

-- A: 3 seans, 2 kullanılmış · B: 2 seans, 1 kullanılmış (aşağıda toplamı 1'e
-- iner: bağ var, hak yok) · C: 4 seans, 1 kullanılmış
INSERT INTO public.treatment_plans (id, organization_id, customer_id, title, status, session_count, sessions_done, plan_kind)
VALUES
    ('15600000-0000-4000-8000-000000000201', current_setting('t156.o')::UUID, '15600000-0000-4000-8000-000000000101', 'Lazer', 'active', 3, 2, 'paket'),
    ('15600000-0000-4000-8000-000000000202', current_setting('t156.o')::UUID, '15600000-0000-4000-8000-000000000101', 'Masaj', 'active', 2, 1, 'paket'),
    ('15600000-0000-4000-8000-000000000203', current_setting('t156.o')::UUID, '15600000-0000-4000-8000-000000000101', 'Cilt', 'active', 4, 1, 'paket');

INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                 date, start_time, end_time, service, status, custom_fields)
SELECT f.id, current_setting('t156.u')::UUID, current_setting('t156.o')::UUID,
       '15600000-0000-4000-8000-000000000101', 'Paket İade', '05000001561',
       (now() AT TIME ZONE 'Europe/Istanbul')::date, f.st, f.en, f.svc, 'confirmed', f.cf
FROM (VALUES
    ('15600000-0000-4000-8000-000000000301'::UUID, '09:00'::TIME, '09:30'::TIME, 'Lazer', '{"paket_plan_id":"15600000-0000-4000-8000-000000000201","paket_seans":"3/3","kvkk_onay":"evet"}'::jsonb),
    ('15600000-0000-4000-8000-000000000302'::UUID, '13:00'::TIME, '13:30'::TIME, 'Masaj', '{"paket_plan_id":"15600000-0000-4000-8000-000000000202"}'::jsonb),
    ('15600000-0000-4000-8000-000000000303'::UUID, '10:00'::TIME, '10:30'::TIME, 'Cilt', '{"paket_plan_id":"15600000-0000-4000-8000-000000000203","paket_seans":"2/4"}'::jsonb),
    ('15600000-0000-4000-8000-000000000304'::UUID, '11:00'::TIME, '11:30'::TIME, 'Cilt', '{"paket_plan_id":"15600000-0000-4000-8000-000000000203","paket_seans":"3/4"}'::jsonb),
    ('15600000-0000-4000-8000-000000000305'::UUID, '12:00'::TIME, '12:30'::TIME, 'Manikür', '{"kvkk_onay":"evet"}'::jsonb)
) AS f(id, st, en, svc, cf);

-- Bağ kurulduktan sonra paketin toplamı düşürüldü: seansın hakkı kalmadı.
UPDATE public.treatment_plans SET session_count = 1, status = 'completed'
 WHERE id = '15600000-0000-4000-8000-000000000202';

CREATE FUNCTION pg_temp.bekle(p_ad TEXT, p_plan TEXT, p_done INT, p_status TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
    SELECT sessions_done, status INTO r FROM public.treatment_plans
     WHERE id = ('15600000-0000-4000-8000-000000000' || p_plan)::UUID;
    IF r.sessions_done <> p_done OR r.status <> p_status THEN
        RAISE EXCEPTION '%: % kullanılan ve % bekleniyordu, % ve % bulundu', p_ad, p_done, p_status, r.sessions_done, r.status;
    END IF;
END;
$$;

-- 8 için: bundan sonrası oturumlu kullanıcı adına yazılıyor.
SELECT set_config('request.jwt.claims', '{"sub":"15600000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- ── 1) Bitti → iptal ────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
UPDATE public.reservations SET status = 'completed' WHERE id = '15600000-0000-4000-8000-000000000301';
SELECT public.consume_plan_session('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-000000000301');
RESET ROLE;
SELECT pg_temp.bekle('1a', '201', 3, 'completed');
SET LOCAL ROLE authenticated;
UPDATE public.reservations SET status = 'cancelled' WHERE id = '15600000-0000-4000-8000-000000000301';
RESET ROLE;
SELECT pg_temp.bekle('1b', '201', 2, 'active');

DO $$
DECLARE cf JSONB; r RECORD; n INT;
BEGIN
    SELECT custom_fields INTO cf FROM public.reservations WHERE id = '15600000-0000-4000-8000-000000000301';
    IF cf ? 'paket_sayildi' THEN RAISE EXCEPTION '1: iptal edilen seansta sayılmış işareti kaldı'; END IF;
    IF cf ->> 'paket_plan_id' IS NULL OR cf ->> 'kvkk_onay' <> 'evet' THEN RAISE EXCEPTION '1: öteki alanlar kayboldu: %', cf; END IF;
    SELECT count(*) INTO n FROM public.package_rights_ledger
     WHERE plan_id = '15600000-0000-4000-8000-000000000201' AND kind = 'release';
    IF n <> 1 THEN RAISE EXCEPTION '1: defterde % iade satırı (1 bekleniyordu)', n; END IF;
    SELECT * INTO r FROM public.package_rights_ledger
     WHERE plan_id = '15600000-0000-4000-8000-000000000201' AND kind = 'release';
    IF r.field <> 'used' OR r.prev_value <> 3 OR r.new_value <> 2 OR r.delta <> -1 THEN RAISE EXCEPTION '1: iade satırı yanlış: %', r; END IF;
END;
$$;

-- ── 3) İptali geri al (seans yine bitti) → hak bir kez düşer ────────────────
UPDATE public.reservations SET status = 'completed' WHERE id = '15600000-0000-4000-8000-000000000301';
SELECT public.consume_plan_session('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-000000000301');
SELECT public.consume_plan_session('15600000-0000-4000-8000-000000000201', '15600000-0000-4000-8000-000000000301');
SELECT pg_temp.bekle('3', '201', 3, 'completed');

-- ── 2) "Bitir"i geri al → hak döner; yeniden bitince yine 1 düşer ───────────
UPDATE public.reservations SET status = 'completed' WHERE id = '15600000-0000-4000-8000-000000000303';
SELECT public.consume_plan_session('15600000-0000-4000-8000-000000000203', '15600000-0000-4000-8000-000000000303');
SELECT pg_temp.bekle('2a', '203', 2, 'active');
UPDATE public.reservations SET status = 'confirmed' WHERE id = '15600000-0000-4000-8000-000000000303';
SELECT pg_temp.bekle('2b', '203', 1, 'active');
UPDATE public.reservations SET status = 'completed' WHERE id = '15600000-0000-4000-8000-000000000303';
SELECT public.consume_plan_session('15600000-0000-4000-8000-000000000203', '15600000-0000-4000-8000-000000000303');
SELECT pg_temp.bekle('2c', '203', 2, 'active');

-- ── 4) Hakkı düşmemiş seansın iptali hak üretmez ────────────────────────────
UPDATE public.reservations SET status = 'completed' WHERE id = '15600000-0000-4000-8000-000000000302';
DO $$
DECLARE res JSONB;
BEGIN
    res := public.consume_plan_session('15600000-0000-4000-8000-000000000202', '15600000-0000-4000-8000-000000000302');
    IF res ->> 'reason' <> 'plan_exhausted' THEN RAISE EXCEPTION '4: plan_exhausted bekleniyordu: %', res; END IF;
END;
$$;
UPDATE public.reservations SET status = 'cancelled' WHERE id = '15600000-0000-4000-8000-000000000302';
SELECT pg_temp.bekle('4', '202', 1, 'completed');

-- ── 5) Bitmemiş seansta hak düşmez ──────────────────────────────────────────
DO $$
DECLARE res JSONB;
BEGIN
    res := public.consume_plan_session('15600000-0000-4000-8000-000000000203', '15600000-0000-4000-8000-000000000304');
    IF (res ->> 'counted')::BOOLEAN OR res ->> 'reason' <> 'not_completed' THEN RAISE EXCEPTION '5: bitmemiş seansta hak düştü: %', res; END IF;
    IF (SELECT custom_fields ? 'paket_sayildi' FROM public.reservations WHERE id = '15600000-0000-4000-8000-000000000304') THEN
        RAISE EXCEPTION '5: bitmemiş seansa sayılmış işareti basıldı';
    END IF;
END;
$$;
SELECT pg_temp.bekle('5', '203', 2, 'active');

-- ── 6) Eski kopya sayılmış işaretini ve bağı silemez ────────────────────────
UPDATE public.reservations SET custom_fields = '{"cash_discount_redeemed":true}'::jsonb
 WHERE id = '15600000-0000-4000-8000-000000000303';
DO $$
DECLARE cf JSONB;
BEGIN
    SELECT custom_fields INTO cf FROM public.reservations WHERE id = '15600000-0000-4000-8000-000000000303';
    IF cf ->> 'paket_sayildi' IS DISTINCT FROM 'true' OR cf ->> 'paket_plan_id' IS NULL OR cf ->> 'cash_discount_redeemed' <> 'true' THEN
        RAISE EXCEPTION '6: eski kopya paket bilgisini sildi: %', cf;
    END IF;
END;
$$;
SELECT public.consume_plan_session('15600000-0000-4000-8000-000000000203', '15600000-0000-4000-8000-000000000303');
SELECT pg_temp.bekle('6', '203', 2, 'active');

-- ── 7) İptal edilmiş paket geri açılmaz · bağsız seans ──────────────────────
UPDATE public.treatment_plans SET status = 'cancelled' WHERE id = '15600000-0000-4000-8000-000000000203';
UPDATE public.reservations SET status = 'cancelled' WHERE id = '15600000-0000-4000-8000-000000000303';
SELECT pg_temp.bekle('7a', '203', 1, 'cancelled');
UPDATE public.reservations SET status = 'completed' WHERE id = '15600000-0000-4000-8000-000000000305';
UPDATE public.reservations SET status = 'cancelled' WHERE id = '15600000-0000-4000-8000-000000000305';
DO $$
BEGIN
    IF (SELECT custom_fields FROM public.reservations WHERE id = '15600000-0000-4000-8000-000000000305') <> '{"kvkk_onay":"evet"}'::jsonb THEN
        RAISE EXCEPTION '7: bağsız seansın alanları değişti';
    END IF;
END;
$$;

SELECT 'paket hak iadesi (156) regression: ok' AS result;

ROLLBACK;
