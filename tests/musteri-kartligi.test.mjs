// Müşteriler sayfası (güzellik): gelme düzeni, ilgi bekleyenler, mesajlar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { buildBook } from '../src/lib/seansBileti.ts';
import {
    applyPatch, backPatch, bare, buildClients, clientLine, comingToday, everyone, findClients, firstGroup, groupsOf, habit, heldElsewhere, monthMarks, needing,
    promoWait, rewardText, rhythmText, suggest, toName, typePhone, wasAsked, written, wroteStamp,
} from '../src/lib/musteriKartligi.ts';
import { LOG_KINDS, SEND_KINDS, helloLine, messageText, sentKind, statementText, waKindOf } from '../src/lib/musteriMesaji.ts';
import { isoAt } from '../src/lib/paketKarti.ts';

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const TODAY = '2026-12-31', NOW = 14 * 60 + 35;
const at = (day, hm = '12:00') => new Date(`${isoAt(day, TODAY)}T${hm}:00`).toISOString();
const SERVICES = [{ id: 'h1', name: 'Cilt bakımı', price: 900, duration: 45 }, { id: 'h2', name: 'Lazer', price: 1200, duration: 30 }];
const customer = (id, o = {}) => ({ id, name: `Örnek ${id}`, phone: `0500000${id.slice(1).padStart(4, '0')}`, notes: '', customFields: {}, loyaltyStamps: 0, ...o });
let n = 0;
const res = (customerId, day, o = {}) => ({
    id: `r${++n}`, customerId, customerName: 'x', customerPhone: '', date: isoAt(day, TODAY), startTime: '12:00', endTime: '12:45', service: 'Cilt bakımı',
    status: 'completed', staffId: 's1', isPaid: true, customFields: {}, createdAt: at(day - 5), ...o,
});
const ahead = (id, day, o = {}) => res(id, day, { status: 'confirmed', isPaid: false, ...o });
const plan = (o = {}) => ({ id: 'p1', customerId: 'c1', title: 'Lazer paketi', status: 'active', sessionCount: 6, sessionsDone: 2, totalAmount: 6000, createdAt: at(-60), ...o });
/** Sayfanın okuduğu gibi: son 90 gün ana listeden, öncesi ayrı gelir. */
function clients(customers, rows, o = {}) {
    const { cashOn = true, solo = false, plans = [], ...rest } = o, day = (r) => r.date >= isoAt(-89, TODAY);
    const book = buildBook({
        rows: rows.filter(day), plans, services: SERVICES, customerById: new Map(customers.map((c) => [c.id, c])), isArchived: () => false,
        staffName: () => 'Uzman Bir', unitName: () => '', today: TODAY, solo, units: false, cashOn,
    });
    return buildClients({ customers, book, older: rows.filter((r) => !day(r)), staffName: () => 'Uzman Bir', services: SERVICES, plans, paid: new Map(), sent: [], ratings: [], stamps: null, ...rest });
}
/** Hep aynı aralıkla gelmiş, son gelişi `gone` gün önce olan tek müşteri. */
const regular = (gone, every = 30, o = {}) => clients([customer('c1', o.customer)], [...[4, 3, 2, 1, 0].map((i) => res('c1', -gone - i * every)), ...(o.rows ?? [])], o.input).list[0];
const line = (k) => clientLine(k, TODAY, NOW).text;

test('gecikti ve uzaklaştı müşterinin kendi düzenine göre', () => {
    for (const [gone, state, text] of [[20, 'zamaninda', '10 Ocak gibi beklenir'], [30, 'zamaninda', 'Bugünlerde beklenir'], [37, 'zamaninda', 'Bugünlerde beklenir'], [38, 'gecikti', '8 gün gecikti'], [60, 'gecikti', '30 gün gecikti'], [61, 'uzak', '61 gündür gelmedi']]) {
        const k = regular(gone);
        assert.equal(k.state, state, `${gone}. gün`);
        assert.equal(line(k), text);
        assert.equal(k.reason, state === 'zamaninda' ? null : state);
    }
    // Yedi günde bir gelen 10. günde, doksan günde bir gelen 113. günde gecikir
    assert.equal(regular(10, 7).state, 'gecikti');
    assert.equal(regular(112, 90).state, 'zamaninda');
    assert.equal(regular(113, 90).state, 'gecikti');
});

