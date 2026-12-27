/**
 * Satış botu · deneme hesabını kendiliğinden açma (göç 154).
 * Saf parçalar + gerçek index.ts'in sahte Evolution / Supabase / Claude ile
 * uçtan uca koşusu (ağa çıkmaz, para harcamaz).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { BILGI, DENEME_CEVABI, KURALLAR } from '../supabase/functions/_shared/satis/bilgi.ts';
import { bosCevapMi, denemeMetniMi } from '../supabase/functions/_shared/satis/satis.ts';
import * as H from '../supabase/functions/_shared/satis/hesap.ts';
import { eskiDefterKoku } from './yardimci/eski-defter-akisi.mjs';

const kok = new URL('../', import.meta.url);
const oku = (p) => readFileSync(new URL(p, kok), 'utf8');
const JETON = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const TEL = '905550000001';

test('anahtar: boş kapalı, "acik" herkese, liste yalnız o numaralara', () => {
    for (const v of [null, undefined, '', ' ', 'kapali', 'hayır', '1']) assert.equal(H.otomatikMi(v, TEL), false, String(v));
    assert.equal(H.otomatikMi('acik', TEL), true);
    assert.equal(H.otomatikMi('905559999999, 905550000001', TEL), true);
    assert.equal(H.otomatikMi('905559999999', TEL), false);
});

test('e-posta: Türkçe harf ve bozuk adres geçmez', () => {
    for (const e of ['nisa@gmail.com', 'a.b+c@alan-adi.com.tr', 'x_1@y.co']) assert.equal(H.epostaUygunMu(e), true, e);
    for (const e of ['nisandır@gmail.com', 'a..b@c.com', '.a@b.com', 'a.@b.com', 'a@b', 'a@-b.com', 'a@b..com', '', null]) assert.equal(H.epostaUygunMu(e), false, String(e));
    assert.equal(H.epostaBul('mailim NISA@Gmail.com, teşekkürler'), 'nisa@gmail.com');
    assert.equal(H.epostaBul('info@lueratech.com sizin mi'), null);
    assert.equal(H.epostaBul('yok'), null);
});

test('teyit cevabı: yalnız yalın evet / hayır; gerisi modele', () => {
    for (const s of ['evet', 'Evet.', 'EVET', 'evet doğru', 'Doğru teşekkürler', 'aynen', 'tamam', '👍', '👍🏻', 'Evet 👍']) assert.equal(H.teyitCevabi(s), 'evet', s);
    for (const s of ['hayır', 'Yanlış', 'doğru değil', 'pardon yanlış yazmışım']) assert.equal(H.teyitCevabi(s), 'hayir', s);
    for (const s of ['evet ama fiyat ne kadar?', 'hayır teşekkürler istemiyorum', 'yok kalsın', 'evet nisa@x.com', '[sesli mesaj]', '', '😂', 'teşekkürler', 'evet istemiyorum']) assert.equal(H.teyitCevabi(s), 'belirsiz', s);
});

test('bağlantı gizlenir: adres, protokolsüz, metin içinde', () => {
    const u = `https://timeflow.lueratech.com/baglanti#t=${JETON}&git=panel`;
    for (const m of [u, `Bakın: ${u}\n\nson`, u.replace('https://', '')]) {
        assert.ok(!H.baglantiGizle(m).includes(JETON), m);
        assert.ok(H.baglantiGizle(m).includes(H.BAGLANTI_YERI));
    }
    assert.ok(H.baglantiGizle(`Bakın: ${u}\n\nson`).endsWith('\n\nson'));
    assert.equal(H.baglantiGizle('https://timeflow.lueratech.com/satin-al?plan=pro'), 'https://timeflow.lueratech.com/satin-al?plan=pro');
});

test('talimat: her eski cümle yerinde duruyor, değişince elle açılış kalmıyor', () => {
    const tum = KURALLAR + BILGI;
    for (const [eski] of H.DEGISIMLER) assert.ok(tum.includes(eski), eski.slice(0, 80));
    const yeni = H.otomatikMetin(KURALLAR) + H.otomatikMetin(BILGI);
    assert.doesNotMatch(yeni, /Furkan Bey (?:hesab|kişinin e-posta)|Hesabınızı Furkan Bey|kısa süre içinde buradan gönderiyoruz/);
    assert.match(yeni, /hesap_ac çağır/);
    // Telefon görüşmesi önerilmez; yalnız "GÖRÜŞME İSTEYEN" akışı (kişi isterse) kalır.
    assert.doesNotMatch(yeni, /Furkan Bey telefonda|telefonda birlikte (?:kurar|yapar|yapıyor|kuruyor)/);
    assert.match(yeni, /telefonla aramayı sen ÖNERMEZSİN/);
    assert.match(yeni, /GÖRÜŞME İSTEYEN \(yalnız kişi KENDİSİ/);
    assert.ok(yeni.includes(H.DENEME_CEVABI_OTO));
    assert.notEqual(H.DENEME_CEVABI_OTO, DENEME_CEVABI);
    assert.equal(denemeMetniMi(H.DENEME_CEVABI_OTO), true);
    for (const s of ['E-posta adresinizi not ettim.', 'Hesabınız için gereken her şey hazır.']) assert.equal(bosCevapMi(s), false, s);
});

test('metinler: kısa, emojisiz, bağlantı kendi satırında', () => {
    const m = H.acildiMetni('https://x/baglanti#t=1&git=panel');
    assert.match(m, /\nhttps:\/\/x\/baglanti#t=1&git=panel\n/);
    assert.equal(m, 'Hesabınız hazır, 7 günlük ücretsiz denemeniz başladı.\n\n*Giriş bağlantınız:*\nhttps://x/baglanti#t=1&git=panel\n\n24 saat geçerli, tek kullanımlık.\n\nTakılırsanız buraya yazın, yardımcı oluruz.');
    assert.match(H.DENEME_CEVABI_OTO, /\n✓ Kurulum ve ilk 300 müşterinizin aktarımı bizden\n/);
    for (const x of [m, H.IPHONE_METNI, H.teyitMetni('a@b.co'), H.hataliMetni('a@b.co'), H.yenilendiMetni('u'), H.GIRMIS_METNI, H.DENEME_CEVABI_OTO, H.DUZELT_METNI]) {
        assert.doesNotMatch(x, /[\u{1F300}-\u{1FAFF}]/u);
        assert.ok(x.length < 700, String(x.length));
    }
});

test('aktarım sözü iki kipte de ilk 300 müşteriyle sınırlı', () => {
    for (const x of [KURALLAR, BILGI, H.otomatikMetin(KURALLAR), H.otomatikMetin(BILGI), H.DENEME_CEVABI_OTO]) {
        assert.doesNotMatch(x, /müşteri liste\S*( \S+)? aktarım/);
    }
    assert.match(BILGI, /ilk 300 müşterinin aktarımı bizden/);
    assert.match(H.DENEME_CEVABI_OTO, /ilk 300 müşterinizin aktarımı bizden/);
});

// ── Sahte sunucu ────────────────────────────────────────────────────────────

/** İstenen kadar PostgREST: eq/is/gte/lte/gt/in/or, select/insert/update/upsert, count. */
function sahteSunucu({ kullanicilar = [], sirlar = {}, hataVer = {} } = {}) {
    const t = { satis_adaylari: [], satis_mesajlar: [], satis_turlar: [], satis_olaylar: [], satis_test_hesaplari: [], organizations: [], settings: [], org_entitlement: [],
        app_secrets: Object.entries({ SATIS_WEBHOOK_SECRET: 'sir', EVOLUTION_API_URL: 'https://evo.test', EVOLUTION_API_KEY: 'k', SATIS_NTFY_TOPIC: 'konu', SATIS_ANTHROPIC_API_KEY: 'a', ...sirlar }).map(([key, value]) => ({ key, value })) };
    const varsayilan = { satis_adaylari: () => ({ eposta: null, eposta_teyit: null, hesap_damga: null, hesap_user_id: null, hesap_acildi_at: null, baglanti_sayisi: 0, sorulanlar: [], durum: 'yeni', gecmis_json: '[]', tur: 0, maliyet_usd: 0, sessiz_bitis: null, kilit_bitis: null, kaynak: null }), satis_mesajlar: () => ({ islendi_at: null, provider_msg_id: null }) };
    let sira = 1;
    const yeniSatir = (tablo, r) => { const s = { id: sira++, created_at: new Date().toISOString(), ...(varsayilan[tablo]?.() ?? {}), ...r }; t[tablo].push(s); return s; };
    const from = (tablo) => {
        const s = { kosul: [], is: 'select', yuk: null, sinir: Infinity, tek: false, azalan: false, sirala: null, say: false, bas: false };
        const calistir = () => {
            if (hataVer[`${tablo}.${s.is}`]) return { data: null, count: null, error: { message: 'bozuk' } };
            if (s.is === 'insert') { yeniSatir(tablo, s.yuk); return { data: null, error: null }; }
            if (s.is === 'upsert') { if (!t[tablo].some((r) => r.telefon === s.yuk.telefon)) yeniSatir(tablo, s.yuk); return { data: null, error: null }; }
            let l = t[tablo].filter((r) => s.kosul.every((k) => k(r)));
            if (s.is === 'update') for (const r of l) Object.assign(r, s.yuk);
            if (s.sirala) l = [...l].sort((a, b) => (a[s.sirala] > b[s.sirala] ? 1 : -1) * (s.azalan ? -1 : 1));
            const n = l.length;
            l = l.slice(0, s.sinir).map((r) => ({ ...r }));
            return { data: s.bas ? null : s.tek ? (l[0] ?? null) : l, count: s.say ? n : null, error: null };
        };
        const z = {
            select: (_k, o) => { if (o?.count) s.say = true; if (o?.head) s.bas = true; return z; },
            insert: (r) => { s.is = 'insert'; s.yuk = r; return z; }, update: (r) => { s.is = 'update'; s.yuk = r; return z; }, upsert: (r) => { s.is = 'upsert'; s.yuk = r; return z; },
            eq: (k, v) => { s.kosul.push((r) => r[k] === v); return z; }, is: (k, v) => { s.kosul.push((r) => (r[k] ?? null) === v); return z; },
            gte: (k, v) => { s.kosul.push((r) => r[k] != null && r[k] >= v); return z; }, lte: (k, v) => { s.kosul.push((r) => r[k] != null && r[k] <= v); return z; },
            gt: (k, v) => { s.kosul.push((r) => r[k] > v); return z; }, in: (k, v) => { s.kosul.push((r) => v.includes(r[k])); return z; },
            or: () => z, not: () => z, order: (k, o) => { s.sirala = k; s.azalan = o?.ascending === false; return z; }, limit: (n) => { s.sinir = n; return z; },
            maybeSingle: () => { s.tek = true; return z; }, then: (ok, no) => Promise.resolve().then(calistir).then(ok, no),
        };
        return z;
    };
    const cagri = { createUser: [], generateLink: [] };
    const admin = {
        from, cagri, t, kullanicilar,
        rpc: async (ad, { p_email }) => { assert.equal(ad, 'checkout_claim_user'); return hataVer.rpc ? { data: null, error: { message: 'x' } } : { data: kullanicilar.find((u) => u.email === p_email)?.id ?? null, error: null }; },
        auth: { admin: {
            createUser: async (o) => {
                cagri.createUser.push(o);
                if (hataVer.createUser) return { data: null, error: { message: 'olmadı' } };
                const u = { id: `u${kullanicilar.length + 1}`, email: o.email, app_metadata: o.app_metadata, last_sign_in_at: null };
                kullanicilar.push(u);
                const org = yeniSatir('organizations', { owner_id: u.id, name: o.email });
                yeniSatir('settings', { organization_id: org.id, user_id: u.id, business_name: o.email });
                yeniSatir('org_entitlement', { organization_id: org.id, state: 'trial' });
                return { data: { user: u }, error: null };
            },
            getUserById: async (id) => { const u = kullanicilar.find((x) => x.id === id); return { data: { user: u ?? null }, error: u ? null : { message: 'yok' } }; },
            generateLink: async (o) => { cagri.generateLink.push(o); return hataVer.generateLink ? { data: null, error: { message: 'x' } } : { data: { properties: { hashed_token: JETON } }, error: null }; },
        } },
    };
    return admin;
}

