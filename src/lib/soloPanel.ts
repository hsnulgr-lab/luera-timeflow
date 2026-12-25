import type { Customer, Reservation, Service, TreatmentPlan } from '@/types';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { clockMin } from './slotResolution.ts';
import { phaseOf } from './sessionPhase.ts';
import { recallDaysFor } from './appointmentFlow.ts';
import { isBlockedFor } from './serviceEligibility.ts';
import { normalizePhone } from './phone.ts';

// ── Tek kişilik panelin hesabı ──────────────────────────────────────────────
// "Şu an" kartı ve "Günün planı" (docs/panel-tek-kisilik/Yeni*.dc.html).
// Saf modül: React, Supabase ve DOM yok. Saatler gün içi dakikadır (14:30 → 870).

/** Kasadaki müşteri bu kadar dakika "şu an" sayılır; sonra günün borcuna düşer. */
export const TILL_FRESH_MIN = 30;
/** Bundan kısa boşluk önerilmez. */
export const MIN_GAP_MIN = 30;

const pad = (n: number) => String(n).padStart(2, '0');
export const hhmm = (min: number): string => `${pad(Math.floor(min / 60))}:${pad(Math.round(min) % 60)}`;
const ceil5 = (min: number) => Math.ceil(min / 5) * 5;
export const startOf = (r: Reservation) => clockMin(r.startTime);
/** Bitiş; gece yarısını aşan ya da bozuk kayıtta başlangıçtan önceye düşmez. */
export const endOf = (r: Reservation) => {
    const s = startOf(r), e = clockMin(r.endTime);
    return e > s ? e : r.endDate && r.endDate > r.date ? 24 * 60 : s + 15;
};

/** Gelmedi: elle işaretlendi ya da saati bitti ve müşteri hiç gelmedi. */
export const isMissed = (r: Reservation, nowMin: number): boolean =>
    phaseOf(r) === 'wait' && (Boolean(r.noShowAt) || endOf(r) < nowMin);

export interface SoloDay {
    current: Reservation | null;
    next: Reservation | null;
    /** Bitmiş satırlar: tek satıra katlanır. */
    past: Reservation[];
    /** Planda açık duranlar. */
    plan: Reservation[];
}

/** Günü böler: şu anki kişi, sıradaki, katlanan geçmiş ve açık plan. */
export function splitDay(today: Reservation[], now: Date, cashOn: boolean): SoloDay {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const list = today.filter((r) => r.status !== 'cancelled').sort((a, b) => startOf(a) - startOf(b));
    const by = (p: string) => list.filter((r) => phaseOf(r) === p);
    const active = by('active'), arrived = by('arrived');
    const till = cashOn ? by('done') : [];
    const fresh = till.filter((r) => r.serviceEndedAt
        && now.getTime() - new Date(r.serviceEndedAt).getTime() <= TILL_FRESH_MIN * 60_000);
    const upcoming = list.filter((r) => phaseOf(r) === 'wait' && !isMissed(r, nowMin));
    const last = <T,>(xs: T[]): T | undefined => xs[xs.length - 1];

    // Tek kişi çalışırken önce kasadaki uğurlanır, sonra bekleyen içeri alınır.
    const current = active[0] ?? last(fresh) ?? arrived[0] ?? upcoming[0] ?? last(till) ?? null;
    const next = [...arrived, ...upcoming].find((r) => r.id !== current?.id) ?? null;

    const isPast = (r: Reservation) => r.id !== current?.id && endOf(r) <= nowMin
        && (phaseOf(r) === 'done' || phaseOf(r) === 'completed' || isMissed(r, nowMin));
    return { current, next, past: list.filter(isPast), plan: list.filter((r) => !isPast(r)) };
}

export interface PastSummary { done: number; missed: number; paid: number; debt: number; open: Reservation[] }

/** Katlı satırın metni için sayılar. `paidOf` gerçek tahsilattır, liste fiyatı değil. */
export function summarizePast(
    past: Reservation[], cashOn: boolean,
    amountOf: (r: Reservation) => number, paidOf: (r: Reservation) => number,
): PastSummary {
    const finished = past.filter((r) => phaseOf(r) !== 'wait');
    const open = cashOn ? finished.filter((r) => phaseOf(r) === 'done') : [];
    return {
        done: finished.length,
        missed: past.length - finished.length,
        paid: finished.reduce((n, r) => n + paidOf(r), 0),
        debt: open.reduce((n, r) => n + Math.max(0, amountOf(r) - paidOf(r)), 0),
        open,
    };
}

