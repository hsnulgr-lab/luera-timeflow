import assert from 'node:assert/strict';
import test from 'node:test';
import { saate, staffUntil } from '../src/lib/panelGun.ts';

const D = '2026-12-29';
const at = (hm) => new Date(`${D}T${hm}:00`);
const iso = (hm) => at(hm).toISOString();
const go = (hm) => ({ customerArrivedAt: iso(hm), arrivedAt: iso(hm) });
let n = 0;
const R = (a, b, x = {}) => ({ id: `r${n++}`, date: D, startTime: a, endTime: b, status: 'confirmed', staffId: 's', ...x });
const u = (list, hm) => staffUntil(list, 's', at(hm), '09:00', '18:00');

test('yönelme eki okunuşa uyar', () => {
    for (const [hm, ek] of [['15:20', "'ye"], ['16:00', "'ya"], ['15:00', "'e"], ['10:00', "'a"], ['12:00', "'ye"], ['14:45', "'e"],
        ['17:30', "'a"], ['11:40', "'a"], ['16:50', "'ye"], ['20:00', "'ye"], ['09:00', "'a"], ['17:00', "'ye"], ['13:10', "'a"]]) {
        assert.equal(saate(hm), hm + ek);
    }
});

test('işlemde: bitişe kadar dolu; geç başladıysa bitiş kayar', () => {
    assert.deepEqual(u([R('14:00', '15:20', go('14:00')), R('16:00', '17:00')], '14:40'), { state: 'busy', until: '15:20' });
    assert.deepEqual(u([R('14:00', '15:00', go('14:23'))], '14:40'), { state: 'busy', until: '15:25' });
});

test('art arda randevular tek blok; 15 dk altı aralık boş sayılmaz', () => {
    const a = R('14:00', '15:00', go('14:00'));
    assert.deepEqual(u([a, R('15:00', '16:00'), R('16:10', '17:00')], '14:40'), { state: 'busy', until: '17:00' });
    assert.deepEqual(u([a, R('15:15', '16:00')], '14:40'), { state: 'busy', until: '15:00' });
});

test('boşta: sıradaki randevuya kadar, yoksa gün sonuna kadar boş', () => {
    assert.deepEqual(u([R('16:00', '17:00')], '14:40'), { state: 'free', until: '16:00' });
    assert.deepEqual(u([], '14:40'), { state: 'free', until: null });
    assert.deepEqual(u([R('16:00', '17:00', { status: 'cancelled' })], '14:40'), { state: 'free', until: null });
    assert.deepEqual(u([R('16:00', '17:00', { staffId: 't' })], '14:40'), { state: 'free', until: null });
});

test('elinde kimse yok ama saati tutulmuş: birazdan başlayan, gelmeyen, erken biten', () => {
    assert.deepEqual(u([R('14:50', '15:30')], '14:40'), { state: 'plan', until: '15:30' });
    assert.deepEqual(u([R('14:00', '15:00', { noShowAt: 'x' })], '14:40'), { state: 'plan', until: '15:00' });
    assert.deepEqual(u([R('14:00', '15:00', { ...go('14:00'), status: 'completed', isPaid: true })], '14:40'), { state: 'plan', until: '15:00' });
});

test('salonda bekleyen önce alınır', () => {
    assert.deepEqual(u([R('14:00', '15:00', { customerArrivedAt: iso('14:00') })], '14:58'), { state: 'plan', until: '16:00' });
});

test('süresi aşan işlemde saat uydurulmaz', () => {
    assert.deepEqual(u([R('13:45', '14:45', go('13:45')), R('16:00', '17:00')], '14:58'), { state: 'over', mins: 13 });
});

test('gün sonu ve mesai dışı', () => {
    assert.deepEqual(u([R('17:00', '18:00', go('17:00'))], '17:10'), { state: 'busy', until: null });
    assert.equal(u([], '08:30'), null);
    assert.equal(u([], '18:00'), null);
    assert.deepEqual(u([R('17:30', '18:30', go('17:30'))], '18:05'), { state: 'busy', until: null });
});
