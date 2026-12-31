import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { opsItem, toMin } from '../src/lib/cizelge.ts';
import { LIST_PAD, dayList, durText, freeSpans, nextAfter, soloAction, soloQueue } from '../src/lib/tekGun.ts';

// Operasyon kontrolü · tek kişilik (2026-12-31). Gün, sırayla dizilen satırlar.
const D = '2026-12-31';
const at = (hm) => new Date(`${D}T${hm}:00`);
const iso = (hm) => at(hm).toISOString();
let n = 0;
const R = (a, b, x = {}) => ({ id: `r${++n}`, date: D, startTime: a, endTime: b, status: 'confirmed', customerId: 'c1', customerName: 'Ayşe Kaya', staffId: 'e', service: 'Cilt bakımı', customFields: {}, ...x });
const came = (hm) => ({ customerArrivedAt: iso(hm) });
const began = (hm) => ({ ...came(hm), arrivedAt: iso(hm) });
const ended = (hm, x = {}) => ({ ...began('09:00'), serviceEndedAt: iso(hm), status: 'completed', ...x });
const gun = (hm, list) => list.map((r) => opsItem(r, at(hm)));
const spans = (hm, list, open = '09:00', close = '19:00') => freeSpans(gun(hm, list), toMin(hm), toMin(open), toMin(close));

test('boş saatler: şimdiden kapanışa kadar, yarım saatten kısası yok', () => {
    const list = [R('10:00', '11:00', ended('11:00', { isPaid: true })), R('14:00', '15:00'), R('15:20', '16:00')];
    assert.deepEqual(spans('12:03', list), [{ from: 725, to: 840 }, { from: 960, to: 1140 }], '20 dakikalık ara yazılmaz, geçmiş yazılmaz');
    assert.deepEqual(spans('12:00', []), [{ from: 720, to: 1140 }]);
    assert.deepEqual(spans('19:10', []), [], 'mesai bitti');
    assert.deepEqual(spans('18:45', [R('19:30', '20:00')]), [], 'mesai dışındaki iş boşluğu uzatmaz');
    assert.deepEqual(spans('12:00', [R('12:00', '18:40'), R('19:30', '20:00')]), []);
});

test('satır boyu süreden değil işten gelir: 15 dakikalık iş de iki satır yazabilir', () => {
    const items = gun('12:30', [
        R('09:00', '09:15', ended('09:15', { isPaid: true })), R('09:30', '10:00'), R('12:00', '13:30', began('12:00')),
        R('14:00', '14:15'), R('15:00', '18:00'),
    ]);
    const { rows, scale } = dayList(items, [{ from: 1080, to: 1140 }, { from: 1200, to: 1500 }], 750);
    assert.equal(scale, 1);
    assert.deepEqual(rows.map((r) => r.h), [36, 36, 58, 18, 52, 52, 44, 157], 'biten · gelmeyen · içeride · şimdi · kısa · uzun · boş · uzun boş');
    assert.equal(rows[3].key, 'now');
    for (let i = 1; i < rows.length; i++) assert.equal(rows[i].y, rows[i - 1].y + rows[i - 1].h + 8);
});

test('saat ile piksel iki yönde de aynı yeri söyler', () => {
    const items = gun('09:00', [R('10:00', '11:00'), R('11:00', '11:15'), R('13:00', '15:00')]);
    const g = dayList(items, [{ from: 675, to: 780 }], 540);
    for (const m of [600, 630, 660, 668, 675, 700, 740, 780, 850, 900]) assert.ok(Math.abs(g.minAt(g.yOf(m)) - m) < 0.01, String(m));
    let last = -1;
    for (let m = 600; m <= 900; m += 5) { const y = g.yOf(m); assert.ok(y >= last, String(m)); last = y; }
    assert.equal(g.yOf(100), g.yOf(600), 'günden önceki saat ilk satıra düşer');
    assert.equal(dayList([], [], null).minAt(50), 0, 'boş liste patlamaz');
});

