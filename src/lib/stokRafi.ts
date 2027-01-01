// ── Stoklar sayfası: raf ─────────────────────────────────────────────────────
// Sayfanın bütün hesabı. Saf: React, Supabase ve DOM yok; "bugün" dışarıdan
// gelir. Tasarım: docs/stoklar-tasarim (Raf). Elde kalanı veritabanı toplar
// (158 · stock_levels); burada yalnız "yetecek mi" sorusu cevaplanır.
//
// Yetecek mi:
//   • Takvimdeki seanslar sırayla düşülür. Malın ilk yetmediği seans bellidir.
//   • İlerideki günler henüz dolmamış olabilir. Bir gün her zamankinden ne kadar
//     boşsa, son dört haftanın tüketimi o oranda eklenir: dolu günde yalnız
//     randevular, boş günde bütün hız. Bugün ve yarın olduğu gibi kalır.
//   • Elle çıkarılan ve satılan, randevudan bağımsız kendi hızıyla sürer.
//   • Ne randevusu ne hareketi olan üründe gün UYDURULMAZ.
//
// Günler bugüne uzaklıkla tutulur: 0 bugün, -3 üç gün önce, 7 haftaya.
import type { Product, Reservation, Service, StockMovement } from '../types/index.ts';
import { dayMonth, dayOff, isoAt, localDay, sayDay, tl } from './paketKarti.ts';
import { toMin } from './cizelge.ts';
import { KF_USAGE_KEY, usageFor, type UsageLine } from './serviceRecipe.ts';

/** Alınacak miktar iki haftaya yeter. */
export const HORIZON = 14;
/** Hız, son dört haftanın ortalamasıdır. */
export const LOOKBACK = 28;
/** Kap bu kadar gün yeten malda dolu görünür. */
export const FULL = 28;
/** Bundan uzağı gün gün hesaplanmaz: "iki aydan uzun" denir. */
const FAR = 61;

export interface StockLevel { qty: number; /** İlk kaydın günü; yoksa ürün hiç sayılmamıştır */ firstAt: string }
export type StockLevels = Record<string, StockLevel>;
export type DayKind = 'in' | 'session' | 'usage' | 'sale' | 'waste' | 'count';
/** Bir ürünün bir günde bir türden toplamı (158 · stock_days). Çıkış eksidir. */
export interface DayTotal { productId: string; date: string; kind: DayKind; n: number; qty: number }

export interface Visit { id: string; day: number; time: string; service: string; client: string }
/** Bir seansın bu üründen istediği. `left`: seans bitince kalan; yetmiyorsa null. */
export interface Need { v: Visit; qty: number; left: number | null }
export interface Bound { id: string; service: string; qty: number }

/** yeni: hiç sayılmadı · say: eksiye düştü · belirsiz: ne zaman biteceği bilinmiyor */
export type ItemState = 'yeni' | 'say' | 'bitti' | 'hafta' | 'yeter' | 'belirsiz';
export interface Item {
    p: Product;
    qty: number;
    state: ItemState;
    /** Biteceği gün ve çizimdeki yeri */
    day: number | null;
    at: number;
    /** Kaç seansa yeter; hizmete bağlı değilse null */
    visits: number | null;
    short: Visit[];
    /** Günde ortalama ne kadar gidiyor */
    rate: number;
    /** Kaç kap (kabı yoksa kaç birim) alınmalı */
    buy: number;
    next: Need[];
    bound: Bound[];
    /** Elle konan alt sınırın altında */
    low: boolean;
    /** Son tarihe kalan gün */
    expires: number | null;
    sells: boolean;
}
export interface Shelf {
    today: string;
    /** Stoğu tutulanlar, acil olan başta */
    items: Item[];
    byId: Map<string, Item>;
    /** Stoğu tutulmayanlar */
    untracked: Product[];
    /** Gün → seans sayısı */
    sessions: Map<number, number>;
    /** Gün → ürün → o günün toplamları */
    days: Map<number, Map<string, DayTotal[]>>;
    closed: (day: number) => boolean;
}
export interface ShelfInput {
    products: Product[];
    levels: StockLevels;
    days: DayTotal[];
    services: Service[];
    rows: Reservation[];
    today: string;
    closed?: (day: number) => boolean;
}

