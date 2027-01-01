import type { SectorComms } from '@/lib/sectorProfiles';
import type { WaKind } from '@/services/whatsapp';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { greetingName } from '../../supabase/functions/_shared/booking/identity.ts';
import { DISCOUNT_DAYS, type Offer } from '../../supabase/functions/_shared/musteriIndirimi.ts';
import { buildDiscountLine, buildRebookMessage, buildReviewMessage, buildSatisfactionMessage, buildWinbackMessage } from '../services/waTemplates.ts';

// ── Müşteriye giden mesajlar ────────────────────────────────────────────────
// Buradan beş mesaj gider. Sunucunun kendiliğinden gönderdikleri (paket
// yenileme, bakım hatırlatması…) yalnız kayıtta görünür. Metinlerin tek kaynağı
// waTemplates; burada yeni metin yazılmaz.
//
// Değerlendirme tek düğmedir. Cevabı okuyan zamanlayıcı açıksa 1-5 puan sorulur
// ve Google bağlantısı puandan sonra kendiliğinden gider; kapalıysa bağlantı
// doğrudan gider. Herkese aynı çalışır: Google, yalnız memnun müşteriden yorum
// istemeyi yasaklıyor.

export type SendKind = 'ozledik' | 'indirim' | 'randevu' | 'puan' | 'bos';
export type SentKind = SendKind | 'yenileme' | 'kontrol' | 'google';

export const SEND_KINDS: SendKind[] = ['ozledik', 'indirim', 'randevu', 'puan', 'bos'];
export const SEND: Record<SendKind, { name: string; button: string }> = {
    ozledik: { name: 'Özledik', button: 'Özledik mesajı' },
    indirim: { name: 'İndirim', button: 'İndirim gönder' },
    randevu: { name: 'Randevu daveti', button: 'Randevuya davet' },
    puan: { name: 'Değerlendirme', button: 'Değerlendirme iste' },
    bos: { name: 'Boş mesaj', button: 'Mesaj yaz' },
};
export const SENT: Record<SentKind, string> = {
    ozledik: 'Özledik mesajı', randevu: 'Randevu daveti', bos: 'Mesaj', indirim: 'İndirim kodu',
    yenileme: 'Paket yenileme', kontrol: 'Bakım hatırlatması', puan: 'Değerlendirme isteği', google: 'Google yorum daveti',
};
/** Tanıtım sayılanlar: izin sorulur, bir günde ikincisi gitmez. */
export const isPromo = (k: SentKind): boolean => k !== 'bos' && !isFeedback(k);
/** Değerlendirme istekleri "müşteriye yazıldı" sayılmaz; her ziyaretten sonra kendiliğinden gider. */
export const isFeedback = (k: SentKind): boolean => k === 'puan' || k === 'google';

/** Sunucuya giden tür. `asks`: puan cevabını okuyan zamanlayıcı açık. */
export const waKindOf = (kind: SendKind, asks: boolean): WaKind =>
    ({ ozledik: 'winback', indirim: 'winback', randevu: 'rebook', puan: asks ? 'satisfaction' : 'review', bos: 'manual' } as const)[kind];
/** Mesaj kaydından okunacak türler; randevu onayı ve hatırlatmalar müşteriye yazmak sayılmaz. */
export const LOG_KINDS = ['winback', 'renewal', 'recall', 'rebook', 'satisfaction', 'review', 'manual', 'ai_draft'];
export function sentKind(kind: string, body?: string | null): SentKind | null {
    const text = body ?? '';
    if (kind === 'winback') return /indirim/iu.test(text) ? 'indirim' : 'ozledik';
    if (kind === 'manual' || kind === 'ai_draft') return /özledik/iu.test(text) ? 'ozledik' : 'bos';
    return ({ renewal: 'yenileme', recall: 'kontrol', rebook: 'randevu', satisfaction: 'puan', review: 'google' } as Record<string, SentKind>)[kind] ?? null;
}

export interface MessageInput {
    customerName: string;
    /** Son yaptırdığı işlem */
    service?: string;
    businessName: string;
    comms?: SectorComms;
    /** Online randevu sayfası; yoksa "yazmanız yeterli" denir */
    bookingUrl?: string;
    /** Ayarlar'daki teşvik satırı; kendiliğinden giden davette de yazar */
    rebookNote?: string;
    offer?: Offer;
    /** Son ziyaretinden bu yana geçen gün */
    gone?: number;
    asks?: boolean;
    reviewUrl?: string;
}
/** Hazır metin bugünkü ziyaret için yazılı; daha eskisinde gününü söylemez. */
const visitDay = (text: string, gone: number) => (gone < 1 ? text : text.replace('Bugünkü ziyaretiniz', gone === 1 ? 'Dünkü ziyaretiniz' : 'Ziyaretiniz'));
export function messageText(kind: Exclude<SendKind, 'bos'>, m: MessageInput): string {
    const who = { customerName: m.customerName, businessName: m.businessName, comms: m.comms };
    if (kind === 'randevu') return buildRebookMessage({ ...who, service: m.service || 'seans', note: m.rebookNote, bookingUrl: m.bookingUrl });
    if (kind === 'puan') return visitDay(m.asks ? buildSatisfactionMessage({ ...who, sameDay: true }) : buildReviewMessage({ ...who, reviewUrl: m.reviewUrl ?? '' }), m.gone ?? 0);
    return buildWinbackMessage(who) + (kind === 'indirim' && m.offer ? buildDiscountLine(m.offer.percent, DISCOUNT_DAYS, m.offer.code) : '');
}

/** Boş mesajın ilk satırı; hazır metinlerle aynı selam. */
export const helloLine = (customerName: string, comms?: SectorComms): string => `Merhaba ${greetingName(customerName)}${comms?.emoji ? ` ${comms.emoji}` : ''}`;

const money = (n: number) => `₺${Math.round(n).toLocaleString('tr-TR')}`;
/** Paketlerinin hesabı: boş mesajın içine yazılır, göndermeden düzeltilebilir. */
export const statementText = (hello: string, a: { total: number; paid: number; left: number }): string =>
    `${hello}\nPaket hesabınız: toplam ${money(a.total)}, ödenen ${money(a.paid)}, kalan ${money(a.left)}.${a.left > 0 ? '\n\nDilediğiniz zaman salonumuzdan ödeyebilirsiniz.' : ''}`;
