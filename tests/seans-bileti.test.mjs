// Seanslar sayfası (güzellik ve estetik): bilet hesabı ve sayfanın sözleri.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    buildBook, choicesFor, dayCounts, emptyText, endedText, findTickets, freeOf, groupKeyOf, groupTickets, jobOf, lastNoteOf, lineOf, matchPlan, mondayOf,
    needsOf, nextOf, openSlots, placeText, recordOf, rightNo, stepsOf, usedPlusPlanned, waitingList, wordsFor,
} from '../src/lib/seansBileti.ts';

const read = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const TODAY = '2026-12-31', NOW = 14 * 60 + 35;   // Perşembe 14:35
const iso = (hm, date = TODAY) => new Date(`${date}T${hm}:00`).toISOString();
const row = (id, o = {}) => ({
    id, customerId: 'c1', customerName: 'Işıl Örnek', customerPhone: '05000000001', date: TODAY, startTime: '15:00', endTime: '15:45', service: 'Cilt bakımı',
    status: 'confirmed', staffId: 's1', resourceId: 'k1', isPaid: false, customFields: {}, createdAt: iso('10:00', '2026-12-20'), ...o,
});
const plan = (o = {}) => ({ id: 'p1', customerId: 'c1', title: 'Lazer', status: 'active', sessionCount: 6, sessionsDone: 2, createdAt: iso('10:00', '2026-10-01'), ...o });
const SERVICES = [{ id: 'h1', name: 'Cilt bakımı', price: 900, duration: 45 }, { id: 'h2', name: 'Lazer', price: 1200, duration: 30 }];
const book = (rows, o = {}) => buildBook({
    rows, plans: [], services: SERVICES, customerById: new Map([['c1', { id: 'c1', name: 'Işıl Örnek', phone: '05000000001', customFields: {} }]]), isArchived: () => false,
    staffName: (r) => (r.staffId ? 'Uzman Bir' : ''), unitName: (r) => (r.resourceId ? 'Kabin 1' : ''), today: TODAY, solo: false, units: true, cashOn: true, ...o,
});
const only = (r, o) => { const b = book([r], o); return [b, b.byId.get(r.id)]; };
const linked = (o = {}) => row('r1', { service: 'Lazer', customFields: { paket_plan_id: 'p1' }, ...o });

test('her durumun tek bir sonraki işi var', () => {
    const job = (o, k) => { const [b, t] = only(row('r1', o), k); return jobOf(b, t)?.label ?? null; };
    assert.equal(job({ status: 'pending' }), 'Onayla');
    assert.equal(job({}), 'Geldi');
    assert.equal(job({ customerArrivedAt: iso('14:30') }), 'İşleme al');
    assert.equal(job({ customerArrivedAt: iso('14:30'), arrivedAt: iso('14:32') }), 'İşlemi bitir');
    assert.equal(job({ status: 'completed' }), 'Kasa’da aç');
    assert.equal(job({ status: 'completed', isPaid: true }), null);
    assert.equal(job({ status: 'cancelled' }), null);
    assert.equal(job({ noShowAt: iso('15:40') }), null);
    // Yarının seansına "Geldi" denmez; dünün açık seansına sonucu yazılır
    assert.equal(job({ date: '2027-01-01' }), null);
    assert.equal(job({ date: '2026-12-30' }), 'Yapıldı yaz');
    // Kasa kullanmayan salonda biten seansın işi biter
    assert.equal(job({ status: 'completed' }, { cashOn: false }), null);
});

test('çoklu hizmet: Kasa hesabı ancak bütün hizmetler bitince açılır', () => {
    const b = book([row('a', { status: 'completed', groupId: 'g' }), row('b', { groupId: 'g', startTime: '15:45', endTime: '16:15' })]);
    assert.equal(jobOf(b, b.byId.get('a')), null);
    const all = book([row('a', { status: 'completed', groupId: 'g' }), row('b', { status: 'cancelled', groupId: 'g' })]);
    assert.equal(jobOf(all, all.byId.get('a')).key, 'kasa');
});

