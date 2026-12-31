import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCustomerRows, readVisitRows } from '../src/lib/musteriOkuma.ts';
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

test('müşteri sayfası: Uygunluk ve Sabit not alerjiye de bakar, salonun notu gizlenmez', () => {
    const page = read('src/pages/BeautyCustomersPage.tsx');
    assert.match(page, /const warnings = \[\.\.\.risks\.map\(\(r\) => r\.label\), \.\.\.health\];/);
    assert.match(page, /dossier\.warnings\.length > 0 \? dossier\.warnings\.join\(' · '\) : 'Bilinen kısıt yok'/);
    assert.match(page, /dossier\.warnings\.length > 0 \? 'Kontrol gerekli' : 'Bilinen kısıt yok'/);
    assert.doesNotMatch(page, /dossier\.risks/);
    assert.match(page, /\(selected\.notes \|\| dossier\.warnings\.length === 0\) && \(/);
    assert.match(read('src/pages/beautyCustomers.css'), /\.tfv2-glance-item\.is-alert span \{[^}]*white-space: normal;/);
});