const aday = (ek = {}) => ({ telefon: TEL, eposta: 'nisa@gmail.com', eposta_teyit: 'nisa@gmail.com', salon_adi: 'Lülü', durum: 'deneme', baglanti_sayisi: 0, ...ek });
async function ac(a, o = {}, sinir) {
    const s = sahteSunucu(o);
    await s.from('satis_adaylari').insert(a);
    return { s, r: await H.hesapAc(s, a, sinir), satir: () => s.t.satis_adaylari[0] };
}

test('hesapAc: açar, damgalar, salon adını yazar, bağlantıyı kaydetmez', async () => {
    const { s, r, satir } = await ac(aday());
    assert.equal(r.tur, 'acildi');
    assert.equal(r.denemeVar, true);
    assert.equal(r.baglanti, `https://timeflow.lueratech.com/baglanti#t=${JETON}&git=panel`);
    const [c] = s.cagri.createUser;
    assert.equal(c.email_confirm, true);
    assert.equal(c.user_metadata, undefined); // kurulum, kişi adıyla aynı işletme adını siler
    assert.equal(c.app_metadata.satis_hesap, satir().hesap_damga);
    assert.equal(satir().hesap_user_id, 'u1');
    assert.equal(satir().baglanti_sayisi, 1);
    assert.equal(s.t.organizations[0].name, 'Lülü');
    assert.equal(s.t.settings[0].business_name, 'Lülü');
    assert.ok(!JSON.stringify(s.t).includes(JETON));
});

