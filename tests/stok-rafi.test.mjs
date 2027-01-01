// Stoklar sayfasının hesabı (src/lib/stokRafi.ts): yetecek mi, ne zaman biter, ne kadar alınmalı.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    amount, buildShelf, buyPrice, dayShelf, dayTitle, detail, endingOn, expiring, expiryText, findProducts, fmt, groupOf, inPacks, isPiece, lasting,
    looksLikeBarcode, mondayOf, movementDay, movementText, onDay, sectionOf, sentence, shopping, signed, subtitle, summaryParts, toCount, unbound, unitCost, untilDay, urgent, weekday, worth,
} from '../src/lib/stokRafi.ts';

const TODAY = '2027-01-04'; // Pazartesi
const iso = (d) => new Date(Date.UTC(2027, 0, 4 + d)).toISOString().slice(0, 10);
const sunday = (d) => new Date(`${iso(d)}T12:00:00Z`).getUTCDay() === 0;
const product = (id, more = {}) => ({ id, name: id, kind: 'consumable', unit: 'gr', price: 0, cost: 0, threshold: 0, fullLevel: 0, isActive: true, tracksStock: true, ...more });
const service = (name, recipe) => ({ id: `h-${name}`, name, duration: 45, recipe: Object.entries(recipe).map(([productId, quantity]) => ({ productId, quantity })) });
let no = 0;
const row = (d, name, more = {}) => ({ id: `r${String(++no).padStart(4, '0')}`, date: iso(d), startTime: '10:00', endTime: '10:45', service: name, customerName: 'Örnek Kişi', customerPhone: '', status: 'confirmed', customFields: {}, ...more });
const level = (qty, d = -60) => ({ qty, firstAt: `${iso(d)}T09:00:00+03:00` });
const gone = (productId, d, kind, qty, n = 1) => ({ productId, date: iso(d), kind, n, qty });
const shelf = (x) => buildShelf({ products: [], levels: {}, days: [], services: [], rows: [], today: TODAY, closed: sunday, ...x });
const CARE = service('Bakım', { kil: 35 });
/** Tek ürünlük raf */
const one = (qty, x = {}) => shelf({ products: [product('kil', x.p)], levels: qty === null ? {} : { kil: level(qty, x.first) }, services: [CARE], ...x }).byId.get('kil');

test('takvimdeki seanslar sırayla düşülür: malın ilk yetmediği gün söylenir', () => {
    const i = one(100, { rows: [row(3, 'Bakım'), row(0, 'Bakım'), row(1, 'Bakım')] });
    assert.deepEqual(i.next.map((n) => [n.v.day, n.left]), [[0, 65], [1, 30], [3, null]]);
    assert.equal(i.visits, 2); assert.equal(i.day, 3); assert.equal(i.state, 'hafta');
    assert.equal(sentence(i, TODAY), 'Perşembe biter'); assert.equal(detail(i), '2 seans yeter, sonraki 1 seansa yetmiyor');
});
test('aynı gün içinde sıra saate göredir; öğleden önceki seans önce alır', () => {
    const i = one(40, { rows: [row(0, 'Bakım', { startTime: '15:00' }), row(0, 'Bakım', { startTime: '09:30' })] });
    assert.deepEqual(i.next.map((n) => [n.v.time, n.left]), [['09:30', 5], ['15:00', null]]);
    assert.equal(sentence(i, TODAY), 'Bugün biter'); assert.equal(groupOf(i), 'simdi');
});
test('yetmeyen seanstan sonra daha az isteyen seans "yeter" sayılmaz', () => {
    const i = shelf({ products: [product('kil')], levels: { kil: level(20) }, services: [CARE, service('Kısa', { kil: 10 })], rows: [row(0, 'Bakım'), row(1, 'Kısa')] }).byId.get('kil');
    assert.deepEqual(i.next.map((n) => n.left), [null, null]); assert.equal(i.visits, 0); assert.equal(i.short.length, 2);
    assert.equal(sentence(i, TODAY), 'Bugün yetmiyor'); assert.equal(lasting(i), 'Bir seanslık yok');
});
test('bitmiş, iptal ve gelmeyen randevu malzeme istemez; iptal seans sayısına da girmez', () => {
    const s = shelf({ products: [product('kil')], levels: { kil: level(100) }, services: [CARE], rows: [
        row(0, 'Bakım', { status: 'completed' }), row(1, 'Bakım', { status: 'cancelled' }), row(0, 'Bakım', { noShowAt: '2027-01-04T10:20:00+03:00' }),
        row(1, 'Bakım', { noShowAt: 'x', customerArrivedAt: 'y' }), row(-1, 'Bakım')] });
    assert.equal(s.byId.get('kil').next.length, 1); assert.equal(s.sessions.get(0), 1); assert.equal(s.sessions.get(1), 1);
});
test('randevuya elle yazılan sarf reçeteye üstün gelir', () => {
    const i = one(100, { rows: [row(0, 'Bakım', { customFields: { kf_sarf: JSON.stringify({ kil: 80 }) } }), row(1, 'Bakım')] });
    assert.deepEqual(i.next.map((n) => [n.qty, n.left]), [[80, 20], [35, null]]);
});

