/**
 * Müşterinin gördüğü sadakat kartı (/kart/<kod> · 2027-01-01).
 * Okuma bellekte küçük bir veritabanıyla ÇALIŞTIRILIR. Bağlantı giriş istemediği
 * için asıl söz şu: kartın üstünde yazanlardan başka hiçbir şey dışarı çıkmaz.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readLoyaltyCard } from '../supabase/functions/loyalty-card/oku.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const T1 = '11111111-1111-4111-8111-111111111111', T2 = '22222222-2222-4222-8222-222222222222';

/** İstenen sütunları döndürür; `asked` hangi tablodan ne sorulduğunu tutar. */
function fakeDb(tables, broken) {
    const asked = [];
    const from = (name) => {
        const where = []; let cols = [];
        const run = () => {
            if (broken === name) return { data: null, error: { code: '08006' } };
            const row = (tables[name] ?? []).find((r) => where.every(([c, v]) => r[c] === v));
            return { data: row ? Object.fromEntries(cols.map((c) => { assert.ok(c in row, `${name}.${c} yok`); return [c, row[c]]; })) : null, error: null };
        };
        const q = {
            select: (s) => { cols = s.split(',').map((c) => c.trim()); asked.push([name, cols]); return q; },
            eq: (c, v) => { where.push([c, v]); return q; }, order: () => q, limit: () => q, maybeSingle: async () => run(),
        };
        return q;
    };
    return { from, asked };
}
const customer = (over = {}) => ({
    loyalty_token: T1, organization_id: 'o1', name: 'Derya Örnek', loyalty_stamps: 6,
    id: 'c1', phone: '05000000001', email: 'x@y', notes: 'özel not', custom_fields: { alerji: 'lateks' }, last_visit: '2026-12-01', ...over,
});
const salon = (over = {}) => ({
    customers: [customer(over.customer)],
    organizations: [{ id: 'o1', owner_id: 'u1', name: 'Kayıt Adı', slug: 'ornek', logo_url: null, ...over.org }],
    settings: [{ organization_id: 'o1', user_id: 'u1', business_name: 'Örnek Güzellik', loyalty_enabled: true, loyalty_threshold: 8, loyalty_reward: 'Cilt bakımı', ...over.settings }],
    app_secrets: over.secrets ?? [], org_entitlement: over.entitlement ?? [],
});
const open = (over, token = T1, broken) => readLoyaltyCard(fakeDb(salon(over), broken), token);