test('hesapAc: kayıtlı e-postaya ASLA bağlantı verilmez', async () => {
    for (const meta of [{}, { satis_hesap: 'baskasinin-damgasi' }, { checkout_claim: 'x' }]) {
        const { s, r } = await ac(aday({ hesap_damga: 'benim' }), { kullanicilar: [{ id: 'eski', email: 'nisa@gmail.com', app_metadata: meta }] });
        assert.equal(r.tur, 'kayitli');
        assert.equal(s.cagri.generateLink.length + s.cagri.createUser.length, 0);
    }
});

test('hesapAc: yarıda kalan kendi hesabı tanınır, ikinci hesap açılmaz', async () => {
    const { s, r } = await ac(aday({ hesap_damga: 'benim' }), { kullanicilar: [{ id: 'u9', email: 'nisa@gmail.com', app_metadata: { satis_hesap: 'benim' }, last_sign_in_at: null }] });
    assert.equal(r.tur, 'acildi');
    assert.equal(s.cagri.createUser.length, 0);
});

test('hesapAc: teyitsiz / hatalı adres, sınır ve her sunucu hatası elle yola düşer', async () => {
    for (const a of [aday({ eposta_teyit: null }), aday({ eposta_teyit: 'baska@x.com' }), aday({ eposta: 'nisandır@gmail.com', eposta_teyit: 'nisandır@gmail.com' })]) {
        const { s, r } = await ac(a);
        assert.equal(r.tur, 'elle'); assert.equal(s.cagri.createUser.length, 0);
    }
    assert.match((await ac(aday(), {}, 0)).r.sebep, /sınırı doldu/);
    for (const h of ['rpc', 'createUser', 'generateLink', 'satis_adaylari.update', 'satis_adaylari.select']) assert.equal((await ac(aday(), { hataVer: { [h]: true } })).r.tur, 'elle', h);
});

test('yeni bağlantı: yalnız hiç girilmemiş, bu konuşmanın açtığı hesaba, sınırlı sayıda', async () => {
    const u = (ek) => ({ kullanicilar: [{ id: 'u1', email: 'nisa@gmail.com', app_metadata: { satis_hesap: 'benim' }, last_sign_in_at: null, ...ek }] });
    const a = aday({ hesap_user_id: 'u1', hesap_damga: 'benim', baglanti_sayisi: 1 });
    assert.equal((await ac(a, u())).r.tur, 'yenilendi');
    const girmis = await ac(a, u({ last_sign_in_at: '2026-12-24' }));
    assert.equal(girmis.r.tur, 'girmis');
    assert.equal(girmis.s.cagri.generateLink.length, 0);
    assert.equal((await ac({ ...a, baglanti_sayisi: H.BAGLANTI_SINIRI }, u())).r.tur, 'elle');
    assert.equal((await ac(a, u({ app_metadata: {} }))).r.tur, 'elle');
    assert.equal((await ac(a)).r.tur, 'elle');
});

// ── Uçtan uca: gerçek index.ts ──────────────────────────────────────────────

async function botKur(o = {}) {
    const s = sahteSunucu(o);
    const dizin = mkdtempSync(join(tmpdir(), 'satis-'));
    // o.eskiDefter: bot fotoğraf isteyen, şimdilik rafta duran akışla koşar.
    const taban = o.eskiDefter ? eskiDefterKoku : new URL('supabase/functions/_shared/', kok).href;
    const kaynak = stripTypeScriptTypes(oku('supabase/functions/luera-satis/index.ts'), { mode: 'transform' })
        .replace(/import Anthropic from 'npm:[^']+';/, 'const Anthropic = globalThis.__satis.Anthropic;')
        .replace(/import \{ createClient \} from '[^']+';/, 'const createClient = () => globalThis.__satis.admin;')
        .replace(/import \{ getSecret, lidToPhone[^}]*\} from '\.\.\/_shared\/wa\.ts';/, 'const { getSecret, lidToPhone } = globalThis.__satis;')
        .replaceAll("'../_shared/", `'${taban}`);
    const dosya = join(dizin, 'index.mjs');
    writeFileSync(dosya, kaynak);
    const giden = []; const govdeler = []; const bildirimler = []; const model = [];
    class Anthropic { static APIError = class extends Error {}; beta = { messages: { create: async (p) => { model.push(p); const f = o.model?.[model.length - 1]; if (!f) throw new Error('beklenmeyen model çağrısı'); return { usage: {}, ...f }; } } }; }
    let isleyici; const isler = [];
    const eski = { Deno: globalThis.Deno, fetch: globalThis.fetch, zaman: globalThis.setTimeout, EdgeRuntime: globalThis.EdgeRuntime, hata: console.error };
    globalThis.__satis = { admin: s, Anthropic, lidToPhone: async () => null, getSecret: async (_a, k) => s.t.app_secrets.find((r) => r.key === k)?.value ?? null };
    globalThis.Deno = { env: { get: () => 'x' }, serve: (f) => { isleyici = f; } };
    globalThis.EdgeRuntime = { waitUntil: (p) => isler.push(p) };
    globalThis.setTimeout = (f, _ms, ...r) => eski.zaman(f, 0, ...r);
    console.error = process.env.HATA ? eski.hata : () => {};
    globalThis.fetch = async (url, i) => {
        const g = i?.body ? JSON.parse(i.body) : {};
        if (String(url).includes('/message/sendText/')) { giden.push(g.text); govdeler.push(g); return Response.json({ key: { id: `OUT${giden.length}` } }); }
        if (String(url).startsWith('https://ntfy.sh')) bildirimler.push(g);
        return Response.json({});
    };
    await import(`${new URL(`file://${dosya}`).href}?${Math.random()}`);
    let n = 0;
    const islem = async (ad) => (await isleyici(new Request('https://f/?s=sir', { method: 'POST', body: JSON.stringify({ islem: ad }) }))).json();
    const olay = async (text, fromMe = false, id = `IN${++n}`) => {
        const message = typeof text === 'string' ? { conversation: text } : text;
        const r = await isleyici(new Request('https://f/?s=sir', { method: 'POST', body: JSON.stringify({ event: 'messages.upsert', instance: 'luera_satis', data: { key: { id, fromMe, remoteJid: `${TEL}@s.whatsapp.net` }, message, pushName: 'Nisa' } }) }));
        await Promise.all(isler.splice(0));
        return r.json();
    };
    const kapat = () => { Object.assign(globalThis, { Deno: eski.Deno, fetch: eski.fetch, setTimeout: eski.zaman, EdgeRuntime: eski.EdgeRuntime }); console.error = eski.hata; delete globalThis.__satis; rmSync(dizin, { recursive: true, force: true }); };
    return { s, giden, govdeler, bildirimler, model, yaz: olay, islem, kapat };
}
const metin = (text) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });
const arac = (name, input = {}) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] });
const GECMIS = JSON.stringify([{ role: 'user', content: 'denemek istiyorum' }, { role: 'assistant', content: H.DENEME_CEVABI_OTO }]);
const ACIK = { sirlar: { SATIS_HESAP_OTOMATIK: 'acik' } };

