import test from 'node:test';
import assert from 'node:assert/strict';
import {
    boxesOf, buildCard, carryNote, customerInfo, findCards, groupCards, groupOf, isoAt, jobOf, keptRows, liveText,
    looseSessions, monthlyDues, nextSession, readCarry, readSchedule, reasonOf, recordsOf, REASON_TEXT, scheduleNote, todaySession,
} from '../src/lib/paketKarti.ts';
import { packageRights } from '../src/lib/packageRights.ts';

/** Paketler sayfasının seans kartı (Mark 2, 2026-12-31): kutular, sebepler, kayıtlar. */

const TODAY = '2026-12-31';
const NOW = new Date(2026, 11, 31, 14, 35);
const at = (off) => isoAt(off, TODAY);
let n = 0;
const res = (day, over = {}) => ({
    id: `r${++n}`, customerId: 'c1', customerName: 'Ece Yalçın', customerPhone: '05000000000', date: at(day), startTime: '14:00', endTime: '15:00',
    service: 'Cilt bakımı', serviceColor: '#000', status: day < 0 ? 'completed' : 'confirmed', createdAt: at(day), updatedAt: at(day), staffName: 'Elif Demir', ...over,
    customFields: { paket_plan_id: 'p1', ...(day < 0 ? { paket_sayildi: true } : {}), ...over.customFields },
});
const plan = (over = {}) => ({
    id: 'p1', customerId: 'c1', title: 'Cilt bakımı · 6 seans', totalAmount: 6000, status: 'active', createdAt: `${at(-70)}T10:00:00Z`,
    sessionCount: 6, sessionsDone: 0, ...over,
});
const card = (p, linked = [], over = {}) => buildCard({
    plan: p, today: TODAY, now: NOW, customer: { id: 'c1', name: 'Ece Yalçın', phone: '05000000000', customFields: {} }, linked, paid: p.totalAmount,
    seen: null, coming: false, placeOf: () => 'Oda 1', solo: false, full: true, ...over,
});

test('hak sayısı packageRights ile aynı: kullanılan + planlı + boşta = toplam', () => {
    const rows = [res(-40), res(-10), res(3), res(9), res(12, { status: 'cancelled' })];
    const p = plan({ sessionsDone: 2 });
    const c = card(p, rows);
    const r = packageRights(p, rows, TODAY);
    assert.deepEqual([c.total, c.used, c.left, c.free], [6, 2, 4, 2]);
    assert.equal(c.free, r.available);
    assert.equal(c.sessions.length, r.used + r.reserved);
    assert.deepEqual(boxesOf(c).map((b) => b.kind), ['session', 'session', 'session', 'session', 'free', 'free']);
    assert.equal(boxesOf(c)[4].first, true);
});

test('biten ama henüz sayılmamış seans kullanılmış görünür, sayı titremez', () => {
    const c = card(plan({ sessionsDone: 1 }), [res(-9), res(0, { status: 'completed' })]);
    assert.equal(c.used, 2);
    assert.equal(c.left, 4);
    assert.equal(todaySession(c).st, 'done');
    // Paketin hakkı bitmişse fazladan sayılmaz
    assert.equal(card(plan({ sessionCount: 1, sessionsDone: 1, status: 'completed' }), [res(-9), res(0, { status: 'completed' })]).used, 1);
});

test('hakkı elle düzeltilen pakette kutu sayısı hep paketin sayısı', () => {
    const rows = [res(-40), res(-20), res(-10)];
    const lower = card(plan({ sessionsDone: 2 }), rows);
    assert.deepEqual(lower.sessions.map((s) => s.day), [-20, -10]);
    const higher = card(plan({ sessionsDone: 4 }), rows);
    assert.equal(higher.sessions.length, 4);
    assert.equal(higher.sessions[0].plain, 'randevusuz');
    // Hakkı geri verilmiş seans yalnız sayı tutmuyorsa yerine döner
    const back = [res(-40), res(-20, { customFields: { paket_hak_yok: true } })];
    assert.deepEqual(card(plan({ sessionsDone: 1 }), back).sessions.map((s) => s.day), [-40]);
    assert.deepEqual(card(plan({ sessionsDone: 2 }), back).sessions.map((s) => s.day), [-40, -20]);
});

test('90 günden eski paketin eski seansları okunmadan "randevusuz" denmez', () => {
    const p = plan({ sessionsDone: 2, createdAt: `${at(-200)}T10:00:00Z` });
    assert.equal(card(p, [res(-10)], { full: false }).sessions[0].plain, '');
    assert.equal(card(p, [res(-10)], { full: true }).sessions[0].plain, 'randevusuz');
});