test('90 günden eski ziyaretler sayılır, aynı gün yapılanlar tek ziyarettir', () => {
    const rows = [-400, -300, -200, -100, -10].map((d) => res('c1', d));
    rows.push(res('c1', -10, { service: 'Lazer', startTime: '13:00', endTime: '13:30' }), res('c1', -300, { service: 'Lazer' }));
    const k = clients([customer('c1')], rows).list[0];
    assert.deepEqual(k.visits.map((v) => v.day), [-400, -300, -200, -100, -10]);
    assert.deepEqual(k.visits.at(-1).services, ['Cilt bakımı', 'Lazer']);
    assert.deepEqual(k.services.map((s) => [s.name, s.count, s.last]), [['Cilt bakımı', 5, -10], ['Lazer', 2, -10]]);
    assert.equal(k.every, 100);
    // İki okumada da gelen satır bir kez sayılır
    const twice = res('c1', -50), book = clients([customer('c1')], [twice], { older: [twice] }).list[0];
    assert.equal(book.visits.length, 1);
    assert.equal(book.visits[0].amount, 900);
});

test('gelmeyen, iptal edilen ve onay bekleyen randevu ziyaret değildir', () => {
    const k = clients([customer('c1')], [res('c1', -20), ahead('c1', -9, { status: 'cancelled' }), ahead('c1', -8, { noShowAt: at(-8, '13:00') }), ahead('c1', 6, { status: 'pending' })]).list[0];
    assert.equal(k.visits.length, 1);
    assert.equal(k.state, 'planli');
});

test('düzeni belli olmayanda salonun ortancası kullanılır ve "günde bir" yazılmaz', () => {
    const b = clients([customer('c1'), customer('c2')], [...[0, 1, 2, 3].map((i) => res('c1', -5 - i * 20)), res('c2', -30), res('c2', -33)]);
    const [a, two] = b.list;
    assert.deepEqual([a.every, a.guess, habit(a)], [20, false, '20 günde bir']);
    assert.deepEqual([two.every, two.guess, habit(two)], [20, true, '']);
    assert.deepEqual(rhythmText(two), ['2 kez geldi', 'son gelişi 30 gün önce']);
    assert.equal(two.state, 'gecikti');
    // Salonda düzeni belli kimse yoksa 30 gün
    assert.equal(clients([customer('c1')], [res('c1', -3)]).list[0].every, 30);
});

test('bir kez gelen müşteri bir hafta dolunca ilgi bekler', () => {
    const once = (d) => clients([customer('c1')], [res('c1', d)]).list[0];
    assert.equal(once(-6).reason, null);
    assert.equal(once(-7).reason, 'yeni');
    assert.equal(line(once(-7)), 'Bir kez geldi, 7 gün oldu');
    assert.equal(once(0).state, 'yeni');
    assert.equal(line(once(0)), 'Bugün geldi');
    assert.equal(line(clients([customer('c1')], []).list[0]), 'Henüz gelmedi');
});

test('randevusu olan gecikmiş sayılmaz; geçmişte sonucu yazılmayan söylenir', () => {
    assert.equal(regular(80, 30, { rows: [ahead('c1', 3, { startTime: '16:30' })] }).reason, null);
    const open = regular(50, 30, { rows: [ahead('c1', -2)] });
    assert.deepEqual([open.state, open.reason, line(open)], ['sonuc', null, '29 Ara sonucu yazılmadı']);
    const now = (o) => line(regular(50, 30, { rows: [ahead('c1', 0, { startTime: '14:30', endTime: '15:30', ...o })] }));
    assert.equal(now({}), 'Bugün 14:30');
    assert.equal(now({ customerArrivedAt: at(0, '14:28') }), '7 dk bekliyor');
    assert.equal(now({ customerArrivedAt: at(0, '14:28'), arrivedAt: at(0, '14:30') }), 'İşlemde, 55 dk kaldı');
});

