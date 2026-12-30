import assert from 'node:assert/strict';
import test from 'node:test';
import {
    NONE, actionOf, axisOf, changedSince, daySegments, firstOpening, fitName, fitService, fitWords, hiddenName, inversePatch,
    nextNote, opsItem, phoneText, planMove, planOfSession, queueOf, slotAt, stackRows, staffChoices, staffNote, stateOf, statusOf,
    timeNote, toHM, toMin, unitBusy, unitChoices, unitLaneNote, unitNote,
} from '../src/lib/cizelge.ts';

// Operasyon kontrolü · Çizelge (2026-12-31). Saatler yatay, uzmanlar satır.
const D = '2026-12-31';   // Perşembe
const at = (hm) => new Date(`${D}T${hm}:00`);
const iso = (hm) => at(hm).toISOString();
let n = 0;
const R = (a, b, x = {}) => ({ id: `r${++n}`, date: D, startTime: a, endTime: b, status: 'confirmed', customerId: 'c1', customerName: 'Ayşe Kaya', service: 'Cilt bakımı', customFields: {}, ...x });
const came = (hm) => ({ customerArrivedAt: iso(hm) });
const began = (hm) => ({ ...came(hm), arrivedAt: iso(hm) });
const ended = (hm, x = {}) => ({ ...began('09:00'), serviceEndedAt: iso(hm), status: 'completed', ...x });
const STAFF = [{ id: 'e', name: 'Elif' }, { id: 'm', name: 'Merve' }, { id: 's', name: 'Seda' }];
const UNITS = [{ id: 'u1', name: 'Ünite 1', capacity: 1, type: 'Ünite' }, { id: 'u2', name: 'Ünite 2', capacity: 1, type: 'Ünite' }, { id: 'k1', name: 'Kabin 1', capacity: 1, type: 'Kabin' }];
const day = (list, hm, x = {}) => ({
    date: D, now: toMin(hm), from: 540, to: 1140, items: list.map((r) => opsItem(r, at(hm))), staff: STAFF, units: UNITS, awayOf: () => null, ...x,
});
const item = (d, r) => d.items.find((i) => i.id === r.id);

test('randevunun durumu paneldeki fazla aynı yerden okunur', () => {
    const now = at('14:35');
    assert.equal(stateOf(R('15:00', '16:00'), now), 'next');
    assert.equal(stateOf(R('14:00', '15:00'), now), 'no');
    assert.equal(stateOf(R('14:00', '15:00', came('14:10')), now), 'wait');
    assert.equal(stateOf(R('14:00', '15:00', began('14:10')), now), 'act');
    assert.equal(stateOf(R('13:00', '14:00', ended('14:00')), now), 'till');
    assert.equal(stateOf(R('13:00', '14:00', ended('14:00', { isPaid: true })), now), 'done');
});

test('durum yazısı: turuncu yalnız normal dışında', () => {
    const d = day([
        R('14:00', '15:00', { staffId: 'e', ...began('14:02') }),
        R('13:00', '14:20', { staffId: 'm', ...began('13:02') }),
        R('14:30', '15:30', { staffId: 's', ...came('14:33') }),
        R('14:30', '15:30', { staffId: 's', ...came('14:20') }),
        R('14:25', '15:00', { staffId: 's' }),
        R('14:30', '15:30', { staffId: 'm' }),
        R('15:00', '15:30', { staffId: 's' }),
        R('17:00', '18:00', { staffId: 's', customerConfirm: 'yes' }),
        R('17:00', '18:00', { staffId: 's' }),
    ], '14:35');
    assert.deepEqual(d.items.map((i) => statusOf(i, d.items, d.now)), [
        { text: '25 dk kaldı', alert: false }, { text: '15 dk aştı', alert: true },
        { text: '2 dk bekliyor', alert: false }, { text: '15 dk bekliyor', alert: true },
        { text: '10 dk gecikti', alert: true }, { text: '5 dk gecikti', alert: true },
        { text: '25 dk sonra', alert: false }, { text: 'Gelirim dedi', alert: false }, { text: 'Planlı', alert: false },
    ]);
});

