// ── Sektörün masaüstü yüzleri — TEK KAYNAK ───────────────────────────────────
// Takvim, Rezervasyonlar ve Müşteriler sayfalarının hangi tasarımla açılacağı.
// Önceden App.tsx'te üç ayrı `if (sector === 'kuafor')` vardı; ikinci bir sektör
// yüzü eklemek üç dosyada üç `if` daha demekti.
//
// Tabloda YALNIZ farklı olan sektör yazılır; kalan sektörler DEFAULT'a düşer.
// "14 sektör = 14 satır" tuzağı burada kapanıyor: bir sektörün kuaför yüzünü
// kullanması `berber: SALON` kadar kısa, gerçekten farklı bir iş akışı gerekince
// yeni bir yüz anahtarı açılır.
//
// Yüzlerin KENDİSİ (React bileşenleri) pages/sectorFaces.tsx'te; bu dosya saf
// kalır ki testler node ile doğrudan import edebilsin (bkz. cashSectorProfiles).

/** Bir sayfanın hangi tasarımla çizileceği. */
export type FaceKey = 'genel' | 'salon' | 'guzellik';

export interface CalendarProfile {
    calendar: FaceKey;
    reservations: FaceKey;
    customers: FaceKey;
    /**
     * Mobil takvim yüzü. Bugün tek yüz var; alan şimdiden burada dursun ki
     * sektöre özel bir mobil takvim geldiğinde App.tsx'e dokunulmasın.
     */
    mobileCalendar: FaceKey;
    /**
     * Randevu kartından açılan "ziyaret" ekranının yolu. Diş kliniğinde randevu
     * bir muayene kaydına bağlanır; MobileCalendar bunu `sector === 'dis'`
     * karşılaştırmasıyla yapıyordu — son sektör if'i de profile taşındı.
     * Tanımsızsa ziyaret ekranı yoktur.
     */
    visitRoute?: (reservationId: string) => string;
    /**
     * Takvimden ELLE açılan randevunun durumu.
     *
     * `pending` bazı sektörlerde bilerek kurulmuş bir iş akışı: diş ve sağlıkta
     * "Teyit bekliyor" (hasta aranacak), dövmede "talep". Güzellikte böyle bir
     * anlamı yok — salon kendi açtığı randevuyu onaylamak zorunda kalıyordu,
     * masaüstü onu sonsuza dek "Onay Bekliyor" gösterip "Gelmedi"ye hiç
     * düşürmüyordu, telefon ise onaylı sayıyordu (denetim A1, 2026-09-27;
     * düzeltme 2026-10-17). Güzellik panosu ve hızlı randevu zaten
     * `confirmed` yazıyor; takvim onlara uyar. Dış kanallar (randevu sayfası,
     * WhatsApp) bundan etkilenmez — onlar `booking_auto_confirm`a bakar.
     *
     * 2026-11-12 (mobil↔masaüstü uyum denetimi, Paket D): varsayılan da
     * `confirmed`. Telefonda onay akışı rafta ("Onayla" kapalı) ve telefon
     * `pending`'i onaylı sayıp 30 dk sonra "Gelmedi" gösteriyordu; masaüstü
     * aynı randevuyu sonsuza dek "Onay Bekliyor" tutuyordu. Elle açılan randevu
     * artık her sektörde onaylı. Online randevu / WhatsApp `pending` yolları
     * bu alana bakmaz, değişmedi.
     */
    manualStatus: 'pending' | 'confirmed';
}

const DEFAULT_PROFILE: CalendarProfile = {
    calendar: 'genel',
    reservations: 'genel',
    customers: 'genel',
    mobileCalendar: 'genel',
    manualStatus: 'confirmed',
};

const SALON: CalendarProfile = {
    ...DEFAULT_PROFILE,
    calendar: 'salon',
    reservations: 'salon',
    customers: 'salon',
};

export const CALENDAR_PROFILES: Record<string, CalendarProfile> = {
    kuafor: SALON,
    // Güzellikte müşteri ve rezervasyon yüzleri kendine özel; TAKVİM jenerik
    // kalıyor — kabin şeridi ve paket rozetiyle zaten sektöre bürünüyor
    // (bkz. 2.5 kararı).
    guzellik: { ...DEFAULT_PROFILE, customers: 'guzellik', reservations: 'guzellik', manualStatus: 'confirmed' },
    // Estetikte seansın yolu güzellikle aynı; sözleri ayrı (seansBileti · wordsFor).
    estetik: { ...DEFAULT_PROFILE, reservations: 'guzellik' },
    dis: {
        ...DEFAULT_PROFILE,
        visitRoute: (reservationId) => `/dental-visit/${encodeURIComponent(reservationId)}`,
    },
};

export function calendarProfileFor(sector?: string | null): CalendarProfile {
    return CALENDAR_PROFILES[sector || ''] ?? DEFAULT_PROFILE;
}
