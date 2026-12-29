// ── Ünite halkaları ─────────────────────────────────────────────────────────
// Saf modül: "Şu an salonda" kartındaki halkaların hesabı (2026-12-30).
// Renk kuralı: siyah normal, turuncu "bak". Turuncu yalnız son 10 dakikada ya da
// süre dolunca yanar; aynı bilgi halkanın altında yazıyla da durur.

/** Bu kadar dakika kala halka turuncuya döner. */
export const RING_SOON = 10;
/** Randevuya bu kadar dakika kala "Geldi" düğmesi turuncuya döner. */
export const ARRIVE_SOON = 15;

const toMin = (hm: string): number => {
    const [h, m] = hm.split(':').map(Number);
    return h * 60 + (m || 0);
};

export interface RingUnit {
    name: string;
    status: 'busy' | 'prep' | 'free';
    startAt?: string;
    freeAt?: string;
}

export interface UnitRing {
    /** free boş · prep hazırlanıyor · busy dolu · soon son 10 dk · over süresi doldu */
    kind: 'free' | 'prep' | 'busy' | 'soon' | 'over';
    /** Kalan dakika; süre dolduysa sıfır ya da eksi */
    left: number;
    /** Halkanın dolu kısmı: kalan süre / toplam süre (0–1) */
    ratio: number;
    /** Halkanın ortası: "40" + "dk", iki saatten uzunsa "2,5" + "sa" */
    value: string;
    unit: 'dk' | 'sa';
}

const amount = (mins: number): Pick<UnitRing, 'value' | 'unit'> => (mins < 120
    ? { value: String(mins), unit: 'dk' }
    : { value: String(Math.round(mins / 30) / 2).replace('.', ','), unit: 'sa' });

export function unitRing(u: RingUnit, nowMin: number): UnitRing {
    if (u.status !== 'busy' || !u.freeAt) {
        return { kind: u.status === 'prep' ? 'prep' : 'free', left: 0, ratio: 0, value: '', unit: 'dk' };
    }
    const end = toMin(u.freeAt);
    const left = end - nowMin;
    if (left <= 0) {
        const a = amount(-left);
        return { kind: 'over', left, ratio: 1, value: left === 0 ? '0' : `+${a.value}`, unit: a.unit };
    }
    const total = end - toMin(u.startAt ?? u.freeAt);
    // Erken alınan müşteride kalan süre seanstan uzun olabilir; halka tam dolu kalır
    const ratio = total > 0 ? Math.min(1, Math.max(0.02, left / total)) : 1;
    return { kind: left <= RING_SOON ? 'soon' : 'busy', left, ratio, ...amount(left) };
}

/**
 * Başlığın altındaki tek satır. Süresini aşan varsa önce o söylenir, yoksa ilk
 * boşalacak yer. Ünite tanımlı değilse satır yok: yokluk doluluk değildir.
 */
export function salonNote(units: RingUnit[], nowMin: number): { over: string | null; rest: string } {
    if (units.length === 0) return { over: null, rest: '' };
    const rings = units.map((u) => ({ name: u.name, ...unitRing(u, nowMin) }));
    const over = rings.filter((r) => r.kind === 'over').sort((a, b) => a.left - b.left)[0];
    const first = rings.filter((r) => r.kind === 'busy' || r.kind === 'soon').sort((a, b) => a.left - b.left)[0];
    const free = rings.filter((r) => r.kind === 'free').length;
    const room = free === 0 ? 'boş yer yok' : free === rings.length && free > 1 ? 'bütün yerler boş' : `${free} yer boş`;
    const a = first && amount(first.left);
    const rest = !over && first && a ? `İlk boşalacak ${first.name}, ${a.value} ${a.unit} sonra · ${room}` : room;
    return {
        over: over ? (over.left === 0 ? `${over.name} süresi doldu` : `${over.name} süresini ${over.value.slice(1)} ${over.unit} aştı`) : null,
        rest: over ? rest : rest.charAt(0).toLocaleUpperCase('tr') + rest.slice(1),
    };
}

/** Randevunun saati geldi mi (son 15 dk ya da gecikmiş)? Düğme o zaman turuncu olur. */
export const arriveSoon = (startTime: string, nowMin: number): boolean => toMin(startTime) - nowMin <= ARRIVE_SOON;
