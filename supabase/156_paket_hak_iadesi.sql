-- ============================================================
-- TimeFlow Migration 156: Biten seans geri alınınca paket hakkı da döner
-- ============================================================
-- 2026-12-31 · Kaynak: docs/paketler-tasarim/ARASTIRMA-VE-PLAN.md (açık 1)
--
-- ── Kusur ───────────────────────────────────────────────────────────────────
-- Hak, seans "tamamlandı" olunca düşüyor (078/094). Geri dönüşü yoktu: biten
-- seans iptal edilince ya da "Bitir" geri alınınca hak kullanılmış kalıyordu.
-- Randevu penceresi ise iptalde "Paket hakkı kullanılmamış sayılır" diyor.
-- Müşteri bir seans kaybediyor, ekran tersini söylüyordu.
--
-- ── 1 · HAK GERİ DÖNER (trg_156_return_package_right) ───────────────────────
-- Sayılmış (`paket_sayildi`) bir seans "tamamlandı"dan çıkınca, AYNI işlemde:
--   • paketin kullanılanı 1 azalır, bitmiş paket yeniden açılır,
--   • randevudan sayılmış işareti kalkar (bağ durur), hak defterine yazılır.
-- Seans sonra yeniden bitirilirse hak yine bir kez düşer.
-- Kural sunucuda, çünkü seansı geri alan çok yüzey var: randevu penceresi,
-- operasyon kontrolü, düzenleme penceresi, telefon.
-- İptal edilmiş paket geri açılmaz; yalnız sayısı düzelir.
--
-- ── 2 · SAYILMIŞ İŞARETİ KAYBOLMAZ (aynı tetikleyici) ───────────────────────
-- `custom_fields` istemciden bütün olarak yazılıyor (Kasa'nın indirim kodu
-- gibi). Az eski bir kopyayla yazılırsa `paket_sayildi` siliniyor, Paketler
-- sayfasının onarımı da hakkı İKİNCİ kez düşüyordu. Biten ve sayılmış seansta
-- paket alanları korunur; öteki alanlar istendiği gibi yazılır.
--
-- ── 3 · ÇEKİRDEK (consume_plan_session_core, 094) ───────────────────────────
-- Gövde 094 ile aynı, iki fark:
--   • Randevu "tamamlandı" değilse hak düşmez (`not_completed`). Bitir'in hemen
--     ardından geri alınan seansta geç gelen istek hakkı yine düşürebiliyordu.
--   • Paketi bitmiş seansa `paket_hak_yok` yazılır: oradan hak düşmedi,
--     iptalinde de hak iade EDİLMEZ (yoksa bedava hak doğardı).
--
-- Var olan kayıtlara dokunmaz. Edge function değişmez, yükleme gerekmez.
-- Kuru koşu ve test: supabase/tests/156_paket_hak_iadesi_regression.sql
-- ============================================================

BEGIN;

-- ── 1 + 2 · Hak iadesi ve sayılmış işareti ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.return_package_right()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_old  JSONB := COALESCE(OLD.custom_fields, '{}'::jsonb);
    v_plan TEXT  := NULLIF(btrim(COALESCE(v_old ->> 'paket_plan_id', '')), '');
    v_id   UUID;
    v_keep JSONB;
    v_row  RECORD;
BEGIN
    -- Yalnız bitmiş, pakete bağlı ve sayılmış seans.
    IF OLD.status IS DISTINCT FROM 'completed'
       OR v_plan IS NULL
       OR COALESCE(v_old ->> 'paket_sayildi', 'false') <> 'true' THEN
        RETURN NEW;
    END IF;

    -- Seans hâlâ bitmiş: paket alanları olduğu gibi kalır (2).
    IF NEW.status IS NOT DISTINCT FROM 'completed' THEN
        SELECT jsonb_object_agg(f.key, f.value) INTO v_keep
          FROM jsonb_each(v_old) AS f
         WHERE f.key IN ('paket_plan_id', 'paket_seans', 'paket_sayildi', 'paket_hak_yok');
        NEW.custom_fields := COALESCE(NEW.custom_fields, '{}'::jsonb) || v_keep;
        RETURN NEW;
    END IF;

    -- Seans geri alındı ya da iptal edildi (1).
    NEW.custom_fields := COALESCE(NEW.custom_fields, '{}'::jsonb) - 'paket_sayildi' - 'paket_hak_yok';

    -- Hak hiç düşmemişti (paketi bitmişti): iade edilecek bir şey yok.
    IF COALESCE(v_old ->> 'paket_hak_yok', 'false') = 'true' THEN
        RETURN NEW;
    END IF;

    BEGIN
        v_id := v_plan::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RETURN NEW;   -- bozuk bağ iptali engellemesin
    END;

    -- Kilit sırası 094 ile aynı: önce randevu (bu satır), sonra paket.
    SELECT id, customer_id, sessions_done
      INTO v_row
      FROM public.treatment_plans
     WHERE id = v_id
       AND organization_id = OLD.organization_id
       FOR UPDATE;

    IF NOT FOUND OR COALESCE(v_row.sessions_done, 0) <= 0 THEN
        RETURN NEW;
    END IF;

    UPDATE public.treatment_plans
       SET sessions_done = v_row.sessions_done - 1,
           status = CASE WHEN status = 'completed' THEN 'active' ELSE status END
     WHERE id = v_row.id;

    INSERT INTO public.package_rights_ledger
        (organization_id, plan_id, customer_id, field, kind, prev_value, new_value, delta, reason)
    VALUES
        (OLD.organization_id, v_row.id, v_row.customer_id, 'used', 'release',
         v_row.sessions_done, v_row.sessions_done - 1, -1,
         CASE WHEN NEW.status = 'cancelled' THEN 'Seans iptal edildi, hak geri verildi'
              ELSE 'Seans geri alındı, hak geri verildi' END);

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_156_return_package_right ON public.reservations;
CREATE TRIGGER trg_156_return_package_right
    BEFORE UPDATE OF custom_fields, status ON public.reservations
    FOR EACH ROW
    EXECUTE FUNCTION public.return_package_right();

