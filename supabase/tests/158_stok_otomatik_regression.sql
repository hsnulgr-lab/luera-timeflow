-- ============================================================
-- 158_stok_otomatik.sql için işlem içi regresyon testi
-- ============================================================
-- Göç uygulandıktan SONRA çalıştırılır; her fikstür sonda geri sarılır.
-- KURU KOŞU (göçü uygulamadan dene, hepsini geri sar):
--   { echo 'BEGIN;';
--     sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/158_stok_otomatik.sql;
--     sed -e '/^BEGIN;$/d' supabase/tests/158_stok_otomatik_regression.sql; } | psql … -f -
--
-- Kanıtlanan sözler:
--   0. Yapı: tetikleyiciler var, iç fonksiyonlar istemciye kapalı.
--   1. Seans bitince reçete düşer; geri alınca döner; yeniden bitince bir kez.
--   2. İki hizmetli seans: hem "A + B" adıyla hem `hizmetler` listesiyle.
--   3. Gerçek miktar (kf_sarf) reçeteyi ezer, 0 düşürmez, bozuğu yok sayılır.
--   4. Telefonun ×1'i: ml'de bir uygulama, adette adet; üst üste düşmez.
--   5. Biten seansta yalnız değişen düzelir; göçten önce biten düşmez.
--   6. Satış hesap kapanınca düşer, açılınca döner; eski Kasa iki kez düşemez.
--   7. Randevusuz satış: tahsilatla düşer, düzeltmede oynamaz, silinince döner.
--   8. Sayım son sözdür: geçmiş gün seansı ve geri alma sayımı bozmaz.
--   9. Silinen seansın malzemesi döner; satılan ürün satılmış kalır.
--  10. Elle hareket geri alınır, bağlı hareket alınmaz; damgalı satır gelmez.
--  11. Takibi kapalı, başka salonun ve silinmiş ürünü düşmez; bozuk kayıt
--      seansı durdurmaz; stok yetmezse eksiye düşer.
--  12. Başka salon ne görür ne sayar. 13. Hesap silme takılmaz.
--  14. Düşülemeyen seans yine biter ama kaydolur; yeniden denenince düşer.
--  15. Mal geldi tek işlemdir, iki kez gelirse iki kez girmez; yeni ürün,
--      fiyat, son tarih ve hizmet bağı birlikte yazılır. Raf sayımı ve toplu
--      geri alma da öyle.
--  16. "Gerçekte ne kadardı": elle yazılan düzelir, 0 geri alır, sonra yeniden
--      geçerli olur; seansta giden `kf_sarf`a yazılır ve orada kalır.
--  17. Günlük özet: geçmiş günün seansı o güne yazılır, geri alınan sayılmaz.
-- ============================================================

BEGIN;

DO $$
DECLARE n INT; f TEXT;
BEGIN
    SELECT count(*) INTO n FROM pg_trigger WHERE tgname LIKE 'trg\_158\_%';
    IF n <> 8 THEN RAISE EXCEPTION '0: % tetikleyici var (8 bekleniyordu)', n; END IF;
    FOREACH f IN ARRAY ARRAY['stock_session_lines(uuid,text,jsonb,jsonb)', 'stock_follow_session()', 'stock_release_session()',
                             'stock_follow_payment()', 'stock_count_absorbs()', 'session_stock(uuid,uuid)'] LOOP
        IF has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') OR has_function_privilege('anon', 'public.' || f, 'EXECUTE') THEN
            RAISE EXCEPTION '0: % istemciye açık', f;
        END IF;
    END LOOP;
    FOREACH f IN ARRAY ARRAY['stock_levels(uuid)', 'stock_count(uuid,numeric,text)', 'stock_undo(uuid)', 'stock_days(uuid,date)',
                             'stock_count_many(jsonb)', 'stock_undo_many(uuid[])', 'stock_correct(uuid,numeric)', 'stock_bind(uuid,uuid,numeric)', 'stock_receive(uuid,jsonb)'] LOOP
        IF NOT has_function_privilege('authenticated', 'public.' || f, 'EXECUTE') OR has_function_privilege('anon', 'public.' || f, 'EXECUTE') THEN
            RAISE EXCEPTION '0: % yetkisi yanlış', f;
        END IF;
    END LOOP;
END;
$$;

-- ── Fikstürler ──────────────────────────────────────────────────────────────
INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token
)
SELECT '00000000-0000-0000-0000-000000000000', ('15800000-0000-4000-8000-00000000000' || n)::UUID,
       'authenticated', 'authenticated', 'stok-158-' || n || '@timeflow.test', '', now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
  FROM generate_series(1, 2) n;
SELECT set_config('t158.u', '15800000-0000-4000-8000-000000000001', true);
SELECT set_config('t158.o', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '15800000-0000-4000-8000-000000000001'), true);
SELECT set_config('t158.o2', (SELECT id::TEXT FROM public.organizations WHERE owner_id = '15800000-0000-4000-8000-000000000002'), true);

DO $$
BEGIN
    IF to_regclass('public.org_entitlement') IS NOT NULL THEN
        INSERT INTO public.org_entitlement (organization_id, state, plan, last_event)
        SELECT o::UUID, 'active', 'pro', 't158' FROM unnest(ARRAY[current_setting('t158.o'), current_setting('t158.o2')]) o
        ON CONFLICT (organization_id) DO UPDATE
            SET state = 'active', expires_at = NULL, grace_until = NULL, last_event = 't158';
    END IF;
END;
$$;

