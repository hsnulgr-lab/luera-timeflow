import type { Customer, Reservation, Resource, Service, Staff, WorkingHours } from '@/types';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { phoneText, planOfSession, toHM, toMin, type SessionPlan } from './cizelge.ts';
import { NO_SHOW_AFTER_MIN } from './appointmentFlow.ts';
import { packageRights } from './packageRights.ts';
import { holders, staffAway, staffOnShift } from './panelGun.ts';
import { SYSTEM_NOTE, customerInfo, dayMonth, dayOff, holdsNoRight, isCounted, isoAt, localDay, sayDay, shortDay, tl } from './paketKarti.ts';
import { adisyonExtras, reservationTotal } from '../utils/reservationServices.ts';

// ── Seanslar sayfası: bilet ─────────────────────────────────────────────────
// Bir randevunun gün içindeki hâli: durumu, eksiği, sıradaki işi, paketi. Burası
// saf: React, Supabase ve DOM yok; "bugün" ve "şimdi" dışarıdan gelir.
// Tasarım: docs/seanslar-tasarim (Bilet).
//
// Günler bugüne uzaklıkla tutulur: 0 bugün, -3 üç gün önce, 7 haftaya.

/** onay bekliyor · next onaylı · wait salonda bekliyor · act işlemde · done bitti · no gelmedi · iptal */
export type TicketState = 'onay' | 'next' | 'wait' | 'act' | 'done' | 'no' | 'iptal';

export interface Ticket {
    id: string;
    r: Reservation;
    st: TicketState;
    day: number;
    /** Gün içi dakika */
    start: number;
    end: number;
    mins: number;
    name: string;
    phone: string;
    service: string;
    who: string;
    where: string;
    customer?: Customer;
    /** Müşteri kaydı yok ya da pasif: yeni seans açılmaz */
    closed: boolean;
    arrived?: number;
    began?: number;
    ended?: number;
    /** Kasa'da alınacak tutar; pakete bağlı seansta yalnız eklenen kalemler */
    amount: number;
    paid: boolean;
    /** Bağlı paket; paketin kaydı okunmadıysa yalnız kimliği vardır */
    planId: string;
    plan?: SessionPlan;
    /** Hakkı düştü */
    counted: boolean;
    /** Pakete bağlı ama hakkı düşmedi ya da geri verildi (156) */
    noRight: boolean;
    /** Gelmedi, hak dursun: ayrıldığı paket */
    keptPlanId: string;
    note: string;
}

/** Sektörün sözleri: güzellikte müşteri ve kabin, estetikte danışan ve oda. */
export interface Words { customer: string; to: string; of: string; unit: string; units: string; inside: string; taken: string }
const SALON: Words = { customer: 'Müşteri', to: 'Müşteriye', of: 'Müşterinin', unit: 'Kabin', units: 'Kabinler', inside: 'Salonda', taken: 'Salondan alındı' };
const CLINIC: Words = { customer: 'Danışan', to: 'Danışana', of: 'Danışanın', unit: 'Oda', units: 'Odalar', inside: 'Klinikte', taken: 'Klinikten alındı' };
export const wordsFor = (sector?: string | null): Words => (sector === 'estetik' ? CLINIC : SALON);
export const lower = (s: string): string => s.toLocaleLowerCase('tr');

export interface BookInput {
    rows: Reservation[];
    plans: SessionPlan[];
    services: Service[];
    customerById: Map<string, Customer>;
    isArchived: (id: string) => boolean;
    staffName: (r: Reservation) => string;
    unitName: (r: Reservation) => string;
    today: string;
    /** Tek kişilik işletmede uzman ne yazılır ne de eksik sayılır */
    solo: boolean;
    /** Kabin tanımlı değilse kabin eksik sayılmaz */
    units: boolean;
    /** Kasa modülü kapalıysa ödeme eksiği ve "Kasa’da aç" çıkmaz */
    cashOn: boolean;
    sector?: string | null;
}
export interface Book extends Pick<BookInput, 'today' | 'solo' | 'units' | 'cashOn'> {
    words: Words;
    tickets: Ticket[];
    byId: Map<string, Ticket>;
    ofCustomer: Map<string, Ticket[]>;
    ofPlan: Map<string, Ticket[]>;
    plansOf: Map<string, SessionPlan[]>;
    /** Çoklu hizmet ziyareti: Kasa hesabı ancak hepsi bitince açılır */
    ofVisit: Map<string, Ticket[]>;
}