test('boş günlere son dört haftanın payı eklenir, dolu günlere eklenmez', () => {
    // Her açık gün 2 seans, 70 gr. Önündeki günler boşsa mal 4 açık gün sonra biter.
    const past = [], days = [];
    for (let d = -27; d < 0; d++) if (!sunday(d)) { past.push(row(d, 'Bakım', { status: 'completed' }), row(d, 'Bakım', { status: 'completed' })); days.push(gone('kil', d, 'session', -70, 2)); }
    const empty = one(280, { rows: past, days }), full = one(280, { days, rows: [...past, ...[0, 1, 2, 3].flatMap((d) => [row(d, 'Bakım'), row(d, 'Bakım')])] });
    assert.equal(full.day, 4, 'dört dolu gün: beşinci gün yetmez'); assert.equal(full.short.length, 0);
    assert.ok(empty.day > full.day && empty.day <= 7, `boş takvimde gün ${empty.day}`);
    const half = one(280, { days, rows: [...past, ...[0, 1, 2, 3, 4, 5].map((d) => row(d, 'Bakım'))] });
    assert.ok(half.day > full.day && half.day <= empty.day, `yarı dolu takvimde gün ${half.day}`);
});
test('takvime yeni başlayan salonun eski boş günleri ortalamayı düşürmez', () => {
    const past = [], days = [];
    for (let d = -6; d < 0; d++) if (!sunday(d)) { for (let k = 0; k < 4; k++) past.push(row(d, 'Bakım', { status: 'completed' })); days.push(gone('kil', d, 'session', -140, 4)); }
    const i = one(600, { first: -7, days, rows: [...past, ...[0, 1, 2, 3, 4, 5].map((d) => row(d, 'Bakım'))] });
    assert.equal(i.day, 8, 'eski günler sayılsaydı 11 çıkardı');
});
test('satılan ve elle çıkarılan, randevudan bağımsız kendi hızıyla sürer; kapalı gün atlanır', () => {
    const days = []; for (let d = -27; d <= 0; d++) if (!sunday(d)) days.push(gone('krem', d, 'sale', -1));
    const make = (qty) => shelf({ products: [product('krem', { kind: 'retail', unit: 'adet', price: 100 })], levels: { krem: level(qty) }, days }).byId.get('krem');
    assert.equal(make(5).day, 5, 'Cumartesi biter'); assert.equal(make(6).day, 7, 'pazar kapalı, pazartesiye kalır');
    assert.equal(lasting(make(5)), 'Haftada 6 adet satılıyor'); assert.equal(make(5).visits, null);
});
test('dökülen mal hıza girmez, sayım farkı da girmez', () => {
    const i = one(100, { services: [], days: [gone('kil', -2, 'waste', -50), gone('kil', -3, 'count', -40), gone('kil', -5, 'in', 200)] });
    assert.equal(i.day, null); assert.equal(i.rate, 0); assert.equal(i.state, 'belirsiz'); assert.ok(unbound(i));
    assert.equal(sentence(i, TODAY), 'Hizmete bağlı değil'); assert.equal(groupOf(i), 'bagsiz');
});
test('dört haftadan eski çıkış hıza girmez', () => {
    assert.equal(one(100, { services: [], days: [gone('kil', -28, 'usage', -500)] }).rate, 0);
    assert.ok(one(100, { services: [], days: [gone('kil', -27, 'usage', -500)] }).rate > 0);
});
test('yeni başlayan salonda hız dört haftaya değil kayıt yaşına bölünür, en az yedi güne', () => {
    const days = [gone('kil', -1, 'usage', -70)];
    assert.equal(one(100, { services: [], days, first: -2 }).rate, 10); assert.equal(one(100, { services: [], days, first: -13 }).rate, 5); assert.equal(one(100, { services: [], days, first: -90 }).rate, 2.5);
});
test('geçmişi olmayan üründe gün randevulardan çıkar; randevusu da yoksa gün uydurulmaz', () => {
    const i = one(210, { rows: [row(0, 'Bakım'), row(2, 'Bakım')] });
    assert.ok(i.day > 2); assert.equal(i.visits, 6, 'iki randevu + kalan malın yettiği dört seans');
    const bare = one(210); assert.equal(bare.day, null); assert.equal(bare.visits, 6); assert.equal(sentence(bare, TODAY), 'Hiç azalmıyor');
});
test('iki aydan uzağı gün gün söylenmez', () => {
    const i = one(50000, { services: [], days: [gone('kil', -3, 'usage', -28)] });
    assert.equal(i.day, 61); assert.equal(sentence(i, TODAY), 'İki aydan uzun yeter');
});
test('büyük rafta hesap çabuk biter', () => {
    const products = Array.from({ length: 400 }, (_, k) => product(`u${k}`)), services = Array.from({ length: 40 }, (_, k) => service(`İş ${k}`, Object.fromEntries(products.slice(k * 10, k * 10 + 10).map((p) => [p.id, 5]))));
    const rows = Array.from({ length: 3000 }, (_, k) => row(k % 60, `İş ${k % 40}`)), levels = Object.fromEntries(products.map((p) => [p.id, level(300)]));
    const t = performance.now(); buildShelf({ products, levels, days: [], services, rows, today: TODAY }); assert.ok(performance.now() - t < 1500);
});