test('uçtan uca: e-posta → teyit → evet → hesap + bağlantı; jeton hiçbir kayıtta yok', async () => {
    const b = await botKur({ ...ACIK, model: [arac('aday_kaydet', { eposta: 'nisa@gmail.com', salon_adi: 'Lülü', durum: 'deneme' }), metin('E-posta adresinizi not ettim.')] });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'deneme', sorulanlar: ['eposta'], gecmis_json: GECMIS });
        await b.yaz('nisa@gmail.com Lülü');
        assert.equal(b.giden.at(-1), H.teyitMetni('nisa@gmail.com'));
        assert.equal(b.s.cagri.createUser.length, 0);
        assert.match(b.bildirimler.find((x) => /e-posta geldi/.test(x.title)).message, /kendiliğinden açılır/);
        const sistem = b.model[0].system.map((x) => x.text).join('\n');
        assert.match(sistem, /hesap_ac çağır/);
        assert.ok(b.model[0].tools.some((x) => x.name === 'hesap_ac'));

        await b.yaz('Evet');
        assert.equal(b.model.length, 2, 'yalın evet modele gitmez');
        // Hesap mesajı + ayrı iPhone mesajı; bağlantılı mesaj önizlemesiz gider.
        assert.equal(b.giden.length, 3);
        assert.equal(b.giden[1], H.acildiMetni(`https://timeflow.lueratech.com/baglanti#t=${JETON}&git=panel`));
        assert.equal(b.giden[2], H.IPHONE_METNI, 'fotoğraf hatırlatması gitmez (2026-12-28)');
        assert.ok(!b.bildirimler.some((x) => /defter aktarımı/.test(x.title + x.message)), 'defterini sormadı');
        assert.deepEqual(b.govdeler.map((x) => x.linkPreview), [undefined, false, undefined]);
        assert.ok(b.bildirimler.some((x) => /^Deneme açıldı: /.test(x.title)));
        assert.ok(!JSON.stringify(b.s.t).includes(JETON), 'jeton veritabanında');
        assert.ok(!JSON.stringify(b.bildirimler).includes(JETON), 'jeton bildirimde');

        // Botun kendi mesajının yankısı "Furkan yazdı" sayılıp botu susturmamalı.
        await b.yaz(b.giden[1], true, 'YANKI');
        await b.yaz(b.giden[2], true, 'YANKI2');
        assert.equal(b.s.t.satis_adaylari[0].sessiz_bitis, null);
        assert.ok(!JSON.stringify(b.s.t).includes(JETON));
    } finally { b.kapat(); }
});

test('uçtan uca: hayır → yeni adres → teyit; eski adrese hesap açılmaz', async () => {
    const b = await botKur({ ...ACIK, model: [arac('aday_kaydet', { eposta: 'nisan@gmail.com' }), metin('Not ettim.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday());
        await b.yaz('yanlış');
        assert.equal(b.giden.at(-1), H.DUZELT_METNI);
        await b.yaz('nisan@gmail.com');
        assert.equal(b.giden.at(-1), H.teyitMetni('nisan@gmail.com'));
        await b.yaz('evet');
        assert.deepEqual(b.s.cagri.createUser.map((x) => x.email), ['nisan@gmail.com']);
    } finally { b.kapat(); }
});

test('uçtan uca: Türkçe harfli adres geri sorulur; model hiç kaydetmese de adres yakalanır', async () => {
    const b = await botKur({ ...ACIK, model: [metin('Teşekkürler.')] });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'deneme', gecmis_json: GECMIS });
        await b.yaz('nisandır@gmail.com');
        assert.equal(b.giden.at(-1), H.hataliMetni('nisandır@gmail.com'));
        assert.equal(b.s.t.satis_adaylari[0].eposta_teyit, null);
    } finally { b.kapat(); }
});

test('uçtan uca: onayla birlikte soru → önce cevap, sonra bağlantı', async () => {
    const b = await botKur({ ...ACIK, model: [arac('hesap_ac'), metin('Hayır, 7 gün boyunca kart istenmez.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: GECMIS }));
        await b.yaz('evet doğru, kart isteyecek mi?');
        assert.ok(b.giden[0].startsWith('Hayır, 7 gün boyunca kart istenmez.\n\nHesabınız hazır'), b.giden[0]);
        assert.equal(b.s.cagri.createUser.length, 1);
    } finally { b.kapat(); }
});

test('uçtan uca: Claude çökmüşken de e-posta teyit edilir, hesap açılır', async () => {
    const b = await botKur(ACIK);
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'deneme', gecmis_json: GECMIS });
        await b.yaz('nisa@gmail.com');
        assert.equal(b.giden.at(-1), H.teyitMetni('nisa@gmail.com'));
        await b.yaz('evet');
        assert.ok(b.giden.at(-2).includes(JETON));
        assert.equal(b.giden.at(-1), H.ACILIS_EKI);
    } finally { b.kapat(); }
});

