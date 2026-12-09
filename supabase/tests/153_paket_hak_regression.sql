-- ============================================================
-- 153_paket_hak_kurali.sql için işlem içi regresyon testi
-- ============================================================
-- Göç uygulandıktan SONRA çalıştırılır; her fikstür sonda geri sarılır:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/153_paket_hak_regression.sql
--
-- KURU KOŞU — göçü uygulamadan, aynı işlemin içinde dene ve hepsini geri sar
-- (göçün kendi BEGIN/COMMIT'i ve bu dosyanın BEGIN'i sökülüyor):
--   { echo 'BEGIN;';
--     sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/153_paket_hak_kurali.sql;
--     sed -e '/^BEGIN;$/d' supabase/tests/153_paket_hak_regression.sql; } | psql … -f -
--
-- Kanıtlanan sözler:
--   0. Yapı: tetikleyici var; cover_reservation_from_plan authenticated'a
--      açık, anon'a kapalı; tetikleyici fonksiyonu istemciye kapalı.
--   1. 4 seanslık, 1'i kullanılmış pakete 3 ileri randevu bağlanır, 4.'sü
--      package_rights_full ile reddedilir.
--   2. Bağı aynı kalan güncellemeler (not, saat, paket_sayildi) geçer.
--   3. İptal hakkı boşaltır; iptal edilmişi geri açmak hak doluysa reddedilir.
--   4. Sayılmış (paket_sayildi) satır hak ayırmaz — dolu pakette de yazılır;
--      sayılmış bağlı seans "bekleyen" sayılmaz.
--   5. İptal edilmiş paket ve başka müşterinin paketi reddedilir.
--   6. cover_reservation_from_plan: bitmiş seansı bağlar + hakkı aynı
--      işlemde düşer + deftere yazar; ikinci çağrı zararsız; bitmemiş seansı
--      yalnız bağlar; ödenmiş / başka pakete bağlı / dolu pakette reddeder;
--      başka işletmenin kullanıcısı ve aboneliği kapalı işletme çağıramaz.
-- ============================================================

BEGIN;

-- ── 0) Yapı ─────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
         WHERE tgname = 'trg_153_guard_package_link'
           AND tgrelid = 'public.reservations'::regclass
    ) THEN
        RAISE EXCEPTION '0: trg_153_guard_package_link yok';
    END IF;
    IF NOT has_function_privilege('authenticated', 'public.cover_reservation_from_plan(uuid,uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION '0: cover_reservation_from_plan authenticated''a kapalı';
    END IF;
    IF has_function_privilege('anon', 'public.cover_reservation_from_plan(uuid,uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION '0: cover_reservation_from_plan anon''a açık';
    END IF;
    IF has_function_privilege('authenticated', 'public.guard_package_link()', 'EXECUTE') THEN
        RAISE EXCEPTION '0: guard_package_link authenticated''a açık';
    END IF;
END;
$$;

-- ── Fikstürler (süper kullanıcı) ────────────────────────────────────────────
-- handle_new_user her auth fikstürü için bir işletme ve sahip üyeliği açar.
INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
)
SELECT
    '00000000-0000-0000-0000-000000000000', fixture.id,
    'authenticated', 'authenticated', fixture.email, '', now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    '', '', '', ''
FROM (VALUES
    ('15300000-0000-4000-8000-000000000001'::UUID, 'paket-153-1@timeflow.test'),
    ('15300000-0000-4000-8000-000000000002'::UUID, 'paket-153-2@timeflow.test')
) AS fixture(id, email);

SELECT set_config('t153.u', '15300000-0000-4000-8000-000000000001', true);
SELECT set_config('t153.o', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '15300000-0000-4000-8000-000000000001'), true);
SELECT set_config('t153.today', ((now() AT TIME ZONE 'Europe/Istanbul')::date)::TEXT, true);

INSERT INTO public.customers (id, user_id, organization_id, name, phone)
VALUES
    ('15300000-0000-4000-8000-000000000101', current_setting('t153.u')::UUID, current_setting('t153.o')::UUID, 'Paket Bir', '05000001531'),
    ('15300000-0000-4000-8000-000000000102', current_setting('t153.u')::UUID, current_setting('t153.o')::UUID, 'Paket İki', '05000001532');