// ── Yazı ────────────────────────────────────────────────────────────────────

const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const SHORT = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
const weekIndex = (day: number, today: string) => new Date(`${isoAt(day, today)}T12:00:00Z`).getUTCDay();
export const weekday = (day: number, today: string): string => DAYS[weekIndex(day, today)];
export const weekdayShort = (day: number, today: string): string => SHORT[weekIndex(day, today)];
export const dayNumber = (day: number, today: string): number => Number(isoAt(day, today).slice(8));
/** O günün haftasının pazartesisi */
export const mondayOf = (day: number, today: string): number => day - ((weekIndex(day, today) + 6) % 7);

// "14 Ocak’ta", "3 Mayıs’a kadar": ek ay adına uyar
const HARD = /[çfhkpsşt]$/;
const THIN = /[eiöü][^aıoueiöü]*$/;
const ending = (day: number, today: string, hard: string, soft: string) => {
    const text = dayMonth(day, today), month = text.toLocaleLowerCase('tr');
    return `${text}’${HARD.test(month) ? hard : soft}${THIN.test(month) ? 'e' : 'a'}`;
};
export const onDay = (day: number, today: string): string => ending(day, today, 't', 'd');
export const untilDay = (day: number, today: string): string => ending(day, today, '', '');
export const dayTitle = (day: number, today: string): string => (day === 0 ? `Bugün, ${weekday(0, today)}` : `${dayMonth(day, today)} ${weekday(day, today)}`);