-- Ürünler: a boya (ml), b eldiven (çift), c örtü (adet), d şampuan (satılık),
-- e havlu (takip kapalı), f başka salonun ürünü, 1 geçmiş gün için serum (ml)
CREATE FUNCTION pg_temp.u(k TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT ('15800000-0000-4000-8000-00000000010' || k)::UUID $$;
CREATE FUNCTION pg_temp.r(k TEXT) RETURNS UUID LANGUAGE sql AS $$ SELECT ('15800000-0000-4000-8000-0000000003' || k)::UUID $$;
INSERT INTO public.products (id, organization_id, name, price, kind, unit, tracks_stock) VALUES
    (pg_temp.u('a'), current_setting('t158.o')::UUID, 'Boya', 0, 'consumable', 'ml', true),
    (pg_temp.u('b'), current_setting('t158.o')::UUID, 'Eldiven', 0, 'consumable', 'çift', true),
    (pg_temp.u('c'), current_setting('t158.o')::UUID, 'Örtü', 0, 'consumable', 'adet', true),
    (pg_temp.u('d'), current_setting('t158.o')::UUID, 'Şampuan', 300, 'retail', 'adet', true),
    (pg_temp.u('e'), current_setting('t158.o')::UUID, 'Havlu', 0, 'consumable', 'adet', false),
    (pg_temp.u('f'), current_setting('t158.o2')::UUID, 'Başka salon', 0, 'consumable', 'adet', true),
    (pg_temp.u('1'), current_setting('t158.o')::UUID, 'Serum', 0, 'consumable', 'ml', true);
INSERT INTO public.stock_movements (organization_id, product_id, type, delta, created_at)
SELECT current_setting('t158.o')::UUID, pg_temp.u(k), 'in', q, now() - interval '20 days'
  FROM (VALUES ('a', 1000), ('b', 100), ('c', 100), ('d', 10), ('1', 500)) v(k, q);

INSERT INTO public.services (id, user_id, organization_id, name, price, recipe)
SELECT ('15800000-0000-4000-8000-00000000020' || k)::UUID, current_setting('t158.u')::UUID, current_setting('t158.o')::UUID, name, 500, recipe::jsonb
  FROM (VALUES
    ('1', 'Dip boya', format('[{"productId":"%s","quantity":60},{"productId":"%s","quantity":"2"}]', pg_temp.u('a'), pg_temp.u('b'))),
    ('2', 'Kesim',    format('[{"productId":"%s","quantity":1}]', pg_temp.u('c'))),
    ('3', 'Fön',      '[]'),
    ('4', 'Kaş + Bıyık', format('[{"productId":"%s","quantity":3}]', pg_temp.u('c'))),
    ('5', 'Serum bakımı', format('[{"productId":"%s","quantity":10}]', pg_temp.u('1'))),
    ('6', 'Karışık',  format('[{"productId":"%s","quantity":5},{"productId":"%s","quantity":5},{"productId":"yok","quantity":5},{"quantity":5},7]', pg_temp.u('e'), pg_temp.u('f')))
  ) s(k, name, recipe);

INSERT INTO public.customers (id, user_id, organization_id, name, phone)
VALUES ('15800000-0000-4000-8000-000000000401', current_setting('t158.u')::UUID, current_setting('t158.o')::UUID, 'Stok Deneme', '05000001581');

CREATE FUNCTION pg_temp.seans(k TEXT, p_service TEXT, p_cf JSONB DEFAULT '{}', p_items JSONB DEFAULT '[]', p_gun INT DEFAULT 0, p_status TEXT DEFAULT 'confirmed') RETURNS void
LANGUAGE sql AS $$
    INSERT INTO public.reservations (id, user_id, organization_id, customer_id, customer_name, customer_phone, date, start_time, end_time, service, status, custom_fields, adisyon_items)
    VALUES (pg_temp.r(k), current_setting('t158.u')::UUID, current_setting('t158.o')::UUID, '15800000-0000-4000-8000-000000000401', 'Stok Deneme', '05000001581',
            (now() AT TIME ZONE 'Europe/Istanbul')::date + p_gun, '00:00'::TIME + k::INT * interval '10 minutes', '00:08'::TIME + k::INT * interval '10 minutes', p_service, p_status, p_cf, p_items);
$$;
CREATE FUNCTION pg_temp.bitir(k TEXT, p_status TEXT DEFAULT 'completed') RETURNS void LANGUAGE sql AS $$
    UPDATE public.reservations SET status = p_status WHERE id = pg_temp.r(k) $$;
-- Beklenen: 'a=940 b=98' biçiminde
CREATE FUNCTION pg_temp.bekle(p_ad TEXT, p_want TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w TEXT; v NUMERIC;
BEGIN
    FOREACH w IN ARRAY string_to_array(p_want, ' ') LOOP
        SELECT COALESCE(sum(delta), 0) INTO v FROM public.stock_movements
         WHERE product_id = pg_temp.u(split_part(w, '=', 1)) AND voided_at IS NULL;
        IF v <> split_part(w, '=', 2)::NUMERIC THEN
            RAISE EXCEPTION '%: % bekleniyordu, % bulundu', p_ad, w, v;
        END IF;
    END LOOP;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"15800000-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- ── 1) Bitir · geri al · yeniden bitir ──────────────────────────────────────
SELECT pg_temp.seans('01', 'Dip boya');
SELECT pg_temp.bekle('1a', 'a=1000 b=100');
SET LOCAL ROLE authenticated;
UPDATE public.reservations SET status = 'completed' WHERE id = '15800000-0000-4000-8000-000000000301';
RESET ROLE;
SELECT pg_temp.bekle('1b', 'a=940 b=98');
DO $$
DECLARE r RECORD;
BEGIN
    SELECT * INTO r FROM public.stock_movements WHERE reservation_id = pg_temp.r('01') AND product_id = pg_temp.u('a');
    IF r.type <> 'usage' OR r.note <> 'Dip boya · Stok Deneme' OR r.created_by <> current_setting('t158.u')::UUID OR r.happened_at IS NOT NULL THEN
        RAISE EXCEPTION '1: hareket satırı yanlış: %', r;
    END IF;
    IF public.session_stock(current_setting('t158.o')::UUID, pg_temp.r('01')) <> 2 THEN RAISE EXCEPTION '1: session_stock 2 demeliydi'; END IF;
END;
$$;
UPDATE public.reservations SET is_paid = true, custom_fields = custom_fields || '{"paket_sayildi":true}' WHERE id = pg_temp.r('01');
SELECT pg_temp.bekle('1c', 'a=940 b=98');
SELECT pg_temp.bitir('01', 'confirmed');
SELECT pg_temp.bekle('1d', 'a=1000 b=100');
SELECT pg_temp.bitir('01');
SELECT pg_temp.bitir('01');
SELECT pg_temp.bekle('1e', 'a=940 b=98');
SELECT pg_temp.bitir('01', 'cancelled');
SELECT pg_temp.bekle('1f', 'a=1000 b=100');
SELECT pg_temp.seans('02', 'Dip boya', p_status => 'completed');   -- doğrudan bitmiş açılan
SELECT pg_temp.bekle('1g', 'a=940 b=98');

-- ── 2) İki hizmetli seans ───────────────────────────────────────────────────
SELECT pg_temp.seans('03', 'Dip boya + Kesim'); SELECT pg_temp.bitir('03');
SELECT pg_temp.bekle('2a', 'a=880 b=96 c=99');
SELECT pg_temp.seans('04', 'Eski ad', jsonb_build_object('hizmetler', '[{"id":"15800000-0000-4000-8000-000000000201","name":"Eski ad"},{"name":"Kesim"},{"name":"Kesim"}]')); SELECT pg_temp.bitir('04');
SELECT pg_temp.bekle('2b', 'a=820 b=94 c=97');
SELECT pg_temp.seans('05', 'Kaş + Bıyık'); SELECT pg_temp.bitir('05');   -- adında artı olan tek hizmet
SELECT pg_temp.bekle('2c', 'c=94');
SELECT pg_temp.seans('06', 'Dip boya', '{"hizmetler":"{bozuk"}'); SELECT pg_temp.bitir('06');
SELECT pg_temp.bekle('2d', 'a=760 b=92');

-- ── 3) Gerçek miktar ────────────────────────────────────────────────────────
SELECT pg_temp.seans('07', 'Dip boya', jsonb_build_object('kf_sarf', format('{"%s":90.5,"%s":0,"%s":4}', pg_temp.u('a'), pg_temp.u('b'), pg_temp.u('c')))); SELECT pg_temp.bitir('07');
SELECT pg_temp.bekle('3a', 'a=669.5 b=92 c=90');
SELECT pg_temp.seans('08', 'Dip boya', jsonb_build_object('kf_sarf', format('{"%s":-50,"%s":"x"}', pg_temp.u('a'), pg_temp.u('b')))); SELECT pg_temp.bitir('08');
SELECT pg_temp.bekle('3b', 'a=609.5 b=90');

