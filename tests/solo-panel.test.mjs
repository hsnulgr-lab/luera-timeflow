import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    splitDay, summarizePast, extendInfo, freeGapsOf, fittingServices, dueCustomers, rulerTicks, planAxis, isMissed,
} from '../src/lib/soloPanel.ts';

// Tek kişilik panel · "Şu an" + "Günün planı" (2026-12-26)

const DAY = '2026-12-26';
const at = (hm) => new Date(`${DAY}T${hm}:00`);
const iso = (hm) => at(hm).toISOString();
let n = 0;
const R = (start, end, x = {}) => ({
    id: x.id ?? `r${n++}`, customerId: x.id ?? `c${n}`, customerName: 'Deneme Kişi', customerPhone: '', date: DAY,
    startTime: start, endTime: end, service: 'Cilt bakımı', status: 'confirmed', createdAt: '', ...x,
});
const active = (s, e, x) => R(s, e, { customerArrivedAt: iso(s), arrivedAt: iso(s), ...x });
const till = (s, e, ended, x) => active(s, e, { serviceEndedAt: iso(ended), status: 'completed', ...x });
const paid = (s, e, x) => till(s, e, e, { isPaid: true, ...x });
const HOURS = { open: 600, close: 1140, off: false };
const ids = (xs) => xs.map((r) => r.id);

test('şu an: işlemdeki kişi her şeyin önünde; sıradaki ve katlanan geçmiş ayrılır', () => {
    const d = splitDay([
        paid('10:00', '11:00', { id: 'a' }), till('13:00', '13:45', '13:45', { id: 'b' }),
        active('14:00', '14:45', { id: 'c' }), R('15:00', '15:45', { id: 'd' }), R('17:15', '18:15', { id: 'e' }),
    ], at('14:20'), true);
    assert.equal(d.current.id, 'c');
    assert.equal(d.next.id, 'd');
    assert.deepEqual(ids(d.past), ['a', 'b']);
    assert.deepEqual(ids(d.plan), ['c', 'd', 'e']);
});

test('şu an: kasadaki müşteri bekleyenden önce uğurlanır, yarım saat sonra borca düşer', () => {
    const list = [till('14:00', '14:45', '14:45', { id: 'kasa' }), R('15:00', '15:45', { id: 'bekleyen', customerArrivedAt: iso('14:50') })];
    assert.equal(splitDay(list, at('14:52'), true).current.id, 'kasa');
    assert.equal(splitDay(list, at('14:52'), true).next.id, 'bekleyen');
    const later = splitDay(list, at('15:20'), true);
    assert.equal(later.current.id, 'bekleyen');
    assert.deepEqual(ids(later.past), ['kasa']);
});

test('şu an: kasa kapalı salonda biten iş takılı kalmaz', () => {
    const d = splitDay([till('14:00', '14:45', '14:45', { id: 'a' }), R('15:00', '15:45', { id: 'b' })], at('14:46'), false);
    assert.equal(d.current.id, 'b');
    assert.deepEqual(ids(d.past), ['a']);
});

test('gün sonunda ödenmemiş iş yeniden öne gelir; hiç iş yoksa kart boştur', () => {
    assert.equal(splitDay([till('10:00', '11:00', '11:00', { id: 'a' })], at('18:00'), true).current.id, 'a');
    assert.equal(splitDay([paid('10:00', '11:00')], at('18:00'), true).current, null);
    assert.equal(splitDay([], at('12:00'), true).current, null);
});

test('gelmedi: elle işaretlenen sıradaki olamaz; geç gelen kendini düzeltir', () => {
    const missed = R('15:00', '15:45', { id: 'x', noShowAt: iso('15:10') });
    const d = splitDay([missed, R('17:00', '18:00', { id: 'y' })], at('15:12'), true);
    assert.equal(d.current.id, 'y');
    assert.deepEqual(ids(d.plan), ['x', 'y']);   // saati bitene dek yerinde durur
    assert.equal(isMissed(missed, 912), true);
    assert.equal(isMissed({ ...missed, customerArrivedAt: iso('15:12') }, 912), false);
    assert.equal(isMissed(R('10:00', '11:00'), 720), true);
});

test('iptal edilen randevu ne planda ne boş saat hesabında', () => {
    const list = [R('12:00', '13:00', { status: 'cancelled' })];
    assert.equal(splitDay(list, at('11:00'), true).plan.length, 0);
    assert.deepEqual(freeGapsOf(list, HOURS, 660), [{ id: 'g1140', from: 660, to: 1140 }]);
});

test('geçmiş özeti: gerçek tahsilat, kalan borç ve gelmeyen', () => {
    const a = paid('10:00', '11:00', { id: 'a' }), b = till('12:00', '13:00', '13:00', { id: 'b' }), c = R('13:00', '13:30', { id: 'c' });
    const pay = { a: 800, b: 200 };
    const s = summarizePast([a, b, c], true, () => 900, (r) => pay[r.id] ?? 0);
    assert.deepEqual([s.done, s.missed, s.paid, s.debt, ids(s.open)], [2, 1, 1000, 700, ['b']]);
    assert.equal(summarizePast([a, b, c], false, () => 900, () => 0).debt, 0);
});

test('+5 dk: sıradaki randevuya kadar; yer yoksa kapalı', () => {
    const cur = active('14:00', '14:45', { id: 'c' }), nxt = R('15:00', '15:45', { id: 'd' });
    assert.deepEqual([extendInfo(cur, [cur, nxt], 860).to, extendInfo(cur, [cur, nxt], 860).slack], ['14:50', 15]);
    const full = { ...cur, endTime: '15:00' };
    assert.deepEqual([extendInfo(full, [full, nxt], 860).to, extendInfo(full, [full, nxt], 860).slack], [null, 0]);
    // 12 dakikalık arada son adım 5'e yuvarlanmaz, sınırda durur
    const near = { ...nxt, startTime: '14:48' };
    assert.equal(extendInfo(cur, [cur, near], 860).to, '14:48');
});

