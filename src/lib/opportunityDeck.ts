// Panelin üst kartındaki destede öne hangi işin geleceği. Saf hesap: konum
// saklanmaz, her çizimde listeden okunur. Eski çark konumu elle boyuyordu;
// liste değişip uzunluğu aynı kalınca seçili satır soluk kalıyordu (2026-12-30).

export interface DeckItem {
    id: string;
    /** Bekletilmeyecek iş (gecikme, boşalan saat) */
    urgent: boolean;
}

export interface DeckPick {
    /** Kullanıcının öne aldığı kayıt */
    id: string;
    /** O andaki sırası: kayıt düşerse yerine gelen öne geçer */
    index: number;
    /** O anda listede olanlar: sonradan gelen acil iş buradan anlaşılır */
    seen: string[];
}

/**
 * Seçim yoksa en öndeki iş. Seçilen kayıt listede durdukça o; düşerse aynı
 * sıradaki. Seçimden SONRA acil bir iş gelirse o öne geçer, yoksa kullanıcı
 * sabah üçüncü karta geçtiği için öğlenki gecikmeyi görmezdi.
 */
export function deckIndex(items: DeckItem[], pick: DeckPick | null): number {
    if (!pick) return 0;
    const fresh = items.findIndex((i) => i.urgent && !pick.seen.includes(i.id));
    if (fresh >= 0) return fresh;
    const at = items.findIndex((i) => i.id === pick.id);
    if (at >= 0) return at;
    return pick.index < items.length ? pick.index : 0;
}

// ── Tekerlek ─────────────────────────────────────────────────────────────────
// Fare destenin üstündeyken tekerlek ya da iki parmak işleri TEK TEK değiştirir
// (kullanıcı isteği, 2026-12-30). Dokunmatik yüzey tek hareketi onlarca küçük
// olay ve ardından süzülme olarak yollar; ham hâliyle on iş birden atlardı.

export interface WheelState {
    /** Son olayın zamanı */
    at: number;
    /** Son adımın zamanı */
    stepAt: number;
    /** Adımdan beri biriken yol */
    sum: number;
    /** Aynı harekette en az bir adım atıldı mı */
    moved: boolean;
}

export const WHEEL_IDLE: WheelState = { at: -1e9, stepAt: -1e9, sum: 0, moved: false };

/** Bu kadar ara verildiyse yeni harekettir */
export const WHEEL_GAP = 140;
const FIRST = 4;
const NEXT = 120;
const REST = 150;

/** İlk kıpırtı hemen bir iş; aynı hareket sürerse her adım daha uzun yol ister. */
export function wheelStep(s: WheelState, dy: number, t: number): { state: WheelState; step: -1 | 0 | 1 } {
    const same = t - s.at <= WHEEL_GAP && !(s.sum !== 0 && Math.sign(s.sum) !== Math.sign(dy));
    const moved = same && s.moved;
    if (t - s.stepAt < REST) return { state: { ...s, at: t, sum: 0, moved }, step: 0 };
    const sum = (same ? s.sum : 0) + dy;
    if (Math.abs(sum) < (moved ? NEXT : FIRST)) return { state: { ...s, at: t, sum, moved }, step: 0 };
    return { state: { at: t, stepAt: t, sum: 0, moved: true }, step: sum > 0 ? 1 : -1 };
}
