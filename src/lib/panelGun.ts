import type { Reservation, Staff, StaffTimeOff } from '@/types';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { apptPhase } from './appointmentFlow.ts';
import { phaseOf } from './sessionPhase.ts';

// ── Panelin gün hesabı ──────────────────────────────────────────────────────
// Saf modül: React, Supabase ve DOM yok (2026-12-29 panel denetimi).

const toMin = (hm: string): number => {
    const [h, m] = hm.split(':').map(Number);
    return h * 60 + (m || 0);
};

/**
 * Gelmedi mi? Eşik randevu penceresi ve telefonla AYNI (`apptPhase`: 30 dk ya da
 * elle "Gelmedi"). Panel randevunun BİTMESİNİ bekliyordu: 12:35'te pencere
 * "Gelmedi", panel "1 seans sizi bekliyor" diyordu.
 *
 * Onay bekleyen randevuda `apptPhase` hiç "gelmedi" demez; panelde o da saati
 * bitince düşer, yoksa bütün gün "sıradaki" kalırdı.
 */
export function isMissed(r: Reservation, now: Date): boolean {
    if (phaseOf(r) !== 'wait') return false;
    if (apptPhase(r, { now }) === 'missed') return true;
    if (r.status !== 'pending') return false;
    // Takvim ve Seanslar başka günleri de sorar: yarın 10:00, bugün 15:00'te "geçmiş" değildir
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (r.date !== today) return r.date < today;
    return toMin(r.endTime) < now.getHours() * 60 + now.getMinutes();
}

/** Sıradaki randevuya kalan süre. Saati geçtiyse "birazdan" değil, gecikme yazılır. */
export function etaLabel(startTime: string, now: Date): string {
    const eta = toMin(startTime) - (now.getHours() * 60 + now.getMinutes());
    if (eta < -1) return `${-eta} dk gecikti`;
    if (eta <= 1) return 'birazdan';
    if (eta < 90) return `${eta} dk sonra`;
    return `${Math.round(eta / 60)} saat sonra`;
}

/**
 * Saatin bulunma eki: "14:45'te", "10:30'da", "12:00'de".
 * Son okunan sözcüğe bakar — tam saatte saat, değilse dakika.
 */
export function saatte(hm: string): string {
    const [h, m] = hm.split(':').map(Number);
    const n = m || h;
    const ones = ['', "'de", "'de", "'te", "'te", "'te", "'da", "'de", "'de", "'da"];
    const tens: Record<number, string> = { 0: "'da", 10: "'da", 20: "'de", 30: "'da", 40: "'ta", 50: "'de" };
    return `${hm}${n % 10 ? ones[n % 10] : tens[n] ?? "'de"}`;
}

/** Bugünden ÖNCEKİ günlerden kalan ödenmemiş hesaplar, en yenisi önce. */
export function oldUnpaid(bills: Reservation[], today: string): Reservation[] {
    return bills
        .filter((r) => r.date < today)
        .sort((a, b) => (b.date + b.startTime).localeCompare(a.date + a.startTime));
}

/**
 * Hatırlatmaya "gelemem" denip boşalan, hâlâ değerlendirilebilir saatler.
 * Yeri dolduysa (aynı saate başka randevu girdiyse) ya da saati geçtiyse düşer.
 */
