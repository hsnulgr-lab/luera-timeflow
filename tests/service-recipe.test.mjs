import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    KF_USAGE_KEY, encodeUsage, recipeFor, recipeOf, usageFor, usageOverrides,
} from '../src/lib/serviceRecipe.ts';

// Hizmet reçetesi → sarf tüketimi. Reçete varsayılan, randevudaki düzeltme ezer.

const products = [
    { id: 'boya', organizationId: 'o', name: 'Boya 7.1', price: 0, isActive: true, createdAt: '', unit: 'ml', tracksStock: true },
    { id: 'oks', organizationId: 'o', name: 'Oksidan 20 vol', price: 0, isActive: true, createdAt: '', unit: 'ml', tracksStock: true },
    { id: 'kapali', organizationId: 'o', name: 'Havlu', price: 0, isActive: true, createdAt: '', unit: 'adet', tracksStock: false },
];

const services = [
    { id: 's1', name: 'Dip boya', duration: 60, color: '#000', recipe: [
        { productId: 'boya', quantity: 60 }, { productId: 'oks', quantity: 60 }, { productId: 'kapali', quantity: 2 },
    ] },
    { id: 's2', name: 'Kesim', duration: 30, color: '#000' },
];

const res = (over = {}) => ({
    id: 'r1', customerName: 'Elif', service: 'Dip boya', date: '2026-08-01',
    startTime: '10:00', endTime: '11:00', status: 'confirmed', ...over,
});

test('reçetesi olmayan hizmet hiçbir şey düşürmez', () => {
    assert.deepEqual(recipeFor('Kesim', services, products), []);
    assert.deepEqual(usageFor(res({ service: 'Kesim' }), services, products), []);
});

test('takibi kapalı ürün reçeteden elenir', () => {
    const lines = recipeFor('Dip boya', services, products);
    assert.deepEqual(lines.map((l) => l.productId), ['boya', 'oks']);
    assert.equal(lines[0].unit, 'ml');
});

test('silinmiş ürün reçeteden elenir', () => {
    const lines = recipeFor('Dip boya', services, [products[0]]);
    assert.deepEqual(lines.map((l) => l.productId), ['boya']);
});

test('düzeltme reçetenin miktarını ezer', () => {
    const r = res({ customFields: { [KF_USAGE_KEY]: JSON.stringify({ boya: 90 }) } });
    const lines = usageFor(r, services, products);
    assert.deepEqual(lines, [
        { productId: 'boya', name: 'Boya 7.1', unit: 'ml', quantity: 90 },
        { productId: 'oks', name: 'Oksidan 20 vol', unit: 'ml', quantity: 60 },
    ]);
});

test('düzeltmede 0 yazmak satırı düşürür', () => {
    const r = res({ customFields: { [KF_USAGE_KEY]: JSON.stringify({ oks: 0 }) } });
    assert.deepEqual(usageFor(r, services, products).map((l) => l.productId), ['boya']);
});

test('reçetede olmayan ürün düzeltmeye eklenebilir', () => {
    const r = res({ service: 'Kesim', customFields: { [KF_USAGE_KEY]: JSON.stringify({ boya: 25 }) } });
    assert.deepEqual(usageFor(r, services, products), [
        { productId: 'boya', name: 'Boya 7.1', unit: 'ml', quantity: 25 },
    ]);
});

test('düzeltme takibi kapalı ürünü geri getiremez', () => {
    const r = res({ customFields: { [KF_USAGE_KEY]: JSON.stringify({ kapali: 5 }) } });
    assert.equal(usageFor(r, services, products).some((l) => l.productId === 'kapali'), false);
});

test('bozuk veya eksik JSON sessizce yok sayılır', () => {
    assert.deepEqual(usageOverrides(res({ customFields: { [KF_USAGE_KEY]: '{bozuk' } })), {});
    assert.deepEqual(usageOverrides(res()), {});
    assert.deepEqual(usageOverrides(res({ customFields: { [KF_USAGE_KEY]: '"metin"' } })), {});
});