test('defterden aktarılan paket: borç kalan paradır, kart asıl fiyatı gösterir', () => {
    const note = carryNote(3, 3000);
    assert.equal(note, 'Defterden aktarıldı: 3 seans kullanılmış, ₺3.000 alınmış');
    assert.deepEqual(readCarry(note), { used: 3, paid: 3000 });
    assert.deepEqual(readCarry(carryNote(0, 0)), { used: 0, paid: 0 });
    assert.equal(readCarry('Müşteri notu'), null);
    const c = card(plan({ totalAmount: 5000, sessionsDone: 3, notes: note, createdAt: `${TODAY}T10:00:00Z` }), [], { paid: 0 });
    assert.deepEqual([c.price, c.debt, c.left], [8000, 5000, 3]);
    assert.deepEqual(c.sessions.map((s) => s.plain), ['defterden', 'defterden', 'defterden']);
    assert.deepEqual(recordsOf(c, [], [], [], TODAY).map((x) => [x.text, x.amount]), [['Defterden aktarıldı, 3 seans kullanılmış', 8000]]);
});

test('taksit günleri notta durur; ödenen para vadeleri sırayla kapatır', () => {
    const dues = monthlyDues(10000, 3, TODAY);
    assert.deepEqual(dues, [{ dueDate: '2027-01-31', amount: 3334 }, { dueDate: '2027-02-28', amount: 3333 }, { dueDate: '2027-03-31', amount: 3333 }]);
    assert.deepEqual(readSchedule(scheduleNote(dues)), dues);
    assert.deepEqual(readSchedule('Taksitle ödeyecek'), []);
    const p = plan({ totalAmount: 9000, notes: scheduleNote([{ dueDate: at(-6), amount: 3000 }, { dueDate: at(24), amount: 3000 }]) });
    // 3.000 peşinat: iki taksit de açık
    const a = card(p, [], { paid: 3000 });
    assert.deepEqual(a.installments.map((x) => x.ok), [false, false]);
    assert.equal(reasonOf(a).key, 'taksit');
    assert.deepEqual(jobOf(a, true), { key: 'ode', label: 'Ödeme al' });
    assert.equal(jobOf(a, false).key, 'planla', 'kasası kapalı salonda ödeme düğmesi yok');
    // Kasadan 4.000 alındı: ilki kapandı, ikincinin 2.000 lirası kaldı
    const b = card(p, [], { paid: 7000, seen: -5 });
    assert.deepEqual(b.installments.map((x) => [x.ok, x.left]), [[true, 0], [false, 2000]]);
    assert.equal(reasonOf(b), null);
});

test('bugünkü seansın düğmesi durumla ilerler', () => {
    const stamp = (h, m) => new Date(2026, 11, 31, h, m).toISOString();
    const day = (over) => card(plan({ sessionsDone: 1 }), [res(-9), res(0, { startTime: '14:30', endTime: '15:30', ...over })]);
    const next = day({ startTime: '15:30', endTime: '16:30' });
    assert.deepEqual([groupOf(next), jobOf(next, true).label, liveText(next, 875).text], ['bugun', 'Geldi', '15:30']);
    const wait = day({ customerArrivedAt: stamp(14, 28) });
    assert.deepEqual([jobOf(wait, true).label, liveText(wait, 875).text], ['İşleme al', '7 dk bekliyor']);
    const act = day({ customerArrivedAt: stamp(14, 28), arrivedAt: stamp(14, 30) });
    assert.deepEqual([jobOf(act, true).label, liveText(act, 875).text], ['İşlemi bitir', '55 dk kaldı']);
    assert.deepEqual(liveText(act, 935), { text: '5 dk aştı', alert: true });
    const done = day({ status: 'completed', customFields: { paket_sayildi: true } });
    assert.equal(liveText({ ...done }, 875).text, 'Bitti');
    const missed = day({ noShowAt: stamp(14, 50) });
    assert.equal(todaySession(missed).missed, true);
    assert.equal(jobOf(missed, true).label, 'Geldi', 'geç gelen yine alınabilir');
});