test('uçtan uca: yeni bağlantı isteği; girilmiş hesapta giriş ekranına yönlenir', async () => {
    const b = await botKur({ ...ACIK, model: [arac('hesap_ac'), metin('Hesabınız için gereken her şey hazır.'), arac('hesap_ac'), metin('Hesabınız için gereken her şey hazır.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: GECMIS }));
        await b.yaz('evet');
        await b.yaz('link açılmıyor');
        assert.equal(b.giden.at(-1), H.yenilendiMetni(`https://timeflow.lueratech.com/baglanti#t=${JETON}&git=panel`));
        assert.equal(b.giden.filter((x) => /fotoğraf/i.test(x)).length, 0, 'fotoğraf hatırlatması gitmez');
        b.s.kullanicilar[0].last_sign_in_at = '2026-12-24T10:00:00Z';
        await b.yaz('yeniden link atar mısın');
        assert.equal(b.giden.at(-1), H.GIRMIS_METNI);
        assert.equal(b.s.cagri.createUser.length, 1);
        assert.equal(b.s.cagri.generateLink.length, 2);
    } finally { b.kapat(); }
});

test('uçtan uca: aynı numara başka e-postayla ikinci deneme açamaz', async () => {
    const b = await botKur({ ...ACIK, model: [arac('aday_kaydet', { eposta: 'ikinci@gmail.com' }), arac('hesap_ac'), metin('E-posta adresinizi not ettim.'), arac('hesap_ac'), metin('Hesabınız için gereken her şey hazır.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: GECMIS }));
        await b.yaz('evet');
        await b.yaz('bir de ikinci@gmail.com ile açın');
        await b.yaz('evet açın lütfen onu da');
        assert.deepEqual(b.s.cagri.createUser.map((x) => x.email), ['nisa@gmail.com']);
        assert.ok(b.s.cagri.generateLink.every((x) => x.email === 'nisa@gmail.com'));
        assert.match(b.bildirimler.find((x) => /ikinci@/.test(x.message)).message, /başka adresle açılmıştı/);
    } finally { b.kapat(); }
});

test('uçtan uca: kayıtlı e-posta → ikinci deneme yok, giriş yolu yazılır, bağlantı verilmez', async () => {
    const b = await botKur({ ...ACIK, kullanicilar: [{ id: 'eski', email: 'nisa@gmail.com', app_metadata: {} }] });
    try {
        await b.s.from('satis_adaylari').insert(aday());
        await b.yaz('evet');
        assert.deepEqual(b.giden, [H.KAYITLI_METNI]);
        assert.equal(b.s.cagri.generateLink.length + b.s.cagri.createUser.length, 0);
        assert.ok(b.bildirimler.some((x) => /^İkinci deneme açılmadı/.test(x.title)));
        assert.ok(!b.bildirimler.some((x) => /^Hesabı siz açın/.test(x.title)));
    } finally { b.kapat(); }
});

// ── 2026-12-27 · Herkese açılış ─────────────────────────────────────────────
test('uçtan uca: hesap açılamazsa bot susmaz, Furkan\'a acil haber gider', async () => {
    for (const [hataVer, sirlar] of [[{ createUser: true }, {}], [{ generateLink: true }, {}], [{ rpc: true }, {}]]) {
        const b = await botKur({ sirlar: { ...ACIK.sirlar, ...sirlar }, hataVer });
        try {
            await b.s.from('satis_adaylari').insert(aday({ ekip: '3 kişiyiz', kaynak: 'K4' }));
            await b.yaz('evet');
            assert.deepEqual(b.giden, ['Hesabınızı birazdan açıp bağlantıyı buradan göndereceğiz.']);
            const n = b.bildirimler.find((x) => /^Hesabı siz açın/.test(x.title));
            assert.equal(n.priority, 5);
            assert.match(n.message, /Lülü[\s\S]*3 kişi[\s\S]*K4/);
        } finally { b.kapat(); }
    }
});

test('uçtan uca: yeni deneme bildiriminde salon, kişi sayısı, reklam kodu; ad sonradan gelirse bir kez bildirilir', async () => {
    const b = await botKur(ACIK);
    try {
        await b.s.from('satis_adaylari').insert(aday({ salon_adi: null, ekip: '3 kişiyiz', kaynak: 'K4' }));
        await b.yaz('evet');
        const n = b.bildirimler.find((x) => /^Deneme açıldı/.test(x.title));
        assert.match(n.message, /Salon: henüz belli değil/); assert.match(n.message, /Çalışan: 3 kişi/); assert.match(n.message, /Reklam kodu: K4/);
        const adlar = () => b.bildirimler.filter((x) => /^Salon adı belli oldu/.test(x.title));
        await b.islem('takip');
        assert.equal(adlar().length, 0, 'ad hâlâ e-posta');
        b.s.t.settings[0].business_name = 'Lülü Güzellik';
        await b.islem('takip'); await b.islem('takip');
        assert.deepEqual(adlar().map((x) => x.title), ['Salon adı belli oldu: Lülü Güzellik']);
        assert.match(adlar()[0].message, /3 kişi[\s\S]*K4/);
    } finally { b.kapat(); }
});

test('uçtan uca: aynı numaradan ikinci e-postaya kibar cevap', async () => {
    const b = await botKur({ ...ACIK, model: [arac('aday_kaydet', { eposta: 'ikinci@gmail.com' }), metin('Not ettim.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ hesap_user_id: 'u1', hesap_damga: 'benim', gecmis_json: GECMIS }));
        await b.yaz('ikinci@gmail.com');
        assert.deepEqual(b.giden, [H.IKINCI_METNI]);
        assert.equal(b.s.cagri.createUser.length, 0);
    } finally { b.kapat(); }
});

test('test hesabı: bildirimin başında TEST yazar, salon adı bildirimi gitmez', async () => {
    const b = await botKur(ACIK);
    try {
        await b.s.from('satis_test_hesaplari').insert({ user_id: 'u1' });
        await b.s.from('satis_adaylari').insert(aday({ hesap_user_id: 'u1', salon_adi: null, hesap_acildi_at: new Date().toISOString() }));
        await b.s.from('settings').insert({ user_id: 'u1', business_name: 'Deneme' });
        await b.islem('takip');
        assert.ok(!b.bildirimler.some((x) => /Salon adı/.test(x.title)));
        assert.equal(await H.testHesabiMi(b.s, 'u1'), true); assert.equal(await H.testHesabiMi(b.s, 'u2'), false);
        assert.equal(H.testBasligi({ title: 'x' }, true).title, 'TEST · x');
    } finally { b.kapat(); }
});

test('uçtan uca: anahtar kapalıyken ya da başka numarada bot bugünkü gibi', async () => {
    for (const sirlar of [{}, { SATIS_HESAP_OTOMATIK: '905559999999' }]) {
        const b = await botKur({ sirlar, model: [arac('aday_kaydet', { eposta: 'nisa@gmail.com' }), metin('Teşekkürler, aldım.')] });
        try {
            await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'deneme', salon_adi: 'Lülü', gecmis_json: GECMIS });
            await b.yaz('nisa@gmail.com');
            assert.equal(b.giden[0], H.ELLE_METNI);
            assert.ok(b.model[0].system.map((x) => x.text).join('\n').startsWith(`${KURALLAR}\n${BILGI}`));
            assert.ok(!b.model[0].tools.some((x) => x.name === 'hesap_ac'));
            assert.equal(b.s.t.satis_adaylari[0].eposta_teyit, null);
            assert.match(b.bildirimler.find((x) => /e-posta geldi/.test(x.title)).message, /Hesabı açıp giriş bilgilerini/);
            assert.equal(b.s.cagri.createUser.length, 0);
        } finally { b.kapat(); }
    }
});

// ── 2026-12-23 · Furkan'ın telefon denemesi, düzeltmelerle ──────────────────
test('uçtan uca: K4 ve K3A hazır mesajı → sabit cevap, model yok, Furkan\'a iletme yok, kod adayda', async () => {
    const { ILK_CEVAPLAR } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    for (const [yazi, kod] of [['Merhaba, kurucu salon fiyatı için yazıyorum. (Kod K4)', 'K4'], ['Merhaba, hatırlatma için yazıyorum. (Kod: K3A)', 'K3A']]) {
        const b = await botKur({ ...ACIK });
        try {
            await b.yaz(yazi);
            assert.deepEqual(b.giden, [ILK_CEVAPLAR[kod]]);
            assert.equal(b.model.length, 0);
            const a = b.s.t.satis_adaylari[0];
            assert.equal(a.kaynak, kod);
            assert.ok(!a.devir_sebebi);
            assert.ok(!b.bildirimler.some((x) => /iletildi|Cevaplayamadığı/.test(x.title)));
            assert.deepEqual([...a.sorulanlar].sort(), ['ekip', 'sektor'], kod);
        } finally { b.kapat(); }
    }
});

test('uçtan uca: araçla birlikte yazılan cevap baştan yazılırsa tek gider; eski teklif bir kez yeniden yazdırılır', async () => {
    const { DEFTER_CEVABI } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const ilet = arac('furkana_ilet', { sebep: 'diger', ozet: 'defter' });
    ilet.content.unshift({ type: 'text', text: DEFTER_CEVABI });
    const b = await botKur({ ...ACIK, model: [ilet, metin(DEFTER_CEVABI.replace('biz gireriz', 'biz giriyoruz').replace('kullanın', 'kullanabilirsiniz')),
        metin('*Ekip paketi*\n~1.299 TL~ → *649,50 TL*/ay (ilk 2 ay, ANKARA50)'), metin('Size *Ekip* paketi uygun: ayda *799 TL*, 12 ay sabit.')] });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'yeni', gecmis_json: GECMIS });
        await b.yaz('Defterdeki müşterilerim ne olacak');
        assert.equal(b.giden[0], DEFTER_CEVABI);
        assert.match(JSON.stringify(b.model[1].messages), /TEKRAR ETME/);
        await b.yaz('Üç kişiyiz');
        assert.equal(b.giden[1], 'Size *Ekip* paketi uygun: ayda *799 TL*, 12 ay sabit.');
        assert.equal(b.model.length, 4);
    } finally { b.kapat(); }
});

test('RAFTAKİ akış · istenen defter fotoğrafı → modelsiz teşekkür, Furkan\'a bir kez bildirim', async () => {
    const { DEFTER_ALINDI, DEFTER_CEVABI } = await import(`${eskiDefterKoku}satis/bilgi.ts`);
    const b = await botKur({ ...ACIK, eskiDefter: true });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'deneme', hesap_user_id: 'u1', devir_bildirildi_at: new Date().toISOString(), gecmis_json: JSON.stringify([{ role: 'user', content: 'defter' }, { role: 'assistant', content: DEFTER_CEVABI }]) });
        await b.yaz('[görsel]'); await b.yaz('[görsel]');
        assert.deepEqual(b.giden, [DEFTER_ALINDI, DEFTER_ALINDI]);
        assert.equal(b.model.length, 0);
        assert.equal(b.bildirimler.filter((x) => /^Defter fotoğrafı geldi/.test(x.title)).length, 1);
        assert.equal(b.s.t.satis_adaylari[0].durum, 'deneme');
    } finally { b.kapat(); }
});

// ── 2026-12-25 · Ödeme bağlantısı ───────────────────────────────────────────
test('uçtan uca: ödemek isteyen → hesabı varsa giriş + tek bağlantı + kod; geçmişe bağlantı yazılmaz', async () => {
    const { odemeMetni, ODEME } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const b = await botKur({ ...ACIK, model: [arac('odeme_baglantisi', { paket: 'Ekip' }), metin(`Ödeme bağlantınız hazır.\n${ODEME.isletme.baglanti}`)] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ ekip: '3 kişi', sektor: 'nail', hesap_user_id: 'u1', hesap_damga: 'benim', gecmis_json: GECMIS }));
        await b.yaz('Tamam ödemek istiyorum');
        assert.deepEqual(b.giden, [odemeMetni('pro')]);
        assert.equal(b.govdeler[0].linkPreview, false);
        assert.doesNotMatch(b.s.t.satis_adaylari[0].gecmis_json, /satin-al/);
        assert.ok(b.bildirimler.some((x) => /Satın almak/.test(x.title)));
    } finally { b.kapat(); }
});