test('hiç sayılmamış, eksiye düşmüş ve bitmiş ürün birbirinden ayrılır', () => {
    const rows = [row(0, 'Bakım')], fresh = one(null, { rows }), under = one(-40, { rows }), none = one(0, { rows });
    assert.deepEqual([fresh, under, none].map((i) => [i.state, groupOf(i), sentence(i, TODAY)]), [['yeni', 'yeni', 'Henüz sayılmadı'], ['say', 'simdi', 'Eksiye düştü, rafı say'], ['bitti', 'simdi', 'Bitti']]);
    assert.equal(fresh.short.length, 0, 'sayılmamış ürüne "yetmiyor" denmez'); assert.ok(!urgent(fresh) && urgent(under) && urgent(none));
});
test('alınacaklar: eksiye düşen önce sayılır, listeye girmez; miktar iki haftaya yeter', () => {
    const rows = Array.from({ length: 10 }, (_, k) => row(k, 'Bakım'));
    const s = shelf({ products: [product('kil', { packName: 'kavanoz', packSize: 100 }), product('say'), product('bol')], levels: { kil: level(50), say: level(-5), bol: level(9000) }, services: [CARE], rows });
    assert.deepEqual(shopping(s).map((i) => i.p.id), ['kil']); assert.deepEqual(toCount(s).map((i) => i.p.id), ['say']);
    assert.equal(s.byId.get('kil').buy, 4, '350 gr randevulara, 75 gr dolmamış üç güne; 50 var: 4 kavanoz');
});
test('alt sınır: gün hesabı uzun deseye ürün uyarır ve sınıra kadar aldırır', () => {
    const i = one(40, { p: { threshold: 100 }, services: [], days: [gone('kil', -3, 'usage', -1)] });
    assert.ok(i.low && urgent(i)); assert.equal(groupOf(i), 'simdi'); assert.equal(sentence(i, TODAY), 'Alt sınırın altında'); assert.equal(i.buy, 60);
});
test('stoğu tutulmayan ürün rafa girmez, ayrı durur', () => {
    const s = shelf({ products: [product('a', { tracksStock: false }), product('b')], levels: { b: level(1) } });
    assert.deepEqual([s.items.map((i) => i.p.id), s.untracked.map((p) => p.id)], [['b'], ['a']]);
});
test('sıra: eksiye düşen, biten, sonra biteceği güne göre', () => {
    const s = shelf({ products: ['bol', 'yakin', 'bitti', 'eksi', 'yeni'].map((id) => product(id)), levels: { bol: level(900), yakin: level(40), bitti: level(0), eksi: level(-1) }, services: [service('İş', { yakin: 30, bol: 30 })], rows: [row(0, 'İş'), row(1, 'İş')] });
    assert.deepEqual(s.items.map((i) => i.p.id), ['eksi', 'bitti', 'yakin', 'bol', 'yeni']);
    assert.equal(summaryParts(s).join(', '), '2 ürün yok, 1 ürün bu hafta bitiyor, 1 ürün henüz sayılmadı'); assert.equal(endingOn(s, 1), 1);
});
test('özet: her şey yeterliyse tek söz', () => {
    assert.deepEqual([summaryParts(shelf({ products: [product('a')], levels: { a: level(5) } })), summaryParts(shelf({}))], [['Hepsi yeterli'], ['Stoğu tutulan ürün yok']]);
});
test('raf değeri: eksi miktar değeri düşürmez', () => {
    assert.equal(worth(shelf({ products: [product('a', { cost: 2 }), product('b', { cost: 10 })], levels: { a: level(100), b: level(-5) } })), 200);
});