const put = <T,>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
export const ticketState = (r: Reservation): TicketState =>
    r.status === 'cancelled' ? 'iptal' : r.status === 'completed' ? 'done' : r.arrivedAt || r.serviceEndedAt ? 'act'
        : r.customerArrivedAt ? 'wait' : r.noShowAt ? 'no' : r.status === 'pending' ? 'onay' : 'next';
export const isOpen = (t: Ticket): boolean => t.st === 'onay' || t.st === 'next' || t.st === 'wait' || t.st === 'act';
export const linkOf = (r: Reservation): string => String(r.customFields?.paket_plan_id ?? '').trim();

export function buildBook(input: BookInput): Book {
    const { rows, plans, services, customerById, isArchived, staffName, unitName, today, solo, units, cashOn, sector } = input;
    const planById = new Map(plans.map((p) => [p.id, p])), plansOf = new Map<string, SessionPlan[]>();
    for (const p of plans) if (p.status !== 'cancelled') put(plansOf, p.customerId, p);
    const stamp = (iso?: string) => { if (!iso) return undefined; const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };
    const tickets = rows.map((r): Ticket => {
        const start = toMin(r.startTime), until = toMin(r.endTime), end = until > start ? until : start + 15;
        const planId = linkOf(r), customer = r.customerId ? customerById.get(r.customerId) : undefined, notes = r.notes?.trim() ?? '';
        return {
            id: r.id, r, st: ticketState(r), day: dayOff(r.date, today), start, end, mins: end - start,
            name: r.customerName, phone: phoneText(r.customerPhone), service: r.service, who: solo ? '' : staffName(r), where: unitName(r),
            customer, closed: !customer || isArchived(customer.id),
            arrived: stamp(r.customerArrivedAt), began: stamp(r.arrivedAt), ended: stamp(r.serviceEndedAt),
            amount: planId ? adisyonExtras(r.adisyonItems) : reservationTotal(r, services), paid: !!r.isPaid,
            planId, plan: planById.get(planId), counted: isCounted(r) && !holdsNoRight(r), noRight: holdsNoRight(r),
            keptPlanId: planId ? '' : String(r.customFields?.paket_gelmedi ?? ''), note: SYSTEM_NOTE.test(notes) ? '' : notes,
        };
    }).sort((a, b) => a.day - b.day || a.start - b.start || a.id.localeCompare(b.id));
    const book: Book = { today, solo, units, cashOn, words: wordsFor(sector), tickets, byId: new Map(), ofCustomer: new Map(), ofPlan: new Map(), plansOf, ofVisit: new Map() };
    for (const t of tickets) {
        book.byId.set(t.id, t);
        if (t.r.customerId) put(book.ofCustomer, t.r.customerId, t);
        if (t.planId) put(book.ofPlan, t.planId, t);
        if (t.r.groupId) put(book.ofVisit, t.r.groupId, t);
    }
    return book;
}
/** Müşterinin seansları; müşteri kaydı yoksa yalnız bu seans. */
export const visitsOf = (b: Book, t: Ticket): Ticket[] => (t.r.customerId ? b.ofCustomer.get(t.r.customerId) : undefined) ?? [t];

// ── Hak: Paketler sayfasıyla aynı denklem (kullanılan + planlı + boşta = toplam) ─

