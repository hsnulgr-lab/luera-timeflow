import { supabase } from '@/lib/supabase';
import { readAllPages } from '@/lib/sayfaliOku';

export interface PlanPaid { total: number; lastAt: string | null }

/**
 * İşletmenin pakete bağlı bütün ödemeleri: paket başına toplam ve son ödeme.
 * Sunucu bir istekte en çok 1000 satır verir; tek istekle okununca büyük
 * salonda ödenmiş paket borçlu görünüyordu. Hata olursa null: yarım toplamla
 * bakiye gösterilmez, ekrandaki son sayı kalır.
 */
export async function readPlanPayments(orgId: string): Promise<Map<string, PlanPaid> | null> {
    const { rows, error } = await readAllPages<{ treatment_plan_id: string; amount: number | string; paid_at: string }>(
        (from, to) => supabase.from('payments')
            .select('treatment_plan_id, amount, paid_at')
            .eq('organization_id', orgId)
            .not('treatment_plan_id', 'is', null)
            .order('id')
            .range(from, to),
    );
    if (error) { console.error('Paket ödemeleri okunamadı:', error); return null; }
    const map = new Map<string, PlanPaid>();
    for (const p of rows) {
        const prev = map.get(p.treatment_plan_id);
        map.set(p.treatment_plan_id, {
            total: (prev?.total ?? 0) + Number(p.amount),
            lastAt: !prev?.lastAt || p.paid_at > prev.lastAt ? p.paid_at : prev.lastAt,
        });
    }
    return map;
}