test('son kullanma tarihi: mal bitmeden geçecekse ya da geçtiyse uyarır', () => {
    const days = [gone('kil', -1, 'usage', -70)], at = (d, qty = 100) => one(qty, { p: { expiresOn: iso(d) }, services: [], days });
    assert.ok(expiring(at(5))); assert.equal(expiryText(at(5), TODAY), 'Son tarihi 9 Ocak');
    assert.ok(!expiring(at(29, 10)), 'mal daha önce bitiyor'); assert.ok(!expiring(at(31, 5000)), 'bir aydan uzak');
    assert.ok(expiring(at(-2, 10))); assert.equal(expiryText(at(-2), TODAY), 'Son tarihi geçti, 2 Ocak'); assert.equal(expiryText(at(0), TODAY), 'Son tarihi bugün'); assert.ok(!expiring(at(-2, 0)), 'rafta mal yok');
});

test('bir günün rafı: yetmeyen, düşen, gelen ve sırada', () => {
    const products = ['kil', 'jel', 'bez', 'ton', 'ped'].map((id) => product(id)), iki = service('Tam', { kil: 35, jel: 10, bez: 1 });
    const s = shelf({ products, levels: { kil: level(40), jel: level(500), bez: level(50), ton: level(90), ped: level(7) }, services: [iki], rows: [row(0, 'Tam'), row(0, 'Tam', { startTime: '14:00' })],
        days: [gone('jel', 0, 'session', -20, 2), gone('bez', 0, 'in', 30), gone('ton', 0, 'waste', -60), gone('ped', 0, 'count', -3)] });
    const by = Object.fromEntries(dayShelf(s, 0).map((x) => [x.i.p.id, [x.group, x.head, x.sub]]));
    assert.deepEqual(by, { kil: ['eksik', '70 gr lazım', '2 seansın 1 tanesine yetmiyor'], jel: ['dusen', '20 gr düştü', '20 gr daha düşecek'], bez: ['gelen', '30 gr geldi', '2 gr daha düşecek'], ton: ['dusen', '60 gr düştü', 'Fire'], ped: ['dusen', 'Sayıldı', '3 gr eksik çıktı'] });
});
test('ileri günde elde kalan, o güne kadarki seanslar düşülerek yazılır', () => {
    const s = shelf({ products: [product('kil')], levels: { kil: level(200) }, services: [CARE], rows: [row(0, 'Bakım'), row(1, 'Bakım'), row(2, 'Bakım')] }), [x] = dayShelf(s, 2);
    assert.equal(x.have, 'O gün elde 130 gr'); assert.equal(x.sub, '1 seans, sonra 95 gr kalır'); assert.equal(dayShelf(s, 5).length, 0);
    const [fresh] = dayShelf(shelf({ products: [product('kil')], services: [CARE], rows: [row(2, 'Bakım')] }), 2);
    assert.deepEqual([x.group, fresh.group, fresh.sub, fresh.have], ['sirada', 'yeni', '1 seans', 'Henüz sayılmadı'], 'sayılmamış ürün "Yeten" altında görünmez');
    const past = shelf({ products: [product('kil')], levels: { kil: level(200) }, days: [gone('kil', -3, 'session', -35), gone('kil', -3, 'sale', -5)] });
    assert.deepEqual(dayShelf(past, -3).map((x) => [x.head, x.sub, x.have]), [['40 gr düştü', '1 seansta, Kasa’da satıldı', 'Şimdi rafta 200 gr']]);
});

