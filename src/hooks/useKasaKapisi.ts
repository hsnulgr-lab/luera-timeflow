import { useCallback } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useReservations } from '@/hooks/useReservations';
import type { usePayments } from '@/hooks/usePayments';
import { CASH_PROFILES, isCashVariant } from '@/lib/cashSectorProfiles';
import { billOf, discountAtPayment, paidOn, type Bill } from '@/lib/hesap';
import { collectThroughGate, type GateResult, type GateRow } from '@/lib/kasaKapisi';
import { kurus, productShares } from '@/lib/para';
import type { Payment, Reservation } from '@/types';

type PaymentsApi = Pick<ReturnType<typeof usePayments>, 'payments' | 'applyPayments' | 'refreshFor'>;

/**
 * Kasa dışındaki pencerelerin randevu tahsilatı (randevu penceresi, randevu
 * düzenleme, telefon görünümü). Kasa ile aynı hesabı okur, aynı kapıdan yazar.
 */
export function useKasaKapisi({ payments, applyPayments, refreshFor }: PaymentsApi) {
    const { orgId } = useAuth();
    const { settings, applyCollected, refreshReservations } = useReservations();
    const sector = settings.sector ?? '';
    const packagesEnabled = isCashVariant(sector) && CASH_PROFILES[sector].packagesEnabled;

    /** Hesabın tutarı, önceden alınan ve kalan. */
    const billFor = useCallback((members: Reservation[]): Bill & { paid: number; due: number } => {
        const bill = billOf(members, settings.services ?? [], packagesEnabled);
        const paid = paidOn(payments, members);
        return { ...bill, paid, due: kurus(Math.max(0, bill.net - paid)) };
    }, [packagesEnabled, payments, settings.services]);

    /**
     * Kalanı alıp hesabı kapatır. Satırların toplamı kasiyerin onayladığı son
     * tutardır; kalandan azsa aradaki fark indirimdir. Yazılamazsa nedenini
     * söyler, hesabı tazeler ve null döner.
     */
    const collect = useCallback(async (members: Reservation[], rows: GateRow[], options?: {
        /** Tek randevuya bakan pencere false verir (grubun öteki hizmetleri açık kalır). */
        wholeGroup?: boolean;
        allocate?: boolean;
    }): Promise<Payment[] | null> => {
        if (!orgId || members.length === 0) { toast.error('Oturum bilgisi alınamadı. Sayfayı yenileyin.'); return null; }
        const bill = billOf(members, settings.services ?? [], packagesEnabled);
        const paid = paidOn(payments, members);
        const taken = kurus(rows.reduce((sum, row) => sum + row.amount, 0));
        const total = kurus(paid + taken);
        const shares = productShares({ gross: bill.gross, products: bill.products, net: total }, paid, rows.map((row) => row.amount));
        const result: GateResult = await collectThroughGate({
            orgId, members, close: true, total, paid,
            wholeGroup: options?.wholeGroup,
            rows: rows.map((row, i) => ({ ...row, productAmount: shares[i] })),
            allocateFor: options?.allocate ? members[0].customerId || undefined : undefined,
            ...discountAtPayment(members[0], kurus(Math.max(0, bill.gross - total))),
        });
        if (result.status === 'ok') {
            applyPayments(result.payments);
            applyCollected(result.rows, members, true);
            return result.payments;
        }
        if (result.status !== 'error') {
            const ids = members.map((r) => r.id);
            await Promise.all([refreshReservations(ids), refreshFor(ids)]);
        }
        toast.error(result.message);
        return null;
    }, [applyCollected, applyPayments, orgId, packagesEnabled, payments, refreshFor, refreshReservations, settings.services]);

    return { billFor, collect, packagesEnabled };
}