test('gelmedi: hak düştüyse kutuda, durduysa kayıtta', () => {
    const cut = card(plan({ sessionsDone: 1 }), [res(0, { noShowAt: NOW.toISOString(), customFields: { paket_sayildi: true } })]);
    assert.equal(cut.sessions[0].st, 'no');
    assert.equal(cut.left, 5);
    const kept = res(0, { noShowAt: NOW.toISOString(), customFields: { paket_plan_id: undefined, paket_gelmedi: 'p1' } });
    const c = card(plan(), []);
    assert.equal(c.left, 6);
    assert.deepEqual(recordsOf(c, [], [], keptRows('p1', [kept], TODAY), TODAY).map((x) => x.text), ['Gelmedi, hak duruyor', 'Paket satıldı']);
    // Dün kapatılmamış randevu da görünür: hak sessizce boşa çıkmasın
    const left = keptRows('p1', [res(-1, { status: 'confirmed', customFields: { paket_sayildi: undefined } })], TODAY);
    assert.deepEqual(recordsOf(c, [], [], left, TODAY).map((x) => x.text)[0], 'Randevu kapatılmadı, hak duruyor');
});

test('bağlı olmayan randevu: kaynağı söylenir, kendiliğinden bağlanmaz', () => {
    const plans = [plan({ sessionsDone: 2 }), plan({ id: 'p2', title: 'Lazer bacak · 6 seans' }), plan({ id: 'p3', customerId: 'c2', status: 'completed', sessionsDone: 6 })];
    const free = { paket_plan_id: undefined, paket_sayildi: undefined };
    const wa = res(2, { source: 'whatsapp', customFields: free });
    const web = res(4, { source: 'booking', service: 'Lazer bacak', customFields: free });
    const other = res(5, { service: 'Kaş tasarımı', customFields: free });
    const rows = [wa, web, other, res(1, { customFields: free, status: 'cancelled' }), res(1, { customFields: free, isPaid: true }),
        res(0, { customFields: free, noShowAt: NOW.toISOString() }), res(1, { customFields: free, customerId: 'c2' })];
    const m = looseSessions(plans, rows, TODAY);
    assert.deepEqual([...m].map(([id, x]) => [id, x.r.id, x.from]), [['p1', wa.id, 'WhatsApp’tan alındı'], ['p2', web.id, 'online sayfadan alındı']]);
    const c = card(plans[0], [res(-30), res(-9)], { loose: m.get('p1') });
    assert.deepEqual([reasonOf(c).key, jobOf(c, true).label, groupOf(c)], ['bag', 'Pakete bağla', 'ilgi']);
    // Ödenmemiş ve bağlanmamış biten seans bir hafta aranır
    const done = (d) => looseSessions([plans[0]], [res(d, { customFields: free })], TODAY).get('p1')?.done;
    assert.deepEqual([done(-3), done(-7), done(-8)], [true, true, undefined]);
    // Boşta hak yoksa "bağla" denmez
    assert.notEqual(reasonOf(card(plan({ sessionCount: 2, sessionsDone: 1 }), [res(-9), res(3)], { loose: m.get('p1') }))?.key, 'bag');
});

test('ilgi sebepleri ve sıra', () => {
    const away = card(plan({ sessionsDone: 1 }), [res(-50)]);
    assert.equal(reasonOf(away).key, 'uzak');
    assert.equal(reasonOf(card(plan({ sessionsDone: 1 }), [res(-50)], { coming: true })), null, 'başka iş için gelecekse uzak değil');
    assert.equal(reasonOf(card(plan({ sessionsDone: 1 }), [res(-50)], { seen: -5 })), null, 'başka iş için geldiyse uzak değil');
    const soon = card(plan({ sessionsDone: 1, validUntil: at(9) }), [res(-5)]);
    assert.deepEqual(reasonOf(soon), { key: 'sure', text: 'Süresi doluyor' });
    assert.equal(reasonOf(card(plan({ sessionsDone: 1, validUntil: at(-1) }), [res(-5)])).text, 'Süresi doldu');
    const last = card(plan({ sessionsDone: 5 }), [res(-5)]);
    assert.equal(reasonOf(last).key, 'son');
    assert.equal(reasonOf(card(plan({ sessionCount: 1, sessionsDone: 0, createdAt: `${at(-2)}T10:00:00Z` }))), null, 'tek seanslık pakette "son hak" denmez');
    const done = card(plan({ sessionsDone: 6, status: 'completed' }), [res(-5)]);
    const g = groupCards([away, last, soon, done, card(plan({ status: 'cancelled' }))].map((c, i) => ({ ...c, id: `k${i}` })));
    assert.deepEqual(g.ilgi.map((p) => reasonOf(p).key), ['sure', 'son', 'uzak']);
    assert.deepEqual([g.biten.length, g.suren.length, g.bugun.length], [1, 0, 0]);
});

