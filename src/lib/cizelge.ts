import type { Reservation, Resource, Staff, WorkingHours } from '@/types';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { holders, isMissed, saate, staffOnShift, staffUntil, type Away } from './panelGun.ts';
import { phaseOf } from './sessionPhase.ts';

// ── Operasyon kontrolü · Çizelge ────────────────────────────────────────────
// Saatler yatay, uzmanlar (ya da üniteler) satır. Burası saf hesap: React,
// Supabase ve DOM yok. Tasarım: docs/operasyon-kontrolu/mark-1-calisma.
//
// Yer tutma kuralı her yerde veritabanınınki (060): iptal dışındaki HER kayıt
// saatini tutar, biten ve gelmeyen de. Çizelge "boş" deyip kaydı reddettirmesin.

export const NONE = '__none';

export const toMin = (hm: string): number => {
    const [h, m] = hm.split(':').map(Number);
    return h * 60 + (m || 0);
};
export const toHM = (min: number): string =>
    `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const minOf = (d: Date): number => d.getHours() * 60 + d.getMinutes();

/** next planlı · no gelmedi · wait bekliyor · act işlemde · till kasada · done kapandı */
export type OpsState = 'next' | 'no' | 'wait' | 'act' | 'till' | 'done';

export interface OpsItem {
    r: Reservation;
    id: string;
    st: OpsState;
    start: number;
    end: number;
    /** Geldi · Başladı · Bitti damgaları, gün içi dakika */
    arrived?: number;
    began?: number;
    ended?: number;
}

export function stateOf(r: Reservation, now: Date): OpsState {
    if (isMissed(r, now)) return 'no';
    return ({ wait: 'next', arrived: 'wait', active: 'act', done: 'till', completed: 'done' } as const)[phaseOf(r)];
}

export function opsItem(r: Reservation, now: Date): OpsItem {
    const stamp = (iso?: string) => (iso ? minOf(new Date(iso)) : undefined);
    const start = toMin(r.startTime), end = toMin(r.endTime);
    return {
        r, id: r.id, st: stateOf(r, now), start, end: end > start ? end : start + 15,
        arrived: stamp(r.customerArrivedAt), began: stamp(r.arrivedAt), ended: stamp(r.serviceEndedAt),
    };
}

/** Durumun tek cümlesi. `alert` yalnız normal dışında: gecikme, uzun bekleme, süre aşımı. */
export function statusOf(it: OpsItem, all: OpsItem[], now: number): { text: string; alert: boolean } {
    const say = (text: string, alert = false) => ({ text, alert });
    if (it.st === 'act') {
        const left = it.end - now;
        return left > 0 ? say(`${left} dk kaldı`) : left === 0 ? say('Süre doldu') : say(`${-left} dk aştı`, true);
    }
    if (it.st === 'wait') {
        const mins = Math.max(0, now - (it.arrived ?? now));
        return mins < 1 ? say('Şimdi geldi') : say(`${mins} dk bekliyor`, mins >= 10);
    }
    if (it.st === 'till') return say('Ödeme bekliyor');
    if (it.st === 'done') return say('Bitti');
    if (it.st === 'no') return say('Gelmedi');
    if (now - it.start >= 5) return say(`${now - it.start} dk gecikti`, true);
    const holding = all.find((o) => o.st === 'act' && it.r.staffId && o.r.staffId === it.r.staffId && Math.max(o.end, now) > it.start);
    if (holding) return say('Gecikebilir', true);
    if (it.start - now <= 30 && it.start >= now) return say(it.start === now ? 'Birazdan' : `${it.start - now} dk sonra`);
    return say(it.r.customerConfirm === 'yes' ? 'Gelirim dedi' : 'Planlı');
}

/** Sırası gelen işin düğmesi: uzun (çubukta) ve kısa (kartta) hâli. */
export function actionOf(st: OpsState, cashOn: boolean): { long: string; short: string } | null {
    if (st === 'next') return { long: 'Geldi', short: 'Geldi' };
    if (st === 'wait') return { long: 'Kabine al', short: 'Kabine al' };
    if (st === 'act') return { long: 'İşlemi bitir', short: 'Bitir' };
    return st === 'till' && cashOn ? { long: 'Kasayı aç', short: 'Kasa' } : null;
}

/** Sıradaki işler, aciliyet sırasıyla: uzun bekleyen, süresi aşan, bekleyen, geciken, yaklaşan… */
export function queueOf(all: OpsItem[], now: number, cashOn: boolean): OpsItem[] {
    const rank = (it: OpsItem) => {
        const { alert } = statusOf(it, all, now);
        const ahead = it.start - now;
        if (it.st === 'wait') return alert ? 0 : 2;
        if (it.st === 'act') return alert ? 1 : 5;
        if (it.st === 'next') return ahead <= -5 ? 2.5 : ahead <= 15 ? 3 : 6;
        return 4;
    };
    return all.filter((it) => actionOf(it.st, cashOn)).sort((a, b) => rank(a) - rank(b) || a.start - b.start);
}

// ── Saat ekseni ─────────────────────────────────────────────────────────────

export interface AxisSeg { kind: 'hours' | 'gap'; from: number; to: number }

/**
 * Günün saatleri: mesai + mesai dışına taşan işler. Tek aykırı seans (gece
 * 00:14) bütün günü esnetmesin diye mesai dışında kalan 2+ saatlik boşluk katlanır.
 */
export function daySegments(open: number, close: number, items: { start: number; end: number }[], now: number): AxisSeg[] {
    let lo = Math.min(open, ...items.map((i) => i.start));
    let hi = Math.max(close, ...items.map((i) => i.end));
    if (now >= lo - 60 && now <= hi + 60) { lo = Math.min(lo, now); hi = Math.max(hi, now); }
    const from = Math.max(0, Math.floor(lo / 60));
    const to = Math.min(24, Math.max(from + 4, Math.ceil(hi / 60)));
    const used = (h: number) => (h >= Math.floor(open / 60) && h < Math.ceil(close / 60))
        || items.some((i) => i.start < (h + 1) * 60 && i.end > h * 60);

    const out: AxisSeg[] = [];
    for (let h = from; h < to;) {
        let j = h;
        const on = used(h);
        while (j < to && used(j) === on) j++;
        const kind = on || j - h < 2 ? 'hours' : 'gap';
        const last = out[out.length - 1];
        if (kind === 'hours' && last?.kind === 'hours') last.to = j * 60;
        else out.push({ kind, from: h * 60, to: j * 60 });
        h = j;
    }
    return out;
}

export interface Axis {
    from: number;
    to: number;
    width: number;
    perMin: number;
    segs: (AxisSeg & { x: number; w: number })[];
    ticks: number[];
    x: (min: number) => number;
    at: (px: number) => number;
}

/** Saatleri genişliğe yayar; sığmazsa saat başına en az `minHour` kalır, çizelge yana kayar. */
export function axisOf(raw: AxisSeg[], avail: number, minHour = 92, band = 40): Axis {
    const hours = raw.reduce((n, s) => n + (s.kind === 'hours' ? (s.to - s.from) / 60 : 0), 0);
    const gaps = raw.filter((s) => s.kind === 'gap').length;
    const hour = Math.max(minHour, (avail - gaps * band) / Math.max(1, hours));
    let x = 0;
    const segs = raw.map((s) => {
        const w = s.kind === 'gap' ? band : ((s.to - s.from) / 60) * hour;
        const seg = { ...s, x, w };
        x += w;
        return seg;
    });
    const from = segs[0]?.from ?? 0, to = segs[segs.length - 1]?.to ?? 0;
    const ticks = [...new Set(segs.flatMap((s) => (s.kind === 'gap' ? [s.from, s.to]
        : Array.from({ length: (s.to - s.from) / 60 + 1 }, (_, i) => s.from + i * 60))))];
    return {
        from, to, segs, ticks, width: x, perMin: hour / 60,
        x: (min) => {
            const s = segs.find((g) => min >= g.from && min <= g.to);
            return s ? s.x + ((min - s.from) / (s.to - s.from)) * s.w : min < from ? 0 : x;
        },
        at: (px) => {
            const s = segs.find((g) => px >= g.x && px < g.x + g.w);
            return s ? s.from + ((px - s.x) / s.w) * (s.to - s.from) : px < 0 ? from - 1 : to + 1;
        },
    };
}

/** Aynı satırda üst üste binen seanslar alt alta sıraya girer. */
export function stackRows(items: { id: string; start: number; end: number }[]): { row: Map<string, number>; rows: number } {
    const ends: number[] = [];
    const row = new Map<string, number>();
    for (const it of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
        let k = ends.findIndex((e) => e <= it.start);
        if (k < 0) k = ends.length;
        ends[k] = it.end;
        row.set(it.id, k);
    }
    return { row, rows: Math.max(1, ends.length) };
}

// ── Gün: uzmanlar, üniteler, doluluk ────────────────────────────────────────

export interface OpsDay {
    date: string;
    now: number;
    /** Eksenin başı ve sonu; taşıma bunun dışına çıkamaz */
    from: number;
    to: number;
    items: OpsItem[];
    staff: Pick<Staff, 'id' | 'name' | 'workingHours'>[];
    units: Pick<Resource, 'id' | 'name' | 'capacity' | 'type'>[];
    awayOf: (staffId: string) => Away;
}

const others = (d: OpsDay, id?: string) => d.items.filter((i) => i.id !== id).map((i) => i.r);
const capOf = (u?: { capacity?: number }) => Math.max(1, u?.capacity ?? 1);
const unitFull = (d: OpsDay, u: OpsDay['units'][number], from: number, to: number, id?: string) =>
    holders(others(d, id), 'resourceId', u.id, from, to).length >= capOf(u);
/** O ünitede şu an süren işlemler */
const running = (d: OpsDay, unitId: string | undefined, id?: string) =>
    (unitId ? d.items.filter((i) => i.st === 'act' && i.r.resourceId === unitId && i.id !== id).sort((a, b) => a.end - b.end) : []);

/** Ünite şu an dolu mu? Doluysa ilk boşalacak işlem döner. */
export function unitBusy(d: OpsDay, unitId: string | undefined, id?: string): OpsItem | null {
    const unit = d.units.find((u) => u.id === unitId);
    if (!unit) return null;   // silinmiş ya da pasif ünite kimseyi bekletmez
    const list = running(d, unitId, id);
    return list.length >= capOf(unit) ? list[0] : null;
}

function staffBlock(d: OpsDay, id: string, from: number, to: number, except?: string): string | null {
    const who = d.staff.find((s) => s.id === id);
    if (!who) return null;
    const away = d.awayOf(id);
    if (away) return `${who.name} ${away}`;
    if (!staffOnShift(who, d.date, from) || !staffOnShift(who, d.date, to - 1)) return `${who.name} o saatte çalışmıyor`;
    return holders(others(d, except), 'staffId', id, from, to).length ? `${who.name} o saatte dolu` : null;
}

export type Move =
    | { ok: true; start: number; staffId?: string; resourceId?: string }
    /** reason boşsa yer değişmedi: sessizce yerine döner */
    | { ok: false; reason: string };

/** Sürüklenen ya da ileri alınan seans oraya konabilir mi? */
export function planMove(d: OpsDay, it: OpsItem, to: { start: number; staffId?: string; resourceId?: string }, by: 'staff' | 'unit'): Move {
    const no = (reason: string): Move => ({ ok: false, reason });
    const end = to.start + it.end - it.start;
    if (to.start < d.from || end > d.to) return no('Çalışma saati dışında');
    if (to.start < d.now - 30 && to.start !== it.start) return no('Geçmiş saat');

    const moved = to.start !== it.start || (to.staffId ?? '') !== (it.r.staffId ?? '');
    const block = to.staffId && moved ? staffBlock(d, to.staffId, to.start, end, it.id) : null;
    if (block) return no(block);

    let resourceId = to.resourceId;
    const unit = d.units.find((u) => u.id === resourceId);
    if (unit && unitFull(d, unit, to.start, end, it.id)) {
        // Uzman satırında taşınıyorsa ünite ikinci plandadır: aynı türden boş olan alınır
        const free = by === 'staff' ? d.units.find((u) => u.type === unit.type && !unitFull(d, u, to.start, end, it.id)) : undefined;
        if (!free) return no(`${unit.name} o saatte dolu`);
        resourceId = free.id;
    }
    if (!moved && (resourceId ?? '') === (it.r.resourceId ?? '')) return no('');
    return { ok: true, start: to.start, staffId: to.staffId, resourceId };
}

export interface Choice { id: string; name: string; note: string; disabled: boolean; current: boolean }

export function staffChoices(d: OpsDay, it: OpsItem): Choice[] {
    return d.staff.map((s) => {
        const current = s.id === it.r.staffId;
        const block = staffBlock(d, s.id, it.start, it.end, it.id);
        const note = !block ? 'Boş' : block.endsWith('dolu') ? 'Dolu' : d.awayOf(s.id) === 'izinli' ? 'İzinli' : 'Çalışmıyor';
        return { id: s.id, name: s.name, note, disabled: Boolean(block) && !current, current };
    });
}

/** Ünite listesi. `taking`: müşteri şimdi içeri alınıyor, içeride biri varsa seçilemez. */
export function unitChoices(d: OpsDay, it: OpsItem, taking: boolean): Choice[] {
    return d.units.map((u) => {
        const inside = taking || it.st === 'act' || it.st === 'wait' ? unitBusy(d, u.id, it.id) : null;
        const full = unitFull(d, u, it.start, it.end, it.id);
        const note = inside ? (inside.end > d.now ? `${toHM(inside.end)} boşalır` : 'Şu an dolu') : full ? 'O saatte dolu' : 'Boş';
        const current = u.id === it.r.resourceId;
        return { id: u.id, name: u.name, note, disabled: Boolean(inside) || (full && !current), current: current && !inside };
    });
}

export type Slot = { start: number; end: number } | 'past' | 'closed' | 'busy';

/**
 * Çizelgede basılan yerin randevu saati: çeyreğe iner, ama önceki seansın içine
 * ya da geçmişe düşmez (geçmiş saat seans penceresinde seçilemiyor).
 */
export function slotAt(d: OpsDay, lane: { id: string; by: 'staff' | 'unit' }, min: number): Slot {
    if (min < d.now - 15) return 'past';
    const unit = lane.by === 'unit' ? d.units.find((u) => u.id === lane.id) : undefined;
    const mine = d.items.filter((i) => ((lane.by === 'unit' ? i.r.resourceId : i.r.staffId) || NONE) === lane.id);
    const cap = lane.id === NONE ? Infinity : capOf(unit);
    const full = (m: number) => mine.filter((i) => i.start <= m && i.end > m).length >= cap;
    if (full(min)) return 'busy';

    let start = Math.floor(min / 15) * 15;
    if (full(start)) start = Math.max(...mine.filter((i) => i.end <= min).map((i) => i.end));
    if (start <= d.now) start = Math.floor(d.now / 5) * 5 + 5;
    if (lane.by === 'staff' && lane.id !== NONE) {
        const who = d.staff.find((s) => s.id === lane.id);
        if (d.awayOf(lane.id) || (who && !staffOnShift(who, d.date, start))) return 'closed';
    }
    if (full(start)) return 'busy';
    const next = Math.min(d.to, ...mine.map((i) => i.start).filter((s) => cap === 1 && s > start));
    const end = Math.min(start + 45, next);
    return end - start < 15 ? 'busy' : { start, end };
}

/** "Yeni randevu" düğmesi: bugün bir saatlik ilk boş uzman ve saat. */
export function firstOpening(d: OpsDay, open: number, close: number, length = 60): { staffId: string; start: number } | null {
    for (let b = Math.max(open, Math.floor(d.now / 15) * 15 + 15); b + length <= close; b += 15) {
        if (d.units.length && d.units.every((u) => unitFull(d, u, b, b + length))) continue;
        const who = d.staff.find((s) => !staffBlock(d, s.id, b, b + length));
        if (who) return { staffId: who.id, start: b };
    }
    return null;
}

// ── Satır başı ve çubuk metinleri ───────────────────────────────────────────
// Her metin uzundan kısaya dizi: yer ne kadarsa o yazılır, yazı kesilmez.

export interface Words { words: string[]; alert?: boolean }

const till = (word: string, hm: string | null): string[] =>
    (hm ? [`${word} · ${saate(hm)} kadar`, `${word} · ${saate(hm)}`, `${word} · ${hm}`, hm] : [`${word} · gün sonuna kadar`, `${word} · gün sonu`, word]);

export function staffNote(d: OpsDay, id: string, now: Date, hours: Pick<WorkingHours, 'start' | 'end' | 'isOff'> | undefined, resWord: string): Words {
    const mine = d.items.filter((i) => (i.r.staffId || NONE) === id);
    const left = mine.filter((i) => ['next', 'wait', 'act', 'till'].includes(i.st)).length;
    const work = left ? `${left} ${resWord}` : mine.some((i) => i.st === 'done') ? 'Bitti' : '';
    if (id === NONE) return { words: [work] };

    const active = mine.some((i) => i.st === 'act');
    const away = d.awayOf(id);
    if (away && !active) return { words: [away === 'izinli' ? 'Bugün izinli' : 'Bugün çalışmıyor', away === 'izinli' ? 'İzinli' : 'Çalışmıyor'] };
    const u = staffUntil(d.items.map((i) => i.r), id, now, hours?.isOff ? '24:00' : hours?.start || '00:00', hours?.end || '24:00');
    if (!u) return { words: [work] };
    if (u.state === 'over') return { words: [u.mins > 0 ? `${u.mins} dk aştı` : 'Süre doldu'], alert: u.mins > 0 };
    if (!active) {
        const due = mine.filter((i) => (i.st === 'next' || i.st === 'wait') && i.end > d.now).sort((a, b) => a.start - b.start)[0];
        if (due?.st === 'wait' && due.start <= d.now) return { words: ['Müşterisi bekliyor', 'Bekliyor'] };
        if (due?.st === 'next' && d.now - due.start >= 5) return { words: ['Müşterisi gecikti', 'Gecikti'] };
    }
    return { words: till(u.state === 'free' ? 'Boş' : 'Dolu', u.until) };
}

export function unitLaneNote(d: OpsDay, id: string, resWord: string): Words {
    const mine = d.items.filter((i) => (i.r.resourceId || NONE) === id);
    if (id === NONE) return { words: [`${mine.length} ${resWord}`] };
    const live = running(d, id), cap = capOf(d.units.find((u) => u.id === id));
    if (live.length && live.length < cap) return { words: [`${live.length}/${cap} dolu`] };
    if (live.length) return d.now > live[0].end ? { words: [`${d.now - live[0].end} dk aştı`], alert: true } : { words: till('Dolu', toHM(live[0].end)) };
    const due = mine.filter((i) => i.st !== 'done' && i.st !== 'till' && i.end > d.now).sort((a, b) => a.start - b.start)[0];
    if (due && due.start <= d.now) return { words: due.st === 'wait' ? ['Müşterisi bekliyor', 'Bekliyor'] : ['Müşterisi gecikti', 'Gecikti'] };
    return { words: till('Boş', due ? toHM(due.start) : null) };
}

/** Çubukta uzmanın altı: işi uzarsa kimin bekleyeceği tek bakışta. */
export function nextNote(d: OpsDay, it: OpsItem, show: (name: string) => string): Words {
    if (!it.r.staffId) return { words: ['Seçilmedi'] };
    const n = d.items
        .filter((o) => o.id !== it.id && o.r.staffId === it.r.staffId && (o.st === 'wait' || (o.st === 'next' && o.start >= it.start)))
        .sort((a, b) => a.start - b.start)[0];
    if (!n) return { words: ['Sonrası boş'] };
    if (n.st === 'wait') return { words: [`Sırada ${show(n.r.customerName)}`, 'Bekleyen var'], alert: it.st === 'act' && d.now > it.end };
    return { words: [`Sonra ${show(n.r.customerName)} ${toHM(n.start)}`, `Sonra ${toHM(n.start)}`] };
}

/** Çubukta ünitenin altı: boş mu, ne zaman boşalır, o saatte başkası var mı. */
export function unitNote(d: OpsDay, it: OpsItem): Words {
    if (!it.r.resourceId) return { words: ['Seçilmedi'] };
    if (it.st === 'act') return { words: ['Kullanımda'] };
    if (it.st === 'wait') {
        const inside = unitBusy(d, it.r.resourceId, it.id);
        if (!inside) return { words: ['Boş'] };
        return { words: inside.end > d.now ? [`${toHM(inside.end)} boşalır`, 'Dolu'] : ['Şu an dolu', 'Dolu'], alert: true };
    }
    return it.st === 'next' ? { words: ['O saatte boş', 'Boş'] } : { words: it.st === 'no' ? ['O saat ayrılmış', 'Ayrılmış'] : ['İşlem tamam', 'Tamam'] };
}

export function timeNote(it: OpsItem): string[] {
    const at = (m?: number) => (m == null ? '–' : toHM(m));
    if (it.st === 'next') return [`${at(it.start)} – ${at(it.end)}`];
    if (it.st === 'wait') return [`Geldi ${at(it.arrived)} · Randevu ${at(it.start)}`, `Randevu ${at(it.start)}`];
    if (it.st === 'act') return [`Başladı ${at(it.began)} · Bitiş ${at(it.end)}`, `Bitiş ${at(it.end)}`];
    if (it.st === 'no') return [`Randevu ${at(it.start)}`];
    return [it.began != null && it.ended != null ? `${at(it.began)} – ${at(it.ended)}` : `${at(it.start)} – ${at(it.end)}`];
}

// ── Yazı sığdırma ───────────────────────────────────────────────────────────

export const shortName = (name: string): string => {
    const p = name.trim().split(/\s+/);
    return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toLocaleUpperCase('tr')}.` : name.trim();
};
/** Gizli görünüm: "Ayşe Kaya" → "A••• K•••" */
export const hiddenName = (name: string): string => name.trim().split(/\s+/).slice(0, 2).map((w) => `${w[0] ?? ''}•••`).join(' ');

