import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { etaLabel, freedSlots, isMissed, oldUnpaid, saatte } from '../src/lib/panelGun.ts';
import { apptPhase } from '../src/lib/appointmentFlow.ts';

// Panel denetimi 2026-12-29 — her test ekranda görülmüş bir hatanın kilidi.
const D = '2026-12-29';
const at = (hm) => new Date(`${D}T${hm}:00`);
const R = (x = {}) => ({ id: 'r', date: D, startTime: '12:00', endTime: '12:45', status: 'confirmed', staffId: 's0', ...x });

test('gelmedi eşiği randevu penceresiyle aynı: 30 dk, randevunun bitişi değil', () => {
    for (const hm of ['11:50', '12:20', '12:30', '12:31', '12:35', '12:50']) {
        assert.equal(isMissed(R(), at(hm)), apptPhase(R(), { now: at(hm) }) === 'missed', hm);
    }
    assert.equal(isMissed(R(), at('12:20')), false);
    assert.equal(isMissed(R(), at('12:35')), true);
});

test('elle "Gelmedi" denen hemen düşer; gelen müşteri hiç düşmez', () => {
    assert.equal(isMissed(R({ noShowAt: 'x' }), at('12:05')), true);
    assert.equal(isMissed(R({ customerArrivedAt: at('12:40').toISOString() }), at('12:44')), false);
    assert.equal(isMissed(R({ noShowAt: 'x', customerArrivedAt: 'y' }), at('12:44')), false);
});

test('onay bekleyen randevu saati bitince düşer', () => {
    assert.equal(isMissed(R({ status: 'pending' }), at('12:35')), false);
    assert.equal(isMissed(R({ status: 'pending' }), at('12:50')), true);
});

test('saati geçen müşteriye "birazdan" denmez', () => {
    assert.equal(etaLabel('12:00', at('12:20')), '20 dk gecikti');
    assert.equal(etaLabel('12:00', at('12:00')), 'birazdan');
    assert.equal(etaLabel('12:00', at('11:20')), '40 dk sonra');
    assert.equal(etaLabel('12:00', at('10:00')), '2 saat sonra');
});

test('saat eki okunuşa uyar', () => {
    for (const [hm, ek] of [['14:45', "'te"], ['10:30', "'da"], ['12:00', "'de"], ['10:00', "'da"], ['13:00', "'te"],
        ['09:20', "'de"], ['11:40', "'ta"], ['16:50', "'de"], ['20:00', "'de"], ['00:00', "'da"], ['15:10', "'da"]]) {
        assert.equal(saatte(hm), hm + ek);
    }
});

test('eski ödenmemiş hesap: yalnız önceki günler, en yenisi önce', () => {
    const list = [R({ id: 'bugun' }), R({ id: 'eski', date: '2026-12-01' }), R({ id: 'dun', date: '2026-12-28' })];
    assert.deepEqual(oldUnpaid(list, D).map((r) => r.id), ['dun', 'eski']);
});

test('boşalan saat: müşteri "gelemem" dediyse, saati gelmediyse ve yeri dolmadıysa', () => {
    const no = R({ status: 'cancelled', customerConfirm: 'no' });
    assert.equal(freedSlots([no], at('10:00')).length, 1);
    assert.equal(freedSlots([no], at('12:10')).length, 0, 'saati geçti');
    assert.equal(freedSlots([no, R({ id: 'yeni' })], at('10:00')).length, 0, 'yeri doldu');
    assert.equal(freedSlots([no, R({ id: 'baska', staffId: 's1' })], at('10:00')).length, 1, 'başka uzman');
    assert.equal(freedSlots([R({ status: 'cancelled' })], at('10:00')).length, 0, 'işletme kendi iptal etti');
});

test('randevu adresi düğmesi Online randevu sayfasına gider', () => {
    const src = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');
    assert.match(src, /if \(!bookingUrl\) \{ navigate\('\/settings\/online-randevu'\)/);
});