test('uzmanı uzayan işteyse sıradaki "gecikebilir"; art arda planlı iş uyarı vermez', () => {
    const over = day([R('13:00', '14:00', { staffId: 'e', ...began('13:00') }), R('14:05', '15:00', { staffId: 'e' })], '14:08');
    assert.deepEqual(statusOf(over.items[1], over.items, over.now), { text: 'Gecikebilir', alert: true });
    const tight = day([R('13:00', '14:00', { staffId: 'e', ...began('13:00') }), R('14:00', '15:00', { staffId: 'e' })], '13:40');
    assert.deepEqual(statusOf(tight.items[1], tight.items, tight.now), { text: '20 dk sonra', alert: false });
});

test('sıradaki iş aciliyetle dizilir; kasa kapalıysa "Kasayı aç" yok', () => {
    const list = [
        R('16:30', '17:00', { id: 'uzak' }), R('13:00', '14:20', { id: 'asti', ...began('13:00') }), R('14:00', '15:00', { id: 'suren', ...began('14:00') }),
        R('14:30', '15:00', { id: 'yeni', ...came('14:33') }), R('14:30', '15:00', { id: 'uzun', ...came('14:15') }),
        R('14:25', '15:00', { id: 'geciken' }), R('14:45', '15:00', { id: 'yakin' }), R('13:00', '14:00', { id: 'kasada', ...ended('14:00') }),
        R('10:00', '11:00', { id: 'biten', ...ended('11:00', { isPaid: true }) }), R('13:00', '13:30', { id: 'gelmedi' }),
    ];
    const d = day(list, '14:35');
    assert.deepEqual(queueOf(d.items, d.now, true).map((i) => i.id), ['uzun', 'asti', 'yeni', 'geciken', 'yakin', 'kasada', 'suren', 'uzak']);
    assert.ok(!queueOf(d.items, d.now, false).some((i) => i.id === 'kasada'));
    assert.equal(actionOf('till', false), null);
    assert.equal(actionOf('done', true), null);
});

test('saat ekseni: tek aykırı seans günü esnetmez, piksel ve dakika birbirine döner', () => {
    const segs = daySegments(540, 1140, [{ start: 14, end: 44 }], 600);
    assert.deepEqual(segs.map((s) => [s.kind, toHM(s.from), toHM(s.to)]), [['hours', '00:00', '01:00'], ['gap', '01:00', '09:00'], ['hours', '09:00', '19:00']]);
    const ax = axisOf(segs, 1100);
    assert.equal(Math.round(ax.width), 1100);
    for (const m of [0, 14, 60, 300, 540, 615, 1140]) assert.ok(Math.abs(ax.at(ax.x(m) - (m === 1140 ? 0.001 : 0)) - m) < 0.01, `${m}`);
    assert.ok(ax.at(-5) < ax.from && ax.at(5000) > ax.to);
    // Dar ekranda saat 92 pikselin altına inmez
    assert.equal(axisOf(daySegments(540, 1140, [], 600), 500).width, 920);
});

test('eksen mesaiden taşan işi ve şimdiyi içine alır', () => {
    assert.deepEqual(daySegments(540, 1080, [{ start: 1050, end: 1175 }], 700), [{ kind: 'hours', from: 540, to: 1200 }]);
    assert.deepEqual(daySegments(540, 1080, [], 1100), [{ kind: 'hours', from: 540, to: 1140 }]);
    assert.deepEqual(daySegments(540, 1080, [], 1400), [{ kind: 'hours', from: 540, to: 1080 }]);
});

