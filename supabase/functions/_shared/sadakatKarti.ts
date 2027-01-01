// Müşterinin gördüğü sadakat kartı — /kart/<kod>.
//
// Bağlantı giriş istemez; kodu bilen herkes açar. Bu yüzden dışarı yalnız
// kartın üstünde yazanlar çıkar: salonun adı ve logosu, müşterinin ilk adı,
// damga, hediye, online randevu adresi. Telefon, not, alerji, borç, geçmiş ve
// müşterinin kimliği ÇIKMAZ (tests/sadakat-karti.test.mjs listeyi sabitler).
//
// Saf modül: sayfa ve testler doğrudan import eder. Okuma loyalty-card/oku.ts'te.

import { isPlaceholderName } from './booking/identity.ts';

export interface LoyaltyCard {
    salon: string;
    logoUrl: string | null;
    /** İlk ad; yer tutucu ("Geçici") ya da boşsa null. */
    name: string | null;
    stamps: number;
    need: number;
    reward: string;
    /** Online randevu adresi; salon randevu almıyorsa null, düğme çıkmaz. */
    bookSlug: string | null;
}

export interface CardCustomer { name: string | null; loyalty_stamps: number | null }
export interface CardOrg { name: string | null; slug: string | null; logo_url: string | null }
export interface CardSettings {
    business_name: string | null;
    loyalty_enabled: boolean | null;
    loyalty_threshold: number | null;
    loyalty_reward: string | null;
}

const firstName = (full: string | null): string | null => {
    if (isPlaceholderName(full)) return null;
    const first = String(full).trim().split(/\s+/)[0];
    return first.charAt(0).toLocaleUpperCase('tr') + first.slice(1);
};

/** Kartın üstünde yazanlar; salon kartı kapattıysa null. */
export function loyaltyCard(customer: CardCustomer, org: CardOrg | null, settings: CardSettings, canBook: boolean): LoyaltyCard | null {
    if (!settings.loyalty_enabled) return null;
    const need = Math.max(1, settings.loyalty_threshold ?? 10);
    return {
        salon: settings.business_name || org?.name || 'İşletme',
        logoUrl: org?.logo_url || null,
        name: firstName(customer.name),
        stamps: Math.min(need, Math.max(0, customer.loyalty_stamps ?? 0)),
        need,
        reward: settings.loyalty_reward || 'Ücretsiz hizmet',
        bookSlug: canBook && org?.slug ? org.slug : null,
    };
}