const rightsOf = (b: Book, p: SessionPlan) => packageRights(p, (b.ofPlan.get(p.id) ?? []).map((t) => t.r), b.today);
export const leftOf = (p: SessionPlan): number => Math.max(0, p.sessionCount - Math.max(0, p.sessionsDone));
export const freeOf = (b: Book, p: SessionPlan): number => rightsOf(b, p).available;
/** Kullanılan ve planlanan hak; yeni bağlanan seans bundan bir sonrakidir. */
export const usedPlusPlanned = (b: Book, p: SessionPlan): number => p.sessionCount - freeOf(b, p);
/** Bu seans paketin kaçıncısı; bilinmiyorsa null. */
export function rightNo(b: Book, t: Ticket): number | null {
    if (!t.plan || t.noRight) return null;
    const total = t.plan.sessionCount, used = Math.min(total, Math.max(0, t.plan.sessionsDone)), linked = b.ofPlan.get(t.planId) ?? [];
    let no = 0;
    if (t.counted) {
        // Ekranda olmayan (eski ya da defterden aktarılan) kullanımlar en baştadır
        const done = linked.filter((x) => x.counted);
        no = Math.max(0, used - done.length) + done.indexOf(t) + 1;
    } else if (isOpen(t)) no = used + (t.day < 0 ? 1 : linked.filter((x) => isOpen(x) && x.day >= 0).indexOf(t) + 1);
    return no > 0 && no <= total ? no : null;
}
/** Müşterinin bu seanstan sonraki ilk açık randevusu. */
export const nextOf = (b: Book, t: Ticket): Ticket | undefined => {
    const l = visitsOf(b, t);
    return l.slice(l.indexOf(t) + 1).find((x) => isOpen(x) && x.day >= 0);
};
/** Müşterinin bu işlem için boşta hakkı olan paketi. Gösterilir, kendiliğinden bağlanmaz. */
export function matchPlan(b: Book, t: Ticket): SessionPlan | undefined {
    if (t.planId || !isOpen(t) || t.day < 0 || t.paid) return undefined;
    const mine = b.plansOf.get(t.r.customerId), p = mine && planOfSession(mine, t.r);
    return p && freeOf(b, p) > 0 ? p : undefined;
}

// ── Eksikler ve sıradaki iş ─────────────────────────────────────────────────

export type Need = 'sonuc' | 'kasa' | 'gelen' | 'onay' | 'uzman' | 'oda' | 'bag';
const NEED: Record<Exclude<Need, 'oda'>, string> = {
    sonuc: 'Sonucu yazılmadı', kasa: 'Ödemesi alınmadı', gelen: 'Gelen yok', onay: 'Onay bekliyor', uzman: 'Uzman seçilmedi', bag: 'Pakete bağlı değil',
};
export const needText = (b: Book, need: Need): string => (need === 'oda' ? `${b.words.unit} seçilmedi` : NEED[need]);
const visitDone = (b: Book, t: Ticket) => !t.r.groupId || (b.ofVisit.get(t.r.groupId) ?? []).every((x) => x.st === 'done' || x.st === 'iptal');
const owes = (b: Book, t: Ticket) => b.cashOn && t.st === 'done' && t.amount > 0 && !t.paid;

export function needsOf(b: Book, t: Ticket, now: number): Need[] {
    if (t.day < 0) return isOpen(t) ? ['sonuc'] : owes(b, t) && visitDone(b, t) ? ['kasa'] : [];
    if (!isOpen(t)) return [];
    const l: Need[] = [];
    if (t.day === 0 && t.st === 'next' && now - t.start >= NO_SHOW_AFTER_MIN) l.push('gelen');
    if (t.st === 'onay') l.push('onay');
    if (matchPlan(b, t)) l.push('bag');
    const staffed = b.solo || !!t.r.staffId;
    if (!staffed) l.push('uzman');
    else if (b.units && !t.r.resourceId) l.push('oda');
    return l;
}
/** Önceki günlerin eksiği iki hafta toplanır; daha eskisi kendi gününde ve aramada durur. */
export const LOOK_BACK = 14;
export const waitingList = (b: Book, now: number): Ticket[] => b.tickets.filter((t) => t.day >= -LOOK_BACK && needsOf(b, t, now).length > 0);