test('üst üste binen seanslar alt alta, art arda olanlar aynı sırada', () => {
    const { row, rows } = stackRows([{ id: 'a', start: 600, end: 660 }, { id: 'b', start: 630, end: 700 }, { id: 'c', start: 660, end: 720 }, { id: 'd', start: 800, end: 860 }]);
    assert.equal(rows, 2);
    assert.deepEqual([...row], [['a', 0], ['b', 1], ['c', 0], ['d', 0]]);
    assert.equal(stackRows([]).rows, 1);
});

test('taşıma: dolu uzman, izin, mesai dışı ve geçmiş saat geri çevrilir', () => {
    const a = R('15:00', '16:00', { staffId: 'e', resourceId: 'u1' }), b = R('16:00', '17:00', { staffId: 'm', resourceId: 'u2' });
    const d = day([a, b], '14:35', { awayOf: (id) => (id === 's' ? 'izinli' : null) });
    const it = item(d, a);
    const go = (to, by = 'staff') => planMove(d, it, { staffId: 'e', resourceId: 'u1', start: it.start, ...to }, by);
    assert.deepEqual(go({ start: toMin('15:30') }), { ok: true, start: 930, staffId: 'e', resourceId: 'u1' });
    assert.deepEqual(go({ staffId: 'm', start: toMin('16:15') }), { ok: false, reason: 'Merve o saatte dolu' });
    assert.deepEqual(go({ staffId: 's' }), { ok: false, reason: 'Seda izinli' });
    assert.deepEqual(go({ start: toMin('18:30') }), { ok: false, reason: 'Çalışma saati dışında' });
    assert.deepEqual(go({ start: toMin('13:00') }), { ok: false, reason: 'Geçmiş saat' });
    assert.deepEqual(go({}), { ok: false, reason: '' });
});

test('taşıma: uzmanın kendi mesaisi sayılır', () => {
    const wh = [0, 1, 2, 3, 4, 5, 6].map((g) => ({ day: g, dayName: '', start: '09:00', end: '16:00', isOff: false }));
    const a = R('15:00', '16:00', { staffId: 'e' });
    const d = day([a], '14:35', { staff: [STAFF[0], { ...STAFF[1], workingHours: wh }] });
    assert.deepEqual(planMove(d, item(d, a), { staffId: 'm', start: toMin('15:30') }, 'staff'), { ok: false, reason: 'Merve o saatte çalışmıyor' });
    assert.equal(planMove(d, item(d, a), { staffId: 'm', start: 900 }, 'staff').ok, true);
});

test('taşıma: ünitesi doluysa aynı türden boş ünite alınır, ünite satırında alınmaz', () => {
    const a = R('15:00', '16:00', { staffId: 'e', resourceId: 'u1' }), b = R('16:00', '17:00', { staffId: 'm', resourceId: 'u1' });
    const d = day([a, b], '14:35');
    const to = { staffId: 'e', resourceId: 'u1', start: toMin('16:00') };
    assert.deepEqual(planMove(d, item(d, a), to, 'staff'), { ok: true, start: 960, staffId: 'e', resourceId: 'u2' });
    assert.deepEqual(planMove(d, item(d, a), to, 'unit'), { ok: false, reason: 'Ünite 1 o saatte dolu' });
    const c = R('16:00', '17:00', { staffId: 's', resourceId: 'u2' }), full = day([a, b, c], '14:35');
    assert.deepEqual(planMove(full, item(full, a), to, 'staff'), { ok: false, reason: 'Ünite 1 o saatte dolu' });
});

test('yer tutma veritabanıyla aynı: biten ve gelmeyen de saatini tutar, iptal tutmaz', () => {
    const a = R('15:00', '16:00', { staffId: 'e' });
    const to = { staffId: 'm', start: toMin('14:15') };
    for (const [x, ok] of [[ended('14:20'), false], [{}, false], [{ status: 'cancelled' }, true]]) {
        const d = day([a, R('14:00', '15:00', { staffId: 'm', ...x })], '14:35');
        assert.equal(planMove(d, item(d, a), to, 'staff').ok, ok);
    }
});

