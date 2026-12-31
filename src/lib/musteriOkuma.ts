import type { SupabaseClient } from '@supabase/supabase-js';
// Göreli + uzantılı import: node ile doğrudan test edilir, orada '@/' çözülmez.
import { readAllPages } from './sayfaliOku.ts';

// ── Müşteri listesinin okunması ─────────────────────────────────────────────
// Randevular eskiden müşteri kimlikleri tek tek adrese dizilerek soruluyordu.
// 200'ü geçen salonda adres uzadığı için sunucu sorguyu geri çeviriyor, "son
// ziyaret" ve "sıradaki randevu" boş kalıyordu. Artık işletmeye göre sorulur;
// iki okuma da sayfalı, çünkü sunucu bir istekte en çok 1000 satır verir.

type Read<T> = Promise<{ rows: T[]; error: unknown | null }>;

/** İşletmenin aktif ya da arşivdeki bütün müşterileri, en yeni kayıt önce. */
export const readCustomerRows = <T>(db: SupabaseClient, orgId: string, active: boolean): Read<T> =>
    readAllPages<T>((from, to) => db
        .from('customers')
        .select('*')
        .eq('organization_id', orgId)
        .eq('is_active', active)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: T[] | null; error: unknown }>);

/** İşletmenin müşteriye bağlı bütün randevuları: toplam, son ve sıradaki ziyaret bundan hesaplanır. */
export const readVisitRows = <T>(db: SupabaseClient, orgId: string): Read<T> =>
    readAllPages<T>((from, to) => db
        .from('reservations')
        .select('customer_id, date, start_time, status, service_ended_at')
        .eq('organization_id', orgId)
        .not('customer_id', 'is', null)
        .order('date', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: T[] | null; error: unknown }>);