REVOKE ALL ON FUNCTION public.return_package_right() FROM PUBLIC, anon, authenticated, service_role;

-- ── 3 · Çekirdek ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.consume_plan_session_core(
    p_plan_id        UUID,
    p_reservation_id UUID,
    p_org_id         UUID
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res   RECORD;
    v_plan  RECORD;
    v_cf    JSONB;
    v_total INTEGER;
    v_prev  INTEGER;
    v_done  INTEGER;
BEGIN
    -- Randevu önce kilitlenir: aynı randevunun eşzamanlı iki tamamlaması
    -- burada sıraya girer, ikincisi bayrağı görüp no-op döner.
    SELECT id, organization_id, status, custom_fields
      INTO v_res
      FROM public.reservations
     WHERE id = p_reservation_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'reservation_not_found' USING errcode = 'P0002';
    END IF;

    -- Sarmalayıcının org iddiası randevunun kendisine karşı doğrulanıyor.
    IF v_res.organization_id <> p_org_id THEN
        RAISE EXCEPTION 'forbidden' USING errcode = '42501';
    END IF;

    v_cf := COALESCE(v_res.custom_fields, '{}'::jsonb);

    SELECT id, customer_id, session_count, sessions_done
      INTO v_plan
      FROM public.treatment_plans
     WHERE id = p_plan_id
       AND organization_id = p_org_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'plan_not_found' USING errcode = 'P0002';
    END IF;

    v_total := GREATEST(1, COALESCE(v_plan.session_count, 1));
    v_prev  := GREATEST(0, COALESCE(v_plan.sessions_done, 0));

    -- 156: seans bu arada geri alınmış; işaret de basılmaz.
    IF v_res.status IS DISTINCT FROM 'completed' THEN
        RETURN jsonb_build_object('counted', false, 'reason', 'not_completed',
                                  'done', v_prev, 'total', v_total);
    END IF;

    -- Zaten sayılmış: hiçbir şeyi değiştirme, mevcut durumu bildir.
    IF COALESCE(v_cf ->> 'paket_sayildi', 'false') = 'true' THEN
        RETURN jsonb_build_object('counted', false, 'reason', 'already_counted',
                                  'done', v_prev, 'total', v_total);
    END IF;

    v_done := LEAST(v_total, v_prev + 1);

    -- Hakkı bitmiş plan: bayrağı yine de bas ki her açılışta yeniden
    -- denenmesin; 156: hakkın düşmediği de yazılır.
    IF v_done = v_prev THEN
        UPDATE public.reservations
           SET custom_fields = v_cf || jsonb_build_object('paket_sayildi', true, 'paket_hak_yok', true)
         WHERE id = p_reservation_id;
        RETURN jsonb_build_object('counted', false, 'reason', 'plan_exhausted',
                                  'done', v_prev, 'total', v_total);
    END IF;

    UPDATE public.treatment_plans
       SET sessions_done = v_done,
           status = CASE WHEN v_done >= v_total THEN 'completed' ELSE status END
     WHERE id = p_plan_id;

    UPDATE public.reservations
       SET custom_fields = v_cf || jsonb_build_object('paket_sayildi', true)
     WHERE id = p_reservation_id;

    INSERT INTO public.package_rights_ledger
        (organization_id, plan_id, customer_id, field, kind,
         prev_value, new_value, delta, reason)
    VALUES
        (p_org_id, p_plan_id, v_plan.customer_id, 'used', 'use',
         v_prev, v_done, v_done - v_prev, 'Seans tamamlandı');

    RETURN jsonb_build_object('counted', true, 'done', v_done, 'total', v_total,
                              'completed', v_done >= v_total);
END;
$$;

-- Çekirdekte yetki kontrolü yok; kapı yalnız GRANT (bkz. 094).
REVOKE ALL ON FUNCTION public.consume_plan_session_core(UUID, UUID, UUID)
    FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Göçten ÖNCE iptal edilmiş ve hakkı geri gelmemiş seanslar (yalnız okur):
--   SELECT count(*) FROM public.reservations
--    WHERE status = 'cancelled' AND custom_fields ->> 'paket_sayildi' = 'true';
-- Varsa paketin "Düzeltme yap" düğmesinden elle geri verilir.
--
-- Geri alma:
--   DROP TRIGGER IF EXISTS trg_156_return_package_right ON public.reservations;
--   DROP FUNCTION IF EXISTS public.return_package_right();
--   ve 094'teki consume_plan_session_core gövdesini yeniden çalıştır.