test('kap: miktar kaplarla okunur, alış fiyatı kaptan birime ve geri çevrilir', () => {
    const p = product('kil', { packName: 'kavanoz', packSize: 500, cost: 0.84 });
    assert.deepEqual([1240, 1000, 120, 0, -30].map((n) => inPacks(p, n)), ['2 kavanoz + 240 gr', '2 kavanoz', '120 gr', '0 gr', '−30 gr']);
    assert.equal(inPacks(product('x', { unit: 'adet' }), 3), '3 adet'); assert.equal(buyPrice(p), 420); assert.equal(unitCost(420, { name: 'kavanoz', size: 500 }), 0.84);
    // 95 ₺ / 30 ml yuvarlanınca geri çevrildiğinde bir kuruş bile oynamaz
    const c = unitCost(95, { name: 'şişe', size: 30 }); assert.equal(buyPrice(product('s', { packName: 'şişe', packSize: 30, cost: c })), 95);
    assert.equal(subtitle({ ...p, category: 'Cilt' }), 'Cilt, kavanoz 500 gr'); assert.equal(sectionOf(product('y', { kind: 'retail' })), 'Satılık');
});
test('yazı: sayılar Türkçe, eksi işareti tam, ölçü türü doğru', () => {
    assert.deepEqual([fmt(1240.5), fmt(-3), amount(product('a'), 0.3), signed(product('a'), -60), signed(product('a'), 5)], ['1.240,5', '−3', '0,3 gr', '−60 gr', '+5 gr']);
    assert.deepEqual(['adet', 'çift', 'paket', 'ml', 'ML', 'gr', 'cc'].map(isPiece), [true, true, true, false, false, false, false]);
});
test('yazı: tarih ekleri ay adına uyar', () => {
    const at = (m, d) => Math.round((Date.UTC(2027, m, d) - Date.UTC(2027, 0, 4)) / 864e5);
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => onDay(at(m, 14), TODAY)), ['14 Ocak’ta', '14 Şubat’ta', '14 Mart’ta', '14 Nisan’da', '14 Mayıs’ta', '14 Haziran’da', '14 Temmuz’da', '14 Ağustos’ta', '14 Eylül’de', '14 Ekim’de', '14 Kasım’da', '14 Aralık’ta']);
    assert.deepEqual([0, 8, 9].map((m) => untilDay(at(m, 3), TODAY)), ['3 Ocak’a', '3 Eylül’e', '3 Ekim’e']);
    assert.equal(mondayOf(0, TODAY), 0); assert.equal(mondayOf(6, TODAY), 0); assert.equal(mondayOf(-1, TODAY), -7); assert.equal(weekday(6, TODAY), 'Pazar');
    assert.equal(dayTitle(0, TODAY), 'Bugün, Pazartesi'); assert.equal(dayTitle(2, TODAY), '6 Ocak Çarşamba');
});
test('arama: ad, bölüm ve bire bir barkod', () => {
    const l = [product('Işıltı serumu', { category: 'Cilt', barcode: '8690001000' }), product('Ağda bezi', { category: 'Lazer' })], f = (q) => findProducts(l, q, (p) => p).map((p) => p.name);
    assert.deepEqual([f('ışıl'), f('LAZER'), f('8690001000'), f('869'), f(' ').length], [['Işıltı serumu'], ['Ağda bezi'], ['Işıltı serumu'], [], 2]);
    assert.deepEqual(['8690001000', '12345', 'kil 500'].map(looksLikeBarcode), [true, false, false]);
});

