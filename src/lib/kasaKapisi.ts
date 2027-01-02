import { supabase } from '@/lib/supabase';
import { openPlanTargets } from '@/lib/allocatePayment';
import { kurus } from '@/lib/para';
import { mapPaymentRow, type PaymentDbRow } from '@/lib/odemeSatiri';
import type { Payment, PaymentMethod, PaymentType, Reservation } from '@/types';

// ── Kasa tek kapı (göç 162) ──────────────────────────────────────────────────
// Randevu ve paket tahsilatının tek yolu `kasa_collect`tir. Eskiden her ekran
// ödemeyi ve "ödendi"yi ayrı isteklerle yazıyordu: iki bilgisayar aynı anda
// basınca, telefonun ödemesi haber verilmeden basınca ya da bağlantı arada
// kopunca para iki kez yazılıyor ya da hesap açık kalıyordu.
//
// Ekran "ne gördüğünü" de gönderir; sunucu hesabı kilitleyip karşılaştırır.

export interface GateRow {
    amount: number;
    method: PaymentMethod;
    type?: PaymentType;
    description?: string;
    staffId?: string;
    /** Satırın bağlanacağı randevu; boşsa hesabın ilki. */
    reservationId?: string;
    productAmount?: number;
}

export interface GateInput {
    orgId: string;
    /** Hesabın randevuları, ekranda görüldükleri hâlleriyle. İlki satırların bağlanacağı randevu. */
    members?: Reservation[];
    /** Grup denetimi: hesap bütün hizmetleriyle mi alınıyor? Tek randevuya bakan pencere false verir. */
    wholeGroup?: boolean;
    /** Paket tahsilatında plan (o zaman `members` boş). */
    planId?: string;
    rows: GateRow[];
    close: boolean;
    /** Hesabın indirimli toplamı; `paid` ise ekranda "önceden ödenen". */
    total: number;
    paid: number;
    /** İlk randevunun custom_fields'ına eklenecekler (son indirim tutarı, kod). */
    fields?: Record<string, string | number | boolean>;
    /** Bu ödemeyle kullanılmış sayılacak indirim kodu. */
    codeId?: string;
    /** Diş: satırlar hastanın açık tedavi planlarına en eskiden başlayarak dağıtılır. */
    allocateFor?: string;
}

export type GateResult =
    | { status: 'ok'; payments: Payment[]; rows: unknown[]; allocated: number; planTitles: string[] }
    | { status: 'already'; message: string; paid: number }
    | { status: 'changed'; message: string }
    | { status: 'error'; message: string };

interface RpcAnswer {
    status: 'ok' | 'already' | 'changed' | 'code_used';
    reason?: 'bill' | 'paid' | 'group' | 'plan';
    paid?: number | string;
    last?: { amount: number | string; method: PaymentMethod; paid_at: string } | null;
    payments?: PaymentDbRow[];
    reservations?: unknown[];
}
interface RpcError { code?: string; message?: string; details?: string | null }
type PlanTarget = { id: string; title: string; remaining: number };

const METHOD_TR: Record<PaymentMethod, string> = { cash: 'nakit', card: 'kart', transfer: 'havale', other: 'diğer' };

const CHANGED: Record<NonNullable<RpcAnswer['reason']>, string> = {
    bill: 'Hesap bu arada değişti. Güncel tutar ekranda, kontrol edip yeniden alın.',
    paid: 'Bu hesaba başka bir ekrandan ödeme yazıldı. Kalan tutar güncellendi, kontrol edip yeniden alın.',
    group: 'Bu ziyaretin hizmetleri değişti. Hesap yenilendi, kontrol edip yeniden alın.',
    plan: 'Bu paket artık tahsilata açık değil. Liste yenilendi.',
};

function errorText(e: RpcError): string {
    const text = `${e.message ?? ''} ${e.details ?? ''}`;
    if (!refused(e.code)) return 'Bağlantı koptu. Yeniden deneyin: ödeme yazıldıysa ikinci kez yazılmaz.';
    if (e.code === 'PGRST202') return 'Tahsilat alınamadı: veritabanı güncellemesi (162) bekliyor. Hiçbir şey yazılmadı.';
    if (/subscription_inactive/.test(text)) return 'Abonelik aktif değil. Tahsilat yazılmadı.';
    if (/plan_payment_exceeds_balance/.test(text)) return 'Ödeme planın kalan bakiyesini aşıyor. Hiçbir şey yazılmadı.';
    if (/plan_payment_requires_installment/.test(text)) return 'Bu plan için ödeme ilgili taksit üzerinden alınmalı.';
    if (/payment_scope_mismatch/.test(text)) return 'Müşteri, randevu ve plan bilgileri birbiriyle uyuşmuyor. Hiçbir şey yazılmadı.';
    if (/kasa_total_mismatch|kasa_bad_amount/.test(text)) return 'Tutar hesapla uyuşmuyor. Hesabı yeniden açıp deneyin; hiçbir şey yazılmadı.';
    return 'Tahsilat kaydedilemedi. Hiçbir şey yazılmadı.';
}

/**
 * Satırları plan hedeflerine en eskiden başlayarak böler; borcu aşan kısım
 * serbest kalır. Tedavi borcunu önce hizmet kapatır, ürün payı sona kalır.
 */