test('uçtan uca: ilk konuşmada, hesabı olmayana ödeme bağlantısı gitmez; önce hesap', async () => {
    const { HESAPSIZ_ODEME } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    for (const sirlar of [ACIK.sirlar, {}]) {
        const b = await botKur({ sirlar, model: [arac('odeme_baglantisi', { paket: 'Tek kişilik' }), metin('Ödeme bağlantınız hazır.')] });
        try {
            await b.s.from('satis_adaylari').insert({ telefon: TEL, gecmis_json: '[]' });
            await b.yaz('Hemen satın almak istiyorum, tek başımayım');
            assert.equal(b.giden.length, 1);
            assert.ok(b.giden[0].endsWith(HESAPSIZ_ODEME), b.giden[0]);
            assert.doesNotMatch(b.giden[0], /satin-al|KURUCU/);
            assert.ok(b.s.t.satis_adaylari[0].sorulanlar.includes('eposta'));
        } finally { b.kapat(); }
    }
});

test('uçtan uca: fiyat Furkan\'a bırakılırsa bir kez yeniden yazdırılır; kişi sayısı yeniden sorulabilir', async () => {
    const { FIYAT_CEVABI } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const b = await botKur({ ...ACIK, model: [metin('Fiyat için Furkan Bey size buradan dönecek.'), metin('Kaç kişi çalışıyorsunuz?')] });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, sektor: 'nail', gecmis_json: JSON.stringify([{ role: 'user', content: 'fiyat' }, { role: 'assistant', content: FIYAT_CEVABI }]) });
        await b.yaz('fiyat ne kadar peki');
        assert.deepEqual(b.giden, ['Kaç kişi çalışıyorsunuz?']);
    } finally { b.kapat(); }
});

