import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { readPlanPayments, type PlanPaid } from '@/lib/paketOdemeleri';
import {
    buildCard, dayOff, keptRows, looseSessions, recordsOf,
    type CardPlan, type CardRecord, type LedgerRow, type PackageCard, type PaymentRow,
} from '@/lib/paketKarti';
import { mapDbReservation } from '@/hooks/useReservations';
import type { Customer, Reservation } from '@/types';

// ── Paketler sayfasının verisi ──────────────────────────────────────────────
// Kartlar ekrandaki randevulardan (son 90 gün + ileri) kurulur; açılan kartın
// bütün geçmişi, ödemeleri ve hak defteri ayrıca okunur. Hesap paketKarti.ts'te.

interface Input {
    orgId: string | null | undefined;
    packages: CardPlan[];
    /** Hak sunucuda işlenirken gösterilecek kullanılan sayısı */
    held: Record<string, number>;
    plansLoading: boolean;
    rows: Reservation[];
    rowsLoading: boolean;
    customerById: Map<string, Customer>;
    isArchived: (id: string) => boolean;
    placeOf: (id?: string) => string;
    solo: boolean;
    today: string;
    now: Date;
    openId: string | null;
}
interface Details { id: string; rows: Reservation[]; payments: PaymentRow[]; ledger: LedgerRow[]; seen: number | null }

const linkOf = (r: Reservation) => String(r.customFields?.paket_plan_id ?? '');

export function usePackageCards({ orgId, packages, held, plansLoading, rows, rowsLoading, customerById, isArchived, placeOf, solo, today, now, openId }: Input) {
    const [paid, setPaid] = useState<Map<string, PlanPaid> | null>(null);
    const [failed, setFailed] = useState(false);
    const [details, setDetails] = useState<Details | null>(null);
    const [version, setVersion] = useState(0);

    const plans = useMemo(() => (Object.keys(held).length ? packages.map((p) => (held[p.id] === undefined ? p : { ...p, sessionsDone: held[p.id] })) : packages), [packages, held]);

    const take = useCallback((map: Map<string, PlanPaid> | null) => {
        setFailed(!map);
        if (map) setPaid(map);   // okunamazsa ekrandaki son sayı kalır
    }, []);
    const loadPaid = useCallback(async () => { if (orgId) take(await readPlanPayments(orgId)); }, [orgId, take]);
    useEffect(() => {
        if (!orgId) return;
        let live = true;
        void readPlanPayments(orgId).then((map) => { if (live) take(map); });
        return () => { live = false; };
    }, [orgId, packages, take]);

    const linked = useMemo(() => {
        const m = new Map<string, Reservation[]>();
        for (const r of rows) {
            const id = linkOf(r);
            if (id) (m.get(id) ?? m.set(id, []).get(id)!).push(r);
        }
        return m;
    }, [rows]);
    const visits = useMemo(() => {
        const m = new Map<string, { seen: number | null; coming: boolean }>();
        for (const r of rows) {
            if (!r.customerId || r.status === 'cancelled' || r.noShowAt) continue;
            const v = m.get(r.customerId) ?? m.set(r.customerId, { seen: null, coming: false }).get(r.customerId)!;
            if (r.status === 'completed') v.seen = Math.max(v.seen ?? -9999, Math.min(0, dayOff(r.date, today)));
            else if (r.date >= today) v.coming = true;
        }
        return m;
    }, [rows, today]);
    const loose = useMemo(() => looseSessions(plans, rows, today), [plans, rows, today]);

    const build = useCallback((plan: CardPlan, list: Reservation[], full: boolean, seen: number | null) => {
        const v = visits.get(plan.customerId);
        return buildCard({
            plan, today, now, linked: list, customer: customerById.get(plan.customerId), closed: isArchived(plan.customerId),
            paid: paid?.get(plan.id)?.total ?? 0, loose: loose.get(plan.id), seen: seen ?? v?.seen ?? null, coming: v?.coming ?? false,
            placeOf: (r) => placeOf(r.resourceId), solo, full,
        });
    }, [visits, today, now, customerById, isArchived, paid, loose, placeOf, solo]);

    // Ödemeler okunmadan kart çizilmez: ödenmiş paket bir an borçlu görünürdü
    const ready = !(plansLoading && !packages.length) && !(rowsLoading && !rows.length) && !!paid;
    const cards = useMemo(() => (ready ? plans.map((p) => build(p, linked.get(p.id) ?? [], false, null)) : []), [ready, plans, linked, build]);

    // ── Açık kart ────────────────────────────────────────────────────────────
    const plan = openId ? plans.find((p) => p.id === openId) : undefined;
    const customerId = plan?.customerId;
    useEffect(() => {
        if (!orgId || !openId || !customerId) return;
        let live = true;
        const list = (key: string) => supabase.from('reservations').select('*, staff(name, color)')
            .eq('organization_id', orgId).eq(`custom_fields->>${key}`, openId).order('date', { ascending: false }).limit(200);
        void Promise.all([
            list('paket_plan_id'),
            list('paket_gelmedi'),
            supabase.from('payments').select('amount, paid_at, method, description').eq('organization_id', orgId).eq('treatment_plan_id', openId),
            supabase.from('package_rights_ledger').select('kind, field, prev_value, new_value, reason, created_at').eq('plan_id', openId),
            supabase.from('reservations').select('date').eq('organization_id', orgId).eq('customer_id', customerId).eq('status', 'completed')
                .lte('date', today).order('date', { ascending: false }).limit(1),
        ]).then(([a, b, pay, led, last]) => {
            if (!live) return;
            const error = a.error ?? b.error ?? pay.error ?? led.error ?? last.error;
            if (error) console.error('Paket geçmişi eksik okundu:', error);
            setDetails({
                id: openId,
                rows: [...(a.data ?? []), ...(b.data ?? [])].map(mapDbReservation),
                payments: (pay.data ?? []).map((x) => ({ amount: Number(x.amount), at: String(x.paid_at), method: String(x.method ?? ''), description: x.description ?? undefined })),
                ledger: (led.data ?? []).map((x) => ({ kind: String(x.kind), field: String(x.field), prev: Number(x.prev_value), next: Number(x.new_value), reason: String(x.reason ?? ''), at: String(x.created_at) })),
                seen: last.data?.[0] ? dayOff(String(last.data[0].date), today) : null,
            });
        });
        return () => { live = false; };
    }, [orgId, openId, customerId, today, packages, version]);

    const mine = details && details.id === openId ? details : null;
    const open = useMemo<{ card: PackageCard; records: CardRecord[] | null; rows: Reservation[] } | null>(() => {
        if (!ready || !plan) return null;
        if (!mine) return { card: build(plan, linked.get(plan.id) ?? [], false, null), records: null, rows: [] };
        // Ekrandaki randevu canlıdır; geçmişte okunan yalnız 90 günden eskileri tamamlar
        const all = new Map(mine.rows.map((r) => [r.id, r]));
        for (const r of rows) if (all.has(r.id) || linkOf(r) === plan.id || r.customFields?.paket_gelmedi === plan.id) all.set(r.id, r);
        const list = [...all.values()], card = build(plan, list.filter((r) => linkOf(r) === plan.id), true, mine.seen);
        return { card, records: recordsOf(card, mine.payments, mine.ledger, keptRows(plan.id, list, today), today), rows: list };
    }, [ready, plan, mine, rows, linked, build, today]);

    return { cards, open, loading: !ready && !failed, failed: !paid && failed, loadPaid, reload: useCallback(() => setVersion((n) => n + 1), []) };
}
