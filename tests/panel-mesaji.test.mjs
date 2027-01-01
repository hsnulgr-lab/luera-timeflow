/**
 * Müşteriler sayfasından elle giden özledik, indirim ve değerlendirme.
 * Sunucu kuralları bellekte küçük bir veritabanıyla ÇALIŞTIRILIR; Deno'da
 * duran üç işlevin bunları gerçekten çağırdığına kaynaktan bakılır.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PostgrestClient } from '@supabase/postgrest-js';
import { CAMPAIGN_OK, refusesCampaigns } from '../supabase/functions/_shared/kampanyaIzni.ts';
import { DISCOUNT_PERCENTS, newCode, offerEnd, offerOf, retireOffers } from '../supabase/functions/_shared/musteriIndirimi.ts';
import { CLIENT_KINDS, sendToClient } from '../supabase/functions/_shared/panelMesaji.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = new Date('2027-01-01T09:00:00Z');

/** Yalnız bu akışın kullandığı sorgular; tekil sütunlar gerçek tablolardaki gibi (071, 131). */
function fakeDb(tables) {
    const unique = { discount_codes: ['organization_id', 'code'], wa_feedback: ['reservation_id'] };
    let n = 0;
    const from = (name) => {
        const rows = tables[name] ??= [], where = [];
        let op = 'select', value = null, one = false;
        const q = {
            select: () => q, maybeSingle: () => { one = true; return q; },
            insert: (v) => { op = 'insert'; value = v; return q; }, update: (v) => { op = 'update'; value = v; return q; }, delete: () => { op = 'delete'; return q; },
            eq: (c, v) => { where.push((r) => r[c] === v); return q; }, neq: (c, v) => { where.push((r) => r[c] !== v); return q; },
            is: (c, v) => { where.push((r) => (r[c] ?? null) === v); return q; }, in: (c, l) => { where.push((r) => l.includes(r[c])); return q; },
            then: (ok, no) => Promise.resolve().then(run).then(ok, no),
        };
        const run = () => {
            if (op === 'insert') {
                const keys = unique[name];
                if (keys && rows.some((r) => keys.every((k) => r[k] === value[k]))) return { data: null, error: { code: '23505' } };
                if (tables.broken === name) return { data: null, error: { code: '08006' } };
                const row = { id: `n${++n}`, ...(name === 'wa_feedback' ? { status: 'asked' } : { redeemed_at: null }), ...value };
                rows.push(row);
                return { data: one ? row : [row], error: null };
            }
            const hit = rows.filter((r) => where.every((f) => f(r)));
            // Gerçek sunucu kopya döndürür: okunan satır sonraki yazmayla değişmez
            if (op === 'select') { const copy = structuredClone(hit); return { data: one ? copy[0] ?? null : copy, error: null }; }
            if (op === 'update') hit.forEach((r) => Object.assign(r, value));
            if (op === 'delete') tables[name] = rows.filter((r) => !hit.includes(r));
            return { data: one ? hit[0] ?? null : hit, error: null };
        };
        return q;
    };
    return { from, tables };
}
const visit = (id, over = {}) => ({ id, organization_id: 'o1', customer_id: 'c1', date: '2026-12-31', status: 'completed', review_sent: false, ...over });
const code = (id, over = {}) => ({ id, organization_id: 'o1', customer_id: 'c1', code: `ABCDE${id.slice(-1)}`, percent: 10, redeemed_at: null, expires_at: '2027-01-20T00:00:00.000Z', ...over });
const setup = (over = {}) => fakeDb({ customers: [{ id: 'c1', organization_id: 'o1', winback_sent_at: null }, { id: 'c1', organization_id: 'o2', winback_sent_at: null }], reservations: [visit('r1')], discount_codes: [], wa_feedback: [], ...over });
const msg = (over) => ({ orgId: 'o1', customerId: 'c1', phone: '0500 123 45 67', kind: 'winback', ...over });
const went = async () => ({ ok: true }), lost = async () => ({ ok: false, reason: 'quota' }), later = async () => ({ ok: false, reason: 'failed', queued: true });
const OFFER = { code: 'KMR7X4', percent: 20 };