export function freedSlots(todayAll: Reservation[], now: Date): Reservation[] {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return todayAll
        .filter((r) => r.status === 'cancelled' && r.customerConfirm === 'no' && toMin(r.startTime) > nowMin)
        .filter((r) => !todayAll.some((o) => o.status !== 'cancelled'
            && (o.staffId ?? '') === (r.staffId ?? '')
            && toMin(o.startTime) < toMin(r.endTime) && toMin(o.endTime) > toMin(r.startTime)))
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

/**
 * Bugün ve yarın boşalanlar, önce bugün. Hatırlatma bir gün önceden gittiği için
 * "gelemem" çoğu zaman yarına gelir; yarın görünürse doldurmaya vakit kalır.
 * Aynı uzmanın aynı saatinden art arda iki kişi vazgeçtiyse tek kayıt.
 */
export function freedSoon(all: Reservation[], today: string, tomorrow: string, now: Date): Reservation[] {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const seen = new Set<string>();
    return [
        ...freedSlots(all.filter((r) => r.date === today), now),
        ...freedSlots(all.filter((r) => r.date === tomorrow), midnight),
    ].filter((r) => {
        const key = `${r.date}|${r.startTime}|${r.staffId ?? ''}`;
        return seen.has(key) ? false : Boolean(seen.add(key));
    });
}

/**
 * Hatırlatmanın cevabı, yalnız henüz gelmemiş müşteri için: 'yes' "gelirim" dedi,
 * 'none' mesaj gitti ama cevap yok. Mesaj hiç gitmediyse null — "cevap yok" demek
 * müşteriyi haksız yere cevapsız gösterirdi. Geldikten sonra sözün hükmü kalmaz.
 */
export function reminderReply(r: Reservation, now: Date): 'yes' | 'none' | null {
    if (phaseOf(r) !== 'wait' || r.status === 'cancelled' || isMissed(r, now)) return null;
    if (r.customerConfirm === 'yes') return 'yes';
    return r.reminder24hSent && !r.customerConfirm ? 'none' : null;
}

// ── Ekipli panel (2026-12-29 denetimi) ──────────────────────────────────────

/**
 * Verilen aralıkta bu üniteyi/uzmanı tutan randevular. Kural veritabanının
 * çakışma korumasıyla (060) AYNI: iptal dışındaki HER kayıt yer tutar — erken
 * biten ve gelmeyen de. Panel "boş" deyip kaydı veritabanına reddettirmesin.
 */
export function holders(list: Reservation[], key: 'resourceId' | 'staffId', id: string, from: number, until: number): Reservation[] {
    return list
        .filter((r) => r.status !== 'cancelled' && r[key] === id && toMin(r.startTime) < until && toMin(r.endTime) > from)
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
}

export type Away = 'izinli' | 'bugün çalışmıyor' | null;

/**
 * Uzman bugün yok mu? İzin günü ya da KENDİ çalışma saatlerinde kapalı gün.
 * Salonun kapalı günü burada sayılmaz; onu panelin başlığı söylüyor.
 */
export function staffAway(member: Pick<Staff, 'id' | 'workingHours'>, timeOff: Pick<StaffTimeOff, 'staffId' | 'date'>[], date: string): Away {
    if (timeOff.some((t) => t.staffId === member.id && t.date === date)) return 'izinli';
    if (!member.workingHours?.length) return null;
    const own = ownHours(member, date);
    return !own || own.isOff ? 'bugün çalışmıyor' : null;
}

function ownHours(member: Pick<Staff, 'workingHours'>, date: string) {
    const day = new Date(`${date}T12:00:00`).getDay();
    return member.workingHours?.find((w) => w.day === day);
}

/** O dakikada uzmanın mesaisi var mı? Kendi saati tanımlı değilse salonunki geçerli → true. */
export function staffOnShift(member: Pick<Staff, 'workingHours'>, date: string, minute: number): boolean {
    if (!member.workingHours?.length) return true;
    const own = ownHours(member, date);
    return Boolean(own && !own.isOff && minute >= toMin(own.start) && minute < toMin(own.end));
}

export type WaitAdvice =
    | { kind: 'staff'; staffName: string; endTime: string; over: number }
    | { kind: 'cabin'; cabin: string; endTime: string; over: number }
    | { kind: 'move'; from: string; to: string }
    | { kind: 'ready'; cabin?: string };

/**
 * Uzun bekleyen müşteri için doğru öneri. Panel "Ünite 4'e alalım mı?" diyordu;
 * o ünite 2 dk sonra doluyordu ve asıl engel meşgul uzmandı. Sıra: uzmanı
 * meşgulse oda değiştirmek işe yaramaz → odası doluysa, işlem süresince boş
 * KALACAK oda → ikisi de boşsa içeri al.
 */
export function waitAdvice(r: Reservation, todayAll: Reservation[], cabins: { id: string; name: string; status: string; capacity?: number }[], now: Date, solo = false): WaitAdvice {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const over = (o: Reservation) => Math.max(0, nowMin - toMin(o.endTime));
    const running = todayAll.filter((o) => o.id !== r.id && phaseOf(o) === 'active');
    const withStaff = running.find((o) => solo || (r.staffId && o.staffId === r.staffId));
    if (withStaff) return { kind: 'staff', staffName: r.staffName || '', endTime: withStaff.endTime, over: over(withStaff) };

    const own = cabins.find((c) => c.id === r.resourceId);
    const inOwn = own && running.find((o) => o.resourceId === own.id);
    if (!own || !inOwn) return { kind: 'ready', cabin: own?.name };

    const until = nowMin + Math.max(15, toMin(r.endTime) - toMin(r.startTime));
    const alt = cabins.find((c) => c.id !== own.id && c.status === 'free'
        && holders(todayAll, 'resourceId', c.id, nowMin, until).length < Math.max(1, c.capacity ?? 1));
    if (alt) return { kind: 'move', from: own.name, to: alt.name };
    return { kind: 'cabin', cabin: own.name, endTime: inOwn.endTime, over: over(inOwn) };
}

/**
 * Yenileme teklifi bekleyen biten paketler. Paketler sayfasıyla aynı kural:
 * teklif gönderildiyse ya da müşteri sonradan yeni paket aldıysa düşer.
 */
export function renewalDue<P extends { customerId: string; status: string; sessionCount: number; sessionsDone: number; createdAt: string; renewalOfferedAt?: string }>(packages: P[]): P[] {
    return packages.filter((p) => p.status !== 'cancelled' && p.sessionCount > 1 && p.sessionsDone >= p.sessionCount
        && !p.renewalOfferedAt
        && !packages.some((o) => o.customerId === p.customerId && o.status !== 'cancelled' && o.createdAt > p.createdAt));
}

export interface LateNext {
    /** Bekleyecek müşteri — henüz salona gelmedi, haber verilebilir */
    r: Reservation;
    staffName: string;
    /** Tahmini bekleme (5'e yuvarlı); işlem uzayıp da kestirilemiyorsa null */
    wait: number | null;
    /** İçerideki işlem planlanan bitişini kaç dk aştı */
    over: number;
}

/** Bundan azı için kimse rahatsız edilmez; bekleme uyarısıyla aynı eşik. */
const LATE_MIN = 10;

/**
 * Gecikme zinciri: içeride işi uzayan ya da geç başlayan uzmanın SIRADAKİ
 * müşterisi. Araya salonda bekleyenler girer; onlar bitmeden sıradaki alınamaz.
 * Yalnız işlemde müşterisi olan uzmana bakılır — "Başlat" unutulduysa boş yere
 * müşteriye yazdırmayalım.
 */
export function lateChain(todayAll: Reservation[], now: Date): LateNext[] {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const live = todayAll.filter((r) => r.status !== 'cancelled');
    const length = (r: Reservation) => Math.max(5, toMin(r.endTime) - toMin(r.startTime));
    const clock = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };
    // Art arda iki işlemi olan müşteri zaten salonda: ona "gecikeceğiz" yazılmaz
    const here = new Set(live.filter((r) => ['arrived', 'active'].includes(phaseOf(r))).map((r) => r.customerId).filter(Boolean));

    const out: LateNext[] = [];
    for (const id of new Set(live.map((r) => r.staffId).filter(Boolean))) {
        const mine = live.filter((r) => r.staffId === id).sort((a, b) => a.startTime.localeCompare(b.startTime));
        const active = mine.filter((r) => phaseOf(r) === 'active');
        if (active.length === 0) continue;
        let free = Math.max(nowMin, ...active.map((r) => Math.max(toMin(r.endTime), r.arrivedAt ? clock(r.arrivedAt) + length(r) : 0)));
        const over = Math.max(0, nowMin - Math.max(...active.map((r) => toMin(r.endTime))));

        for (const r of mine) {
            const phase = phaseOf(r);
            const planned = toMin(r.startTime);
            // Saati geçip de gelmeyen kendi gecikmiştir; "gelemem" diyen gelmeyecek
            if (phase !== 'arrived' && (phase !== 'wait' || planned <= nowMin || r.customerConfirm === 'no')) continue;
            const start = Math.max(free, planned);
            if (phase === 'arrived' || here.has(r.customerId)) { free = start + length(r); continue; }
            const wait = start - planned;
            if (wait >= LATE_MIN) out.push({ r, staffName: r.staffName || '', wait: Math.round(wait / 5) * 5, over });
            else if (over >= LATE_MIN && planned - nowMin <= LATE_MIN) out.push({ r, staffName: r.staffName || '', wait: null, over });
            break;
        }
    }
    return out.sort((a, b) => a.r.startTime.localeCompare(b.r.startTime));
}