-- ── 4) Telefonun ×1'i ───────────────────────────────────────────────────────
SELECT pg_temp.seans('09', 'Dip boya', '{}', format('[{"kind":"material","productId":"%s","price":0},{"kind":"material","productId":"%s","qty":3,"price":0},{"kind":"material","productId":"free:pamuk","price":0}]', pg_temp.u('a'), pg_temp.u('b'))::jsonb); SELECT pg_temp.bitir('09');
SELECT pg_temp.bekle('4a', 'a=549.5 b=87');       -- ml: reçete kadar · çift: yazılan kadar
SELECT pg_temp.seans('10', 'Fön', '{}', format('[{"kind":"material","productId":"%s","qty":2,"price":0}]', pg_temp.u('a'))::jsonb); SELECT pg_temp.bitir('10');
SELECT pg_temp.bekle('4b', 'a=429.5');            -- reçetesiz hizmet: en sık reçete × 2

-- ── 5) Biten seansta düzeltme · göçten önce biten ───────────────────────────
UPDATE public.reservations SET custom_fields = jsonb_build_object('kf_sarf', format('{"%s":80}', pg_temp.u('a'))) WHERE id = pg_temp.r('02');
SELECT pg_temp.bekle('5a', 'a=409.5 b=87');       -- 60 → 80, eldiven oynamaz
ALTER TABLE public.reservations DISABLE TRIGGER trg_158_stock_session_insert;
SELECT pg_temp.seans('11', 'Dip boya', p_status => 'completed');
ALTER TABLE public.reservations ENABLE TRIGGER trg_158_stock_session_insert;
UPDATE public.reservations SET is_paid = true, notes = 'x', custom_fields = '{"kod":"A"}' WHERE id = pg_temp.r('11');
SELECT pg_temp.bekle('5b', 'a=409.5 b=87');
UPDATE public.reservations SET service = 'Dip boya + Kesim' WHERE id = pg_temp.r('11');
SELECT pg_temp.bekle('5c', 'a=409.5 b=87 c=89');  -- yalnız eklenen hizmet

-- ── 6) Adisyondaki satış ────────────────────────────────────────────────────
SELECT pg_temp.seans('12', 'Fön', '{}', format('[{"kind":"product","productId":"%s","qty":2,"price":300},{"kind":"product","productId":"%s","price":0}]', pg_temp.u('d'), pg_temp.u('c'))::jsonb); SELECT pg_temp.bitir('12');
SELECT pg_temp.bekle('6a', 'd=10 c=88');          -- ücretsiz sarf malzemedir; şampuan henüz satılmadı
SET LOCAL ROLE authenticated;
INSERT INTO public.payments (id, organization_id, reservation_id, type, amount) VALUES ('15800000-0000-4000-8000-000000000501', current_setting('t158.o')::UUID, '15800000-0000-4000-8000-000000000312', 'service', 600);
UPDATE public.reservations SET is_paid = true WHERE id = '15800000-0000-4000-8000-000000000312';
-- yenilenmemiş sekme: eski Kasa aynı satışı bir de kendisi yazıyor
INSERT INTO public.stock_movements (organization_id, product_id, type, delta, payment_id) VALUES (current_setting('t158.o')::UUID, '15800000-0000-4000-8000-00000000010d', 'sale', -2, '15800000-0000-4000-8000-000000000501');
INSERT INTO public.stock_movements (organization_id, product_id, type, delta) VALUES (current_setting('t158.o')::UUID, '15800000-0000-4000-8000-00000000010d', 'sale', -2);
RESET ROLE;
SELECT pg_temp.bekle('6b', 'd=8 c=88');
UPDATE public.reservations SET is_paid = false WHERE id = pg_temp.r('12');
SELECT pg_temp.bekle('6c', 'd=10 c=88');
UPDATE public.reservations SET is_paid = true WHERE id = pg_temp.r('12');
UPDATE public.reservations SET adisyon_items = '[]' WHERE id = pg_temp.r('12');
SELECT pg_temp.bekle('6d', 'd=10 c=89');

