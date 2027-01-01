import type { SectorComms } from '@/lib/sectorProfiles';
import type { WaKind } from '@/services/whatsapp';
// Runtime import'lar göreli: tests/*.test.mjs '@/' takma adını çözemiyor.
import { greetingName } from '../../supabase/functions/_shared/booking/identity.ts';
import { buildRebookMessage, buildWinbackMessage } from '../services/waTemplates.ts';

// ── Müşteriye giden mesajlar ────────────────────────────────────────────────
// Buradan üç mesaj gider: özledik, randevu daveti, boş mesaj. Sunucunun kendi
// gönderdikleri (indirim, değerlendirme, Google yorumu…) yalnız kayıtta görünür.
// Metinlerin tek kaynağı waTemplates; burada yeni metin yazılmaz.

export type SendKind = 'ozledik' | 'randevu' | 'bos';
export type SentKind = SendKind | 'indirim' | 'yenileme' | 'kontrol' | 'puan' | 'google';

export const SEND_KINDS: SendKind[] = ['ozledik', 'randevu', 'bos'];
export const SEND: Record<SendKind, { name: string; button: string }> = {
    ozledik: { name: 'Özledik', button: 'Özledik mesajı' },
    randevu: { name: 'Randevu daveti', button: 'Randevuya davet' },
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

/** Sunucuya giden tür. "winback" panelden gönderilemez; özledik "manual" gider, gövdesinden tanınır. */
export const WA_KIND: Record<SendKind, WaKind> = { ozledik: 'manual', randevu: 'rebook', bos: 'manual' };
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
}
export const messageText = (kind: Exclude<SendKind, 'bos'>, m: MessageInput): string => (kind === 'ozledik'
    ? buildWinbackMessage({ customerName: m.customerName, businessName: m.businessName, comms: m.comms })
    : buildRebookMessage({ customerName: m.customerName, service: m.service || 'seans', businessName: m.businessName, note: m.rebookNote, bookingUrl: m.bookingUrl, comms: m.comms }));

/** Boş mesajın ilk satırı; hazır metinlerle aynı selam. */
export const helloLine = (customerName: string, comms?: SectorComms): string => `Merhaba ${greetingName(customerName)}${comms?.emoji ? ` ${comms.emoji}` : ''}`;

const money = (n: number) => `₺${Math.round(n).toLocaleString('tr-TR')}`;
/** Paketlerinin hesabı: boş mesajın içine yazılır, göndermeden düzeltilebilir. */
export const statementText = (hello: string, a: { total: number; paid: number; left: number }): string =>
    `${hello}\nPaket hesabınız: toplam ${money(a.total)}, ödenen ${money(a.paid)}, kalan ${money(a.left)}.${a.left > 0 ? '\n\nDilediğiniz zaman salonumuzdan ödeyebilirsiniz.' : ''}`;