test('elle giden özledik otomatiğin baktığı yere yazılır; gitmeyen yazılmaz', async () => {
    const db = setup();
    assert.deepEqual(await sendToClient(db, msg(), lost, NOW), { ok: false, reason: 'quota' });
    assert.equal(db.tables.customers[0].winback_sent_at, null);
    assert.equal((await sendToClient(db, msg(), went, NOW)).ok, true);
    assert.equal(db.tables.customers[0].winback_sent_at, NOW.toISOString());
    assert.equal(db.tables.customers[1].winback_sent_at, null, 'başka işletmenin müşterisine dokunulmaz');
    // Otomatik gönderim tam bu alana bakıyor
    assert.match(read('supabase/functions/remind/index.ts'), /\.or\(`winback_sent_at\.is\.null,winback_sent_at\.lt\.\$\{resend90\}`\)/);
});
test('sıraya alınan mesaj gitmiş sayılır: kodu yaşar, otomatik ikinci kez göndermez', async () => {
    const db = setup(), res = await sendToClient(db, msg({ offer: OFFER }), later, NOW);
    assert.equal(res.queued, true);
    assert.equal(db.tables.customers[0].winback_sent_at, NOW.toISOString());
    assert.equal(db.tables.discount_codes.length, 1);
});

test('indirim: kod mesajdan önce açılır, 30 gün sonraki günün sonuna kadar geçer', async () => {
    const db = setup();
    let seen = null;
    await sendToClient(db, msg({ offer: OFFER }), async () => { seen = db.tables.discount_codes.map((r) => r.code); return { ok: true }; }, NOW);
    assert.deepEqual(seen, ['KMR7X4'], 'müşteri kodu gördüğünde Kasa da tanımalı');
    const row = db.tables.discount_codes[0];
    assert.deepEqual([row.organization_id, row.customer_id, row.percent, row.redeemed_at], ['o1', 'c1', 20, null]);
    assert.equal(row.expires_at, '2027-01-31T20:59:59.000Z');
    // Gece yarısından sonra İstanbul'da gün döner, UTC'de dönmemiştir
    assert.equal(offerEnd(new Date('2027-01-01T21:30:00Z')), '2027-02-01T20:59:59.000Z');
});
test('indirim: yeni kod gidince eskiler kapanır; kullanılmış, süresi geçmiş ve başkasının kodu durur', async () => {
    const used = code('k2', { redeemed_at: '2026-12-01T00:00:00.000Z' }), old = code('k3', { expires_at: '2026-12-01T00:00:00.000Z' });
    const db = setup({ discount_codes: [code('k1'), used, old, code('k4', { customer_id: 'c2' }), code('k5', { expires_at: null }), code('k6', { organization_id: 'o2' })] });
    await sendToClient(db, msg({ offer: OFFER }), went, NOW);
    const end = Object.fromEntries(db.tables.discount_codes.map((r) => [r.id, r.expires_at]));
    assert.equal(end.k1, NOW.toISOString());
    assert.equal(end.k5, NOW.toISOString(), 'süresiz kod da kapanır');
    assert.equal(end.k2, '2027-01-20T00:00:00.000Z');
    assert.equal(end.k3, '2026-12-01T00:00:00.000Z');
    assert.equal(end.k4, '2027-01-20T00:00:00.000Z');
    assert.equal(end.k6, '2027-01-20T00:00:00.000Z');
});
test('indirim: mesaj gitmezse yeni kod silinir, eskisi geçerli kalır', async () => {
    for (const fail of [lost, async () => { throw new Error('ağ'); }]) {
        const db = setup({ discount_codes: [code('k1')] });
        await sendToClient(db, msg({ offer: OFFER }), fail, NOW).catch(() => null);
        assert.deepEqual(db.tables.discount_codes.map((r) => [r.id, r.expires_at]), [['k1', '2027-01-20T00:00:00.000Z']]);
    }
});
test('indirim: kod açılamazsa mesaj hiç gitmez', async () => {
    const db = setup({ discount_codes: [code('k1', { code: OFFER.code, customer_id: 'c9' })] });
    let sent = 0;
    assert.deepEqual(await sendToClient(db, msg({ offer: OFFER }), async () => { sent++; return { ok: true }; }, NOW), { ok: false, reason: 'failed' });
    assert.equal(sent, 0);
});
test('indirim: kapanan kodların eski süresi döner, panel geri alabilir', async () => {
    const db = setup({ discount_codes: [code('k1'), code('k5', { expires_at: null })] });
    assert.deepEqual(await retireOffers(db, 'o1', 'c1', 'yeni', NOW), [{ id: 'k1', expiresAt: '2027-01-20T00:00:00.000Z' }, { id: 'k5', expiresAt: null }]);
    const undo = read('src/services/discountCodes.ts').split('export async function undoDiscount')[1];
    assert.match(undo, /\.is\('redeemed_at', null\)/, 'kullanılmış koda dokunulmaz');
});
test('indirim: kod okunaklı, yüzdeler sabit, dışarıdan gelen biçim süzülür', () => {
    for (let i = 0; i < 300; i++) assert.match(newCode(), /^[A-HJ-NP-Z2-9]{6}$/);
    for (const percent of DISCOUNT_PERCENTS) assert.deepEqual(offerOf({ code: 'KMR7X4', percent, fazla: 1 }), { code: 'KMR7X4', percent });
    for (const bad of [null, {}, { code: 'KMR7X4', percent: 100 }, { code: 'KMR7X4', percent: '20' }, { code: 'kmr7x4', percent: 20 }, { code: 'KMR7X0', percent: 20 }, { code: 'KMR7X4Z', percent: 20 }]) assert.equal(offerOf(bad), null);
});

