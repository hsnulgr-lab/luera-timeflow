import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { mapDbReservation, reservationCutoff } from '@/hooks/useReservations';
import type { Reservation } from '@/types';

/** Bir kerede okunan en çok satır; fazlası sayı olarak söylenir. */
const LIMIT = 500;

/**
 * Kasa'nın eski borçları: bitmiş ama ödenmemiş, ana listenin 90 gününden önceki
 * seanslar. Ana liste onları okumadığı için borç kuyruktan sessizce düşüyordu.
 */
export function useEskiBorclar() {
    const { orgId } = useAuth();
    const [rows, setRows] = useState<Reservation[]>([]);
    const [more, setMore] = useState(false);

    const load = useCallback(async () => {
        if (!orgId) return;
        const old = () => supabase.from('reservations').select('*, staff(name, color)')
            .eq('organization_id', orgId).lt('date', reservationCutoff());
        const { data, error } = await old().eq('status', 'completed').or('is_paid.is.null,is_paid.eq.false')
            .order('date', { ascending: false }).order('id').limit(LIMIT);
        if (error) { console.error('Eski borçlar okunamadı:', error); return; }
        const found = new Map((data ?? []).map((r) => [r.id as string, r]));
        // Hesap bütün hizmetleriyle alınır: grubun ödenmiş ya da bitmemiş üyesi de gerekir.
        const groups = [...new Set((data ?? []).map((r) => r.group_id).filter(Boolean))] as string[];
        for (let i = 0; i < groups.length; i += 100) {
            const mates = await old().in('group_id', groups.slice(i, i + 100));
            if (mates.error) { console.error('Eski borçlar okunamadı:', mates.error); return; }
            for (const r of mates.data ?? []) found.set(r.id as string, r);
        }
        setRows([...found.values()].map(mapDbReservation));
        setMore((data ?? []).length === LIMIT);
    }, [orgId]);

    useEffect(() => {
        const timer = window.setTimeout(() => { void load(); }, 0);
        return () => window.clearTimeout(timer);
    }, [load]);

    /** Bu ekrandan yazılan satır. Kapanan hesap listeyi yeniden okumadan düşer. */
    const patch = useCallback((next: Reservation[]) => {
        const byId = new Map(next.map((r) => [r.id, r]));
        setRows((list) => list.some((r) => byId.has(r.id)) ? list.map((r) => byId.get(r.id) ?? r) : list);
    }, []);

    return { rows, more, reload: load, patch };
}