export type JobKey = 'onayla' | 'geldi' | 'al' | 'bitir' | 'kasa' | 'planla' | 'yapildi' | 'bagla';
export interface Job { key: JobKey; label: string }
export const canPlanNext = (b: Book, t: Ticket): boolean => t.st === 'done' && !t.closed && !!t.plan && t.plan.status === 'active' && freeOf(b, t.plan) > 0;
export function jobOf(b: Book, t: Ticket): Job | null {
    if (t.st === 'done') {
        if (owes(b, t)) return visitDone(b, t) ? { key: 'kasa', label: 'Kasa’da aç' } : null;
        return canPlanNext(b, t) && !nextOf(b, t) ? { key: 'planla', label: 'Sonraki seansı planla' } : null;
    }
    if (!isOpen(t)) return null;
    if (t.day < 0) return { key: 'yapildi', label: 'Yapıldı yaz' };
    if (t.st === 'onay') return { key: 'onayla', label: 'Onayla' };
    if (t.day > 0) return matchPlan(b, t) ? { key: 'bagla', label: 'Pakete bağla' } : null;
    return t.st === 'next' ? { key: 'geldi', label: 'Geldi' } : t.st === 'wait' ? { key: 'al', label: 'İşleme al' } : { key: 'bitir', label: 'İşlemi bitir' };
}

/** Biletteki tek cümle. Turuncu yalnız ilgi bekleyende. */
export function lineOf(b: Book, t: Ticket, now: number): { text: string; alert?: boolean } {
    const need = needsOf(b, t, now)[0], late = now - t.start;
    if (need === 'gelen') return { text: `Gelen yok, ${late} dk`, alert: true };
    if (t.day === 0 && t.st === 'act') {
        const left = t.end - now;   // bitiş randevunun bitişidir; panel ve Paketler de böyle sayar
        return left > 0 ? { text: `${left} dk kaldı` } : left === 0 ? { text: 'Süre doldu' } : { text: `${-left} dk aştı`, alert: true };
    }
    if (t.day === 0 && t.st === 'wait') {
        const m = now - (t.arrived ?? now);
        return { text: m > 0 ? `${m} dk bekliyor` : 'Şimdi geldi' };
    }
    if (need) return { text: needText(b, need), alert: true };
    if (t.st === 'done') return { text: owes(b, t) ? 'Ödeme bekliyor' : t.counted ? '1 hak düştü' : t.noRight ? 'Hak düşmedi' : t.paid && t.amount > 0 ? 'Ödendi' : 'Bitti' };
    if (t.st === 'no') return { text: t.counted ? 'Gelmedi, hak düştü' : 'Gelmedi' };
    if (t.st === 'iptal') return { text: 'İptal' };
    if (t.r.customerConfirm === 'yes') return { text: 'Gelirim dedi' };
    if (t.day !== 0) return { text: 'Onaylı' };
    if (late >= 0) return { text: 'Saati geldi' };
    const m = -late % 60;
    return { text: late <= -60 ? `${Math.floor(-late / 60)} sa ${m ? `${m} dk ` : ''}sonra` : `${-late} dk sonra` };
}
export const STATE: Record<TicketState, string> = { onay: 'Onay bekliyor', next: 'Onaylı', wait: 'Bekliyor', act: 'İşlemde', done: 'Bitti', no: 'Gelmedi', iptal: 'İptal' };

// ── Yol: onaydan hakka ya da ödemeye ────────────────────────────────────────

