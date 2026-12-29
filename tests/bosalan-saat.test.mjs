import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { freedSoon } from '../src/lib/panelGun.ts';

const D = '2026-12-30';
const Y = '2026-12-31';
const at = (hm) => new Date(`${D}T${hm}:00`);
let n = 0;
const no = (date, a, b, x = {}) => ({ id: `r${n++}`, date, startTime: a, endTime: b, staffId: 's', status: 'cancelled', customerConfirm: 'no', ...x });
const ids = (list, hm) => freedSoon(list, D, Y, at(hm)).map((r) => `${r.date === D ? 'bugün' : 'yarın'} ${r.startTime}`);

test('önce bugün, sonra yarın; öbür gün ve dün çıkmaz', () => {
    const list = [no(Y, '09:00', '10:00'), no(D, '17:00', '18:00'), no(D, '15:00', '16:00'), no('2027-01-01', '11:00', '12:00'), no('2026-12-29', '17:00', '18:00')];
    assert.deepEqual(ids(list, '14:00'), ['bugün 15:00', 'bugün 17:00', 'yarın 09:00']);
});

test('bugünün saati geçince düşer; yarının sabahı akşam da görünür', () => {
    assert.deepEqual(ids([no(D, '15:00', '16:00'), no(Y, '09:00', '10:00')], '19:00'), ['yarın 09:00']);
});

test('yeri dolan düşer; başka günün ya da başka uzmanın randevusu doldurmaz', () => {
    const full = (date, x = {}) => no(date, '11:30', '12:00', { status: 'confirmed', customerConfirm: undefined, ...x });
    assert.deepEqual(ids([no(Y, '11:00', '12:00'), full(Y)], '10:00'), []);
    assert.deepEqual(ids([no(Y, '11:00', '12:00'), full(D), full(Y, { staffId: 't' })], '10:00'), ['yarın 11:00']);
});

test('işletmenin kendi iptali sayılmaz; aynı saat iki kez boşaldıysa tek kayıt', () => {
    assert.deepEqual(ids([no(D, '15:00', '16:00', { customerConfirm: undefined })], '10:00'), []);
    assert.deepEqual(ids([no(D, '15:00', '16:00'), no(D, '15:00', '15:45')], '10:00'), ['bugün 15:00']);
    assert.deepEqual(ids([no(D, '15:00', '16:00'), no(D, '15:00', '16:00', { staffId: 't' })], '10:00').length, 2);
});

test('panel: yalnız ekipte, ad maskeli, izinli uzman çıkmaz', () => {
    const src = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('const freedItems'), src.indexOf('const dayNum'));
    assert.match(block, /solo \? \[\] : freedSoon\(/);
    assert.match(block, /name: mask\(r\.customerName\)/);
    assert.match(block, /staffAway\(member, timeOff, r\.date\)/);
});