test('yazılan kişi 14 gün listeden çıkar; gelip gittikten sonra eski mesaj sayılmaz', () => {
    const sent = (day, kind = 'ozledik') => ({ customerId: 'c1', phone: '', kind, at: at(day) });
    const k = (l, gone = 50) => regular(gone, 30, { input: { sent: l } });
    assert.deepEqual([k([sent(-3)]).reason, line(k([sent(-3)]))], [null, '3 gün önce yazıldı']);
    assert.equal(k([sent(-14)]).reason, null);
    assert.equal(k([sent(-15)]).reason, 'gecikti');
    // Değerlendirme isteği kendiliğinden gider: müşteriye yazılmış sayılmaz
    assert.equal(k([sent(-3, 'puan')]).reason, 'gecikti');
    // Mesajdan sonra geldi, yine gecikti
    assert.equal(k([sent(-13)], 10).wrote, null);
});

test('mesaj müşteriye numarasından da bağlanır, aynı mesaj iki kez sayılmaz', () => {
    const c = customer('c1', { phone: '0500 123 45 67', customFields: { son_yazilan: wroteStamp(new Date(at(-2, '10:03')), 'ozledik') } });
    const k = clients([c], [res('c1', -50)], { sent: [{ customerId: null, phone: '905001234567', kind: 'ozledik', at: at(-2, '10:00') }] }).list[0];
    assert.equal(k.sent.length, 1);
    assert.equal(k.wrote, 2);
    // Sunucu kaydında müşteri yazmıyorsa numarası yeter; başkasının numarası bağlanmaz
    const own = (phone) => clients([customer('c1', { phone: '0500 123 45 67' })], [res('c1', -50)], { sent: [{ customerId: null, phone, kind: 'ozledik', at: at(-2) }] }).list[0].wrote;
    assert.deepEqual([own('905001234567'), own('905001234568')], [2, null]);
    // Aynı gün başka tür ya da başka saat ayrı mesajdır
    const two = clients([c], [], { sent: [{ customerId: 'c1', phone: '', kind: 'ozledik', at: at(-2, '18:00') }] }).list[0];
    assert.equal(two.sent.length, 2);
    for (const bad of ['dün ozledik', '2026-12-01T10:00:00Z puan', 5, null]) assert.equal(clients([customer('c1', { customFields: { son_yazilan: bad } })], []).list[0].sent.length, 0, String(bad));
});

test('düşük puan: konuşulunca ya da yine gelince kapanır', () => {
    const k = (rating, fields = {}, last = -10) => clients([customer('c1', { customFields: fields })], [res('c1', last - 30), res('c1', last)], { ratings: [{ id: 'f1', customerId: 'c1', n: rating, comment: ' Geç alındım ', at: at(-5) }] }).list[0];
    assert.deepEqual([k(3).low, k(3).reason, k(3).rating.comment], [true, 'puan', 'Geç alındım']);
    assert.equal(k(4).low, false);
    assert.equal(k(2, { puan_bakildi: 'f1' }).low, false);
    assert.equal(k(2, { puan_bakildi: 'eski' }).low, true);
    assert.equal(k(2, {}, -3).low, false);
    // Düşük puana hazır "özledik" önerilmez, kendi sözünle yazarsın
    assert.equal(suggest(k(2)).kind, 'bos');
    assert.equal(suggest(regular(50)).kind, 'ozledik');
});

test('borç: ödemeler okunamadıysa hiç yazılmaz, kasası kapalı salonda da yazılmaz', () => {
    const c = [customer('c1')], rows = [res('c1', -4, { isPaid: false }), res('c1', -2, { isPaid: false })];
    const k = (o) => clients(c, rows, { plans: [plan()], ...o }).list[0];
    const paid = k({ paid: new Map([['p1', 2000]]) });
    assert.deepEqual(paid.debts.map((d) => [d.amount, d.planId, d.seatId]), [[4000, 'p1', undefined], [1800, undefined, rows[1].id]]);
    assert.deepEqual(paid.account, { total: 6000, paid: 2000, left: 4000 });
    const unread = k({ paid: null });
    assert.deepEqual(unread.debts.map((d) => d.seatId), [rows[1].id]);
    assert.equal(unread.account, null);
    assert.deepEqual(k({ paid: new Map(), cashOn: false }).debts, []);
    assert.deepEqual(k({ paid: new Map([['p1', 6000]]) }).debts.length, 1);
    const off = clients(c, [], { plans: [plan({ status: 'cancelled' })] }).list[0];
    assert.deepEqual([off.debts, off.plans, off.account], [[], [], null]);
});