test('kartta yalnız üstünde yazanlar var', async () => {
    const db = fakeDb(salon());
    const card = await readLoyaltyCard(db, T1);
    assert.deepEqual(card, { salon: 'Örnek Güzellik', logoUrl: null, name: 'Derya', stamps: 6, need: 8, reward: 'Cilt bakımı', bookSlug: 'ornek' });
    assert.doesNotMatch(JSON.stringify(card), /0500|Örnek"|not|lateks|c1|o1|u1/);
    // Gizli alanlar sunucuya bile sorulmuyor
    assert.deepEqual(db.asked.find(([t]) => t === 'customers')[1], ['organization_id', 'name', 'loyalty_stamps']);
});

test('yanlış kod, olmayan kart ve kapalı kart aynı cevabı alır', async () => {
    for (const bad of ['', 'abc', null, undefined, 5, { eq: 1 }, `${T1}'--`, `${T1} `]) {
        const db = fakeDb(salon());
        assert.equal(await readLoyaltyCard(db, bad), null);
        assert.equal(db.asked.length, 0, 'kod biçimi bozuksa veritabanına gidilmez');
    }
    assert.equal(await open({}, T2), null);
    assert.equal(await open({ settings: { loyalty_enabled: false } }), null);
    assert.equal(await open({ settings: { loyalty_enabled: null } }), null);
});

test('veritabanı okunamazsa "kart yok" denmez', async () => {
    for (const table of ['customers', 'organizations', 'settings']) await assert.rejects(() => open({}, T1, table), undefined, table);
});

test('ad, damga ve hediye: eksik ve taşan değerler', async () => {
    assert.equal((await open({ customer: { name: 'Geçici / Walk-in' } })).name, null);
    assert.equal((await open({ customer: { name: null } })).name, null);
    assert.equal((await open({ customer: { name: '  ilknur  deneme' } })).name, 'İlknur');
    assert.equal((await open({ customer: { loyalty_stamps: 11 } })).stamps, 8);
    assert.equal((await open({ customer: { loyalty_stamps: null } })).stamps, 0);
    const empty = await open({ settings: { business_name: '', loyalty_threshold: null, loyalty_reward: '' } });
    assert.deepEqual([empty.salon, empty.need, empty.reward], ['Kayıt Adı', 10, 'Ücretsiz hizmet']);
});

test('aboneliği biten salonda kart açılır, yalnız "Randevu al" çıkmaz', async () => {
    const secrets = [{ key: 'ENTITLEMENT_ENFORCE', value: 'true' }];
    const row = (state, at) => [{ organization_id: 'o1', state, plan: 'pro', cycle: null, trial_ends_at: null, expires_at: at, grace_until: null }];
    const ended = await open({ secrets, entitlement: row('locked', '2020-01-01T00:00:00Z') });
    assert.deepEqual([ended.stamps, ended.bookSlug], [6, null]);
    assert.equal((await open({ secrets, entitlement: row('active', '2099-01-01T00:00:00Z') })).bookSlug, 'ornek');
    assert.equal((await open({ org: { slug: null } })).bookSlug, null);
});

test('sayfa giriş kapısının dışında, sunucu işlevi girişsiz çağrılabilir', () => {
    assert.match(read('src/App.tsx'), /<Route path="\/kart\/:token" element=\{<LoyaltyCardPage \/>\} \/>/);
    assert.match(read('supabase/config.toml'), /\[functions\.loyalty-card\]\nverify_jwt = false/);
    const page = read('src/pages/public/LoyaltyCardPage.tsx');
    assert.match(page, /name="robots" content="noindex"/);
    assert.match(page, /import type \{ LoyaltyCard \} from '@shared\/sadakatKarti';/);
});

test('zemin açıkta krem, koyuda siyah: uygulamanın satır içi teması ezemez', () => {
    // ThemeProvider telefonda da html/body'ye satır içi renk yazar; !important
    // olmadan koyu görünümde krem yazı krem zeminde kalıyordu (2027-01-01).
    assert.match(read('src/mobile/theme.ts'), /document\.body\.style\.backgroundColor = bg/);
    const css = read('src/pages/public/loyaltyCard.css');
    const [light, dark] = css.split('@media (prefers-color-scheme: dark)');
    for (const [part, color] of [[light, '#F3ECE0'], [dark, '#120E08']]) {
        assert.ok(part.includes(`html:has(.sk-page), html:has(.sk-page) body { background: ${color} !important; }`), color);
        assert.ok(part.includes(`--pg: ${color};`), 'delikler zeminle aynı renk');
    }
});

const PGLITE_DIR = process.env.PGLITE_DIR;
test('göç 160: var olan müşteriler ayrı kod alır, yenisi kendiliğinden; iki kez çalışır', { skip: !PGLITE_DIR && 'PGLITE_DIR yok' }, async () => {
    const { PGlite } = await import(pathToFileURL(join(PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href);
    const db = new PGlite(), m160 = read('supabase/160_sadakat_karti_baglantisi.sql');
    await db.exec(`CREATE TABLE customers (id int PRIMARY KEY, name text); INSERT INTO customers SELECT n, 'm' || n FROM generate_series(1, 500) n;`);
    await db.exec(m160);
    const codes = async () => (await db.query('SELECT loyalty_token AS t FROM customers ORDER BY id')).rows.map((r) => r.t);
    const first = await codes();
    assert.equal(new Set(first).size, 500);
    await db.exec(m160);
    await db.exec(`INSERT INTO customers (id, name) VALUES (501, 'yeni')`);
    const then = await codes();
    assert.deepEqual(then.slice(0, 500), first, 'gönderilmiş bağlantı değişmez');
    assert.match(then[500], /^[0-9a-f-]{36}$/);
    await assert.rejects(db.exec(`INSERT INTO customers (id, loyalty_token) VALUES (502, '${first[0]}')`), /unique/i);
});
