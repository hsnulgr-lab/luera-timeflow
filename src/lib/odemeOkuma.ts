import { supabase } from '@/lib/supabase';
import { readAllPages, SAYFA, AZAMI_SAYFA } from '@/lib/sayfaliOku';
import { mapPaymentRow, type PaymentDbRow } from '@/lib/odemeSatiri';
import type { Payment } from '@/types';

/*
 * Ödeme listesinin okunması. Sunucu bir istekte en çok 1000 satır verir;
 * `.limit(3000)` bu yüzden hiç işlemiyordu ve ayda 1000'den çok tahsilat yazan
 * salonda ay toplamı ve prim sessizce eksik çıkıyordu.
 */

/**
 * Yeni satırları listeye katar (aynı kimlik güncellenir), en yeni üstte.
 * Düzeltme (111) geldiyse yerine geçtiği kayıt listeden çıkar: eski satır
 * damgalandığı için silindiği haberi gelmez, para iki kez sayılırdı.
 */
export function mergePayments(list: Payment[], rows: Payment[]): Payment[] {
    const gone = new Set([...list, ...rows].map((p) => p.correctedFrom).filter(Boolean));
    const byId = new Map(list.map((p) => [p.id, p]));
    for (const row of rows) byId.set(row.id, row);
    return [...byId.values()].filter((p) => !gone.has(p.id)).sort((a, b) => Date.parse(b.paidAt) - Date.parse(a.paidAt));
}

/** Verilen hesapların ödemelerini sunucudan okunanlarla değiştirir: silinmiş olan da düşer. */
export function replaceBills(list: Payment[], reservationIds: string[], rows: Payment[]): Payment[] {
    const ids = new Set(reservationIds);
    return mergePayments(list.filter((p) => !p.reservationId || !ids.has(p.reservationId)), rows);
}

/** En az 31 gün ve içinde bulunulan ayın başı: bugün, hafta, ay ve 30 günlük primler tam çıkar. */
export function recentStart(now = new Date()): Date {
    const month = new Date(now.getFullYear(), now.getMonth(), 1);
    const days31 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 31);
    return month < days31 ? month : days31;
}

/**
 * En yeniden eskiye okur. Küçük salonda ilk sayfa bütün geçmiştir (tüm zamanlar
 * toplamı da doğru). Büyük salonda `recentStart` dolana kadar sürer.
 * `coveredFrom`: liste bu andan SONRASI için eksiksiz; null = hiçbir şey eksik değil.
 */
export async function readRecentPayments(orgId: string): Promise<{ payments: Payment[]; coveredFrom: string | null } | null> {
    const start = recentStart().getTime();
    const rows = new Map<string, PaymentDbRow>();
    for (let i = 0; i < AZAMI_SAYFA; i += 1) {
        const { data, error } = await supabase.from('payments').select('*').eq('organization_id', orgId)
            .order('paid_at', { ascending: false }).order('id', { ascending: false })
            .range(i * SAYFA, (i + 1) * SAYFA - 1);
        if (error) { console.error('Ödemeler okunamadı:', error); return null; }
        const page = (data ?? []) as PaymentDbRow[];
        for (const row of page) rows.set(row.id, row);   // arada ödeme yazılırsa satır iki sayfada görünür
        if (page.length < SAYFA) return { payments: [...rows.values()].map(mapPaymentRow), coveredFrom: null };
        const last = page[page.length - 1].paid_at;
        if (Date.parse(last) < start) return { payments: [...rows.values()].map(mapPaymentRow), coveredFrom: last };
    }
    const all = [...rows.values()].map(mapPaymentRow);
    return { payments: all, coveredFrom: all[all.length - 1]?.paidAt ?? null };
}

/** Bir zaman aralığının bütün ödemeleri. */
export async function readPaymentsBetween(orgId: string, from: string, to: string): Promise<Payment[] | null> {
    const { rows, error } = await readAllPages<PaymentDbRow>((a, b) => supabase.from('payments').select('*')
        .eq('organization_id', orgId).gte('paid_at', from).lte('paid_at', to)
        .order('paid_at', { ascending: false }).order('id', { ascending: false }).range(a, b));
    if (error) { console.error('Ödemeler okunamadı:', error); return null; }
    return rows.map(mapPaymentRow);
}

/** Verilen randevuların bütün ödemeleri, tarihine bakılmadan. */
export async function readPaymentsOfReservations(orgId: string, ids: string[]): Promise<Payment[] | null> {
    const out: Payment[] = [];
    for (let i = 0; i < ids.length; i += 100) {
        const { rows, error } = await readAllPages<PaymentDbRow>((a, b) => supabase.from('payments').select('*')
            .eq('organization_id', orgId).in('reservation_id', ids.slice(i, i + 100)).order('id').range(a, b));
        if (error) { console.error('Hesap ödemeleri okunamadı:', error); return null; }
        out.push(...rows.map(mapPaymentRow));
    }
    return out;
}