-- P: 4 seans, 1 kullanılmış · Q: iptal edilmiş · R: 3 seans, boş · S: başka müşterinin
INSERT INTO public.treatment_plans (id, organization_id, customer_id, title, status, session_count, sessions_done, plan_kind)
VALUES
    ('15300000-0000-4000-8000-000000000201', current_setting('t153.o')::UUID, '15300000-0000-4000-8000-000000000101', 'Lazer Epilasyon', 'active', 4, 1, 'paket'),
    ('15300000-0000-4000-8000-000000000202', current_setting('t153.o')::UUID, '15300000-0000-4000-8000-000000000101', 'Cilt Bakımı', 'cancelled', 4, 0, 'paket'),
    ('15300000-0000-4000-8000-000000000203', current_setting('t153.o')::UUID, '15300000-0000-4000-8000-000000000101', 'Masaj', 'active', 3, 0, 'paket'),
    ('15300000-0000-4000-8000-000000000204', current_setting('t153.o')::UUID, '15300000-0000-4000-8000-000000000102', 'Masaj', 'active', 3, 0, 'paket');

-- ── 1) Hakkı kadar bağ ──────────────────────────────────────────────────────
DO $$
DECLARE
    u UUID := current_setting('t153.u')::UUID;
    o UUID := current_setting('t153.o')::UUID;
    d DATE := current_setting('t153.today')::DATE;
    c UUID := '15300000-0000-4000-8000-000000000101';
    p TEXT := '15300000-0000-4000-8000-000000000201';
    i INT;
BEGIN
    FOR i IN 1..3 LOOP
        INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                         date, start_time, end_time, service, status, custom_fields)
        VALUES (('15300000-0000-4000-8000-00000000030' || i)::UUID, u, o, c, 'Paket Bir', '05000001531',
                d + 7 * i, '10:00', '11:00', 'Lazer Epilasyon', 'confirmed',
                jsonb_build_object('paket_plan_id', p, 'paket_seans', (1 + i) || '/4'));
    END LOOP;

    BEGIN
        INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                         date, start_time, end_time, service, status, custom_fields)
        VALUES ('15300000-0000-4000-8000-000000000304', u, o, c, 'Paket Bir', '05000001531',
                d + 28, '10:00', '11:00', 'Lazer Epilasyon', 'confirmed',
                jsonb_build_object('paket_plan_id', p));
        RAISE EXCEPTION '1: hakkı dolu pakete 4. bağ kabul edildi';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'package_rights_full' THEN RAISE; END IF;
    END;

    -- Bağsız randevu kuraldan etkilenmez.
    INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                     date, start_time, end_time, service, status)
    VALUES ('15300000-0000-4000-8000-000000000305', u, o, c, 'Paket Bir', '05000001531',
            d + 28, '12:00', '13:00', 'Lazer Epilasyon', 'confirmed');
END;
$$;

-- ── 2) Bağı aynı kalan güncellemeler geçer ──────────────────────────────────
UPDATE public.reservations
   SET custom_fields = custom_fields || '{"not":"x"}'::jsonb, start_time = '10:30', end_time = '11:30'
 WHERE id = '15300000-0000-4000-8000-000000000301';
UPDATE public.reservations SET status = 'completed'
 WHERE id = '15300000-0000-4000-8000-000000000302';
UPDATE public.reservations SET status = 'confirmed'
 WHERE id = '15300000-0000-4000-8000-000000000302';

-- Göçten önce fazla bağlanmış (ya da toplamı sonradan düşürülmüş) paketin
-- eski randevuları düzenlenebilmeli: kural yalnız YENİ bağa bakar.
UPDATE public.treatment_plans SET session_count = 2 WHERE id = '15300000-0000-4000-8000-000000000201';
UPDATE public.reservations
   SET custom_fields = custom_fields || '{"not":"y"}'::jsonb, date = date + 1
 WHERE id = '15300000-0000-4000-8000-000000000303';
UPDATE public.treatment_plans SET session_count = 4 WHERE id = '15300000-0000-4000-8000-000000000201';