test('sıra: düşük puan, geciken, bir kez gelen, uzaklaşan; "DUR" yazan sona', () => {
    const c = ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => customer(id, id === 'c5' ? { waOptOut: true } : {}));
    const every = (id, gone) => [0, 1, 2, 3].map((i) => res(id, -gone - i * 30));
    const b = clients(c, [...every('c1', 90), ...every('c2', 50), res('c3', -12), ...every('c4', 20), ...every('c5', 40)], { ratings: [{ id: 'f', customerId: 'c4', n: 2, comment: '', at: at(-19) }] });
    assert.deepEqual(needing(b).map((k) => k.id), ['c4', 'c2', 'c5', 'c3', 'c1']);
    const g = groupsOf(b);
    assert.deepEqual(Object.fromEntries(Object.entries(g).map(([k, l]) => [k, l.length])), { gecikti: 2, uzak: 1, yeni: 1, puan: 1, yazilan: 0 });
    assert.equal(firstGroup(g), 'gecikti');
    assert.equal(firstGroup({ ...g, gecikti: [] }), 'uzak');
    assert.deepEqual(everyone(b, 'son').map((k) => k.id), ['c3', 'c4', 'c5', 'c2', 'c1']);
});

test('yazılanlar: kişi başına son mesaj, sonradan gelen ayrılır', () => {
    const s = (customerId, day) => ({ customerId, phone: '', kind: 'ozledik', at: at(day) });
    const b = clients([customer('c1'), customer('c2'), customer('c3')], [res('c1', -60), res('c1', -12), res('c2', -60), res('c3', -60)], { sent: [s('c1', -40), s('c1', -20), s('c2', -9), s('c3', -46)] });
    assert.deepEqual(written(b).map((w) => [w.k.id, w.m.day, w.came?.day]), [['c2', -9, undefined], ['c1', -20, -12]]);
});

test('bugün gelenler saat sırasında', () => {
    const b = clients([customer('c1'), customer('c2')], [ahead('c1', 0, { startTime: '17:00', endTime: '17:30' }), ahead('c2', 0, { startTime: '15:00', endTime: '15:30' }), ahead('c1', 1)]);
    assert.deepEqual(comingToday(b).map((k) => k.id), ['c2', 'c1']);
});

test('arama: isim önce, sonra numara, hizmet, not ve alerji', () => {
    const b = clients([
        customer('c1', { name: 'Gülşen Örnek', phone: '05001112233' }), customer('c2', { name: 'Ayla Gül' }), customer('c3', { name: 'Ece Deneme', notes: 'gül kokusu istemiyor' }), customer('c4', { name: 'Seda Deneme', customFields: { alerji: 'Fındık' } }),
    ], [res('c3', -3, { service: 'Lazer' })]);
    const ids = (q) => findClients(b, q).map((k) => k.id);
    assert.deepEqual(ids('gul'), ['c1', 'c2', 'c3']);
    assert.deepEqual(ids('GÜLŞEN'), ['c1']);
    for (const q of ['0500 111 22 33', '+90 500 111 22 33', '111 22']) assert.deepEqual(ids(q), ['c1'], q);
    assert.deepEqual(ids('lazer'), ['c3']);
    assert.deepEqual(ids('findik'), ['c4']);
    assert.deepEqual(ids('   '), []);
});

test('numara nasıl yazılırsa yazılsın aynı kişi; yazarken boşluklanır', () => {
    for (const p of ['0500 123 45 67', '+90 500 123 45 67', '905001234567', '5001234567', '00905001234567']) assert.equal(bare(p), '5001234567', p);
    for (const [raw, shown] of [['5', '05'], ['0500123', '0500 123'], ['+905001234567', '0500 123 45 67'], ['05001234567999', '0500 123 45 67'], ['+49 151 234', '+49 151 234'], ['', ''], ['0', '0']]) assert.equal(typePhone(raw), shown, raw);
});

