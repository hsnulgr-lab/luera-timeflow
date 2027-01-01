import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCustomerRows, readOldVisitRows, readSentRows, readVisitRows } from '../src/lib/musteriOkuma.ts';
import { filledText, healthNotes } from '../src/lib/saglikNotu.ts';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** Gerçek sunucu gibi davranan küçük istemci: bir istekte en çok 1000 satır, uzun kimlik listesine 414. */
function fakeDb(tables) {
    const calls = [];
    const from = (table) => {
        const call = { table, eq: {}, order: [], range: null, long: false };
        calls.push(call);
        const tests = [];
        const q = {
            select: () => q,
            eq: (c, v) => { call.eq[c] = v; tests.push((r) => r[c] === v); return q; },
            in: (c, v) => { if (v.length > 200) call.long = true; tests.push((r) => v.includes(r[c])); return q; },
            not: (c) => { tests.push((r) => r[c] != null); return q; },
            lte: (c, v) => { tests.push((r) => r[c] <= v); return q; },
            gte: (c, v) => { tests.push((r) => r[c] >= v); return q; },
            order: (c, o) => { call.order.push([c, o?.ascending !== false]); return q; },
            range: (a, b) => { call.range = [a, b]; return q; },
            then: (ok) => {
                if (call.long) return ok({ data: null, error: { message: 'Request-URI Too Large' } });
                const [a, b] = call.range ?? [0, 999];
                const rows = tables[table].filter((r) => tests.every((t) => t(r)));
                rows.sort((x, y) => { for (const [c, up] of call.order) if (x[c] !== y[c]) return (x[c] > y[c] ? 1 : -1) * (up ? 1 : -1); return 0; });
                return ok({ data: rows.slice(a, Math.min(b, a + 999) + 1), error: null });
            },
        };
        return q;
    };
    return { db: { from }, calls };
}
const no = (n) => String(n).padStart(6, '0');
const customers = (n, org = 'org1', active = true) => Array.from({ length: n }, (_, i) => ({ id: `${org}-${active ? 'm' : 'a'}${no(i)}`, organization_id: org, is_active: active, created_at: '2026-05-01' }));

test('1.240 müşteri: hepsi okunur, aynı anda eklenenler sayfa sınırında kaybolmaz', async () => {
    const { db } = fakeDb({ customers: [...customers(1240), ...customers(30, 'org2'), ...customers(5, 'org1', false)] });
    const { rows, error } = await readCustomerRows(db, 'org1', true);
    assert.equal(error, null);
    assert.equal(rows.length, 1240);
    assert.equal(new Set(rows.map((r) => r.id)).size, 1240);
    assert.equal((await readCustomerRows(db, 'org1', false)).rows.length, 5);
});

test('randevular kimlik listesiyle değil işletmeye göre sorulur; 2.600 randevunun hepsi gelir', async () => {
    const reservations = Array.from({ length: 2600 }, (_, i) => ({ id: `r${no(i)}`, organization_id: 'org1', customer_id: `org1-m${no(i % 640)}`, date: `2026-${String(1 + (i % 12)).padStart(2, '0')}-10` }));
    reservations.push({ id: 'yurume', organization_id: 'org1', customer_id: null, date: '2026-12-01' }, { id: 'baska', organization_id: 'org2', customer_id: 'x', date: '2026-12-01' });
    const { db, calls } = fakeDb({ reservations });
    const { rows, error } = await readVisitRows(db, 'org1');
    assert.equal(error, null);
    assert.equal(rows.length, 2600);
    assert.equal(new Set(rows.map((r) => r.id)).size, 2600);
    assert.equal(calls.length, 3);
    for (const c of calls) {
        assert.equal(c.eq.organization_id, 'org1');
        assert.deepEqual(c.order.at(-1), ['id', true]);
    }
});

test('okuma yarıda kesilirse hata döner, yarım liste tam sanılmaz', async () => {
    let n = 0;
    const page = { select: () => page, eq: () => page, not: () => page, order: () => page, range: () => page, then: (ok) => ok(++n === 1 ? { data: Array.from({ length: 1000 }, () => ({})), error: null } : { data: null, error: { message: 'kesildi' } }) };
    assert.ok((await readVisitRows({ from: () => page }, 'org1')).error);
});

