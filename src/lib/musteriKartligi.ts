import type { Customer, Reservation, Service } from '@/types';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { phoneText, type SessionPlan } from './cizelge.ts';
import { isFeedback, isPromo, type SendKind, type SentKind } from './musteriMesaji.ts';
import { isNeredenKey, type NeredenKey } from './nereden.ts';
import { dayMonth, dayOff, isoAt, localDay, longDay, sayDay, shortDay } from './paketKarti.ts';
import { filledText, healthNotes } from './saglikNotu.ts';
import { isOpen, leftOf, linkOf, lower, plain, type Book, type Ticket } from './seansBileti.ts';
import { adisyonExtras, reservationTotal } from '../utils/reservationServices.ts';

// ── Müşteriler sayfası: kartlık ─────────────────────────────────────────────
// Her müşterinin kendi gelme düzeni: ne sıklıkla gelir, son ne zaman geldi,
// gecikti mi, yazıldı mı. Burası saf: React, Supabase ve DOM yok; "bugün" ve
// "şimdi" dışarıdan gelir. Tasarım: docs/musteriler-tasarim (Kartlık).
//
// Günler bugüne uzaklıkla tutulur: 0 bugün, -3 üç gün önce, 7 haftaya.

/** Müşterinin geldiği gün. Aynı gün yapılan işlemler tek ziyarettir; `id` o günün son randevusu. */
export interface Visit { id: string; day: number; end: number; services: string[]; who: string; amount: number }
export interface Sent { day: number; min: number; kind: SentKind }
export interface Rating { id: string; n: number; comment: string; day: number }
/** Ödenmeyen: paketin kalanı ya da tahsil edilmemiş seanslar (Kasa'da sonuncusu açılır). */
export interface Debt { amount: number; what: string; planId?: string; seatId?: string }
export interface PlanLeft { id: string; title: string; left: number; total: number }

/** sonuc: randevusunun günü geçti, gelip gelmediği yazılmadı */
export type State = 'bugun' | 'planli' | 'sonuc' | 'hic' | 'yeni' | 'zamaninda' | 'gecikti' | 'uzak';
/** İlgi bekleme sebebi */
export type Reason = 'puan' | 'gecikti' | 'yeni' | 'uzak';

export interface Client {
    id: string;
    c: Customer;
    name: string;
    phone: string;
    /** Bakan uzman: son ziyareti, yoksa sıradaki randevusu */
    who: string;
    health: string[];
    pregnant: boolean;
    skin: string;
    origin: NeredenKey | null;
    note: string;
    wish: string;
    permit: 'var' | 'yok' | null;
    /** "DUR" yazmış: mesaj gitmez */
    stop: boolean;
    consent: { at: string; online: boolean } | null;
    stamps: number;
    /** Eskiden yeniye */
    visits: Visit[];
    sent: Sent[];
    today?: Ticket;
    next?: Ticket;
    unwritten?: Ticket;
    plans: PlanLeft[];
    debts: Debt[];
    account: { total: number; paid: number; left: number } | null;
    rating?: Rating;
    /** Düşük puan verdi, henüz konuşulmadı */
    low: boolean;
    last: Visit | null;
    /** Son ziyaretinden bu yana geçen gün */
    gone: number;
    every: number;
    /** Kendi düzeni belli değil; salonun ortancası kullanıldı */
    guess: boolean;
    due: number;
    state: State;
    reason: Reason | null;
    /** Kaç gün önce yazıldı; ziyaretinden sonra ve son 14 günde yazılmadıysa null */
    wrote: number | null;
    services: { name: string; count: number; last: number }[];
}
export interface Clients {
    today: string;
    solo: boolean;
    list: Client[];
    byId: Map<string, Client>;
    stamps: { need: number; reward: string } | null;
}

/** Müşteri kaydındaki sayfaya özel bilgiler (custom_fields). */
export const FIELD = { wish: 'yaptirmak_istedigi', permit: 'kampanya_izni', seen: 'puan_bakildi', wrote: 'son_yazilan', asked: 'yorum_istendi', consent: 'kvkk_onay' } as const;

