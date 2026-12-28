import assert from 'node:assert/strict';
import test from 'node:test';
import * as web from '../src/lib/siradakiSecici.ts';
import * as tel from '../mobile/src/lib/soloPicker.ts';

// Masaüstünün "Sıradaki" seçicisi telefondaki G5 kartıyla aynı hareketi yapar.
test('hareket telefonla birebir aynı', () => {
    assert.equal(web.PICK_STEP, tel.PICK_STEP);
    assert.deepEqual(web.PICK_SPRING, tel.PICK_SPRING);
    for (let d = -3.5; d <= 3.5; d += 0.125) assert.deepEqual(web.stackPose(d, 118), tel.stackPose(d, 118));
    for (const p of [-2, -0.3, 0, 1.4, 3, 4.5]) {
        assert.equal(web.rubberBand(p, 4), tel.rubberBand(p, 4));
        for (const v of [-40, -3, 0, 3, 40]) assert.equal(web.settleTarget(p, v, 4), tel.settleTarget(p, v, 4));
    }
});

test('başlık: ilk ve aynı saattekiler "Sıradaki", ötekiler sıra numarası', () => {
    const t = ['15:00', '15:00', '17:15'];
    assert.deepEqual([0, 1, 2].map((i) => web.siraEtiketi(i, t)), ['Sıradaki', 'Sıradaki', '3. sırada']);
});