test('eksikler: önemli olan başta, tek kişilikte uzman aranmaz', () => {
    const needs = (o, k) => { const [b, t] = only(row('r1', o), k); return needsOf(b, t, NOW); };
    assert.deepEqual(needs({}), []);
    assert.deepEqual(needs({ startTime: '14:05' }), ['gelen']);
    assert.deepEqual(needs({ startTime: '14:06' }), []);
    assert.deepEqual(needs({ status: 'pending' }), ['onay']);
    assert.deepEqual(needs({ staffId: undefined, resourceId: undefined }), ['uzman']);
    assert.deepEqual(needs({ resourceId: undefined }), ['oda']);
    assert.deepEqual(needs({ resourceId: undefined }, { units: false }), []);
    assert.deepEqual(needs({ staffId: undefined }, { solo: true }), []);
    assert.deepEqual(needs({ date: '2026-12-30' }), ['sonuc']);
    assert.deepEqual(needs({ date: '2026-12-30', status: 'completed' }), ['kasa']);
    assert.deepEqual(needs({ date: '2026-12-30', status: 'completed' }, { cashOn: false }), []);
    // Bugün biten ama ödenmeyen iş listeyi doldurmaz: müşteri hâlâ salonda olabilir
    assert.deepEqual(needs({ status: 'completed' }), []);
});

test('ilgi bekleyenler iki hafta geriye bakar', () => {
    const b = book([row('yeni', { date: '2026-12-17' }), row('eski', { date: '2026-12-16' })]);
    assert.deepEqual(waitingList(b, NOW).map((t) => t.id), ['yeni']);
    assert.equal(groupKeyOf(b, b.byId.get('eski'), NOW), 'ilgi');   // kendi gününde yine görünür
});

test('biletteki cümle', () => {
    const line = (o, k) => { const [b, t] = only(row('r1', o), k); return lineOf(b, t, NOW); };
    assert.deepEqual(line({}), { text: '25 dk sonra' });
    assert.deepEqual(line({ startTime: '16:35', endTime: '17:00' }), { text: '2 sa sonra' });
    assert.deepEqual(line({ startTime: '14:20' }), { text: 'Saati geldi' });
    assert.deepEqual(line({ startTime: '14:00' }), { text: 'Gelen yok, 35 dk', alert: true });
    assert.deepEqual(line({ customerConfirm: 'yes' }), { text: 'Gelirim dedi' });
    assert.deepEqual(line({ customerArrivedAt: iso('14:25') }), { text: '10 dk bekliyor' });
    assert.deepEqual(line({ startTime: '14:00', endTime: '14:45', arrivedAt: iso('14:02') }), { text: '10 dk kaldı' });
    assert.deepEqual(line({ startTime: '13:45', endTime: '14:30', arrivedAt: iso('13:50') }), { text: '5 dk aştı', alert: true });
    assert.deepEqual(line({ status: 'completed' }), { text: 'Ödeme bekliyor' });
    assert.deepEqual(line({ status: 'completed', isPaid: true }), { text: 'Ödendi' });
    assert.deepEqual(line({ status: 'completed' }, { cashOn: false }), { text: 'Bitti' });
    // Dün işlemde kalmış kayıt "1300 dk aştı" demez
    assert.deepEqual(line({ date: '2026-12-30', arrivedAt: iso('15:00', '2026-12-30') }), { text: 'Sonucu yazılmadı', alert: true });
});

test('hak yalnız gerçekten düştüyse yazılır', () => {
    const plans = [plan({ sessionsDone: 3 })];
    const line = (f) => { const [b, t] = only(linked({ status: 'completed', customFields: { paket_plan_id: 'p1', ...f } }), { plans }); return lineOf(b, t, NOW).text; };
    assert.equal(line({ paket_sayildi: true }), '1 hak düştü');
    assert.equal(line({ paket_sayildi: true, paket_hak_yok: true }), 'Hak düşmedi');
    assert.equal(line({}), 'Bitti');
});

test('kaçıncı seans: eski kullanımlar başta, planlılar sırayla', () => {
    const rows = [
        linked({ id: 'a', date: '2026-12-10', status: 'completed', customFields: { paket_plan_id: 'p1', paket_sayildi: true } }),
        linked({ id: 'b' }), linked({ id: 'c', date: '2027-01-28' }),
    ];
    const b = book(rows, { plans: [plan()] }), no = (id) => rightNo(b, b.byId.get(id));
    assert.deepEqual([no('a'), no('b'), no('c')], [2, 3, 4]);   // 1. hak defterden aktarılmış
    assert.equal(freeOf(b, plan()), 2);
    assert.equal(usedPlusPlanned(b, plan()), 4);
    assert.equal(nextOf(b, b.byId.get('b')).id, 'c');
    // Toplamı aşan sıra uydurulmaz
    const full = book(rows, { plans: [plan({ sessionCount: 3, sessionsDone: 2 })] });
    assert.equal(rightNo(full, full.byId.get('c')), null);
});

