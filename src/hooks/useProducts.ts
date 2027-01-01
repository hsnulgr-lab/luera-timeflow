import { useState, useEffect, useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { readCache, writeCache } from '@/lib/swrCache';
import { readAllPages } from '@/lib/sayfaliOku';
import type { Product } from '@/types';

function mapRow(row: any): Product {
    return {
        id: row.id,
        organizationId: row.organization_id,
        name: row.name,
        price: Number(row.price),
        category: row.category || undefined,
        isActive: row.is_active,
        createdAt: row.created_at,
        // 074 — migration yoksa kolonlar gelmez; varsayılan davranış korunur
        kind: row.kind || 'retail',
        unit: row.unit || 'adet',
        cost: row.cost === undefined || row.cost === null ? 0 : Number(row.cost),
        threshold: row.threshold === undefined || row.threshold === null ? 0 : Number(row.threshold),
        parLevel: row.par_level === undefined || row.par_level === null ? 0 : Number(row.par_level),
        tracksStock: row.tracks_stock === undefined || row.tracks_stock === null ? true : row.tracks_stock,
        packName: row.pack_name || undefined,
        packSize: row.pack_size ? Number(row.pack_size) : undefined,
        barcode: row.barcode || undefined,
        expiresOn: row.expires_on || undefined,
    };
}

// 074 ve 158 depo alanları — kolon yoksa (PGRST204/42703) bu alanlar düşürülüp yeniden denenir
const STOCK_COLUMNS: Record<string, string> = {
    kind: 'kind', unit: 'unit', cost: 'cost',
    threshold: 'threshold', parLevel: 'par_level', tracksStock: 'tracks_stock',
    packName: 'pack_name', packSize: 'pack_size', barcode: 'barcode', expiresOn: 'expires_on',
};
const columnMissing = (error: { code?: string } | null) => error?.code === 'PGRST204' || error?.code === '42703';

/** null: alanı boşalt */
type Clearable<T> = { [K in keyof T]?: T[K] | null };
type StockFields = Partial<Pick<Product, 'kind' | 'unit' | 'cost' | 'threshold' | 'parLevel' | 'tracksStock'>>
    & Clearable<Pick<Product, 'packName' | 'packSize' | 'barcode' | 'expiresOn'>>;
export type ProductPatch = Partial<Pick<Product, 'name' | 'price' | 'category' | 'isActive'>> & StockFields;

function stockPayload(fields: StockFields): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, column] of Object.entries(STOCK_COLUMNS)) {
        const value = (fields as Record<string, unknown>)[key];
        if (value !== undefined) out[column] = value;
    }
    return out;
}

/**
 * Basit ürün kataloğu (F3.3 — ürün satışı). Kasa'dan ürün seçilip
 * tahsilat (payment, type='product') oluşturulur.
 */
export function useProducts() {
    const { user, orgId } = useAuth();
    const [allProducts, setProducts] = useState<Product[]>([]);
    // Listeden kaldırılan ürün satılmaz, seçilmez; yalnız geçmişi okuyan görür.
    const products = useMemo(() => allProducts.filter((p) => p.isActive), [allProducts]);
    const [isLoading, setIsLoading] = useState(true);

    const fetchProducts = useCallback(async (resolvedOrgId: string) => {
        // SWR: önce son bilinen liste, arkada ağdan tazele
        const cached = readCache<Product[]>(`products:${resolvedOrgId}`);
        if (cached) { setProducts(cached); setIsLoading(false); } else setIsLoading(true);
        const { rows: data, error } = await readAllPages<Record<string, unknown>>((from, to) => supabase
            .from('products')
            .select('*')
            .eq('organization_id', resolvedOrgId)
            .order('created_at', { ascending: false })
            .order('id', { ascending: true })
            .range(from, to));
        if (error) console.error(error);
        else {
            const rows = data.map(mapRow);
            setProducts(rows);
            writeCache(`products:${resolvedOrgId}`, rows);
        }
        setIsLoading(false);
    }, []);

    useEffect(() => {
        if (user && orgId) fetchProducts(orgId);
    }, [user, orgId, fetchProducts]);

    const addProduct = useCallback(async (name: string, price: number, category?: string, stock?: StockFields): Promise<Product | null> => {
        if (!orgId) { toast.error('Organizasyon bilgisi alınamadı'); return null; }
        // category kolonu 043, depo alanları 074 ile geldi — doluysa gönder,
        // migration yoksa o alanlar olmadan yeniden dene (geri düş)
        const base = { organization_id: orgId, name, price, is_active: true };
        const rich = { ...base, ...(category ? { category } : {}), ...stockPayload(stock || {}) };
        let { data, error } = await supabase.from('products').insert(rich).select().single();
        if (columnMissing(error) && Object.keys(rich).length > Object.keys(base).length) {
            ({ data, error } = await supabase.from('products').insert(base).select().single());
        }
        if (error) { toast.error('Ürün eklenemedi'); console.error(error); return null; }
        const row = mapRow(data);
        setProducts(prev => [row, ...prev]);
        return row;
    }, [orgId]);

    const updateProduct = useCallback(async (id: string, updates: ProductPatch) => {
        const payload: Record<string, unknown> = {};
        if (updates.name !== undefined) payload.name = updates.name;
        if (updates.price !== undefined) payload.price = updates.price;
        if (updates.isActive !== undefined) payload.is_active = updates.isActive;
        // category 043, depo alanları 074 ile geldi — yoksa o alanlar olmadan yeniden dene
        const extra = { ...(updates.category !== undefined ? { category: updates.category } : {}), ...stockPayload(updates) };
        let { data, error } = await supabase.from('products')
            .update({ ...payload, ...extra })
            .eq('id', id).select('id');
        if (columnMissing(error) && Object.keys(extra).length > 0) {
            ({ data, error } = await supabase.from('products').update(payload).eq('id', id).select('id'));
        }
        // Yetki yoksa hata gelmez, hiçbir satır değişmez
        if (error || !data?.length) { toast.error('Ürün güncellenemedi'); console.error(error); return false; }
        const known = Object.fromEntries(Object.entries(updates).map(([key, value]) => [key, value ?? undefined])) as Partial<Product>;
        setProducts(prev => prev.map(p => (p.id === id ? { ...p, ...known } : p)));
        return true;
    }, []);

    const removeProduct = useCallback(async (id: string) => {
        const { error } = await supabase.from('products').delete().eq('id', id);
        if (error) { toast.error('Ürün silinemedi'); return; }
        setProducts(prev => prev.filter(p => p.id !== id));
    }, []);

    const refetch = useCallback(() => { if (orgId) return fetchProducts(orgId); }, [orgId, fetchProducts]);

    return { products, allProducts, isLoading, addProduct, updateProduct, removeProduct, refetch };
}
