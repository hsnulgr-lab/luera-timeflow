// Müşteriye özel indirim kodu (071 · discount_codes). Kod müşteriye kilitlidir,
// bir kez geçer ve Kasa'da okunur. Satırı yalnız sunucu açabilir (RLS).
// Abonelik kuponu değildir; o `indirimKodu.ts`.
//
// Deno yok: whatsapp-proxy, remind, panel ve testler import eder.

// deno-lint-ignore no-explicit-any
type Admin = any;

// Karışması kolay harf ve rakamlar (O/0, I/1) dışarıda: kod telefonda sözlü de söyleniyor.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const DAY_MS = 86_400_000;

/** Panelden elle gönderilen indirim bu kadar gün geçer. */
export const DISCOUNT_DAYS = 30;
export const DISCOUNT_PERCENTS = [10, 15, 20, 25] as const;

export interface Offer { code: string; percent: number }
/** Yerine yenisi gelen kod; panel vazgeçerse `expiresAt` geri yazılır. */
export interface Retired { id: string; expiresAt: string | null }

export function newCode(length = 6): string {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

/** İstemciden gelen teklif; biçime uymuyorsa null. */
export function offerOf(raw: unknown): Offer | null {
    const o = (raw ?? {}) as Partial<Offer>;
    if (typeof o.code !== 'string' || !CODE.test(o.code)) return null;
    return (DISCOUNT_PERCENTS as readonly unknown[]).includes(o.percent) ? { code: o.code, percent: Number(o.percent) } : null;
}

/** Mesajda yazan son günün sonu (İstanbul): o gün akşam gelen müşterinin kodu da geçer. */
export function offerEnd(now: Date, days = DISCOUNT_DAYS): string {
    const day = new Date(now.getTime() + 3 * 3600_000 + days * DAY_MS).toISOString().slice(0, 10);
    return new Date(`${day}T23:59:59+03:00`).toISOString();
}

export async function openOffer(admin: Admin, orgId: string, customerId: string, o: Offer, now = new Date()): Promise<string | null> {
    const { data, error } = await admin.from('discount_codes').insert({
        organization_id: orgId, customer_id: customerId, code: o.code, percent: o.percent,
        source: 'panel', expires_at: offerEnd(now),
    }).select('id').maybeSingle();
    if (error || !data) { console.error('indirim kodu açılamadı:', error); return null; }
    return String(data.id);
}

/** Mesaj gitmedi: müşterinin görmediği kod kalmasın. */
export async function dropOffer(admin: Admin, orgId: string, id: string): Promise<void> {
    await admin.from('discount_codes').delete().eq('id', id).eq('organization_id', orgId).is('redeemed_at', null);
}

/** Müşterinin elinde tek geçerli kod kalır: eskilerin süresi şimdi dolar. */
export async function retireOffers(admin: Admin, orgId: string, customerId: string, keep: string, now = new Date()): Promise<Retired[]> {
    const { data, error } = await admin.from('discount_codes').select('id, expires_at')
        .eq('organization_id', orgId).eq('customer_id', customerId).is('redeemed_at', null).neq('id', keep);
    if (error) { console.error('eski indirim kodları okunamadı:', error); return []; }
    const open = (data ?? []).filter((r: { expires_at: string | null }) => !r.expires_at || Date.parse(r.expires_at) > now.getTime());
    if (!open.length) return [];
    await admin.from('discount_codes').update({ expires_at: now.toISOString() })
        .in('id', open.map((r: { id: string }) => r.id)).eq('organization_id', orgId).is('redeemed_at', null);
    return open.map((r: { id: string; expires_at: string | null }) => ({ id: r.id, expiresAt: r.expires_at }));
}
