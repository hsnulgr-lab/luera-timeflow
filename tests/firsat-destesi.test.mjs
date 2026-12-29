import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deckIndex, wheelStep, WHEEL_IDLE } from '../src/lib/opportunityDeck.ts';

// Panelin üst kartındaki deste (C3 Cüzdan, 2026-12-30): öne hangi iş gelir?
const is = (id, urgent = false) => ({ id, urgent });
const sec = (id, index, list) => ({ id, index, seen: list.map((i) => i.id) });

test('kullanıcı dokunmadıysa en öndeki iş; liste değişse de', () => {
    assert.equal(deckIndex([is('a', true), is('b', true), is('c')], null), 0);
    // Baştaki gecikme düştü, uzunluk aynı kaldı: eski çark burada soluk satır bırakıyordu
    assert.equal(deckIndex([is('b', true), is('c'), is('d')], null), 0);
    assert.equal(deckIndex([], null), 0);
});

test('seçilen iş listede durdukça öndedir, sırası kaysa da', () => {
    const once = [is('a', true), is('b'), is('c')];
    const p = sec('c', 2, once);
    assert.equal(deckIndex(once, p), 2);
    assert.equal(deckIndex([is('b'), is('c')], p), 1);
});

test('seçilen iş bitince aynı sıradaki gelir, sonuncuysa başa döner', () => {
    const once = [is('a'), is('b'), is('c')];
    assert.equal(deckIndex([is('a'), is('c')], sec('b', 1, once)), 1);
    assert.equal(deckIndex([is('a'), is('b')], sec('c', 2, once)), 0);
});

test('seçimden sonra gelen acil iş öne geçer, eski acil iş geçmez', () => {
    const once = [is('a', true), is('b'), is('c')];
    const p = sec('c', 2, once);
    assert.equal(deckIndex([is('yeni', true), is('a', true), is('b'), is('c')], p), 0);
    assert.equal(deckIndex([is('a', true), is('yeni', true), is('b'), is('c')], p), 1);
    // Acil olmayan yeni iş kullanıcıyı yerinden etmez
    assert.equal(deckIndex([is('a', true), is('b'), is('yeni'), is('c')], p), 3);
});

const deck = readFileSync(new URL('../src/components/dashboard/OpportunityDeck.tsx', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');

test('konum elle boyanmaz, listeden okunur', () => {
    assert.doesNotMatch(deck, /scrollTop|style\.(transform|opacity)/);
    assert.match(deck, /deckIndex\(/);
});

test('"oldu" yazısı yalnız iş listeden gerçekten düşünce çıkar', () => {
    assert.match(deck, /acted && !items\.some\(\(i\) => i\.id === acted\.op\.id\)/);
    // Pencere açan işler bitmiş sayılmaz
    for (const etiket of ['Seans planla', 'Doldur', 'Tahsil et', 'Kasayı aç']) {
        const at = panel.indexOf(`actionLabel: '${etiket}'`);
        assert.ok(at > 0, etiket);
        assert.doesNotMatch(panel.slice(at, at + 120), /doneLabel/, etiket);
    }
});

test('her işin dar ekran için kısa nedeni var', () => {
    const labels = panel.match(/\bactionLabel: '/g).length;
    assert.equal(panel.match(/\bbrief: /g).length, labels);
});

// Olay dizisini oynatır: [zaman, yol] → atılan adımlar
const cevir = (olaylar) => {
    let s = WHEEL_IDLE;
    const adim = [];
    for (const [t, dy] of olaylar) {
        const r = wheelStep(s, dy, t);
        s = r.state;
        if (r.step) adim.push(r.step);
    }
    return adim;
};

test('tekerlek: her tık bir iş, aşağı sonraki, yukarı önceki', () => {
    assert.deepEqual(cevir([[0, 100], [300, 100], [600, -100]]), [1, 1, -1]);
    // Mac'te yavaş çevrilen farenin tıkı yalnız 4 piksel gelir
    assert.deepEqual(cevir([[0, 4.0002], [300, 4.0002], [600, 4.0002]]), [1, 1, 1]);
});

test('tekerlek: iki parmağın küçük hareketi süzülmesiyle birlikte tek iş', () => {
    const olaylar = [];
    for (let i = 0; i < 40; i++) olaylar.push([i * 16, 14 * Math.exp(-i / 10)]);
    assert.deepEqual(cevir(olaylar), [1]);
});

test('tekerlek: uzun kaydırma birkaç iş, asla hepsini birden atlamaz', () => {
    const olaylar = [];
    for (let i = 0; i < 60; i++) olaylar.push([i * 16, 60]);
    const n = cevir(olaylar).length;
    assert.ok(n >= 3 && n <= 7, `${n} adım`);
});

test('tekerlek: parmağın titremesi iş değiştirmez', () => {
    assert.deepEqual(cevir([[0, 1], [16, 1], [400, -1]]), []);
});

test('tekerlek sayfanın kaymasını yalnız destenin üstünde başlarsa durdurur', () => {
    assert.match(deck, /addEventListener\('wheel', over, \{ passive: false \}\)/);
    assert.match(deck, /wheel\.current\.outside <= WHEEL_GAP/);
    // Tek işte tekerlek sayfanındır; dinleyici her çizimde sökülüp takılmaz
    assert.match(deck, /!many\) return/);
    assert.match(deck, /\}, \[many\]\);/);
});