-- Göçten önce kapanmış hesap: satışı eski Kasa tahsilata bağlı yazmıştı
ALTER TABLE public.reservations DISABLE TRIGGER trg_158_stock_session_update;
SELECT pg_temp.seans('20', 'Fön', '{}', format('[{"kind":"product","productId":"%s","price":300}]', pg_temp.u('d'))::jsonb);
UPDATE public.reservations SET is_paid = true WHERE id = pg_temp.r('20');
ALTER TABLE public.reservations ENABLE TRIGGER trg_158_stock_session_update;
INSERT INTO public.payments (id, organization_id, reservation_id, type, amount) VALUES ('15800000-0000-4000-8000-000000000505', current_setting('t158.o')::UUID, pg_temp.r('20'), 'service', 300);
INSERT INTO public.stock_movements (organization_id, product_id, type, delta, payment_id) VALUES (current_setting('t158.o')::UUID, pg_temp.u('d'), 'sale', -1, '15800000-0000-4000-8000-000000000505');
UPDATE public.reservations SET notes = 'y', status = 'completed' WHERE id = pg_temp.r('20');
SELECT pg_temp.bekle('6e', 'd=9');
UPDATE public.reservations SET is_paid = false WHERE id = pg_temp.r('20');
SELECT pg_temp.bekle('6f', 'd=10');
UPDATE public.reservations SET is_paid = true WHERE id = pg_temp.r('20');
SELECT pg_temp.bekle('6g', 'd=9');
UPDATE public.reservations SET is_paid = false WHERE id = pg_temp.r('20');
SELECT pg_temp.bekle('6h', 'd=10');

-- ── 7) Randevusuz satış ─────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
INSERT INTO public.payments (id, organization_id, product_id, type, amount, description) VALUES ('15800000-0000-4000-8000-000000000502', current_setting('t158.o')::UUID, '15800000-0000-4000-8000-00000000010d', 'product', 300, 'Şampuan');
RESET ROLE;
SELECT pg_temp.bekle('7a', 'd=9');
UPDATE public.payments SET voided_at = now(), void_reason = 'correction' WHERE id = '15800000-0000-4000-8000-000000000502';
INSERT INTO public.payments (id, organization_id, product_id, type, amount, corrected_from) VALUES ('15800000-0000-4000-8000-000000000503', current_setting('t158.o')::UUID, pg_temp.u('d'), 'product', 250, '15800000-0000-4000-8000-000000000502');
SELECT pg_temp.bekle('7b', 'd=9');
DELETE FROM public.payments WHERE id = '15800000-0000-4000-8000-000000000502';
SELECT pg_temp.bekle('7c', 'd=9');
UPDATE public.payments SET voided_at = now(), void_reason = 'revert' WHERE id = '15800000-0000-4000-8000-000000000503';
SELECT pg_temp.bekle('7d', 'd=10');
INSERT INTO public.payments (id, organization_id, product_id, type, amount) VALUES ('15800000-0000-4000-8000-000000000504', current_setting('t158.o')::UUID, pg_temp.u('d'), 'product', 300);
SELECT pg_temp.bekle('7e', 'd=9');
SET LOCAL ROLE authenticated;
DELETE FROM public.payments WHERE id = '15800000-0000-4000-8000-000000000504';
RESET ROLE;
SELECT pg_temp.bekle('7f', 'd=10');

-- ── 8) Sayım son sözdür ─────────────────────────────────────────────────────
SELECT pg_temp.seans('13', 'Serum bakımı', p_gun => -3);
SELECT pg_temp.seans('14', 'Serum bakımı', p_gun => -3);
SELECT pg_temp.seans('15', 'Serum bakımı');
SELECT pg_temp.bitir('13');
SELECT pg_temp.bekle('8a', '1=490');              -- sayım yok: geçmiş gün seansı da düşer
SET LOCAL ROLE authenticated;
DO $$
DECLARE r public.stock_movements;
BEGIN
    r := public.stock_count('15800000-0000-4000-8000-000000000101', 450, 'Sabah sayımı');
    IF r.delta <> -40 OR r.type <> 'count' THEN RAISE EXCEPTION '8: sayım farkı %', r.delta; END IF;
END;
$$;
RESET ROLE;
SELECT pg_temp.bekle('8b', '1=450');
SELECT pg_sleep(0.01);
SELECT pg_temp.bitir('14');
SELECT pg_temp.bekle('8c', '1=450');              -- üç gün önceki seans: sayım onu zaten gördü
SELECT pg_temp.bitir('15');
SELECT pg_temp.bekle('8d', '1=440');              -- bugünkü seans düşer
SELECT pg_temp.bitir('13', 'cancelled');
SELECT pg_temp.bekle('8e', '1=440');
DO $$
DECLARE v NUMERIC; r RECORD;
BEGIN
    SELECT delta INTO v FROM public.stock_movements WHERE product_id = pg_temp.u('1') AND type = 'count';
    IF v <> -40 THEN RAISE EXCEPTION '8: sayım farkı -40 kalmalıydı, %', v; END IF;   -- +10 (14 yazıldı) −10 (13 döndü)
    -- Sayım geri alınırsa hesap hareketlere döner: 500 − 10 − 10
    SELECT * INTO r FROM public.stock_movements WHERE product_id = pg_temp.u('1') AND type = 'count';
    PERFORM public.stock_undo(r.id);
