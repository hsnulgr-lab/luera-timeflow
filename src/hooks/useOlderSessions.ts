import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { isoAt } from '@/lib/paketKarti';
import { mapDbReservation } from '@/hooks/useReservations';
import type { Reservation } from '@/types';

/**
 * 90 günden eski seanslar. Ana liste onları taşımaz (useReservations); açılan
 * bilette müşterinin geçmişi, isim aramasında da eski seansları eksik kalmasın.
 * Her müşteri bir kez okunur.
 */
export function useOlderSessions(orgId: string | null | undefined, customerIds: string[], today: string) {
    const [found, setFound] = useState<Map<string, Reservation[]>>(() => new Map());
    const asked = useRef(new Set<string>());
    const wanted = customerIds.join();
    useEffect(() => {
        const ids = wanted.split(',').filter((id) => id && !asked.current.has(id));
        if (!orgId || !ids.length) return;
        ids.forEach((id) => asked.current.add(id));
        void supabase.from('reservations').select('*, staff(name, color)')
            .eq('organization_id', orgId).in('customer_id', ids).lte('date', isoAt(-89, today))
            .order('date', { ascending: false }).limit(300)
            .then(({ data, error }) => {
                if (error) {
                    console.error('Eski seanslar okunamadı:', error);
                    ids.forEach((id) => asked.current.delete(id));
                    return;
                }
                const rows = (data ?? []).map(mapDbReservation);
                setFound((was) => {
                    const next = new Map(was);
                    for (const id of ids) next.set(id, rows.filter((r) => r.customerId === id));
                    return next;
                });
            });
    }, [orgId, wanted, today]);
    /** Yazılan ya da silinen eski seansı burada da günceller. */
    const patch = useCallback((id: string, row: Reservation | null) => setFound((was) => {
        const key = [...was].find(([, l]) => l.some((r) => r.id === id))?.[0];
        if (!key) return was;
        const next = new Map(was);
        next.set(key, was.get(key)!.flatMap((r) => (r.id !== id ? [r] : row ? [row] : [])));
        return next;
    }), []);
    return { found, patch };
}
