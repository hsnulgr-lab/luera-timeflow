import { firstGroup, groupsOf, type Client, type Clients, type Order } from '@/lib/musteriKartligi';
import { NEREDEN_KEYS, NEREDEN_LABEL, type NeredenKey } from '@/lib/nereden';
import { dayOff, localDay, longDay } from '@/lib/paketKarti';
import { jobOf, type Book } from '@/lib/seansBileti';

// Müşteri kartının sözleri ve küçük kuralları (çizim yok).

const CAME: Record<NeredenKey, string> = {
    instagram: 'Instagram’dan geldi', facebook: 'Facebook’tan geldi', tiktok: 'TikTok’tan geldi', google: 'Google’dan geldi', google_maps: 'Google Haritalar’dan geldi',
    web_sitesi: 'web sitesinden geldi', tavsiye: 'tavsiyeyle geldi', yoldan: 'yoldan geçerken geldi', diger: 'başka yerden geldi',
};
export const ORIGINS = NEREDEN_KEYS.map((key): [NeredenKey, string] => [key, NEREDEN_LABEL[key]]);
export const phoneShown = (k: Client, hidden: boolean): string => (!k.phone ? 'Telefonu yok' : hidden ? `${k.phone.slice(0, 4)} ••• •• ${k.phone.slice(-2)}` : k.phone);
/** Kapalı kartta ve listede tek sözcük. */
export const warningTag = (k: Client, hidden: boolean): string | null => {
    const word = k.health.length ? (/^kronik/iu.test(k.health[0]) ? 'Kronik' : 'Alerji') : k.pregnant ? 'Hamile' : null;
    return word && hidden ? 'Uyarı' : word;
};
export const infoText = (k: Client, hidden: boolean): string => {
    const l = [!hidden && k.skin && `${k.skin} cilt`, k.origin && CAME[k.origin], k.stop ? 'mesaj istemiyor' : k.permit === 'var' ? 'kampanya izni var' : k.permit === 'yok' ? 'kampanya izni yok' : 'kampanya izni sorulmadı', k.consent ? 'KVKK onayı var' : 'KVKK onayı yok'].filter(Boolean).join(', ');
    return l.charAt(0).toLocaleUpperCase('tr') + l.slice(1);
};
export const consentText = (k: Client, today: string): string | null => (k.consent
    ? `${longDay(dayOff(localDay(k.consent.at), today), today)}, ${k.consent.online ? 'online randevuda verdi' : 'salonda alındı'}` : null);
/** Bugünkü seansın sıradaki adımı; adı Seanslar sayfasındakiyle aynı. */
export const stepLabel = (book: Book, k: Client): string | null => (k.today ? jobOf(book, k.today)?.label ?? null : null);
/** Geri getirme açılınca seçili gelen: en acil grubun ilki. */
export const firstBack = (b: Clients): string | null => { const g = groupsOf(b); return g[firstGroup(g)][0]?.id ?? null; };

/** Geri getirme ya da Rehber'den dönünce kaldığı yer. */
export interface Place { top: number; order: Order; count: number }
export const START: Place = { top: 0, order: 'ad', count: 60 };
