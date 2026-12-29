import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { holders, renewalDue, staffAway, staffOnShift, waitAdvice } from '../src/lib/panelGun.ts';
import { WINBACK_REST_DAYS, readWinback, recentlyContacted, stampWinback } from '../src/lib/geriKazan.ts';

// Ekipli panel denetimi 2026-12-29 — her test ekranda görülmüş bir hatanın kilidi.
const D = '2026-12-29';   // Salı
const at = (hm) => new Date(`${D}T${hm}:00`);
const R = (id, a, b, x = {}) => ({ id, date: D, startTime: a, endTime: b, status: 'confirmed', ...x });
const arrived = { customerArrivedAt: at('14:06').toISOString() };
const active = { ...arrived, arrivedAt: at('14:00').toISOString() };
const CAB = [{ id: 'u1', name: 'Ünite 1', status: 'busy' }, { id: 'u4', name: 'Ünite 4', status: 'free' }, { id: 'k3', name: 'Kabin 3', status: 'free' }];

test('uzmanı meşgulse oda önerilmez, uzmanın ne zaman boşalacağı söylenir', () => {
    const w = R('w', '14:00', '15:00', { staffId: 'm', staffName: 'Merve', resourceId: 'k1', ...arrived });
    const busy = R('b', '13:50', '15:20', { staffId: 'm', resourceId: 'u1', ...active });
    assert.deepEqual(waitAdvice(w, [w, busy], CAB, at('14:58')), { kind: 'staff', staffName: 'Merve', endTime: '15:20', over: 0 });
    assert.equal(waitAdvice(w, [w, busy], CAB, at('15:33')).over, 13);
});

test('az sonra dolacak oda önerilmez; işlem süresince boş kalan önerilir', () => {
    const w = R('w', '14:00', '15:00', { staffId: 'm', resourceId: 'u1', ...arrived });
    const inU1 = R('b', '14:00', '15:00', { staffId: 'e', resourceId: 'u1', ...active });
    const soon = R('z', '15:00', '16:00', { staffId: 's', resourceId: 'u4' });
    const list = [w, inU1, soon];
    assert.deepEqual(waitAdvice(w, list, CAB, at('14:58')), { kind: 'move', from: 'Ünite 1', to: 'Kabin 3' });
    const noK3 = [...list, R('q', '15:30', '16:30', { staffId: 't', resourceId: 'k3' })];
    assert.equal(waitAdvice(w, noK3, CAB, at('14:58')).kind, 'cabin');
});

test('uzmanı da odası da boşsa "içeri alın" denir', () => {
    const w = R('w', '14:00', '15:00', { staffId: 'm', resourceId: 'k3', ...arrived });
    assert.deepEqual(waitAdvice(w, [w], CAB, at('14:20')), { kind: 'ready', cabin: 'Kabin 3' });
});

test('yer tutma kuralı veritabanıyla aynı: iptal dışında her kayıt, uç uca değen tutmaz', () => {
    const list = [
        R('a', '14:00', '15:00', { resourceId: 'x' }), R('b', '15:00', '16:00', { resourceId: 'x', status: 'completed' }),
        R('c', '15:00', '16:00', { resourceId: 'x', status: 'cancelled' }), R('d', '15:00', '16:00', { resourceId: 'y' }),
    ];
    assert.deepEqual(holders(list, 'resourceId', 'x', 900, 960).map((r) => r.id), ['b']);
    assert.deepEqual(holders(list, 'resourceId', 'x', 890, 960).map((r) => r.id), ['a', 'b']);
});

test('izinli ve o gün çalışmayan uzman ayrılır; saati tanımsız olan çalışıyor sayılır', () => {
    const wh = (isOff) => [{ day: 2, dayName: 'Salı', start: '12:00', end: '20:00', isOff }];
    assert.equal(staffAway({ id: 'a' }, [{ staffId: 'a', date: D }], D), 'izinli');
    assert.equal(staffAway({ id: 'a' }, [{ staffId: 'a', date: '2026-12-30' }, { staffId: 'b', date: D }], D), null);
    assert.equal(staffAway({ id: 'a', workingHours: wh(true) }, [], D), 'bugün çalışmıyor');
    assert.equal(staffAway({ id: 'a', workingHours: wh(false) }, [], D), null);
    assert.equal(staffOnShift({ workingHours: wh(false) }, D, 11 * 60), false);
    assert.equal(staffOnShift({ workingHours: wh(false) }, D, 12 * 60), true);
    assert.equal(staffOnShift({}, D, 5 * 60), true);
});

test('teklifi giden ya da yenisini alan paket ipucundan düşer', () => {
    const P = (id, x = {}) => ({ id, customerId: 'c' + id, status: 'active', sessionCount: 4, sessionsDone: 4, createdAt: '2026-10-01', ...x });
    const list = [
        P('1'), P('2', { renewalOfferedAt: 'x' }), P('3', { sessionsDone: 3 }), P('4', { sessionCount: 1, sessionsDone: 1 }), P('5', { status: 'cancelled' }),
        P('6'), P('7', { customerId: 'c6', sessionsDone: 0, createdAt: '2026-12-01' }),
    ];
    assert.deepEqual(renewalDue(list).map((p) => p.id), ['1']);
});

test('mesaj atılan müşteri 30 gün dinlenir, geri alınabilir, süresi dolan silinir', () => {
    const mem = new Map();
    globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
    const now = at('12:00');
    const later = (d) => new Date(now.getTime() + d * 86_400_000);
    const log = stampWinback('o', 'a', now, now);
    assert.equal(recentlyContacted(log, 'a', later(WINBACK_REST_DAYS - 1)), true);
    assert.equal(recentlyContacted(log, 'a', later(WINBACK_REST_DAYS + 1)), false);
    assert.deepEqual(Object.keys(stampWinback('o', 'b', later(31), later(31))), ['b']);
    assert.deepEqual(stampWinback('o', 'b', null, later(31)), {});
    assert.deepEqual(readWinback('baska'), {});
    mem.set('timeflow:winback:o', 'bozuk{');
    assert.deepEqual(readWinback('o'), {});
    delete globalThis.localStorage;
});

const src = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/components/dashboard/beautyOps.css', import.meta.url), 'utf8');

test('Gizlilik ipucu satırını ve kart ipucunu da maskeler', () => {
    assert.match(src, /strong\(mask\(late\.r\.customerName\)\)/);
    assert.doesNotMatch(src, /\$\{r\.customerName\} · \$\{st\.text\}/);
});

test('ünite halkası: dolu → içerideki müşteri, boş → o üniteyle yeni seans', () => {
    const kart = readFileSync(new URL('../src/components/dashboard/SalonKartlari.tsx', import.meta.url), 'utf8');
    assert.match(kart, /c\.personId \? onPerson\(c\.personId\) : onFree\(c\.id\)/);
    assert.match(src, /onPerson=\{setSelectedId\}/);
    assert.match(src, /onFree=\{\(resourceId\) => \{ setModalPreset\(\{ date: today, resourceId \}\)/);
});

test('seçim çubuğu yapışkan ve görünmüyorsa oraya kayılır', () => {
    assert.match(css, /\.gz-selbar \{[^}]*position: sticky/);
    assert.match(src, /selbarRef\.current\?\.scrollIntoView/);
});