-- ── 3) İptal hakkı boşaltır; dolu pakette iptalden geri dönülemez ───────────
DO $$
DECLARE
    u UUID := current_setting('t153.u')::UUID;
    o UUID := current_setting('t153.o')::UUID;
    d DATE := current_setting('t153.today')::DATE;
BEGIN
    UPDATE public.reservations SET status = 'cancelled'
     WHERE id = '15300000-0000-4000-8000-000000000303';

    -- Boşalan hakka bağlanan randevu: bağsızken pakete bağlanıyor.
    UPDATE public.reservations
       SET custom_fields = custom_fields || '{"paket_plan_id":"15300000-0000-4000-8000-000000000201"}'::jsonb
     WHERE id = '15300000-0000-4000-8000-000000000305';

    BEGIN
        UPDATE public.reservations SET status = 'confirmed'
         WHERE id = '15300000-0000-4000-8000-000000000303';
        RAISE EXCEPTION '3: dolu pakette iptal edilmiş bağlı randevu geri açıldı';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'package_rights_full' THEN RAISE; END IF;
    END;
END;
$$;

-- ── 4) Sayılmış satır hak ayırmaz ───────────────────────────────────────────
INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                 date, start_time, end_time, service, status, custom_fields)
VALUES ('15300000-0000-4000-8000-000000000306', current_setting('t153.u')::UUID, current_setting('t153.o')::UUID,
        '15300000-0000-4000-8000-000000000101', 'Paket Bir', '05000001531',
        current_setting('t153.today')::DATE + 1, '09:00', '09:30', 'Lazer Epilasyon', 'completed',
        '{"paket_plan_id":"15300000-0000-4000-8000-000000000201","paket_sayildi":true}'::jsonb);

-- Sayılmış bağlı seans "bekleyen" de sayılmaz: hakkı zaten kullanılanda.
-- T: 2 seans, 1 kullanılmış (bugünkü sayılmış seans) → 1 ileri randevu sığar.
INSERT INTO public.treatment_plans (id, organization_id, customer_id, title, status, session_count, sessions_done, plan_kind)
VALUES ('15300000-0000-4000-8000-000000000205', current_setting('t153.o')::UUID,
        '15300000-0000-4000-8000-000000000101', 'Kaş Laminasyonu', 'active', 2, 1, 'paket');
INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                 date, start_time, end_time, service, status, custom_fields)
VALUES
    ('15300000-0000-4000-8000-000000000309', current_setting('t153.u')::UUID, current_setting('t153.o')::UUID,
     '15300000-0000-4000-8000-000000000101', 'Paket Bir', '05000001531',
     current_setting('t153.today')::DATE, '11:00', '11:30', 'Kaş Laminasyonu', 'completed',
     '{"paket_plan_id":"15300000-0000-4000-8000-000000000205","paket_sayildi":true}'::jsonb),
    ('15300000-0000-4000-8000-000000000310', current_setting('t153.u')::UUID, current_setting('t153.o')::UUID,
     '15300000-0000-4000-8000-000000000101', 'Paket Bir', '05000001531',
     current_setting('t153.today')::DATE + 30, '11:00', '11:30', 'Kaş Laminasyonu', 'confirmed',
     '{"paket_plan_id":"15300000-0000-4000-8000-000000000205"}'::jsonb);

-- ── 5) İptal edilmiş paket · başka müşterinin paketi ────────────────────────
DO $$
DECLARE
    u UUID := current_setting('t153.u')::UUID;
    o UUID := current_setting('t153.o')::UUID;
    d DATE := current_setting('t153.today')::DATE;
