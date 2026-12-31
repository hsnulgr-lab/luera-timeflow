import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isMissed, reminderReply } from '../src/lib/panelGun.ts';

const D = '2026-12-30';
const at = (hm) => new Date(`${D}T${hm}:00`);
const R = (x = {}) => ({ id: 'r', date: D, startTime: '15:00', endTime: '16:00', status: 'confirmed', staffId: 's', reminder24hSent: true, ...x });

test('gelirim diyen ve cevap vermeyen ayrılır', () => {
    assert.equal(reminderReply(R({ customerConfirm: 'yes' }), at('14:00')), 'yes');
    assert.equal(reminderReply(R(), at('14:00')), 'none');
});

test('hatırlatma gitmediyse "cevap yok" denmez', () => {
    assert.equal(reminderReply(R({ reminder24hSent: false }), at('14:00')), null);
    assert.equal(reminderReply(R({ reminder24hSent: undefined }), at('14:00')), null);
});

test('gelen, gelmeyen, iptal olan ve "gelemem" diyende işaret yok', () => {
    const yes = { customerConfirm: 'yes' };
    const arrived = at('14:50').toISOString();
    assert.equal(reminderReply(R({ ...yes, customerArrivedAt: arrived }), at('14:55')), null);
    assert.equal(reminderReply(R({ ...yes, customerArrivedAt: arrived, arrivedAt: arrived }), at('14:55')), null);
    assert.equal(reminderReply(R({ ...yes, noShowAt: 'x' }), at('15:10')), null);
    assert.equal(reminderReply(R(yes), at('15:45')), null, 'saati geçti, gelmedi');
    assert.equal(reminderReply(R({ ...yes, status: 'cancelled' }), at('14:00')), null);
    assert.equal(reminderReply(R({ customerConfirm: 'no' }), at('14:00')), null);
});

test('panel: tek kişilikte çıkmaz', () => {
    const src = readFileSync(new URL('../src/components/dashboard/GuzellikDashboard.tsx', import.meta.url), 'utf8');
    assert.match(src, /replyOf = \(r: Reservation\) => \(solo \? null : reminderReply\(r, now\)\)/);
});

test('başka günler: yarının sabahı bugün öğleden sonra "geçmiş" sayılmaz', () => {
    const tomorrow = { date: '2026-12-31', startTime: '10:00', endTime: '11:00', customerConfirm: 'yes' };
    assert.equal(reminderReply(R(tomorrow), at('15:00')), 'yes');
    assert.equal(reminderReply(R({ ...tomorrow, status: 'pending' }), at('15:00')), 'yes');
    assert.equal(reminderReply(R({ ...tomorrow, date: '2026-12-29' }), at('09:00')), null, 'dün');
    assert.equal(isMissed(R({ status: 'pending', date: '2026-12-29' }), at('09:00')), true);
});

test('takvim aynı işareti kullanır, Seanslar biletinde sözle yazar', () => {
    for (const f of ['components/reservations/DayAgendaGrid.tsx', 'components/reservations/ResourceLaneGrid.tsx', 'pages/CalendarPage.tsx']) {
        assert.match(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'), /<GelirimIsareti r=/, f);
    }
    assert.match(readFileSync(new URL('../src/lib/seansBileti.ts', import.meta.url), 'utf8'), /customerConfirm === 'yes'\) return \{ text: 'Gelirim dedi' \}/);
});