test('paket önerisi: aynı hizmet, boş hak ve ödenmemiş seans', () => {
    const suggest = (o, p = plan()) => { const [b, t] = only(row('r1', { service: 'Lazer', ...o }), { plans: [p] }); return matchPlan(b, t)?.id ?? null; };
    assert.equal(suggest({}), 'p1');
    assert.equal(suggest({ service: 'Cilt bakımı' }), null);
    assert.equal(suggest({ isPaid: true }), null);
    assert.equal(suggest({ date: '2026-12-30' }), null);
    assert.equal(suggest({}, plan({ sessionsDone: 6 })), null);
    assert.equal(suggest({}, plan({ status: 'cancelled' })), null);
    assert.equal(suggest({ customFields: { paket_plan_id: 'p1' } }), null);
});

test('biten paket seansı sonrakini sordurur, planlıysa susar', () => {
    const done = linked({ status: 'completed', customFields: { paket_plan_id: 'p1', paket_sayildi: true } });
    const [b, t] = only(done, { plans: [plan({ sessionsDone: 3 })] });
    assert.equal(jobOf(b, t).key, 'planla');
    const c = book([done, linked({ id: 'r2', date: '2027-01-28' })], { plans: [plan({ sessionsDone: 3 })] });
    assert.equal(jobOf(c, c.byId.get('r1')), null);
});

test('yol: paketlide son adım hak, ödemelide ödeme, Kasa yoksa dört adım', () => {
    const steps = (o, k) => { const [b, t] = only(row('r1', o), k); return stepsOf(b, t); };
    assert.deepEqual(steps({}).map((s) => s.label), ['Onaylı', 'Geldi', 'İşlem', 'Bitti', 'Ödeme']);
    assert.deepEqual(steps({}).map((s) => s.at), ['simdi', 'bos', 'bos', 'bos', 'bos']);
    assert.equal(steps({}, { cashOn: false }).length, 4);
    assert.deepEqual(steps({ customerArrivedAt: iso('14:30'), arrivedAt: iso('14:33') }).map((s) => [s.sub, s.at]).slice(1, 3), [['14:30', 'ok'], ['14:33', 'simdi']]);
    assert.equal(steps({ status: 'completed' })[4].at, 'simdi');
    assert.equal(steps({ status: 'completed', isPaid: true })[4].label, 'Ödendi');
    const [b, t] = only(linked({ status: 'completed', customFields: { paket_plan_id: 'p1', paket_sayildi: true } }), { plans: [plan()] });
    assert.deepEqual(stepsOf(b, t)[4], { label: 'Hak düştü', sub: undefined, at: 'ok' });
    assert.deepEqual(endedText(only(linked({ noShowAt: iso('15:40') }), { plans: [plan()] })[1]), ['Gelmedi.', 'Paket hakkı duruyor.']);
});

test('gruplar: salondaki, ilgi bekleyen, sırada, biten', () => {
    const b = book([
        row('salon', { startTime: '14:00', customerArrivedAt: iso('14:05') }), row('ilgi', { startTime: '13:00' }), row('sira', { startTime: '16:00' }),
        row('biten', { startTime: '10:00', status: 'completed', isPaid: true }), row('yarin', { date: '2027-01-01', status: 'cancelled' }),
    ]);
    const g = groupTickets(b, NOW, 0, '', false);
    assert.deepEqual(g.map((x) => [x.title, x.list.map((t) => t.id).join()]), [['İlgi bekleyen', 'ilgi'], ['Salonda', 'salon'], ['Sırada', 'sira'], ['Biten', 'biten']]);
    assert.equal(g[3].folded, true);
    assert.deepEqual(groupTickets(b, NOW, 1, '', false).map((x) => x.title), ['İptal']);
    assert.equal(dayCounts(b).get(1), undefined);
    assert.deepEqual(emptyText(b, 2, '', false), ['2 Ocak seans yok', 'Yeni seans ile ekleyebilirsin.']);
});

test('arama: Türkçe harf yazmadan, telefonla ve hizmetle', () => {
    const b = book([row('r1')]), n = (q) => findTickets(b, q).length;
    assert.deepEqual([n('isil'), n('IŞIL'), n('ornek'), n('cilt'), n('0500 000'), n('+90 500'), n('zz'), n('  ')], [1, 1, 1, 1, 1, 1, 0, 1]);
    assert.equal(groupTickets(b, NOW, 0, 'isil', false)[0].title, 'Bugün ve sonrası');
});

