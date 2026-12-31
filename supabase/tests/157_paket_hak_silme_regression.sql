-- ============================================================
-- 157_paket_hak_silme.sql için işlem içi regresyon testi
-- ============================================================
-- Göç uygulandıktan SONRA çalıştırılır; her fikstür sonda geri sarılır.
-- KURU KOŞU (göçü uygulamadan dene, hepsini geri sar):
--   { echo 'BEGIN;';
--     sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/157_paket_hak_silme.sql;
--     sed -e '/^BEGIN;$/d' supabase/tests/157_paket_hak_silme_regression.sql; } | psql … -f -
--
-- Kanıtlanan sözler:
--   0. Yapı: tetikleyici var; fonksiyon istemciye kapalı ve SECURITY DEFINER.
--   1. Oturumlu kullanıcı bitmiş paket seansını silince hak döner, deftere
--      yazılır, bitmiş paket yeniden açılır.
--   2. "Gelmedi, hak düştü" denmiş randevu silinince de hak döner.
--   3. Hakkı düşmemiş seans (paketi bitmişti) silinince hak ÜRETİLMEZ.
--   4. Planlı, iptal edilmiş ve bağsız randevunun silinmesi pakete dokunmaz.
--   5. İptal edilmiş paket geri açılmaz; bozuk bağ silmeyi engellemez.
--   6. Hesap ve işletme silme, içinde hakkı düşmüş seans varken de tamamlanır.
-- ============================================================

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_157_release_deleted_right'
                     AND tgrelid = 'public.reservations'::regclass) THEN
        RAISE EXCEPTION '0: trg_157_release_deleted_right yok';
    END IF;
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.release_deleted_right()'::regprocedure) THEN
        RAISE EXCEPTION '0: release_deleted_right SECURITY DEFINER değil';
    END IF;
    IF has_function_privilege('authenticated', 'public.release_deleted_right()', 'EXECUTE')
       OR has_function_privilege('anon', 'public.release_deleted_right()', 'EXECUTE') THEN
        RAISE EXCEPTION '0: release_deleted_right istemciye açık';
    END IF;
END;
$$;

-- ── Fikstürler ──────────────────────────────────────────────────────────────
INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
) VALUES (
    '00000000-0000-0000-0000-000000000000', '15700000-0000-4000-8000-000000000001',
    'authenticated', 'authenticated', 'paket-157@timeflow.test', '', now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
);
SELECT set_config('t157.u', '15700000-0000-4000-8000-000000000001', true);
SELECT set_config('t157.o', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '15700000-0000-4000-8000-000000000001'), true);

INSERT INTO public.customers (id, user_id, organization_id, name, phone)
VALUES ('15700000-0000-4000-8000-000000000101', current_setting('t157.u')::UUID, current_setting('t157.o')::UUID, 'Paket Silme', '05000001571');

DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        INSERT INTO public.org_entitlement (organization_id, state, plan, last_event)
        VALUES (current_setting('t157.o')::UUID, 'active', 'pro', 't157')
        ON CONFLICT (organization_id) DO UPDATE
            SET state = 'active', expires_at = NULL, grace_until = NULL, last_event = 't157';
    END IF;
END;
$$;

-- A: 3 seans, 2 kullanılmış · B: 2 seans, 1 kullanılmış (aşağıda toplamı 1'e
-- iner: bağ var, hak yok) · C: 5 seans, 2 kullanılmış
INSERT INTO public.treatment_plans (id, organization_id, customer_id, title, status, session_count, sessions_done, plan_kind)
VALUES
    ('15700000-0000-4000-8000-000000000201', current_setting('t157.o')::UUID, '15700000-0000-4000-8000-000000000101', 'Lazer', 'active', 3, 2, 'paket'),
    ('15700000-0000-4000-8000-000000000202', current_setting('t157.o')::UUID, '15700000-0000-4000-8000-000000000101', 'Masaj', 'active', 2, 1, 'paket'),
    ('15700000-0000-4000-8000-000000000203', current_setting('t157.o')::UUID, '15700000-0000-4000-8000-000000000101', 'Cilt', 'active', 5, 2, 'paket');

INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                 date, start_time, end_time, service, status, custom_fields)
SELECT f.id, current_setting('t157.u')::UUID, current_setting('t157.o')::UUID,
       '15700000-0000-4000-8000-000000000101', 'Paket Silme', '05000001571',
       (now() AT TIME ZONE 'Europe/Istanbul')::date, f.st, f.en, f.svc, 'confirmed', f.cf