test('deneme bitişi: son 24 saatte, gündüz, bir kez; abone olana, susturulana, erken olana gitmez', async () => {
    const eskiSimdi = Date.now; const gunduz = Date.parse('2026-12-28T09:00:00Z');
    const saat = (n) => new Date(gunduz + n * 3600_000).toISOString();
    const kos = async (hak, a = {}, simdi = gunduz) => {
        const b = await botKur(ACIK);
        try {
            Date.now = () => simdi;
            await b.s.from('satis_adaylari').insert(aday({ ekip: '3 kişi', hesap_user_id: 'u1', hesap_acildi_at: saat(-160), gecmis_json: GECMIS, son_mesaj_at: saat(-150), ...a }));
            await b.s.from('organizations').insert({ owner_id: 'u1' });
            await b.s.from('org_entitlement').insert({ organization_id: b.s.t.organizations[0].id, state: 'trial', trial_ends_at: saat(8), dodo_subscription_id: null, ...hak });
            await b.islem('takip'); await b.islem('takip');
            return { giden: b.giden.filter((x) => /denemeniz/.test(x)), gecmis: b.s.t.satis_adaylari[0].gecmis_json };
        } finally { Date.now = eskiSimdi; b.kapat(); }
    };
    const iyi = await kos({});
    assert.equal(iyi.giden.length, 1);
    assert.match(iyi.giden[0], /bugün bitiyor[\s\S]*kod=KURUCU799/);
    assert.match(iyi.gecmis, /\[ödeme bağlantısı\]/);
    assert.equal((await kos({ trial_ends_at: saat(40) })).giden.length, 0);
    assert.equal((await kos({ trial_ends_at: saat(-1) })).giden.length, 0);
    assert.equal((await kos({ dodo_subscription_id: 'sub' })).giden.length, 0);
    assert.equal((await kos({ state: 'active' })).giden.length, 0);
    assert.equal((await kos({}, { sessiz_bitis: saat(5) })).giden.length, 0);
    assert.equal((await kos({}, { durum: 'musteri' })).giden.length, 0);
    assert.equal((await kos({ trial_ends_at: saat(20) }, {}, Date.parse('2026-12-28T20:00:00Z'))).giden.length, 0);
});

// ── Defter fotoğrafı (Furkan, 2026-12-27) ───────────────────────────────────
const foto = (caption) => ({ imageMessage: { mimetype: 'image/jpeg', jpegThumbnail: 'KUCUKRESIM', mediaKey: 'ANAHTAR', ...(caption ? { caption } : {}) } });
const HESAPSIZ = 'Önce hesabınızı açalım, defterinizin fotoğrafını hesabınız açılınca gönderirsiniz.';
const DEFTER_KONUSU = JSON.stringify([{ role: 'user', content: 'defterdeki müşteriler ne olacak' }, { role: 'assistant', content: 'Hesabınız açılınca defterinizin fotoğrafını gönderin, ilk 300 müşterinizi biz girelim.' }]);

test('RAFTAKİ akış · hesapsız kişinin defter fotoğrafı → önce hesap; model çağrılmaz, resim hiçbir yere yazılmaz', async () => {
    const b = await botKur({ ...ACIK, eskiDefter: true });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'yeni', gecmis_json: DEFTER_KONUSU });
        await b.yaz(foto('Ayşe 0500 000 00 00 borcu 300, alerjisi var'));
        assert.equal(b.giden.at(-1), `${HESAPSIZ}\n\nE-postanızı yazın, hesabınız açılsın.`);
        assert.equal(b.model.length, 0);
        assert.ok(!b.bildirimler.some((x) => /Defter fotoğrafı/.test(x.title)));
        const iz = JSON.stringify(b.s.t) + JSON.stringify(b.bildirimler);
        for (const x of ['KUCUKRESIM', 'ANAHTAR', 'Ayşe', 'alerji', '0500']) assert.ok(!iz.includes(x), x);
        // Ardından yazılan e-posta her zamanki gibi teyit edilir.
        assert.ok(b.s.t.satis_adaylari[0].sorulanlar.includes('eposta'));
    } finally { b.kapat(); }
});

test('RAFTAKİ akış · adres teyidi beklenirken fotoğraf → önce hesap + adres sorusu; "evet" hesabı açar', async () => {
    const b = await botKur({ ...ACIK, eskiDefter: true });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: DEFTER_KONUSU }));
        await b.yaz(foto());
        assert.equal(b.giden.at(-1), `${HESAPSIZ}\n\n*nisa@gmail.com*\n\nAdres doğru mu?`);
        await b.yaz('evet');
        assert.equal(b.s.cagri.createUser.length, 1);
        assert.equal(b.model.length, 0);
    } finally { b.kapat(); }
});

test('RAFTAKİ akış · hesap açıldıktan sonra fotoğraf → alındı; Furkan yalnız isim ve telefon girer', async () => {
    const b = await botKur({ ...ACIK, eskiDefter: true });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: DEFTER_KONUSU }));
        await b.yaz('evet');
        await b.yaz(foto());
        const n = b.bildirimler.filter((x) => /^Defter fotoğrafı/.test(x.title));
        assert.equal(n.length, 1);
        assert.match(n[0].message, /YALNIZ isim ve telefon girin; borç, sağlık, alerji ve özel notları hiçbir yere yazmayın/);
        assert.match(b.giden.at(-1), /ulaştı, teşekkürler/);
        assert.equal(b.model.length, 0);
    } finally { b.kapat(); }
});