test('+5 dk: süre aşıldıysa yeni bitiş şimdiden sonradır; gece yarısı aşılmaz', () => {
    const cur = active('14:00', '14:45');
    assert.equal(extendInfo(cur, [cur], 893).to, '14:55');
    const late = active('23:00', '23:55');
    assert.equal(extendInfo(late, [late], 1430).to, null);
});

test('boş saat: geçmiş ve yarım saatten kısa ara önerilmez, kapalı günde yok', () => {
    const list = [active('14:00', '14:45'), R('15:00', '15:45'), R('17:15', '18:15')];
    assert.deepEqual(freeGapsOf(list, HOURS, 860).map((g) => [g.from, g.to]), [[945, 1035], [1095, 1140]]);
    assert.deepEqual(freeGapsOf(list, { ...HOURS, off: true }, 860), []);
    assert.deepEqual(freeGapsOf([], HOURS, 1130), []);
    // seçim dakika ilerleyince düşmesin
    assert.equal(freeGapsOf([], HOURS, 700)[0].id, freeGapsOf([], HOURS, 731)[0].id);
});

const SVC = [
    { id: '1', name: 'Lazer epilasyon', duration: 45, color: '', recallDays: 30, tags: ['lazer'] },
    { id: '2', name: 'Cilt bakımı', duration: 60, color: '', recallDays: 40 },
    { id: '3', name: 'Uzun bakım', duration: 120, color: '' },
];

test('araya sığan işler: süreye göre süzülür, en çok yapılan başta', () => {
    const gap = { id: 'g', from: 945, to: 1035 };
    const hist = [R('10:00', '11:00'), R('10:00', '11:00'), R('10:00', '11:00', { service: 'Lazer epilasyon' })];
    assert.deepEqual(fittingServices(gap, SVC, hist).map((s) => s.name), ['Cilt bakımı', 'Lazer epilasyon']);
});

test('zamanı gelenler: ileri randevusu, numarası, yasağı ve ziyareti denetlenir', () => {
    const C = (id, x = {}) => ({ id, name: id, phone: '0500 000 00 00', totalReservations: 1, createdAt: '', ...x });
    const visit = (customerId, date, x = {}) => paid('10:00', '11:00', { customerId, date, service: 'Lazer epilasyon', ...x });
    const due = dueCustomers({
        customers: [C('uygun'), C('erken'), C('kayip'), C('randevulu'), C('numarasiz', { phone: '' }),
            C('hamile', { customFields: { hamilelik: true } }), C('gelmedi'), C('paketli')],
        reservations: [
            visit('uygun', '2026-11-22'), visit('erken', '2026-12-20'), visit('kayip', '2026-06-01'),
            visit('randevulu', '2026-11-20'), R('10:00', '11:00', { customerId: 'randevulu', date: '2027-01-05' }),
            visit('numarasiz', '2026-11-20'), visit('hamile', '2026-11-20'),
            R('10:00', '11:00', { customerId: 'gelmedi', date: '2026-11-20', service: 'Lazer epilasyon' }),
            visit('paketli', '2026-11-25'),
        ],
        services: SVC, todayISO: DAY, sector: 'guzellik',
        packageOf: (id) => (id === 'paketli' ? { sessionCount: 6, sessionsDone: 2 } : undefined),
    });
    assert.deepEqual(due.map((d) => [d.customer.id, d.days, d.packageLeft]), [['paketli', 31, 4], ['uygun', 34, 0]]);
});

test('cetvel: dakika başı çizgi, uzatma ayrı renk, uzun aralıkta çizgi sayısı sınırlı', () => {
    const t = rulerTicks({ from: 840, to: 890, now: 860, extFrom: 885 });
    assert.equal(t.length, 51);
    assert.equal(t.findIndex((x) => x.now), 20);
    assert.equal(t.filter((x) => x.tone === 'ext').length, 5);
    const day = rulerTicks({ from: 600, to: 1140, now: 60, mark: [720, 765] });
    assert.ok(day.length <= 63);
    assert.equal(day.some((x) => x.now), false);
    assert.ok(day.some((x) => x.tone === 'mark'));
});

test('eksen: kartlar binişmez, kısa seans okunur, boş gün uzamaz, etiketler çakışmaz', () => {
    const items = [active('14:00', '14:45'), R('15:00', '15:10'), R('17:15', '18:15')];
    const ax = planAxis({ items, gaps: freeGapsOf(items, HOURS, 860), nowMin: 860 });
    assert.equal(ax.y(885) - ax.y(840), 72);
    assert.ok(Math.abs(ax.y(910) - ax.y(900) - 48) < 1e-6);
    let prev = -1;
    for (let m = ax.from; m <= ax.to; m += 5) { assert.ok(ax.y(m) > prev); prev = ax.y(m); }
    const empty = planAxis({ items: [], gaps: freeGapsOf([], HOURS, 600), nowMin: 600 });
    assert.ok(empty.height < 450);
    for (let i = 1; i < empty.hours.length; i++) assert.ok(empty.y(empty.hours[i]) - empty.y(empty.hours[i - 1]) >= 28);
    assert.equal(planAxis({ items: [], gaps: [], nowMin: 0 }).height, 0);
});

test('panel yalnız tek kişilik salonda bağlanır', () => {
    const src = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');
    assert.match(src, /solo \? \(\s*<SoloPanel/);
    assert.match(src, /Operasyon kontrolü/);   // ekipli yüz yerinde
});