export function splitOverPlans(rows: GateRow[], targets: PlanTarget[]): { row: GateRow; plan?: PlanTarget }[] {
    const left = targets.map((t) => ({ plan: t, remaining: t.remaining }));
    return rows.flatMap((row) => {
        const out: { row: GateRow; plan?: PlanTarget }[] = [];
        let amount = row.amount, service = kurus(row.amount - (row.productAmount ?? 0));
        const take = (chunk: number, plan?: PlanTarget) => {
            const fromService = Math.min(chunk, service);
            service = kurus(service - fromService);
            amount = kurus(amount - chunk);
            out.push({ row: { ...row, amount: chunk, productAmount: kurus(chunk - fromService) }, plan });
        };
        for (const t of left) {
            const chunk = kurus(Math.min(amount, t.remaining));
            if (chunk <= 0) continue;
            t.remaining = kurus(t.remaining - chunk);
            take(chunk, t.plan);
        }
        if (amount > 0) take(amount);
        return out;
    });
}

/** Cevap gelmeyen istek sonsuza dek "işleniyor" kalmasın. */
const TIMEOUT_MS = 15_000;
/**
 * Sunucu işlemi kesin reddetti mi? Ağ hatasının kodu boştur; veritabanı
 * bağlantısı koptuğunda (08…, 57P…, PGRST00…) ise yazılıp yazılmadığı bilinmez.
 */
const refused = (code?: string) => Boolean(code) && !/^(08|57P|PGRST00)/.test(code!);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/*
 * İstek numarası, isteğin İÇERİĞİNE bağlıdır. Cevap gelmeden koparsa aynı
 * hesap aynı numarayla yeniden gider ve sunucu ikinci kez para yazmaz. Kesin
 * cevap gelince numara bırakılır; sonraki tahsilat yeni numara alır.
 */
const openRequests = new Map<string, { id: string; running?: Promise<{ answer?: RpcAnswer; error?: RpcError }> }>();

async function callGate(args: Record<string, unknown>): Promise<{ answer?: RpcAnswer; error?: RpcError }> {
    const key = JSON.stringify(args);
    const open = openRequests.get(key) ?? { id: crypto.randomUUID() };
    openRequests.set(key, open);
    if (open.running) return open.running;   // çift tık: ikinci istek yola çıkmaz

    const send = async (): Promise<{ answer?: RpcAnswer; error?: RpcError }> => {
        for (let attempt = 0; ; attempt += 1) {
            const stop = new AbortController();
            const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
            const { data, error } = await supabase
                .rpc('kasa_collect', { ...args, p_request: open.id })
                .abortSignal(stop.signal);
            clearTimeout(timer);
            if (!error) { openRequests.delete(key); return { answer: data as RpcAnswer }; }
            if (refused(error.code)) { openRequests.delete(key); return { error }; }   // yazılmadı
            if (attempt >= 1) return { error };                                // numara durur
            await wait(1200);
        }
    };
    open.running = send().finally(() => { open.running = undefined; });
    return open.running;
}

export async function collectThroughGate(input: GateInput): Promise<GateResult> {
    const members = input.members ?? [];
    const rows = input.rows.map((r) => ({ ...r, amount: kurus(r.amount) })).filter((r) => r.amount > 0);
    let targets = input.allocateFor && rows.length > 0 ? await openPlanTargets(input.allocateFor) : [];

    for (;;) {
        const parts = targets.length > 0 ? splitOverPlans(rows, targets) : rows.map((row) => ({ row, plan: undefined }));
        const { answer, error } = await callGate({
            p_org: input.orgId,
            p_reservations: members.map((m) => m.id),
            p_plan: input.planId ?? null,
            p_rows: parts.map(({ row, plan }) => ({
                amount: row.amount, method: row.method, type: row.type ?? 'service',
                description: row.description ?? null, staff_id: row.staffId ?? null,
                reservation_id: row.reservationId ?? null,
                product_amount: kurus(Math.min(row.amount, row.productAmount ?? 0)),
                treatment_plan_id: plan?.id ?? null,
            })),
            p_close: input.close,
            p_seen: {
                total: kurus(input.total), paid: kurus(input.paid), group: input.wholeGroup ?? true,
                members: members.map((m) => ({
                    id: m.id, status: m.status, service: m.service,
                    adisyon_items: m.adisyonItems ?? [], custom_fields: m.customFields ?? {},
                })),
            },
            p_fields: input.fields ?? null,
            p_code: input.codeId ?? null,
        });

        if (error) {
            // Plan ödemeyi reddetti (taksitli plan, bu arada ödenmiş borç): o plandan
            // sonrası serbest yazılır. Hiçbir şey yazılmadığı için yeniden denenebilir.
            if (targets.length > 0 && /plan_payment|installment/.test(error.message ?? '')) {
                const bad = targets.findIndex((t) => (error.details ?? '').includes(t.id));
                targets = targets.slice(0, bad >= 0 ? bad : targets.length - 1);
                continue;
            }
            console.error('Tahsilat yazılamadı:', error);
            return { status: 'error', message: errorText(error) };
        }
        if (answer?.status === 'ok') {
            const planned = parts.filter((p) => p.plan);
            return {
                status: 'ok',
                payments: (answer.payments ?? []).map(mapPaymentRow),
                rows: answer.reservations ?? [],
                allocated: kurus(planned.reduce((s, p) => s + p.row.amount, 0)),
                planTitles: [...new Set(planned.map((p) => p.plan!.title))],
            };
        }
        if (answer?.status === 'already') {
            const last = answer.last;
            const when = last ? new Date(last.paid_at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '';
            return {
                status: 'already',
                paid: Number(answer.paid ?? 0),
                message: last
                    ? `Bu hesap zaten ödenmiş (${when}, ${METHOD_TR[last.method]}). İkinci kez yazılmadı.`
                    : 'Bu hesap zaten kapatılmış. İkinci kez yazılmadı.',
            };
        }
        if (answer?.status === 'code_used') {
            return { status: 'changed', message: 'Bu indirim kodu az önce başka bir hesapta kullanıldı. Kodu kaldırıp yeniden alın.' };
        }
        return { status: 'changed', message: CHANGED[answer?.reason ?? 'bill'] };
    }
}