export interface ExtendInfo {
    /** "+5 dk" basılınca yazılacak bitiş; yer yoksa null. */
    to: string | null;
    /** Hemen ardından gelen randevu ve kalan ara. */
    follower: Reservation | null;
    slack: number | null;
}

/**
 * İşlemi uzatma: sınır sıradaki randevunun başıdır (veritabanı üst üste binen
 * kaydı zaten reddeder). Süre aşılmışsa yeni bitiş şimdiden sonraya atlar.
 */
export function extendInfo(cur: Reservation, today: Reservation[], nowMin: number): ExtendInfo {
    const end = endOf(cur);
    const follower = today
        .filter((r) => r.id !== cur.id && r.status !== 'cancelled' && startOf(r) >= end)
        .sort((a, b) => startOf(a) - startOf(b))[0] ?? null;
    const limit = follower ? startOf(follower) : 23 * 60 + 55;
    const to = Math.min(limit, Math.max(end + 5, ceil5(nowMin + 1)));
    return {
        to: !cur.endDate && to > end ? hhmm(to) : null,
        follower,
        slack: follower ? startOf(follower) - end : null,
    };
}

export interface Gap { id: string; from: number; to: number }
export interface DayHours { open: number; close: number; off: boolean }

/** Mesainin kalanındaki boş aralıklar. Kimlik bitişten gelir: dakika ilerleyince seçim düşmez. */
export function freeGapsOf(today: Reservation[], hours: DayHours, nowMin: number): Gap[] {
    if (hours.off) return [];
    let cur = Math.max(hours.open, ceil5(nowMin));
    const out: Gap[] = [];
    const push = (from: number, to: number) => {
        if (to - from >= MIN_GAP_MIN) out.push({ id: `g${to}`, from, to });
    };
    for (const r of today.filter((x) => x.status !== 'cancelled').sort((a, b) => startOf(a) - startOf(b))) {
        push(cur, Math.min(startOf(r), hours.close));
        cur = Math.max(cur, endOf(r));
    }
    push(cur, hours.close);
    return out;
}

/** Aralığa sığan hizmetler, en çok yapılandan başlayarak. */
export function fittingServices(gap: Gap, services: Service[], history: Reservation[], max = 4): Service[] {
    const used = new Map<string, number>();
    for (const r of history) used.set(r.service, (used.get(r.service) ?? 0) + 1);
    return services
        .map((s, i) => ({ s, i, n: used.get(s.name) ?? 0 }))
        .filter(({ s }) => s.duration > 0 && s.duration <= gap.to - gap.from)
        .sort((a, b) => b.n - a.n || a.i - b.i)
        .slice(0, max)
        .map(({ s }) => s);
}

export interface DueCustomer { customer: Customer; service: Service; days: number; packageLeft: number }

/**
 * Zamanı gelen müşteriler: son geldiği hizmetin dönüş süresi dolmuş, ileri
 * randevusu yok, yazılabilir numarası var ve işlem ona yasak değil. Dönüş
 * süresinin üç katını geçen kişi "zamanı gelen" değil kayıp müşteridir;
 * o iş karşılamadaki fırsat çarkında.
 */
export function dueCustomers(o: {
    customers: Customer[]; reservations: Reservation[]; services: Service[];
    todayISO: string; sector?: string | null; sectorRecallDays?: number;
    packageOf?: (customerId: string) => TreatmentPlan | undefined;
}): DueCustomer[] {
    const last = new Map<string, Reservation>();
    const booked = new Set<string>();
    for (const r of o.reservations) {
        if (r.status === 'cancelled' || !r.customerId) continue;
        if (r.date >= o.todayISO) { booked.add(r.customerId); continue; }
        if (phaseOf(r) === 'wait' && !r.isPaid) continue;   // gelmediği randevu ziyaret değildir
        const prev = last.get(r.customerId);
        if (!prev || prev.date < r.date) last.set(r.customerId, r);
    }
    const out: (DueCustomer & { score: number })[] = [];
    for (const customer of o.customers) {
        const r = last.get(customer.id);
        if (!r || booked.has(customer.id) || !normalizePhone(customer.phone)) continue;
        const service = o.services.find((s) => s.name === r.service);
        if (!service || isBlockedFor(customer, service, o.sector)) continue;
        const recall = recallDaysFor(r.service, o.services, o.sectorRecallDays);
        if (!recall) continue;
        const days = Math.round((Date.parse(`${o.todayISO}T12:00:00Z`) - Date.parse(`${r.date}T12:00:00Z`)) / 86_400_000);
        if (days < recall || days > recall * 3) continue;
        const plan = o.packageOf?.(customer.id);
        const packageLeft = plan ? Math.max(0, plan.sessionCount - plan.sessionsDone) : 0;
        out.push({ customer, service, days, packageLeft, score: (packageLeft > 0 ? 10 : 0) + days / recall });
    }
    return out.sort((a, b) => b.score - a.score)
        .map(({ customer, service, days, packageLeft }) => ({ customer, service, days, packageLeft }));
}

