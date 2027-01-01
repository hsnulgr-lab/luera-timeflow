import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Kasa'daki "hediye hak etti" haberi. Damgayı seans bitince veritabanı basar
 * (159); burada sayılmaz, yalnız o anki gerçek sayı okunur. Ekrandaki sayıya bir
 * eklemek, damgası zaten basılmış müşteriye hediyeyi bir ziyaret erken söylüyordu.
 */
export async function giftNews(db: Pick<SupabaseClient, 'from'>, customerIds: string[], need: number): Promise<string[]> {
    if (!customerIds.length || need < 1) return [];
    const { data, error } = await db.from('customers').select('name, loyalty_stamps').in('id', customerIds);
    // Haber tahsilatın yan etkisidir: okunamazsa susar, hesabı bozmaz.
    if (error) { console.error('Damga sayısı okunamadı:', error); return []; }
    return (data ?? [])
        .filter((c) => (c.loyalty_stamps ?? 0) >= need)
        .map((c) => `${c.name || 'Müşteri'} hediye hak etti · ${c.loyalty_stamps}/${need} damga`);
}