test('kayıt yalnız yazılan alanı değiştirir, geri alma yalnız onu döndürür', () => {
    const c = customer('c1', { notes: 'eski', customFields: { alerji: 'Polen', cilt_tipi: 'Kuru' } });
    const patch = { fields: { yaptirmak_istedigi: 'Lazer', cilt_tipi: undefined } }, { next, change } = applyPatch(c, patch);
    assert.deepEqual(change, { customFields: { alerji: 'Polen', yaptirmak_istedigi: 'Lazer' } });
    assert.equal(next.notes, 'eski');
    // Arada başka cihazdan alerji yazıldı: geri alınca o durur
    const now = { ...next, customFields: { ...next.customFields, alerji: 'Polen, lateks' } };
    assert.equal(heldElsewhere(now, c, patch), false);
    assert.deepEqual(applyPatch(now, backPatch(c, patch)).next.customFields, { alerji: 'Polen, lateks', cilt_tipi: 'Kuru' });
    // Yazdığımız alanın kendisi değiştiyse geri alınmaz
    assert.equal(heldElsewhere({ ...next, customFields: { ...next.customFields, yaptirmak_istedigi: 'Kaş' } }, c, patch), true);
    assert.equal(heldElsewhere({ ...c, phone: '+90 500 000 00 01' }, { ...c, phone: 'x' }, { phone: '0500 000 00 01' }), false);
});

test('mesajlar: beş tür gider, metin tek kaynaktan, kayıttaki tür doğru tanınır', () => {
    assert.deepEqual(SEND_KINDS, ['ozledik', 'indirim', 'randevu', 'puan', 'bos']);
    const m = { customerName: 'Derya Örnek', businessName: 'Örnek Güzellik', service: 'Cilt bakımı', offer: { code: 'KMR7X4', percent: 15 }, reviewUrl: 'https://g.page/r/ornek' };
    const text = messageText('ozledik', m);
    assert.match(text, /Örnek Güzellik/);
    // Gönderdiğimiz "özledik" kayıttan "özledik" olarak okunur
    for (const asks of [true, false]) for (const k of SEND_KINDS) {
        const body = k === 'bos' ? helloLine('Derya Örnek') : messageText(k, { ...m, asks });
        assert.equal(sentKind(waKindOf(k, asks), body), k === 'puan' && !asks ? 'google' : k, `${k} ${asks}`);
        assert.ok(LOG_KINDS.includes(waKindOf(k, asks)), k);
    }
    // Özledik otomatikle aynı türde gider: sunucu 90 gün yeniden göndermez
    assert.equal(waKindOf('ozledik', true), 'winback');
    assert.equal(sentKind('winback', 'Size özel %10 indirim'), 'indirim');
    assert.equal(sentKind('winback', 'Sizi özledik'), 'ozledik');
    assert.equal(sentKind('confirmation', 'x'), null);
    assert.ok(!LOG_KINDS.includes('confirmation'));
    assert.match(statementText('Merhaba', { total: 6000, paid: 1200, left: 4800 }), /toplam ₺6\.000, ödenen ₺1\.200, kalan ₺4\.800\.\n\nDilediğiniz/);
    assert.doesNotMatch(statementText('Merhaba', { total: 6000, paid: 6000, left: 0 }), /Dilediğiniz/);
});

test('indirim mesajı: özledik metni + kod, yüzde ve son gün; özledikte kod yok', () => {
    const m = { customerName: 'Derya Örnek', businessName: 'Örnek Güzellik', offer: { code: 'KMR7X4', percent: 20 } };
    const text = messageText('indirim', m), until = new Date(Date.now() + 30 * 86400_000).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
    assert.ok(text.startsWith(messageText('ozledik', m)));
    for (const part of ['KMR7X4', '20', until]) assert.ok(text.includes(part), part);
    assert.doesNotMatch(messageText('ozledik', m), /KMR7X4|indirim/i);
});