// ── Dakika cetveli ──────────────────────────────────────────────────────────

export type TickTone = 'past' | 'next' | 'ext' | 'mark';
export interface Tick { tone: TickTone; big: boolean; now: boolean }

/** `from`–`to` arasını en çok ~60 çizgiyle böler; şimdiki çizgi uzundur. */
export function rulerTicks(o: { from: number; to: number; now: number; extFrom?: number; mark?: [number, number] }): Tick[] {
    const span = Math.max(1, o.to - o.from);
    const step = [1, 2, 5, 10, 15, 30].find((s) => span / s <= 62) ?? 60;
    const n = Math.max(1, Math.round(span / step));
    const at = o.now < o.from || o.now > o.to ? -1 : Math.min(n, Math.round((o.now - o.from) / step));
    const every = step === 1 ? 5 : step === 5 ? 12 : 60 % step === 0 ? Math.max(2, 60 / step) : 5;
    return Array.from({ length: n + 1 }, (_, i) => {
        const m = o.from + i * step;
        const tone: TickTone = o.mark && m >= o.mark[0] && m <= o.mark[1] ? 'mark'
            : o.extFrom !== undefined && m > o.extFrom ? 'ext'
                : m < o.now ? 'past' : 'next';
        return { tone, big: i % every === 0, now: i === at };
    });
}

// ── Planın dikey ekseni ─────────────────────────────────────────────────────

const PX_MIN = 1.6;          // saat başına 96 px
const CARD_MIN_PX = 48;      // kısa seans da okunur ve basılabilir kalsın
const LONG_GAP_MIN = 120;    // bundan uzun boşluk sıkıştırılır: bomboş gün dört ekran olmasın
const PASSED_GAP_PX = 56;

export interface PlanAxis { from: number; to: number; height: number; y: (min: number) => number; hours: number[] }

/** Dolu aralıklar gerçek ölçüde, uzun ve geçmiş boşluklar sıkıştırılmış eksen. */
export function planAxis(o: { items: Reservation[]; gaps: Gap[]; nowMin: number }): PlanAxis {
    const spans = o.items.map((r) => ({ s: startOf(r), e: endOf(r) }));
    const starts = [...spans.map((x) => x.s), ...o.gaps.map((g) => g.from)];
    const ends = [...spans.map((x) => x.e), ...o.gaps.map((g) => g.to)];
    if (starts.length === 0) return { from: 0, to: 0, height: 0, y: () => 0, hours: [] };
    const from = Math.floor(Math.min(...starts) / 60) * 60;
    const to = Math.max(...ends);

    const cuts = [...new Set([from, to, ...starts, ...ends])].filter((m) => m >= from && m <= to).sort((a, b) => a - b);
    const segs: { a: number; b: number; y: number; h: number }[] = [];
    let y = 0;
    for (let i = 0; i + 1 < cuts.length; i++) {
        const a = cuts[i], b = cuts[i + 1], len = b - a;
        const over = spans.filter((x) => x.s < b && x.e > a);
        let h = len * PX_MIN;
        if (over.length > 0) {
            h = len * Math.max(PX_MIN, ...over.map((x) => CARD_MIN_PX / (x.e - x.s)));
        } else if (o.gaps.some((g) => g.from < b && g.to > a)) {
            if (len > LONG_GAP_MIN) h = LONG_GAP_MIN * PX_MIN + (len - LONG_GAP_MIN) * (32 / 60);
        } else {
            h = Math.min(h, PASSED_GAP_PX);   // geçmiş, mesai dışı ya da yarım saatten kısa ara
        }
        segs.push({ a, b, y, h });
        y += h;
    }
    const pos = (m: number) => {
        if (m <= from) return 0;
        const s = segs.find((x) => m <= x.b);
        return s ? s.y + ((m - s.a) / (s.b - s.a)) * s.h : y;
    };
    // Etiketler birbirine ve şimdiki saatin hapına binmesin
    const nowY = o.nowMin >= from && o.nowMin <= to ? pos(o.nowMin) : null;
    const hours: number[] = [];
    let lastY = -Infinity;
    for (let m = from; m <= to; m += 60) {
        const py = pos(m);
        if (py - lastY < 28 || (nowY !== null && Math.abs(py - nowY) < 24)) continue;
        hours.push(m);
        lastY = py;
    }
    return { from, to, height: y, y: pos, hours };
}