test('negatif düzeltme yok sayılır — stok tüketimle artmaz', () => {
    const r = res({ customFields: { [KF_USAGE_KEY]: JSON.stringify({ boya: -50 }) } });
    assert.equal(usageFor(r, services, products).find((l) => l.productId === 'boya').quantity, 60);
});

test('encodeUsage/usageOverrides gidiş-dönüş', () => {
    const lines = [{ productId: 'boya', name: 'x', unit: 'ml', quantity: 75 }];
    const r = res({ customFields: { [KF_USAGE_KEY]: encodeUsage(lines) } });
    assert.deepEqual(usageOverrides(r), { boya: 75 });
});

test('iki hizmetli seansta her hizmetin reçetesi toplanır', () => {
    const list = [...services,
        { id: 's3', name: 'Kaş boyama', duration: 15, color: '#000', recipe: [{ productId: 'boya', quantity: 5 }] },
        { id: 's4', name: 'Kaş + Bıyık', duration: 15, color: '#000', recipe: [{ productId: 'oks', quantity: 1 }] }];
    const q = (r) => Object.fromEntries(recipeOf(r, list, products).map((l) => [l.productId, l.quantity]));
    assert.deepEqual(q(res({ service: 'Dip boya + Kaş boyama + Kesim' })), { boya: 65, oks: 60 });
    // Adı sonradan değişen hizmet kimliğinden bulunur
    assert.deepEqual(q(res({ service: 'Eski ad', customFields: { hizmetler: JSON.stringify([{ id: 's1', name: 'Eski ad' }, { id: 's3', name: 'Kaş boyama' }]) } })), { boya: 65, oks: 60 });
    // Adında artı olan tek hizmet bölünmez
    assert.deepEqual(q(res({ service: 'Kaş + Bıyık' })), { oks: 1 });
    assert.equal(usageFor(res({ service: 'Dip boya + Kaş boyama', customFields: { [KF_USAGE_KEY]: '{"boya":80}' } }), list, products)[0].quantity, 80);
});

// Ürün yalnız "Tahsil Et"te hesaba yazılıyordu: indirimle sıfırlanan hesapta
// verilen ürün raftan düşmüyordu (1 Ocak 2027).
test('randevu penceresi hesabı tek yoldan kapatır, eklenen ürün her kapanışta hesaba yazılır', () => {
    const src = readFileSync(new URL('../src/components/reservations/AdisyonModal.tsx', import.meta.url), 'utf8');
    const close = src.slice(src.indexOf('const closeGroup'), src.indexOf('const collect'));
    assert.match(close, /kind: 'product' as const, productId: line\.productId/);
    assert.match(close, /adisyonItems: \[\.\.\.\(item\.adisyonItems \|\| \[\]\), \.\.\.sold\]/);
    // 162: para alınan hesabı Kasa kapısı kapatır (ödeme + "ödendi" tek işlemde);
    // burada "ödendi" yalnız ücretsiz tamamlamada yazılır.
    assert.match(close, /\.\.\.\(free \? \{ isPaid: true \} : \{\}\)/);
    assert.equal(src.match(/isPaid: true/g).length, 1, 'hesabı kapatan tek yer closeGroup');
    assert.match(src, /const members = await closeGroup\(false\);\s+if \(!members\) return;\s+if \(await collectBill\(members,/);
    assert.match(src, /if \(await closeGroup\(true\)\)/);
    assert.doesNotMatch(src, /addPayment/);
});

// Tahsil Et'e çift tıklama ödemeyi iki kez yazıyor, telefondan gelen ×2 ürünün
// parası bir adet isteniyordu (1 Ocak 2027).
test('randevu penceresi çift tıklamada tek tahsilat yazar, ürünü fiyat × adet ister', () => {
    const src = readFileSync(new URL('../src/components/reservations/AdisyonModal.tsx', import.meta.url), 'utf8');
    assert.match(src, /if \(closing\.current\) return;\s+closing\.current = true/);
    assert.doesNotMatch(src, /onClick: (collect|completeFree)\b/, 'hesabı kapatan düğme kilitsiz bağlanmaz');
    assert.equal(src.match(/onClick: once\((collect|completeFree)\)/g).length, 3);
    assert.match(src, /price: \(it\.price \|\| 0\) \* \(it\.qty \?\? 1\)/);
});
