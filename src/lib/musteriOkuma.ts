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

/** 90 günden eski, bitmiş bütün seanslar. Ana liste onları taşımaz (useReservations); gelme düzeni bunsuz yanlış çıkar. */
export const readOldVisitRows = <T>(db: SupabaseClient, orgId: string, until: string): Read<T> =>
    readAllPages<T>((from, to) => db
        .from('reservations')
        .select('id, customer_id, customer_name, customer_phone, date, start_time, end_time, service, status, staff_id, custom_fields, adisyon_items, created_at')
        .eq('organization_id', orgId)
        .eq('status', 'completed')
        .not('customer_id', 'is', null)
        .lte('date', until)
        .order('date', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: T[] | null; error: unknown }>);

/** Müşterilere giden mesajlar. Randevu onayı gibi türler istenmez; gövde yalnız "özledik" ve "indirim"i ayırmak için. */
export const readSentRows = <T>(db: SupabaseClient, orgId: string, kinds: string[], since: string): Read<T> =>
    readAllPages<T>((from, to) => db
        .from('wa_message_log')
        .select('id, customer_id, phone, kind, body, created_at')
        .eq('organization_id', orgId)
        .eq('direction', 'out')
        .in('kind', kinds)
        .in('status', ['sent', 'queued'])
        .gte('created_at', since)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: T[] | null; error: unknown }>);

/** Müşterilerin WhatsApp'tan verdiği puanlar. */
export const readRatingRows = <T>(db: SupabaseClient, orgId: string): Read<T> =>
    readAllPages<T>((from, to) => db
        .from('wa_feedback')
        .select('id, customer_id, rating, comment, answered_at')
        .eq('organization_id', orgId)
        .eq('status', 'answered')
        .not('customer_id', 'is', null)
        .order('answered_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: T[] | null; error: unknown }>);