export interface SentRow { customerId: string | null; phone: string; kind: SentKind; at: string }
export interface RatingRow { id: string; customerId: string; n: number; comment: string; at: string }
export interface ClientPlan extends SessionPlan { totalAmount: number }
export interface ClientsInput {
    customers: Customer[];
    /** Son 90 gün ve ilerisi */
    book: Book;
    /** Daha eski, bitmiş seanslar */
    older: Reservation[];
    staffName: (r: Reservation) => string;
    services: Service[];
    plans: ClientPlan[];
    /** Paket başına ödenen; okunamadıysa null: yarım toplamla borç yazılmaz */
    paid: Map<string, number> | null;
    sent: SentRow[];
    ratings: RatingRow[];
    stamps: Clients['stamps'];
}

const WROTE_DAYS = 14, RETURN_DAYS = 45, NEW_WAIT = 7, USUAL = 30;
const put = <T,>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
const median = (l: number[]): number => {
    const s = [...l].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
/** Numara nasıl yazılırsa yazılsın aynı kişi bulunur: 0532…, +90 532…, 532… */
export const bare = (phone: string): string => phone.replace(/\D/g, '').replace(/^00/, '').replace(/^90(?=\d{10}$)/, '').replace(/^0/, '');
/** Yazılırken boşluklanır; yurt dışı numarası yazıldığı gibi kalır. */
export function typePhone(raw: string): string {
    const t = raw.replace(/[^\d+ ]/g, '').trimStart(), intl = /^(\+|00)/.test(t), d = t.replace(/^\+|^00/, '').replace(/\D/g, '');
    if (intl && !d.startsWith('90')) return t.slice(0, 20);
    const s = (intl ? d.slice(2) : d.replace(/^90(?=\d{10}$)/, '')).replace(/^0/, '').slice(0, 10);
    return s ? [`0${s.slice(0, 3)}`, s.slice(3, 6), s.slice(6, 8), s.slice(8)].filter(Boolean).join(' ') : intl ? t : d.slice(0, 1);
}
const minOf = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };
const after = (m: Sent, v: Visit | null): boolean => !v || m.day > v.day || (m.day === v.day && m.min >= v.end);
const split = (service: string) => service.split(',').map((s) => s.trim()).filter(Boolean);

/** Elle WhatsApp'ta açılan son mesaj; hat bağlı değilken sunucuda kaydı olmaz. */
export const wroteStamp = (at: Date, kind: SendKind): string => `${at.toISOString()} ${kind}`;
function readStamp(v: unknown): { at: string; kind: SentKind } | null {
    const m = typeof v === 'string' ? /^(\d{4}-\d\d-\d\dT\S+) (ozledik|indirim|randevu|bos)$/.exec(v) : null;
    return m ? { at: m[1], kind: m[2] as SentKind } : null;
}

function visitsOf(tickets: Ticket[], older: Reservation[], i: ClientsInput): Visit[] {
    const by = new Map<number, Visit>();
    const add = (id: string, day: number, end: number, service: string, who: string, amount: number) => {
        const v = by.get(day);
        if (!v) by.set(day, { id, day, end, services: split(service), who, amount });
        else { v.id = id; v.end = Math.max(v.end, end); v.services.push(...split(service).filter((s) => !v.services.includes(s))); v.who = who || v.who; v.amount += amount; }
    };
    for (const r of older) add(r.id, dayOff(r.date, i.book.today), 0, r.service, i.book.solo ? '' : i.staffName(r), linkOf(r) ? adisyonExtras(r.adisyonItems) : reservationTotal(r, i.services));
    for (const t of tickets) if (t.st === 'done' && t.day <= 0) add(t.id, t.day, t.ended ?? t.end, t.service, t.who, t.amount);
    return [...by.values()].sort((a, b) => a.day - b.day);
}

