import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { readAllPages } from '@/lib/sayfaliOku';
import { readCache, writeCache } from '@/lib/swrCache';
import { useAuth } from '@/contexts/AuthContext';
import type { TreatmentPlan, TreatmentPlanStatus } from '@/types';

// Yeni paket satışı — güvenli oluşturma girdisi (drawer step 4)
export interface NewPackageInput {
    customerId: string;
    title: string;
    sessionCount: number;   // 1..50 (055/064 DB kısıtı)
    totalAmount: number;    // en küçük birim, tamsayı
    staffId?: string;
    notes?: string;
    /** Son geçerlilik günü (134). Boş = süresiz. */
    validUntil?: string;
    /** Defterden aktarılan pakette zaten kullanılmış seans; toplamdan az olmalı. */
    sessionsDone?: number;
}

// Paketler sayfası satırı: plan + yenileme teklifi damgası (067)
export interface OrgPackage extends TreatmentPlan {
    renewalOfferedAt?: string;
    /** Son geçerlilik günü (134). Yalnız uyarı içindir, hakları kapatmaz. */
    validUntil?: string;
}

interface PackageRow {
    id: string; customer_id: string; title: string; total_amount: number | string; status: string;
    staff_id: string | null; reservation_id: string | null; notes: string | null; created_at: string;
    session_count: number | null; sessions_done: number | null;
    renewal_offered_at?: string | null; valid_until?: string | null;
}