test('iptal edilmiş paket yalnız aramada çıkar ve geri açılabilir', () => {
    const c = card(plan({ status: 'cancelled' }));
    assert.deepEqual(Object.values(groupCards([c])).flat(), []);
    assert.deepEqual(findCards([c], 'ece'), [c]);
    assert.deepEqual(findCards([c], '000 00'), [c]);
    assert.deepEqual(findCards([c], 'İPEK'), []);
    assert.deepEqual(jobOf(c, true), { key: 'ac', label: 'Paketi geri aç' });
});

test('müşteri pasifse yeni seans ve satış açılmaz', () => {
    assert.equal(jobOf(card(plan(), [], { closed: true }), true), null);
    assert.equal(jobOf(card(plan({ sessionsDone: 6, status: 'completed' }), [], { closed: true }), true), null);
});

test('uzun pakette en çok 12 göz; planlı seans kutusuz kalmaz', () => {
    const rows = Array.from({ length: 11 }, (_, i) => res(-80 + i * 7));
    const cells = (c) => boxesOf(c).reduce((s, b) => s + (b.kind === 'before' || b.kind === 'rest' ? 2 : 1), 0);
    const c = card(plan({ sessionCount: 20, sessionsDone: 11 }), [...rows, res(2), res(9)]);
    assert.ok(cells(c) <= 12);
    assert.deepEqual(boxesOf(c)[0], { kind: 'before', from: 1, to: 9 });
    const seen = (x) => boxesOf(x).filter((b) => b.kind === 'session').map((b) => b.no);
    assert.deepEqual(seen(c), [10, 11, 12, 13]);
    const last = boxesOf(c).at(-1);
    assert.equal(last.to, 20);
    // Bütün haklar bir kez anlatılır
    for (const x of [c, card(plan({ sessionCount: 30, sessionsDone: 0 })), card(plan({ sessionCount: 14, sessionsDone: 1 }), [res(-9), ...Array.from({ length: 12 }, (_, i) => res(i + 1))])]) {
        const all = boxesOf(x).flatMap((b) => ('from' in b ? Array.from({ length: b.to - b.from + 1 }, (_, i) => b.from + i) : [b.no]));
        assert.deepEqual(all, Array.from({ length: x.total }, (_, i) => i + 1));
    }
});

test('kayıtlar: yeniden eskiye, her seans ayrıca yazılmaz', () => {
    const c = card(plan({ sessionsDone: 1, renewalOfferedAt: `${at(-1)}T09:00:00Z` }), [res(-9)]);
    const l = recordsOf(c, [{ amount: 2000, at: `${at(-70)}T10:00:01Z`, method: 'cash', description: 'Cilt · peşinat' }, { amount: 4000, at: `${at(-5)}T10:00:00Z`, method: 'card' }], [
        { kind: 'use', field: 'used', prev: 0, next: 1, reason: 'Seans', at: `${at(-9)}T10:00:00Z` },
        { kind: 'correction', field: 'total', prev: 5, next: 6, reason: REASON_TEXT.add, at: `${at(-3)}T10:00:00Z` },
        { kind: 'correction', field: 'used', prev: 2, next: 1, reason: 'Yanlış basıldı', at: `${at(-2)}T10:00:00Z` },
    ], [], TODAY);
    assert.deepEqual(l.map((x) => x.text), ['Yenileme mesajı gitti', 'Yanlış basıldı (kullanılan 2 → 1)', '1 hak eklendi', 'Ödeme alındı, kart', 'Peşinat ödendi, nakit', 'Paket satıldı']);
});

test('seans notu: sistemin kendi yazdıkları gösterilmez', () => {
    const note = (text) => card(plan({ sessionsDone: 1 }), [res(-9, { notes: text })]).lastNote;
    assert.equal(note('WhatsApp AI randevu'), null);
    assert.equal(note('  '), null);
    assert.deepEqual(note('Hafif kızarıklık oldu.'), { day: -9, text: 'Hafif kızarıklık oldu.' });
    assert.equal(customerInfo({ customFields: { cilt_tipi: 'Hassas', alerji: 'lavanta', hamilelik: false }, notes: 'Ilık su ister.' }), 'Hassas cilt, alerji: lavanta, Ilık su ister');
    assert.equal(customerInfo({ customFields: { alerji: 'Yok' }, notes: '' }), '');
});

test('sıradaki seans: uzman adı tek kişilikte yazılmaz', () => {
    const c = card(plan(), [res(9), res(3)]);
    assert.deepEqual([nextSession(c).day, nextSession(c).who, nextSession(c).where], [3, 'Elif', 'Oda 1']);
    assert.equal(nextSession(card(plan(), [res(3)], { solo: true })).who, '');
});
