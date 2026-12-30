import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { arriveSoon, dawn, packageFor, packageName, rightsLeft, rightsRing, salonNote, unitRing } from '../src/lib/uniteHalka.ts';

// "Şu an salonda" halkaları (2026-12-30): kullanıcı üç taslak arasından seçti.
const at = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
const busy = (name, startAt, freeAt) => ({ name, status: 'busy', startAt, freeAt });
const free = (name) => ({ name, status: 'free' });

test('halka kalan süreyi gösterir, son 10 dakikada turuncuya döner', () => {
    const u = busy('Ünite 1', '14:00', '15:00');
    assert.deepEqual(unitRing(u, at('14:15')), { kind: 'busy', left: 45, ratio: 0.75, value: '45', unit: 'dk' });
    assert.equal(unitRing(u, at('14:49')).kind, 'busy');
    assert.equal(unitRing(u, at('14:50')).kind, 'soon');
});

test('süre dolunca halka tam ve turuncu; aşan dakika artıyla yazılır', () => {
    const u = busy('Ünite 1', '14:00', '15:00');
    assert.deepEqual(unitRing(u, at('15:00')), { kind: 'over', left: 0, ratio: 1, value: '0', unit: 'dk' });
    assert.equal(unitRing(u, at('15:03')).value, '+3');
});

test('erken alınan müşteride halka tam doludan taşmaz, son dakikada kaybolmaz', () => {
    const u = busy('Ünite 1', '14:00', '15:00');
    assert.equal(unitRing(u, at('13:40')).ratio, 1);
    assert.ok(unitRing(busy('U', '10:00', '16:00'), at('15:59')).ratio >= 0.02);
});

test('iki saatten uzun süre saatle yazılır, üç haneli dakika halkaya sığmaz', () => {
    const r = unitRing(busy('U', '10:00', '13:00'), at('10:30'));
    assert.deepEqual([r.value, r.unit], ['2,5', 'sa']);
    const o = unitRing(busy('U', '10:00', '11:00'), at('19:00'));
    assert.deepEqual([o.value, o.unit], ['+8', 'sa']);
});

test('boş ve hazırlanan ünitede süre yok', () => {
    assert.equal(unitRing(free('U'), at('10:00')).kind, 'free');
    assert.equal(unitRing({ name: 'U', status: 'prep' }, at('10:00')).kind, 'prep');
});

test('başlık altı: önce süresini aşan, yoksa ilk boşalacak yer', () => {
    const list = [busy('Ünite 1', '14:40', '15:50'), busy('Ünite 2', '14:30', '15:24'), free('Kabin 1'), free('Kabin 2')];
    assert.deepEqual(salonNote(list, at('15:18')), { over: null, rest: 'İlk boşalacak Ünite 2, 6 dk sonra · 2 yer boş' });
    const over = salonNote([...list, busy('Ünite 4', '14:15', '15:15')], at('15:18'));
    assert.deepEqual(over, { over: 'Ünite 4 süresini 3 dk aştı', rest: '2 yer boş' });
    assert.equal(salonNote([busy('Ünite 4', '14:15', '15:18')], at('15:18')).over, 'Ünite 4 süresi doldu');
});

test('başlık altı: hepsi boş, hepsi dolu ve ünitesiz salon', () => {
    assert.deepEqual(salonNote([free('A'), free('B')], at('10:00')), { over: null, rest: 'Bütün yerler boş' });
    assert.equal(salonNote([free('A')], at('10:00')).rest, '1 yer boş');
    assert.equal(salonNote([{ name: 'A', status: 'prep' }], at('10:00')).rest, 'Boş yer yok');
    // Yokluk doluluk değildir
    assert.deepEqual(salonNote([], at('10:00')), { over: null, rest: '' });
});

test('"Geldi" düğmesi son 15 dakikada ve gecikince turuncu', () => {
    assert.equal(arriveSoon('15:30', at('15:14')), false);
    assert.equal(arriveSoon('15:30', at('15:15')), true);
    assert.equal(arriveSoon('15:30', at('15:42')), true);
});

// Buzlu camlı Sıradaki kartı (2026-12-30)
test('güneş 45 dakika kala doğmaya başlar, saatinde tam doğar, gecikince batmaz', () => {
    assert.equal(dawn('15:00', at('12:00')), 0);
    assert.equal(dawn('15:00', at('14:15')), 0);
    assert.equal(dawn('15:00', at('14:30')), 1 / 3);
    assert.equal(dawn('15:00', at('15:00')), 1);
    assert.equal(dawn('15:00', at('15:40')), 1);
});

test('kartta bugünkü işlemin paketi öne geçer, yoksa bitmeye en yakın olan', () => {
    const plan = (title, sessionsDone, sessionCount, more) => ({ customerId: 'z', title, status: 'active', sessionsDone, sessionCount, ...more });
    const agda = plan('Ağda paketi', 1, 6);
    const lazer = plan('Lazer epilasyon · 8 seans', 7, 8);
    assert.equal(packageFor([lazer, agda], 'z', 'Ağda'), agda);
    assert.equal(packageFor([lazer, agda], 'z', 'Manikür, Ağda'), agda);
    assert.equal(packageFor([agda, lazer], 'z', 'Manikür'), lazer);
    assert.equal(packageFor([agda, lazer], 'z', undefined), lazer);
    assert.equal(packageFor([agda], 'baskasi', 'Ağda'), undefined);
    assert.equal(packageFor([plan('Ağda paketi', 6, 6, { status: 'completed' })], 'z', 'Ağda'), undefined);
});

test('paketin kalanı sade yazılır', () => {
    assert.equal(rightsLeft(3, 6), '3 hak kaldı');
    assert.equal(rightsLeft(5, 6), 'Son hak');
    assert.equal(rightsLeft(6, 6), 'Hak bitti');
    assert.equal(rightsLeft(7, 6), 'Hak bitti');
    assert.deepEqual(rightsRing(3, 6), { left: 3, ratio: 0.5, word: 'hak kaldı' });
    assert.deepEqual(rightsRing(7, 8), { left: 1, ratio: 0.125, word: 'son hak' });
    assert.deepEqual(rightsRing(9, 8), { left: 0, ratio: 0, word: 'hak bitti' });
    assert.deepEqual(rightsRing(0, 0), { left: 0, ratio: 0, word: 'hak bitti' });
    assert.equal(packageName('Lazer epilasyon · 8 seans'), 'Lazer epilasyon');
    assert.equal(packageName('Ağda paketi'), 'Ağda paketi');
    assert.equal(packageName('8 seans'), '8 seans');
});

test('"Geldi": kayıt hemen gider, çift basış ve yarım kaydırma işlenmez', () => {
    const kart = readFileSync(new URL('../src/components/dashboard/SalonKartlari.tsx', import.meta.url), 'utf8');
    assert.match(kart, /if \(busyId \|\| leaving\) return;\s*setLeaving\([^;]*;\s*onArrived\(c\.id\);/);
    assert.match(kart, /if \(!slid\.current \|\| e\.detail === 0\) onFire\(\)/);
    // Işık kartın dışına taşar; hidden olsaydı odak kartın içini kaydırırdı
    const css = readFileSync(new URL('../src/components/dashboard/salonKartlari.css', import.meta.url), 'utf8');
    assert.match(css, /\.gz-ops \.sn-card \{[^}]*overflow: clip/);
});
