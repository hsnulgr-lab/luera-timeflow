-- ============================================================
-- 159_sadakat_damgasi.sql için işlem içi regresyon testi
-- ============================================================
-- Göç uygulandıktan SONRA çalıştırılır; her fikstür sonda geri sarılır.
-- KURU KOŞU (göçü uygulamadan dene, hepsini geri sar):
--   { echo 'BEGIN;';
--     sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/159_sadakat_damgasi.sql;
--     sed -e '/^BEGIN;$/d' supabase/tests/159_sadakat_damgasi_regression.sql; } | psql … -f -
--
-- Kanıtlanan sözler:
--   0. Yapı: eski kural yok, yenisi var; fonksiyon ve gün tablosu istemciye kapalı.
--   1. Gelinen her gün bir damga: aynı gün iki işlem tek damga, başka gün yeni damga.
--   2. Geri alınan seansın damgası geri alınır; o gün başka bitmiş seans varsa kalır.
--   3. Grup tek komutla iptal edilince bir damga düşer. Silinen seans da düşürür.
--   4. Bitmiş olarak açılan ve müşterisi sonradan bağlanan seans damga alır.
--   5. Gün ya da müşteri düzeltilince damga doğru güne ve kişiye geçer.
--   6. Hediyede harcanmış damga geri alınmaz ve yeniden doğmaz; eksiye düşmez.
--   7. Başka işletmenin müşterisine damga basılmaz.
--   8. İçinde damgalı müşteri varken hesap silme tamamlanır.
-- ============================================================

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_bump_loyalty') THEN
        RAISE EXCEPTION '0: eski damga kuralı duruyor';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_159_loyalty_day'
                     AND tgrelid = 'public.reservations'::regclass) THEN
        RAISE EXCEPTION '0: trg_159_loyalty_day yok';
    END IF;
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.sync_loyalty_day()'::regprocedure) THEN
        RAISE EXCEPTION '0: sync_loyalty_day SECURITY DEFINER değil';
    END IF;
    IF has_function_privilege('authenticated', 'public.sync_loyalty_day()', 'EXECUTE')
       OR has_function_privilege('anon', 'public.sync_loyalty_day()', 'EXECUTE') THEN
        RAISE EXCEPTION '0: sync_loyalty_day istemciye açık';
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.loyalty_days'::regclass)
       OR has_table_privilege('authenticated', 'public.loyalty_days', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
       OR has_table_privilege('anon', 'public.loyalty_days', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') THEN
        RAISE EXCEPTION '0: loyalty_days istemciye açık';
    END IF;
END;
$$;

-- ── Fikstürler: iki işletme, ilkinde iki müşteri ────────────────────────────
INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
)
SELECT '00000000-0000-0000-0000-000000000000', ('15900000-0000-4000-8000-00000000000' || n)::uuid,
       'authenticated', 'authenticated', 'damga-159-' || n || '@timeflow.test', '', now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
  FROM generate_series(1, 2) AS n;

SELECT set_config('t159.o' || n, (SELECT id::text FROM public.organizations
                                   WHERE owner_id = ('15900000-0000-4000-8000-00000000000' || n)::uuid), true)
  FROM generate_series(1, 2) AS n;

DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        INSERT INTO public.org_entitlement (organization_id, state, plan, last_event)
        VALUES (current_setting('t159.o1')::uuid, 'active', 'pro', 't159')
        ON CONFLICT (organization_id) DO UPDATE
            SET state = 'active', expires_at = NULL, grace_until = NULL, last_event = 't159';
    END IF;
END;
$$;

INSERT INTO public.customers (id, user_id, organization_id, name, phone) VALUES
    ('15900000-0000-4000-8000-000000000101', '15900000-0000-4000-8000-000000000001', current_setting('t159.o1')::uuid, 'Damga Bir', '05000001591'),
    ('15900000-0000-4000-8000-000000000102', '15900000-0000-4000-8000-000000000001', current_setting('t159.o1')::uuid, 'Damga İki', '05000001592'),
    ('15900000-0000-4000-8000-000000000103', '15900000-0000-4000-8000-000000000002', current_setting('t159.o2')::uuid, 'Başka Salon', '05000001593');

-- Randevu n: gün 2031-03-g, saat çakışmasın diye n'den; müşteri boşsa bağsız.
CREATE FUNCTION pg_temp.ekle(n int, g int, m int, durum text DEFAULT 'confirmed') RETURNS void LANGUAGE sql AS $f$
    INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone,
                                     date, start_time, end_time, service, status)
    VALUES (('15900000-0000-4000-8000-0000000003' || lpad(n::text, 2, '0'))::uuid, '15900000-0000-4000-8000-000000000001',
            current_setting('t159.o1')::uuid, ('15900000-0000-4000-8000-00000000010' || m)::uuid, 'Damga', '05000001591',
            make_date(2031, 3, g), make_time(6 + n / 2, (n % 2) * 30, 0), make_time(6 + n / 2, (n % 2) * 30 + 20, 0), 'Cilt bakımı', durum) $f$;