function debtsOf(tickets: Ticket[], plans: ClientPlan[], i: ClientsInput): Debt[] {
    if (!i.book.cashOn) return [];
    const out: Debt[] = [];
    if (i.paid) for (const p of plans) {
        const left = p.totalAmount - (i.paid.get(p.id) ?? 0);
        if (left > 0.5) out.push({ amount: left, what: p.title, planId: p.id });
    }
    const open = tickets.filter((t) => t.st === 'done' && !t.paid && t.amount > 0), last = open.at(-1);
    if (last) out.push({ amount: open.reduce((n, t) => n + t.amount, 0), what: open.length > 1 ? `${open.length} seans` : `${dayMonth(last.day, i.book.today)}, ${last.service}`, seatId: last.id });
    return out;
}

const RANK = { act: 0, wait: 1 } as Record<string, number>;
function readClient(c: Customer, tickets: Ticket[], older: Reservation[], sent: Sent[], plans: ClientPlan[], rating: RatingRow | undefined, i: ClientsInput) {
    const { today } = i.book, visits = visitsOf(tickets, older, i), last = visits.at(-1) ?? null, f = c.customFields ?? {};
    const open = tickets.filter(isOpen), next = open.find((t) => t.day > 0);
    const now = open.filter((t) => t.day === 0).sort((a, b) => (RANK[a.st] ?? 2) - (RANK[b.st] ?? 2) || a.start - b.start)[0];
    const billed = plans.filter((p) => p.status === 'active' || p.status === 'completed');
    const online = [...tickets.map((t) => t.r), ...older].map((r) => r.customFields?.kvkk_onay).filter((v): v is string => typeof v === 'string' && !!v).sort().pop();
    const own = f[FIELD.consent], permit = f[FIELD.permit], total = billed.reduce((n, p) => n + p.totalAmount, 0), paid = billed.reduce((n, p) => n + (i.paid?.get(p.id) ?? 0), 0);
    const stars = rating ? { id: rating.id, n: rating.n, comment: rating.comment.trim(), day: Math.min(0, dayOff(localDay(rating.at), today)) } : undefined;
    const services = new Map<string, { name: string; count: number; last: number }>();
    for (const v of visits) for (const name of v.services) { const e = services.get(name); if (e) { e.count++; e.last = v.day; } else services.set(name, { name, count: 1, last: v.day }); }
    return {
        id: c.id, c, name: c.name.trim() || 'İsimsiz', phone: phoneText(c.phone), who: last?.who || now?.who || next?.who || '',
        health: healthNotes(c), pregnant: f.hamilelik === true, skin: filledText(c, 'cilt_tipi'), origin: isNeredenKey(c.origin) ? c.origin : null,
        note: c.notes?.trim() ?? '', wish: String(f[FIELD.wish] ?? '').trim(), permit: (permit === 'var' || permit === 'yok' ? permit : null) as Client['permit'], stop: !!c.waOptOut,
        consent: typeof own === 'string' && own ? { at: own, online: false } : online ? { at: online, online: true } : null,
        stamps: c.loyaltyStamps ?? 0, visits, sent, today: now, next, unwritten: open.filter((t) => t.day < 0 && t.day > (last?.day ?? -9999)).at(-1),
        plans: plans.filter((p) => p.status === 'active' && leftOf(p) > 0).map((p): PlanLeft => ({ id: p.id, title: p.title, left: leftOf(p), total: p.sessionCount })),
        debts: debtsOf(tickets, billed, i), account: i.paid && total > 0 ? { total, paid, left: Math.max(0, total - paid) } : null,
        // Puandan sonra yine geldiyse konu kapanmıştır
        rating: stars, low: !!stars && stars.n <= 3 && f[FIELD.seen] !== stars.id && !(last && last.day > stars.day),
        last, gone: last ? -last.day : 0, services: [...services.values()].sort((a, b) => b.last - a.last || b.count - a.count),
        gaps: visits.slice(1).map((v, n) => v.day - visits[n].day),
    };
}

