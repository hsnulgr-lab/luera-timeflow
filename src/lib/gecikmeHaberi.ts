// ── "Gecikeceğiz" mesajı yazılan müşteriler ─────────────────────────────────
// Aynı müşteriye iki kez yazılmasın diye düğme "Yazıldı"ya döner. Kayıt bu
// tarayıcıda ve yalnız bugün için tutulur; ertesi gün kendiliğinden boşalır.

const key = (orgId: string) => `timeflow:gecikme:${orgId}`;

export function readTold(orgId: string | null | undefined, today: string): string[] {
    if (!orgId) return [];
    try {
        const v = JSON.parse(localStorage.getItem(key(orgId)) || 'null') as { date?: string; ids?: unknown } | null;
        return v?.date === today && Array.isArray(v.ids) ? v.ids.filter((x): x is string => typeof x === 'string') : [];
    } catch { return []; }
}

export function writeTold(orgId: string | null | undefined, today: string, ids: string[]): void {
    if (!orgId) return;
    try { localStorage.setItem(key(orgId), JSON.stringify({ date: today, ids })); } catch { /* kota dolu */ }
}