export interface Step { label: string; sub?: string; at: 'ok' | 'simdi' | 'bos' }
export function stepsOf(b: Book, t: Ticket): Step[] {
    // Dolu olan şu anki durum; tikli olanlar geride kaldı
    const n = t.st === 'onay' || t.st === 'next' ? 0 : t.st === 'wait' ? 1 : t.st === 'act' ? 2 : 4;
    const at = (i: number): Step['at'] => (i < n ? 'ok' : i === n ? 'simdi' : 'bos'), hm = (m?: number) => (m === undefined ? undefined : toHM(m)), done = t.st === 'done';
    const list: Step[] = [
        { label: t.st === 'onay' ? 'Onay' : 'Onaylı', sub: t.st === 'onay' ? undefined : shortDay(dayOff(localDay(t.r.createdAt), b.today), b.today), at: at(0) },
        { label: 'Geldi', sub: hm(t.arrived), at: at(1) },
        { label: t.st === 'act' ? 'İşlemde' : 'İşlem', sub: hm(t.began), at: at(2) },
        { label: 'Bitti', sub: hm(t.ended), at: at(3) },
    ];
    if (t.planId) list.push({ label: !done ? 'Hak düşer' : t.noRight ? 'Hak düşmedi' : 'Hak düştü', sub: done && t.counted ? hm(t.ended) : undefined, at: done ? 'ok' : 'bos' });
    else if (b.cashOn) list.push({ label: t.paid ? 'Ödendi' : 'Ödeme', sub: t.amount > 0 ? tl(t.amount) : undefined, at: t.paid || (done && t.amount <= 0) ? 'ok' : done ? 'simdi' : 'bos' });
    return list;
}
/** Gelmedi ve iptalde yol yerine tek cümle. */
export function endedText(t: Ticket): [string, string] | null {
    if (t.st === 'iptal') return ['İptal edildi.', t.planId ? 'Paket hakkı harcanmadı.' : ''];
    if (t.st !== 'no') return null;
    return ['Gelmedi.', t.counted ? 'Bir hak düştü.' : t.planId || t.keptPlanId ? 'Paket hakkı duruyor.' : 'Ücret yazılmadı.'];
}

// ── Kartın sözleri ──────────────────────────────────────────────────────────

export const timeText = (t: Ticket): string => `${toHM(t.start)}–${toHM(t.end)}`;
const FROM: Record<string, string> = { whatsapp: 'WhatsApp’tan alındı', booking: 'Online sayfadan alındı', leadflow: 'LeadFlow’dan alındı' };
export const fromText = (b: Book, t: Ticket): string => FROM[t.r.source ?? ''] ?? b.words.taken;
/** Biletin üçüncü satırı: kim, nerede; ikisi de belli değilse nereden geldiği. */
export function placeText(b: Book, t: Ticket): string {
    const none = b.units ? `${b.words.unit} yok` : '';
    if (b.solo) return t.where || none || fromText(b, t);
    return t.who ? [t.who, t.where || lower(none)].filter(Boolean).join(', ') : fromText(b, t);
}
export const infoOf = (t: Ticket): string => customerInfo(t.customer);
/** Müşterinin bundan önceki son seans notu. */
export const lastNoteOf = (b: Book, t: Ticket): Ticket | undefined =>
    visitsOf(b, t).filter((x) => x.st === 'done' && x.note && x.id !== t.id && (x.day < t.day || (x.day === t.day && x.start < t.start))).pop();

/** Bu seansta ne, ne zaman oldu; en yenisi başta. */
export function recordOf(b: Book, t: Ticket): [string, string][] {
    const day = (off: number) => dayMonth(off, b.today), taken = Math.min(0, dayOff(localDay(t.r.createdAt), b.today));
    const on = (m?: number) => `${t.day === 0 ? 'Bugün' : shortDay(t.day, b.today)}${m === undefined ? '' : ` ${toHM(m)}`}`;
    const l: [string, string][] = [[day(taken), fromText(b, t)]];
    // Hatırlatmanın saati saklanmıyor: randevudan bir gün önce, sonradan alındıysa alındığı gün gider
    const sent = Math.max(taken, t.day - 1);
    if (t.r.reminder24hSent && sent <= 0) l.push([day(sent), 'Hatırlatma gitti']);
    if (t.r.customerConfirm) l.push([day(Math.min(0, sent)), `${b.words.customer} ${t.r.customerConfirm === 'yes' ? 'gelirim' : 'gelemem'} dedi`]);
    if (t.arrived !== undefined) l.push([on(t.arrived), 'Geldi']);
    if (t.began !== undefined) l.push([on(t.began), 'İşleme alındı']);
    if (t.st === 'done') l.push([on(t.ended), t.counted ? 'Bitti, 1 hak düştü' : 'Bitti']);
    if (t.paid && t.amount > 0) l.push(['Kasa', 'Ödendi']);
    if (t.st === 'no') l.push([on(), t.counted ? 'Gelmedi, 1 hak düştü' : 'Gelmedi']);
    if (t.st === 'iptal') l.push([day(Math.min(0, t.r.updatedAt ? dayOff(localDay(t.r.updatedAt), b.today) : 0)), 'İptal edildi']);
    return l.reverse();
}

