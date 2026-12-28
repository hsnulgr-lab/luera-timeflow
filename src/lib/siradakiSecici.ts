// ── Sıradaki kartının seçicisi · hareketin geometrisi ───────────────────────
// Telefondaki G5 seçicisinin (mobile/src/lib/soloPicker.ts) aynı ölçüleri;
// `tests/siradaki-secici.test.mjs` iki tarafın ayrışmasını yakalar. Telefon ayrı
// paket olduğundan oradan import edilmiyor. Saf modül: React ve DOM yok.

/** Bir randevu için gidilen yol (px). */
export const PICK_STEP = 72;
/** Oturma yayı — telefonla aynı. */
export const PICK_SPRING = { stiffness: 330, damping: 20, mass: 0.5 } as const;
const PICK_BUMP = 28;
const PICK_PROJECTION = 0.12;
const PICK_MAX_VELOCITY = 25;

/** Seçiliye |d| uzaklıktaki kartın duruşu; `content` kartın içindeki yazının opaklığı. */
export function stackPose(distance: number, height: number) {
    const a = Math.abs(distance);
    const first = height * 0.03 + 8;
    const second = height * 0.06 + 14;
    if (a <= 1) {
        return {
            shift: first * a + PICK_BUMP * Math.sin(Math.PI * a),
            scale: 1 - 0.06 * a, opacity: 1 - 0.5 * a, content: Math.max(0, 1 - a * 1.4),
        };
    }
    if (a <= 2) {
        const t = a - 1;
        return { shift: first + (second - first) * t, scale: 0.94 - 0.06 * t, opacity: 0.5 - 0.25 * t, content: 0 };
    }
    const t = Math.min(1, a - 2);
    return { shift: second + 6 * t, scale: 0.88 - 0.04 * t, opacity: 0.25 * (1 - t), content: 0 };
}

/** Uçlarda lastik direnci: aşma en çok yarım randevu. */
export function rubberBand(raw: number, count: number): number {
    const rubber = (over: number) => (1 - 1 / ((over * 0.55) / 0.5 + 1)) * 0.5;
    const last = count - 1;
    if (raw < 0) return -rubber(-raw);
    if (raw > last) return last + rubber(raw - last);
    return raw;
}

/** Bırakınca oturulacak randevu: hız yönünde, uçlarda kırpılmış. */
export function settleTarget(position: number, velocity: number, count: number): number {
    const v = Math.max(-PICK_MAX_VELOCITY, Math.min(PICK_MAX_VELOCITY, velocity));
    return Math.max(0, Math.min(count - 1, Math.round(position + v * PICK_PROJECTION)));
}

/** Kartın başlığı: ilk (ve onunla aynı saatteki) "Sıradaki", ötekiler "3. sırada". */
export function siraEtiketi(index: number, startTimes: readonly string[]): string {
    return startTimes[index] === startTimes[0] ? 'Sıradaki' : `${index + 1}. sırada`;
}
