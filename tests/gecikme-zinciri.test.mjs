import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { lateChain } from '../src/lib/panelGun.ts';
import { readTold, writeTold } from '../src/lib/gecikmeHaberi.ts';
import { buildRunningLateMessage } from '../src/services/waTemplates.ts';

const D = '2026-12-29';
const at = (hm) => new Date(`${D}T${hm}:00`);
const iso = (hm) => at(hm).toISOString();
const R = (id, a, b, x = {}) => ({ id, customerId: `c-${id}`, date: D, startTime: a, endTime: b, status: 'confirmed', staffId: 's', staffName: 'Seda', ...x });
const go = (hm) => ({ customerArrivedAt: iso(hm), arrivedAt: iso(hm) });
const brief = (list, hm) => lateChain(list, at(hm)).map((x) => [x.r.id, x.wait, x.over]);

test('geç başlayan işlem: sıradaki müşterinin bekleyeceği süre önceden söylenir', () => {
    const list = [R('a', '14:00', '15:00', go('14:25')), R('b', '15:00', '16:00')];
    assert.deepEqual(brief(list, '14:40'), [['b', 25, 0]]);
});

test('zamanında giden, erken başlayan ya da 10 dk altı gecikme uyarı vermez', () => {
    const next = R('b', '15:00', '16:00');
    for (const hm of ['13:50', '14:00', '14:09']) assert.deepEqual(brief([R('a', '14:00', '15:00', go(hm)), next], '14:40'), [], hm);
});

test('aradaki boşluk gecikmeyi yutar', () => {
    assert.deepEqual(brief([R('a', '14:00', '15:00', go('14:25')), R('b', '15:30', '16:00')], '14:40'), []);
});

test('süresi aşan işlemde dakika uydurulmaz; yalnız sırası yakın müşteri söylenir', () => {
    const a = R('a', '13:45', '14:45', go('13:45'));
    assert.deepEqual(brief([a, R('b', '15:00', '16:00')], '14:58'), [['b', null, 13]]);
    assert.deepEqual(brief([a, R('b', '15:30', '16:00')], '14:58'), []);
});

test('salonda bekleyen önce alınır, gecikme sıradakine taşınır', () => {
    const list = [R('a', '13:00', '14:00', go('13:15')), R('w', '14:00', '15:00', { customerArrivedAt: iso('13:55') }), R('b', '15:00', '16:00')];
    assert.deepEqual(brief(list, '14:05'), [['b', 15, 5]]);
});

test('kimlere yazılmaz: iptal, "gelemem" diyen, saati geçip gelmeyen, zaten salonda olan, başka uzmanınki', () => {
    const a = R('a', '14:00', '15:00', go('14:25'));
    for (const x of [{ status: 'cancelled' }, { customerConfirm: 'no' }, { customerId: 'c-a' }, { staffId: 't' }, { staffId: undefined }]) {
        assert.deepEqual(brief([a, R('b', '15:00', '16:00', x)], '14:40'), [], JSON.stringify(x));
    }
    assert.deepEqual(brief([a, R('b', '15:00', '16:00')], '15:02'), []);
});

test('işlemde kimsesi olmayan uzman için uyarı çıkmaz ("Başlat" unutulmuş olabilir)', () => {
    assert.deepEqual(brief([R('w', '14:00', '15:00', { customerArrivedAt: iso('14:00') }), R('b', '15:00', '16:00')], '14:50'), []);
});

test('mesaj: süre biliniyorsa yazar, bilinmiyorsa sayı uydurmaz', () => {
    const p = { customerName: 'Zehra Koç', startTime: '15:00:00', businessName: 'Örnek Salon' };
    const known = buildRunningLateMessage({ ...p, minutes: 25 });
    assert.match(known, /\*Örnek Salon\*.*\*15:00\* randevunuz yaklaşık \*25 dakika\* gecikebilir/);
    assert.match(buildRunningLateMessage({ ...p, minutes: null }), /randevunuz biraz gecikebilir/);
    assert.doesNotMatch(known, /[—–]|undefined|null/);
});

test('"Yazıldı" işareti yalnız bugün geçerli', () => {
    const mem = new Map();
    globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    writeTold('o', D, ['b']);
    assert.deepEqual(readTold('o', D), ['b']);
    assert.deepEqual(readTold('o', '2026-12-30'), []);
    assert.deepEqual(readTold('baska', D), []);
    mem.set('timeflow:gecikme:o', 'bozuk{');
    assert.deepEqual(readTold('o', D), []);
    delete globalThis.localStorage;
});

test('panel: tek kişilikte çıkmaz, ad gizlilikte maskelenir', () => {
    const src = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');
    assert.match(src, /solo \? \[\] : lateChain\(todayList, now\)/);
    assert.match(src, /name: mask\(x\.r\.customerName\)/);
    assert.match(src, /items=\{\[\.\.\.lateItems, \.\.\.freedItems, \.\.\.opportunities\]\}/);
});