BEGIN
    BEGIN
        INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                         date, start_time, end_time, service, status, custom_fields)
        VALUES ('15300000-0000-4000-8000-000000000307', u, o, '15300000-0000-4000-8000-000000000101', 'Paket Bir', '05000001531',
                d + 3, '14:00', '15:00', 'Cilt Bakımı', 'confirmed',
                '{"paket_plan_id":"15300000-0000-4000-8000-000000000202"}'::jsonb);
        RAISE EXCEPTION '5: iptal edilmiş pakete bağ kabul edildi';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'package_plan_unavailable' THEN RAISE; END IF;
    END;

    BEGIN
        INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                         date, start_time, end_time, service, status, custom_fields)
        VALUES ('15300000-0000-4000-8000-000000000308', u, o, '15300000-0000-4000-8000-000000000101', 'Paket Bir', '05000001531',
                d + 3, '15:00', '16:00', 'Masaj', 'confirmed',
                '{"paket_plan_id":"15300000-0000-4000-8000-000000000204"}'::jsonb);
        RAISE EXCEPTION '5: başka müşterinin paketine bağ kabul edildi';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'package_plan_unavailable' THEN RAISE; END IF;
    END;
END;
$$;

-- ── 6) Paketten karşıla ─────────────────────────────────────────────────────
-- Fikstür randevuları (bağsız): 311 bitmiş, 312 bitmemiş, 313 ödenmiş,
-- 314 başka pakete bağlı, 315 bitmiş (dolu paket denemesi).
INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                 date, start_time, end_time, service, status, is_paid, custom_fields)
SELECT f.id, current_setting('t153.u')::UUID, current_setting('t153.o')::UUID,
       '15300000-0000-4000-8000-000000000101', 'Paket Bir', '05000001531',
       current_setting('t153.today')::DATE, f.st, f.en, 'Masaj', f.status, f.paid, f.cf
FROM (VALUES
    ('15300000-0000-4000-8000-000000000311'::UUID, '08:00'::TIME, '08:30'::TIME, 'completed', false, '{}'::jsonb),
    ('15300000-0000-4000-8000-000000000312'::UUID, '08:30'::TIME, '09:00'::TIME, 'confirmed', false, '{}'::jsonb),
    ('15300000-0000-4000-8000-000000000313'::UUID, '16:00'::TIME, '16:30'::TIME, 'completed', true,  '{}'::jsonb),
    ('15300000-0000-4000-8000-000000000314'::UUID, '16:30'::TIME, '17:00'::TIME, 'completed', false,
        '{"paket_plan_id":"15300000-0000-4000-8000-000000000201","paket_sayildi":true}'::jsonb),
    ('15300000-0000-4000-8000-000000000315'::UUID, '17:00'::TIME, '17:30'::TIME, 'completed', false, '{}'::jsonb)
) AS f(id, st, en, status, paid, cf);

-- Fikstür işletmesinin aboneliği açık (ENTITLEMENT_ENFORCE canlıda açık;
-- yeni işletmenin satırı kaynağa göre değişiyor — tahmine bırakılmıyor).
DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        INSERT INTO public.org_entitlement (organization_id, state, plan, last_event)
        VALUES (current_setting('t153.o')::UUID, 'active', 'pro', 't153')
        ON CONFLICT (organization_id) DO UPDATE
            SET state = 'active', expires_at = NULL, grace_until = NULL, last_event = 't153';
    END IF;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"15300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
    r_plan UUID := '15300000-0000-4000-8000-000000000203';  -- Masaj, 3 seans, boş
    res    JSONB;
BEGIN
    -- Bitmiş seans: bağ + hak aynı işlemde.
    res := public.cover_reservation_from_plan(r_plan, '15300000-0000-4000-8000-000000000311');
    IF NOT (res ->> 'linked')::BOOLEAN OR NOT (res ->> 'counted')::BOOLEAN OR (res ->> 'done')::INT <> 1 THEN
        RAISE EXCEPTION '6: bitmiş seans karşılanamadı: %', res;
    END IF;

    -- İkinci çağrı zararsız.
    res := public.cover_reservation_from_plan(r_plan, '15300000-0000-4000-8000-000000000311');
    IF NOT (res ->> 'already_linked')::BOOLEAN OR (res ->> 'counted')::BOOLEAN THEN
        RAISE EXCEPTION '6: ikinci çağrı hakkı yine düştü: %', res;
    END IF;

    -- Bitmemiş seans: yalnız bağ.
    res := public.cover_reservation_from_plan(r_plan, '15300000-0000-4000-8000-000000000312');
    IF NOT (res ->> 'linked')::BOOLEAN OR res ? 'counted' THEN
        RAISE EXCEPTION '6: bitmemiş seansta hak düştü: %', res;
    END IF;

    BEGIN
        PERFORM public.cover_reservation_from_plan(r_plan, '15300000-0000-4000-8000-000000000313');
        RAISE EXCEPTION '6: parası alınmış seans paketten karşılandı';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'reservation_already_paid' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.cover_reservation_from_plan(r_plan, '15300000-0000-4000-8000-000000000314');
        RAISE EXCEPTION '6: başka pakete bağlı seans yeniden bağlandı';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'reservation_already_linked' THEN RAISE; END IF;
    END;

    -- Lazer paketi (P) dolu: 1 kullanılmış + 3 bağlı bekleyen.
    BEGIN
        PERFORM public.cover_reservation_from_plan('15300000-0000-4000-8000-000000000201', '15300000-0000-4000-8000-000000000315');
        RAISE EXCEPTION '6: dolu paketten karşılandı';
    EXCEPTION WHEN check_violation THEN
        IF SQLERRM <> 'package_rights_full' THEN RAISE; END IF;
    END;
