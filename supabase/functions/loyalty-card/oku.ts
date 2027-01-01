// Kartı koduyla okur. Yalnız kartta görünen alanlar sorulur.

import { checkAccess } from '../_shared/entitlement.ts';
import { ownerSettings } from '../_shared/org.ts';
import { loyaltyCard, type CardSettings, type LoyaltyCard } from '../_shared/sadakatKarti.ts';
import type { Admin } from '../_shared/wa.ts';

const TOKEN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Kart; yoksa ya da salon kapattıysa null. İkisinin cevabı aynıdır.
 * Veritabanı okunamazsa hata fırlatır: müşteriye "kart yok" denmesin.
 */
export async function readLoyaltyCard(admin: Admin, token: unknown): Promise<LoyaltyCard | null> {
    if (typeof token !== 'string' || !TOKEN.test(token)) return null;

    const { data: customer, error } = await admin.from('customers')
        .select('organization_id, name, loyalty_stamps').eq('loyalty_token', token).maybeSingle();
    if (error) throw error;
    if (!customer) return null;

    const orgId = customer.organization_id as string;
    const { data: org, error: orgError } = await admin.from('organizations')
        .select('name, owner_id, slug, logo_url').eq('id', orgId).maybeSingle();
    if (orgError) throw orgError;

    const settings = await ownerSettings<CardSettings>(admin, orgId,
        'business_name, loyalty_enabled, loyalty_threshold, loyalty_reward', org?.owner_id ?? null);
    // Her salonun ayar satırı var; gelmediyse okunamamıştır.
    if (!settings) throw new Error('settings_unavailable');

    // Abonelik kapısı kartı KAPATMAZ: damga müşterinindir. Yalnız "Randevu al"
    // çıkmaz; o salonun randevu sayfası da kapalı.
    return loyaltyCard(customer, org, settings, (await checkAccess(admin, orgId)).ok);
}