export type Measure = (text: string) => number;

/** Uzundan kısaya dizilen sözlerden sığan ilki; hiçbiri sığmazsa en kısası. */
export const fitWords = (words: string[], width: number, measure: Measure): string =>
    words.find((w) => measure(w) <= width) ?? words[words.length - 1] ?? '';

export function fitName(name: string, width: number, measure: Measure): string {
    const full = name.trim();
    const initials = full.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toLocaleUpperCase('tr');
    return fitWords([full, shortName(full), full.split(/\s+/)[0], initials], width, measure);
}

/** İşlem adı: önce sığan sözcükler, tek sözcük de sığmıyorsa noktayla kısalır. */
export function fitService(service: string, width: number, measure: Measure): string {
    const parts = service.split(' ');
    for (let i = parts.length; i; i--) {
        const text = parts.slice(0, i).join(' ').replace(/[\s,+·&-]+$/, '');
        if (measure(text) <= width) return text;
    }
    let i = parts[0].length - 1;
    while (i > 2 && measure(`${parts[0].slice(0, i)}.`) > width) i--;
    return `${parts[0].slice(0, i)}.`;
}

// ── Paket ve geri alma ──────────────────────────────────────────────────────

export interface SessionPlan { id: string; customerId: string; title: string; status: string; sessionCount: number; sessionsDone: number }

