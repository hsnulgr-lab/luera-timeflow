import Anthropic from 'npm:@anthropic-ai/sdk@0.137.0';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getSecret, lidToPhone, type Admin, type OrgWa } from '../_shared/wa.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { inboundKind, lidOf, senderJid, unwrapMessage } from '../_shared/booking/intent.ts';
import { costUsd, sanitizeForWhatsApp } from '../_shared/agent/guard.ts';
import { ARACLAR, BILGI, DEFTER_ALINDI, DEFTER_FOTOGRAFI_ISTE, FOTO_BELIRSIZ, FOTO_ILETILDI, HESAPSIZ_ODEME, KURALLAR, odemeMetni, type PlanKodu } from '../_shared/satis/bilgi.ts';
import { denetle, SENARYOLAR } from '../_shared/satis/denemeler.ts';
import {
    adayBildirimi, adayYamasi, bildirimeHazir, gorusmeAni, hatirlatmaBildirimi, saatDegistiBildirimi, takipMesaji, takipUygunMu, TAKIP_AYNI_GUN_MS, TAKIP_EN_GEC_MS, yeniKonusmaBildirimi, bilinenlerMetni, devirBildirimi, eksikAlanlar, gecmisiDuzenle, gelenMetni,
    gonderimAdresi, GIZLI_ONEK, kisiAnahtari, istanbulSaati, karsilamaMetni, kaynakKodu, metaKarsilamasiMi, ARAC_SONRASI_NOT, BOS_CEVAP_NOTU, bosCevapMi, turMetni, notEkle, otomatikKarsilamaMi, YEDEK_CEVAP,
    aksaklikBildirimi, bekciBildirimi, cevapDurumu, cevapsizBildirimi, CEVAPSIZ_ESIK_MS, CEVAPSIZ_PENCERE_MS, hatBildirimi, hatKarari, HAT_UYARI_ARASI_MS, kacanMesajlar, denemeBildirimi, kapanisTekrariniAt,
    denemeIstediBildirimi, denemeMetniMi, epostaCevabiniTamamla, K_KODLARI, kodKoku, kimlikDuzelt, kimlikSorusuMu, reklamKoduAt, sorulanlariBirlestir, soruKonulari, soruTekrariniAt,
    DENEME_BITIS_MS, denemeBitisBildirimi, denemeBitisMetni, fiyatNotu, istanbulSaatKac, ODEME_SONUCU, ODEME_YERI, odemeGizle, odemeVarMi, odemeyiAt, paketKodu, uyanPaket, yenidenSorulabilir,
    aktarimSozuMu, defterFotografi, fotografCevabi, defterSorduMu, gelenFotograf, musteriBilgisiMi, silmeSozuMu, silmeSozunuAt, SILME_NOTU, eskiTeklifiAt, eskiTeklifMi, ESKI_TEKLIF_NOTU, hazirIlkCevap, ILETILDI_NOTU, telegramGovdesi, type Aday, type Bildirim, type Tur,
} from '../_shared/satis/satis.ts';

import {
    ACILAMADI_METNI, DENEME_CEVABI_OTO, acildiMetni, baglantiGizle, baglantiVarMi, ACILIS_EKI, hesapsizFotoMetni, BAGLANTI_YERI, birlestir, DUZELT_METNI, epostaBildirimNotu, epostaBul, epostaUygunMu, GIRMIS_METNI, hataliMetni,
    HESAP_ARACI, HESAP_ARACI_SONUCU, hesapAc, hesapBildirimi, hesapSatiri, hesapVerilirMi, otomatikMetin, otomatikMi, teyitCevabi, teyitDurumu, teyitMetni,
    denemeBitisi, hesabiVarMi, IKINCI_METNI, KAYITLI_METNI, kurulumdakiSalonAdi, salonAdiBildirimi, testBasligi, testHesabiMi, VARSAYILAN_GUNLUK_HESAP, yanCevap, yenilendiMetni,
} from '../_shared/satis/hesap.ts';

// ============================================================
// luera-satis — Luera'nın kendi WhatsApp hattındaki satış botu (göç 146)
// ------------------------------------------------------------
// Reklamdan yazan salon sahiplerine cevap verir, bilgilerini toplar, gerekince
// Furkan'a telefonuna (ntfy) bildirim atar.
//
// Salon asistanından (whatsapp-booking → wa-agent) TAMAMEN AYRI:
//   • Evolution'da ayrı instance (SATIS_INSTANCE, varsayılan `luera_satis`),
//     webhook'u yalnız buraya gelir. org_whatsapp'ta satırı yok.
//   • Ayrı tablolar (satis_*). Salon tablolarına yazmaz.
//   • _shared'dan yalnız OKUR (wa.ts, intent.ts, guard.ts saf yardımcıları);
//     o dosyalarda hiçbir şey değişmedi.
// Gönderim wa.ts/sendWA'dan geçmez: sendWA işletmeye (org) bağlı log/kota
// tutar, burada işletme yok. Tek gönderim noktası aşağıdaki `gonder`.
//
// Bot hiçbir zaman ilk mesajı atmaz; yalnız kendisine yazana cevap verir.
//
// Bir mesaj:
//   1. Doğrula (?s=SATIS_WEBHOOK_SECRET + instance adı), numarayı çöz.
//   2. Kaydet (aynı mesaj iki kez gelirse düşer), 200 dön.
//   3. Arka planda: ~3 sn bekle (art arda yazılanlar tek tur), kirayı al,
//      bekleyen mesajları tek tur olarak Claude'a ver, cevabı gönder.
// Furkan telefondan elle yazarsa o kişi için bot 12 saat susar.
// ============================================================

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Art arda yazılanları tek tur saymak için bekleme (Işıl: iki mesaj 5 sn arayla, 2026-12-02). */
const DEBOUNCE_MS = 6000;
const LEASE_SEC = 90;
const RUN_BUDGET_MS = 45_000;
const MAX_CALLS = 5;
const MAX_TOKENS = 2048;
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const DEFAULT_EFFORT = 'low';
/** Furkan elle yazınca bot bu kadar susar. */
const FURKAN_SESSIZ_MS = 12 * 3600_000;
/** Aynı kişi için devir bildirimi en sık bu aralıkla tekrar gider. */
const DEVIR_ARALIK_MS = 6 * 3600_000;
/** Döngü sigortası: bu pencerede bu kadar cevaptan sonra bot o kişiye susar. */
const DONGU_PENCERE_MS = 10 * 60_000;
const DONGU_SINIRI = 15;
/** Bir numara saatte bundan fazla yazarsa modele gitmez (para). */
const SAATLIK_SINIR = 60;
/** 24 saatlik toplam model harcaması tavanı (USD); aşılırsa yedek cevap. */
const VARSAYILAN_GUNLUK_USD = 3;

const nowIso = () => new Date().toISOString();

// deno-lint-ignore no-explicit-any
type AnyMsg = any;

interface Ayarlar {
    evoUrl: string;
    evoKey: string;
    instance: string;
}

async function ayarlar(admin: Admin): Promise<Ayarlar | null> {
    const [evoUrl, evoKey, instance] = await Promise.all([
        getSecret(admin, 'EVOLUTION_API_URL'),
        getSecret(admin, 'EVOLUTION_API_KEY'),
        getSecret(admin, 'SATIS_INSTANCE'),
    ]);
    if (!evoUrl || !evoKey) return null;
    return { evoUrl, evoKey, instance: instance || 'luera_satis' };
}

// ── Evolution ───────────────────────────────────────────────────────────────

