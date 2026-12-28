// ── "Uzaklaşıyor" mesajının damgası ─────────────────────────────────────────
// Fırsat kuyruğu en uzun süredir gelmeyen iki kişiyi gösterir. Mesaj atılınca
// damga basılmıyordu: aynı iki kişi hep listede kalıyor, sıra ötekilere hiç
// gelmiyordu. Damga BU TARAYICIDA tutulur (müşteri tablosunda alanı yok).

export const WINBACK_REST_DAYS = 30;
export type WinbackLog = Record<string, string>;

const key = (orgId: string) => `timeflow:winback:${orgId}`;

/** Son 30 günde mesaj atıldı mı? */
export function recentlyContacted(log: WinbackLog, customerId: string, now: Date): boolean {
    const at = log[customerId] ? new Date(log[customerId]).getTime() : NaN;
    return Number.isFinite(at) && now.getTime() - at < WINBACK_REST_DAYS * 86_400_000;
}

export function readWinback(orgId: string | null | undefined): WinbackLog {
    if (!orgId) return {};
    try {
        const v: unknown = JSON.parse(localStorage.getItem(key(orgId)) || '{}');
        return v && typeof v === 'object' && !Array.isArray(v) ? v as WinbackLog : {};
    } catch { return {}; }
}

/** Damga bas (`at` null → geri al). Süresi dolanlar yazarken atılır; liste büyümez. */
export function stampWinback(orgId: string | null | undefined, customerId: string, at: Date | null, now = new Date()): WinbackLog {
    const log = readWinback(orgId);
    const next: WinbackLog = Object.fromEntries(Object.entries(log).filter(([id]) => id !== customerId && recentlyContacted(log, id, now)));
    if (at) next[customerId] = at.toISOString();
    if (orgId) try { localStorage.setItem(key(orgId), JSON.stringify(next)); } catch { /* kota dolu */ }
    return next;
}
