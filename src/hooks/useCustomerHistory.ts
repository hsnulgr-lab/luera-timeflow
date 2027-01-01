import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { loadFailed, useOnReconnect } from '@/lib/baglantiUyarisi';
import { mapDbReservation } from '@/hooks/useReservations';
import { readOldVisitRows, readRatingRows, readSentRows } from '@/lib/musteriOkuma';
import type { RatingRow, SentRow } from '@/lib/musteriKartligi';
import { LOG_KINDS, sentKind } from '@/lib/musteriMesaji';
import { readPlanPayments } from '@/lib/paketOdemeleri';
import { isoAt } from '@/lib/paketKarti';
import type { Reservation } from '@/types';

// ── Müşteriler sayfasının ayrıca okudukları ─────────────────────────────────
// 90 günden eski ziyaretler, paket ödemeleri, giden mesajlar ve puanlar. Hepsi
// işletmeye göre ve sayfalı okunur: müşteri sayısı arttıkça eksilmez.

interface History { older: Reservation[]; paid: Map<string, number> | null; sent: SentRow[]; ratings: RatingRow[]; slug: string; reviewUrl: string }
interface LogDbRow { customer_id: string | null; phone: string; kind: string; body: string | null; created_at: string }
interface RatingDbRow { id: string; customer_id: string; rating: number | null; comment: string | null; answered_at: string | null }

const SENT_DAYS = 180;
// Sayfaya geri gelince boş ekran görünmesin: son okunan hâl çizilir, arkada tazelenir
const kept = new Map<string, History>();

const readSent = async (orgId: string, today: string): Promise<SentRow[] | null> => {
    const { rows, error } = await readSentRows<LogDbRow>(supabase, orgId, LOG_KINDS, isoAt(-SENT_DAYS, today));
    if (error) { console.error('Mesaj kaydı okunamadı:', error); return null; }
    return rows.flatMap((r) => { const kind = sentKind(r.kind, r.body); return kind ? [{ customerId: r.customer_id, phone: r.phone, kind, at: r.created_at }] : []; });
};
const readPaid = async (orgId: string) => { const m = await readPlanPayments(orgId); return m && new Map([...m].map(([id, p]) => [id, p.total])); };

export function useCustomerHistory(orgId: string | null | undefined, today: string, plansKey: unknown) {
    const [data, setData] = useState<{ org: string; h: History } | null>(null);
    const [failed, setFailed] = useState(false);
    const shown = data && data.org === orgId ? data.h : orgId ? kept.get(orgId) ?? null : null;
    const live = useRef(orgId);
    useEffect(() => { live.current = orgId; return () => { live.current = null; }; }, [orgId]);
    /** Eski ziyaretler gelmeden öteki parçalar tek başına yazılmaz: sayfa o hâli tamam sanıp "henüz gelmedi" derdi. */
    const put = useCallback((org: string, part: Partial<History>) => {
        const was = kept.get(org);
        if (live.current !== org || (!was && !part.older)) return;
        const h = { older: [], paid: null, sent: [], ratings: [], slug: '', reviewUrl: '', ...was, ...part };
        kept.set(org, h);
        setData({ org, h });
    }, []);

    const load = useCallback(() => {
        if (!orgId) return;
        void Promise.all([
            readOldVisitRows<Record<string, unknown>>(supabase, orgId, isoAt(-89, today)), readPaid(orgId), readSent(orgId, today),
            readRatingRows<RatingDbRow>(supabase, orgId), supabase.from('organizations').select('slug, google_review_url').eq('id', orgId).maybeSingle(),
        ]).then(([old, paid, sent, ratings, org]) => {
            if (live.current !== orgId) return;
            // Eski ziyaretler okunmadan "gelmedi" demek yanlış olur: liste onları bekler
            setFailed(!!old.error);
            if (old.error) { loadFailed('Eski ziyaretler okunamadı', old.error); return; }
            if (ratings.error) console.error('Puanlar okunamadı:', ratings.error);
            put(orgId, {
                older: old.rows.map(mapDbReservation), ...(paid ? { paid } : {}), ...(sent ? { sent } : {}), slug: String(org.data?.slug ?? ''), reviewUrl: String(org.data?.google_review_url ?? '').trim(),
                ...(ratings.error ? {} : { ratings: ratings.rows.flatMap((r) => (r.rating && r.answered_at ? [{ id: String(r.id), customerId: r.customer_id, n: r.rating, comment: r.comment ?? '', at: r.answered_at }] : [])) }),
            });
        });
    }, [orgId, today, put]);
    useEffect(load, [load]);
    useOnReconnect(load);

    // Paket satılınca ya da hak değişince ödemeler de yeniden okunur
    const first = useRef(plansKey);
    useEffect(() => {
        if (!orgId || first.current === plansKey) return;
        first.current = plansKey;
        void readPaid(orgId).then((paid) => { if (paid) put(orgId, { paid }); });
    }, [orgId, plansKey, put]);

    const reloadSent = useCallback(async () => {
        if (!orgId) return;
        const sent = await readSent(orgId, today);
        if (sent) put(orgId, { sent });
    }, [orgId, today, put]);
    return { history: shown, failed: failed && !shown, retry: load, reloadSent };
}