export function buildClients(i: ClientsInput): Clients {
    const { today, solo, byId, ofCustomer } = i.book;
    const older = new Map<string, Reservation[]>(), plans = new Map<string, ClientPlan[]>(), sent = new Map<string, Sent[]>(), rating = new Map<string, RatingRow>();
    for (const r of i.older) if (r.customerId && !byId.has(r.id)) put(older, r.customerId, r);
    for (const p of i.plans) if (p.status !== 'cancelled') put(plans, p.customerId, p);
    for (const r of i.ratings) { const was = rating.get(r.customerId); if (!was || r.at > was.at) rating.set(r.customerId, r); }
    const byPhone = new Map(i.customers.map((c) => [bare(c.phone), c.id]));
    const write = (id: string | null | undefined, at: string, kind: SentKind) => { if (id) put(sent, id, { day: Math.min(0, dayOff(localDay(at), today)), min: minOf(at), kind }); };
    for (const m of i.sent) write(m.customerId ?? byPhone.get(bare(m.phone)), m.at, m.kind);
    for (const c of i.customers) { const s = readStamp(c.customFields?.[FIELD.wrote]); if (s) write(c.id, s.at, s.kind); const asked = c.customFields?.[FIELD.asked]; if (typeof asked === 'string' && asked) write(c.id, asked, 'google'); }
    for (const [id, l] of sent) {
        l.sort((a, b) => a.day - b.day || a.min - b.min);
        // Aynı mesaj hem sunucu kaydında hem elle basılan damgada olabilir
        sent.set(id, l.filter((m, n) => !n || m.kind !== l[n - 1].kind || m.day !== l[n - 1].day || m.min - l[n - 1].min > 5));
    }
    const raw = i.customers.map((c) => readClient(c, ofCustomer.get(c.id) ?? [], older.get(c.id) ?? [], sent.get(c.id) ?? [], plans.get(c.id) ?? [], rating.get(c.id), i));
    const own = raw.filter((k) => k.gaps.length > 1).map((k) => median(k.gaps)), usual = own.length ? median(own) : USUAL;
    const list = raw.map(({ gaps, ...k }): Client => {
        const guess = gaps.length < 2, every = guess ? usual : median(gaps.slice(-8)), { last, gone } = k;
        const state: State = k.today ? 'bugun' : k.next ? 'planli' : k.unwritten ? 'sonuc' : !last ? 'hic' : k.visits.length === 1 ? 'yeni' : gone > every * 2 ? 'uzak' : gone > every * 1.25 ? 'gecikti' : 'zamaninda';
        const m = k.sent.filter((x) => !isFeedback(x.kind) && after(x, last)).at(-1), wrote = m && m.day >= -WROTE_DAYS ? -m.day : null;
        const reason: Reason | null = wrote !== null ? null : k.low ? 'puan' : state === 'gecikti' || state === 'uzak' ? state : state === 'yeni' && gone >= NEW_WAIT ? 'yeni' : null;
        return { ...k, guess, every, due: last ? last.day + every : 0, state, reason, wrote };
    });
    return { today, solo, list, byId: new Map(list.map((k) => [k.id, k])), stamps: i.stamps };
}

// ── Bilgileri değişince ─────────────────────────────────────────────────────