FROM (VALUES
    ('15700000-0000-4000-8000-000000000301'::UUID, '09:00'::TIME, '09:30'::TIME, 'Lazer', '{"paket_plan_id":"15700000-0000-4000-8000-000000000201"}'::jsonb),
    ('15700000-0000-4000-8000-000000000302'::UUID, '10:00'::TIME, '10:30'::TIME, 'Masaj', '{"paket_plan_id":"15700000-0000-4000-8000-000000000202"}'::jsonb),
    ('15700000-0000-4000-8000-000000000303'::UUID, '11:00'::TIME, '11:30'::TIME, 'Cilt', '{"paket_plan_id":"15700000-0000-4000-8000-000000000203"}'::jsonb),
    ('15700000-0000-4000-8000-000000000304'::UUID, '12:00'::TIME, '12:30'::TIME, 'Cilt', '{"paket_plan_id":"15700000-0000-4000-8000-000000000203"}'::jsonb),
    ('15700000-0000-4000-8000-000000000305'::UUID, '13:00'::TIME, '13:30'::TIME, 'Cilt', '{"paket_plan_id":"15700000-0000-4000-8000-000000000203"}'::jsonb),
    ('15700000-0000-4000-8000-000000000306'::UUID, '14:00'::TIME, '14:30'::TIME, 'Manikür', '{"kvkk_onay":"evet"}'::jsonb)
) AS f(id, st, en, svc, cf);

-- Bağ kurulduktan sonra paketin toplamı düşürüldü: seansın hakkı kalmadı.
UPDATE public.treatment_plans SET session_count = 1, status = 'completed' WHERE id = '15700000-0000-4000-8000-000000000202';

CREATE FUNCTION pg_temp.bekle(p_ad TEXT, p_plan TEXT, p_done INT, p_status TEXT) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
    SELECT sessions_done, status INTO r FROM public.treatment_plans WHERE id = ('15700000-0000-4000-8000-000000000' || p_plan)::UUID;
    IF r.sessions_done <> p_done OR r.status <> p_status THEN
        RAISE EXCEPTION '%: % kullanılan ve % bekleniyordu, % ve % bulundu', p_ad, p_done, p_status, r.sessions_done, r.status;
    END IF;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"15700000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- ── 1) Bitmiş paket seansı silinir ──────────────────────────────────────────
SET LOCAL ROLE authenticated;
UPDATE public.reservations SET status = 'completed' WHERE id = '15700000-0000-4000-8000-000000000301';
SELECT public.consume_plan_session('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000301');
RESET ROLE;
SELECT pg_temp.bekle('1a', '201', 3, 'completed');
SET LOCAL ROLE authenticated;
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000301';
RESET ROLE;
SELECT pg_temp.bekle('1b', '201', 2, 'active');
DO $$
DECLARE r RECORD; n INT;
BEGIN
    IF EXISTS (SELECT 1 FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000301') THEN RAISE EXCEPTION '1: kayıt silinmedi'; END IF;
    SELECT count(*) INTO n FROM public.package_rights_ledger WHERE plan_id = '15700000-0000-4000-8000-000000000201' AND kind = 'release';
    IF n <> 1 THEN RAISE EXCEPTION '1: defterde % iade satırı (1 bekleniyordu)', n; END IF;
    SELECT * INTO r FROM public.package_rights_ledger WHERE plan_id = '15700000-0000-4000-8000-000000000201' AND kind = 'release';
    IF r.field <> 'used' OR r.prev_value <> 3 OR r.new_value <> 2 OR r.delta <> -1 OR r.reason <> 'Seans silindi, hak geri verildi' THEN
        RAISE EXCEPTION '1: iade satırı yanlış: %', r;
    END IF;
END;
$$;

-- ── 2) Gelmedi, hak düştü ───────────────────────────────────────────────────
UPDATE public.reservations SET no_show_at = now(), custom_fields = custom_fields || '{"paket_sayildi":true}'::jsonb WHERE id = '15700000-0000-4000-8000-000000000303';
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000303';
SELECT pg_temp.bekle('2', '203', 1, 'active');

