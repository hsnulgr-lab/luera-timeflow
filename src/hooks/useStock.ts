import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { isNetworkError } from '@/lib/baglantiKurallari';
import { loadFailed, useOnReconnect } from '@/lib/baglantiUyarisi';
import { readCache, writeCache } from '@/lib/swrCache';
import { readAllPages } from '@/lib/sayfaliOku';
import { isoAt } from '@/lib/paketKarti';
import { LOOKBACK, type DayKind, type DayTotal, type StockLevels } from '@/lib/stokRafi';
import { todayISO } from '@/utils/date';
import type { StockMovement, StockMovementType } from '@/types';

interface MovementRow {
    id: string; organization_id: string; product_id: string; type: StockMovementType; delta: number;
    note: string | null; reservation_id: string | null; payment_id: string | null; created_at: string; happened_at?: string | null;
}

function mapRow(row: MovementRow): StockMovement {
    return {
        id: row.id,
        organizationId: row.organization_id,
        productId: row.product_id,
        type: row.type,
        delta: Number(row.delta),
        note: row.note || undefined,
        reservationId: row.reservation_id || undefined,
        paymentId: row.payment_id || undefined,
        createdAt: row.created_at,
        happenedAt: row.happened_at || undefined,
    };
}

/** Stok tablosu ya da 158'in hesapları veritabanında yok. */
function isMissing(error: { code?: string } | null): boolean {
    return ['42P01', 'PGRST205', '42883', 'PGRST202'].includes(error?.code ?? '');
}

/** Elle yazılan hareket. Satış buradan yazılmaz: Kasa'dan kendiliğinden düşer. */
export interface MovementInput {
    /** Ekranın verdiği numara: aynı kayıt iki kez gönderilirse bir kez yazılır. */
    id: string;
    productId: string;
    type: Exclude<StockMovementType, 'sale' | 'count'>;
    delta: number;          // giriş +, çıkış −
}

type StockError = { code?: string; message?: string };
interface Reading { levels: StockLevels; days: DayTotal[]; failures: string[]; error: StockError | null }

/** Ürün başına elde kalan, son haftaların günlük toplamları ve düşülemeyen seanslar. */
async function readStock(org: string): Promise<Reading> {
    const [stock, daily, failed] = await Promise.all([
        readAllPages<{ product_id: string; qty: number; first_at: string }>(
            (from, to) => supabase.rpc('stock_levels', { p_org: org }).range(from, to),
        ),
        readAllPages<{ product_id: string; day: string; kind: DayKind; n: number; qty: number }>(
            (from, to) => supabase.rpc('stock_days', { p_org: org, p_from: isoAt(1 - LOOKBACK, todayISO()) }).range(from, to),
        ),
        supabase.from('stock_failures').select('reservation_id').eq('organization_id', org).limit(1000),
    ]);
    return {
        levels: Object.fromEntries(stock.rows.map((row) => [row.product_id, { qty: Number(row.qty), firstAt: row.first_at }])),
        days: daily.rows.map((row) => ({ productId: row.product_id, date: row.day, kind: row.kind, n: row.n, qty: Number(row.qty) })),
        failures: ((failed.data || []) as { reservation_id: string }[]).map((row) => row.reservation_id),
        error: (stock.error ?? daily.error ?? failed.error) as StockError | null,
    };
}

const REASONS: Record<string, string> = {
    subscription_inactive: 'Abonelik aktif değil.',
    bad_quantity: 'Miktar okunamadı.',
    linked_movement: 'Bu kayıt buradan değişmez. Satış Kasa’dan, sayım yeniden sayarak düzelir.',
    session_not_done: 'Bu seans artık bitmiş görünmüyor.',
    movement_not_found: 'Bu kayıt artık yok.',
    product_not_found: 'Bu ürün artık yok.',
    service_not_found: 'Bu hizmet artık yok.',
};