test('değerlendirme mesajı: puan sorusu ya da bağlantı, ziyaretin gününe göre; indirimle karışmaz', () => {
    const m = { customerName: 'Derya Örnek', businessName: 'Örnek Güzellik', reviewUrl: 'https://g.page/r/ornek' };
    for (const asks of [true, false]) for (const [gone, day] of [[0, 'Bugünkü ziyaretiniz için'], [1, 'Dünkü ziyaretiniz için'], [2, '\nZiyaretiniz için'], [40, '\nZiyaretiniz için']]) {
        const text = messageText('puan', { ...m, asks, gone, offer: { code: 'KMR7X4', percent: 20 } });
        assert.ok(text.includes(day), `${asks} ${gone}`);
        assert.equal(text.includes(m.reviewUrl), !asks);
        assert.equal(/1 ile 5/.test(text), asks);
        // Google, yoruma karşılık indirim vermeyi yasaklıyor
        assert.doesNotMatch(text, /indirim|KMR7X4/i);
    }
});

test('önerilen mesaj: uzaklaşana indirim, hakkı durana özledik, yeni gelene değerlendirme', () => {
    const all = { discount: true, rating: true }, pick = (k, can = all) => suggest(k, can);
    assert.deepEqual(pick(regular(70)), { kind: 'indirim', why: '70 gündür gelmedi' });
    assert.equal(pick(regular(70), { rating: true }).kind, 'ozledik', 'Kasa kapalıysa kod okunamaz');
    assert.equal(pick(regular(70, 30, { input: { plans: [plan()] } })).kind, 'ozledik', 'kod paket ödemesinde geçmez');
    assert.equal(pick(regular(50)).kind, 'ozledik');
    assert.deepEqual([0, 1, 2].map((d) => pick(regular(d)).why), ['Bugün geldi', 'Dün geldi', 'İki gün önce geldi']);
    assert.deepEqual([0, 1, 2, 3].map((d) => pick(regular(d)).kind === 'puan'), [true, true, true, false]);
    assert.notEqual(pick(regular(1), { discount: true }).kind, 'puan', 'ne puan sorusu ne Google bağlantısı var');
    // Kendiliğinden gidecekse o gün önerilmez, ertesi gün istenmediyse önerilir
    assert.deepEqual([0, 1].map((d) => pick(regular(d), { ...all, auto: true }).kind === 'puan'), [false, true]);
});

test('değerlendirme: son ziyareti için istendiyse bir daha istenmez, yeni gelişinde yeniden istenir', () => {
    const k = (o, gone = 2) => regular(gone, 30, o), log = (day, kind) => ({ input: { sent: [{ customerId: 'c1', phone: '', kind, at: at(day) }] } });
    assert.equal(wasAsked(k({})), false);
    for (const kind of ['puan', 'google']) {
        assert.equal(wasAsked(k(log(-2, kind))), true, kind);
        assert.equal(wasAsked(k(log(-20, kind))), false, 'önceki ziyareti içindi');
        assert.notEqual(suggest(k(log(-1, kind)), { rating: true }).kind, 'puan');
    }
    assert.equal(wasAsked(k({ input: { ratings: [{ id: 'f1', customerId: 'c1', n: 5, comment: '', at: at(-1) }] } })), true);
    // Hat bağlı değilken istenen de sayılır ve son yazılan mesajı silmez
    const c = k({ customer: { customFields: { yorum_istendi: at(-1), son_yazilan: wroteStamp(new Date(at(-1, '18:00')), 'bos') } } });
    assert.deepEqual([wasAsked(c), c.sent.map((m) => m.kind).sort()], [true, ['bos', 'google']]);
    assert.equal(wasAsked(clients([customer('c1')], []).list[0]), false);
});

