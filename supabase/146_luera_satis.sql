-- ============================================================
-- TimeFlow Migration 146: Luera satış hattı (luera-satis)
-- ============================================================
-- Reklamdan (Click-to-WhatsApp) Luera'nın kendi WhatsApp hattına yazan salon
-- sahiplerine cevap veren satış botu (2026-12-01).
--
-- Salon asistanından (130 · wa_*) TAMAMEN AYRI: işletme (organization) yok,
-- org_whatsapp satırı yok. Evolution'da ayrı instance (`luera_satis`), ayrı
-- fonksiyon (`luera-satis`), ayrı tablolar. Mevcut hiçbir tabloya dokunulmaz.
--
-- Yalnız service_role okur/yazar (edge function). Panelden görünmez; aday
-- listesi Studio'dan ya da ileride ayrı bir sayfadan okunur.
--
-- Yeniden çalıştırılabilir (IF NOT EXISTS). Geri alma: dosyanın sonundaki not.
-- ============================================================

BEGIN;

-- ── Aday = konuşma ─────────────────────────────────────────────────────────
-- Telefon başına tek satır: hem toplanan bilgi hem modelin konuşma geçmişi.
CREATE TABLE IF NOT EXISTS public.satis_adaylari (
    telefon             text PRIMARY KEY,           -- 905xxxxxxxxx
    whatsapp_adi        text,                       -- pushName
    ad                  text,
    salon_adi           text,
    sektor              text,
    sehir               text,
    ekip                text,                       -- "tek başıma", "3 kişi"…
    aranma_zamani       text,                       -- kişinin kendi sözüyle
    kaynak              text,                       -- reklam kodu: "A1"
    notlar              text,
    durum               text NOT NULL DEFAULT 'yeni'
                        CHECK (durum IN ('yeni', 'bilgi_tamam', 'devredildi', 'musteri', 'ilgisiz')),
    aday_bildirildi_at  timestamptz,
    devir_bildirildi_at timestamptz,
    devir_sebebi        text,
    -- Yalnız düz metin turlar: [{role:'user'|'assistant', content:'…'}]
    gecmis_json         text NOT NULL DEFAULT '[]',
    tur                 integer NOT NULL DEFAULT 0,
    maliyet_usd         numeric(10, 5) NOT NULL DEFAULT 0,
    -- Furkan telefondan elle yazınca bot bu ana kadar susar.
    sessiz_bitis        timestamptz,
    -- Aynı kişi için iki tur aynı anda koşmasın (kısa kira).
    kilit_bitis         timestamptz,
    son_mesaj_at        timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ── Mesajlar ───────────────────────────────────────────────────────────────
-- yon: in = kişi yazdı · out = bot yazdı · furkan = telefondan elle yazıldı.
CREATE TABLE IF NOT EXISTS public.satis_mesajlar (
    id              bigserial PRIMARY KEY,
    telefon         text NOT NULL,
    yon             text NOT NULL CHECK (yon IN ('in', 'out', 'furkan')),
    metin           text,
    provider_msg_id text,
    islendi_at      timestamptz,                    -- yalnız 'in'
    created_at      timestamptz NOT NULL DEFAULT now()
);
-- Evolution aynı mesajı iki kez POST ederse ikincisi 23505 ile düşer.
CREATE UNIQUE INDEX IF NOT EXISTS satis_mesajlar_provider_uq
    ON public.satis_mesajlar (provider_msg_id) WHERE provider_msg_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS satis_mesajlar_bekleyen_idx
    ON public.satis_mesajlar (telefon, id) WHERE yon = 'in' AND islendi_at IS NULL;
CREATE INDEX IF NOT EXISTS satis_mesajlar_telefon_idx
    ON public.satis_mesajlar (telefon, created_at DESC);

-- ── Model turları (maliyet + hata izi, günlük tavan) ───────────────────────
CREATE TABLE IF NOT EXISTS public.satis_turlar (
    id          bigserial PRIMARY KEY,
    telefon     text NOT NULL,
    model       text,
    cagri       integer NOT NULL DEFAULT 0,
    maliyet_usd numeric(10, 5) NOT NULL DEFAULT 0,
    sure_ms     integer,
    hata        text,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS satis_turlar_zaman_idx ON public.satis_turlar (created_at DESC);

-- ── Yetki: yalnız sunucu ───────────────────────────────────────────────────
ALTER TABLE public.satis_adaylari ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.satis_mesajlar ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.satis_turlar   ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.satis_adaylari FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.satis_mesajlar FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.satis_turlar   FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.satis_adaylari TO service_role;
GRANT ALL ON public.satis_mesajlar TO service_role;
GRANT ALL ON public.satis_turlar   TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.satis_mesajlar_id_seq TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.satis_turlar_id_seq   TO service_role;

COMMIT;

-- Geri alma (yalnız bu göçün eklediği şeyler; başka tabloya dokunmaz):
--   DROP TABLE IF EXISTS public.satis_turlar, public.satis_mesajlar, public.satis_adaylari;