test('kabin doluyken boş kabinler listelenir, o saatte tutulmuş olan seçilemez', () => {
    const inside = R('14:00', '15:20', { staffId: 'm', resourceId: 'u1', ...began('14:00') });
    const w = R('14:30', '15:30', { staffId: 'e', resourceId: 'u1', ...came('14:25') });
    const later = R('15:00', '16:00', { staffId: 's', resourceId: 'u2' });
    const d = day([inside, w, later], '14:35');
    assert.equal(unitBusy(d, 'u1', w.id)?.id, inside.id);
    assert.equal(unitBusy(d, 'u1', inside.id), null);
    assert.deepEqual(unitChoices(d, item(d, w), true).map((c) => [c.name, c.note, c.disabled]),
        [['Ünite 1', '15:20 boşalır', true], ['Ünite 2', 'O saatte dolu', true], ['Kabin 1', 'Boş', false]]);
    assert.equal(unitBusy({ ...d, units: [{ ...UNITS[0], capacity: 2 }] }, 'u1', w.id), null);
});

test('uzman listesi: kendisi seçili, dolu ve izinli olan kapalı', () => {
    const a = R('15:00', '16:00', { staffId: 'e' }), b = R('15:30', '16:30', { staffId: 'm' });
    const d = day([a, b], '14:35', { awayOf: (id) => (id === 's' ? 'izinli' : null) });
    assert.deepEqual(staffChoices(d, item(d, a)).map((c) => [c.name, c.note, c.disabled, c.current]),
        [['Elif', 'Boş', false, true], ['Merve', 'Dolu', true, false], ['Seda', 'İzinli', true, false]]);
});

test('boş yere basınca saat çeyreğe iner; önceki seansa ve geçmişe düşmez', () => {
    const d = day([R('14:00', '14:50', { staffId: 'e', ...began('14:00') }), R('16:00', '17:00', { staffId: 'e' })], '14:37');
    const e = { id: 'e', by: 'staff' };
    assert.deepEqual(slotAt(d, e, toMin('15:22')), { start: 915, end: 960 });
    assert.deepEqual(slotAt(d, e, toMin('14:55')), { start: 890, end: 935 });
    assert.deepEqual(slotAt(d, { id: 'm', by: 'staff' }, toMin('14:32')), { start: 880, end: 925 });
    assert.equal(slotAt(d, e, toMin('14:40')), 'busy');
    assert.deepEqual(slotAt(d, e, toMin('15:50')), { start: 945, end: 960 });
    const tight = day([R('15:00', '15:50', { staffId: 'e' }), R('16:00', '17:00', { staffId: 'e' })], '14:37');
    assert.equal(slotAt(tight, e, toMin('15:55')), 'busy', '15 dakikadan kısa yer önerilmez');
    assert.equal(slotAt(d, { id: 'm', by: 'staff' }, toMin('10:00')), 'past');
    assert.equal(slotAt({ ...d, awayOf: () => 'izinli' }, { id: 'm', by: 'staff' }, toMin('16:00')), 'closed');
    assert.deepEqual(slotAt(d, { id: NONE, by: 'staff' }, toMin('16:00')), { start: 960, end: 1005 });
});

test('boş yer: her saatte öneri ya boş ve gelecekte ya da hiç yok', () => {
    const list = [R('09:00', '10:10', { staffId: 'e' }), R('10:25', '11:00', { staffId: 'e' }), R('11:05', '12:00', { staffId: 'e' }), R('15:00', '15:45', { staffId: 'e' })];
    for (let now = 540; now < 1140; now += 7) {
        const d = day(list, toHM(now));
        for (let m = 540; m < 1140; m += 3) {
            const s = slotAt(d, { id: 'e', by: 'staff' }, m);
            if (typeof s === 'string') continue;
            assert.ok(s.start > now && s.end - s.start >= 15 && s.end <= 1140, `${toHM(now)} ${toHM(m)}`);
            assert.ok(!d.items.some((i) => i.start < s.end && i.end > s.start), `çakışma ${toHM(now)} ${toHM(m)}`);
        }
    }
});

