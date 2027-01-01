import type { MenuItem } from '@/components/paketler/parcalar';
import type { Can, Client, ClientPatch, Clients, Debt } from '@/lib/musteriKartligi';
import type { SendKind } from '@/lib/musteriMesaji';
import type { SectorComms } from '@/lib/sectorProfiles';
import type { Offer } from '@shared/musteriIndirimi';

/** Açık kartın sağ yarısı: özet, mesaj yazma ya da bilgileri düzenleme. */
export type Mode = { k: 'ozet' } | { k: 'mesaj'; draft?: string } | { k: 'bilgi' };
export const SUMMARY: Mode = { k: 'ozet' };

export interface Ctx {
    b: Clients;
    /** Gün içi dakika */
    now: number;
    openId: string | null;
    narrow: boolean;
    /** Rehber'de kartın iki sütunu yan yana sığmıyor */
    tight: boolean;
    /** Ortak ekran: telefon, sağlık, not ve yorum gizli */
    hidden: boolean;
    mode: Mode;
    /** WhatsApp hattı bağlı: mesaj salonun hattından gider */
    waOn: boolean;
    can: Can;
    /** Puan cevabını okuyan zamanlayıcı açık: değerlendirme 1-5 puan sorar. Kapalıysa Google bağlantısı gider */
    asks: boolean;
    reviewUrl: string;
    businessName: string;
    comms: SectorComms;
    bookingUrl: string;
    rebookNote: string;
    skins: string[];
    open: (id: string | null) => void;
    setMode: (m: Mode) => void;
    menu: (from: Element, items: MenuItem[]) => void;
    more: (k: Client, from: Element) => void;
    /** Randevu ver: Yeni seans penceresi müşteri dolu açılır */
    book: (k: Client) => void;
    /** Bugünkü seansın sıradaki adımı */
    step: (k: Client) => void;
    send: (k: Client, kind: SendKind, text: string, offer?: Offer) => void;
    edit: (k: Client, patch: ClientPatch, text: string) => void;
    gift: (k: Client) => void;
    go: (path: string) => void;
    /** Borcu Kasa'da açar; ödeme yalnız orada alınır */
    pay: (d: Debt) => void;
}