async function gonder(admin: Admin, a: Ayarlar, telefon: string, asilMetin: string): Promise<boolean> {
    // Giriş bağlantısı kişiye gider, deftere yazılmaz.
    const metin = baglantiGizle(asilMetin);
    try {
        const res = await fetch(`${a.evoUrl}/message/sendText/${a.instance}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: a.evoKey },
            // Önizleme kapalı: Evolution tek kullanımlık giriş bağlantısını hiç açmasın.
            body: JSON.stringify({ number: gonderimAdresi(telefon), text: asilMetin, ...(baglantiVarMi(asilMetin) || odemeVarMi(asilMetin) ? { linkPreview: false } : {}) }),
            signal: AbortSignal.timeout(15_000),
        });
        const j = res.ok ? await res.json().catch(() => null) : null;
        if (!res.ok) console.error('luera-satis gönderim', res.status, (await res.text().catch(() => '')).slice(0, 200));
        await admin.from('satis_mesajlar').insert({
            telefon, yon: 'out', metin: res.ok ? metin : `[gitmedi] ${metin}`, provider_msg_id: j?.key?.id ?? null,
        });
        return res.ok;
    } catch (e) {
        console.error('luera-satis gönderim hata', e);
        await admin.from('satis_mesajlar').insert({ telefon, yon: 'out', metin: `[gitmedi] ${metin}` });
        return false;
    }
}

/** Mavi tik + "yazıyor…" — en iyi çaba, beklenmez. */
function okunduYaziyor(a: Ayarlar, remoteJid: string, msgId: string, telefon: string): void {
    const headers = { 'Content-Type': 'application/json', apikey: a.evoKey };
    (async () => {
        if (msgId && remoteJid) {
            await fetch(`${a.evoUrl}/chat/markMessageAsRead/${a.instance}`, {
                method: 'POST', headers,
                body: JSON.stringify({ readMessages: [{ remoteJid, fromMe: false, id: msgId }] }),
            }).catch(() => {});
        }
        await fetch(`${a.evoUrl}/chat/sendPresence/${a.instance}`, {
            method: 'POST', headers, body: JSON.stringify({ number: gonderimAdresi(telefon), presence: 'composing', delay: 12000 }),
        }).catch(() => {});
    })().catch(() => {});
}

// ── Bildirim (Telegram asıl, ntfy yedek · 2026-12-11) ──────────────────────

/** Bildirimi iki kanala birden gönderir; biri iletirse gönderilmiş sayılır. */
async function bildir(admin: Admin, b: Bildirim): Promise<boolean> {
    const [ntfy, tg] = await Promise.all([ntfyGonder(admin, b), telegramGonder(admin, b)]);
    return ntfy || tg;
}

async function ntfyGonder(admin: Admin, b: Bildirim): Promise<boolean> {
    const topic = await getSecret(admin, 'SATIS_NTFY_TOPIC');
    if (!topic) { console.error('luera-satis: SATIS_NTFY_TOPIC yok, bildirim gitmedi'); return false; }
    const server = (await getSecret(admin, 'SATIS_NTFY_URL')) || 'https://ntfy.sh';
    try {
        const res = await fetch(server, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topic, title: b.title, message: b.message, click: b.click, priority: b.priority, tags: b.tags, ...(b.delay ? { delay: b.delay } : {}) }),
            signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) console.error('luera-satis ntfy', res.status);
        return res.ok;
    } catch (e) {
        console.error('luera-satis ntfy hata', e);
        return false;
    }
}

/** Telegram: jeton + sohbet kimliği app_secrets'ta yoksa sessizce atlanır. Zamanlı (delay) bildirim yalnız ntfy'den gider. */
async function telegramGonder(admin: Admin, b: Bildirim): Promise<boolean> {
    if (b.delay) return false;
    const [token, chatId] = await Promise.all([getSecret(admin, 'SATIS_TELEGRAM_TOKEN'), getSecret(admin, 'SATIS_TELEGRAM_CHAT_ID')]);
    if (!token || !chatId) return false;
    try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, ...telegramGovdesi(b) }),
            signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
            console.error('luera-satis telegram', res.status);
            await olay(admin, 'telegram', null, `Telegram bildirimi gitmedi (${res.status}): ${b.title}`);
        }
        return res.ok;
    } catch (e) {
        console.error('luera-satis telegram hata', e);
        return false;
    }
}

// ── Olay defteri + aksaklık (göç 150) ───────────────────────────────────────
// Sunucu logları tutulmuyor (2026-12-03'te edge kabının logu boştu): botun
// takıldığı her an satis_olaylar'a yazılır.

async function olay(admin: Admin, tur: string, telefon: string | null, ayrinti: string): Promise<void> {
    try {
        await admin.from('satis_olaylar').insert({ tur, telefon, ayrinti: ayrinti.slice(0, 1000) });
    } catch { /* defter yazılamasa da akış durmaz */ }
}

/** Aynı kişi + sebep için bildirim en sık bu aralıkla (Evolution çökse yağmur olmasın). */
const AKSAKLIK_ARALIK_MS = 30 * 60_000;

/** Bot bir mesaja cevap veremedi: deftere yaz + Furkan'a acil bildirim. */
async function aksaklik(admin: Admin, o: { sebep: string; telefon?: string | null; ad?: string | null; metin?: string | null; ayrinti?: string | null }): Promise<void> {
    console.error('luera-satis aksaklık', o.sebep, o.ayrinti ?? '');
    let tekrar = false;
    if (o.telefon) {
        const { count } = await admin.from('satis_olaylar').select('id', { count: 'exact', head: true })
            .eq('telefon', o.telefon).eq('tur', o.sebep)
            .gte('created_at', new Date(Date.now() - AKSAKLIK_ARALIK_MS).toISOString());
        tekrar = (count ?? 0) > 0;
    }
    await olay(admin, o.sebep, o.telefon ?? null, [o.ayrinti, o.metin].filter(Boolean).join(' · '));
    if (tekrar) return;
    let ad = o.ad ?? null;
    if (!ad && o.telefon) {
        const { data } = await admin.from('satis_adaylari').select('ad, whatsapp_adi').eq('telefon', o.telefon).maybeSingle();
        ad = data?.ad || data?.whatsapp_adi || null;
    }
    await bildir(admin, aksaklikBildirimi({ ...o, ad }));
}

// ── Webhook ─────────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
    if (req.method !== 'POST' && req.method !== 'GET') return json({ ok: true });
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const secret = await getSecret(admin, 'SATIS_WEBHOOK_SECRET');
    const given = new URL(req.url).searchParams.get('s') || '';
    if (!secret || given !== secret) return json({ error: 'unauthorized' }, 401);

    const a = await ayarlar(admin);
    if (!a) return json({ skipped: 'evolution ayarı yok' });

    // Tarayıcıdan tek seferlik kurulum: instance + webhook + QR (aşağıda).
    if (req.method === 'GET') return kurulum(admin, a, secret);

    const payload = await req.json().catch(() => ({}));
    // Zamanlayıcı (VPS cron, 10 dk'da bir): cevapsız kalana tek takip mesajı.
    // Aynı zamanlayıcı bekçiyi de koşturur: webhook'tan kaçan / takılı kalan mesaj.
    if (payload?.islem === 'takip') return json({ ...(await hatNobeti(admin, a)), ...(await bekciTuru(admin, a)), ...(await cevapsizTuru(admin)), ...(await takipTuru(admin, a)), ...(await denemeBitisTuru(admin, a)), ...(await salonAdiTuru(admin)) });
    // Güvenlik ağı (dakikada bir, ayrı zamanlayıcı): 2 dk'da cevap gitmeyen mesaj → acil bildirim.
    if (payload?.islem === 'cevapsiz') return json(await cevapsizTuru(admin));
    // Deneme: senaryoları modele yeniden oynatır, hiçbir şey yazmaz/göndermez.
    if (payload?.islem === 'deneme') return json(await denemeTuru(admin));
    // Bildirim denemesi: iki kanala birer deneme bildirimi; hangisinin ilettiğini döner.
    if (payload?.islem === 'bildirim-deneme') {
        const b: Bildirim = { title: 'Deneme · Luera bildirimi', message: 'Bu bildirim geldiyse kanal çalışıyor.', priority: 5, tags: ['bell'] };
        const [ntfy, telegram] = await Promise.all([ntfyGonder(admin, b), telegramGonder(admin, b)]);
        return json({ ntfy, telegram });
    }
    const instance: string = payload.instance || payload.data?.instance || '';
    if (instance !== a.instance) return json({ skipped: 'başka instance' });

    const event = String(payload.event || '').toLowerCase();
    if (event && !event.includes('messages.upsert') && !event.includes('messages_upsert')) {
        return json({ skipped: event });
    }
    const r = await gelenMesaj(admin, a, payload.data || {});
    return json(r, r.error ? 500 : 200);
});

/**
 * Evolution'dan gelen tek mesaj (webhook ya da bekçi aynı yoldan geçer).
 * Dönüş: `ok: true` = yeni gelen mesaj kaydedildi ve işleniyor.
 */
// deno-lint-ignore no-explicit-any
async function gelenMesaj(admin: Admin, a: Ayarlar, d: any): Promise<Record<string, unknown>> {
    const fromMe = d.key?.fromMe === true;
    const remoteJid: string = d.key?.remoteJid || '';
    const msgId: string = d.key?.id || '';
    const msg = unwrapMessage(d.message);
    // Giriş bağlantısı (botun gönderdiği ya da kişinin geri yapıştırdığı) hiçbir kayda girmez.
    // Fotoğrafın altındaki yazı müşteri bilgisiyse (telefon, borç, sağlık…) hiçbir kayda girmez.
    const altYazi = String(msg?.imageMessage?.caption ?? '');
    const text: string = baglantiGizle((msg?.conversation || msg?.extendedTextMessage?.text || (musteriBilgisiMi(altYazi) ? '' : altYazi)).trim());
    const isAudio = Boolean(msg?.audioMessage);
    const hasMedia = Boolean(msg?.audioMessage || msg?.imageMessage || msg?.videoMessage || msg?.documentMessage || msg?.stickerMessage);

    if (!remoteJid || remoteJid.includes('@g.us') || remoteJid.includes('@broadcast') || remoteJid.includes('@newsletter')) {
        return { skipped: 'grup/yayın' };
    }

    // Numara: düz jid ya da gizli kimlik (…@lid) → Evolution'dan çöz.
    // Çözülemezse (kullanıcı adıyla yazan, numarası gizli kişi) gizli kimlikle
    // devam edilir: "lid:<kimlik>" anahtarı, cevap "<kimlik>@lid"e gider.
    const jid = senderJid(d.key, d);
    const lid = lidOf(remoteJid);
    let numara = jid ? (normalizePhone(jid.split('@')[0]) || jid.split('@')[0]) : '';
    if (!numara && lid) numara = (await lidToPhone(admin, { instance: a.instance } as OrgWa, lid)) || '';
    let gizliKayitVar = false;
    if (lid && numara) {
        const { data: g } = await admin.from('satis_adaylari').select('telefon').eq('telefon', `${GIZLI_ONEK}${lid}`).maybeSingle();
        gizliKayitVar = Boolean(g);
    }
    const telefon = kisiAnahtari({ telefon: numara, lid, gizliKayitVar }) || '';
    if (!telefon) {
        // Sessiz düşme YOK: Furkan bilsin, kendisi cevaplasın.
        if (!fromMe && (text || hasMedia)) {
            await aksaklik(admin, { sebep: 'numara_yok', ad: d.pushName ?? null, metin: text || '[medya]', ayrinti: remoteJid });
        }
        return { skipped: 'numara yok' };
    }

    // ── Furkan telefondan yazdı mı? ─────────────────────────────────────────
    if (fromMe) {
        if (!text && !hasMedia) return { skipped: 'boş' };
        if (await botunMu(admin, telefon, msgId, text)) return { skipped: 'bot' };
        // Meta'nın reklam karşılaması (Luera hattından kendiliğinden gider):
        // Furkan yazdı sayılmaz, bot susmaz; modele bilgi olarak verilir.
        // Aynı sözlerle başlayan ama sonradan gelen mesaj Furkan'ın hazır cevabıdır.
        const ekKalip = (await getSecret(admin, 'SATIS_KARSILAMA_KALIBI')) || '';
        const kalibaUyuyor = Boolean(text) && otomatikKarsilamaMi(text, ekKalip ? [ekKalip] : []);
        if (kalibaUyuyor) {
            const { count: oncekiGiden } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
                .eq('telefon', telefon).in('yon', ['out', 'furkan', 'otomatik']);
            const { data: ilk } = await admin.from('satis_mesajlar').select('created_at')
                .eq('telefon', telefon).eq('yon', 'in').order('id', { ascending: true }).limit(1).maybeSingle();
            const reklamBaglami = /externalAdReply|conversionSource|ctwa/i.test(JSON.stringify(d.message ?? {}) + JSON.stringify(d.contextInfo ?? {}));
            if (metaKarsilamasiMi({
                kalibaUyuyor, reklamBaglami, oncekiGiden: oncekiGiden ?? 0,
                ilkGelen: ilk?.created_at ? Date.parse(ilk.created_at) : null,
            })) {
                await admin.from('satis_mesajlar').insert({ telefon, yon: 'otomatik', metin: text, provider_msg_id: msgId || null });
                await admin.from('satis_adaylari').upsert({ telefon }, { onConflict: 'telefon', ignoreDuplicates: true });
                return { ok: 'otomatik karşılama' };
            }
        }
        await admin.from('satis_mesajlar').insert({ telefon, yon: 'furkan', metin: text || '[medya]', provider_msg_id: msgId || null });
        await admin.from('satis_adaylari').upsert({ telefon }, { onConflict: 'telefon', ignoreDuplicates: true });
        // Bot 12 saat sonra döndüğünde Furkan'ın ne dediğini bilsin.
        const { data: g } = await admin.from('satis_adaylari').select('gecmis_json').eq('telefon', telefon).maybeSingle();
        let gecmis: Tur[] = [];
        try { gecmis = JSON.parse(g?.gecmis_json || '[]'); } catch { gecmis = []; }
        gecmis.push({ role: 'assistant', content: `[Furkan Bey telefondan yazdı] ${text || '[medya]'}` });
        await admin.from('satis_adaylari').update({
            gecmis_json: JSON.stringify(gecmisiDuzenle(gecmis, 40)),
            sessiz_bitis: new Date(Date.now() + FURKAN_SESSIZ_MS).toISOString(), updated_at: nowIso(),
        }).eq('telefon', telefon);
        return { ok: 'furkan devraldı' };
    }

    const kind = inboundKind({ fromMe, remoteJid, text, hasMedia });
    if (kind === 'skip') return { skipped: 'okunamadı' };
    // Altında yazı olan fotoğraf (2026-12-28): fotoğraf geldiği de görülsün, yoksa Furkan'a haber gitmez.
    const yaziliFoto = Boolean(text && msg?.imageMessage) && !DEFTER_FOTOGRAFI_ISTE;
    const metin = yaziliFoto ? `${text}\n[görsel]` : text || (isAudio ? '[sesli mesaj]' : msg?.stickerMessage ? '[çıkartma]' : '[görsel]');

    // ── Kaydet (tekrar gelen mesaj düşer) ───────────────────────────────────
    const { error: insErr } = await admin.from('satis_mesajlar').insert({
        telefon, yon: 'in', metin, provider_msg_id: msgId || null,
    });
    if (insErr?.code === '23505') return { skipped: 'tekrar' };
    if (insErr) {
        await aksaklik(admin, { sebep: 'kayit', telefon, ad: d.pushName ?? null, metin, ayrinti: insErr.message });
        return { error: 'kayıt' };
    }

    await admin.from('satis_adaylari').upsert({ telefon }, { onConflict: 'telefon', ignoreDuplicates: true });
    const yama: Record<string, unknown> = { son_mesaj_at: nowIso(), updated_at: nowIso() };
    if (d.pushName) yama.whatsapp_adi = String(d.pushName).slice(0, 80);
    const kod = kaynakKodu(text);
    if (kod) {
        const { data: mevcut } = await admin.from('satis_adaylari').select('kaynak').eq('telefon', telefon).maybeSingle();
        if (!mevcut?.kaynak) yama.kaynak = kod;
    }
    await admin.from('satis_adaylari').update(yama).eq('telefon', telefon);

    // Reklamdan biri ilk kez yazdı → Furkan'a sessiz bildirim (yalnız ilk mesajda).
    const { count: gelenSayisi } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
        .eq('telefon', telefon).eq('yon', 'in');
    if ((gelenSayisi ?? 0) === 1) {
        const { data: yeniAday } = await admin.from('satis_adaylari').select('telefon, whatsapp_adi, kaynak').eq('telefon', telefon).maybeSingle();
        bildir(admin, yeniKonusmaBildirimi((yeniAday ?? { telefon }) as Aday, metin)).catch(() => {});
    }

    okunduYaziyor(a, remoteJid, msgId, telefon);

    const is = isle(admin, a, telefon).catch((e) =>
        aksaklik(admin, { sebep: 'isle', telefon, ad: d.pushName ?? null, metin, ayrinti: String(e?.message ?? e) }));
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(is);
    else await is;
    return { ok: true, telefon, metin };
}

/**
 * fromMe gelen mesaj botun kendi gönderdiği mi? Gönderim kaydı Evolution
 * cevap verdikten SONRA yazıldığı için webhook ondan önce gelebilir: bir kez
 * bekleyip tekrar bakılır.
 */
async function botunMu(admin: Admin, telefon: string, msgId: string, text: string): Promise<boolean> {
    const bak = async () => {
        if (msgId) {
            const { count } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
                .eq('provider_msg_id', msgId);
            if ((count ?? 0) > 0) return true;
        }
        if (text) {
            const { count } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
                .eq('telefon', telefon).eq('yon', 'out').eq('metin', text)
                .gte('created_at', new Date(Date.now() - 120_000).toISOString());
            if ((count ?? 0) > 0) return true;
        }
        return false;
    };
    if (await bak()) return true;
    await sleep(2000);
    return bak();
}

// ── Tur ─────────────────────────────────────────────────────────────────────

async function isle(admin: Admin, a: Ayarlar, telefon: string): Promise<void> {
    await sleep(DEBOUNCE_MS);

    // Kira: aynı kişi için tek tur. Koşan bir tur varsa bekleyip yeniden
    // dener: o tur son kontrolünü bu mesajdan önce yapmış olabilir.
    let aldik = false;
    for (let deneme = 0; deneme < 10 && !aldik; deneme++) {
        if (deneme > 0) await sleep(4000);
        const { data: kira } = await admin.from('satis_adaylari')
            .update({ kilit_bitis: new Date(Date.now() + LEASE_SEC * 1000).toISOString() })
            .eq('telefon', telefon)
            .or(`kilit_bitis.is.null,kilit_bitis.lt.${nowIso()}`)
            .select('telefon');
        aldik = Boolean(kira && kira.length > 0);
    }
    if (!aldik) {
        // Bekçi 10 dk içinde takılı mesajı yeniden işler.
        await olay(admin, 'kira', telefon, 'kira alınamadı, bekçiye kaldı');
        return;
    }

    try {
        // Tur sürerken yeni mesaj geldiyse: cevap gönderilmeden atılır ve
        // eskilerle birlikte yeniden düşünülür (çift mesaj olmasın). Son turda
        // her hâlükârda gönderilir (sonsuz bekleme olmasın).
        const ENCOK = 4;
        for (let i = 0; i < ENCOK; i++) {
            const { data: bekleyen } = await admin.from('satis_mesajlar')
                .select('id, metin').eq('telefon', telefon).eq('yon', 'in').is('islendi_at', null)
                .order('id', { ascending: true }).limit(20);
            if (!bekleyen || bekleyen.length === 0) break;
            const ids = bekleyen.map((r: { id: number }) => r.id);
            const bitti = await tur(admin, a, telefon, gelenMetni(bekleyen), Math.max(...ids), i === ENCOK - 1);
            if (bitti) await admin.from('satis_mesajlar').update({ islendi_at: nowIso() }).in('id', ids);
            if (i < ENCOK - 1) await sleep(bitti ? 500 : 2500);
        }
    } finally {
        await admin.from('satis_adaylari').update({ kilit_bitis: null }).eq('telefon', telefon);
    }
}

/**
 * Bir tur. Döner: true = bu mesajlar işlendi (cevap gitti ya da bilerek
 * susuldu); false = model düşünürken kişi yeni mesaj yazdı, cevap ATILDI,
 * mesajlar yenisiyle birlikte yeniden işlenecek.
 */
async function tur(admin: Admin, a: Ayarlar, telefon: string, gelen: string, sonId = 0, zorla = true): Promise<boolean> {
    const t0 = Date.now();
    const { data: row } = await admin.from('satis_adaylari').select('*').eq('telefon', telefon).maybeSingle();
    if (!row) return true;
    let aday = row as Aday & { gecmis_json: string; sessiz_bitis: string | null; tur: number; maliyet_usd: number };

    // Furkan devraldıysa sus (mesaj yine kayıtlı; o WhatsApp'tan görüyor).
    if (aday.sessiz_bitis && Date.parse(aday.sessiz_bitis) > Date.now()) return true;

    // Deneme hesabını kendiliğinden açma (göç 154). Anahtar kapalıysa ya da göç
    // çalışmadıysa aşağıdaki her `otoHesap` dalı atlanır: bot eskisi gibi davranır.
    const otoHesap = 'hesap_user_id' in row && otomatikMi(await getSecret(admin, 'SATIS_HESAP_OTOMATIK'), telefon);

    let gecmis: Tur[] = [];
    try { gecmis = JSON.parse(aday.gecmis_json || '[]'); } catch { gecmis = []; }
    // Sorulmuş sorular: kayıt + geçmişteki bot mesajları (göçten önceki konuşmalar için).
    const botMesajlari = gecmis.filter((t) => t.role === 'assistant').map((t) => t.content);
    aday = { ...aday, sorulanlar: sorulanlariBirlestir(aday.sorulanlar, botMesajlari) };
    const ilkCevap = !gecmis.some((t) => t.role === 'assistant');
    const oncekiEposta = aday.eposta ?? null;

    const turKaydi = async (patch: Record<string, unknown>) => {
        await admin.from('satis_turlar').insert({ telefon, sure_ms: Date.now() - t0, ...patch });
    };
    const gecmisYaz = async (cevap: string, ekMaliyet = 0) => {
        const yeni = gecmisiDuzenle([...gecmis, { role: 'user', content: gelen }, { role: 'assistant', content: odemeGizle(baglantiGizle(cevap)) }], 40);
        await admin.from('satis_adaylari').update({
            gecmis_json: JSON.stringify(yeni),
            tur: (aday.tur ?? 0) + 1,
            maliyet_usd: Number(aday.maliyet_usd ?? 0) + ekMaliyet,
            updated_at: nowIso(),
        }).eq('telefon', telefon);
    };

    // Taşkın: aynı numara saatte çok yazıyorsa modele gitme.
    const { count: saatlik } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
        .eq('telefon', telefon).eq('yon', 'in').gte('created_at', new Date(Date.now() - 3600_000).toISOString());
    // Defter sayfaları art arda gelir: taşkın sayılmaz (aşağıda modele gitmeden cevaplanır).
    const defterFoto = DEFTER_FOTOGRAFI_ISTE ? defterFotografi(gelen, gecmis) : 'yok';
    // Fotoğraf istenmiyorken (2026-12-28) yine de geldi: Furkan'a haber, sabit cümle.
    const foto = DEFTER_FOTOGRAFI_ISTE ? 'yok' : gelenFotograf(gelen);
    if ((saatlik ?? 0) > SAATLIK_SINIR && defterFoto === 'yok' && foto !== 'sade') {
        // Sessizce düşürme: Furkan bilsin (devret 6 saatte bir bildirir).
        await devret(admin, aday, 'diger', 'Bu kişi bir saatte çok fazla mesaj yazdı, bot durdu. Konuşmaya bakın.');
        await turKaydi({ hata: 'taskin' });
        return true;
    }

    // Döngü sigortası: karşıdaki de bir botsa (ör. bir salonun WhatsApp
    // asistanı) iki bot birbirine sonsuza dek cevap verir. 10 dakikada bu
    // kadar cevap verdiysek dur ve Furkan'a haber ver.
    const { count: sonCevap } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
        .eq('telefon', telefon).eq('yon', 'out').gte('created_at', new Date(Date.now() - DONGU_PENCERE_MS).toISOString());
    if ((sonCevap ?? 0) >= DONGU_SINIRI) {
        await devret(admin, aday, 'diger', 'Bot 10 dakikada 15 cevap verdi, durdu (karşıdaki de bot olabilir). Konuşmaya bakın.');
        await turKaydi({ hata: 'dongu' });
        return true;
    }

    // Sabit cevaplar (2026-12-23), modele gitmeden: reklamın hazır ilk mesajı /
    // yalın fiyat sorusu ve istenen defter fotoğrafları.
    // Defter fotoğrafı yalnız hesabı açık kişiden alınır (Furkan, 2026-12-27).
    const hesapli = defterFoto !== 'yok' && (aday.durum === 'musteri' || await hesabiVarMi(admin, aday));
    const sabit = foto === 'sade' ? FOTO_ILETILDI : defterFoto !== 'yok' ? (!hesapli ? hesapsizFotoMetni(aday, otoHesap) : defterFoto === 'kesin' ? DEFTER_ALINDI : FOTO_BELIRSIZ)
        : ilkCevap && !aday.ekip ? hazirIlkCevap(gelen, aday.kaynak) : null;
    if (foto === 'sade') await fotografiIlet(admin, aday);
    if (sabit) {
        if (hesapli) await devret(admin, aday, 'defter_fotografi', `${defterFoto === 'kesin' ? 'Defter sayfalarının fotoğrafını gönderdi' : 'Fotoğraf gönderdi, defteri olabilir'} (ilk 300 müşteri). YALNIZ isim ve telefon girin; borç, sağlık, alerji ve özel notları hiçbir yere yazmayın.`);
        if (!(await gonder(admin, a, telefon, sabit))) await aksaklik(admin, { sebep: 'gonderim', telefon, metin: gelen });
        await gecmisYaz(sabit);
        await admin.from('satis_adaylari').update({ sorulanlar: sorulanlariBirlestir(aday.sorulanlar, [sabit]) }).eq('telefon', telefon);
        await turKaydi({ cagri: 0 });
        return true;
    }

    // "Adres doğru mu?" sorusuna yalın cevap: modele gitmeden (ücretsiz) işlenir.
    if (otoHesap && hesapVerilirMi(aday) && teyitDurumu(aday) === 'bekliyor') {
        const v = teyitCevabi(gelen);
        if (v !== 'belirsiz') {
            const { metin, ek } = v === 'evet' ? await hesapAdimi(admin, aday, defterSorduMu(gecmis)) : { metin: DUZELT_METNI, ek: null };
            if (v === 'hayir') await admin.from('satis_adaylari').update({ eposta_teyit: null }).eq('telefon', telefon);
            if (!(await gonder(admin, a, telefon, metin))) await aksaklik(admin, { sebep: 'gonderim', telefon, metin: gelen });
            else if (ek) await gonder(admin, a, telefon, ek);
            await gecmisYaz(ek ? `${metin}\n\n${ek}` : metin);
            await turKaydi({ cagri: 0 });
            return true;
        }
    }

    // Günlük harcama tavanı.
    const tavan = Number(await getSecret(admin, 'SATIS_GUNLUK_USD')) || VARSAYILAN_GUNLUK_USD;
    const { data: harcanan } = await admin.from('satis_turlar').select('maliyet_usd')
        .gte('created_at', new Date(Date.now() - 24 * 3600_000).toISOString());
    const gunluk = (harcanan ?? []).reduce((s: number, r: { maliyet_usd: number }) => s + Number(r.maliyet_usd || 0), 0);
    // Ayrı anahtar (harcama ve limit salon asistanından ayrı görünsün); yoksa ortak anahtar.
    const apiKey = (await getSecret(admin, 'SATIS_ANTHROPIC_API_KEY')) || (await getSecret(admin, 'ANTHROPIC_API_KEY'));
    if (gunluk >= tavan || !apiKey) {
        if (!(await gonder(admin, a, telefon, YEDEK_CEVAP))) await aksaklik(admin, { sebep: 'gonderim', telefon, metin: gelen });
        await gecmisYaz(YEDEK_CEVAP);
        if (foto === 'yazili') await fotografiIlet(admin, aday);
        await devret(admin, aday, 'diger', gunluk >= tavan ? 'Günlük bot bütçesi doldu, cevap bekliyor.' : 'Bot anahtarı yok, cevap bekliyor.');
        await turKaydi({ hata: gunluk >= tavan ? 'butce' : 'anahtar_yok' });
        return true;
    }

    // Meta'nın otomatik karşılaması (son 3 gün): model aynı soruyu tekrar sormasın.
    const { data: oto } = await admin.from('satis_mesajlar').select('metin')
        .eq('telefon', telefon).eq('yon', 'otomatik')
        .gte('created_at', new Date(Date.now() - 3 * 86400_000).toISOString())
        .order('id', { ascending: false }).limit(1).maybeSingle();
    // Hatta düşmediyse: reklam kodu varsa kişi şablondaki karşılamayı görmüştür.
    const sablon = (await getSecret(admin, 'SATIS_KARSILAMA_METNI')) || undefined;
    const karsilama = karsilamaMetni(oto?.metin, aday.kaynak, sablon);

    const model = (await getSecret(admin, 'SATIS_MODEL')) || DEFAULT_MODEL;
    const effort = (await getSecret(admin, 'SATIS_EFFORT')) || DEFAULT_EFFORT;
    const client = new Anthropic({ apiKey, maxRetries: 1 });
    const serbest = yenidenSorulabilir(aday, gelen, botMesajlari);
    const bilinen = { ...aday, sorulanlar: (aday.sorulanlar ?? []).filter((k) => !serbest.includes(k)) };
    const system = [
        { type: 'text', text: otoHesap ? otomatikMetin(KURALLAR) : KURALLAR },
        { type: 'text', text: otoHesap ? otomatikMetin(BILGI) : BILGI, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `# Bu kişi\n${bilinenlerMetni(bilinen, istanbulSaati(), karsilama, ilkCevap, otoHesap ? hesapSatiri(aday) : null)}` },
    ];
    // deno-lint-ignore no-explicit-any
    const messages: any[] = [
        ...gecmisiDuzenle(gecmis, 30).map((t) => ({ role: t.role, content: t.content })),
        { role: 'user', content: gelen },
    ];
    // Geçmiş "user" ile bitmişse (yarım kalmış tur) yeni mesajla birleşir.
    for (let i = messages.length - 1; i > 0; i--) {
        if (messages[i].role === 'user' && messages[i - 1].role === 'user') {
            messages[i - 1].content = `${messages[i - 1].content}\n${messages[i].content}`;
            messages.splice(i, 1);
        }
    }

    let hesapIstendi = false;
    let odeme: { paket: PlanKodu; hesabiVar: boolean } | null = null;
    const sonuc = await modelDongusu({
        client, model, effort, system, messages, deadline: t0 + RUN_BUDGET_MS,
        araclar: otoHesap ? [...ARACLAR, HESAP_ARACI] : ARACLAR,
        duzelt: (m) => eskiTeklifMi(m, gelen) ? ESKI_TEKLIF_NOTU : silmeSozuMu(m) ? SILME_NOTU : fiyatNotu(m, gelen),
        aracFn: async (ad, girdi) => {
            // Yalnız işaret: hesap, cevap kesinleşince aşağıda açılır.
            if (otoHesap && ad === HESAP_ARACI.name) {
                hesapIstendi = true;
                return { ok: true, not: HESAP_ARACI_SONUCU };
            }
            // Yalnız işaret: bağlantıyı aşağıda kod yazar.
            if (ad === 'odeme_baglantisi') {
                const paket = paketKodu(girdi.paket);
                if (!paket) return { ok: false, not: 'Paket belli değil: önce kişi sayısını sor.' };
                odeme = { paket, hesabiVar: girdi.hesabi_var === true };
                return { ok: true, not: ODEME_SONUCU };
            }
            const r = await arac(admin, aday, ad, girdi, otoHesap);
            aday = r.aday;
            return r.out;
        },
    });
    const { usage, calls, finalText, error } = sonuc;

    const maliyet = costUsd(model, usage);
    const hamCevap = silmeSozunuAt(eskiTeklifiAt(sanitizeForWhatsApp(finalText), gelen));
    // Bağlantıyı daha önce aldı, model aracı çağırmadan yerini yazdı: yeniden gönder.
    if (!odeme && hamCevap.includes(ODEME_YERI)) {
        const paket = uyanPaket(aday);
        if (paket) odeme = { paket, hesabiVar: false };
    }
    let cevap = odemeyiAt(hamCevap);
    // Model düşünürken kişi yeni bir şey yazdıysa bu cevabı gönderme: yeni
    // mesajla birlikte yeniden düşünülsün (Işıl: 3 sn arayla iki cevap gitmişti).
    if (!zorla && sonId) {
        const { count: yeniGelen } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
            .eq('telefon', telefon).eq('yon', 'in').is('islendi_at', null).gt('id', sonId);
        if ((yeniGelen ?? 0) > 0) {
            await turKaydi({ model, cagri: calls, maliyet_usd: maliyet, hata: 'yeni_mesaj_geldi' });
            return false;
        }
    }
    // Aynı kapanış ("7 gün ücretsiz, kart yok…") üst üste iki mesajda gitmesin.
    if (cevap) {
        const { data: sonBot } = await admin.from('satis_mesajlar').select('metin')
            .eq('telefon', telefon).eq('yon', 'out').order('id', { ascending: false }).limit(1).maybeSingle();
        cevap = kapanisTekrariniAt(cevap, sonBot?.metin);
        // Aynı soru iki kez sorulmaz; e-posta + salon adı alındıysa yeni soru yok.
        cevap = soruTekrariniAt(cevap, aday.sorulanlar, Boolean(aday.eposta && aday.salon_adi), yenidenSorulabilir(aday, gelen, botMesajlari));
        // K1/K2 reklamından ilk cevap: "Merhaba" ve kodun kendisi yazılmaz.
        if (ilkCevap && K_KODLARI.has(kodKoku(aday.kaynak))) cevap = reklamKoduAt(cevap);
        // E-posta bu turda geldi: hesap açılış saati + App Store bağlantısı mutlaka.
        if (!otoHesap && aday.eposta && aday.eposta !== oncekiEposta) cevap = epostaCevabiniTamamla(cevap);
    }
    // Otomatik hesap: teyit sorusunu, bağlantıyı ve uyarıları kod yazar (model hata verse de).
    let teyitSoruldu: string | null = null;
    let ekMesaj: string | null = null;
    let hesapBildirildi = false;
    if (otoHesap && hesapVerilirMi(aday)) {
        const r = await otomatikHesap(admin, aday, { gelen, cevap, oncekiEposta, hesapIstendi, defter: defterSorduMu([...gecmis, { role: 'user', content: gelen }]) });
        aday = r.aday as typeof aday;
        cevap = r.cevap;
        teyitSoruldu = r.teyitSoruldu;
        ekMesaj = r.ek ?? null;
        hesapBildirildi = r.bildirildi ?? false;
    }
    // Ödemek istiyor: hesabı varsa tek bağlantı, yoksa önce hesap. Bu turda e-posta
    // geldiyse ya da hesap adımı konuştuysa o cevap kalır.
    if (odeme && !teyitSoruldu && !ekMesaj && aday.eposta === oncekiEposta) {
        const { paket, hesabiVar } = odeme as { paket: PlanKodu; hesabiVar: boolean };
        const hesapli = hesabiVar || await hesabiVarMi(admin, aday);
        const bekliyor = otoHesap && teyitDurumu(aday) === 'bekliyor';
        cevap = birlestir(yanCevap(cevap, gelen), hesapli ? odemeMetni(paket)
            : bekliyor ? teyitMetni(aday.eposta ?? '')
            : aday.eposta ? 'Önce hesabınız açılmalı. Açılınca buraya "ödeme" yazmanız yeterli, bağlantınız hemen gelir.' : HESAPSIZ_ODEME);
        aday = { ...aday, ...await devret(admin, aday, 'satin_almak_istiyor', hesapli ? 'Ödemek istedi, bot ödeme bağlantısını gönderdi.' : 'Ödemek istiyor, hesabı henüz yok.') };
    }
    if (cevap) {
        // Kimlik: ilk cevap tanıtımla başlar, sonra tekrar etmez; eski kimlik hiç gitmez.
        cevap = kimlikDuzelt(cevap, { ilk: ilkCevap, reklamdan: Boolean(aday.kaynak || karsilama), kimlikSoruldu: kimlikSorusuMu(gelen) });
    }
    // Fotoğrafla birlikte yazı geldi: yazının cevabı modelden, fotoğrafın cümlesi koddan.
    if (foto === 'yazili') {
        await fotografiIlet(admin, aday);
        cevap = fotografCevabi(cevap, FOTO_ILETILDI);
    }
    // Hesabı açık kişiye İLK KEZ "Furkan size buradan yazacak" dendi: Furkan bilsin.
    // (Söz hesaptan önce verildiyse hesap bildiriminde zaten yazar.)
    if (!DEFTER_FOTOGRAFI_ISTE && !hesapBildirildi && aktarimSozuMu(cevap) && !botMesajlari.some(aktarimSozuMu)
        && (aday.durum === 'musteri' || await hesabiVarMi(admin, aday))) {
        aday = { ...aday, ...await devret(admin, aday, 'defter_aktarimi', 'Hesabı açık, defterindeki müşterileri sordu. İlk 300 müşterisi için kişiye siz yazacaksınız. Yalnız isim ve telefon girin.') };
    }
    if (!cevap) {
        cevap = YEDEK_CEVAP;
        await devret(admin, aday, 'diger', `Bot cevap üretemedi (${error ?? 'boş'}). Son mesaj: ${gelen.slice(0, 200)}`);
    }
    if (!(await gonder(admin, a, telefon, cevap))) await aksaklik(admin, { sebep: 'gonderim', telefon, metin: gelen });
    else if (ekMesaj) await gonder(admin, a, telefon, ekMesaj);
    await gecmisYaz(ekMesaj ? `${cevap}\n\n${ekMesaj}` : cevap, maliyet);
    // Sorulan soruları konuşma durumunda tut.
    const sorulanlar = sorulanlariBirlestir(aday.sorulanlar, [cevap]);
    const durumYama: Record<string, unknown> = { sorulanlar };
    if (teyitSoruldu) durumYama.eposta_teyit = teyitSoruldu;
    // Kişi denemek istedi (onaylı deneme metni gitti): sıcak aday bildirimi, bir kez.
    if (denemeMetniMi(cevap) && !aday.sicak_bildirildi_at) {
        await bildir(admin, denemeIstediBildirimi(aday));
        durumYama.sicak_bildirildi_at = nowIso();
        if (['yeni', 'bilgi_tamam', 'devredildi', ''].includes(String(aday.durum ?? ''))) durumYama.durum = 'deneme';
    }
    await admin.from('satis_adaylari').update(durumYama).eq('telefon', telefon);
    await turKaydi({ model, cagri: calls, maliyet_usd: maliyet, hata: error });
    return true;
}

// ── Deneme hesabını kendiliğinden açma (göç 154 · kurallar hesap.ts) ────────

/** İstenmeden gelen fotoğraf → Furkan'a bildirim. Art arda gelen sayfalar (30 dk) tek bildirimdir. */
async function fotografiIlet(admin: Admin, aday: Aday): Promise<void> {
    const { data } = await admin.from('satis_mesajlar').select('metin').eq('telefon', aday.telefon).eq('yon', 'out')
        .gte('created_at', new Date(Date.now() - 30 * 60_000).toISOString());
    if ((data ?? []).some((r: { metin: string | null }) => String(r.metin ?? '').includes(FOTO_ILETILDI))) return;
    await devret(admin, aday, 'fotograf_geldi', 'Fotoğraf gönderdi; bot içine bakmadı, kişiye sizin yazacağınız söylendi. Defteriyse YALNIZ isim ve telefon girin; borç, sağlık, alerji ve özel notları hiçbir yere yazmayın.');
}

/** Hesabı açar / bağlantıyı yeniler, Furkan'a bildirir; kişiye gidecek metni (ve varsa ikinci mesajı) döner. */
async function hesapAdimi(admin: Admin, aday: Aday, defter: boolean): Promise<{ metin: string; ek: string | null; bildirildi?: boolean }> {
    const sinir = Number(await getSecret(admin, 'SATIS_HESAP_GUNLUK')) || VARSAYILAN_GUNLUK_HESAP;
    const s = await hesapAc(admin, aday, sinir);
    await olay(admin, 'hesap', aday.telefon, s.tur === 'elle' ? `elle: ${s.sebep}` : s.tur);
    if (s.tur === 'acildi' || s.tur === 'elle' || s.tur === 'kayitli') {
        await bildir(admin, testBasligi(hesapBildirimi(aday, s, defter && !DEFTER_FOTOGRAFI_ISTE), await testHesabiMi(admin, aday.hesap_user_id)));
    }
    if (s.tur === 'acildi') return { metin: acildiMetni(s.baglanti), ek: ACILIS_EKI, bildirildi: true };
    if (s.tur === 'yenilendi') return { metin: yenilendiMetni(s.baglanti), ek: null };
    if (s.tur === 'girmis') return { metin: GIRMIS_METNI, ek: null };
    if (s.tur === 'kayitli') return { metin: KAYITLI_METNI, ek: null, bildirildi: true };
    return { metin: aday.hesap_user_id ? YEDEK_CEVAP : ACILAMADI_METNI, ek: null, bildirildi: true };
}

async function otomatikHesap(admin: Admin, ilkAday: Aday, o: {
    gelen: string; cevap: string; oncekiEposta: string | null; hesapIstendi: boolean; defter: boolean;
}): Promise<{ aday: Aday; cevap: string; teyitSoruldu: string | null; ek?: string | null; bildirildi?: boolean }> {
    let aday = ilkAday;
    const yazilan = epostaBul(o.gelen);
    // Kişi adresini yazdı ama model kaydetmedi (yalnız e-posta beklenirken).
    if (yazilan && yazilan !== aday.eposta && aday.eposta === o.oncekiEposta && !aday.hesap_user_id
        && (aday.durum === 'deneme' || aday.eposta || (aday.sorulanlar ?? []).includes('eposta'))) {
        aday = (await arac(admin, aday, 'aday_kaydet', { eposta: yazilan }, true)).aday;
    }
    const temiz = o.cevap.split(BAGLANTI_YERI).join('').trim();
    const istendi = o.hesapIstendi || o.cevap.includes(BAGLANTI_YERI);
    const yan = yanCevap(temiz, o.gelen);
    const degisti = Boolean(aday.eposta) && aday.eposta !== o.oncekiEposta;
    const durum = teyitDurumu(aday);
    const itiraz = /hay[ıi]r|yanl[ıi][şs]|de[ğg]il/iu.test(o.gelen);

    if (durum === 'acik') {
        // Aynı numaraya ikinci deneme açılmaz; adres değişikliği için Furkan'a bildirim gitti.
        if (degisti) return { aday, cevap: birlestir(yan, IKINCI_METNI), teyitSoruldu: null };
        if (!istendi) return { aday, cevap: temiz, teyitSoruldu: null };
        const h = await hesapAdimi(admin, aday, o.defter);
        return { aday, cevap: birlestir(yan, h.metin), teyitSoruldu: null, ek: h.ek, bildirildi: h.bildirildi };
    }
    // Onayladı ya da aynı adresi yeniden yazdı → aç.
    if (durum === 'bekliyor' && !degisti && !itiraz && (istendi || yazilan === aday.eposta)) {
        const h = await hesapAdimi(admin, aday, o.defter);
        return { aday, cevap: birlestir(yan, h.metin), teyitSoruldu: null, ek: h.ek, bildirildi: h.bildirildi };
    }
    // Yeni (ya da henüz teyit edilmemiş) adres → "Adres doğru mu?"
    if (aday.eposta && (degisti || yazilan === aday.eposta || (istendi && durum === 'yok'))) {
        const uygun = epostaUygunMu(aday.eposta);
        return { aday, cevap: birlestir(yan, uygun ? teyitMetni(aday.eposta) : hataliMetni(aday.eposta)), teyitSoruldu: uygun ? aday.eposta : null };
    }
    if (istendi && durum === 'bekliyor') return { aday, cevap: DUZELT_METNI, teyitSoruldu: null };
    if (istendi) return { aday, cevap: DENEME_CEVABI_OTO, teyitSoruldu: null };
    return { aday, cevap: temiz, teyitSoruldu: null };
}

// ── Araçlar ─────────────────────────────────────────────────────────────────

async function arac(
    admin: Admin, aday: Aday, ad: string, girdi: Record<string, unknown>, oto = false,
): Promise<{ aday: Aday; out: unknown }> {
    if (ad === 'aday_kaydet') {
        const yama: Record<string, string> = adayYamasi(girdi);
        if (yama.notlar) yama.notlar = notEkle(aday.notlar, yama.notlar);
        // Görüşmenin anı (İstanbul saati, "2026-12-02T12:00") → 15 dk önce hatırlatma için.
        const an = gorusmeAni(girdi.gorusme_iso);
        if (an) yama.gorusme_at = an;
        if (Object.keys(yama).length === 0) return { aday, out: { ok: true, degisen: 0 } };
        let yeni: Aday = { ...aday, ...yama };
        const patch: Record<string, unknown> = { ...yama, updated_at: nowIso() };
        const eksik = eksikAlanlar(yeni);
        const hatirlat = async () => {
            const h = hatirlatmaBildirimi(yeni);
            if (h) await bildir(admin, h);
        };
        // Görüşme saati alındı → Furkan'a bir kez bildirim (belge §7) + 15 dk önce hatırlatma.
        const gorusmeBildirimi = bildirimeHazir(yeni) && !aday.aday_bildirildi_at;
        // Kartsız deneme (karar 2026-12-07): e-posta geldi → Furkan'a sıcak aday
        // bildirimi (salon adı, telefon, e-posta); aşama "deneme". Ayrıca
        // "Sıcak aday" bildirimi gitmez (bu zaten daha sıcak).
        const yeniEposta = Boolean(yama.eposta) && yama.eposta !== aday.eposta;
        if (yeniEposta) {
            if (!yama.durum && ['yeni', 'bilgi_tamam', 'devredildi', ''].includes(String(aday.durum ?? ''))) patch.durum = 'deneme';
            yeni = { ...yeni, durum: (patch.durum as string) ?? yeni.durum };
            await bildir(admin, denemeBildirimi(yeni, false, oto ? epostaBildirimNotu(yeni) : undefined));
            if (!aday.sicak_bildirildi_at) {
                patch.sicak_bildirildi_at = nowIso();
                yeni = { ...yeni, sicak_bildirildi_at: patch.sicak_bildirildi_at as string };
            }
        } else if (yama.salon_adi && !aday.salon_adi && aday.eposta) {
            // Deneme bildirimi salon adı olmadan gitmişti: adı gelince bir kez daha.
            await bildir(admin, denemeBildirimi(yeni, true, oto ? epostaBildirimNotu(yeni) : undefined));
        } else if (yama.durum === 'deneme' && !yeni.sicak_bildirildi_at) {
            // Kişi denemek istedi (e-posta henüz yok): sıcak aday bildirimi, bir kez.
            await bildir(admin, denemeIstediBildirimi(yeni));
            patch.sicak_bildirildi_at = nowIso();
            yeni = { ...yeni, sicak_bildirildi_at: patch.sicak_bildirildi_at as string };
        }
        // 2026-12-07: "iki bilgi öğrenildi" sıcak aday bildirimi KALKTI; sıcak aday
        // yalnız deneme / e-posta / görüşme / bot cevap veremedi olaylarında gider.
        if (gorusmeBildirimi) {
            await bildir(admin, adayBildirimi(yeni));
            await hatirlat();
            patch.aday_bildirildi_at = nowIso();
            if (!yama.durum && ['yeni', 'bilgi_tamam', 'devredildi', ''].includes(String(aday.durum ?? ''))) patch.durum = 'gorusme';
            yeni = { ...yeni, aday_bildirildi_at: patch.aday_bildirildi_at as string, durum: (patch.durum as string) ?? yeni.durum };
        } else if (aday.aday_bildirildi_at && yama.aranma_zamani && yama.aranma_zamani !== aday.aranma_zamani) {
            // Saat sonradan değişti: yeni saatle bildir ve yeni hatırlatma kur
            // (eskisi ntfy'de kalır; başlığındaki saatten ayırt edilir).
            await bildir(admin, saatDegistiBildirimi(yeni));
            await hatirlat();
        }
        await admin.from('satis_adaylari').update(patch).eq('telefon', aday.telefon);
        return { aday: yeni, out: { ok: true, eksik, not: ARAC_SONRASI_NOT } };
    }
    if (ad === 'furkana_ilet') {
        const r = await devret(admin, aday, String(girdi.sebep ?? 'diger'), String(girdi.ozet ?? ''));
        return { aday: r, out: { ok: true, iletildi: true, not: ILETILDI_NOTU } };
    }
    return { aday, out: { ok: false, reason: 'bilinmeyen_arac' } };
}

/** Furkan'a devir: bildirim (6 saatte en çok bir) + durum. */
async function devret(admin: Admin, aday: Aday, sebep: string, ozet: string): Promise<Aday> {
    // 2026-12-08: Android bekleme listesi ayrı yol — kişi başına bir kez, 6 saat
    // sınırına takılmadan bildirilir; aşama değişmez (kişi kayıp ya da devredilmiş değil).
    // 2026-12-23: defter fotoğrafı da öyle (6 saat sınırı bildirimi yutmasın).
    // 2026-12-28: fotograf_geldi / defter_aktarimi'nin tekrarını çağıran sınırlar.
    const herSefer = sebep === 'fotograf_geldi' || sebep === 'defter_aktarimi';
    if (herSefer || sebep === 'android_bekliyor' || sebep === 'defter_fotografi') {
        if (!herSefer && String(aday.devir_sebebi ?? '').startsWith(sebep)) return aday;
        const p: Record<string, unknown> = { devir_sebebi: `${sebep}: ${ozet}`.slice(0, 400), updated_at: nowIso() };
        await bildir(admin, devirBildirimi(aday, sebep, ozet));
        await admin.from('satis_adaylari').update(p).eq('telefon', aday.telefon);
        return { ...aday, ...(p as Partial<Aday>) };
    }
    const son = aday.devir_bildirildi_at ? Date.parse(aday.devir_bildirildi_at) : 0;
    const patch: Record<string, unknown> = { devir_sebebi: `${sebep}: ${ozet}`.slice(0, 400), updated_at: nowIso() };
    if (Date.now() - son > DEVIR_ARALIK_MS) {
        await bildir(admin, devirBildirimi(aday, sebep, ozet));
        patch.devir_bildirildi_at = nowIso();
    }
    // Yalnız erken aşamadaysa "devredildi"; görüşme/deneme/kayıp gibi aşama korunur.
    if (['yeni', 'bilgi_tamam', ''].includes(String(aday.durum ?? ''))) patch.durum = 'devredildi';
    await admin.from('satis_adaylari').update(patch).eq('telefon', aday.telefon);
    return { ...aday, ...(patch as Partial<Aday>) };
}

// ── Kurulum (GET ?s=…) ──────────────────────────────────────────────────────
// Tarayıcıda açılınca:
//   1. `luera_satis` instance'ı yoksa açar (yalnız BU ad; başka instance'a
//      dokunmaz, Evolution'ı yeniden başlatmaz),
//   2. webhook'unu bu fonksiyona yazar (yalnız MESSAGES_UPSERT),
//   3. bağlı değilse QR'ı RESİM olarak döner (sayfayı yenile = yeni QR),
//      bağlıysa "Bağlı" yazar.
async function kurulum(admin: Admin, a: Ayarlar, secret: string): Promise<Response> {
    const headers = { 'Content-Type': 'application/json', apikey: a.evoKey };
    const metin = (t: string, status = 200) =>
        new Response(t, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const durum = async (): Promise<string> => {
        try {
            const r = await fetch(`${a.evoUrl}/instance/connectionState/${a.instance}`, { headers, signal: AbortSignal.timeout(10_000) });
            if (r.status === 404) return 'yok';
            const j = await r.json().catch(() => null);
            return j?.instance?.state || (r.ok ? 'close' : 'yok');
        } catch { return 'hata'; }
    };

    let st = await durum();
    if (st === 'yok') {
        const r = await fetch(`${a.evoUrl}/instance/create`, {
            method: 'POST', headers, signal: AbortSignal.timeout(15_000),
            body: JSON.stringify({
                instanceName: a.instance, qrcode: true, integration: 'WHATSAPP-BAILEYS',
                groupsIgnore: true, alwaysOnline: false, readMessages: false, readStatus: false, syncFullHistory: false,
            }),
        }).catch(() => null);
        if (!r?.ok) return metin(`Instance açılamadı (HTTP ${r?.status ?? '-'}). Evolution çalışıyor mu?`, 502);
        await sleep(1500);
        st = await durum();
    }

    const fnBase = (await getSecret(admin, 'FUNCTIONS_BASE_URL'))
        || `${(Deno.env.get('SUPABASE_PUBLIC_URL') || Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '')}/functions/v1`;
    const hook = { enabled: true, url: `${fnBase.replace(/\/$/, '')}/luera-satis?s=${secret}`, webhookByEvents: false, base64: false, events: ['MESSAGES_UPSERT'] };
    const wh = await fetch(`${a.evoUrl}/webhook/set/${a.instance}`, {
        method: 'POST', headers, body: JSON.stringify({ webhook: hook, ...hook }), signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const whNot = wh?.ok ? 'webhook kayıtlı' : `webhook KAYDEDİLEMEDİ (HTTP ${wh?.status ?? '-'})`;

    if (st === 'open') return metin(`Bağlı ✅  (instance: ${a.instance} · ${whNot})`);

    try {
        const r = await fetch(`${a.evoUrl}/instance/connect/${a.instance}`, { headers, signal: AbortSignal.timeout(10_000) });
        const j = await r.json().catch(() => null);
        const raw = String(j?.base64 ?? j?.qrcode?.base64 ?? '');
        const b64 = raw.replace(/^data:image\/png;base64,/, '');
        if (!b64) return metin(`QR alınamadı, sayfayı yenileyin. (durum: ${st} · ${whNot})`, 502);
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        return new Response(bytes, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
    } catch {
        return metin(`QR alınamadı, sayfayı yenileyin. (durum: ${st} · ${whNot})`, 502);
    }
}

// ── Bekçi (her takip turunda, 10 dk'da bir) ─────────────────────────────────
// 2026-12-03 NUR: mesaj Evolution'a geldi ama bota hiç işlenmedi, 3 saat
// kimse fark etmedi. Bekçi iki şeye bakar:
//   1. Evolution'ın son mesajlarında olup bizde HİÇ olmayan gelen mesaj
//      (webhook kopması, fonksiyon çökmesi…) → webhook'tan gelmiş gibi işler.
//   2. Bizde kayıtlı ama 3 dk'dır işlenmemiş mesaj (tur yarıda kaldı) →
//      yeniden işler.
async function bekciTuru(admin: Admin, a: Ayarlar): Promise<Record<string, number>> {
    // deno-lint-ignore no-explicit-any
    let kayitlar: any[] = [];
    try {
        const res = await fetch(`${a.evoUrl}/chat/findMessages/${a.instance}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: a.evoKey },
            // Evolution tarih süzgecini dikkate almıyor; en yeniler önce gelir.
            body: JSON.stringify({ where: {}, page: 1, offset: 50 }),
            signal: AbortSignal.timeout(15_000),
        });
        const j = res.ok ? await res.json().catch(() => null) : null;
        kayitlar = Array.isArray(j?.messages?.records) ? j.messages.records : Array.isArray(j) ? j : [];
        if (!res.ok) await olay(admin, 'bekci', null, `Evolution okunamadı (HTTP ${res.status})`);
    } catch (e) {
        await olay(admin, 'bekci', null, `Evolution okunamadı (${String((e as Error)?.message ?? e)})`);
    }

    let yakalanan = 0;
    const ids = kayitlar.map((r) => String(r?.key?.id ?? '')).filter(Boolean);
    if (ids.length) {
        const { data: bizde } = await admin.from('satis_mesajlar').select('provider_msg_id').in('provider_msg_id', ids);
        const kayitli = new Set((bizde ?? []).map((x: { provider_msg_id: string }) => x.provider_msg_id));
        for (const r of kacanMesajlar(kayitlar, kayitli)) {
            const sonuc = await gelenMesaj(admin, a, r);
            if (sonuc.ok !== true || !sonuc.telefon) continue;
            yakalanan++;
            const gecikmeDk = Math.max(1, Math.round((Date.now() - Number(r.messageTimestamp) * 1000) / 60_000));
            await olay(admin, 'bekci', String(sonuc.telefon), `kaçan mesaj yakalandı (${gecikmeDk} dk): ${String(sonuc.metin ?? '')}`);
            await bildir(admin, bekciBildirimi({ ad: r.pushName ?? null, telefon: String(sonuc.telefon), metin: String(sonuc.metin ?? ''), gecikmeDk }));
        }
    }

    // Kayıtlı ama işlenmemiş (yarıda kalan tur).
    const simdi = Date.now();
    const { data: takili } = await admin.from('satis_mesajlar').select('telefon')
        .eq('yon', 'in').is('islendi_at', null)
        .lte('created_at', new Date(simdi - 3 * 60_000).toISOString())
        .gte('created_at', new Date(simdi - 60 * 60_000).toISOString())
        .limit(50);
    const kisiler = [...new Set((takili ?? []).map((x: { telefon: string }) => x.telefon))];
    for (const t of kisiler) {
        await olay(admin, 'takili', t, 'işlenmemiş mesaj yeniden işleniyor');
        const is = isle(admin, a, t).catch((e) => aksaklik(admin, { sebep: 'isle', telefon: t, ayrinti: String(e?.message ?? e) }));
        // deno-lint-ignore no-explicit-any
        const rt = (globalThis as any).EdgeRuntime;
        if (rt?.waitUntil) rt.waitUntil(is);
        else await is;
    }
    return { bekci: yakalanan, takili: kisiler.length };
}

// ── Güvenlik ağı (2026-12-11) · kurallar satis.ts/cevapDurumu ─────────────
// 11 Aralık'ta bir aday saatlerce cevapsız kaldı. Her kişinin son gelen
// mesajına 2 dk içinde cevap gitmediyse Furkan'a acil bildirim, mesaj başına bir.
// Furkan devraldıysa (sessiz) ya da hata zaten bildirildiyse tekrar etmez.

async function cevapsizTuru(admin: Admin): Promise<Record<string, number>> {
    const simdi = Date.now();
    const { data: gelenler } = await admin.from('satis_mesajlar').select('id, telefon, metin, created_at')
        .eq('yon', 'in').not('telefon', 'like', 'arsiv-%')
        .lte('created_at', new Date(simdi - CEVAPSIZ_ESIK_MS).toISOString())
        .gte('created_at', new Date(simdi - CEVAPSIZ_PENCERE_MS).toISOString())
        .order('id', { ascending: false }).limit(100);
    const sonGelen = new Map<string, { id: number; telefon: string; metin: string; created_at: string }>();
    for (const m of gelenler ?? []) if (!sonGelen.has(m.telefon)) sonGelen.set(m.telefon, m);

    let uyari = 0;
    for (const m of sonGelen.values()) {
        const { data: sonrakiler } = await admin.from('satis_mesajlar').select('yon, metin')
            .eq('telefon', m.telefon).gt('id', m.id).in('yon', ['out', 'furkan']);
        const durum = cevapDurumu(sonrakiler ?? []);
        if (durum === 'cevaplandi') continue;
        const { data: aday } = await admin.from('satis_adaylari').select('ad, whatsapp_adi, kaynak, sessiz_bitis').eq('telefon', m.telefon).maybeSingle();
        if (aday?.sessiz_bitis && Date.parse(aday.sessiz_bitis) > simdi) continue;
        const { count } = await admin.from('satis_olaylar').select('id', { count: 'exact', head: true })
            .eq('telefon', m.telefon).in('tur', ['cevapsiz', 'isle', 'gonderim', 'kayit']).gte('created_at', m.created_at);
        if ((count ?? 0) > 0) continue;
        await olay(admin, 'cevapsiz', m.telefon, `#${m.id} ${durum}: ${String(m.metin ?? '').slice(0, 200)}`);
        await bildir(admin, cevapsizBildirimi({
            ad: aday?.ad || aday?.whatsapp_adi || null, telefon: m.telefon, kaynak: aday?.kaynak ?? null,
            metin: m.metin ?? '', zaman: m.created_at, durum,
        }));
        uyari++;
    }
    return { cevapsiz: uyari };
}

// ── Hat nöbeti (2026-12-11) · kurallar satis.ts/hatKarari ──────────────────

async function hatDurumu(a: Ayarlar): Promise<string> {
    try {
        const res = await fetch(`${a.evoUrl}/instance/connectionState/${a.instance}`, {
            headers: { apikey: a.evoKey }, signal: AbortSignal.timeout(10_000),
        });
        const j = res.ok ? await res.json().catch(() => null) : null;
        return String(j?.instance?.state ?? j?.state ?? '');
    } catch {
        return '';
    }
}

async function sonZaman(q: PromiseLike<{ data: { created_at: string } | null }>): Promise<number | null> {
    const { data } = await q;
    return data?.created_at ? Date.parse(data.created_at) : null;
}

async function hatNobeti(admin: Admin, a: Ayarlar): Promise<Record<string, unknown>> {
    const durum = await hatDurumu(a);
    const [sonGelen, sonHareket, sonYenileme] = await Promise.all([
        sonZaman(admin.from('satis_mesajlar').select('created_at').eq('yon', 'in').order('id', { ascending: false }).limit(1).maybeSingle()),
        sonZaman(admin.from('satis_mesajlar').select('created_at').order('id', { ascending: false }).limit(1).maybeSingle()),
        sonZaman(admin.from('satis_olaylar').select('created_at').eq('tur', 'hat_yenile').order('id', { ascending: false }).limit(1).maybeSingle()),
    ]);
    const karar = hatKarari({ durum, simdi: Date.now(), sonGelen, sonHareket, sonYenileme });
    if (!karar.yenile) return { hat: durum || 'okunamadı' };

    try {
        await fetch(`${a.evoUrl}/instance/restart/${a.instance}`, {
            method: 'POST', headers: { apikey: a.evoKey }, signal: AbortSignal.timeout(20_000),
        });
    } catch (e) {
        console.error('luera-satis hat yenileme', e);
    }
    await new Promise((r) => setTimeout(r, 10_000));
    const yeni = await hatDurumu(a);
    await olay(admin, 'hat_yenile', null, `${karar.sebep}: ${durum || 'okunamadı'} → ${yeni || 'okunamadı'}`);

    if (yeni !== 'open') {
        const sonUyari = await sonZaman(admin.from('satis_olaylar').select('created_at').eq('tur', 'hat_uyari').order('id', { ascending: false }).limit(1).maybeSingle());
        if (sonUyari === null || Date.now() - sonUyari >= HAT_UYARI_ARASI_MS) {
            await olay(admin, 'hat_uyari', null, `hat bağlanmadı: ${yeni || 'okunamadı'}`);
            await bildir(admin, hatBildirimi(yeni));
        }
    }
    return { hat: yeni || 'okunamadı', hat_yenilendi: karar.sebep };
}

// ── Takip turu (POST ?s=… {"islem":"takip"}) ────────────────────────────────
// Kullanıcı kararı 2026-12-03: botun sorusuna cevap vermeyen kişiye, son
// mesajından 16–23,5 saat sonra (WhatsApp 24 saat penceresi), gündüz
// 10:00–19:00, derdine dayalı TEK mesaj. Sabah susana (pencere geceye düşer)
// aynı gün, en erken 4 saat sonra. Kurallar satis.ts/takipUygunMu.
async function takipTuru(admin: Admin, a: Ayarlar): Promise<Record<string, number>> {
    const simdi = Date.now();
    const { data: adaylar } = await admin.from('satis_adaylari').select('*')
        .is('takip_at', null).is('aranma_zamani', null)
        .gte('son_mesaj_at', new Date(simdi - TAKIP_EN_GEC_MS).toISOString())
        .lte('son_mesaj_at', new Date(simdi - TAKIP_AYNI_GUN_MS).toISOString())
        .limit(50);
    let gonderilen = 0;
    let atlanan = 0;
    for (const aday of (adaylar ?? []) as (Aday & { gecmis_json: string; sessiz_bitis: string | null })[]) {
        const son = async (yon: string): Promise<number | null> => {
            const { data } = await admin.from('satis_mesajlar').select('created_at')
                .eq('telefon', aday.telefon).eq('yon', yon).order('id', { ascending: false }).limit(1).maybeSingle();
            return data?.created_at ? Date.parse(data.created_at) : null;
        };
        const { count: furkan } = await admin.from('satis_mesajlar').select('id', { count: 'exact', head: true })
            .eq('telefon', aday.telefon).eq('yon', 'furkan');
        const uygun = takipUygunMu({
            aday, sonGelen: await son('in'), sonGiden: await son('out'), furkanYazdi: (furkan ?? 0) > 0, simdi,
        });
        if (!uygun) { atlanan++; continue; }
        // Önce damga: iki zamanlayıcı aynı anda koşsa da tek mesaj gitsin.
        const { data: kilit } = await admin.from('satis_adaylari').update({ takip_at: nowIso() })
            .eq('telefon', aday.telefon).is('takip_at', null).select('telefon');
        if (!kilit || kilit.length === 0) continue;
        const { data: sonBot } = await admin.from('satis_mesajlar').select('metin')
            .eq('telefon', aday.telefon).eq('yon', 'out').order('id', { ascending: false }).limit(1).maybeSingle();
        const metin = takipMesaji(aday, sonBot?.metin ?? '');
        if (!(await gonder(admin, a, aday.telefon, metin))) await olay(admin, 'gonderim', aday.telefon, 'takip mesajı gitmedi');
        let gecmis: Tur[] = [];
        try { gecmis = JSON.parse(aday.gecmis_json || '[]'); } catch { gecmis = []; }
        gecmis.push({ role: 'assistant', content: metin });
        await admin.from('satis_adaylari').update({ gecmis_json: JSON.stringify(gecmisiDuzenle(gecmis, 40)), updated_at: nowIso() })
            .eq('telefon', aday.telefon);
        await admin.from('satis_turlar').insert({ telefon: aday.telefon, hata: 'takip' });
        gonderilen++;
    }
    return { takip: gonderilen, atlanan };
}

/**
 * Deneme açılırken salon adı çoğu zaman bilinmez (bot sormaz). Kişi kurulumda yazınca
 * adaya işlenir ve Furkan'a bir kez bildirilir; ad dolduğu için tekrar etmez (2026-12-27).
 */
async function salonAdiTuru(admin: Admin): Promise<Record<string, number>> {
    const { data: adaylar } = await admin.from('satis_adaylari').select('*')
        .is('salon_adi', null).gte('hesap_acildi_at', new Date(Date.now() - 8 * 86400_000).toISOString()).limit(100);
    let bulunan = 0;
    for (const aday of (adaylar ?? []) as Aday[]) {
        if (!aday.hesap_user_id || await testHesabiMi(admin, aday.hesap_user_id)) continue;
        const ad = await kurulumdakiSalonAdi(admin, aday.hesap_user_id);
        if (!ad) continue;
        const { data: yazildi } = await admin.from('satis_adaylari').update({ salon_adi: ad })
            .eq('telefon', aday.telefon).is('salon_adi', null).select('telefon');
        if (!yazildi?.length) continue;
        await bildir(admin, salonAdiBildirimi({ ...aday, salon_adi: ad }));
        bulunan++;
    }
    return { salon_adi: bulunan };
}

/**
 * Botun açtığı kartsız denemenin son 24 saati (gündüz 10:00–19:00): kişiye bir kez
 * paketine uyan ödeme bağlantısı gider (2026-12-25). Damga satis_olaylar'da.
 */
async function denemeBitisTuru(admin: Admin, a: Ayarlar): Promise<Record<string, number>> {
    const simdi = Date.now();
    const saat = istanbulSaatKac(new Date(simdi));
    if (saat < 10 || saat >= 19) return { deneme_bitis: 0 };
    const { data: adaylar } = await admin.from('satis_adaylari').select('*')
        .gte('hesap_acildi_at', new Date(simdi - 10 * 86400_000).toISOString()).limit(100);
    let gonderilen = 0;
    for (const aday of (adaylar ?? []) as (Aday & { gecmis_json: string; sessiz_bitis: string | null })[]) {
        if (!aday.hesap_user_id || !hesapVerilirMi(aday)) continue;
        if (aday.sessiz_bitis && Date.parse(aday.sessiz_bitis) > simdi) continue;
        const bitis = await denemeBitisi(admin, aday.hesap_user_id);
        if (!bitis || bitis <= simdi || bitis - simdi > DENEME_BITIS_MS) continue;
        const { count, error } = await admin.from('satis_olaylar').select('id', { count: 'exact', head: true })
            .eq('telefon', aday.telefon).eq('tur', 'deneme_bitis');
        if (error || (count ?? 0) > 0) continue;
        // Damga gönderimden ÖNCE; yazılamazsa her turda yeniden gitmesin diye gönderilmez.
        const { error: damgaHata } = await admin.from('satis_olaylar').insert({ tur: 'deneme_bitis', telefon: aday.telefon, ayrinti: uyanPaket(aday) ?? 'paket belli değil' });
        if (damgaHata) continue;
        const metin = denemeBitisMetni(aday, bitis, simdi);
        if (!(await gonder(admin, a, aday.telefon, metin))) {
            await aksaklik(admin, { sebep: 'gonderim', telefon: aday.telefon, ayrinti: 'deneme bitiş mesajı' });
            continue;
        }
        await bildir(admin, testBasligi(denemeBitisBildirimi(aday), await testHesabiMi(admin, aday.hesap_user_id)));
        let gecmis: Tur[] = [];
        try { gecmis = JSON.parse(aday.gecmis_json || '[]'); } catch { gecmis = []; }
        gecmis.push({ role: 'assistant', content: odemeGizle(metin) });
        await admin.from('satis_adaylari').update({ gecmis_json: JSON.stringify(gecmisiDuzenle(gecmis, 40)), updated_at: nowIso() })
            .eq('telefon', aday.telefon);
        gonderilen++;
    }
    return { deneme_bitis: gonderilen };
}

// ── Model döngüsü (gerçek tur + deneme aynı yolu kullanır) ──────────────────
interface DonguSonucu {
    finalText: string;
    error: string | null;
    calls: number;
    usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
    /** Çağrılan araçlar ve girdileri (deneme çıktısı için). */
    araclar: { ad: string; girdi: Record<string, unknown> }[];
}

async function modelDongusu(o: {
    client: Anthropic;
    model: string;
    effort: string;
    system: unknown[];
    // deno-lint-ignore no-explicit-any
    messages: any[];
    deadline: number;
    aracFn: (ad: string, girdi: Record<string, unknown>) => Promise<unknown>;
    /** Cevap yeniden yazılmalıysa modele gidecek not (en çok bir kez). */
    duzelt?: (metin: string) => string | null;
    /** Verilmezse ARACLAR. */
    araclar?: readonly unknown[];
}): Promise<DonguSonucu> {
    const { client, model, effort, system, messages, deadline } = o;
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const araclar: DonguSonucu['araclar'] = [];
    let calls = 0;
    let finalText = '';
    let error: string | null = null;
    let duzeltildi = false;
    /** Araç çağrısıyla aynı adımda yazılan metinler (asıl cevap çoğu zaman burada). */
    let oncekiMetin: string[] = [];
    try {
        while (calls < MAX_CALLS) {
            const remaining = deadline - Date.now();
            if (remaining < 4000) { error = 'deadline'; break; }
            const resp: AnyMsg = await client.beta.messages.create({
                model,
                max_tokens: MAX_TOKENS,
                betas: ['thinking-binding-controls-2026-08-01'],
                thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
                output_config: { effort },
                system,
                tools: o.araclar ?? ARACLAR,
                messages,
            } as never, { timeout: remaining });
            calls++;
            usage.input += resp.usage?.input_tokens ?? 0;
            usage.output += resp.usage?.output_tokens ?? 0;
            usage.cacheRead += resp.usage?.cache_read_input_tokens ?? 0;
            usage.cacheWrite += resp.usage?.cache_creation_input_tokens ?? 0;
            messages.push({
                role: 'assistant',
                content: (resp.content as AnyMsg[]).filter((b) => !(b.type === 'text' && !String(b.text ?? '').trim())),
            });

            if (resp.stop_reason === 'tool_use') {
                oncekiMetin.push(...(resp.content as AnyMsg[]).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')));
                const results: unknown[] = [];
                for (const block of resp.content as AnyMsg[]) {
                    if (block.type !== 'tool_use') continue;
                    const girdi = (block.input ?? {}) as Record<string, unknown>;
                    araclar.push({ ad: String(block.name), girdi });
                    let out: unknown;
                    try {
                        out = await o.aracFn(String(block.name), girdi);
                    } catch (e) {
                        console.error('luera-satis araç', block.name, e);
                        out = { ok: false };
                    }
                    results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out) });
                }
                messages.push({ role: 'user', content: results });
                continue;
            }
            if (resp.stop_reason === 'pause_turn') continue;
            if (resp.stop_reason === 'refusal') { error = 'refusal'; break; }
            finalText = turMetni([
                ...oncekiMetin,
                ...(resp.content as AnyMsg[]).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')),
            ]);
            // Emniyet: "Mesajınızı aldım" / "Kaydı güncelledim" gibi boş cevap
            // gönderilmez; model bir kez düzgün cevap yazmaya zorlanır.
            const not = bosCevapMi(finalText) ? BOS_CEVAP_NOTU : o.duzelt?.(finalText);
            if (not && !duzeltildi && calls < MAX_CALLS && deadline - Date.now() > 8000) {
                duzeltildi = true;
                messages.push({ role: 'user', content: not });
                finalText = '';
                oncekiMetin = [];
                continue;
            }
            break;
        }
        if (calls >= MAX_CALLS && !finalText && !error) error = 'max_calls';
    } catch (e) {
        const status = e instanceof Anthropic.APIError ? (e as { status?: number }).status : undefined;
        const credit = status === 400 && /credit balance/i.test(String((e as Error)?.message ?? ''));
        error = e instanceof Anthropic.APIError ? (credit ? 'api_credit' : `api_${status ?? 'error'}`) : 'exception';
        console.error('luera-satis model', e);
    }
    return { finalText, error, calls, usage, araclar };
}

// ── Deneme (POST ?s=… {"islem":"deneme"}) ───────────────────────────────────
// _shared/satis/denemeler.ts senaryolarını gerçek kurallar + bilgi bankasıyla
// modele oynatır. Araçlar sahte (veritabanına yazmaz), mesaj gönderilmez.
async function denemeTuru(admin: Admin): Promise<unknown> {
    const apiKey = (await getSecret(admin, 'SATIS_ANTHROPIC_API_KEY')) || (await getSecret(admin, 'ANTHROPIC_API_KEY'));
    if (!apiKey) return { hata: 'anahtar yok' };
    const model = (await getSecret(admin, 'SATIS_MODEL')) || DEFAULT_MODEL;
    const effort = (await getSecret(admin, 'SATIS_EFFORT')) || DEFAULT_EFFORT;
    const client = new Anthropic({ apiKey, maxRetries: 1 });
    const t0 = Date.now();
    const sonuclar = await Promise.all(SENARYOLAR.map(async (sen) => {
        // Canlıdaki gibi: sorulmuş sorular geçmişten, ilk cevap bayrağı.
        const botMesajlari = sen.gecmis.filter((t) => t.role === 'assistant').map((t) => t.content);
        const senAday: Aday = { ...sen.aday, sorulanlar: sorulanlariBirlestir(sen.aday.sorulanlar, botMesajlari) };
        const ilkCevap = botMesajlari.length === 0;
        let yeniEposta: string | null = null;
        let yeniSalon: string | null = null;
        const system = [
            { type: 'text', text: KURALLAR },
            { type: 'text', text: BILGI, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: `# Bu kişi\n${bilinenlerMetni(senAday, istanbulSaati(), sen.karsilama ?? null, ilkCevap)}` },
        ];
        const messages = [
            ...gecmisiDuzenle([...sen.gecmis, { role: 'user', content: sen.gelen }], 30).map((t) => ({ role: t.role, content: t.content })),
        ];
        const r = await modelDongusu({
            client, model, effort, system, messages, deadline: t0 + 55_000,
            aracFn: async (_ad: string, girdi: Record<string, unknown>) => {
                if (girdi?.eposta && !senAday.eposta) yeniEposta = String(girdi.eposta);
                if (girdi?.salon_adi) yeniSalon = String(girdi.salon_adi);
                return { ok: true, eksik: [], not: ARAC_SONRASI_NOT };
            },
        });
        // Canlıdaki emniyetler: kapanış tekrarı, soru tekrarı, K1/K2, e-posta cevabı.
        const ham = sanitizeForWhatsApp(r.finalText);
        const sonBot = [...sen.gecmis].reverse().find((t) => t.role === 'assistant')?.content;
        let cevap = kapanisTekrariniAt(ham, sonBot);
        const eposta = senAday.eposta ?? yeniEposta;
        cevap = soruTekrariniAt(cevap, senAday.sorulanlar, Boolean(eposta && (senAday.salon_adi ?? yeniSalon)));
        if (ilkCevap && K_KODLARI.has(kodKoku(senAday.kaynak))) cevap = reklamKoduAt(cevap);
        if (yeniEposta) cevap = epostaCevabiniTamamla(cevap);
        cevap = kimlikDuzelt(cevap, { ilk: ilkCevap, reklamdan: Boolean(senAday.kaynak || sen.karsilama), kimlikSoruldu: kimlikSorusuMu(sen.gelen) });
        return {
            ad: sen.ad, aciklama: sen.aciklama, gelen: sen.gelen,
            ...denetle(sen, cevap),
            cevap, kapanis_atildi: cevap !== ham, araclar: r.araclar, hata: r.error, maliyet_usd: costUsd(model, r.usage),
        };
    }));
    return {
        model, sure_ms: Date.now() - t0,
        gecen: sonuclar.filter((x) => x.gecti).length, toplam: sonuclar.length,
        maliyet_usd: Math.round(sonuclar.reduce((t, x) => t + x.maliyet_usd, 0) * 1e5) / 1e5,
        sonuclar,
    };
}
