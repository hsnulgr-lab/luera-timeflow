import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type { useStock } from '@/hooks/useStock';
import type { ProductPatch, useProducts } from '@/hooks/useProducts';
import { amount, type Bound, type Item, type Pack } from '@/lib/stokRafi';
import type { Product, ProductKind, StockMovement } from '@/types';

// Stoklar sayfasının kayıtları. Her kayıt kendi tersini bilir: balondaki
// "Geri al" ve ⌘Z sondan başa doğru geri alır. Kural ve hesap burada değil,
// veritabanındadır (158); burası yalnız gönderir ve ne olduğunu söyler.

export interface Balloon { n: number; text: string; note?: string; undo: boolean }
export interface NewProduct { name: string; kind: ProductKind; unit: string; pack: Pack | null; price: number; barcode: string; bound: { service: string; qty: number }[] }
/** Gelen malın bir satırı. Numaraları ekran verir: aynı fiş iki kez giremez. */
export interface ReceivedLine { id: string; productId: string; name: string; qty: number; cost?: number; expires?: string; fresh?: NewProduct; before?: Product }

interface Input {
    stock: ReturnType<typeof useStock>;
    updateProduct: ReturnType<typeof useProducts>['updateProduct'];
    refetchProducts: ReturnType<typeof useProducts>['refetch'];
    refetchServices: () => unknown;
}
type Inverse = () => Promise<boolean>;
const small = (s: string) => s.toLocaleLowerCase('tr');

