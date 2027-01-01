-- ============================================================
-- TimeFlow Migration 160: Sadakat kartının gizli bağlantısı
-- ============================================================
-- 2027-01-01 · Kaynak: docs/sadakat-karti-tasarim/OKU.md
--
-- Müşteri kartını /kart/<kod> adresinden, giriş yapmadan açar. Kod müşteri
-- başına bir tane ve tahmin edilemez (018'deki randevu kodu gibi). Kartı
-- `loyalty-card` işlevi okur; veritabanı girişsiz ziyaretçiye açılmaz (142).
--
-- Var olan müşterilere de kod verilir, başka hiçbir alan değişmez.
-- Sıra: bu göç → loyalty-card yüklemesi → Deploy.
-- ============================================================

BEGIN;

ALTER TABLE public.customers
    ADD COLUMN IF NOT EXISTS loyalty_token UUID NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_loyalty_token
    ON public.customers (loyalty_token);

COMMIT;

NOTIFY pgrst, 'reload schema';