test('müşteri kancası kimlikleri adrese dizmez', () => {
    const hook = read('src/hooks/useCustomers.ts');
    assert.doesNotMatch(hook, /\.in\('customer_id'/);
    assert.match(hook, /readVisitRows<ReservationMetricRow>\(supabase, resolvedOrgId\)/);
    assert.match(hook, /readCustomerRows<CustomerDbRow>\(supabase, resolvedOrgId, true\)/);
});

test('alerji uyarısı: yazılan görünür, "yok" görünmez', () => {
    const c = (customFields) => ({ customFields });
    assert.deepEqual(healthNotes(c({ alerji: ' Fındık yağı ' })), ['Alerji: Fındık yağı']);
    assert.deepEqual(healthNotes(c({ alerji: 'Lateks alerjisi' })), ['Lateks alerjisi']);
    assert.deepEqual(healthNotes(c({ alerji: 'aseton', kronik: 'Tansiyon' })), ['Alerji: aseton', 'Kronik: Tansiyon']);
    for (const v of ['', '  ', 'Yok', 'yok.', 'Alerjisi yok', 'HAYIR', '-', undefined, false]) assert.deepEqual(healthNotes(c({ alerji: v })), [], String(v));
    // "yok" ile başlasa da bilgi taşıyan yazı kaybolmaz
    assert.deepEqual(healthNotes(c({ alerji: 'Yok ama aspirin dokunuyor' })), ['Alerji: Yok ama aspirin dokunuyor']);
    assert.deepEqual(healthNotes(c({ alerji: true })), ['Alerji: var']);
    assert.deepEqual(healthNotes(undefined), []);
    assert.equal(filledText(c({ cilt_tipi: 'Hassas' }), 'cilt_tipi'), 'Hassas');
});

test('eski ziyaretler: 90 günden öncesi, yalnız bitenler, hepsi sayfalı okunur', async () => {
    const row = (i, o = {}) => ({ id: `r${no(i)}`, organization_id: 'org1', customer_id: 'm1', status: 'completed', date: '2026-08-01', ...o });
    const reservations = [...Array.from({ length: 2400 }, (_, i) => row(i)), row(9001, { date: '2026-10-04' }), row(9002, { status: 'cancelled' }), row(9003, { customer_id: null }), row(9004, { organization_id: 'org2' }), row(9005, { date: '2026-10-03' })];
    const { db, calls } = fakeDb({ reservations });
    const { rows, error } = await readOldVisitRows(db, 'org1', '2026-10-03');
    assert.equal(error, null);
    assert.equal(rows.length, 2401);
    assert.equal(calls.length, 3);
});

test('giden mesajlar: gelenler, gitmeyenler ve randevu onayları sayılmaz', async () => {
    const m = (i, o = {}) => ({ id: `w${no(i)}`, organization_id: 'org1', direction: 'out', kind: 'manual', status: 'sent', created_at: '2026-12-01T10:00:00Z', ...o });
    const { db } = fakeDb({ wa_message_log: [...Array.from({ length: 1100 }, (_, i) => m(i)), m(9001, { direction: 'in' }), m(9002, { status: 'failed' }), m(9003, { kind: 'confirmation' }), m(9004, { created_at: '2026-01-01T10:00:00Z' }), m(9005, { organization_id: 'org2' })] });
    assert.equal((await readSentRows(db, 'org1', ['manual', 'winback'], '2026-07-01')).rows.length, 1100);
});

test('müşteri kartı: alerji kapalı kartta da açık kartta da görünür, salonun notu gizlenmez', () => {
    const own = read('src/lib/musteriKartligi.ts'), card = read('src/components/musteriler/MusteriKarti.tsx');
    assert.match(own, /health: healthNotes\(c\), pregnant: f\.hamilelik === true/);
    for (const list of ['Kartlik', 'Rehber']) assert.match(read(`src/components/musteriler/${list}.tsx`), /tag = warningTag\((k|x), ctx\.hidden\)/, list);
    assert.match(card, /<Warning k=\{k\} hidden=\{hidden\} \/>/);
    assert.match(card, /label="Not" value=\{k\.note\} none="Not yok"/);
    // Ortak ekranda yazının kendisi gizlenir, uyarı olduğu yine görünür
    assert.match(read('src/components/musteriler/parcalar.tsx'), /hidden \? <b>Sağlık uyarısı var, ortak ekranda gizli<\/b>/);
});