END;
$$;
SELECT pg_temp.bekle('8f', '1=480');
-- İki sayım: eskisi geri alınınca yenisi sözünü tutar; girişin geri alınması da sayımı bozmaz
SELECT public.stock_count(pg_temp.u('1'), 300);
SELECT pg_sleep(0.01);
SELECT public.stock_count(pg_temp.u('1'), 200);
SELECT public.stock_undo((SELECT id FROM public.stock_movements WHERE product_id = pg_temp.u('1') AND type = 'count' AND voided_at IS NULL ORDER BY created_at LIMIT 1));
SELECT pg_temp.bekle('8g', '1=200');
SELECT public.stock_undo((SELECT id FROM public.stock_movements WHERE product_id = pg_temp.u('1') AND type = 'in'));
SELECT pg_temp.bekle('8h', '1=200');
SELECT public.stock_count(pg_temp.u('1'), 200);   -- fark yoksa da yazılır
DO $$
BEGIN
    IF (SELECT count(*) FROM public.stock_movements WHERE product_id = pg_temp.u('1') AND type = 'count' AND delta = 0 AND voided_at IS NULL) <> 1 THEN RAISE EXCEPTION '8: farksız sayım yazılmadı'; END IF;
    BEGIN PERFORM public.stock_count(pg_temp.u('1'), -1); RAISE EXCEPTION '8: eksi sayım geçti'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END;
$$;
-- Sayımdan sonra yanlışlıkla geri alınan seans yeniden bitince bir daha düşmez;
-- sayımdan önce geri alınmışsa gerçekten yapılınca düşer.
SELECT pg_sleep(0.01);
SELECT pg_temp.bitir('15', 'confirmed');
SELECT pg_temp.bitir('15');
SELECT pg_temp.bekle('8j', '1=200');
SELECT pg_temp.bitir('15', 'confirmed');
SELECT pg_sleep(0.01);
SELECT public.stock_count(pg_temp.u('1'), 200);
SELECT pg_sleep(0.01);
SELECT pg_temp.bitir('15');
SELECT pg_temp.bekle('8k', '1=190');
-- Stoku o gün tutulmayan ürün: geçmiş gün seansı düşmez
INSERT INTO public.stock_movements (organization_id, product_id, type, delta) VALUES (current_setting('t158.o2')::UUID, pg_temp.u('f'), 'in', 5);
UPDATE public.stock_movements SET created_at = now() - interval '1 hour' WHERE product_id = pg_temp.u('c') AND type = 'in';
SELECT pg_temp.seans('16', 'Kesim', p_gun => -3); SELECT pg_temp.bitir('16');
SELECT pg_temp.bekle('8i', 'c=89');

-- ── 9) Silme ────────────────────────────────────────────────────────────────
SELECT pg_temp.seans('17', 'Dip boya', '{}', format('[{"kind":"product","productId":"%s","price":300}]', pg_temp.u('d'))::jsonb); SELECT pg_temp.bitir('17');
UPDATE public.reservations SET is_paid = true WHERE id = pg_temp.r('17');
SELECT pg_temp.bekle('9a', 'a=349.5 b=85 d=9');
SET LOCAL ROLE authenticated;
DELETE FROM public.reservations WHERE id = '15800000-0000-4000-8000-000000000317';
RESET ROLE;
SELECT pg_temp.bekle('9b', 'a=409.5 b=87 d=9');

-- ── 10) Elle geri alma ve görünürlük ────────────────────────────────────────
SET LOCAL ROLE authenticated;
INSERT INTO public.stock_movements (id, organization_id, product_id, type, delta) VALUES ('15800000-0000-4000-8000-000000000601', current_setting('t158.o')::UUID, '15800000-0000-4000-8000-00000000010a', 'in', 1000);
SELECT public.stock_undo('15800000-0000-4000-8000-000000000601');
SELECT public.stock_undo('15800000-0000-4000-8000-000000000601');   -- ikinci basış hata değil
DO $$
DECLARE n INT;
BEGIN
    IF EXISTS (SELECT 1 FROM public.stock_movements WHERE id = '15800000-0000-4000-8000-000000000601') THEN RAISE EXCEPTION '10: geri alınan hareket görünüyor'; END IF;
    BEGIN
        PERFORM public.stock_undo((SELECT id FROM public.stock_movements WHERE reservation_id = '15800000-0000-4000-8000-000000000302' LIMIT 1));
        RAISE EXCEPTION '10: seansa bağlı hareket elle geri alındı';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'linked_movement' THEN RAISE; END IF;
    END;
    UPDATE public.stock_movements SET delta = 9999; GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION '10: hareket elle değişti'; END IF;
    DELETE FROM public.stock_movements; GET DIAGNOSTICS n = ROW_COUNT;
    IF n <> 0 THEN RAISE EXCEPTION '10: hareket silindi'; END IF;
    BEGIN
        INSERT INTO public.stock_movements (organization_id, product_id, type, delta, voided_at) VALUES (current_setting('t158.o')::UUID, '15800000-0000-4000-8000-00000000010a', 'in', 5, now());
        RAISE EXCEPTION '10: damgalı satır yazıldı';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    IF (SELECT qty FROM public.stock_levels(current_setting('t158.o')::UUID) WHERE product_id = '15800000-0000-4000-8000-00000000010a') <> 409.5 THEN RAISE EXCEPTION '10: stock_levels yanlış'; END IF;
END;
$$;
RESET ROLE;
SELECT pg_temp.bekle('10', 'a=409.5');

