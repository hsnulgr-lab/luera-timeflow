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
    return r.status === 'pending' && toMin(r.endTime) < now.getHours() * 60 + now.getMinutes();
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