/**
 * Bu SEANSIN paketi: önce randevuya bağlı olan, yoksa müşterinin aynı işlem için
 * aldığı. Başka işlemin paketi gösterilmez; "3 hak kaldı" yazısı bu seansın
 * paketten gittiğini söylüyor.
 */
export function planOfSession<P extends SessionPlan>(plans: P[], r: Pick<Reservation, 'customerId' | 'service' | 'customFields'>): P | undefined {
    const linked = r.customFields?.paket_plan_id;
    if (linked) return plans.find((p) => p.id === String(linked) && p.status !== 'cancelled');
    const low = (v: string) => v.toLocaleLowerCase('tr').trim();
    const wanted = r.service.split(',').map(low).filter(Boolean);
    return plans
        .filter((p) => p.status === 'active' && p.customerId === r.customerId && p.sessionCount > 1
            && wanted.some((w) => low(p.title).includes(w)))
        .sort((a, b) => b.sessionsDone / b.sessionCount - a.sessionsDone / a.sessionCount)[0];
}

type Patch = Partial<Reservation>;
const LIVE_KEYS = ['status', 'isPaid', 'customerArrivedAt', 'arrivedAt', 'serviceEndedAt'] as const;

/** İşlemi geri çeviren kayıt. Eskiden boş olan alan null yazılır: undefined "dokunma" demek. */
export function inversePatch(before: Reservation, patch: Patch): Patch {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(patch) as (keyof Reservation)[]) out[key] = before[key] ?? null;
    return out as Patch;
}

/**
 * Yazdığımızdan sonra randevu başka yerden (telefon, kasa) değişti mi? Değiştiyse
 * geri alma yapılmaz: parası alınmış seans "işlemde"ye dönmesin.
 */
export function changedSince(written: Reservation, current: Reservation, patch: Patch): boolean {
    const norm = (key: string, v: unknown) => {
        if (v == null || v === false || v === '') return '';
        return key.endsWith('At') ? String(new Date(String(v)).getTime()) : String(v);
    };
    return [...new Set<string>([...Object.keys(patch), ...LIVE_KEYS])]
        .some((k) => norm(k, written[k as keyof Reservation]) !== norm(k, current[k as keyof Reservation]));
}

/** "+905001234567" → "0500 123 45 67"; Türkiye numarası değilse yazıldığı gibi kalır. */
export function phoneText(raw?: string): string {
    const d = (raw ?? '').replace(/\D/g, '').replace(/^(90|0)(?=5\d{9}$)/, '');
    return /^5\d{9}$/.test(d) ? `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : (raw ?? '').trim();
}
