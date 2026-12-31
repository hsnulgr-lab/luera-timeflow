-- ============================================================
-- TimeFlow Migration 157: Seans kaydı silinince paket hakkı da döner
-- ============================================================
-- 2026-12-31 · Kaynak: docs/seanslar-tasarim/ARASTIRMA-VE-PLAN.md
--
-- ── Kusur ───────────────────────────────────────────────────────────────────
-- 156 biten seans iptal edilince ya da geri alınınca hakkı geri veriyor.
-- Kaydı SİLİNEN seansta ise hak kullanılmış kalıyordu: yanlış açılmış bir
-- seansı silen salon, müşterinin bir hakkını da götürüyordu.
--
-- ── Çözüm (trg_157_release_deleted_right) ───────────────────────────────────
-- Hakkı düşmüş (`paket_sayildi`) bir randevu silinince, AYNI işlemde:
--   • paketin kullanılanı 1 azalır, bitmiş paket yeniden açılır,
--   • hak defterine yazılır.
-- "Gelmedi, hak düşsün" denmiş randevu da buna girer: onda da hak düşmüştür.
-- Hakkı düşmemiş seansta (`paket_hak_yok`, 156) iade yoktur, yoksa bedava hak
-- doğardı. İptal edilmiş paket açılmaz; yalnız sayısı düzelir.
-- İşletme ya da müşteri siliniyorsa hiçbir şey yapmaz: paket de gidiyor ve
-- hesap silme burada takılmamalı (bkz. 119).
--
-- Var olan kayıtlara dokunmaz. Edge function değişmez, yükleme gerekmez.
-- Kuru koşu ve test: supabase/tests/157_paket_hak_silme_regression.sql
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.release_deleted_right()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_old  JSONB := COALESCE(OLD.custom_fields, '{}'::jsonb);
    v_plan TEXT  := NULLIF(btrim(COALESCE(v_old ->> 'paket_plan_id', '')), '');
    v_id   UUID;
    v_row  RECORD;
BEGIN
    -- Yalnız pakete bağlı ve hakkı gerçekten düşmüş randevu.
    IF v_plan IS NULL
       OR COALESCE(v_old ->> 'paket_sayildi', 'false') <> 'true'
       OR COALESCE(v_old ->> 'paket_hak_yok', 'false') = 'true' THEN
        RETURN NULL;
    END IF;

    -- İşletme siliniyor: defter satırı olmayan işletmeye yazılamaz.
    IF NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.organization_id) THEN
        RETURN NULL;
    END IF;

    BEGIN
        v_id := v_plan::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RETURN NULL;   -- bozuk bağ silmeyi engellemesin
    END;

    -- Kilit sırası 094 ve 156 ile aynı: önce randevu (silinen satır), sonra paket.
    SELECT id, customer_id, sessions_done
      INTO v_row
      FROM public.treatment_plans
     WHERE id = v_id
       AND organization_id = OLD.organization_id
       FOR UPDATE;

    IF NOT FOUND OR COALESCE(v_row.sessions_done, 0) <= 0 THEN
        RETURN NULL;
    END IF;

    UPDATE public.treatment_plans
       SET sessions_done = v_row.sessions_done - 1,
           status = CASE WHEN status = 'completed' THEN 'active' ELSE status END
     WHERE id = v_row.id;

    INSERT INTO public.package_rights_ledger
        (organization_id, plan_id, customer_id, field, kind, prev_value, new_value, delta, reason)
    VALUES
        (OLD.organization_id, v_row.id, v_row.customer_id, 'used', 'release',
         v_row.sessions_done, v_row.sessions_done - 1, -1, 'Seans silindi, hak geri verildi');

    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_157_release_deleted_right ON public.reservations;
CREATE TRIGGER trg_157_release_deleted_right
    AFTER DELETE ON public.reservations
    FOR EACH ROW
    EXECUTE FUNCTION public.release_deleted_right();

REVOKE ALL ON FUNCTION public.release_deleted_right() FROM PUBLIC, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Doğrulama (yalnız okur, bir satır dönmeli):
--   SELECT tgname FROM pg_trigger WHERE tgname = 'trg_157_release_deleted_right';
--
-- Geri alma:
--   DROP TRIGGER IF EXISTS trg_157_release_deleted_right ON public.reservations;
--   DROP FUNCTION IF EXISTS public.release_deleted_right();