test('değerlendirme: ziyarete bir kez; aynı günün öteki işlemi de işaretlenir', async () => {
    const db = setup({ reservations: [visit('r1'), visit('r2'), visit('r3', { date: '2026-12-01' }), visit('r4', { customer_id: 'c2' })] });
    assert.equal((await sendToClient(db, msg({ kind: 'satisfaction', reservationId: 'r1' }), went, NOW)).ok, true);
    assert.deepEqual(db.tables.reservations.map((r) => r.review_sent), [true, true, false, false]);
    assert.deepEqual(db.tables.wa_feedback.map((f) => [f.reservation_id, f.customer_id, f.phone, f.status]), [['r1', 'c1', '905001234567', 'asked']]);
    assert.equal(db.tables.customers[0].winback_sent_at, null);
    assert.deepEqual(await sendToClient(db, msg({ kind: 'satisfaction', reservationId: 'r1' }), went, NOW), { ok: false, reason: 'already_asked' });
});
test('değerlendirme: aynı anda iki cihaz basarsa müşteriye tek mesaj gider', async () => {
    const db = setup();
    let sent = 0;
    const slow = async () => { sent++; await new Promise((r) => setTimeout(r, 5)); return { ok: true }; };
    const all = await Promise.all([1, 2, 3].map(() => sendToClient(db, msg({ kind: 'satisfaction', reservationId: 'r1' }), slow, NOW)));
    assert.equal(sent, 1);
    assert.equal(all.filter((r) => r.reason === 'already_asked').length, 2);
});
test('değerlendirme: gitmezse yeniden istenebilir', async () => {
    const db = setup();
    assert.equal((await sendToClient(db, msg({ kind: 'satisfaction', reservationId: 'r1' }), lost, NOW)).reason, 'quota');
    assert.equal(db.tables.reservations[0].review_sent, false);
    assert.equal(db.tables.wa_feedback[0].status, 'expired');
    assert.equal((await sendToClient(db, msg({ kind: 'satisfaction', reservationId: 'r1' }), went, NOW)).ok, true);
    assert.deepEqual(db.tables.wa_feedback.map((f) => f.status), ['asked'], 'ziyaret başına tek satır');
});
test('değerlendirme: puanını vermiş ziyarete yeniden sorulmaz; soru yazılamazsa "istendi" denmez', async () => {
    const done = setup({ wa_feedback: [{ id: 'f1', organization_id: 'o1', reservation_id: 'r1', status: 'answered', rating: 5 }] });
    assert.equal((await sendToClient(done, msg({ kind: 'satisfaction', reservationId: 'r1' }), went, NOW)).reason, 'already_asked');
    assert.equal(done.tables.wa_feedback[0].status, 'answered');
    const down = setup({ broken: 'wa_feedback' });
    assert.equal((await sendToClient(down, msg({ kind: 'satisfaction', reservationId: 'r1' }), went, NOW)).reason, 'failed');
    assert.equal(down.tables.reservations[0].review_sent, false);
});
test('değerlendirme: Google daveti puan satırı açmaz; başkasının ve bitmemiş ziyarete gitmez', async () => {
    const db = setup({ reservations: [visit('r1'), visit('r2', { status: 'confirmed' }), visit('r3', { customer_id: 'c2' }), visit('r4', { organization_id: 'o2' })] });
    for (const id of ['r2', 'r3', 'r4', 'yok']) assert.equal((await sendToClient(db, msg({ kind: 'review', reservationId: id }), went, NOW)).ok, false, id);
    assert.equal((await sendToClient(db, msg({ kind: 'review', reservationId: 'r1' }), went, NOW)).ok, true);
    assert.deepEqual(db.tables.wa_feedback, []);
});

