// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { actionOf, statusOf, toHM, type OpsItem, type OpsState } from './cizelge.ts';

// ── Operasyon kontrolü · tek kişilik gün ────────────────────────────────────
// Tek kişide saat ekseni yok: gün, sırayla dizilen satırlar. Burası saf hesap;
// çizim components/dashboard/TekOperasyon.tsx'te.
// Tasarım: docs/operasyon-kontrolu/tek-kisilik (kullanıcı onayladı, 2026-12-31).

export interface Span { from: number; to: number }

export interface DayRow extends Span {
    key: string;
    y: number;
    h: number;
    it?: OpsItem;
    /** Boş saat: basınca randevu eklenir */
    free?: boolean;
    /** Şu anki saatin çizgisi */
    now?: boolean;
}

export interface DayList {
    rows: DayRow[];
    height: number;
    /** 1 = panelde; tam ekranda satırların büyüme (ya da küçülme) oranı */
    scale: number;
    yOf: (min: number) => number;
    minAt: (y: number) => number;
}

export const LIST_PAD = 10;
const SPACE = 8;

/** Biten ve gelmeyen iş tek satırdır. */
export const isBrief = (it: OpsItem): boolean => it.st === 'done' || it.st === 'no';

/** 45 → "45 dk" · 90 → "1 sa 30 dk" */
export const durText = (min: number): string =>
    (min < 60 ? `${min} dk` : `${Math.floor(min / 60)} sa${min % 60 ? ` ${min % 60} dk` : ''}`);

/** Mesainin kalanındaki boş aralıklar; yarım saatten kısası yazılmaz. */
export function freeSpans(items: OpsItem[], now: number, open: number, close: number): Span[] {
    const out: Span[] = [];
    let cur = Math.max(open, Math.ceil(now / 5) * 5);
    for (const it of [...items].sort((a, b) => a.start - b.start)) {
        if (it.end <= cur) continue;
        const to = Math.min(it.start, close);
        if (to - cur >= 30) out.push({ from: cur, to });
        cur = Math.max(cur, it.end);
    }
    if (close - cur >= 30) out.push({ from: cur, to: close });
    return out;
}

/**
 * Satır yüksekliği süreden değil işten gelir: 15 dakikalık iş ezilmez, uzun iş
 * ekranı doldurmaz. Yalnız boşluk, süresi kadar uzar. Saat ile piksel arası yine
 * iki yönde çevrilebilir; sürükleme ve boş saate basma buna dayanır.
 * `room` verilirse (tam ekran) satırlar aynı oranda büyür ya da az küçülür ki
 * günün tamamı o yüksekliğe sığsın.
 */
export function dayList(items: OpsItem[], gaps: Span[], now: number | null, room = 0): DayList {
    const all: Omit<DayRow, 'y'>[] = [
        ...items.map((it) => ({ key: it.id, from: it.start, to: it.end, it, h: isBrief(it) ? 36 : it.st === 'act' ? 58 : 52 })),
        ...gaps.map((g) => ({ key: `g${g.from}`, from: g.from, to: g.to, free: true, h: Math.round(44 + Math.max(0, g.to - g.from - 75) / 2) })),
    ].sort((a, b) => a.from - b.from || a.to - b.to);
    if (now !== null && all.length) {
        const i = all.findIndex((r) => r.from >= now);
        all.splice(i < 0 ? all.length : i, 0, { key: 'now', from: now, to: now, now: true, h: 18 });
    }

    const still = all.reduce((n, r) => n + (r.now ? r.h : 0), LIST_PAD * 2 + SPACE * (all.length - 1));
    const grows = all.reduce((n, r) => n + (r.now ? 0 : r.h), 0);
    // İş yokken günün tek satırı ekranı doldurabilir; iş varken kart şişmesin
    const scale = room && grows ? Math.max(0.82, Math.min(items.length ? 1.5 : 3, (room - still) / grows)) : 1;
    let y = 0;
    const rows = all.map((r): DayRow => {
        const h = r.now || scale === 1 ? r.h : Math.floor(r.h * scale);
        const row = { ...r, h, y };
        y += h + SPACE;
        return row;
    });

    // Saat ↔ piksel: satır başları ve sonları düğüm, arası doğrusal
    const knots: [number, number][] = [];
    const add = (min: number, px: number) => {
        const last = knots[knots.length - 1];
        if (!last || (min >= last[0] && px >= last[1])) knots.push([min, px]);
    };
    const real = rows.filter((r) => !r.now);
    real.forEach((r, i) => {
        add(r.from, r.y);
        if (!real[i + 1] || real[i + 1].from >= r.to) add(r.to, r.y + r.h);
    });
    const along = (v: number, a: 0 | 1): number => {
        const b = a ? 0 : 1, i = knots.findIndex((k) => k[a] >= v);
        if (!knots.length) return 0;
        if (i <= 0) return knots[i < 0 ? knots.length - 1 : 0][b];
        const p = knots[i - 1], q = knots[i];
        return q[a] === p[a] ? q[b] : p[b] + ((v - p[a]) / (q[a] - p[a])) * (q[b] - p[b]);
    };
    return { rows, scale, height: Math.max(0, y - SPACE), yOf: (min) => along(min, 0), minAt: (px) => along(px, 1) };
}

/** Tek kişide sıra: içerideki, az önce biten ödeme, bekleyen, sıradakiler, eski ödemeler. */
export function soloQueue(items: OpsItem[], now: number, cashOn: boolean): OpsItem[] {
    const rank = (it: OpsItem) => {
        if (it.st === 'act') return 0;
        if (it.st === 'till') return now - (it.ended ?? it.end) <= 45 ? 1 : 4;
        return it.st === 'wait' ? 2 : 3;
    };
    return items.filter((it) => actionOf(it.st, cashOn)).sort((a, b) => rank(a) - rank(b) || a.start - b.start);
}

/** Sıradaki adımın düğmesi. Tek kişide "kabin" denmez; gelmeyen de sonradan gelebilir. */
export function soloAction(st: OpsState, cashOn: boolean): string | null {
    if (st === 'no') return 'Geldi';
    if (st === 'wait') return 'İşleme al';
    return actionOf(st, cashOn)?.long ?? null;
}

/** "Sonra" satırı: bu işin ardından kim var, arada ne kadar boşluk kalıyor. */
export function nextAfter(it: OpsItem, all: OpsItem[], now: number): { it: OpsItem; text: string; alert: boolean } | null {
    if (isBrief(it)) return null;
    // İleri saatteki randevudan sonra şu an bekleyen değil, o saatten sonraki gelir
    const next = all
        .filter((i) => i.id !== it.id && ((i.st === 'wait' && (it.st !== 'next' || i.start >= it.start)) || (i.st === 'next' && i.start >= it.start)))
        .sort((a, b) => a.start - b.start)[0];
    if (!next) return null;
    if (next.st === 'wait') {
        const { text, alert } = statusOf(next, all, now);
        return { it: next, text, alert: alert || (it.st === 'act' && now > it.end) };
    }
    const gap = next.start - Math.max(it.end, it.st === 'act' ? now : 0);
    const word = gap < 0 ? 'gecikebilir' : gap < 5 ? 'hemen ardından' : `arada ${durText(gap)}`;
    return { it: next, text: `${toHM(next.start)} · ${word}`, alert: gap < 0 };
}
