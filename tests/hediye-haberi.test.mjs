/**
 * Kasa'daki "hediye hak etti" haberi gerçek damga sayısını söyler (2027-01-01).
 *
 * Damgayı seans bitince veritabanı basar (159). Kasa eskiden ekrandaki sayıya bir
 * ekliyordu: damgası zaten basılmış müşteriye hediye bir ziyaret erken çıkıyordu.
 * Son kısım gerçek Postgres'te (PGlite) gerçek 159 tetikleyicisiyle sınanır.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { giftNews } from '../src/lib/hediyeHaberi.ts';

const PGLITE_DIR = process.env.PGLITE_DIR;
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** supabase.from('customers').select(...).in('id', [...]) yerine geçer */
const dbOf = (answer, seen = []) => ({ from: (table) => ({ select: (cols) => ({ in: async (key, ids) => { seen.push({ table, cols, key, ids }); return answer(ids); } }) }) });
const rows = (...list) => dbOf(() => ({ data: list, error: null }));

test('eşiğin altında susar, eşikte ve üstünde söyler', async () => {
    assert.deepEqual(await giftNews(rows({ name: 'Örnek Bir', loyalty_stamps: 9 }), ['a'], 10), []);
    assert.deepEqual(await giftNews(rows({ name: 'Örnek Bir', loyalty_stamps: 10 }), ['a'], 10), ['Örnek Bir hediye hak etti · 10/10 damga']);
    assert.deepEqual(await giftNews(rows({ name: 'Örnek Bir', loyalty_stamps: 12 }), ['a'], 10), ['Örnek Bir hediye hak etti · 12/10 damga']);
    assert.deepEqual(await giftNews(rows({ name: null, loyalty_stamps: 5 }, { name: 'Örnek İki', loyalty_stamps: null }), ['a', 'b'], 5), ['Müşteri hediye hak etti · 5/5 damga']);
});

test('müşterisi olmayan hesapta okuma yapmaz; okunamazsa susar', async (t) => {
    const seen = [];
    assert.deepEqual(await giftNews(dbOf(() => ({ data: [], error: null }), seen), [], 10), []);
    assert.equal(seen.length, 0);
    const log = t.mock.method(console, 'error', () => {});
    assert.deepEqual(await giftNews(dbOf(() => ({ data: null, error: { message: 'bağlantı yok' } })), ['a'], 10), []);
    assert.equal(log.mock.callCount(), 1);
});

test('gerçek tetikleyiciyle: 9. ziyarette susar, 10.da söyler, seans bitmeden alınan ödemede susar', { skip: !PGLITE_DIR && 'PGLITE_DIR yok' }, async () => {
    const { PGlite } = await import(pathToFileURL(join(PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href);
    const pg = new PGlite();
    await pg.exec(read('tests/sadakat-damgasi-159.test.mjs').match(/const STUB = `([\s\S]*?)`;/)[1].replaceAll('\\$', '$'));
    await pg.exec(read('supabase/029_loyalty.sql'));
    await pg.exec(read('supabase/159_sadakat_damgasi.sql'));
    await pg.exec(`INSERT INTO auth.users(id) VALUES ('00000000-0000-4000-8000-000000000001')`);
    const org = (await pg.query('SELECT id FROM organizations')).rows[0].id;
    const id = (await pg.query(`INSERT INTO customers(organization_id, name) VALUES ($1, 'Örnek Bir') RETURNING id`, [org])).rows[0].id;
    const db = dbOf(async (ids) => ({ data: (await pg.query('SELECT name, loyalty_stamps FROM customers WHERE id = ANY($1::uuid[])', [ids])).rows, error: null }));
    const visit = async (day, status) => (await pg.query(`INSERT INTO reservations(organization_id, customer_id, date, service, status) VALUES ($1, $2, date '2026-01-01' + $3::int, 'Bakım', $4) RETURNING id`, [org, id, day, status])).rows[0].id;

    for (let day = 1; day <= 9; day++) await visit(day, 'completed');
    assert.deepEqual(await giftNews(db, [id], 10), [], 'dokuzuncu seans bitti, ödemesi alındı: hediye yok');
    const tenth = await visit(10, 'confirmed');
    assert.deepEqual(await giftNews(db, [id], 10), [], 'onuncu seansın ödemesi seans bitmeden alındı');
    await pg.query(`UPDATE reservations SET status = 'completed', is_paid = true WHERE id = $1`, [tenth]);
    assert.deepEqual(await giftNews(db, [id], 10), ['Örnek Bir hediye hak etti · 10/10 damga']);
});