-- ── 11) Takibi kapalı · yabancı · bozuk · yetmeyen ──────────────────────────
SELECT pg_temp.seans('18', 'Karışık', '{"hizmetler":["x",5,null,{"name":"Karışık"}],"kf_sarf":"[1]"}', '[7,"x",{"kind":"material"},{"kind":"material","productId":"bozuk","qty":"1e9"}]'); SELECT pg_temp.bitir('18');
SELECT pg_temp.seans('19', 'Karışık', '{"kf_sarf":{"15800000-0000-4000-8000-00000000010c":500}}', '{"x":1}'); SELECT pg_temp.bitir('19');
SELECT pg_temp.bekle('11', 'e=0 f=5 c=-411');
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.reservations WHERE id IN (pg_temp.r('18'), pg_temp.r('19')) AND status <> 'completed') THEN RAISE EXCEPTION '11: seans bitmedi'; END IF;
END;
$$;

-- ── 14) Düşülemeyen seans ───────────────────────────────────────────────────
ALTER TABLE public.stock_movements ADD CONSTRAINT t158_engel CHECK (delta <> -61) NOT VALID;
SELECT pg_temp.seans('21', 'Dip boya', jsonb_build_object('kf_sarf', format('{"%s":61}', pg_temp.u('a')))); SELECT pg_temp.bitir('21');
SELECT pg_temp.bekle('14a', 'a=409.5 b=87');
DO $$
BEGIN
    IF (SELECT status FROM public.reservations WHERE id = pg_temp.r('21')) <> 'completed' THEN RAISE EXCEPTION '14: seans bitmedi'; END IF;
    IF public.session_stock(current_setting('t158.o')::UUID, pg_temp.r('21')) <> -1 THEN RAISE EXCEPTION '14: hata sessiz kaldı'; END IF;
    BEGIN PERFORM public.stock_retry(pg_temp.r('21')); RAISE EXCEPTION '14: engel dururken düştü'; EXCEPTION WHEN check_violation THEN NULL; END;
END;
$$;
ALTER TABLE public.stock_movements DROP CONSTRAINT t158_engel;
-- Sonraki düzenleme yalnız farkı değil, düşülemeyenin tamamını yazar
UPDATE public.reservations SET service = 'Dip boya + Fön' WHERE id = pg_temp.r('21');
SELECT pg_temp.bekle('14b', 'a=348.5 b=85');
INSERT INTO public.stock_failures (reservation_id, organization_id, error) VALUES (pg_temp.r('21'), current_setting('t158.o')::UUID, 'deneme');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
    IF (SELECT count(*) FROM public.stock_failures) <> 1 THEN RAISE EXCEPTION '14: salon düşülemeyeni görmüyor'; END IF;
    BEGIN DELETE FROM public.stock_failures; RAISE EXCEPTION '14: kayıt elle silindi'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
    PERFORM public.stock_retry('15800000-0000-4000-8000-000000000321');
    PERFORM public.stock_retry('15800000-0000-4000-8000-000000000321');
    IF EXISTS (SELECT 1 FROM public.stock_failures) THEN RAISE EXCEPTION '14: kayıt kalkmadı'; END IF;
END;
$$;
RESET ROLE;
SELECT pg_temp.bekle('14c', 'a=348.5 b=85');
INSERT INTO public.stock_failures (reservation_id, organization_id, error) VALUES (pg_temp.r('21'), current_setting('t158.o')::UUID, 'deneme');

-- ── 15) Mal geldi, raf sayımı, toplu geri alma ──────────────────────────────
UPDATE public.products SET is_active = false WHERE id = pg_temp.u('b');
SELECT pg_temp.seans('26', 'Dip boya'); SELECT pg_temp.bitir('26');
SELECT pg_temp.bekle('15k', 'a=288.5 b=85');   -- listeden kaldırılan düşmez
SELECT pg_temp.bitir('26', 'confirmed');
UPDATE public.products SET tracks_stock = false WHERE id = pg_temp.u('b');
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    o UUID := current_setting('t158.o')::UUID;
    fis JSONB := '[
        {"id":"15800000-0000-4000-8000-000000000701","product":"15800000-0000-4000-8000-00000000010a","qty":1000,"cost":0.18666667,"expires":"2027-06-01"},
        {"id":"15800000-0000-4000-8000-000000000702","product":"15800000-0000-4000-8000-00000000010b","qty":15},
        {"id":"15800000-0000-4000-8000-000000000703","product":"15800000-0000-4000-8000-000000000109","qty":2000,"cost":0.5,
         "new":{"name":" Tonik ","kind":"consumable","unit":"ml","category":"Cilt","packName":"şişe","packSize":1000,"barcode":"869"},
         "bind":[{"service":"15800000-0000-4000-8000-000000000201","qty":12},{"service":"15800000-0000-4000-8000-000000000203","qty":8}]}]';
    p public.products;