test('kampanya izni: yalnız "yok" durdurur, sorulmamış müşteri geçer', () => {
    assert.equal(refusesCampaigns({ kampanya_izni: 'yok' }), true);
    for (const f of [null, undefined, {}, { kampanya_izni: 'var' }, 'yok']) assert.equal(refusesCampaigns(f), false);
    // İki ayrı `or` süzgeci birbirini ezmez, ikisi de adrese yazılır
    const url = new PostgrestClient('http://x').from('customers').select('id').or(CAMPAIGN_OK).or('winback_sent_at.is.null').url;
    assert.deepEqual(url.searchParams.getAll('or'), ['(custom_fields->>kampanya_izni.is.null,custom_fields->>kampanya_izni.neq.yok)', '(winback_sent_at.is.null)']);
    // Kartın yazdığı alanla aynı ad
    assert.match(read('src/lib/musteriKartligi.ts'), /permit: 'kampanya_izni'/);
});
test('kampanya izni: özledik, yenileme, bakım ve randevu daveti dört yerde de bakar', () => {
    const remind = read('supabase/functions/remind/index.ts'), part = (from, to) => remind.slice(remind.indexOf(from), remind.indexOf(to));
    assert.match(part('// ── Dönüş (recall)', '// ── Google değerlendirme'), /\.or\(CAMPAIGN_OK\)/);
    assert.match(part('// ── "Sizi özledik"', '// ── Biten pakete'), /\.or\(CAMPAIGN_OK\)/);
    const renewal = part('// ── Biten pakete', '// Bu işletmenin turu bitti');
    assert.match(renewal, /select\('id, name, phone, custom_fields'\)/);
    assert.match(renewal, /if \(refusesCampaigns\(cust\.custom_fields\)\) continue;/);
    const scheduler = read('supabase/functions/wa-scheduler/index.ts').split('async function runRebook')[1];
    assert.ok(scheduler.indexOf('refusesCampaigns(c?.custom_fields)') < scheduler.indexOf("'rebook');"), 'göndermeden önce');
    assert.match(read('supabase/functions/whatsapp-proxy/index.ts'), /\(kind === 'winback' \|\| kind === 'rebook'\) && refusesCampaigns\(customer\?\.custom_fields\)/);
});
test('proxy: müşteriye özel türler müşterisiz, ziyaretsiz ya da mesajda yazmayan kodla gitmez', () => {
    const src = read('supabase/functions/whatsapp-proxy/index.ts'), send = src.slice(src.indexOf("if (action === 'send')"), src.indexOf('const evo = await evolution(admin);\n        if (!evo) return'));
    assert.deepEqual([...CLIENT_KINDS].sort(), ['review', 'satisfaction', 'winback']);
    assert.match(send, /if \(!customerId\) return json\(\{ error: 'customer_required' \}, 400\);/);
    assert.match(send, /kind !== 'winback' \|\| !text\.includes\(offer\.code\)/);
    assert.match(send, /kind !== 'winback' && !body\.reservationId/);
    assert.match(send, /kind === 'satisfaction' && !featureOn\(org, 'scheduler_v2', false\)/, 'cevabı okuyan yoksa sorulmaz');
    assert.ok(send.indexOf('sendToClient(admin') < send.indexOf('const res = await deliver();'));
    // Üçü de kotaya girer: panelden sınırsız tanıtım gönderilemez
    const free = read('supabase/functions/_shared/wa.ts').match(/UNMETERED[^=]*= new Set\(\[([^\]]+)\]/)[1];
    for (const k of CLIENT_KINDS) assert.ok(!free.includes(`'${k}'`), k);
});