test('yeni randevu düğmesi ilk boş uzmanı ve saati bulur', () => {
    const d = day([R('14:00', '16:00', { staffId: 'e' }), R('14:00', '15:30', { staffId: 'm' }), R('14:00', '15:00', { staffId: 's' })], '14:35');
    assert.deepEqual(firstOpening(d, 540, 1140), { staffId: 's', start: 900 });
    assert.equal(firstOpening({ ...d, now: 1100 }, 540, 1140), null);
    const units = { ...d, units: [UNITS[0]], items: [...d.items, opsItem(R('15:00', '16:00', { resourceId: 'u1' }), at('14:35'))] };
    assert.deepEqual(firstOpening(units, 540, 1140), { staffId: 'e', start: 960 });
});

test('satır başı: kim ne zamana kadar dolu ya da boş', () => {
    const list = [
        R('14:00', '15:30', { staffId: 'e', resourceId: 'u1', ...began('14:00') }), R('14:00', '14:20', { staffId: 'm', resourceId: 'u2', ...began('14:00') }),
        R('14:30', '15:00', { staffId: 's', resourceId: 'k1', ...came('14:20') }),
    ];
    const d = day(list, '14:35'), hours = { start: '09:00', end: '19:00', isOff: false };
    const note = (id) => staffNote(d, id, at('14:35'), hours, 'seans');
    assert.equal(note('e').words[0], "Dolu · 15:30'a kadar");
    assert.deepEqual(note('m'), { words: ['15 dk aştı'], alert: true });
    assert.equal(note('s').words[0], 'Müşterisi bekliyor');
    assert.equal(staffNote({ ...d, items: [], awayOf: () => 'izinli' }, 'e', at('14:35'), hours, 'seans').words[0], 'Bugün izinli');
    assert.equal(staffNote({ ...d, items: [] }, 'e', at('14:35'), hours, 'seans').words[0], 'Boş · gün sonuna kadar');
    assert.equal(unitLaneNote(d, 'u1', 'seans').words[0], "Dolu · 15:30'a kadar");
    assert.deepEqual(unitLaneNote(d, 'u2', 'seans'), { words: ['15 dk aştı'], alert: true });
    assert.equal(unitLaneNote(d, 'k1', 'seans').words[0], 'Müşterisi bekliyor');
});

test('çubuk: uzmanın sonrası, ünitenin hâli ve saatler', () => {
    const a = R('14:00', '14:30', { staffId: 'e', resourceId: 'u1', ...began('14:03') });
    const b = R('14:30', '15:00', { staffId: 'e', resourceId: 'u1', customerName: 'Ece Yalçın', ...came('14:25') });
    const c = R('16:00', '17:00', { staffId: 'e', customerName: 'Zeynep Karaca' });
    const d = day([a, b, c], '14:35'), show = (x) => x.split(' ')[0];
    assert.deepEqual(nextNote(d, item(d, a), show), { words: ['Sırada Ece', 'Bekleyen var'], alert: true });
    assert.equal(nextNote(d, item(d, c), show).words[0], 'Sırada Ece');
    assert.deepEqual(unitNote(d, item(d, b)), { words: ['Şu an dolu', 'Dolu'], alert: true });
    assert.equal(unitNote(d, item(d, a)).words[0], 'Kullanımda');
    assert.equal(unitNote(d, item(d, c)).words[0], 'Seçilmedi');
    assert.equal(timeNote(item(d, a))[0], 'Başladı 14:03 · Bitiş 14:30');
    assert.equal(timeNote(item(d, b))[0], 'Geldi 14:25 · Randevu 14:30');
});