const round = (n: number) => Math.round(n * 100) / 100;
export const fmt = (n: number): string => round(n).toLocaleString('tr-TR', { maximumFractionDigits: 2 }).replace('-', '−');
export const unitOf = (p: Product): string => p.unit || 'adet';
export const amount = (p: Product, n: number): string => `${fmt(n)} ${unitOf(p)}`;
export const signed = (p: Product, n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${amount(p, Math.abs(n))}`;
/** Teker teker sayılan ölçü: düğmeyle birer birer artar, ml ve gr onar onar. */
export const isPiece = (unit: string): boolean => !['ml', 'gr', 'g', 'cc'].includes(unit.trim().toLocaleLowerCase('tr'));
export interface Pack { name: string; size: number }
export const packOf = (p: Product): Pack | null => (p.packSize && p.packSize > 0 ? { name: p.packName || 'kap', size: p.packSize } : null);
/** 1.240 gr → "2 kavanoz + 240 gr" */
export function inPacks(p: Product, n: number): string {
    const pack = packOf(p);
    if (!pack || n <= 0) return amount(p, n);
    const full = Math.floor(n / pack.size + 1e-9), rest = round(n - full * pack.size);
    return !full ? amount(p, rest) : rest ? `${fmt(full)} ${pack.name} + ${amount(p, rest)}` : `${fmt(full)} ${pack.name}`;
}
export const buyUnit = (p: Product): string => packOf(p)?.name ?? unitOf(p);
/** Kasa’da satılan ürün. */
export const sellsIn = (p: Product): boolean => p.kind !== 'consumable';
export const sectionOf = (p: Product): string => p.category?.trim() || (sellsIn(p) ? 'Satılık' : 'Genel');
export const subtitle = (p: Product): string => { const pack = packOf(p); return pack ? `${sectionOf(p)}, ${pack.name} ${amount(p, pack.size)}` : sectionOf(p); };
/** Bir kabın (kabı yoksa bir birimin) alış fiyatı; kayıtta birim fiyatı durur. */
export const buyPrice = (p: Product): number => round((p.cost || 0) * (packOf(p)?.size ?? 1));
export const unitCost = (price: number, pack: Pack | null): number => Math.round((price / (pack?.size ?? 1)) * 1e6) / 1e6;

// ── Hesap ───────────────────────────────────────────────────────────────────

const ahead = (r: Reservation, day: number) => day >= 0 && (r.status === 'confirmed' || r.status === 'pending') && !(r.noShowAt && !r.customerArrivedAt);
const counted = (r: Reservation) => r.status !== 'cancelled' && !(r.noShowAt && !r.customerArrivedAt);

export function buildShelf({ products, levels, days, services, rows, today, closed = () => false }: ShelfInput): Shelf {
    const needs = new Map<string, Need[]>(), sessions = new Map<number, number>();
    // Aynı hizmetin reçetesi her randevu için yeniden aranmasın
    const recipes = new Map<string, UsageLine[]>();
    const visits: { r: Reservation; v: Visit }[] = [];
    for (const r of rows) {
        const day = dayOff(r.date, today);
        if (!counted(r)) continue;
        sessions.set(day, (sessions.get(day) ?? 0) + 1);
        if (ahead(r, day)) visits.push({ r, v: { id: r.id, day, time: r.startTime.slice(0, 5), service: r.service, client: r.customerName } });
    }
    visits.sort((a, b) => a.v.day - b.v.day || toMin(a.v.time) - toMin(b.v.time) || a.v.id.localeCompare(b.v.id));
    for (const { r, v } of visits) {
        const key = `${r.service}|${r.customFields?.hizmetler ?? ''}|${r.customFields?.[KF_USAGE_KEY] ?? ''}`;
        let lines = recipes.get(key);
        if (!lines) recipes.set(key, lines = usageFor(r, services, products));
        for (const line of lines) {
            const list = needs.get(line.productId), need: Need = { v, qty: line.quantity, left: null };
            if (list) list.push(need); else needs.set(line.productId, [need]);
        }
    }

    const byDay: Shelf['days'] = new Map(), out = new Map<string, Gone>();
    for (const t of days) {
        const day = dayOff(t.date, today);
        let of = byDay.get(day);
        if (!of) byDay.set(day, of = new Map());
        const list = of.get(t.productId);
        if (list) list.push(t); else of.set(t.productId, [t]);
        // Dökülen mal bir kereliktir, hıza girmez
        if (day <= -LOOKBACK || (t.kind !== 'session' && t.kind !== 'usage' && t.kind !== 'sale')) continue;
        const gone = out.get(t.productId) ?? { session: 0, other: 0 };
        gone[t.kind === 'session' ? 'session' : 'other'] -= t.qty;
        out.set(t.productId, gone);
    }

    const bounds = new Map<string, Bound[]>();
    for (const s of services) {
        const mine = new Map<string, number>();
        for (const line of s.recipe ?? []) mine.set(line.productId, (mine.get(line.productId) ?? 0) + (Number(line.quantity) || 0));
        for (const [id, qty] of mine) if (qty > 0) bounds.set(id, [...(bounds.get(id) ?? []), { id: s.id, service: s.name, qty }]);
    }

    // Her günün ne kadarı daha dolmadı: 0 her zamanki kadar dolu, 1 bomboş
    let held = 0, open = 0, started = false;
    for (let d = 1 - LOOKBACK; d < 0; d++) {
        const n = sessions.get(d) ?? 0;
        // Takvime yeni başlayan salonun başlamadan önceki günleri boş gün sayılmaz
        started ||= n > 0 || d >= -7;
        if (!started) continue;
        held += n;
        if (n || !closed(d)) open++;
    }
    const usual = open ? held / open : 0;
    const room = Array.from({ length: FAR }, (_, d) => (closed(d) || !usual ? 0 : Math.max(0, 1 - (sessions.get(d) ?? 0) / usual)));
    const pace: Pace = { today, closed, room };

    const items: Item[] = [], untracked: Product[] = [];
    for (const p of products) {
        if (p.tracksStock === false) { untracked.push(p); continue; }
        items.push(itemOf(p, levels[p.id], needs.get(p.id) ?? [], bounds.get(p.id) ?? [], out.get(p.id) ?? { session: 0, other: 0 }, pace));
    }
    items.sort((a, b) => order(a) - order(b) || a.p.name.localeCompare(b.p.name, 'tr'));
    untracked.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    return { today, items, byId: new Map(items.map((i) => [i.p.id, i])), untracked, sessions, days: byDay, closed };
}

const order = (i: Item): number => (i.state === 'say' ? -2 : i.state === 'bitti' ? -1 : i.state === 'yeni' ? 8e5 : i.day === null ? 9e5 : i.at);

interface Gone { session: number; other: number }
interface Pace { today: string; closed: (day: number) => boolean; room: number[] }

function itemOf(p: Product, level: StockLevel | undefined, list: Need[], bound: Bound[], gone: Gone, { today, closed, room }: Pace): Item {
    const qty = round(level?.qty ?? 0), sells = sellsIn(p), pack = packOf(p)?.size ?? 1, low = !!p.threshold && qty > 0 && qty <= p.threshold;
    const expires = p.expiresOn ? dayOff(p.expiresOn, today) : null;
    const base = { p, qty, bound, low, expires, sells };
    // Hiç sayılmamış ürünün sıfırı gerçek sıfır değildir: "9 seansa yetmiyor" demek uydurma olur
    if (!level) return { ...base, state: 'yeni', day: null, at: 0, visits: null, short: [], rate: 0, buy: 1, next: list };

    // 1 · Takvimdeki seanslar, sırayla
    let left = qty, visits = 0, end: Visit | null = null, last = 0, booked = 0;
    const next: Need[] = [], short: Visit[] = [], need = new Map<number, number>();
    for (const { v, qty: n } of list) {
        last = v.day;
        need.set(v.day, (need.get(v.day) ?? 0) + n);
        if (v.day < HORIZON) booked += n;
        if (!end && left >= n) { left = round(left - n); visits++; next.push({ v, qty: n, left }); }
        else { end ??= v; if (v.day < HORIZON) { short.push(v); next.push({ v, qty: n, left: null }); } }
    }

    // 2 · Gün gün: randevular + o günün boş yerine düşen pay
    const age = Math.min(LOOKBACK, Math.max(7, 1 - dayOff(localDay(level.firstAt), today)));
    let opened = 0;
    for (let d = 1 - age; d <= 0; d++) if (!closed(d)) opened++;
    const perDay = (n: number) => Math.max(0, n) / Math.max(1, opened), bySession = perDay(gone.session), byHand = perDay(gone.other);
    const history = bySession + byHand > 0;
    const expected = (d: number): number => {
        const extra = closed(d) ? 0 : history ? byHand + (d < 2 ? 0 : bySession * room[d])
            // Geçmişi yoksa hız randevulardan çıkar; son randevudan sonra yürür
            : d > last ? booked / HORIZON : 0;
        return (need.get(d) ?? 0) + extra;
    };
    let used = 0, two = 0, at: number | null = null;
    if (history || list.length) {
        for (let d = 0; d < FAR; d++) {
            const n = expected(d);
            if (d < HORIZON) two += n;
            if (at === null && n > 0 && used + n > qty + 0.005) at = d + Math.min(0.99, Math.max(0, qty - used) / n);
            used += n;
            if (at !== null && d >= HORIZON) break;
        }
        at ??= FAR;
    }
    if (end && (at === null || Math.floor(at) >= end.day)) at = end.day + Math.min(0.99, Math.max(0, (toMin(end.time) - 540) / 600));
    if (qty <= 0) at = 0;

    const day = at === null ? null : Math.floor(at);
    if (bound.length && !end) visits += Math.floor(left / (bound.reduce((sum, b) => sum + b.qty, 0) / bound.length) + 1e-9);
    const state: ItemState = qty < 0 ? 'say' : qty === 0 ? 'bitti' : day === null ? 'belirsiz' : day < 7 ? 'hafta' : 'yeter';
    return {
        ...base, state, day, at: at ?? 0, short, next,
        rate: history ? Math.max(0, gone.session + gone.other) / age : booked / HORIZON,
        visits: bound.length && qty > 0 ? visits : null,
        buy: Math.max(1, Math.ceil((Math.max(two, p.threshold || 0) - Math.max(0, qty)) / pack - 1e-9)),
    };
}

// ── Ürünün sözleri ──────────────────────────────────────────────────────────

export const urgent = (i: Item): boolean => i.state === 'bitti' || i.state === 'say' || i.state === 'hafta' || i.low;
/** Ne hizmete bağlı ne satılık, hareketi de yok: ne zaman biteceği hesaplanamaz */
export const unbound = (i: Item): boolean => !i.sells && !i.bound.length && i.state === 'belirsiz';
/** Mal bitmeden son kullanma tarihi geçecek (bir ay içinde) ya da geçmiş */
export const expiring = (i: Item): boolean => i.expires !== null && i.expires <= 30 && i.qty > 0 && (i.expires < 0 || i.day === null || i.expires < i.day);
export const expiryText = (i: Item, today: string): string => (i.expires === null ? '' : i.expires < 0 ? `Son tarihi geçti, ${dayMonth(i.expires, today)}` : i.expires === 0 ? 'Son tarihi bugün' : `Son tarihi ${dayMonth(i.expires, today)}`);
/** Bu hafta: "Perşembe", sonrası: "14 Ocak’ta" */
const when = (day: number, today: string) => (day === 0 ? 'Bugün' : day === 1 ? 'Yarın' : day < 7 ? weekday(day, today) : onDay(day, today));

/** Ürünün tek cümlesi */
export function sentence(i: Item, today: string): string {
    if (i.state === 'yeni') return 'Henüz sayılmadı';
    if (i.state === 'say') return 'Eksiye düştü, rafı say';
    if (i.state === 'bitti') return 'Bitti';
    if (i.low && (i.day === null || i.day >= 7)) return 'Alt sınırın altında';
    if (unbound(i)) return 'Hizmete bağlı değil';
    if (i.day === null) return 'Hiç azalmıyor';
    if (i.visits === 0 && i.short.length) return `${when(i.short[0].day, today)} yetmiyor`;
    if (i.day < HORIZON) return `${when(i.day, today)} biter`;
    return i.day <= 60 ? `${untilDay(i.day, today)} kadar yeter` : 'İki aydan uzun yeter';
}
export function lasting(i: Item): string {
    if (i.state === 'yeni') return 'Say, gerisini seanslar düşsün';
    if (i.visits !== null) return i.visits === 0 ? 'Bir seanslık yok' : `${fmt(i.visits)} seans yeter`;
    if (i.rate > 0) {
        const week = i.rate * 7, n = isPiece(unitOf(i.p)) ? Math.round(week) : Math.round(week / 5) * 5;
        // Haftada birden az giden üründe "haftada 1" yanlış olur
        if (n < 1) return `Ayda ${amount(i.p, Math.max(1, Math.round(i.rate * 30)))} ${i.sells ? 'satılıyor' : 'gidiyor'}`;
        return `Haftada ${amount(i.p, n)} ${i.sells ? 'satılıyor' : 'gidiyor'}`;
    }
    if (unbound(i)) return 'Seans bitince düşmez';
    return i.qty <= 0 ? 'Son dört haftada hareket yok' : 'Son dört haftada hiç azalmadı';
}
export const shortText = (i: Item): string => (i.short.length ? `${i.short.length} seansa yetmiyor` : '');
/** Karttaki ikinci satır: ne kadar yetiyor, ne kadar yetmiyor */
export const detail = (i: Item): string => (i.qty <= 0
    ? (i.state === 'yeni' ? lasting(i) : shortText(i) || lasting(i))
    : `${lasting(i)}${i.short.length ? `, ${i.visits ? 'sonraki ' : ''}${shortText(i)}` : ''}`);

export const shopping = (s: Shelf): Item[] => s.items.filter((i) => urgent(i) && i.state !== 'say');
export const toCount = (s: Shelf): Item[] => s.items.filter((i) => i.state === 'say');
export const worth = (s: Shelf): number => s.items.reduce((sum, i) => sum + Math.max(0, i.qty) * (i.p.cost || 0), 0);
export const endingOn = (s: Shelf, day: number): number => s.items.filter((i) => i.qty > 0 && i.day === day).length;

/** Başlığın altındaki cümle, acil olan önce. Üçten fazlası sığmaz; gerisi rafta kendi grubunda durur. */
export function summaryParts(s: Shelf): string[] {
    const count = (f: (i: Item) => boolean) => s.items.filter(f).length;
    const gone = count((i) => i.state === 'say' || i.state === 'bitti'), week = count((i) => i.state === 'hafta');
    const low = count((i) => i.low && i.state !== 'hafta'), fresh = count((i) => i.state === 'yeni');
    const parts = [gone && `${gone} ürün yok`, week && `${week} ürün bu hafta bitiyor`, low && `${low} ürün alt sınırın altında`, fresh && `${fresh} ürün henüz sayılmadı`].filter((x): x is string => !!x);
    return parts.length ? parts.slice(0, 3) : [s.items.length ? 'Hepsi yeterli' : 'Stoğu tutulan ürün yok'];
}

// ── Gruplar ─────────────────────────────────────────────────────────────────

export type GroupKey = 'simdi' | 'hafta' | 'yeni' | 'yeter' | 'bagsiz';
export const GROUP_NAME: Record<GroupKey, string> = { simdi: 'Şimdi bak', hafta: 'Bu hafta biter', yeni: 'Henüz sayılmadı', yeter: 'Yeterli', bagsiz: 'Kendiliğinden düşmeyen' };
export const groupOf = (i: Item): GroupKey => (i.state === 'yeni' ? 'yeni'
    : i.qty <= 0 || i.low || (i.day !== null && i.day <= 1) ? 'simdi'
        : i.state === 'hafta' ? 'hafta' : unbound(i) ? 'bagsiz' : 'yeter');

const fold = (s: string) => s.toLocaleLowerCase('tr');
/** Ad, bölüm ya da barkod; barkod bire bir aranır */
export function findProducts<T>(list: T[], query: string, of: (x: T) => Product): T[] {
    const q = fold(query.trim());
    return q ? list.filter((x) => { const p = of(x); return fold(p.name).includes(q) || fold(sectionOf(p)).includes(q) || p.barcode === query.trim(); }) : list;
}
export const looksLikeBarcode = (text: string): boolean => /^\d{6,}$/.test(text.trim());

// ── Bir günün rafı ──────────────────────────────────────────────────────────

export type DayGroup = 'eksik' | 'dusen' | 'gelen' | 'sirada' | 'yeni';
export const DAY_GROUPS: DayGroup[] = ['eksik', 'dusen', 'gelen', 'sirada', 'yeni'];
export const DAY_GROUP_NAME: Record<DayGroup, [today: string, other: string]> = {
    eksik: ['Bugün yetmeyen', 'Yetmeyen'], dusen: ['Düşen', 'Düşen'], gelen: ['Gelen', 'Gelen'], sirada: ['Gün bitene kadar düşecek', 'Yeten'],
    yeni: ['Henüz sayılmadı', 'Henüz sayılmadı'],
};
/** O gün ne geldi, ne düştü, ne düşecek, yetiyor mu. Ürün başına tek satır. */
export interface DayItem { i: Item; group: DayGroup; head: string; sub: string; have: string; left: number }

const upper = (t: string) => t.charAt(0).toLocaleUpperCase('tr') + t.slice(1);
export function dayShelf(s: Shelf, day: number): DayItem[] {
    const out: DayItem[] = [], of = s.days.get(day);
    for (const i of s.items) {
        const { p } = i, totals = of?.get(p.id) ?? [], due = i.next.filter((x) => x.v.day === day);
        if (!totals.length && !due.length) continue;
        const sum = (...kinds: DayKind[]) => round(Math.abs(totals.filter((t) => kinds.includes(t.kind)).reduce((a, t) => a + t.qty, 0)));
        const times = (kind: DayKind) => totals.find((t) => t.kind === kind)?.n ?? 0;
        const came = sum('in'), went = sum('session', 'usage', 'sale', 'waste'), needed = round(due.reduce((a, x) => a + x.qty, 0)), n = due.length;
        const fresh = i.state === 'yeni', missing = fresh ? 0 : due.filter((x) => x.left === null).length;
        // İleri bir günde raftaki miktar yanıltır: o güne kadarki seanslar düşülür
        const before = day > 0 ? i.next.filter((x) => x.v.day < day && x.left !== null) : [], left = before.length ? before[before.length - 1].left! : i.qty;
        const have = fresh ? 'Henüz sayılmadı' : day > 0 ? `O gün elde ${inPacks(p, left)}` : day < 0 ? `Şimdi rafta ${inPacks(p, left)}` : `Rafta ${inPacks(p, left)}${missing && went ? `, bugün ${fmt(went)} düştü` : ''}`;
        const push = (group: DayGroup, head: string, sub: string) => out.push({ i, group, head, sub, have, left });
        if (missing) { push('eksik', `${amount(p, needed)} lazım`, n === 1 ? 'Seansa yetmiyor' : missing === n ? `${n} seansın hiçbirine yetmiyor` : `${n} seansın ${missing} tanesine yetmiyor`); continue; }
        const from = [times('session') && `${times('session')} seansta`, times('sale') && 'Kasa’da satıldı', times('usage') && 'elle çıkarıldı', times('waste') && 'fire'].filter(Boolean).join(', ');
        const more = needed ? `${amount(p, needed)} daha düşecek` : '';
        if (came) push('gelen', `${amount(p, came)} geldi`, [went && `${amount(p, went)} düştü`, more].filter(Boolean).join(', ') || 'Stoğa girdi');
        else if (went) push('dusen', `${amount(p, went)} düştü`, more || upper(from));
        else if (needed && fresh) push('yeni', `${amount(p, needed)} lazım`, `${n} seans`);
        else if (needed) push('sirada', day === 0 ? `${amount(p, needed)} düşecek` : `${amount(p, needed)} lazım`, `${n} seans, sonra ${amount(p, due[n - 1].left!)} kalır`);
        else { const d = round(totals.reduce((a, t) => a + t.qty, 0)); push('dusen', 'Sayıldı', d ? `${amount(p, Math.abs(d))} ${d < 0 ? 'eksik' : 'fazla'} çıktı` : 'Kayıtla aynı'); }
    }
    return out;
}

// ── Giren çıkan ─────────────────────────────────────────────────────────────

/** Hareket hangi güne ait: geçmiş günün seansı sonradan bitirildiyse o güne. */
export const movementDay = (m: StockMovement, today: string): number =>
    dayOff(localDay(m.happenedAt ? new Date(new Date(m.happenedAt).getTime() - 1000).toISOString() : m.createdAt), today);

export function movementText(m: StockMovement, visit: Reservation | undefined, today: string): { title: string; sub: string } {
    const note = m.note?.trim() ?? '', [head, ...rest] = note.split(' · '), tail = rest.join(', ');
    const at = new Date(m.createdAt), clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    const day = sayDay(movementDay(m, today), today), sub = [`${day}${m.happenedAt ? (visit ? ` ${visit.startTime.slice(0, 5)}` : '') : ` ${clock}`}`, visit?.staffName].filter(Boolean).join(', ');
    const name = { in: 'Mal geldi', usage: 'Kullanıldı', waste: 'Fire', count: 'Sayım' } as const;
    if (m.reservationId && m.type === 'usage') return { title: visit ? `${visit.service}, ${visit.customerName}` : [head, tail].filter(Boolean).join(', ') || 'Seans', sub };
    if (m.type === 'sale') return { title: ['Satıldı', visit?.customerName || (m.reservationId ? tail : '')].filter(Boolean).join(', '), sub: m.reservationId ? sub : `${sub}, Kasa` };
    return { title: note ? `${name[m.type]}, ${note}` : name[m.type], sub };
}

export { tl };