BEGIN
    -- Bir satırı bozuk fiş hiç yazılmaz
    BEGIN
        PERFORM public.stock_receive(o, fis || '[{"id":"15800000-0000-4000-8000-000000000704","product":"15800000-0000-4000-8000-00000000010c","qty":0}]');
        RAISE EXCEPTION '15: sıfır miktarlı mal girdi';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
    IF EXISTS (SELECT 1 FROM public.products WHERE id = '15800000-0000-4000-8000-000000000109') THEN RAISE EXCEPTION '15: yarım fiş yazıldı'; END IF;

    PERFORM public.stock_receive(o, fis);
    PERFORM public.stock_receive(o, fis);   -- bağlantı koptu, aynı istek yeniden geldi
    SELECT * INTO p FROM public.products WHERE id = '15800000-0000-4000-8000-000000000109';
    IF p.name <> 'Tonik' OR p.pack_name <> 'şişe' OR p.pack_size <> 1000 OR p.barcode <> '869' OR p.cost <> 0.5 OR p.tracks_stock IS NOT TRUE THEN RAISE EXCEPTION '15: yeni ürün eksik yazıldı: %', p; END IF;
    SELECT * INTO p FROM public.products WHERE id = '15800000-0000-4000-8000-00000000010a';
    IF round(p.cost * 3000, 2) <> 560 OR p.expires_on <> '2027-06-01' THEN RAISE EXCEPTION '15: fiyat ya da son tarih yanlış: % %', p.cost, p.expires_on; END IF;
    IF NOT (SELECT is_active FROM public.products WHERE id = '15800000-0000-4000-8000-00000000010b') THEN RAISE EXCEPTION '15: kaldırılan ürün malı gelince dönmedi'; END IF;
    IF NOT (SELECT tracks_stock FROM public.products WHERE id = '15800000-0000-4000-8000-00000000010b') THEN RAISE EXCEPTION '15: gelen malın stoğu tutulmuyor'; END IF;
    IF (SELECT recipe FROM public.services WHERE id = '15800000-0000-4000-8000-000000000201')
       <> '[{"productId":"15800000-0000-4000-8000-00000000010a","quantity":60},{"productId":"15800000-0000-4000-8000-00000000010b","quantity":"2"},{"productId":"15800000-0000-4000-8000-000000000109","quantity":12}]'::jsonb
    THEN RAISE EXCEPTION '15: reçeteye eklenmedi'; END IF;

    PERFORM public.stock_bind('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-00000000010b', 3.5);
    PERFORM public.stock_bind('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-000000000109', 0);
    IF (SELECT recipe FROM public.services WHERE id = '15800000-0000-4000-8000-000000000201')
       <> '[{"productId":"15800000-0000-4000-8000-00000000010a","quantity":60},{"productId":"15800000-0000-4000-8000-00000000010b","quantity":3.5}]'::jsonb
    THEN RAISE EXCEPTION '15: reçete satırı değişmedi ya da çıkmadı'; END IF;
    BEGIN PERFORM public.stock_bind('15800000-0000-4000-8000-000000000201', '15800000-0000-4000-8000-00000000010f', 1); RAISE EXCEPTION '15: başka salonun ürünü reçeteye girdi'; EXCEPTION WHEN no_data_found THEN NULL; END;
    BEGIN PERFORM public.stock_receive(o, '[{"id":"15800000-0000-4000-8000-000000000705","product":"15800000-0000-4000-8000-00000000010f","qty":5}]'); RAISE EXCEPTION '15: başka salonun ürününe mal girdi'; EXCEPTION WHEN no_data_found THEN NULL; END;
END;
$$;
SELECT pg_temp.bekle('15a', 'a=1348.5 b=100 9=2000');
-- Raf sayımı: biri bozuksa hiçbiri
DO $$
DECLARE ids UUID[];
BEGIN
    BEGIN
        PERFORM public.stock_count_many('[{"product":"15800000-0000-4000-8000-00000000010a","counted":1300},{"product":"15800000-0000-4000-8000-00000000010b","counted":-1}]');
        RAISE EXCEPTION '15: eksi sayım yazıldı';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
    SELECT array_agg(c.id) INTO ids FROM public.stock_count_many('[{"product":"15800000-0000-4000-8000-00000000010a","counted":1300},{"product":"15800000-0000-4000-8000-00000000010b","counted":98}]') c;
    PERFORM set_config('t158.say', ids::text, true);
END;
$$;
SELECT pg_temp.bekle('15b', 'a=1300 b=98');
SELECT public.stock_undo_many(current_setting('t158.say')::UUID[]);
SELECT pg_temp.bekle('15c', 'a=1348.5 b=100');

-- ── 16) Gerçekte ne kadardı ─────────────────────────────────────────────────
INSERT INTO public.stock_movements (id, organization_id, product_id, type, delta) VALUES ('15800000-0000-4000-8000-000000000801', current_setting('t158.o')::UUID, '15800000-0000-4000-8000-00000000010a', 'waste', -100);
SELECT public.stock_correct('15800000-0000-4000-8000-000000000801', 40);
SELECT pg_temp.bekle('16a', 'a=1308.5');
SELECT public.stock_correct('15800000-0000-4000-8000-000000000801', 0);
SELECT pg_temp.bekle('16b', 'a=1348.5');
SELECT public.stock_correct('15800000-0000-4000-8000-000000000801', 50);
SELECT pg_temp.bekle('16c', 'a=1298.5');
SELECT public.stock_correct('15800000-0000-4000-8000-000000000701', 900);   -- gelen mal artı kalır
SELECT pg_temp.bekle('16d', 'a=1198.5');
RESET ROLE;
SELECT pg_temp.seans('22', 'Dip boya', '{"baska":"kalsın"}'); SELECT pg_temp.bitir('22');
SELECT pg_temp.bekle('16e', 'a=1138.5 b=96.5');
SELECT set_config('t158.m', (SELECT id::text FROM public.stock_movements WHERE reservation_id = pg_temp.r('22') AND product_id = pg_temp.u('a')), true);
-- Hizmetin reçetesi sonradan yazılan miktara çekilse de düzeltme yerine gider
UPDATE public.services SET recipe = format('[{"productId":"%s","quantity":75}]', pg_temp.u('a'))::jsonb WHERE id = '15800000-0000-4000-8000-000000000201';
SET LOCAL ROLE authenticated;
SELECT public.stock_correct(current_setting('t158.m')::UUID, 75);
SELECT pg_temp.bekle('16f', 'a=1123.5 b=96.5');
SELECT public.stock_correct(current_setting('t158.m')::UUID, 0);
SELECT pg_temp.bekle('16g', 'a=1198.5 b=96.5');
SELECT public.stock_correct(current_setting('t158.m')::UUID, 60);
SELECT pg_temp.bekle('16h', 'a=1138.5 b=96.5');
DO $$
DECLARE cf JSONB := (SELECT custom_fields FROM public.reservations WHERE id = '15800000-0000-4000-8000-000000000322');
BEGIN
    IF cf ->> 'baska' <> 'kalsın' OR (cf ->> 'kf_sarf')::jsonb ->> '15800000-0000-4000-8000-00000000010a' <> '60' THEN RAISE EXCEPTION '16: gerçek miktar seansa yazılmadı: %', cf; END IF;
    BEGIN PERFORM public.stock_correct((SELECT id FROM public.stock_movements WHERE type = 'sale' LIMIT 1), 1); RAISE EXCEPTION '16: satış buradan düzeldi'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'linked_movement' THEN RAISE; END IF; END;
    BEGIN PERFORM public.stock_correct((SELECT id FROM public.stock_movements WHERE type = 'count' LIMIT 1), 1); RAISE EXCEPTION '16: sayım buradan düzeldi'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'linked_movement' THEN RAISE; END IF; END;