export function useShelfWrites({ stock, updateProduct, refetchProducts, refetchServices }: Input) {
    const { write, addMovement, orgId } = stock;
    const [balloon, setBalloon] = useState<Balloon | null>(null);
    const count = useRef(0), past = useRef<Inverse[]>([]), undoing = useRef(false);

    const say = useCallback((text: string, note?: string) => setBalloon({ n: ++count.current, text, note, undo: false }), []);
    const done = useCallback((text: string, note: string | undefined, inverse: Inverse | null) => {
        if (inverse) past.current.push(inverse);
        setBalloon({ n: ++count.current, text, note, undo: !!inverse });
    }, []);
    useEffect(() => {
        if (!balloon) return;
        const timer = setTimeout(() => setBalloon(null), balloon.undo ? 7000 : 3200);
        return () => clearTimeout(timer);
    }, [balloon]);

    /** Son kaydı geri alır; olmazsa sırada kalır. */
    const undo = useCallback(async () => {
        const last = past.current.at(-1);
        if (!last || undoing.current) return;
        undoing.current = true;
        try {
            if (!await last()) return;
            past.current.pop();
            say('Geri alındı');
        } finally { undoing.current = false; }
    }, [say]);

    const undoMovements = useCallback(async (ids: string[], deltas: Record<string, number>) =>
        !!await write(deltas, () => supabase.rpc('stock_undo_many', { p_movements: ids })), [write]);
    const setMovement = useCallback(async (id: string, productId: string, qty: number, delta: number) =>
        !!await write({ [productId]: delta }, () => supabase.rpc('stock_correct', { p_movement: id, p_qty: qty })), [write]);

    /** Ekle ya da çıkar */
    const move = useCallback(async (id: string, i: Item, type: 'in' | 'usage' | 'waste', qty: number, text: string) => {
        const delta = type === 'in' ? qty : -qty;
        if (!await addMovement({ id, productId: i.p.id, type, delta })) return false;
        done(text, undefined, () => undoMovements([id], { [i.p.id]: -delta }));
        return true;
    }, [addMovement, done, undoMovements]);

    /** Sayım: farkı veritabanı kayıt anında bulur; ekrandaki sayı bayat olabilir. */
    const countAll = useCallback(async (list: { i: Item; counted: number }[]) => {
        const result = await write(Object.fromEntries(list.map(({ i, counted }) => [i.p.id, counted - i.qty])),
            () => supabase.rpc('stock_count_many', { p_counts: list.map(({ i, counted }) => ({ product: i.p.id, counted })) }));
        if (!result) return false;
        const rows = (result.data ?? []) as { id: string; product_id: string; delta: number }[], off = rows.filter((r) => Number(r.delta) !== 0);
        const inverse = () => undoMovements(rows.map((r) => r.id), Object.fromEntries(rows.map((r) => [r.product_id, -Number(r.delta)])));
        if (list.length === 1) {
            const { i, counted } = list[0], d = Number(rows[0]?.delta ?? 0);
            if (i.state === 'yeni') done(`${i.p.name}: rafta ${amount(i.p, counted)}`, 'İlk sayım yazıldı.', inverse);
            else if (d === 0) done(`${i.p.name}: sayım tuttu`, undefined, inverse);
            else done(`${i.p.name}: rafta ${amount(i.p, counted)}`, `Kayıttan ${amount(i.p, Math.abs(d))} ${d < 0 ? 'eksik' : 'fazla'} çıktı.`, inverse);
        } else done(`${list.length} ürün sayıldı`, off.length ? `${off.length} üründe fark düzeltildi.` : 'Hepsi kayıtla aynı.', inverse);
        return true;
    }, [write, done, undoMovements]);

    /** Mal geldi: bütün fiş tek işlemde girer. */
    const receive = useCallback(async (lines: ReceivedLine[]) => {
        const deltas: Record<string, number> = {};
        for (const l of lines) deltas[l.productId] = (deltas[l.productId] ?? 0) + l.qty;
        const ok = await write(deltas, () => supabase.rpc('stock_receive', {
            p_org: orgId,
            p_lines: lines.map((l) => ({
                id: l.id, product: l.productId, qty: l.qty,
                ...(l.cost !== undefined && { cost: l.cost }), ...(l.expires && { expires: l.expires }),
                ...(l.fresh && {
                    new: { name: l.fresh.name, kind: l.fresh.kind, unit: l.fresh.unit, price: l.fresh.price, packName: l.fresh.pack?.name, packSize: l.fresh.pack?.size, barcode: l.fresh.barcode },
                    bind: l.fresh.bound,
                }),
            })),
        }));
        if (!ok) return false;
        void refetchProducts();
        if (lines.some((l) => l.fresh?.bound.length)) void refetchServices();
        done(lines.length === 1 ? `${lines[0].name} eklendi` : `${lines.length} ürün stoğa eklendi`, undefined, async () => {
            if (!await undoMovements(lines.map((l) => l.id), Object.fromEntries(Object.entries(deltas).map(([id, d]) => [id, -d])))) return false;
            // Ürünün eski fiyatı, son tarihi ve listedeki hâli de döner
            const back = lines.flatMap((l): [string, ProductPatch][] => {
                if (!l.before) return [[l.productId, { isActive: false }]];
                const patch: ProductPatch = {
                    ...(l.cost !== undefined && { cost: l.before.cost ?? 0 }), ...(l.expires && { expiresOn: l.before.expiresOn ?? null }), ...(!l.before.isActive && { isActive: false }), ...(l.before.tracksStock === false && { tracksStock: false }),
                };
                return Object.keys(patch).length ? [[l.productId, patch]] : [];
            });
            return (await Promise.all(back.map(([id, patch]) => updateProduct(id, patch)))).every(Boolean);
        });
        return true;
    }, [write, orgId, refetchProducts, refetchServices, done, undoMovements, updateProduct]);

    /** "Gerçekte ne kadardı?" · 0 geri alır. Seansta gidense seansın kendisine yazılır. */
    const correct = useCallback(async (m: StockMovement, i: Item, title: string, qty: number) => {
        const old = Math.abs(m.delta), sign = m.type === 'in' ? 1 : -1, { p } = i;
        if (qty === old) return true;
        if (m.type === 'count') {
            if (!await undoMovements([m.id], { [p.id]: -m.delta })) return false;
            // Geri alınan sayım yeniden yazılmaz: aradan geçen hareketler değişmiş olabilir
            done(`${title}: geri alındı`, `Yanlış olduysa ${small(p.name)} yeniden sayılır.`, null);
            return true;
        }
        const delta = sign * (qty - old);
        if (!await setMovement(m.id, p.id, qty, delta)) return false;
        const back = () => setMovement(m.id, p.id, old, -delta);
        if (qty === 0) done(`${title}: geri alındı`, `${p.name} ${amount(p, i.qty + delta)} oldu.`, back);
        else done(`${p.name}: ${amount(p, old)} yerine ${amount(p, qty)} yazıldı`, undefined, back);
        return true;
    }, [undoMovements, setMovement, done]);

    /** Bir hizmette seans başına giden miktar; 0 bağı kaldırır. */
    const bind = useCallback(async (p: Product, service: Pick<Bound, 'id' | 'service'>, qty: number, old: number) => {
        if (qty === old) return true;
        const send = async (n: number) => {
            const ok = !!await write({}, () => supabase.rpc('stock_bind', { p_service: service.id, p_product: p.id, p_qty: n }));
            if (ok) void refetchServices();
            return ok;
        };
        if (!await send(qty)) return false;
        if (qty > 0) done(`${service.service}: seans başı ${amount(p, qty)} ${small(p.name)}`, 'Bundan sonra biten seanslarda kendiliğinden düşer.', () => send(old));
        else done(`${service.service}: ${small(p.name)} çıkarıldı`, undefined, () => send(old));
        return true;
    }, [write, refetchServices, done]);

    /** Ürünün bilgileri. `back` eski değerlerdir. */
    const edit = useCallback(async (p: Product, patch: ProductPatch, text: string, note?: string) => {
        const back = Object.fromEntries(Object.keys(patch).map((key) => [key, p[key as keyof Product] ?? (key === 'category' ? '' : null)])) as ProductPatch;
        if (!await updateProduct(p.id, patch)) return false;
        done(text, note, () => updateProduct(p.id, back));
        return true;
    }, [updateProduct, done]);

    return { balloon, say, undo, move, countAll, receive, correct, bind, edit };
}
export type ShelfWrites = ReturnType<typeof useShelfWrites>;