test('kayıt: saati bilinmeyene saat uydurulmaz', () => {
    const [b, t] = only(row('r1', { status: 'completed', isPaid: true, source: 'whatsapp', reminder24hSent: true, customerConfirm: 'yes', customerArrivedAt: iso('14:00'), arrivedAt: iso('14:05'), serviceEndedAt: iso('14:30') }));
    assert.deepEqual(recordOf(b, t), [['Kasa', 'Ödendi'], ['Bugün 14:30', 'Bitti'], ['Bugün 14:05', 'İşleme alındı'], ['Bugün 14:00', 'Geldi'], ['30 Aralık', 'Müşteri gelirim dedi'], ['30 Aralık', 'Hatırlatma gitti'], ['20 Aralık', 'WhatsApp’tan alındı']]);
    const [c, u] = only(row('r1'));
    assert.deepEqual(recordOf(c, u), [['20 Aralık', 'Salondan alındı']]);
});

test('yer satırı: tek kişilikte uzman yazılmaz', () => {
    const place = (o, k) => { const [b, t] = only(row('r1', o), k); return placeText(b, t); };
    assert.equal(place({}), 'Uzman Bir, Kabin 1');
    assert.equal(place({ resourceId: undefined }), 'Uzman Bir, kabin yok');
    assert.equal(place({ staffId: undefined, resourceId: undefined }), 'Salondan alındı');
    assert.equal(place({}, { solo: true }), 'Kabin 1');
    assert.equal(place({ resourceId: undefined }, { solo: true, units: false }), 'Salondan alındı');
});

test('estetik kliniği: müşteri yerine danışan, kabin yerine oda', () => {
    const at = (o, k) => only(row('r1', o), { sector: 'estetik', unitName: (r) => (r.resourceId ? 'Oda 1' : ''), ...k });
    const [b, t] = at({ resourceId: undefined });
    assert.equal(placeText(b, t), 'Uzman Bir, oda yok');
    assert.deepEqual(lineOf(b, t, NOW), { text: 'Oda seçilmedi', alert: true });
    assert.equal(placeText(...at({ resourceId: undefined }, { solo: true })), 'Oda yok');
    assert.equal(placeText(...at({ staffId: undefined })), 'Klinikten alındı');
    const [c, u] = at({ customerArrivedAt: iso('14:30'), customerConfirm: 'yes' });
    assert.equal(groupTickets(c, NOW, 0, '', false)[0].title, 'Klinikte');
    assert.ok(recordOf(c, u).some(([, text]) => text === 'Danışan gelirim dedi'));
    assert.doesNotMatch(Object.values(wordsFor('estetik')).join(' '), /müşteri|kabin|salon/i);
    // Öteki sektörlerin "Yeni seans" penceresi aynı kalır
    for (const sector of ['guzellik', 'kuafor', undefined, null]) assert.equal(wordsFor(sector).unit, 'Kabin');
});

test('sektör sözü sayfaya elle yazılmaz', () => {
    const plain = (path) => read(path).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    for (const path of ['pages/BeautyReservationsPage.tsx', 'components/seanslar/SeansKarti.tsx', 'components/seanslar/BiletDestesi.tsx', 'components/seanslar/GunSaat.tsx', 'hooks/useTicketWrites.ts'])
        assert.doesNotMatch(plain(path), /müşteri|kabin|salonda/i, path);
});

test('bağlantıyla gelen bilet, sayfa ölçülmeden açılmaz', () => {
    // Veri önceden yüklüyse bilet ilk çizimde geliyor, sayfanın yeri belli olmadığı için beyaz kalıyordu
    const page = read('pages/BeautyReservationsPage.tsx');
    assert.match(page, /useState<boolean \| null>\(null\)/);
    assert.match(page, /openId=\{openTicket && narrow !== null \? openId : null\}/);
});

test('son not: sistemin yazdığı not sayılmaz', () => {
    const b = book([
        row('a', { date: '2026-12-01', status: 'completed', notes: 'Hassas cilt' }), row('b', { date: '2026-12-10', status: 'completed', notes: 'WhatsApp AI randevu' }), row('c'),
    ]);
    assert.equal(lastNoteOf(b, b.byId.get('c')).id, 'a');
});