test('RAFTAKİ akış · hatırlatmanın hemen ardından gelen fotoğraf belirsizdir; çıkartma fotoğraf sayılmaz', async () => {
    const b = await botKur({ ...ACIK, eskiDefter: true, model: [metin('Rica ederiz.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: GECMIS }));
        await b.yaz('evet');
        await b.yaz(foto());
        assert.match(b.giden.at(-1), /Defterinizse[^]*Başka bir konuysa kısaca yazar mısınız/);
        await b.yaz({ stickerMessage: {} });
        assert.equal(b.model.length, 1);
        assert.ok(b.model[0].messages.some((x) => x.role === 'user' && x.content === '[çıkartma]'));
    } finally { b.kapat(); }
});

test('uçtan uca: e-postayla birlikte defter sorusu → cevabı kaybolmaz', async () => {
    const c = 'Hesabınız açılınca ilk 300 müşterinizi sisteme biz girelim. Bunun için Furkan size buradan yazacak.';
    const b = await botKur({ ...ACIK, model: [arac('aday_kaydet', { eposta: 'nisa@gmail.com' }), metin(c)] });
    try {
        await b.s.from('satis_adaylari').insert({ telefon: TEL, durum: 'deneme', gecmis_json: GECMIS });
        await b.yaz('nisa@gmail.com defterdeki müşteriler ne olacak?');
        assert.equal(b.giden.at(-1), `${c}\n\n${H.teyitMetni('nisa@gmail.com')}`);
    } finally { b.kapat(); }
});

// ── 2026-12-28 · reklam açılıyor: bot fotoğraf istemez, Furkan yazar ─────────
const SOZ = 'Hesabınız açılınca ilk 300 müşterinizi sisteme biz girelim. Bunun için Furkan size buradan yazacak.';
const ILETILDI = "Teşekkürler, Furkan'a iletiyorum, size buradan yazacak.";

test('uçtan uca: dört reklam mesajı → tür ve kişi sorusu, model yok, bildirimde kod aynen', async () => {
    for (const [yazi, kod] of [['Merhaba, hatırlatma için yazıyorum. (Kod: K3A)', 'K3A'], ...['K4', 'K4-IG', 'SITE'].map((k) => [`Merhaba, kurucu salon fiyatı için yazıyorum. (Kod: ${k})`, k])]) {
        const b = await botKur(ACIK);
        try {
            await b.yaz(yazi);
            assert.match(b.giden[0], /Salonunuz hangi alanda, kaç kişi çalışıyorsunuz\?$/, kod);
            assert.equal(b.giden.length, 1); assert.equal(b.model.length, 0, kod);
            assert.equal(b.s.t.satis_adaylari[0].kaynak, kod);
            assert.equal(b.bildirimler[0].title, `Yeni konuşma: Nisa · ${kod}`);
        } finally { b.kapat(); }
    }
});

test('uçtan uca: defter sorusu → söz + e-posta; hesap açılınca bildirimde "defter aktarımı bekliyor"', async () => {
    const b = await botKur({ ...ACIK, model: [metin(`${SOZ}\n\nE-postanızı yazın, hesabınız açılsın.`), arac('aday_kaydet', { eposta: 'nisa@gmail.com' }), metin('E-posta adresinizi not ettim.')] });
    try {
        await b.yaz('Merhaba, kurucu salon fiyatı için yazıyorum. (Kod: K4-IG)');
        await b.yaz('Defterdeki müşteriler ne olacak?');
        assert.equal(b.giden.at(-1), `${SOZ}\n\nE-postanızı yazın, hesabınız açılsın.`);
        assert.ok(!b.bildirimler.some((x) => /aktarımı bekliyor/i.test(x.title)), 'hesap yokken bildirim yok');
        await b.yaz('nisa@gmail.com'); await b.yaz('evet');
        assert.equal(b.giden.at(-1), H.IPHONE_METNI);
        const n = b.bildirimler.find((x) => /^Deneme açıldı/.test(x.title));
        assert.match(n.title, /· defter aktarımı bekliyor$/);
        assert.match(n.message, /📒 Defter: defter aktarımı bekliyor/);
        assert.match(n.message, /Reklam kodu: K4-IG\n/);
        assert.match(n.message, /kişiye siz yazacaksınız/);
        assert.doesNotMatch(n.message, /bir şey yapmanız gerekmiyor/);
        assert.ok(!b.giden.some((x) => /fotoğraf/i.test(x)));
    } finally { b.kapat(); }
});

test('uçtan uca: hesabı açık kişi defterini sorarsa Furkan\'a bir kez bildirim', async () => {
    const c = 'İlk 300 müşterinizi sisteme biz girelim. Bunun için Furkan size buradan yazacak.';
    const b = await botKur({ ...ACIK, model: [metin(c), metin(c)] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ hesap_user_id: 'u1', gecmis_json: GECMIS }));
        await b.yaz('defterimdeki müşterileri nasıl aktaracağız'); await b.yaz('müşteri listemi ne zaman aktaracaksınız');
        assert.equal(b.bildirimler.filter((x) => /^Defter aktarımı bekliyor/.test(x.title)).length, 1);
        assert.equal(b.s.t.satis_adaylari[0].durum, 'deneme');
    } finally { b.kapat(); }
});

test('uçtan uca: fotoğraf → sabit cümle, tek bildirim; içi ve altındaki müşteri bilgisi hiçbir yere yazılmaz', async () => {
    for (const ek of [{ hesap_user_id: 'u1' }, { eposta: null, eposta_teyit: null, durum: 'yeni' }]) {
        const b = await botKur(ACIK);
        try {
            await b.s.from('satis_adaylari').insert(aday({ ...ek, gecmis_json: GECMIS }));
            await b.yaz(foto('Ayşe 0500 000 00 00 borcu 300, alerjisi var')); await b.yaz(foto());
            assert.deepEqual(b.giden, [ILETILDI, ILETILDI]);
            assert.equal(b.model.length, 0);
            assert.equal(b.bildirimler.filter((x) => /^Fotoğraf geldi, siz yazacaksınız/.test(x.title)).length, 1);
            const iz = JSON.stringify(b.s.t) + JSON.stringify(b.bildirimler);
            for (const x of ['KUCUKRESIM', 'ANAHTAR', 'Ayşe', 'alerjisi', '0500']) assert.ok(!iz.includes(x), x);
            // Yarım saat sonra gelen yeni fotoğraf yeniden haber verir.
            for (const r of b.s.t.satis_mesajlar) r.created_at = new Date(Date.now() - 3600_000).toISOString();
            await b.yaz(foto());
            assert.equal(b.bildirimler.filter((x) => /^Fotoğraf geldi/.test(x.title)).length, 2);
        } finally { b.kapat(); }
    }
});

test('uçtan uca: yazılı fotoğraf → yazıya cevap + sabit cümle + bildirim; teyit beklerken fotoğraf akışı bozmaz', async () => {
    const b = await botKur({ ...ACIK, model: [metin('Giriş bağlantısını tarayıcıda açın.')] });
    try {
        await b.s.from('satis_adaylari').insert(aday({ gecmis_json: GECMIS }));
        await b.yaz(foto('girişte bu ekran çıkıyor'));
        assert.equal(b.giden.at(-1), `Giriş bağlantısını tarayıcıda açın.\n\n${ILETILDI}`);
        assert.equal(b.bildirimler.filter((x) => /^Fotoğraf geldi/.test(x.title)).length, 1);
        await b.yaz(foto('defterim bu'));
        assert.equal(b.giden.at(-1), ILETILDI);
        await b.yaz(foto());
        await b.yaz('evet');
        assert.equal(b.s.cagri.createUser.length, 1);
    } finally { b.kapat(); }
});