/** Yazılan değişiklik. `fields` içinde undefined olan bilgi silinir. */
export interface ClientPatch extends Partial<Pick<Customer, 'name' | 'phone' | 'notes' | 'origin'>> { fields?: Record<string, string | number | boolean | undefined> }
const PLAIN = ['name', 'phone', 'notes', 'origin'] as const;
/** Değişikliğin kaydı: yalnız yazılan alanlar; ek bilgilerde ötekiler olduğu gibi kalır. */
export function applyPatch(c: Customer, p: ClientPatch): { next: Customer; change: Partial<Customer> } {
    const change: Partial<Customer> = Object.fromEntries(PLAIN.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
    if (p.fields) change.customFields = Object.fromEntries(Object.entries({ ...c.customFields, ...p.fields }).filter(([, v]) => v !== undefined)) as Customer['customFields'];
    return { next: { ...c, ...change }, change };
}
/** Geri alma: yalnız yazılan alanlar eski hâline döner. */
export const backPatch = (before: Customer, p: ClientPatch): ClientPatch => ({
    ...Object.fromEntries(PLAIN.filter((k) => p[k] !== undefined).map((k) => [k, before[k] ?? (k === 'origin' ? null : '')])),
    ...(p.fields ? { fields: Object.fromEntries(Object.keys(p.fields).map((k) => [k, before.customFields?.[k] as string | undefined])) } : {}),
});
/** Yazdığımız alan arada başka yerden değişti mi? Değiştiyse geri alma onu ezmesin. */
export function heldElsewhere(now: Customer, before: Customer, p: ClientPatch): boolean {
    const wrote = applyPatch(before, p).next, same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');
    return PLAIN.some((k) => p[k] !== undefined && !(k === 'phone' ? bare(now.phone) === bare(wrote.phone) : same(now[k], wrote[k])))
        || Object.keys(p.fields ?? {}).some((k) => !same(now.customFields?.[k], wrote.customFields?.[k]));
}

// ── Sözler ──────────────────────────────────────────────────────────────────

export const firstNameOf = (k: Client): string => k.name.split(/\s+/)[0];
/** Bir yıla yakın ya da daha eski günde yıl da yazar. */
export const pastDay = (off: number, today: string): string => (off < -330 ? longDay(off, today) : dayMonth(off, today));
export const sayPast = (off: number, today: string): string => (off < -1 ? pastDay(off, today) : sayDay(off, today));
export const ago = (days: number): string => (days <= 0 ? 'bugün' : days === 1 ? 'dün' : `${days} gün önce`);
/** Ceren’e, Ayla’ya, Buse’ye */
export function toName(name: string): string {
    const l = lower(name), vowels = 'aeıioöuü', last = [...l].filter((c) => vowels.includes(c)).pop() ?? 'e';
    return `${name}’${vowels.includes(l.slice(-1)) ? 'y' : ''}${'aıou'.includes(last) ? 'a' : 'e'}`;
}
export const visitText = (v: Visit): string => v.services.join(', ');
const at = (t: Ticket) => t.r.startTime;

/** Kartın altındaki tek cümle. Turuncu yalnız ilgi bekleyende. */
export function clientLine(k: Client, today: string, now: number): { text: string; alert?: boolean } {
    const t = k.today;
    if (t?.st === 'act') { const left = t.end - now; return { text: left > 0 ? `İşlemde, ${left} dk kaldı` : left === 0 ? 'İşlemde, süre doldu' : `İşlemde, ${-left} dk aştı` }; }
    if (t?.st === 'wait') { const m = now - (t.arrived ?? now); return { text: m > 0 ? `${m} dk bekliyor` : 'Şimdi geldi' }; }
    if (t) return { text: `Bugün ${at(t)}` };
    if (k.reason === 'puan') return { text: `${k.rating!.n} puan verdi`, alert: true };
    if (k.next) return { text: `${sayDay(k.next.day, today)} ${at(k.next)}` };
    if (k.unwritten) return { text: `${shortDay(k.unwritten.day, today)} sonucu yazılmadı`, alert: true };
    if (k.wrote !== null) return { text: k.wrote === 0 ? 'Bugün yazıldı' : `${k.wrote} gün önce yazıldı` };
    if (k.state === 'hic') return { text: 'Henüz gelmedi' };
    if (k.gone === 0) return { text: 'Bugün geldi' };
    if (k.state === 'yeni') return { text: `Bir kez geldi, ${k.gone} gün oldu`, alert: k.reason === 'yeni' };
    if (k.state === 'uzak') return { text: `${k.gone} gündür gelmedi`, alert: true };
    if (k.state === 'gecikti') return { text: `${k.gone - k.every} gün gecikti`, alert: true };
    return { text: k.due <= 0 ? 'Bugünlerde beklenir' : `${dayMonth(k.due, today)} gibi beklenir` };
}
export const habit = (k: Client): string => (k.guess ? '' : `${k.every} günde bir`);
/** Gelme düzeninin üstündeki iki söz: ne sıklıkla gelir, son ne zaman geldi. */
export function rhythmText(k: Client): [string, string] {
    if (!k.last) return ['Henüz gelmedi', k.today || k.next ? 'ilk randevusunu bekliyor' : 'randevusu yok'];
    const g = k.gone === 0 ? 'bugün geldi' : k.gone === 1 ? 'dün geldi' : `son gelişi ${k.gone} gün önce`;
    return [k.guess ? (k.visits.length === 1 ? 'Bir kez geldi' : `${k.visits.length} kez geldi`) : `Genelde ${k.every} günde bir gelir`, g];
}
/** Son ziyareti için değerlendirme istendi ya da puanını verdi. */
export const wasAsked = (k: Client): boolean => !!k.last && (k.sent.some((m) => isFeedback(m.kind) && m.day >= k.last!.day) || (k.rating?.day ?? -9999) >= k.last.day);
/** Salonun gönderebildikleri */
export interface Can {
    /** Kasa açık: kod orada okunur */
    discount?: boolean;
    /** Puan sorusu ya da Google bağlantısı var */
    rating?: boolean;
    /** Değerlendirme her ziyaretten sonra kendiliğinden gidiyor */
    auto?: boolean;
}
/** Bu müşteriye şu an en uygun mesaj ve sebebi. */
export function suggest(k: Client, can: Can = {}): { kind: SendKind; why: string } {
    if (k.reason === 'puan') return { kind: 'bos', why: `${k.rating!.n} puan verdi, önce sen yaz` };
    // Kendiliğinden gidecekse o gün önerilmez; ertesi gün hâlâ istenmediyse önerilir
    const here = k.today?.st === 'act' || k.today?.st === 'wait';
    if (can.rating && k.last && !here && k.gone <= 2 && (k.gone > 0 || !can.auto) && !wasAsked(k)) return { kind: 'puan', why: k.gone === 0 ? 'Bugün geldi' : k.gone === 1 ? 'Dün geldi' : 'İki gün önce geldi' };
    // Hakkı duran müşteriye indirim önerilmez: kod paket ödemesinde geçmez
    if (k.state === 'uzak') return { kind: can.discount && !k.plans.length ? 'indirim' : 'ozledik', why: `${k.gone} gündür gelmedi` };
    if (k.state === 'gecikti') return { kind: 'ozledik', why: `${k.gone - k.every} gün gecikti` };
    if (k.state === 'yeni') return { kind: 'randevu', why: 'İkinci randevusu yok' };
    return { kind: 'bos', why: '' };
}
/**
 * Tanıtım mesajı şu an gidebilir mi? Günde bir. Özledik ve indirimde sunucu son
 * 24 saate bakar (PROMO · _shared/wa.ts): dün akşam gittiyse bugün aynı saatten önce gitmez.
 */
export function promoWait(k: Client, kind: SendKind, now: number): string | null {
    if (k.sent.some((m) => m.day === 0 && isPromo(m.kind))) return 'Bugün bir tanıtım mesajı gitti, yarın yazabilirsin';
    return kind !== 'randevu' && k.sent.some((m) => m.day === -1 && m.min >= now && isPromo(m.kind) && m.kind !== 'randevu') ? 'Dünkü tanıtım mesajının üstünden 24 saat geçmedi' : null;
}
export const rewardText = (stamps: number, s: NonNullable<Clients['stamps']>): string => {
    const left = s.need - stamps, gift = lower(s.reward);
    return left <= 0 ? `Hediyesi hazır: ${gift}` : left === 1 ? `Bir ziyaret sonra hediye: ${gift}` : `${left} ziyaret sonra hediye: ${gift}`;
};

// ── Sıra, arama, gruplar ────────────────────────────────────────────────────

const REASON_RANK: Record<Reason, number> = { puan: 0, gecikti: 1, yeni: 2, uzak: 3 };
/** Satırda yazan sayıya göre: gecikende gecikme günü, ötekilerde son gelişten geçen gün. */
const late = (k: Client) => (k.state === 'gecikti' ? k.gone - k.every : k.gone);
export const byName = (a: Client, b: Client): number => a.name.localeCompare(b.name, 'tr');
export const byReason = (a: Client, b: Client): number => REASON_RANK[a.reason!] - REASON_RANK[b.reason!] || Number(a.stop) - Number(b.stop) || late(a) - late(b) || a.gone - b.gone || byName(a, b);
export const needing = (b: Clients): Client[] => b.list.filter((k) => k.reason).sort(byReason);
export const comingToday = (b: Clients): Client[] => b.list.filter((k) => k.today).sort((x, y) => x.today!.start - y.today!.start || byName(x, y));

export type Order = 'ad' | 'son' | 'cok';
export const ORDER: Record<Order, string> = { ad: 'Ada göre', son: 'Son gelene göre', cok: 'En çok gelene göre' };
export function everyone(b: Clients, order: Order): Client[] {
    const by = { ad: byName, son: (x: Client, y: Client) => (y.last?.day ?? -99999) - (x.last?.day ?? -99999), cok: (x: Client, y: Client) => y.visits.length - x.visits.length }[order];
    return [...b.list].sort((x, y) => by(x, y) || byName(x, y));
}
export function findClients(b: Clients, q: string): Client[] {
    const s = plain(q.trim()), n = bare(q);
    if (!s) return [];
    const rank = (k: Client): number => {
        const name = plain(k.name);
        if (name.startsWith(s)) return 0;
        if (name.split(/\s+/).some((p) => p.startsWith(s))) return 1;
        if (n.length >= 3 && bare(k.phone).includes(n)) return 2;
        if (name.includes(s)) return 3;
        if (k.services.some((x) => plain(x.name).includes(s))) return 4;
        return plain([k.note, k.wish, ...k.health].join(' ')).includes(s) ? 5 : 9;
    };
    return b.list.map((k) => [rank(k), k] as const).filter(([r]) => r < 9).sort((x, y) => x[0] - y[0] || byName(x[1], y[1])).map(([, k]) => k);
}

export interface Written { k: Client; m: Sent; came?: Visit }
/** Son 45 günde yazılan kişiler (kişi başına en yeni mesaj) ve sonra gelenler. */
export function written(b: Clients): Written[] {
    return b.list.flatMap((k) => {
        const m = k.sent.filter((x) => x.day >= -RETURN_DAYS && !isFeedback(x.kind)).at(-1);
        return m ? [{ k, m, came: cameAfter(k, m) }] : [];
    }).sort((x, y) => y.m.day - x.m.day || y.m.min - x.m.min);
}
export const cameAfter = (k: Client, m: Sent): Visit | undefined => k.visits.find((v) => v.day > m.day);
export type Group = Reason | 'yazilan';
export const GROUPS: [Group, string][] = [['gecikti', 'Gecikti'], ['uzak', 'Uzaklaştı'], ['yeni', 'Bir kez geldi'], ['puan', 'Düşük puan'], ['yazilan', 'Yazılan']];
export function groupsOf(b: Clients): Record<Group, Client[]> {
    const l = needing(b), of = (r: Reason) => l.filter((k) => k.reason === r);
    return { gecikti: of('gecikti'), uzak: of('uzak'), yeni: of('yeni'), puan: of('puan'), yazilan: written(b).map((x) => x.k) };
}
export const firstGroup = (g: Record<Group, Client[]>): Group => GROUPS.find(([k]) => g[k].length)?.[0] ?? 'gecikti';

/** Çizginin altındaki ay adları: her ayın ilk günü. */
export function monthMarks(back: number, ahead: number, today: string): { day: number; label: string }[] {
    const out: { day: number; label: string }[] = [];
    for (let d = -back; d <= ahead; d++) if (isoAt(d, today).endsWith('-01')) out.push({ day: d, label: shortDay(d, today).split(' ')[1] });
    return out;
}
