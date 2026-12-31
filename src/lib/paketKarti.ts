import type { Customer, Reservation, TreatmentPlanStatus } from '@/types';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { opsItem, planOfSession, toHM, toMin } from './cizelge.ts';
import { installmentDueDate } from './installmentSchedule.ts';
import { packageRights } from './packageRights.ts';
import { packageName } from './uniteHalka.ts';

// ── Paketler sayfası: seans kartı ───────────────────────────────────────────
// Kâğıt seans kartının hesabı. Burası saf: React, Supabase ve DOM yok; "bugün"
// ve "şimdi" dışarıdan gelir. Tasarım: docs/paketler-tasarim/mark-2.
//
// Günler bugüne uzaklıkla tutulur: 0 bugün, -3 üç gün önce, 7 haftaya.

const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const utc = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };
export const dayOff = (iso: string, today: string): number => Math.round((utc(iso) - utc(today)) / 86_400_000);
export const isoAt = (off: number, today: string): string => new Date(utc(today) + off * 86_400_000).toISOString().slice(0, 10);
/** Zaman damgasının YEREL günü: gece 01:00'de alınan ödeme UTC'de dünde kalır. */
export const localDay = (stamp: string): string => {
    if (stamp.length <= 10) return stamp;
    const d = new Date(stamp);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const dayMonth = (off: number, today: string): string => {
    const d = new Date(utc(today) + off * 86_400_000);
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};
export const shortDay = (off: number, today: string): string => {
    const d = new Date(utc(today) + off * 86_400_000);
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
};
export const longDay = (off: number, today: string): string => `${dayMonth(off, today)} ${isoAt(off, today).slice(0, 4)}`;
export const sayDay = (off: number, today: string): string => (off === 0 ? 'Bugün' : off === 1 ? 'Yarın' : off === -1 ? 'Dün' : dayMonth(off, today));
export const tl = (n: number): string => `₺${Math.round(n).toLocaleString('tr-TR')}`;
export const span = (days: number): string => (days < 45 ? `${days} gün` : `${Math.round(days / 30.4)} ay`);
/** Satıştan bu kadar ay sonrası; 31 Ağustos + 6 ay = 28 Şubat. */
export const monthsLater = (today: string, months: number): string => installmentDueDate(today, months, 'monthly');
const low = (s: string) => s.toLocaleLowerCase('tr');

// ── Defterden aktarılan paket ───────────────────────────────────────────────
// Defterde alınmış para bugünkü kasaya yazılmaz. Paketin bedeli olarak yalnız
// KALAN borç kaydedilir; böylece borcu okuyan her yüzey (Kasa, müşteri kartı,
// telefon) doğru söyler. Eskiden alınan tutar notta durur, buradan okunur.

export const carryNote = (used: number, paid: number): string =>
    `Defterden aktarıldı: ${used} seans kullanılmış${paid > 0 ? `, ${tl(paid)} alınmış` : ''}`;
export function readCarry(notes?: string): { used: number; paid: number } | null {
    const m = /^Defterden aktarıldı: (\d+) seans kullanılmış(?:, ₺([\d.]+) alınmış)?/.exec(notes ?? '');
    return m ? { used: Number(m[1]), paid: Number((m[2] ?? '0').replace(/\./g, '')) } : null;
}

// ── Taksit günleri ──────────────────────────────────────────────────────────
// treatment_installments tablosuna YAZILMAZ: orada satırı olan pakete vadesiz
// ödemeyi veritabanı reddediyor (061 · plan_payment_requires_installment), Kasa'nın
// ve telefonun paket tahsilatı da vadesiz yazıyor. Günler paketin notunda durur;
// hangisinin ödendiği toplam ödemeden hesaplanır, tahsilat hiçbir yerde değişmez.

export interface DueRow { dueDate: string; amount: number }
export const scheduleNote = (rows: DueRow[]): string =>
    `Taksitler: ${rows.map((x) => `${x.dueDate.split('-').reverse().join('.')} ${tl(x.amount)}`).join(', ')}`;
export function readSchedule(notes?: string): DueRow[] {
    if (!notes?.startsWith('Taksitler: ')) return [];
    return [...notes.matchAll(/(\d{2})\.(\d{2})\.(\d{4}) ₺([\d.]+)/g)]
        .map((m) => ({ dueDate: `${m[3]}-${m[2]}-${m[1]}`, amount: Number(m[4].replace(/\./g, '')) }));
}
/** Aylık taksitler: ilki bir ay sonra, tutarlar tam lira ve toplamı tam tutar. */
export function monthlyDues(total: number, count: number, today: string): DueRow[] {
    const whole = Math.round(total), base = Math.floor(whole / count), extra = whole - base * count;
    return Array.from({ length: count }, (_, i) => ({ dueDate: monthsLater(today, i + 1), amount: base + (i < extra ? 1 : 0) }));
}

// ── Kart ─────────────────────────────────────────────────────────────────────

/** done bitti · no gelmedi, hakkı düştü · act işlemde · wait bekliyor · next planlı */
export type CardState = 'done' | 'no' | 'act' | 'wait' | 'next';
export interface CardSession {
    id: string;
    st: CardState;
    day: number;
    time: string;
    /** Bitiş, gün içi dakika */
    end: number;
    mins: number;
    who: string;
    where: string;
    /** Geldi damgası, gün içi dakika */
    at?: number;
    /** Gelmedi ama hakkı için karar verilmedi */
    missed?: boolean;
    /** Randevusu olmayan kullanılmış hak: kutunun alt yazısı */
    plain?: string;
    r?: Reservation;
}
export interface CardInstallment { day: number; amount: number; left: number; ok: boolean }
export interface LooseSession { r: Reservation; day: number; time: string; from: string; done: boolean }
export interface CardPlan {
    id: string;
    customerId: string;
    title: string;
    totalAmount: number;
    status: TreatmentPlanStatus;
    notes?: string;
    createdAt: string;
    sessionCount: number;
    sessionsDone: number;
    renewalOfferedAt?: string;
    validUntil?: string;
}
export interface PackageCard {
    id: string;
    plan: CardPlan;
    customer?: Customer;
    name: string;
    phone: string;
    title: string;
    total: number;
    used: number;
    /** Kullanılmamış hak: planlı + boşta */
    left: number;
    /** Randevusu olmayan hak */
    free: number;
    price: number;
    debt: number;
    sold: number;
    /** Son gün; süresizde null */
    until: number | null;
    installments: CardInstallment[];
    sessions: CardSession[];
    loose?: LooseSession;
    offered?: number;
    cancelled: boolean;
    /** Müşteri kaydı yok ya da pasif: yeni seans ve satış açılmaz */
    closed: boolean;
    /** Müşterinin son gelişi (hangi iş için olursa olsun); bilinmiyorsa null */
    seen: number | null;
    /** Müşterinin ileride herhangi bir randevusu var */
    coming: boolean;
    info: string;
    lastNote: { day: number; text: string } | null;
}

export interface CardInput {
    plan: CardPlan;
    today: string;
    now: Date;
    customer?: Customer;
    closed?: boolean;
    /** Bu pakete bağlı bütün randevular, iptaller dahil */
    linked: Reservation[];
    paid: number;
    loose?: LooseSession;
    seen: number | null;
    coming: boolean;
    placeOf: (r: Reservation) => string;
    /** Tek kişilik işletmede uzman adı yazılmaz */
    solo: boolean;
    /** Bu paketin 90 günden eski seansları da okundu mu */
    full: boolean;
}

const flag = (r: Reservation, key: string) => r.customFields?.[key] === true || r.customFields?.[key] === 'true';
export const isCounted = (r: Reservation) => flag(r, 'paket_sayildi');
/** Seans pakete bağlı ama hakkı düşmemiş ya da geri verilmiş (156). */
export const holdsNoRight = (r: Reservation) => flag(r, 'paket_hak_yok');
const byTime = (a: Reservation, b: Reservation) => (a.date + a.startTime).localeCompare(b.date + b.startTime);
const firstName = (name?: string) => (name ?? '').trim().split(/\s+/)[0] ?? '';

// Randevuyu açan sistemin kendi yazdığı notlar; seans notu değildir
export const SYSTEM_NOTE = /^(WhatsApp AI randevu|WhatsApp asistanı|Bekleme listesinden|Randevusuz — kapıda eklendi)/;
const NOTHING = /^(yok|hayır|hayir|bilmiyor|bilinmiyor|-+|\.+)$/iu;

/** Müşterinin seansta bilinmesi gereken bilgileri, tek satır. */
export function customerInfo(c?: Customer): string {
    if (!c) return '';
    const text = (key: string) => {
        const v = c.customFields?.[key];
        const s = typeof v === 'string' ? v.trim() : '';
        return s && !NOTHING.test(s) ? s : '';
    };
    const out: string[] = [];
    const skin = text('cilt_tipi');
    if (skin) out.push(`${skin} cilt`);
    const allergy = text('alerji');
    if (allergy) out.push(/alerji/iu.test(allergy) ? allergy : `alerji: ${allergy}`);
    if (c.customFields?.hamilelik === true) out.push('hamile');
    for (const key of ['kronik', 'tercih_notu']) if (text(key)) out.push(text(key));
    if (c.notes?.trim()) out.push(c.notes.trim());
    const line = out.join(', ').replace(/[.\s]+$/, '');
    return line.charAt(0).toLocaleUpperCase('tr') + line.slice(1);
}

function installmentsOf(rows: DueRow[], total: number, paid: number, today: string): CardInstallment[] {
    const list = [...rows].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    // Ödenen para önce peşinatı, sonra vadeleri sırayla kapatır
    let cover = paid - Math.max(0, total - list.reduce((s, x) => s + x.amount, 0));
    return list.map((x) => {
        const left = Math.max(0, x.amount - Math.max(0, cover));
        cover -= x.amount;
        return { day: dayOff(x.dueDate, today), amount: x.amount, left, ok: left < 0.5 };
    });
}

export function buildCard(i: CardInput): PackageCard {
    const { plan, today, now, linked } = i;
    const live = linked.filter((r) => r.status !== 'cancelled');
    const rights = packageRights(plan, live, today);
    const { total } = rights;

    const session = (r: Reservation): CardSession => {
        const it = opsItem(r, now);
        const st: CardState = r.status === 'completed' ? 'done'
            : isCounted(r) ? 'no'
                : it.st === 'act' ? 'act' : it.st === 'wait' ? 'wait'
                    // "Bitti" damgası var, kayıt kapanmamış (telefon): hak bitince düşer
                    : it.st === 'till' || it.st === 'done' ? 'act' : 'next';
        const mins = Math.max(5, toMin(r.endTime) - toMin(r.startTime));
        return {
            id: r.id, st, day: dayOff(r.date, today), time: r.startTime.slice(0, 5), end: it.end, mins, at: it.arrived,
            who: i.solo ? '' : firstName(r.staffName), where: i.placeOf(r), r,
            ...(st === 'next' && it.st === 'no' ? { missed: true } : {}),
        };
    };

    // Kullanılan haklar. Bitirilmiş ama henüz sayılmamış seans (istek yolda ya da
    // onarım bekliyor) kullanılmış gösterilir: hak birazdan düşecek.
    const counted = linked.filter((r) => isCounted(r) && !holdsNoRight(r));
    const waiting = live.filter((r) => r.status === 'completed' && !isCounted(r)).slice(0, total - rights.used);
    const used = rights.used + waiting.length;
    let spent = [...counted, ...waiting].sort(byTime);
    // Sayı elle düşürüldüyse en eskiler, artırıldıysa hakkı düşmemiş seanslar oynar
    if (spent.length > used) spent = spent.slice(spent.length - used);
    if (spent.length < used) {
        const spare = live.filter((r) => r.status === 'completed' && isCounted(r) && holdsNoRight(r)).sort(byTime);
        spent = [...spare.slice(Math.max(0, spare.length - (used - spent.length))), ...spent].sort(byTime);
    }
    const carry = readCarry(plan.notes);
    const plain = carry ? 'defterden' : i.full || dayOff(localDay(plan.createdAt), today) > -89 ? 'randevusuz' : '';
    const unknown: CardSession[] = Array.from({ length: used - spent.length }, (_, n) => ({
        id: `${plan.id}:${n}`, st: 'done', day: -9999 + n, time: '', end: 0, mins: 0, who: '', where: '', plain,
    }));
    const planned = live.filter((r) => r.status !== 'completed' && !isCounted(r) && r.date >= today).sort(byTime).slice(0, total - used);

    const debt = Math.max(0, plan.totalAmount - i.paid);
    const past = spent.filter((r) => r.status === 'completed' && r.notes?.trim() && !SYSTEM_NOTE.test(r.notes.trim()));
    const noted = past[past.length - 1];
    const last = spent.filter((r) => r.status === 'completed').slice(-1)[0];
    const lastDay = last ? dayOff(last.date, today) : null;
    return {
        id: plan.id, plan, customer: i.customer,
        name: i.customer?.name || 'Müşteri kaydı yok', phone: i.customer?.phone || '', title: packageName(plan.title),
        total, used, left: total - used, free: total - used - planned.length,
        price: plan.totalAmount + (carry?.paid ?? 0), debt,
        sold: dayOff(localDay(plan.createdAt), today),
        until: plan.validUntil ? dayOff(plan.validUntil, today) : null,
        installments: installmentsOf(readSchedule(plan.notes), plan.totalAmount, i.paid, today),
        sessions: [...unknown, ...spent.map(session), ...planned.map(session)],
        loose: i.loose && plan.status === 'active' ? i.loose : undefined,
        offered: plan.renewalOfferedAt ? dayOff(localDay(plan.renewalOfferedAt), today) : undefined,
        cancelled: plan.status === 'cancelled', closed: !i.customer || !!i.closed,
        seen: lastDay === null ? i.seen : Math.max(lastDay, i.seen ?? lastDay), coming: i.coming,
        info: customerInfo(i.customer),
        lastNote: noted ? { day: dayOff(noted.date, today), text: noted.notes!.trim() } : null,
    };
}

// ── Bağlı olmayan randevular ────────────────────────────────────────────────
// WhatsApp'tan ve online sayfadan gelen randevu pakete bağlı değildir; bağlanmazsa
// hak düşmez. Kendiliğinden BAĞLANMAZ (kullanıcı kararı): gösterilir, tek basış ister.
// Hangi pakete ait olduğunu paneldeki halkayla aynı kural söyler (planOfSession).

export const LOOSE_DAYS = 7;   // bitmiş ve bağlanmamış seans en çok bu kadar geri aranır

export function looseSessions(plans: CardPlan[], rows: Reservation[], today: string): Map<string, LooseSession> {
    const out = new Map<string, LooseSession>();
    const from = isoAt(-LOOSE_DAYS, today);
    const open = new Map<string, CardPlan[]>();
    for (const p of plans) {
        if (p.status !== 'active' || p.sessionsDone >= p.sessionCount) continue;
        (open.get(p.customerId) ?? open.set(p.customerId, []).get(p.customerId)!).push(p);
    }
    const fits = rows.filter((r) => {
        if (!open.has(r.customerId) || r.status === 'cancelled' || r.isPaid || r.noShowAt) return false;
        if (String(r.customFields?.paket_plan_id ?? '')) return false;
        return r.status === 'completed' ? r.date >= from && r.date <= today : r.date >= today;
    }).sort(byTime);
    for (const r of fits) {
        const p = planOfSession(open.get(r.customerId)!, r);
        if (!p || out.has(p.id)) continue;
        out.set(p.id, {
            r, day: dayOff(r.date, today), time: r.startTime.slice(0, 5), done: r.status === 'completed',
            from: r.source === 'whatsapp' ? 'WhatsApp’tan alındı' : r.source === 'booking' ? 'online sayfadan alındı' : 'paketsiz yazıldı',
        });
    }
    return out;
}

// ── Kartın sözleri ──────────────────────────────────────────────────────────

const OPEN: CardState[] = ['act', 'wait', 'next'];
export const todaySession = (p: PackageCard): CardSession | undefined => {
    const l = p.sessions.filter((s) => s.day === 0);
    return l.find((s) => OPEN.includes(s.st)) ?? l[l.length - 1];
};
export const isOpen = (s?: CardSession): boolean => !!s && OPEN.includes(s.st);
export const nextSession = (p: PackageCard): CardSession | undefined => p.sessions.find((s) => isOpen(s));
export const lastDone = (p: PackageCard): CardSession | undefined => [...p.sessions].reverse().find((s) => s.st === 'done' && s.r);
export const dueInstallment = (p: PackageCard): CardInstallment | undefined => (p.debt > 0 ? p.installments.find((x) => !x.ok) : undefined);

/** Bugünkü seansın tek cümlelik hâli. */
export function liveText(p: PackageCard, nowMin: number): { text: string; alert?: boolean } | null {
    const s = todaySession(p);
    if (!s) return null;
    if (s.st === 'act') { const m = s.end - nowMin; return m > 0 ? { text: `${m} dk kaldı` } : m === 0 ? { text: 'Süre doldu' } : { text: `${-m} dk aştı`, alert: true }; }
    if (s.st === 'wait') { const m = Math.max(0, nowMin - (s.at ?? nowMin)); return { text: m > 0 ? `${m} dk bekliyor` : 'Şimdi geldi' }; }
    if (s.st === 'next') return { text: s.missed ? 'Gelmedi' : s.time };
    return { text: s.st === 'no' ? 'Gelmedi' : 'Bitti' };
}

export type Reason = 'bag' | 'taksit' | 'sure' | 'son' | 'uzak';
export const REASONS: Reason[] = ['bag', 'taksit', 'sure', 'son', 'uzak'];
const AWAY_DAYS = 45, ENDING_DAYS = 14;

export function reasonOf(p: PackageCard): { key: Reason; text: string } | null {
    if (p.cancelled || p.left <= 0) return null;
    if (p.loose && p.free > 0) return { key: 'bag', text: 'Randevusu pakete bağlı değil' };
    const t = dueInstallment(p);
    if (t && t.day < 0) return { key: 'taksit', text: 'Taksit günü geçti' };
    if (p.until !== null && p.until <= ENDING_DAYS && p.free > 0) return { key: 'sure', text: p.until < 0 ? 'Süresi doldu' : 'Süresi doluyor' };
    if (p.left === 1 && p.total > 1) return { key: 'son', text: 'Son hakkı kaldı' };
    if (!nextSession(p) && !p.coming && -(p.seen ?? p.sold) >= AWAY_DAYS) return { key: 'uzak', text: 'Uzun süredir gelmiyor' };
    return null;
}

export type Group = 'bugun' | 'ilgi' | 'suren' | 'biten';
export const groupOf = (p: PackageCard): Group => (todaySession(p) ? 'bugun' : p.left <= 0 ? 'biten' : reasonOf(p) ? 'ilgi' : 'suren');

export type Job = 'geldi' | 'al' | 'bitir' | 'bagla' | 'ode' | 'planla' | 'yenile' | 'ac';
/** Kartın asıl düğmesi: o an yapılacak tek iş. */
export function jobOf(p: PackageCard, cashOn: boolean): { key: Job; label: string } | null {
    if (p.cancelled) return { key: 'ac', label: 'Paketi geri aç' };
    const s = todaySession(p);
    if (s?.st === 'next') return { key: 'geldi', label: 'Geldi' };
    if (s?.st === 'wait') return { key: 'al', label: 'İşleme al' };
    if (s?.st === 'act') return { key: 'bitir', label: 'İşlemi bitir' };
    const n = reasonOf(p);
    if (n?.key === 'bag') return { key: 'bagla', label: 'Pakete bağla' };
    if (p.left > 0 && n?.key === 'taksit' && cashOn) return { key: 'ode', label: 'Ödeme al' };
    if (p.closed) return null;
    if (p.left <= 0) return { key: 'yenile', label: 'Paketi yenile' };
    if (!nextSession(p)) return { key: 'planla', label: s ? 'Sonraki seansı planla' : 'Seans planla' };
    if (n?.key === 'son') return { key: 'yenile', label: 'Paketi yenile' };
    return p.free > 0 ? { key: 'planla', label: 'Bir seans daha planla' } : null;
}

// ── Sıralama ve arama ───────────────────────────────────────────────────────

const ORDER: Record<CardState, number> = { act: 0, wait: 1, next: 2, done: 3, no: 4 };
export function groupCards(cards: PackageCard[]): Record<Group, PackageCard[]> {
    const g: Record<Group, PackageCard[]> = { bugun: [], ilgi: [], suren: [], biten: [] };
    for (const p of cards) if (!p.cancelled) g[groupOf(p)].push(p);
    const key = <T,>(list: PackageCard[], of: (p: PackageCard) => T, cmp: (a: T, b: T) => number) => {
        const k = new Map(list.map((p) => [p.id, of(p)]));
        list.sort((a, b) => cmp(k.get(a.id)!, k.get(b.id)!));
    };
    key(g.bugun, (p) => todaySession(p)!, (a, b) => ORDER[a.st] - ORDER[b.st] || a.time.localeCompare(b.time));
    key(g.ilgi, (p) => REASONS.indexOf(reasonOf(p)!.key), (a, b) => a - b);
    key(g.suren, (p) => { const n = nextSession(p); return { at: n ? `${String(n.day).padStart(5, '0')}${n.time}` : '~', name: p.name }; },
        (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.name.localeCompare(b.name, 'tr')));
    key(g.biten, (p) => lastDone(p)?.day ?? Math.min(-91, p.sold), (a, b) => b - a);
    return g;
}
/** İsim, paket ya da telefon. İptal edilmiş paket yalnız aramada çıkar. */
export function findCards(cards: PackageCard[], q: string): PackageCard[] {
    const t = low(q.trim()), no = q.replace(/\D/g, '');
    const hit = cards.filter((p) => low(p.name).includes(t) || low(p.title).includes(t) || (no.length > 2 && p.phone.replace(/\D/g, '').includes(no)));
    return [...hit.filter((p) => !p.cancelled), ...hit.filter((p) => p.cancelled)];
}

// ── Seans kutuları ──────────────────────────────────────────────────────────

export type Box =
    | { kind: 'session'; no: number; s: CardSession }
    | { kind: 'free'; no: number; first: boolean }
    | { kind: 'before' | 'rest'; from: number; to: number };

/** Kâğıt karttaki kutular. Uzun pakette en çok 12 göz: eskiler ve sondaki boşlar tek kutuda. */
export function boxesOf(p: PackageCard): Box[] {
    const out: Box[] = p.sessions.slice(0, p.total).map((s, i) => ({ kind: 'session', no: i + 1, s }));
    for (let i = out.length; i < p.total; i++) out.push({ kind: 'free', no: i + 1, first: i === p.sessions.length });
    if (out.length <= 12) return out;
    const old = p.used - 2 > 1 ? p.used - 2 : 0;
    const head: Box[] = old ? [{ kind: 'before', from: 1, to: old }] : [];
    const rest = out.slice(old), room = 12 - head.length * 2;
    if (rest.length <= room) return [...head, ...rest];
    // Planlı seans kutusuz kalmasın: birleşen kutu yalnız boş hakları anlatır
    const keep = Math.max(room - 2, p.sessions.length - old);
    const shown = rest.slice(0, keep);
    return p.total - old - keep > 1
        ? [...head, ...shown, { kind: 'rest', from: old + keep + 1, to: p.total }]
        : [...head, ...rest];
}
export const boxColumns = (cells: number, narrow: boolean): number => (narrow
    ? (cells <= 4 ? cells : cells === 5 || cells === 6 || cells === 9 ? 3 : 4)
    : cells <= 5 ? cells : cells === 6 ? 3 : cells <= 8 ? 4 : cells <= 10 ? 5 : 6);

// ── Kayıtlar ────────────────────────────────────────────────────────────────

export interface PaymentRow { amount: number; at: string; method: string; description?: string }
export interface LedgerRow { kind: string; field: string; prev: number; next: number; reason: string; at: string }
export interface CardRecord { day: number; at: string; text: string; amount?: number }

const METHOD: Record<string, string> = { cash: 'nakit', card: 'kart', transfer: 'havale' };

/** Bu sayfanın kendi yazdığı defter sebepleri; olduğu gibi okunur. */
export const REASON_TEXT = {
    add: '1 hak eklendi',
    use: 'Randevusuz seans, 1 hak düştü',
    noShow: (day: string) => `${day}: gelmedi, 1 hak düştü`,
    giveBack: (day: string) => (day ? `${day} seansının hakkı geri verildi` : '1 hak geri verildi'),
    undo: 'Geri alındı',
};
const OWN = /^(1 hak eklendi|Randevusuz seans, 1 hak düştü|.+: gelmedi, 1 hak düştü|(.+ seansının|1) hak(kı)? geri verildi|Geri alındı)$/;

export function recordsOf(p: PackageCard, payments: PaymentRow[], ledger: LedgerRow[], kept: Reservation[], today: string): CardRecord[] {
    const out: CardRecord[] = [];
    const carry = readCarry(p.plan.notes);
    for (const x of payments) {
        const day = dayOff(localDay(x.at), today), how = METHOD[x.method];
        const what = /peşinat/iu.test(x.description ?? '') || day === p.sold
            ? (x.amount >= p.plan.totalAmount ? 'Tamamı ödendi' : 'Peşinat ödendi')
            : p.installments.length ? 'Taksit ödendi' : 'Ödeme alındı';
        out.push({ day, at: x.at, text: how ? `${what}, ${how}` : what, amount: x.amount });
    }
    for (const x of ledger) {
        // Her seansın düşümü zaten kutusunda yazıyor
        if (x.kind === 'use' || x.kind === 'reserve' || x.kind === 'define') continue;
        const move = x.kind === 'correction' && !OWN.test(x.reason) ? ` (${x.field === 'total' ? 'toplam' : 'kullanılan'} ${x.prev} → ${x.next})` : '';
        out.push({ day: dayOff(localDay(x.at), today), at: x.at, text: `${x.reason}${move}` });
    }
    for (const r of kept) out.push({ day: dayOff(r.date, today), at: r.noShowAt || `${r.date}T${r.startTime}:00`, text: r.noShowAt ? 'Gelmedi, hak duruyor' : 'Randevu kapatılmadı, hak duruyor' });
    if (p.plan.renewalOfferedAt) out.push({ day: p.offered!, at: p.plan.renewalOfferedAt, text: 'Yenileme mesajı gitti' });
    out.sort((a, b) => b.at.localeCompare(a.at));
    // Satış hep en altta: peşinat ve satış aynı saniyede yazılabiliyor
    out.push({ day: p.sold, at: p.plan.createdAt, text: carry ? `Defterden aktarıldı, ${carry.used} seans kullanılmış` : 'Paket satıldı', amount: p.price });
    return out;
}
/** Hakkı düşmeden kalan randevular: "gelmedi, hak dursun" denmiş ya da günü geçip kapatılmamış. */
export const keptRows = (planId: string, rows: Reservation[], today: string): Reservation[] => rows.filter((r) => r.status !== 'cancelled' && r.status !== 'completed'
    && !isCounted(r)
    && ((r.noShowAt && String(r.customFields?.paket_gelmedi ?? '') === planId)
        || (String(r.customFields?.paket_plan_id ?? '') === planId && r.date < today)));

export const clock = (min: number): string => toHM(min);
export const timeSpan = (s: CardSession): string => `${s.time}–${toHM(toMin(s.time) + s.mins)}`;