test('giren çıkan: geçmiş günün seansı sonradan bitirildiyse hareket o güne yazılır', () => {
    const m = { id: 'm', productId: 'kil', type: 'usage', delta: -35, note: 'Seans · Bakım', reservationId: 'r', createdAt: '2027-01-04T10:00:00+03:00', happenedAt: null };
    const visit = { ...row(-2, 'Bakım'), startTime: '11:15:00', staffName: 'Ece' };
    assert.equal(movementDay(m, TODAY), 0); assert.equal(movementDay({ ...m, happenedAt: '2027-01-03T00:00:00+03:00' }, TODAY), -2, 'gün sonu = ertesi günün başı');
    assert.deepEqual(movementText({ ...m, happenedAt: '2027-01-03T00:00:00+03:00' }, visit, TODAY), { title: 'Bakım, Örnek Kişi', sub: '2 Ocak 11:15, Ece' });
    assert.equal(movementText(m, undefined, TODAY).title, 'Seans, Bakım', 'randevu listede yoksa nottan okunur');
    assert.equal(movementText({ ...m, reservationId: null, type: 'waste', note: 'Şişe devrildi' }, undefined, TODAY).title, 'Fire, Şişe devrildi');
    assert.equal(movementText({ ...m, reservationId: null, type: 'in', note: null }, undefined, TODAY).title, 'Mal geldi');
    assert.match(movementText({ ...m, reservationId: null, type: 'sale', note: null }, undefined, TODAY).sub, /Kasa$/);
});

test('158 öncesi sayfanın tarayıcıda bıraktığı hareket listesi okunmaz (canlıda sayfayı çökertti)', () => {
    const hook = readFileSync(new URL('../src/hooks/useStock.ts', import.meta.url), 'utf8');
    assert.match(hook, /const cacheKey = \(org: string\) => `stock-levels:\$\{org\}`/);
    const uses = [...hook.matchAll(/(?:read|write)Cache(?:<[^>]+>)?\(([^,)]+)/g)].map((m) => m[1]);
    assert.deepEqual(uses, ['cacheKey(orgId', 'cacheKey(orgId']);
});