// ── Gruplar ve arama ────────────────────────────────────────────────────────

type GroupKey = 'ilgi' | 'salon' | 'sira' | 'biten';
export interface TicketGroup {
    key: string;
    title: string;
    list: Ticket[];
    /** Kapalı başlar */
    folded?: boolean;
    /** Birden çok gün: bilette saat yerine gün yazar */
    dated?: boolean;
}
export const groupKeyOf = (b: Book, t: Ticket, now: number): GroupKey =>
    (t.day === 0 && (t.st === 'wait' || t.st === 'act') ? 'salon' : needsOf(b, t, now).length ? 'ilgi' : isOpen(t) ? 'sira' : 'biten');

// Türkçe karakter yazılmadan da bulunur: "isil" → Işıl
export const plain = (s: string) => s.toLocaleLowerCase('tr').replace(/[ıçğöşüâîû]/g, (c) => 'icgosuaiu'['ıçğöşüâîû'.indexOf(c)]);
const digitsOf = (s: string) => s.replace(/\D/g, '').replace(/^(90|0)/, '');
export const matchesPerson = (name: string, phone: string, q: string): boolean => {
    const k = plain(q.trim()), d = digitsOf(q);
    return (!!k && plain(name).includes(k)) || (d.length >= 3 && digitsOf(phone).includes(d));
};
export const findTickets = (b: Book, q: string): Ticket[] => b.tickets.filter((t) => matchesPerson(t.name, t.phone, q) || plain(t.service).includes(plain(q.trim())));

export function groupTickets(b: Book, now: number, day: number, q: string, waiting: boolean): TicketGroup[] {
    if (q.trim()) {
        const l = findTickets(b, q);
        return [{ key: 'g', title: 'Bugün ve sonrası', list: l.filter((t) => t.day >= 0), dated: true }, { key: 'e', title: 'Geçmiş', list: l.filter((t) => t.day < 0).reverse(), dated: true }].filter((g) => g.list.length);
    }
    if (waiting) {
        const l = waitingList(b, now);
        return [{ key: 'e', title: 'Önceki günlerden', list: l.filter((t) => t.day < 0), dated: true }, { key: 'b', title: 'Bugün', list: l.filter((t) => t.day === 0) }, { key: 's', title: 'Sonraki günler', list: l.filter((t) => t.day > 0), dated: true }].filter((g) => g.list.length);
    }
    const by: Record<GroupKey, Ticket[]> = { ilgi: [], salon: [], sira: [], biten: [] };
    for (const t of b.tickets) if (t.day === day) by[groupKeyOf(b, t, now)].push(t);
    const over = by.biten.length > 0 && by.biten.every((t) => t.st === 'iptal') ? 'İptal' : 'Biten';
    return ([['ilgi', 'İlgi bekleyen'], ['salon', b.words.inside], ['sira', day === 0 ? 'Sırada' : 'Planlı'], ['biten', over]] as [GroupKey, string][])
        .map(([key, title]) => ({ key, title, list: by[key], folded: key === 'biten' && day === 0 })).filter((g) => g.list.length);
}
export const emptyText = (b: Book, day: number, q: string, waiting: boolean): [string, string?] =>
    (q.trim() ? [`“${q.trim()}” için seans yok`, 'İsim, telefon ya da hizmet yazabilirsin.']
        : waiting ? ['Eksik seans yok', 'Hepsinin kaydı tamam.'] : [`${sayDay(day, b.today)} seans yok`, day >= 0 ? 'Yeni seans ile ekleyebilirsin.' : undefined]);

// ── Hafta ───────────────────────────────────────────────────────────────────

const WEEKDAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'], SHORT_WEEKDAYS = ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'];
const weekdayNo = (off: number, today: string) => new Date(`${isoAt(off, today)}T12:00:00`).getDay();
export const weekday = (off: number, today: string): string => WEEKDAYS[weekdayNo(off, today)];
export const weekdayShort = (off: number, today: string): string => SHORT_WEEKDAYS[weekdayNo(off, today)];
export const mondayOf = (off: number, today: string): number => off - ((weekdayNo(off, today) + 6) % 7);
export const dayCounts = (b: Book): Map<number, number> => {
    const m = new Map<number, number>();
    for (const t of b.tickets) if (t.st !== 'iptal') m.set(t.day, (m.get(t.day) ?? 0) + 1);
    return m;
};

// ── Başka güne ya da saate alma ─────────────────────────────────────────────

export interface Slot { start: number; unitId?: string }
export interface SlotInput {
    t: Ticket;
    /** O günün iptal olmayan randevuları */
    items: Reservation[];
    day: number;
    today: string;
    now: number;
    hours: WorkingHours[];
    step: number;
    staff?: Pick<Staff, 'id' | 'workingHours'>;
    timeOff: { staffId: string; date: string }[];
    units: Pick<Resource, 'id' | 'type' | 'capacity'>[];
}
/**
 * O gün bu seansın sığdığı saatler. Yer tutma veritabanınınki (060): iptal dışındaki
 * her kayıt saatini tutar. Kabin doluysa aynı türden boş olanı verilir.
 */
export function openSlots({ t, items, day, today, now, hours, step, staff, timeOff, units }: SlotInput): Slot[] {
    const date = isoAt(day, today), wh = hours.find((h) => h.day === weekdayNo(day, today));
    if (!wh || wh.isOff || (staff && staffAway(staff, timeOff, date))) return [];
    const from = toMin(wh.start), to = toMin(wh.end), rest = items.filter((r) => r.id !== t.id && r.status !== 'cancelled'), out: Slot[] = [];
    const unit = units.find((u) => u.id === t.r.resourceId);
    const full = (u: SlotInput['units'][number], a: number, b: number) => holders(rest, 'resourceId', u.id, a, b).length >= Math.max(1, u.capacity ?? 1);
    for (let a = from; a + t.mins <= to; a += Math.max(5, step || 30)) {
        const b = a + t.mins;
        if (day === 0 && a < now) continue;
        if (staff ? !staffOnShift(staff, date, a) || !staffOnShift(staff, date, b - 1) || holders(rest, 'staffId', staff.id, a, b).length
            : rest.some((r) => !r.staffId && toMin(r.startTime) < b && toMin(r.endTime) > a)) continue;
        const free = !unit || !full(unit, a, b) ? unit : units.find((u) => u.type === unit.type && !full(u, a, b));
        if (unit && !free) continue;
        out.push({ start: a, unitId: free?.id });
    }
    return out;
}

export interface Choice { id: string; name: string; note: string; off: boolean }
/** Uzman ya da kabin listesi: o saatte boş mu, değilse kaçtan kaça dolu. */
export function choicesFor(t: Ticket, items: Reservation[], field: 'staff' | 'unit', list: (Pick<Staff, 'id' | 'name' | 'workingHours'> | Pick<Resource, 'id' | 'name' | 'capacity'>)[], timeOff: SlotInput['timeOff']): Choice[] {
    const rest = items.filter((r) => r.id !== t.id && r.status !== 'cancelled');
    return list.map((x) => {
        const busy = holders(rest, field === 'staff' ? 'staffId' : 'resourceId', x.id, t.start, t.end);
        const who = x as Pick<Staff, 'id' | 'name' | 'workingHours'>, away = field === 'staff' ? staffAway(who, timeOff, t.r.date) ?? (staffOnShift(who, t.r.date, t.start) ? null : 'bu saatte çalışmıyor') : null;
        const full = busy.length >= ('capacity' in x ? Math.max(1, x.capacity ?? 1) : 1);
        return { id: x.id, name: x.name, off: !!away || full, note: away ? away[0].toLocaleUpperCase('tr') + away.slice(1) : full ? `${busy[0].startTime.slice(0, 5)}–${busy[0].endTime.slice(0, 5)} dolu` : 'Boş' };
    });
}