/**
 * Son bilinen miktarın tarayıcıdaki adı. 158'den önceki sayfa `stock:` adıyla
 * hareket LİSTESİ saklıyordu; aynı ad okununca sayfa açılışta çöküyordu
 * (canlıda, 2027-01-02). Saklananın biçimi değişirse bu ad da değişmeli.
 */
const cacheKey = (org: string) => `stock-levels:${org}`;

const NOTHING: { levels: StockLevels; days: DayTotal[] } = { levels: {}, days: [] };
/** Yazılmış ama toplamı henüz okunmamış değişiklik: ekran beklemeden değişir. */
interface Hold { n: number; deltas: Record<string, number>; saved: boolean }

/**
 * Elde kalan (074, 158). Toplamı veritabanı alır; bu hook yalnız okur ve elle
 * yazılanı gönderir. Seansta kullanılan ve satılan ürün burada yazılmaz: seans
 * bitince, hesap kapanınca veritabanı kendisi düşer.
 */
export function useStock() {
    const { user, orgId } = useAuth();
    const [fresh, setFresh] = useState<(Reading & { org: string }) | null>(null);
    // Ağdan gelene kadar son bilinen miktar görünür; başka salonunki asla.
    const cached = useMemo(() => (orgId ? readCache<typeof NOTHING>(cacheKey(orgId)) : null), [orgId]);
    const mine = fresh?.org === orgId ? fresh : null;
    const known = mine ?? cached ?? NOTHING;
    const [trouble, setTrouble] = useState<'missing' | 'failed' | null>(null);
    // Her okumada artar: açık hareket listesi yeniden okunur.
    const [version, setVersion] = useState(0);
    const [holds, setHolds] = useState<Hold[]>([]);
    const held = useRef<Hold[]>([]);
    const keep = useCallback((next: Hold[]) => { held.current = next; setHolds(next); }, []);
    const counter = useRef(0), latest = useRef(0);

    const levels = useMemo(() => {
        if (!holds.length) return known.levels;
        const next = { ...known.levels };
        for (const { deltas } of holds) {
            for (const [id, delta] of Object.entries(deltas)) next[id] = { qty: (next[id]?.qty ?? 0) + delta, firstAt: next[id]?.firstAt ?? new Date().toISOString() };
        }
        return next;
    }, [known, holds]);

    const refetch = useCallback(async () => {
        if (!user || !orgId) return;
        const turn = ++latest.current, done = new Set(held.current.filter((h) => h.saved).map((h) => h.n));
        const result = await readStock(orgId);
        if (turn !== latest.current) return;   // daha yeni bir okuma yolda
        if (result.error) {
            if (isMissing(result.error)) setTrouble('missing');
            else { setTrouble('failed'); loadFailed('Stok okunamadı', result.error); }
            return;
        }
        setFresh({ ...result, org: orgId });
        keep(held.current.filter((h) => !done.has(h.n)));
        setTrouble(null);
        setVersion((v) => v + 1);
        writeCache(cacheKey(orgId), { levels: result.levels, days: result.days });
    }, [user, orgId, keep]);

    useEffect(() => {
        // İlk okuma: sonuç ağdan sonra yazılır
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refetch();
    }, [refetch]);
    useOnReconnect(() => void refetch());

    // Telefonda biten seans, Kasa'daki satış: sayfa açıkken de düşer. Kanaldan
    // veri okunmaz, yalnız "bir şey değişti" haberi alınır.
    const wait = useRef(0);
    const refetchSoon = useCallback(() => {
        clearTimeout(wait.current);
        wait.current = window.setTimeout(() => void refetch(), 350);
    }, [refetch]);
    useEffect(() => {
        if (!orgId) return;
        const channel = supabase
            .channel(`stock:${orgId}:${Math.random().toString(36).slice(2)}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'stock_movements', filter: `organization_id=eq.${orgId}` }, refetchSoon)
            .subscribe();
        const seen = () => { if (document.visibilityState === 'visible') refetchSoon(); };
        document.addEventListener('visibilitychange', seen);
        return () => { clearTimeout(wait.current); document.removeEventListener('visibilitychange', seen); supabase.removeChannel(channel); };
    }, [orgId, refetchSoon]);

    const fail = useCallback((error: StockError) => {
        console.error('stock', error);
        if (isMissing(error)) setTrouble('missing');
        const offline = isNetworkError(error, navigator.onLine);
        toast.error('Kaydedilemedi', { description: offline ? 'Bağlantı yok. İnternet gelince yeniden dene.' : REASONS[error.message ?? ''] ?? (error.code === '42501' ? REASONS.subscription_inactive : 'Hiçbir şey değişmedi. Birazdan yeniden dene.') });
    }, []);

    /** Miktar hemen değişir; yazılamazsa eski hâline döner. Yazıldıysa cevabı döner. */
    const write = useCallback(async <T,>(deltas: Record<string, number>, send: () => PromiseLike<{ data?: T; error: StockError | null }>): Promise<{ data: T } | null> => {
        const n = ++counter.current;
        keep([...held.current, { n, deltas, saved: false }]);
        const { data, error } = await send();
        if (error) { keep(held.current.filter((h) => h.n !== n)); fail(error); return null; }
        keep(held.current.map((h) => (h.n === n ? { ...h, saved: true } : h)));
        void refetch();
        return { data: data as T };
    }, [keep, fail, refetch]);

    const addMovement = useCallback((m: MovementInput) => write({ [m.productId]: m.delta }, async () => {
        const { error } = await supabase.from('stock_movements').insert({
            id: m.id, organization_id: orgId, product_id: m.productId, type: m.type, delta: m.delta, created_by: user?.id || null,
        });
        // Aynı numara zaten yazılmış: cevabı yolda kaybolmuş bir kayıt
        return { error: error?.code === '23505' ? null : error };
    }), [write, orgId, user]);

    const { failures = [] } = mine ?? {};
    /** Düşülemeyen seansları yeniden yazar; hepsi yazıldıysa true. */
    const retryFailures = useCallback(async (): Promise<boolean> => {
        const results = await Promise.all(failures.map((id) => supabase.rpc('stock_retry', { p_reservation: id })));
        const error = results.find((r) => r.error)?.error;
        await refetch();
        if (error) { fail(error); return false; }
        return true;
    }, [failures, refetch, fail]);

    return {
        levels, days: known.days, failures, version, trouble,
        /** Bu salonun miktarları okundu (ya da son bilineni elde var) */
        isReady: Boolean(mine ?? cached),
        orgId, write, addMovement, retryFailures, refetch, refetchSoon,
    };
}

/**
 * Bir ürünün son `limit` hareketi, yeniden eskiye. `isPartial`: daha eskisi var.
 */
export function useStockHistory({ productId, limit, version }: { productId: string; limit: number; version: number }) {
    const { orgId } = useAuth();
    const key = `${orgId}|${productId}`;
    const [state, setState] = useState<{ key: string; rows: StockMovement[]; isPartial: boolean; failed: boolean }>({ key: '', rows: [], isPartial: false, failed: false });

    useEffect(() => {
        if (!orgId) return;
        let live = true;
        void supabase.from('stock_movements').select('*').eq('organization_id', orgId).eq('product_id', productId)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, limit)
            .then(({ data, error }) => {
                if (!live) return;
                if (error) console.error('stock_movements select', error);
                const rows = (data ?? []) as MovementRow[];
                setState({ key, rows: rows.slice(0, limit).map(mapRow), isPartial: rows.length > limit, failed: Boolean(error) });
            });
        return () => { live = false; };
    }, [orgId, productId, limit, version, key]);

    // Başka ürünün satırları bir an bile görünmesin.
    const ready = state.key === key;
    return { rows: ready ? state.rows : [], isLoading: !ready, failed: ready && state.failed, isPartial: ready && state.isPartial };
}