-- ── 3) Hakkı düşmemiş seans hak üretmez ─────────────────────────────────────
UPDATE public.reservations SET status = 'completed' WHERE id = '15700000-0000-4000-8000-000000000302';
DO $$
DECLARE res JSONB;
BEGIN
    res := public.consume_plan_session('15700000-0000-4000-8000-000000000202', '15700000-0000-4000-8000-000000000302');
    IF res ->> 'reason' <> 'plan_exhausted' THEN RAISE EXCEPTION '3: plan_exhausted bekleniyordu: %', res; END IF;
END;
$$;
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000302';
SELECT pg_temp.bekle('3', '202', 1, 'completed');

-- ── 4) Planlı · önce iptal edilmiş · bağsız ─────────────────────────────────
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000304';
SELECT pg_temp.bekle('4a', '203', 1, 'active');
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000306';
SELECT pg_temp.bekle('4b', '203', 1, 'active');
UPDATE public.reservations SET status = 'completed' WHERE id = '15700000-0000-4000-8000-000000000305';
SELECT public.consume_plan_session('15700000-0000-4000-8000-000000000203', '15700000-0000-4000-8000-000000000305');
SELECT pg_temp.bekle('4c', '203', 2, 'active');
UPDATE public.reservations SET status = 'cancelled' WHERE id = '15700000-0000-4000-8000-000000000305';
SELECT pg_temp.bekle('4d', '203', 1, 'active');
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000305';
SELECT pg_temp.bekle('4e', '203', 1, 'active');   -- 156 zaten vermişti, ikinci kez dönmez

-- ── 5) İptal edilmiş paket · bozuk bağ ──────────────────────────────────────
INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                 date, start_time, end_time, service, status, custom_fields)
SELECT f.id, current_setting('t157.u')::UUID, current_setting('t157.o')::UUID, '15700000-0000-4000-8000-000000000101', 'Paket Silme', '05000001571',
       (now() AT TIME ZONE 'Europe/Istanbul')::date, f.st, f.en, 'Lazer', 'confirmed', f.cf
FROM (VALUES
    ('15700000-0000-4000-8000-000000000307'::UUID, '15:00'::TIME, '15:30'::TIME, '{"paket_plan_id":"15700000-0000-4000-8000-000000000201"}'::jsonb),
    ('15700000-0000-4000-8000-000000000308'::UUID, '16:00'::TIME, '16:30'::TIME, '{"kvkk_onay":"evet"}'::jsonb),
    ('15700000-0000-4000-8000-000000000309'::UUID, '17:00'::TIME, '17:30'::TIME, '{"paket_plan_id":"15700000-0000-4000-8000-000000000203"}'::jsonb)
) AS f(id, st, en, cf);
UPDATE public.reservations SET status = 'completed' WHERE id = '15700000-0000-4000-8000-000000000307';
SELECT public.consume_plan_session('15700000-0000-4000-8000-000000000201', '15700000-0000-4000-8000-000000000307');
UPDATE public.treatment_plans SET status = 'cancelled' WHERE id = '15700000-0000-4000-8000-000000000201';
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000307';
SELECT pg_temp.bekle('5a', '201', 2, 'cancelled');
UPDATE public.reservations SET custom_fields = '{"paket_plan_id":"bozuk","paket_sayildi":true}'::jsonb WHERE id = '15700000-0000-4000-8000-000000000308';
DELETE FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000308';
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.reservations WHERE id = '15700000-0000-4000-8000-000000000308') THEN RAISE EXCEPTION '5b: bozuk bağ silmeyi engelledi'; END IF;
END;
$$;

-- ── 6) Hesap ve işletme silme takılmaz ──────────────────────────────────────
UPDATE public.reservations SET status = 'completed' WHERE id = '15700000-0000-4000-8000-000000000309';
SELECT public.consume_plan_session('15700000-0000-4000-8000-000000000203', '15700000-0000-4000-8000-000000000309');
SELECT pg_temp.bekle('6', '203', 2, 'active');
-- Hesapla birlikte: randevular işletmeden de paketten de önce gider (en zor sıra).
DELETE FROM auth.users WHERE id = current_setting('t157.u')::UUID;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.organizations WHERE id = current_setting('t157.o')::UUID)
       OR EXISTS (SELECT 1 FROM public.package_rights_ledger WHERE plan_id = '15700000-0000-4000-8000-000000000203') THEN
        RAISE EXCEPTION '6: işletme silinemedi ya da defteri kaldı';
    END IF;
END;
$$;

SELECT 'paket hak silme (157) regression: ok' AS result;

ROLLBACK;