// Güzellik "paket" motoru = treatment_plans'ın org-geneli görünümü.
// Diş tarafındaki hasta-başına useTreatmentPlans'tan farkı: dashboard'ın
// aksiyon kuyruğu ("sonraki seansı planlanmamış", "biten paketler") tüm
// müşterilerin paketlerine tek sorguda bakmak zorunda. Tablo aynı — paket =
// çok seanslı plan (064: session_count/sessions_done), bakiye patientBalance'la
// aynı formülden hesaplanır; yeni tablo/şema YOKTUR.
export function useOrgPackages(options?: { enabled?: boolean }) {
    const { orgId } = useAuth();
    const enabled = options?.enabled ?? true;
    const [packages, setPackages] = useState<OrgPackage[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    const started = useRef(0), shown = useRef(0);
    const refresh = useCallback(async () => {
        const mine = ++started.current;
        if (!orgId || !enabled) {
            setPackages([]);
            setIsLoading(false);
            return;
        }
        // Yalnız TİCARİ paketler. Bu hook'un tüm çağıranları paket yüzeyi
        // (güzellik/estetik dashboard'ı, Paketler sayfaları, premium kasa);
        // klinik tedavi planları hasta kartındaki useTreatmentPlans'tan okunur.
        // Filtre yokken güzellik fırsat kuyruğunda implant/kanal satırları
        // görünüyordu (bkz. supabase/077_plan_kind.sql).
        // Sayfa sayfa: tek istekte en yeni 500 paket geliyordu, eskiler (hakkı
        // duranlar dahil) listeden sessizce düşüyordu.
        const query = (onlyPackages: boolean) => readAllPages<PackageRow>((from, to) => {
            const base = supabase
                .from('treatment_plans')
                .select('*')
                .eq('organization_id', orgId);
            return (onlyPackages ? base.eq('plan_kind', 'paket') : base)
                .order('created_at', { ascending: false })
                .order('id')
                .range(from, to);
        });

        let { rows: data, error } = await query(true);
        // 077 uygulanmamışsa kolon yok — filtresiz devam et (eski davranış).
        const reason = error as { message?: string; details?: string } | null;
        if (reason && `${reason.message || ''} ${reason.details || ''}`.includes('plan_kind')) {
            ({ rows: data, error } = await query(false));
        }
        if (error) { console.error('Paketler yüklenemedi:', error); setIsLoading(false); return; }
        // Daha sonra başlayan okuma önce geldiyse bu yanıt eskidir, üstüne yazmaz
        if (mine < shown.current) return;
        shown.current = mine;
        const rows: OrgPackage[] = data.map((row) => ({
            id: row.id,
            customerId: row.customer_id,
            title: row.title,
            totalAmount: Number(row.total_amount),
            status: row.status as TreatmentPlanStatus,
            staffId: row.staff_id || undefined,
            reservationId: row.reservation_id || undefined,
            notes: row.notes || undefined,
            createdAt: row.created_at,
            sessionCount: Math.max(1, Number(row.session_count ?? 1) || 1),
            sessionsDone: Math.max(0, Number(row.sessions_done ?? 0) || 0),
            renewalOfferedAt: row.renewal_offered_at || undefined,
            validUntil: row.valid_until ? String(row.valid_until).slice(0, 10) : undefined,
        }));
        setPackages(rows);
        writeCache(`packages:${orgId}`, rows);
        setIsLoading(false);
    }, [enabled, orgId]);

    // SWR: önbellekteki paketleri anında göster (kasa/diğer sayfalar gibi),
    // ardından ağdan tazele — "Henüz paket yok" ve geç yükleme flash'ı biter.
    useEffect(() => {
        if (!orgId || !enabled) {
            setPackages([]);
            setIsLoading(false);
            return;
        }
        const cached = readCache<OrgPackage[]>(`packages:${orgId}`);
        if (cached) { setPackages(cached); setIsLoading(false); }
        else { setPackages([]); setIsLoading(true); }
        void refresh();
    }, [enabled, orgId, refresh]);

    // Çift satış kilidi: drawer'da "Paketi güvenle oluştur" iki kez tetiklenirse
    // (çift tık / çift enter) ikinci çağrı sessizce düşer — çift paket kaydı olmaz.
    const creatingRef = useRef(false);
    const addPackage = useCallback(async (input: NewPackageInput): Promise<OrgPackage | null> => {
        if (!orgId || !enabled) return null;
        if (creatingRef.current) return null;
        creatingRef.current = true;
        try {
            const count = Math.min(50, Math.max(1, Math.round(input.sessionCount)));
            const amount = Math.max(0, Math.round(input.totalAmount));
            const done = Math.min(count - 1, Math.max(0, Math.round(input.sessionsDone ?? 0)));
            const payload: Record<string, unknown> = {
                organization_id: orgId,
                customer_id: input.customerId,
                title: input.title.trim(),
                total_amount: amount,
                session_count: count,
                sessions_done: done,
                status: 'active',
                staff_id: input.staffId || null,
                notes: input.notes || null,
                // Bu yüzeyden satılan her plan ticari pakettir; sektöre bakmaya
                // gerek yok. Trigger yalnız damga boş gelirse devreye girer.
                plan_kind: 'paket',
                ...(input.validUntil ? { valid_until: input.validUntil } : {}),
            };
            let { data, error } = await supabase.from('treatment_plans').insert(payload).select('*').single();
            // 077 uygulanmamışsa kolonsuz yeniden dene (bkz. refresh'teki aynı düşüş).
            if (error && `${error.message || ''} ${error.details || ''}`.includes('plan_kind')) {
                delete payload.plan_kind;
                ({ data, error } = await supabase.from('treatment_plans').insert(payload).select('*').single());
            }
            // 134 uygulanmamışsa geçerliliksiz yeniden dene — satış süre yüzünden düşmesin.
            if (error && `${error.message || ''} ${error.details || ''}`.includes('valid_until')) {
                delete payload.valid_until;
                ({ data, error } = await supabase.from('treatment_plans').insert(payload).select('*').single());
            }
            if (error || !data) { console.error('Paket oluşturulamadı:', error); return null; }
            await refresh();
            return {
                id: data.id, customerId: data.customer_id, title: data.title,
                totalAmount: Number(data.total_amount), status: data.status as TreatmentPlanStatus,
                staffId: data.staff_id || undefined, reservationId: data.reservation_id || undefined,
                notes: data.notes || undefined, createdAt: data.created_at,
                sessionCount: count, sessionsDone: done,
                renewalOfferedAt: data.renewal_offered_at || undefined,
                validUntil: data.valid_until ? String(data.valid_until).slice(0, 10) : undefined,
            };
        } finally {
            creatingRef.current = false;
        }
    }, [enabled, orgId, refresh]);

    // Yenileme teklifi damgası. Damga olmadan biten paket "yenileme fırsatı"
    // listelerinden hiç düşmez ve aynı müşteriye her gün teklif önerilir.
    // Paketler sayfası bunu kendi içinde yapıyordu; dashboard'ın fırsat kuyruğu
    // ve müşteri kartı da aynı damgayı basmak zorunda — tek kaynak burası.
    const markRenewalOffered = useCallback(async (planId: string): Promise<boolean> => {
        if (!orgId || !enabled) return false;
        const { error } = await supabase.from('treatment_plans')
            .update({ renewal_offered_at: new Date().toISOString() })
            .eq('id', planId)
            .eq('organization_id', orgId);
        if (error) { console.error('Yenileme damgası yazılamadı:', error); return false; }
        await refresh();
        return true;
    }, [enabled, orgId, refresh]);

    // İptal ve geri açma. Geri açılan paket, hakkı kaldıysa süren, kalmadıysa biten olur.
    const setCancelled = useCallback(async (planId: string, cancelled: boolean): Promise<boolean> => {
        if (!orgId || !enabled) return false;
        const plan = packages.find((p) => p.id === planId);
        if (!plan) return false;
        const { error } = await supabase.from('treatment_plans')
            .update({ status: cancelled ? 'cancelled' : plan.sessionsDone >= plan.sessionCount ? 'completed' : 'active' })
            .eq('id', planId)
            .eq('organization_id', orgId);
        if (error) { console.error('Paket durumu yazılamadı:', error); return false; }
        await refresh();
        return true;
    }, [enabled, orgId, packages, refresh]);

    // Kayıtlı hak düzeltme — plan sayacını güncelle + append-only deftere yaz.
    // Denklem korunur (used ≤ total). Tek düzeltmede |delta| ≤ 3 (DB kısıtı da var).
    const correctingRef = useRef(false);
    const correctRights = useCallback(async (
        planId: string, field: 'total' | 'used', delta: number, reason: string,
    ): Promise<{ ok: boolean; error?: string }> => {
        if (!orgId || !enabled) return { ok: false, error: 'Paket özelliği kapalı' };
        if (!reason.trim()) return { ok: false, error: 'Sebep gerekli' };
        if (![-3, -2, -1, 1, 2, 3].includes(delta)) return { ok: false, error: 'En fazla 3 hak düzeltilebilir' };
        if (correctingRef.current) return { ok: false, error: 'İşlem sürüyor' };
        const plan = packages.find((p) => p.id === planId);
        if (!plan) return { ok: false, error: 'Paket bulunamadı' };
        const prev = field === 'total' ? plan.sessionCount : plan.sessionsDone;
        const next = prev + delta;
        if (field === 'total') {
            if (next < 1 || next > 50) return { ok: false, error: 'Toplam hak 1–50 aralığında olmalı' };
            if (next < plan.sessionsDone) return { ok: false, error: `Kullanılan ${plan.sessionsDone} hakkın altına inemez` };
        } else {
            if (next < 0) return { ok: false, error: 'Kullanılan hak negatif olamaz' };
            if (next > plan.sessionCount) return { ok: false, error: `Toplam ${plan.sessionCount} hakkı aşamaz` };
        }
        correctingRef.current = true;
        try {
            const finished = field === 'total' ? plan.sessionsDone >= next : next >= plan.sessionCount;
            const column = field === 'total' ? 'session_count' : 'sessions_done';
            const patch = {
                [column]: next,
                // İptal edilmiş paket düzeltmeyle yeniden açılmaz.
                ...(plan.status === 'cancelled' ? {} : { status: finished ? 'completed' : 'active' }),
            };
            // Yalnız ekranda görülen sayı hâlâ doğruysa yaz: o arada başka
            // cihazda biten seansın düşümü eski sayının üstüne yazılıp silinmesin.
            const { data: written, error: upErr } = await supabase.from('treatment_plans')
                .update(patch).eq('id', planId).eq(column, prev).select('id');
            if (upErr) { console.error(upErr); return { ok: false, error: 'Paket güncellenemedi' }; }
            if (!written?.length) {
                await refresh();
                return { ok: false, error: 'Paket az önce değişti; sayılar yenilendi, yeniden deneyin' };
            }
            const { error: logErr } = await supabase.from('package_rights_ledger').insert({
                organization_id: orgId, plan_id: planId, customer_id: plan.customerId,
                field, kind: 'correction', prev_value: prev, new_value: next, delta, reason: reason.trim(),
            });
            if (logErr) console.error('Defter kaydı yazılamadı:', logErr);
            await refresh();
            return { ok: true };
        } finally {
            correctingRef.current = false;
        }
    }, [enabled, orgId, packages, refresh]);

    // Realtime — başka cihazda paket satılınca / seans işlenince kuyruk anında
    // tazelensin (068 ile treatment_plans publication'a eklendi). Paket değişimi
    // seyrek olduğundan tam refetch yeterince ucuz ve hesaplanan alanları korur.
    useEffect(() => {
        if (!orgId || !enabled) return;
        const ch = supabase
            .channel(`org-packages:${orgId}:${Math.random().toString(36).slice(2)}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'treatment_plans', filter: `organization_id=eq.${orgId}` },
                () => { void refresh(); })
            .subscribe();
        return () => { supabase.removeChannel(ch); };
    }, [enabled, orgId, refresh]);

    return { packages, isLoading, refresh, addPackage, correctRights, markRenewalOffered, setCancelled };
}