test('tanıtım günde bir; özledik ve indirim 24 saat dolmadan gitmez', () => {
    const k = (day, hm, kind) => regular(70, 30, { input: { sent: [{ customerId: 'c1', phone: '', kind, at: at(day, hm) }] } });
    for (const kind of ['ozledik', 'indirim', 'randevu']) assert.match(promoWait(k(0, '09:00', kind), 'indirim', NOW), /^Bugün bir tanıtım/);
    // Dün 18.00'de gitti, şimdi 14.35
    assert.match(promoWait(k(-1, '18:00', 'indirim'), 'ozledik', NOW), /24 saat geçmedi/);
    assert.equal(promoWait(k(-1, '18:00', 'indirim'), 'randevu', NOW), null);
    assert.equal(promoWait(k(-1, '18:00', 'randevu'), 'ozledik', NOW), null);
    assert.equal(promoWait(k(-1, '12:00', 'indirim'), 'ozledik', NOW), null);
    for (const kind of ['bos', 'puan', 'google']) assert.equal(promoWait(k(0, '09:00', kind), 'ozledik', NOW), null, kind);
});

test('ziyaret o günün son randevusunu taşır: değerlendirme ona bağlanır', () => {
    const a = res('c1', -2, { startTime: '10:00', endTime: '10:45' }), b = res('c1', -2, { startTime: '12:00', endTime: '12:30', service: 'Lazer' });
    for (const rows of [[a, b], [b, a]]) assert.equal(clients([customer('c1')], rows).list[0].last.id, b.id);
});

test('sözler', () => {
    for (const [name, to] of [['Derya', 'Derya’ya'], ['Ceren', 'Ceren’e'], ['Buse', 'Buse’ye'], ['Aylin', 'Aylin’e'], ['Nur', 'Nur’a'], ['Gül', 'Gül’e']]) assert.equal(toName(name), to);
    const s = { need: 8, reward: 'Cilt bakımı' };
    assert.deepEqual([8, 7, 3].map((x) => rewardText(x, s)), ['Hediyesi hazır: cilt bakımı', 'Bir ziyaret sonra hediye: cilt bakımı', '5 ziyaret sonra hediye: cilt bakımı']);
    assert.deepEqual(monthMarks(60, 31, TODAY).map((m) => m.label), ['Kas', 'Ara', 'Oca', 'Şub'].slice(0, monthMarks(60, 31, TODAY).length));
});

test('sayfa: ziyaretler okunmadan kimseye "gelmedi" denmez', () => {
    const page = read('pages/BeautyCustomersPage.tsx'), history = read('hooks/useCustomerHistory.ts');
    assert.match(page, /const failed = oldUnread \|\| \(!!unread && !reservations\.length\) \|\| \(!!customersUnread && !allCustomers\.length\);/);
    assert.match(page, /const loading = !failed && \(!history \|\| \(isLoading && !reservations\.length\) \|\| \(customersLoading && !b\.list\.length\)\);/);
    assert.match(page, /retry\(\); if \(unread\) void refetch\(\); if \(customersUnread\) refetchCustomers\(\);/);
    assert.match(history, /if \(live\.current !== org \|\| \(!was && !part\.older\)\) return;/);
});

test('sayfa: sunucusu hazır olmayan düğme yok, ödeme yalnız Kasa’da alınır', () => {
    const files = readdirSync(new URL('../src/components/musteriler/', import.meta.url)).filter((f) => /\.tsx?$/.test(f)).map((f) => read(`components/musteriler/${f}`));
    const all = [read('pages/BeautyCustomersPage.tsx'), read('hooks/useCustomerWrites.ts'), ...files].join('\n');
    assert.doesNotMatch(all, /Müşteriye gönder|Google yorumu iste/);
    assert.doesNotMatch(all, /addPayment|usePayments/);
    assert.match(all, /navigate\(d\.planId \? `\/kasa\?paket=\$\{d\.planId\}` : `\/kasa\?reservation=\$\{d\.seatId\}`\)/);
    // Giden mesaj geri alınamaz: 5 saniye vazgeçilebilir
    assert.match(all, /const SEND_WAIT_MS = 5000;/);
    assert.match(all, /job\.stop = \(\) => window\.clearTimeout\(timer\);/);
    // Hat bağlı değilken indirim kodu kaydedilmeden WhatsApp açılmaz
    assert.ok(all.indexOf('deal = await openDiscount(k.id, offer);') < all.indexOf('tab.location.href = url;'));
});
