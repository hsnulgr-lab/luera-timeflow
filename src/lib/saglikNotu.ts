import type { Customer } from '@/types';

// ── İşlemden önce bilinmesi gereken sağlık bilgisi ──────────────────────────
// Hamilelik gibi hizmet KAPATAN bayraklar serviceEligibility'de. Buradakiler
// hiçbir hizmeti kapatmaz ama uzman görmeden işleme başlamamalı.

type Fields = Pick<Customer, 'customFields'> | null | undefined;

/** Alana "yok" yazılmışsa boş sayılır; "yok" ile başlayan daha uzun yazı sayılmaz. */
const NOTHING = /^(?:alerji(?:si)?\s+)?(?:yok|hayır|hayir|bilmiyor|bilinmiyor|-+|\.+)[.!\s]*$/iu;

/** Müşteri alanındaki yazı; boşsa ya da "yok" denmişse boş metin. */
export function filledText(c: Fields, key: string): string {
    const v = c?.customFields?.[key];
    // İşaret kutusu olarak gelen eski kayıt da kaybolmasın
    const s = v === true ? 'var' : typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
    return s && !NOTHING.test(s) ? s : '';
}

/** Uyarı olarak gösterilecek satırlar: "Alerji: lateks", "Kronik: tansiyon". */
export function healthNotes(c: Fields): string[] {
    const out: string[] = [];
    const allergy = filledText(c, 'alerji');
    if (allergy) out.push(/alerji/iu.test(allergy) ? allergy : `Alerji: ${allergy}`);
    const chronic = filledText(c, 'kronik');
    if (chronic) out.push(/kronik/iu.test(chronic) ? chronic : `Kronik: ${chronic}`);
    return out;
}
