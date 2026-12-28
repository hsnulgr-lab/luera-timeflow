import type { Reservation } from '@/types';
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