/** Saatin yönelme eki: "15:20'ye", "16:00'ya", "15:00'e". Kural `saatte` ile aynı. */
export function saate(hm: string): string {
    const [h, m] = hm.split(':').map(Number);
    const n = m || h;
    const ones = ['', "'e", "'ye", "'e", "'e", "'e", "'ya", "'ye", "'e", "'a"];
    const tens: Record<number, string> = { 0: "'a", 10: "'a", 20: "'ye", 30: "'a", 40: "'a", 50: "'ye" };
    return `${hm}${n % 10 ? ones[n % 10] : tens[n] ?? "'e"}`;
}

export type StaffUntil =
    /** busy: müşterisi var · plan: elinde kimse yok ama saati tutulmuş · free: randevu verilebilir. until null → gün sonu */
    | { state: 'busy' | 'plan' | 'free'; until: string | null }
    /** İşlem süresini aştı, ne zaman biteceği bilinmiyor */
    | { state: 'over'; mins: number };

/** Bundan kısa aralık "boş" sayılmaz: oraya seans sığmaz. */
const GAP_FREE = 15;

/**
 * Uzman ne zamana kadar dolu ya da boş? Telefondaki müşteriye saat verebilmek
 * için: art arda randevular tek blok sayılır, geç başlayan işlem ileri kayar.
 * Yer tutma kuralı veritabanıyla aynı (`holders`): gelmeyen ve erken biten de
 * saatini tutar — "boş" deyip kaydı reddettirmeyelim.
 * Mesai dışındaysa null: söylenecek saat yok.
 */