CREATE FUNCTION pg_temp.durum(n int, d text) RETURNS void LANGUAGE sql AS $f$
    UPDATE public.reservations SET status = d WHERE id = ('15900000-0000-4000-8000-0000000003' || lpad(n::text, 2, '0'))::uuid $f$;
CREATE FUNCTION pg_temp.bekle(soz text, m int, beklenen int) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE v int; BEGIN
    SELECT COALESCE(loyalty_stamps, 0) INTO v FROM public.customers WHERE id = ('15900000-0000-4000-8000-00000000010' || m)::uuid;
    IF v IS DISTINCT FROM beklenen THEN RAISE EXCEPTION '%: % damga var, % olmalıydı', soz, v, beklenen; END IF;
END $f$;

-- ── 1 · Gelinen her gün bir damga (oturumlu kullanıcı bitiriyor) ────────────
SELECT pg_temp.ekle(1, 3, 1), pg_temp.ekle(2, 3, 1), pg_temp.ekle(3, 4, 1);
SELECT pg_temp.bekle('1a planlı', 1, 0);
SELECT set_config('request.jwt.claims', '{"sub":"15900000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
UPDATE public.reservations SET status = 'completed' WHERE id = '15900000-0000-4000-8000-000000000301';
RESET ROLE;
SELECT pg_temp.bekle('1b bitti', 1, 1);
UPDATE public.reservations SET notes = 'not', is_paid = true, status = 'completed' WHERE id = '15900000-0000-4000-8000-000000000301';
SELECT pg_temp.bekle('1c ödeme ve not', 1, 1);
SELECT pg_temp.durum(2, 'completed');
SELECT pg_temp.bekle('1d aynı gün ikinci işlem', 1, 1);
SELECT pg_temp.durum(3, 'completed');
SELECT pg_temp.bekle('1e başka gün', 1, 2);

-- ── 2 · Geri alma ───────────────────────────────────────────────────────────
SELECT pg_temp.durum(1, 'confirmed');
SELECT pg_temp.bekle('2a o gün başka bitmiş seans var', 1, 2);
SELECT pg_temp.durum(2, 'cancelled');
SELECT pg_temp.bekle('2b günün son seansı da gitti', 1, 1);
SELECT pg_temp.durum(2, 'confirmed');
SELECT pg_temp.bekle('2c planlıya dönmek damga etmez', 1, 1);
SELECT pg_temp.durum(1, 'completed');
SELECT pg_temp.bekle('2d yeniden bitti', 1, 2);

-- ── 3 · Grup ve silme ───────────────────────────────────────────────────────
SELECT pg_temp.durum(2, 'completed');
UPDATE public.reservations SET status = 'cancelled'
 WHERE id IN ('15900000-0000-4000-8000-000000000301', '15900000-0000-4000-8000-000000000302');
SELECT pg_temp.bekle('3a grup tek komutla iptal', 1, 1);
DELETE FROM public.reservations WHERE id = '15900000-0000-4000-8000-000000000301';
SELECT pg_temp.bekle('3b iptal edilmiş seansı silmek', 1, 1);
DELETE FROM public.reservations WHERE id = '15900000-0000-4000-8000-000000000303';
SELECT pg_temp.bekle('3c bitmiş seansı silmek', 1, 0);

-- ── 4 · Bitmiş açılan, sonradan bağlanan ────────────────────────────────────
SELECT pg_temp.ekle(4, 5, 1, 'completed');
SELECT pg_temp.bekle('4a bitmiş olarak açılan', 1, 1);
SELECT pg_temp.ekle(5, 6, NULL, 'completed');
SELECT pg_temp.bekle('4b bağsız seans', 1, 1);
UPDATE public.reservations SET customer_id = '15900000-0000-4000-8000-000000000101' WHERE id = '15900000-0000-4000-8000-000000000305';
SELECT pg_temp.bekle('4c müşterisi sonradan bağlandı', 1, 2);

-- ── 5 · Gün ve müşteri düzeltme ─────────────────────────────────────────────
UPDATE public.reservations SET date = '2031-03-07' WHERE id = '15900000-0000-4000-8000-000000000305';
SELECT pg_temp.bekle('5a boş güne taşındı', 1, 2);
UPDATE public.reservations SET date = '2031-03-05' WHERE id = '15900000-0000-4000-8000-000000000305';
SELECT pg_temp.bekle('5b damgalı güne taşındı', 1, 1);
UPDATE public.reservations SET date = '2031-03-07' WHERE id = '15900000-0000-4000-8000-000000000305';
UPDATE public.reservations SET customer_id = '15900000-0000-4000-8000-000000000102' WHERE id = '15900000-0000-4000-8000-000000000305';
SELECT pg_temp.bekle('5c yanlış müşteriden çıktı', 1, 1), pg_temp.bekle('5d doğru müşteriye geçti', 2, 1);

-- ── 6 · Hediyede harcanmış damga ────────────────────────────────────────────
UPDATE public.customers SET loyalty_stamps = 0 WHERE id = '15900000-0000-4000-8000-000000000102';
SELECT pg_temp.durum(5, 'confirmed');
SELECT pg_temp.bekle('6a eksiye düşmez', 2, 0);
SELECT pg_temp.durum(5, 'completed');
SELECT pg_temp.bekle('6b harcanmış damga yeniden doğmaz', 2, 0);
SELECT pg_temp.ekle(6, 8, 2, 'completed');
SELECT pg_temp.bekle('6c yeni ziyaret yeni damga', 2, 1);

-- ── 7 · Başka işletmenin müşterisi ──────────────────────────────────────────
-- Başka göçler bu bağı zaten reddediyorsa o da kabul.
DO $$
BEGIN
    BEGIN
        PERFORM pg_temp.ekle(7, 9, 3, 'completed');
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE '7: bağ daha önce reddedildi (%)', SQLERRM;
    END;
END;
$$;
SELECT pg_temp.bekle('7 başka salonun müşterisi', 3, 0);

-- ── 8 · Hesap silme ─────────────────────────────────────────────────────────
SELECT pg_temp.bekle('8 silmeden önce damga var', 1, 1);
DELETE FROM public.organizations WHERE id = current_setting('t159.o1')::uuid;
DELETE FROM auth.users WHERE id IN ('15900000-0000-4000-8000-000000000001', '15900000-0000-4000-8000-000000000002');
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.customers WHERE id::text LIKE '15900000-0000-4000-8000-%')
       OR EXISTS (SELECT 1 FROM public.loyalty_days WHERE customer_id::text LIKE '15900000-0000-4000-8000-%') THEN
        RAISE EXCEPTION '8: hesap silindi ama damga izi kaldı';
    END IF;
END;
$$;

SELECT 'sadakat damgası (159) regression: ok' AS sonuc;

ROLLBACK;
