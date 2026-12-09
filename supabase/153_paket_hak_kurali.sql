-- ============================================================
-- TimeFlow Migration 153: Paket hakkı kuralı + paketten karşıla
-- ============================================================
-- 2026-12-09 · Plan: docs/paket-hak-duzeltme-2026-12-09.md (madde 1 ve 2)
--
-- ── 1 · HAKKINDAN FAZLA RANDEVU BAĞLANAMAZ ─────────────────────────────────
-- Randevu pakete `custom_fields.paket_plan_id` ile bağlanıyor (masaüstü
-- Yeni seans, Kasa'nın "Paketten karşıla"sı, telefonda müdürün randevusu).
-- Üçü de paketi "kullanılan < toplam" ise uygun sayıyordu; ileri tarihe
-- bağlanmış randevuları saymıyordu. 6 seanslık pakette 2 kullanılmışken
-- 10 bağlı randevu açılabiliyordu: hepsi Kasa'da ₺0, hak bitince
-- `consume_plan_session_core` sessizce "plan_exhausted" dönüyordu → bedava
-- seans.
--
-- Kural sunucuda, çünkü bağı kuran üç ayrı yüzey var ve biri unutulursa
-- kaçak yine açılır. Randevu bir pakete YENİ bağlanırken:
--     kullanılan + bağlı bekleyen + 1 > toplam  →  package_rights_full
-- "Bağlı bekleyen" Paketler sayfasının ve WhatsApp botunun formülüyle AYNI
-- (src/lib/packageRights.ts): bugün ya da ileri tarihli, iptal edilmemiş,
-- henüz sayılmamış. Ekran "4 kullanılabilir" diyorsa sunucu da 4 kabul eder.
--
-- YENİ bağ = ekleme, bağın başka pakete değişmesi ya da iptal edilmiş bağlı
-- randevunun geri açılması. Bağı aynı kalan güncellemeler (not, saat,
-- `paket_sayildi` bayrağı, durum) HİÇ denetlenmez — var olan randevular bu
-- göçten sonra da aynen düzenlenebilir. Sayılmış (`paket_sayildi`) ya da
-- iptal edilmiş satır hak ayırmadığı için o da denetlenmez.
--
-- Paket satırı kilitleniyor (FOR UPDATE): iki cihaz aynı anda son hakkı
-- alamaz. Kilit sırası 094 çekirdeğiyle aynı (önce randevu, sonra paket).
--
-- İptal edilmiş/bitmiş paket ve başka müşterinin paketi de reddedilir
-- (package_plan_unavailable) — arayüz bunları zaten önermiyor.
--
-- ── 2 · PAKETTEN KARŞILA (telefon, tek kişilik) ────────────────────────────
-- Botun / online randevunun / kuaför takviminin açtığı randevu pakete bağlı
-- değil. Masaüstü Kasa'da "Paketten karşıla" var; telefonda para yalnız tek
-- kişilik kumandada alınıyor ve orada bu yol yoktu.
-- `cover_reservation_from_plan` bağı kurar ve iş bitmişse hakkı AYNI
-- işlemde düşer (094 çekirdeği). Bağ kuralı (1) burada da geçerli.
--
-- Edge function değişmiyor; yükleme gerekmez.
--
-- Kuru koşu ve test: supabase/tests/153_paket_hak_regression.sql
-- ============================================================

BEGIN;

-- ── 1 · Bağ kuralı ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_package_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_new_plan TEXT := NULLIF(btrim(COALESCE(NEW.custom_fields ->> 'paket_plan_id', '')), '');
    v_old_plan TEXT;
    v_plan_id  UUID;
    v_plan     RECORD;
    v_total    INTEGER;
    v_used     INTEGER;
    v_reserved INTEGER;
    -- İstemcinin "bugün"ü Türkiye saati (toISODate) — sunucu UTC.
    v_today    DATE := (now() AT TIME ZONE 'Europe/Istanbul')::date;
BEGIN
    IF v_new_plan IS NULL THEN
        RETURN NEW;
    END IF;

    -- İptal edilen ya da zaten sayılmış randevu hak ayırmaz.
    IF NEW.status = 'cancelled'
       OR COALESCE(NEW.custom_fields ->> 'paket_sayildi', 'false') = 'true' THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        v_old_plan := NULLIF(btrim(COALESCE(OLD.custom_fields ->> 'paket_plan_id', '')), '');
        -- Bağ aynı ve iptalden geri dönüş değil → yeni hak ayrılmıyor.
        IF v_old_plan IS NOT DISTINCT FROM v_new_plan
           AND OLD.status IS DISTINCT FROM 'cancelled' THEN
            RETURN NEW;
        END IF;
    END IF;

    BEGIN
        v_plan_id := v_new_plan::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING
            errcode = '23514',
            message = 'package_plan_unavailable',
            detail  = jsonb_build_object('reason', 'invalid_id')::text;
    END;

    SELECT id, customer_id, status, session_count, sessions_done
      INTO v_plan
      FROM public.treatment_plans
     WHERE id = v_plan_id
       AND organization_id = NEW.organization_id
       FOR UPDATE;

    IF NOT FOUND
       OR v_plan.status IN ('cancelled', 'completed')
       OR (NEW.customer_id IS NOT NULL AND v_plan.customer_id IS DISTINCT FROM NEW.customer_id) THEN
        RAISE EXCEPTION USING
            errcode = '23514',
            message = 'package_plan_unavailable',
            detail  = jsonb_build_object(
                'reason', CASE
                    WHEN NOT FOUND THEN 'not_found'
                    WHEN v_plan.status IN ('cancelled', 'completed') THEN v_plan.status
                    ELSE 'other_customer'
                END
            )::text;
    END IF;

    v_total := GREATEST(1, COALESCE(v_plan.session_count, 1));
    v_used  := LEAST(v_total, GREATEST(0, COALESCE(v_plan.sessions_done, 0)));

    SELECT count(*)
      INTO v_reserved
      FROM public.reservations r
     WHERE r.organization_id = NEW.organization_id
       AND r.custom_fields ->> 'paket_plan_id' = v_new_plan
       AND r.id <> NEW.id
       AND r.status IS DISTINCT FROM 'cancelled'
       AND COALESCE(r.custom_fields ->> 'paket_sayildi', 'false') <> 'true'
       AND r.date >= v_today;

    IF v_used + v_reserved + 1 > v_total THEN
        RAISE EXCEPTION USING
            errcode = '23514',
            message = 'package_rights_full',
            detail  = jsonb_build_object(
                'total', v_total,
                'used', v_used,
                'reserved', v_reserved
            )::text;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_153_guard_package_link ON public.reservations;
CREATE TRIGGER trg_153_guard_package_link
    BEFORE INSERT OR UPDATE OF custom_fields, status ON public.reservations
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_package_link();

-- Tetikleyici fonksiyonu istemciden çağrılamaz (dönüş tipi trigger), ama
-- Supabase'in varsayılan GRANT'ları yine de bırakılmasın (bkz. 094 notu).
REVOKE ALL ON FUNCTION public.guard_package_link() FROM PUBLIC, anon, authenticated;

-- ── 2 · Paketten karşıla ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.cover_reservation_from_plan(
    p_plan_id        UUID,
    p_reservation_id UUID
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_res    RECORD;
    v_plan   RECORD;
    v_cf     JSONB;
    v_linked TEXT;
    v_total  INTEGER;
    v_done   INTEGER;
    v_result JSONB;
BEGIN
    -- Randevu önce kilitlenir (094 ile aynı sıra: randevu → paket).
    SELECT id, organization_id, customer_id, status, is_paid, custom_fields
      INTO v_res
      FROM public.reservations
     WHERE id = p_reservation_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'reservation_not_found' USING errcode = 'P0002';
    END IF;

    IF v_res.organization_id NOT IN (SELECT public.auth_user_org_ids()) THEN
        RAISE EXCEPTION 'forbidden' USING errcode = '42501';
    END IF;
    -- DEFINER, RLS'teki abonelik kapısını (087) atlıyor; elle soruluyor (111 gibi).
    IF public.has_timeflow_access(v_res.organization_id) IS NOT TRUE THEN
        RAISE EXCEPTION 'subscription_inactive' USING errcode = '42501';
    END IF;

    v_cf     := COALESCE(v_res.custom_fields, '{}'::jsonb);
    v_linked := NULLIF(btrim(COALESCE(v_cf ->> 'paket_plan_id', '')), '');

    IF v_linked IS NOT NULL AND v_linked <> p_plan_id::text THEN
        RAISE EXCEPTION 'reservation_already_linked' USING errcode = '23514';
    END IF;

    IF v_linked IS NULL THEN
        IF v_res.status = 'cancelled' THEN
            RAISE EXCEPTION 'reservation_cancelled' USING errcode = '23514';
        END IF;
        -- Parası alınmış seans paketten karşılanırsa müşteri iki kez öder.
        IF COALESCE(v_res.is_paid, false) THEN
            RAISE EXCEPTION 'reservation_already_paid' USING errcode = '23514';
        END IF;

        SELECT session_count, sessions_done, plan_kind
          INTO v_plan
          FROM public.treatment_plans
         WHERE id = p_plan_id
           AND organization_id = v_res.organization_id;

        IF NOT FOUND OR v_plan.plan_kind = 'tedavi' THEN
            RAISE EXCEPTION 'plan_not_found' USING errcode = 'P0002';
        END IF;

        v_total := GREATEST(1, COALESCE(v_plan.session_count, 1));
        v_done  := GREATEST(0, COALESCE(v_plan.sessions_done, 0));

        -- Bağ kuralı (trg_153) burada da çalışır: hak, müşteri ve paket
        -- durumu orada denetleniyor.
        UPDATE public.reservations
           SET custom_fields = v_cf || jsonb_build_object(
                   'paket_plan_id', p_plan_id::text,
                   'paket_seans', LEAST(v_total, v_done + 1)::text || '/' || v_total::text)
         WHERE id = p_reservation_id;
    END IF;

    -- İş bitmişse hak hemen düşer; bitmemişse `visit.finish` / Kasa düşürecek.
    IF v_res.status = 'completed' THEN
        v_result := public.consume_plan_session_core(p_plan_id, p_reservation_id, v_res.organization_id);
    END IF;

    RETURN jsonb_build_object('linked', true, 'already_linked', v_linked IS NOT NULL)
        || COALESCE(v_result, '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.cover_reservation_from_plan(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cover_reservation_from_plan(UUID, UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Geri alma:
--   DROP TRIGGER IF EXISTS trg_153_guard_package_link ON public.reservations;
--   DROP FUNCTION IF EXISTS public.guard_package_link();
--   DROP FUNCTION IF EXISTS public.cover_reservation_from_plan(UUID, UUID);