export function staffUntil(todayAll: Reservation[], staffId: string, now: Date, open: string, close: string): StaffUntil | null {
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const closeMin = toMin(close);
    const clock = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };
    const length = (r: Reservation) => Math.max(5, toMin(r.endTime) - toMin(r.startTime));
    const mine = todayAll.filter((r) => r.status !== 'cancelled' && r.staffId === staffId)
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
    const active = mine.filter((r) => phaseOf(r) === 'active');
    if (active.length === 0 && (nowMin < toMin(open) || nowMin >= closeMin)) return null;

    let free = Math.max(nowMin, ...active.map((r) => Math.max(toMin(r.endTime), r.arrivedAt ? clock(r.arrivedAt) + length(r) : 0)));
    let next: number | null = null;
    for (const r of mine) {
        if (phaseOf(r) === 'active') continue;
        const start = toMin(r.startTime);
        // Henüz alınmamış müşteri öndeki iş uzarsa kayar; ötekinin saati sabittir
        const moves = phaseOf(r) === 'arrived' || (phaseOf(r) === 'wait' && start > nowMin);
        if (!moves && toMin(r.endTime) <= free) continue;
        if (start - free >= GAP_FREE) { next = start; break; }
        free = moves ? Math.max(free, start) + length(r) : Math.max(free, toMin(r.endTime));
    }

    const text = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    if (free > nowMin) {
        const until = Math.ceil(free / 5) * 5;
        return { state: active.length ? 'busy' : 'plan', until: closeMin - until < GAP_FREE ? null : text(until) };
    }
    if (active.length) return { state: 'over', mins: nowMin - Math.max(...active.map((r) => toMin(r.endTime))) };
    return { state: 'free', until: next === null ? null : text(next) };
}
