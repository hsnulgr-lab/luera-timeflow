import { useState, useEffect, useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { readCache, writeCache } from '@/lib/swrCache';
import { useOnReconnect } from '@/lib/baglantiUyarisi';
import { onOrgRing } from '@/lib/orgZili';
import { mapPaymentRow as mapRow, type PaymentDbRow } from '@/lib/odemeSatiri';
import { mergePayments, readPaymentsOfReservations, readRecentPayments, replaceBills } from '@/lib/odemeOkuma';
import type { Payment, PaymentMethod, PaymentType } from '@/types';

function missingOptionalPaymentColumn(error: { code?: string; message?: string; details?: string } | null): 'created_by' | 'installment_id' | null {
    if (!error) return null;
    const message = String(error.message || error.details || '').toLowerCase();
    if (error.code !== 'PGRST204' && error.code !== '42703') return null;
    if (message.includes('created_by')) return 'created_by';
    if (message.includes('installment_id')) return 'installment_id';
    return null;
}

export interface NewPayment {
    amount: number;
    method?: PaymentMethod;
    type?: PaymentType;
    description?: string;
    customerId?: string;
    reservationId?: string;
    productId?: string;
    staffId?: string;
    treatmentPlanId?: string;
    installmentId?: string;
    paidAt?: string;
}

interface UsePaymentsOptions {
    // Tedavi planı ekranı org genelindeki son-N kasa listesini değil, açık
    // planların eksiksiz ödeme geçmişini ister.
    treatmentPlanIds?: string[];
    // Kasa: açık hesapların randevuları. Kaporası listenin okunan aralığından
    // eski olan hesap "hiç ödenmemiş" görünmesin diye ödemeleri ayrıca okunur.
    reservationIds?: string[];
}

function paymentErrorMessage(error: { message?: string; details?: string } | null): string {
    const message = `${error?.message || ''} ${error?.details || ''}`.toLowerCase();
    if (message.includes('plan_payment_exceeds_balance')) return 'Ödeme planın kalan bakiyesini aşıyor';
    if (message.includes('installment_payment_exceeds_balance')) return 'Ödeme taksidin kalan tutarını aşıyor';
    if (message.includes('plan_payment_requires_installment')) return 'Bu plan için ödeme ilgili taksit üzerinden alınmalı';
    if (message.includes('payment_scope_mismatch')) return 'Hasta, randevu ve plan bilgileri birbiriyle uyuşmuyor';
    return 'Tahsilat kaydedilemedi';
}

/**
 * Kasa / tahsilat kayıtları (F3.3). Organizasyon genelinde bir kez çekilir.
 * Randevuya "ödendi" demek bir payment satırı oluşturur; ürün satışı da öyle.
 * LTV ve gelir raporları bu satırlardan türetilir.
 */
export function usePayments(options: UsePaymentsOptions = {}) {
    const { user, orgId } = useAuth();
    const [payments, setPayments] = useState<Payment[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const planScoped = options.treatmentPlanIds !== undefined;
    const planKey = useMemo(
        () => [...new Set(options.treatmentPlanIds || [])].filter(Boolean).sort().join(','),
        [options.treatmentPlanIds],
    );
    const planIdSet = useMemo(() => new Set(planKey ? planKey.split(',') : []), [planKey]);
    /** Liste bu andan sonrası için eksiksizdir; null = hiç ödeme eksik değil. */
    const [coveredFrom, setCoveredFrom] = useState<string | null>(null);
    const [reads, setReads] = useState(0);
    const billKey = useMemo(() => [...new Set(options.reservationIds || [])].sort().join(','), [options.reservationIds]);

    const fetchPayments = useCallback(async (resolvedOrgId: string, quiet = false) => {
        if (planScoped && !planKey) {
            setPayments([]);
            setIsLoading(false);
            return;
        }
        if (planScoped) {
            if (!quiet) setIsLoading(true);
            const { data, error } = await supabase.from('payments').select('*')
                .eq('organization_id', resolvedOrgId)
                .in('treatment_plan_id', planKey.split(','))
                .order('paid_at', { ascending: false });
            if (error) console.error(error); else setPayments((data || []).map(mapRow));
            setIsLoading(false);
            return;
        }
        // SWR: önce son bilinen veri anında gösterilir — "boş kasa" flaşı olmaz
        const cached = quiet ? undefined : readCache<Payment[]>(`payments:${resolvedOrgId}`);
        if (cached) { setPayments(cached); setIsLoading(false); } else if (!quiet) setIsLoading(true);
        const read = await readRecentPayments(resolvedOrgId);
        if (read) {
            // Aralıktan eski kaporalar yerinde kalır, hemen ardından yeniden okunur.
            const since = read.coveredFrom ? Date.parse(read.coveredFrom) : null;
            setPayments((prev) => since === null ? read.payments : mergePayments(prev.filter((p) => Date.parse(p.paidAt) < since), read.payments));
            setCoveredFrom(read.coveredFrom);
            setReads((n) => n + 1);
            writeCache(`payments:${resolvedOrgId}`, read.payments.slice(0, 1000));
        }
        setIsLoading(false);
    }, [planKey, planScoped]);

    // Okunan aralıktan eski kaporalar. Küçük salonda (her şey okunmuş) hiç çalışmaz.
    useEffect(() => {
        if (!orgId || !coveredFrom || !billKey) return;
        let live = true;
        const ids = billKey.split(',');
        void readPaymentsOfReservations(orgId, ids).then((rows) => {
            if (live && rows) setPayments((prev) => replaceBills(prev, ids, rows));
        });
        return () => { live = false; };
    }, [billKey, coveredFrom, orgId, reads]);

    useEffect(() => {
        if (!user || !orgId) return;
        const fetchTimer = window.setTimeout(() => { void fetchPayments(orgId); }, 0);

        // Zil her ödeme değişikliğinde çalar; satır haberi gelmeyen zil, geri alınmış
        // (artık okunamayan) bir ödemedir: liste yeniden okunur (bkz. orgZili).
        let rings: number[] = [], rows: number[] = [], ringTimer = 0;
        const settle = () => {
            const since = Date.now() - 5000;
            rings = rings.filter((at) => at > since); rows = rows.filter((at) => at > since);
            if (rings.length > rows.length) void fetchPayments(orgId, true);
            rings = [];
        };
        const stopRing = onOrgRing(orgId, (table) => {
            if (table !== 'payments') return;
            rings.push(Date.now());
            window.clearTimeout(ringTimer);
            ringTimer = window.setTimeout(settle, 1500);
        });

        // Canlı güncelleme — kasa/tahsilat tüm cihazlarda anında senkron olsun.
        // 036_payments_realtime.sql ile publication + REPLICA IDENTITY FULL ayarlandı;
        // event geldiğinde tüm tabloyu yeniden çekmek yerine satırı doğrudan merge ediyoruz.
        const ch = supabase
            // Kanal adı benzersiz olmalı: aynı topic'e ikinci abonelik sessizce
            // başarısız olur (birden çok ekran usePayments kullanıyor)
            .channel(`payments:${orgId}:${Math.random().toString(36).slice(2)}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'payments', filter: `organization_id=eq.${orgId}` },
                (payload) => {
                    rows.push(Date.now());
                    if (payload.eventType === 'DELETE') {
                        const oldId = (payload.old as { id?: string } | null)?.id;
                        if (oldId) setPayments(prev => prev.filter(p => p.id !== oldId));
                        return;
                    }
                    const row = mapRow(payload.new as PaymentDbRow);
                    if (planScoped && (!row.treatmentPlanId || !planIdSet.has(row.treatmentPlanId))) {
                        setPayments(prev => prev.filter(payment => payment.id !== row.id));
                        return;
                    }
                    setPayments(prev => mergePayments(prev, [row]));
                })
            .subscribe();

        return () => {
            window.clearTimeout(fetchTimer);
            window.clearTimeout(ringTimer);
            stopRing();
            supabase.removeChannel(ch);
        };
    }, [user, orgId, fetchPayments, planIdSet, planScoped]);

    // Kopukken kanal haber kaçırmış olabilir: bağlantı dönünce yeniden okunur.
    useOnReconnect(() => { if (user && orgId) void fetchPayments(orgId, true); });

    const addPayment = useCallback(async (p: NewPayment): Promise<Payment | null> => {
        if (!orgId) { toast.error('Organizasyon bilgisi alınamadı'); return null; }
        const basePayload = {
            organization_id: orgId,
            customer_id: p.customerId ?? null,
            reservation_id: p.reservationId ?? null,
            product_id: p.productId ?? null,
            staff_id: p.staffId ?? null,
            treatment_plan_id: p.treatmentPlanId ?? null,
            type: p.type ?? 'service',
            description: p.description ?? null,
            amount: p.amount,
            method: p.method ?? 'cash',
            // Saat sunucudan gelir: kasa bilgisayarının saati yanlışsa ödeme başka güne yazılıyordu.
            ...(p.paidAt ? { paid_at: p.paidAt } : {}),
        };
        const payload: Record<string, unknown> = {
            ...basePayload,
            created_by: user?.id || null,
            ...(p.installmentId ? { installment_id: p.installmentId } : {}),
        };
        let result = await supabase.from('payments').insert(payload).select().single();

        // 057/059 henüz uygulanmamış ortamlarda ödeme akışını kırma. Eksik
        // opsiyonel kolonu tek tek çıkar; uygulanmış olan diğer bağı koru.
        for (let attempt = 0; result.error && attempt < 2; attempt += 1) {
            const missing = missingOptionalPaymentColumn(result.error);
            if (!missing || !(missing in payload)) break;
            delete payload[missing];
            result = await supabase.from('payments').insert(payload).select().single();
        }
        const { data, error } = result;
        if (error) { toast.error(paymentErrorMessage(error)); console.error(error); return null; }
        const row = mapRow(data);
        if (!planScoped || (row.treatmentPlanId && planIdSet.has(row.treatmentPlanId))) {
            // Realtime insert cevabından önce geldiyse aynı satırı iki kez ekleme.
            setPayments(prev => mergePayments(prev, [row]));
        }
        return row;
    }, [orgId, user?.id, planIdSet, planScoped]);

    const removePayment = useCallback(async (id: string): Promise<boolean> => {
        const { error } = await supabase.from('payments').delete().eq('id', id);
        if (error) { toast.error('Tahsilat silinemedi'); return false; }
        setPayments(prev => prev.filter(p => p.id !== id));
        return true;
    }, []);

    // Birleşik adisyonlarda tek tahsilat grubun ilk randevusuna yazılır. Eski
    // sürümlerde grubun başka satırlarına yazılmış kayıtlar da bulunabileceği
    // için geri alma işlemi bütün grup kimliklerini tek DELETE ile temizler.
    // Tedavi planı/taksit tahsilatlarına kesinlikle dokunmaz.
    const removeByReservations = useCallback(async (reservationIds: string[], allowEmpty = false): Promise<boolean> => {
        const uniqueIds = [...new Set(reservationIds.filter(Boolean))];
        if (uniqueIds.length === 0) return false;

        const { data, error } = await supabase
            .from('payments')
            .delete()
            .in('reservation_id', uniqueIds)
            .is('treatment_plan_id', null)
            .select('id');
        if (error) { toast.error('Tahsilat geri alınamadı'); return false; }
        if (!data || data.length === 0) {
            // Ücretsiz tamamlanmış birleşik adisyon da aynı sunucu sorgusundan
            // geçer; gerçekten kayıt olmadığı doğrulandıktan sonra statüsü açılır.
            if (allowEmpty) return true;
            toast.error('Geri alınacak tahsilat bulunamadı');
            return false;
        }
        const reservationIdSet = new Set(uniqueIds);
        setPayments(prev => prev.filter(p => !p.reservationId || !reservationIdSet.has(p.reservationId) || !!p.treatmentPlanId));
        return true;
    }, []);

    const removeByReservation = useCallback(
        (reservationId: string, allowEmpty = false) => removeByReservations([reservationId], allowEmpty),
        [removeByReservations],
    );

    const totalForCustomer = useCallback(
        (customerId: string) => payments.filter(p => p.customerId === customerId).reduce((s, p) => s + p.amount, 0),
        [payments],
    );

    // Gelir özeti — bugün / bu hafta (son 7 gün) / bu ay (içinde bulunulan ay)
    const stats = useMemo(() => {
        const now = new Date();
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const sevenDaysAgo = startOfDay - 6 * 24 * 60 * 60 * 1000;
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

        let today = 0, week = 0, month = 0, total = 0;
        const byMethod: Record<PaymentMethod, number> = { cash: 0, card: 0, transfer: 0, other: 0 };
        for (const p of payments) {
            const t = new Date(p.paidAt).getTime();
            total += p.amount;
            byMethod[p.method] = (byMethod[p.method] || 0) + p.amount;
            if (t >= startOfDay) today += p.amount;
            if (t >= sevenDaysAgo) week += p.amount;
            if (t >= startOfMonth) month += p.amount;
        }
        return { today, week, month, total, byMethod };
    }, [payments]);

    const refetch = useCallback(() => { if (orgId) return fetchPayments(orgId, true); }, [orgId, fetchPayments]);

    /** Kasa kapısının yazdığı satırlar (162). */
    const applyPayments = useCallback((rows: Payment[]) => setPayments((prev) => mergePayments(prev, rows)), []);

    /** Verilen randevuların ödemelerini sunucudan tazeler (tarih sınırı yok). */
    const refreshFor = useCallback(async (reservationIds: string[]): Promise<void> => {
        if (!orgId || reservationIds.length === 0) return;
        const rows = await readPaymentsOfReservations(orgId, reservationIds);
        if (!rows) return;
        setPayments((prev) => replaceBills(prev, reservationIds, rows));
    }, [orgId]);

    return { payments, isLoading, coveredFrom, applyPayments, refreshFor, addPayment, removePayment, removeByReservation, removeByReservations, totalForCustomer, stats, refetch };
}