test('yazı sığmazsa kesilmez, kısa hâli yazılır', () => {
    const px = (t) => t.length * 7;
    assert.equal(fitName('Gülşen Karaağaçlı Yıldırım', 200, px), 'Gülşen Karaağaçlı Yıldırım');
    assert.equal(fitName('Gülşen Karaağaçlı Yıldırım', 70, px), 'Gülşen Y.');
    assert.equal(fitName('Gülşen Karaağaçlı Yıldırım', 45, px), 'Gülşen');
    assert.equal(fitName('Gülşen Karaağaçlı Yıldırım', 20, px), 'GK');
    assert.equal(fitService('Kaş-kirpik laminasyon', 80, px), 'Kaş-kirpik');
    assert.equal(fitService('Kaş-kirpik laminasyon', 40, px), 'Kaş-.');
    assert.equal(fitService('Ağda, Cilt bakımı', 40, px), 'Ağda');
    assert.equal(fitWords(['uzun söz', 'kısa'], 30, px), 'kısa');
    assert.equal(hiddenName('Ayşe Nur Kaya'), 'A••• N•••');
});

test('paket: bağlı olan önce; başka işlemin paketi gösterilmez', () => {
    const P = (id, title, x = {}) => ({ id, customerId: 'c1', title, status: 'active', sessionCount: 8, sessionsDone: 3, ...x });
    const plans = [P('p1', 'Lazer epilasyon · 8 seans'), P('p2', 'Cilt bakımı', { status: 'completed' })];
    assert.equal(planOfSession(plans, R('10:00', '11:00', { service: 'Lazer epilasyon' }))?.id, 'p1');
    assert.equal(planOfSession(plans, R('10:00', '11:00', { service: 'Cilt bakımı' })), undefined);
    assert.equal(planOfSession(plans, R('10:00', '11:00', { service: 'Cilt bakımı', customFields: { paket_plan_id: 'p2' } }))?.id, 'p2');
    assert.equal(planOfSession(plans, R('10:00', '11:00', { customerId: 'c2', service: 'Lazer epilasyon' })), undefined);
});

test('geri al: eski değer yazılır, boş alan null olur; arada değişen seans geri alınmaz', () => {
    const r = R('15:00', '16:00', { staffId: 'e' });
    const patch = { customerArrivedAt: iso('14:55') };
    assert.deepEqual(inversePatch(r, patch), { customerArrivedAt: null });
    assert.deepEqual(inversePatch(r, { startTime: '15:15', endTime: '16:15', staffId: 'm', resourceId: 'u1' }), { startTime: '15:00', endTime: '16:00', staffId: 'e', resourceId: null });
    const written = { ...r, ...patch };
    // Sunucu aynı ânı başka yazımla döndürebilir
    assert.equal(changedSince(written, { ...written, customerArrivedAt: patch.customerArrivedAt.replace('.000Z', '+00:00') }, patch), false);
    assert.equal(changedSince(written, { ...written, arrivedAt: iso('15:00') }, patch), true);
    assert.equal(changedSince(written, { ...written, isPaid: true }, patch), true);
    assert.equal(changedSince(written, { ...written, notes: 'yeni not' }, patch), false);
});

test('silinmiş ünitedeki müşteri kabine alınabilir: ünite dolu sayılmaz', () => {
    const d = day([R('14:00', '15:00', { staffId: 'e', resourceId: 'eski', ...began('14:00') }), R('14:30', '15:30', { staffId: 'm', resourceId: 'eski', ...came('14:30') })], '14:35');
    assert.equal(unitBusy(d, 'eski', d.items[1].id), null);
    assert.equal(unitBusy(d, undefined), null);
});

test('telefon okunur yazılır; tanınmayan numara olduğu gibi kalır', () => {
    for (const raw of ['+905000001008', '905000001008', '05000001008', '5000001008', '0 500 000 10 08']) assert.equal(phoneText(raw), '0500 000 10 08');
    assert.equal(phoneText('+49 30 123456'), '+49 30 123456');
    assert.equal(phoneText(undefined), '');
});