END;
$$;

-- Başka işletmenin kullanıcısı.
SELECT set_config('request.jwt.claims', '{"sub":"15300000-0000-4000-8000-000000000002","role":"authenticated"}', true);
DO $$
BEGIN
    BEGIN
        PERFORM public.cover_reservation_from_plan('15300000-0000-4000-8000-000000000203', '15300000-0000-4000-8000-000000000315');
        RAISE EXCEPTION '6: başka işletmenin kullanıcısı karşılayabildi';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

-- Aboneliği kapalı işletme: DEFINER fonksiyon RLS'teki kapıyı (087)
-- atlıyor, kapı gövdede soruluyor. 315 + Masaj paketi (1 boş hak) kapı
-- olmasa geçerdi.
RESET ROLE;
DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        UPDATE public.org_entitlement SET state = 'locked'
         WHERE organization_id = current_setting('t153.o')::UUID;
    END IF;
END;
$$;
SELECT set_config('request.jwt.claims', '{"sub":"15300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
    IF public.has_timeflow_access(current_setting('t153.o')::UUID) THEN
        RAISE NOTICE '6: ENTITLEMENT_ENFORCE kapalı — abonelik kapısı denemesi atlandı';
        RETURN;
    END IF;
    BEGIN
        PERFORM public.cover_reservation_from_plan('15300000-0000-4000-8000-000000000203', '15300000-0000-4000-8000-000000000315');
        RAISE EXCEPTION '6: aboneliği kapalı işletme karşılayabildi';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END;
$$;

RESET ROLE;

DO $$
DECLARE
    n INT;
BEGIN
    IF (SELECT sessions_done FROM public.treatment_plans WHERE id = '15300000-0000-4000-8000-000000000203') <> 1 THEN
        RAISE EXCEPTION '6: Masaj paketinin kullanılanı 1 değil';
    END IF;
    SELECT count(*) INTO n FROM public.package_rights_ledger
     WHERE plan_id = '15300000-0000-4000-8000-000000000203' AND kind = 'use';
    IF n <> 1 THEN RAISE EXCEPTION '6: defterde % kullanım satırı (1 bekleniyordu)', n; END IF;
    IF (SELECT custom_fields ->> 'paket_sayildi' FROM public.reservations WHERE id = '15300000-0000-4000-8000-000000000311') <> 'true' THEN
        RAISE EXCEPTION '6: karşılanan seansa paket_sayildi basılmadı';
    END IF;
    IF (SELECT custom_fields ->> 'paket_plan_id' FROM public.reservations WHERE id = '15300000-0000-4000-8000-000000000312') <> '15300000-0000-4000-8000-000000000203' THEN
        RAISE EXCEPTION '6: bitmemiş seans bağlanmadı';
    END IF;
    IF (SELECT sessions_done FROM public.treatment_plans WHERE id = '15300000-0000-4000-8000-000000000201') <> 1 THEN
        RAISE EXCEPTION '1-6: Lazer paketinin kullanılanı değişti';
    END IF;
END;
$$;

SELECT 'paket hak kuralı (153) regression: ok' AS result;

ROLLBACK;