test('tam ekranda gün verilen yüksekliğe sığar; kart şişmez, ezilmez', () => {
    const busy = gun('09:00', Array.from({ length: 13 }, (_, i) => R(`${String(9 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`, `${String(9 + Math.floor((i + 1) / 2)).padStart(2, '0')}:${i % 2 ? '00' : '30'}`)));
    for (const room of [700, 760, 820, 900]) {
        const g = dayList(busy, [], 540, room);
        assert.ok(g.scale >= 0.82 && g.scale <= 1.5);
        if (g.scale > 0.82) assert.ok(LIST_PAD * 2 + g.height <= room, `${room}: ${g.height}`);
    }
    assert.equal(dayList(busy.slice(0, 2), [], 540, 900).scale, 1.5);
    assert.equal(dayList([], [{ from: 540, to: 1140 }], 540, 900).scale > 1.5, true, 'boş günde tek satır ekranı doldurur');
});

test('sıra: içerideki, az önce biten ödeme, bekleyen, sıradaki, eski ödeme', () => {
    const inside = R('12:00', '13:00', began('12:00')), fresh = R('11:00', '12:00', ended('12:10')), waits = R('12:15', '13:00', came('12:15'));
    const later = R('15:00', '16:00'), old = R('09:00', '10:00', ended('10:00')), paid = R('10:00', '11:00', ended('11:00', { isPaid: true })), missed = R('11:30', '12:00');
    const list = gun('12:30', [old, paid, missed, later, waits, fresh, inside]);
    assert.deepEqual(soloQueue(list, 750, true).map((i) => i.id), [inside, fresh, waits, later, old].map((r) => r.id));
    assert.deepEqual(soloQueue(list, 750, false).map((i) => i.id), [inside, waits, later].map((r) => r.id), 'kasa kapalıysa ödeme sıraya girmez');
});

test('düğmenin adı: tek kişide kabin denmez, gelmeyen sonradan gelebilir', () => {
    assert.deepEqual(['next', 'no', 'wait', 'act', 'till', 'done'].map((s) => soloAction(s, true)), ['Geldi', 'Geldi', 'İşleme al', 'İşlemi bitir', 'Kasayı aç', null]);
    assert.equal(soloAction('till', false), null);
});

test('"Sonra": ileri saatteki işin ardından o saatten sonraki gelir', () => {
    const inside = R('12:00', '13:00', began('12:00')), waits = R('12:15', '13:00', came('12:15')), a = R('13:00', '14:00'), b = R('15:30', '16:00');
    const list = gun('12:20', [inside, waits, a, b]), of = (r, now = 740, all = list) => nextAfter(all.find((i) => i.id === r.id), all, now);
    assert.equal(of(inside).it.id, waits.id);
    assert.equal(of(waits).text, '13:00 · hemen ardından');
    assert.equal(of(a).it.id, b.id, 'şu an bekleyen değil');
    assert.equal(of(a).text, '15:30 · arada 1 sa 30 dk');
    assert.equal(of(b), null);
    const late = gun('13:20', [inside, a]);
    assert.deepEqual([of(inside, 800, late).text, of(inside, 800, late).alert], ['13:00 · gecikebilir', true], 'süresi aşan iş sıradakini geciktirir');
});

test('süre yazısı', () => {
    assert.deepEqual([45, 60, 90, 135].map(durText), ['45 dk', '1 sa', '1 sa 30 dk', '2 sa 15 dk']);
});

// Kullanıcının koyduğu tasarım kuralları (docs/operasyon-kontrolu/tek-kisilik)
const kod = readFileSync(new URL('../src/components/dashboard/TekOperasyon.tsx', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');

test('kartın üstünde düğme yok: iş yalnız sağdaki ayrıntıdan yapılır', () => {
    const kart = kod.slice(kod.indexOf('const Card = memo'), kod.indexOf('function faceOf'));
    assert.ok(kart.length > 500);
    assert.doesNotMatch(kart, /<button/);
});

test('panel: ekipte Çizelge, tek kişide gün listesi; yeni randevu canlıdaki pencereyi açar', () => {
    assert.match(panel, /\) : !solo \? \(\s*<OperasyonCizelgesi[\s\S]*?\/>\s*\) : \(\s*<TekOperasyon/);
    assert.equal(panel.match(/onNew=\{\(preset\) => \{ setModalPreset\(preset\); setModalCustomer\(null\); \}\}/g).length, 2);
});

test('seçilen kart, listede ekran dışındaysa görünür yere gelir', () => {
    assert.match(kod, /\[data-id="\$\{CSS\.escape\(selectedId\)\}"\]`\)\?\.scrollIntoView/);
});