test('boş saatler: uzman, kabin, izin ve çalışma saati', () => {
    const hours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '18:00', isOff: day === 0 }));
    const units = [{ id: 'k1', type: 'Oda', capacity: 1 }, { id: 'k2', type: 'Oda', capacity: 1 }], staff = { id: 's1', workingHours: undefined };
    const [, t] = only(row('r1'));
    const at = (o) => openSlots({ t, items: [], day: 1, today: TODAY, now: NOW, hours, step: 30, staff, timeOff: [], units, ...o });
    assert.equal(at().length, 15);   // 10:00 … 17:00; 45 dakikalık seans 17:30'a sığmaz
    assert.equal(at()[0].start, 600);
    assert.ok(at({ day: 0 }).every((s) => s.start >= NOW));
    assert.equal(at({ day: 3 }).length, 0);   // Pazar kapalı
    assert.equal(at({ timeOff: [{ staffId: 's1', date: '2027-01-01' }] }).length, 0);
    const busy = row('x', { date: '2027-01-01', startTime: '12:00', endTime: '13:00', resourceId: 'k2' });
    assert.ok(!at({ items: [busy] }).some((s) => s.start < 780 && s.start + 45 > 720));
    // Kabini başkası tutuyorsa aynı türden boş olan verilir
    const other = row('y', { date: '2027-01-01', startTime: '12:00', endTime: '13:00', staffId: 's2' });
    assert.equal(at({ items: [other] }).find((s) => s.start === 720).unitId, 'k2');
    assert.ok(!at({ items: [other], units: units.slice(0, 1) }).some((s) => s.start === 720));
});

test('uzman ve kabin listesi dolu saati söyler', () => {
    const [, t] = only(row('r1'));
    const items = [row('x', { staffId: 's2', resourceId: 'k2', startTime: '15:30', endTime: '16:30' }), row('i', { staffId: 's1', status: 'cancelled' })];
    const list = choicesFor(t, items, 'staff', [{ id: 's1', name: 'Bir' }, { id: 's2', name: 'İki' }], []);
    assert.deepEqual(list.map((c) => [c.note, c.off]), [['Boş', false], ['15:30–16:30 dolu', true]]);
    assert.equal(choicesFor(t, items, 'unit', [{ id: 'k2', name: 'Kabin 2', capacity: 2 }], [])[0].off, false);
    assert.equal(choicesFor(t, [], 'staff', [{ id: 's1', name: 'Bir' }], [{ staffId: 's1', date: TODAY }])[0].note, 'İzinli');
});

test('hafta pazartesi başlar', () => {
    assert.equal(mondayOf(0, TODAY), -3);   // 31 Aralık 2026 Perşembe
    assert.equal(mondayOf(3, TODAY), -3);
    assert.equal(mondayOf(4, TODAY), 4);
});

// ── Sayfanın sözleri ────────────────────────────────────────────────────────

test('sayfada ödeme yazılmaz; hesap Kasa’da açılır', () => {
    const page = read('pages/BeautyReservationsPage.tsx'), writes = read('hooks/useTicketWrites.ts');
    assert.match(page, /navigate\(`\/kasa\?reservation=\$\{t\.id\}`\)/);
    for (const src of [page, writes]) assert.doesNotMatch(src, /isPaid:|addPayment|EditReservationModal/);
});

test('paket kendiliğinden bağlanmaz, bilette iş düğmesi yazmaz', () => {
    const page = read('pages/BeautyReservationsPage.tsx'), deck = read('components/seanslar/BiletDestesi.tsx');
    assert.equal(page.match(/matchPlan\(book, t\)/g).length, 1);
    assert.match(page, /job === 'bagla'\) \{\s*const p = matchPlan\(book, t\);/);
    assert.doesNotMatch(deck, /jobOf|\.label\}<\/button>/);
});

test('silme sorulur, geri alınamadığı yazılır, hakkın döndüğü okunup söylenir', () => {
    const page = read('pages/BeautyReservationsPage.tsx');
    assert.match(page, /label: 'Evet, kaydı sil', note: 'Geri alınamaz'/);
    assert.match(page, /if \(!await deleteReservation\(t\.id\)\) \{ toast\.error/);
    assert.match(page, /Number\(data\.sessions_done\) < p\.sessionsDone\) say\(.*hak döndü/);
    assert.match(read('hooks/useReservations.ts'), /deleteReservation = useCallback\(async \(id: string\): Promise<boolean>/);
});

test('başka güne alınan seansta eski "Gelirim" cevabı temizlenir', () => {
    assert.match(read('pages/BeautyReservationsPage.tsx'), /if \(t\.r\.customerConfirm\) patch\.customerConfirm = CLEAR;/);
    assert.match(read('hooks/useReservations.ts'), /updates\.customerConfirm !== undefined\) dbUpdates\.customer_confirm = updates\.customerConfirm \?\? null;/);
});

test('stiller yalnız bu sayfada: bütün kurallar .sns altında', () => {
    const css = read('components/seanslar/seanslar.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes [^{]+\{(?:[^{}]*\{[^}]*\})+\s*\}/g, '');
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim()).filter((s) => s && !s.startsWith('@'));
    assert.ok(selectors.length > 150);
    for (const s of selectors) for (const part of s.split(/,(?![^(]*\))/)) assert.match(part.trim(), /^\.sns/, part);
});