END;
$$;
RESET ROLE;
SELECT pg_temp.bitir('22', 'confirmed');
SELECT pg_temp.bekle('16i', 'a=1198.5');
SET LOCAL ROLE authenticated;
DO $$
BEGIN
    PERFORM public.stock_correct(current_setting('t158.m')::UUID, 60);
    RAISE EXCEPTION '16: bitmemiş seansın malzemesi düşürüldü';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'session_not_done' THEN RAISE; END IF;
END;
$$;
RESET ROLE;

-- ── 17) Günlük özet ─────────────────────────────────────────────────────────
DELETE FROM public.stock_movements WHERE product_id = pg_temp.u('1');
INSERT INTO public.stock_movements (organization_id, product_id, type, delta, created_at) VALUES (current_setting('t158.o')::UUID, pg_temp.u('1'), 'in', 500, now() - interval '20 days');
SELECT pg_temp.seans('23', 'Serum bakımı', '{}', '[]', -3); SELECT pg_temp.bitir('23');
SELECT pg_temp.seans('24', 'Serum bakımı', '{}', '[]', -3); SELECT pg_temp.bitir('24');
SELECT pg_temp.seans('25', 'Serum bakımı'); SELECT pg_temp.bitir('25');
INSERT INTO public.stock_movements (organization_id, product_id, type, delta) VALUES (current_setting('t158.o')::UUID, pg_temp.u('1'), 'usage', -7);
INSERT INTO public.stock_movements (organization_id, product_id, type, delta, voided_at) VALUES (current_setting('t158.o')::UUID, pg_temp.u('1'), 'waste', -9, now());
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    d DATE := (now() AT TIME ZONE 'Europe/Istanbul')::date;
    got TEXT := (SELECT string_agg(format('%s:%s:%s:%s', day - d, kind, n, trim_scale(qty)), ' ' ORDER BY day, kind) FROM public.stock_days(current_setting('t158.o')::UUID, d - 14) WHERE product_id = '15800000-0000-4000-8000-000000000101');
BEGIN
    IF got IS DISTINCT FROM '-3:session:2:-20 0:session:1:-10 0:usage:1:-7' THEN RAISE EXCEPTION '17: günlük özet yanlış: %', got; END IF;
    IF (SELECT first_at FROM public.stock_levels(current_setting('t158.o')::UUID) WHERE product_id = '15800000-0000-4000-8000-000000000101') > now() - interval '19 days' THEN RAISE EXCEPTION '17: ilk kayıt yanlış'; END IF;
END;
$$;
RESET ROLE;

-- ── 12) Başka salon ─────────────────────────────────────────────────────────
SELECT set_config('request.jwt.claims', '{"sub":"15800000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.stock_levels(current_setting('t158.o')::UUID)) THEN RAISE EXCEPTION '12: başka salonun stoku görünüyor'; END IF;
    IF EXISTS (SELECT 1 FROM public.stock_failures) THEN RAISE EXCEPTION '12: başka salonun uyarısı görünüyor'; END IF;
    BEGIN PERFORM public.stock_count('15800000-0000-4000-8000-00000000010a', 1); RAISE EXCEPTION '12: başka salonun ürünü sayıldı'; EXCEPTION WHEN no_data_found THEN NULL; END;
    BEGIN PERFORM public.stock_undo((SELECT '15800000-0000-4000-8000-000000000601'::UUID)); RAISE EXCEPTION '12: başka salonun hareketi bulundu'; EXCEPTION WHEN no_data_found THEN NULL; END;
    BEGIN PERFORM public.stock_correct('15800000-0000-4000-8000-000000000801', 1); RAISE EXCEPTION '12: başka salonun hareketi düzeldi'; EXCEPTION WHEN no_data_found THEN NULL; END;
    BEGIN PERFORM public.stock_bind('15800000-0000-4000-8000-000000000203', '15800000-0000-4000-8000-00000000010f', 1); RAISE EXCEPTION '12: başka salonun hizmetine yazıldı'; EXCEPTION WHEN no_data_found THEN NULL; END;
    BEGIN PERFORM public.stock_receive(current_setting('t158.o')::UUID, '[{"id":"15800000-0000-4000-8000-000000000706","product":"15800000-0000-4000-8000-00000000010a","qty":5}]'); RAISE EXCEPTION '12: başka salona mal girdi'; EXCEPTION WHEN no_data_found OR insufficient_privilege THEN NULL; END;
    IF EXISTS (SELECT 1 FROM public.stock_days(current_setting('t158.o')::UUID, '2020-01-01')) THEN RAISE EXCEPTION '12: başka salonun günleri görünüyor'; END IF;
END;
$$;
RESET ROLE;

-- ── 13) Ürün, işletme ve hesap silme takılmaz ───────────────────────────────
SELECT set_config('request.jwt.claims', '{"sub":"15800000-0000-4000-8000-000000000001","role":"authenticated"}', true);
DELETE FROM public.products WHERE id = pg_temp.u('1');
DELETE FROM auth.users WHERE id = current_setting('t158.u')::UUID;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.stock_movements WHERE organization_id = current_setting('t158.o')::UUID) THEN RAISE EXCEPTION '13: hareket kaldı'; END IF;
END;
$$;

SELECT 'stok otomatik (158) regression: ok' AS result;

ROLLBACK;
