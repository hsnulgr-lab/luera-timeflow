import type { StaffRole } from '@/lib/staffPermissions';
import type { NeredenKey } from '@/lib/nereden';

export type { StaffRole } from '@/lib/staffPermissions';
export type { NeredenKey } from '@/lib/nereden';

export interface Reservation {
    id: string;
    customerId: string;
    customerName: string;
    customerPhone: string;
    customerEmail?: string;
    date: string;
    startTime: string;
    endTime: string;
    service: string;
    serviceColor?: string;
    status: 'pending' | 'confirmed' | 'cancelled' | 'completed';
    notes?: string;
    createdAt: string;
    updatedAt?: string;
    reminder24hSent?: boolean;
    reminder2hSent?: boolean;
    staffId?: string;
    staffName?: string;
    staffColor?: string;
    recurrenceRule?: 'weekly' | 'monthly';
    recurrenceUntil?: string;   // YYYY-MM-DD
    source?: 'manual' | 'booking' | 'leadflow' | 'whatsapp';
    isPaid?: boolean;
    customerArrivedAt?: string;   // Resepsiyon "Müşteri Geldi" dedi — personele push gider, hizmet başlamaz
    noShowAt?: string | null;   // Müdür "Gelmedi" dedi (098) — geldi damgası yoksa randevu gelmedi sayılır; null = damgayı kaldır
    /** 24 saat hatırlatmasına müşterinin cevabı (085): 'yes' gelirim, 'no' gelemem. Yalnız okunur. */
    customerConfirm?: 'yes' | 'no';
    arrivedAt?: string;   // "Başladı" zaman damgası (confirmed → hizmette); süre başlangıcı
    serviceEndedAt?: string;   // "Bitti" zaman damgası — süre durdu, adisyon kontrol/kasa aşaması
    adisyonItems?: AdisyonItem[];   // Hizmet sırasında canlı eklenen kalemler (malzeme/ürün/ek hizmet)
    groupId?: string;   // Çoklu hizmet booking'i — aynı ziyaretin satırları bu id'yi paylaşır
    customFields?: Record<string, string | number | boolean>;   // sektöre özel alanlar — 050
    resourceId?: string;   // fiziksel kaynak bağı (oda/koltuk/ünite…) — 051
    resourceName?: string; // görüntüleme için (join'den)
    endDate?: string;      // çok günlük rezervasyon bitişi (YYYY-MM-DD; yoksa tek gün) — 052
    origin?: NeredenKey;   // müşteri nereden geldi — bu ziyaretin izi (135); `source` kanaldır, bu değil
    originMeta?: Record<string, unknown>;   // temizlenmiş ham iz (utm, tıklama kimliği…) — 135
}

// ── Genel Kaynak (051) — koltuk/oda/ünite/kabin; masalardan (tables) ayrı ────
export interface Resource {
    id: string;
    organizationId: string;
    type: string;        // sektör profili resourceTypes'tan (Oda/Koltuk/Ünite…)
    name: string;
    capacity: number;    // >1 = aynı slota çok randevu (grup dersi)
    isActive: boolean;
    sort: number;
    createdAt: string;
}

// Adisyon satır kalemi — hizmet sırasında canlı eklenir, randevuya kalıcı yazılır.
// Temel hizmet ücreti ayrı (settings.services'ten); burada yalnızca ekstralar tutulur.
export interface AdisyonItem {
    id: string;
    name: string;
    price: number;
    kind: 'product' | 'material' | 'extra'; // satış ürünü, işlem sarfı veya ek hizmet
    productId?: string;           // katalog ürünüyse raporlama/gelecek stok bağı
    serviceId?: string;           // ek hizmetse sunucu kataloğu bağı
    qty?: number;                 // işlem sarfında stoktan düşecek miktar
}

export interface Customer {
    id: string;
    name: string;
    phone: string;
    email?: string;
    totalReservations: number;
    lastVisit?: string;
    nextAppointment?: string;
    nextAppointmentTime?: string;
    notes?: string;
    loyaltyStamps?: number;   // Dijital müşteri kartı — biriken damga
    customFields?: Record<string, string | number | boolean>;   // sektöre özel alanlar — 050
    recallDate?: string;      // bir sonraki kontrol çağrısı (diş sektörü) — 056
    origin?: NeredenKey | null;   // nereden geldi — ilk temas, müşteri açılırken yazılır (135)
    waOptOut?: boolean;       // WhatsApp'tan "DUR" yazdı: mesaj gitmez (sunucu da göndermez)
    createdAt: string;
}

export interface WorkingHours {
    day: number;
    dayName: string;
    start: string;
    end: string;
    isOff: boolean;
}

export interface Service {
    id: string;
    name: string;
    duration: number;
    color: string;
    price?: number;
    recallDays?: number;   // hizmet bazlı dönüş periyodu (gün) — 067; boşsa sektör varsayılanı
    recipe?: ServiceRecipeLine[];  // işlemde tüketilen sarf malzemesi — 074/stok
    /**
     * Uygunluk etiketleri — hizmetin NE olduğunu söyler, kime yasak olduğunu
     * değil. Yasak eşleşmesi sektör profilindeki riskFlags'te yaşar
     * (bkz. lib/serviceEligibility). Örn. ['lazer'] etiketli bir hizmet,
     * güzellikte hamilelik bayrağı olan müşteriye kapatılır.
     */
    tags?: string[];
    /** Kısa açıklama; WhatsApp asistanı sorulursa anlatır (138). */
    description?: string;
    /** Müşterinin gelmeden önce yapması gereken; onay + 24 saat hatırlatmasına eklenir (138). */
    prepNote?: string;
}

/** Bir hizmetin standart sarf tüketimi: "Dip boya = 60ml boya + 60ml oksidan". */
export interface ServiceRecipeLine {
    productId: string;
    quantity: number;      // ürünün kendi biriminde (ml, gr, adet)
}

export interface Settings {
    businessName: string;
    workingHours: WorkingHours[];
    services: Service[];
    webhookUrl?: string;
    slotDuration: number;
    sector?: string;
    managerPin?: string;   // Mobil Yönetici Modu girişi (SHA-256 hash; opsiyonel)
    loyaltyEnabled?: boolean;    // Dijital müşteri kartı açık mı
    loyaltyThreshold?: number;   // Kaç ziyarette 1 ödül (vars. 10)
    loyaltyReward?: string;      // Ödül metni (vars. "Ücretsiz hizmet")
    rebookEnabled?: boolean;     // Sıradaki randevu otomasyonu açık mı
    rebookNote?: string;         // Teşvik satırı (ör. "%10 erken rezervasyon indirimi")
    arrivalToleranceMin?: number; // "Gelmedi" eşiği (dk) — sonrası 'Gelmedi' (vars. 30, NO_SHOW_AFTER_MIN)
}

export interface Staff {
    id: string;
    organizationId: string;
    name: string;
    role: StaffRole;
    specialty?: string;
    phone?: string;
    email?: string;
    color: string;
    workingHours?: WorkingHours[];
    isActive: boolean;
    pin?: string;        // Personel Modu girişi için (SHA-256 hash; opsiyonel)
    /** Ciro primi yüzdesi (0–100). 0 = prim yok. Tutar payments'tan türetilir — 073 */
    commissionRate?: number;
    createdAt: string;
}

export interface StaffTimeOff {
    id: string;
    staffId: string;
    organizationId: string;
    date: string;        // YYYY-MM-DD
    reason?: string;
    createdAt: string;
}

export interface CustomerPackage {
    id: string;
    organizationId: string;
    customerId: string;
    name: string;
    totalSessions: number;
    usedSessions: number;
    createdAt: string;
}

export interface WaitlistEntry {
    id: string;
    organizationId: string;
    customerName: string;
    customerPhone: string;
    serviceId?: string;
    preferredDate?: string;   // YYYY-MM-DD
    notes?: string;
    status: 'waiting' | 'notified' | 'fulfilled' | 'cancelled';
    notifiedAt?: string;
    createdAt: string;
}

export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'other';
export type PaymentType = 'service' | 'product' | 'other';

export interface Payment {
    id: string;
    organizationId: string;
    customerId?: string;
    reservationId?: string;
    productId?: string;
    staffId?: string;
    treatmentPlanId?: string;
    installmentId?: string;
    createdBy?: string;
    type: PaymentType;
    description?: string;
    amount: number;
    /** Tahsilatın ürün payı (162); boş = bilinmiyor (eski kayıt). */
    productAmount?: number;
    method: PaymentMethod;
    paidAt: string;
    createdAt: string;
    /** Bu kayıt bir düzeltmeyse yerine geçtiği kaydın kimliği (111). */
    correctedFrom?: string;
}

// ── Gider (080) ─────────────────────────────────────────────────────────────
// Kâr hesabının eksik yarısı: payments parayı gelirken, expenses giderken
// kaydeder. Tekrarlı gider (kira, maaş) TEK satırdır; aylara yayma işi raporda
// yapılır — bkz. src/lib/expenses.ts.
export type ExpenseCategory =
    | 'kira' | 'personel' | 'malzeme' | 'fatura' | 'vergi' | 'pazarlama' | 'bakim' | 'diger';

export interface Expense {
    id: string;
    organizationId: string;
    category: ExpenseCategory;
    description?: string;
    amount: number;
    method: PaymentMethod;
    /** Giderin günü; tekrarlıda ilk geçerli olduğu ay (YYYY-MM-DD). */
    spentOn: string;
    /** 'monthly' = her ay tekrarlar. Boş = tek seferlik. */
    recurrence?: 'monthly';
    /** Tekrarın bittiği tarih; boş = sürüyor. */
    endedOn?: string;
    staffId?: string;
    supplier?: string;
    createdBy?: string;
    createdAt: string;
}

// Tedavi planı — çok seanslı tedavilerin (örn. kanal tedavisi) toplam ücreti
// tek planda tutulur; taksitler mevcut Payment kayıtlarına (treatmentPlanId ile)
// bağlanır, ayrı bir finansal defter açılmaz.
// proposed = hastaya sunulmuş ama henüz onaylanmamış teklif (bakiyeye yazılmaz);
// active = hasta onayladı, tedavi sürüyor — 063
export type TreatmentPlanStatus = 'proposed' | 'active' | 'completed' | 'cancelled';
export interface TreatmentPlan {
    id: string;
    customerId: string;
    title: string;
    totalAmount: number;
    status: TreatmentPlanStatus;
    staffId?: string;
    reservationId?: string;
    encounterId?: string;
    createdBy?: string;
    notes?: string;
    createdAt: string;
    // 064: çok seanslı tedavi — eski satırlar 1 seans kabul edilir
    sessionCount: number;
    sessionsDone: number;
}

// Hasta ziyareti / muayene omurgası — 062. Bir randevu tenant içinde en
// fazla bir encounter'a bağlanır; klinik notlar ve işlemler bu kaydı izler.
export type PatientEncounterVisitType =
    | 'examination'
    | 'treatment'
    | 'control'
    | 'emergency'
    | 'consultation'
    | 'other';

export type PatientEncounterStatus =
    | 'scheduled'
    | 'checked_in'
    | 'in_progress'
    | 'completed'
    | 'cancelled';

export interface PatientEncounter {
    id: string;
    organizationId: string;
    customerId: string;
    reservationId?: string;
    attendingStaffId?: string;
    visitType: PatientEncounterVisitType;
    status: PatientEncounterStatus;
    reasonForVisit?: string;
    chiefComplaint?: string;
    diagnosis?: string;
    clinicalNotes?: string;
    checkedInAt?: string;
    startedAt?: string;
    completedAt?: string;
    cancelledAt?: string;
    createdBy?: string;
    updatedBy?: string;
    createdAt: string;
    updatedAt: string;
    metadata: Record<string, unknown>;
}

export type ClinicalProcedureCategory = 'finding' | 'existing' | 'treatment';
export type ClinicalProcedureStatus =
    | 'recorded'
    | 'planned'
    | 'in_progress'
    | 'completed'
    | 'cancelled';

export interface ClinicalProcedure {
    id: string;
    organizationId: string;
    customerId: string;
    encounterId?: string;
    reservationId?: string;
    treatmentPlanId?: string;
    sourceDentalRecordId?: string;
    category: ClinicalProcedureCategory;
    status: ClinicalProcedureStatus;
    procedureCode?: string;
    title: string;
    toothNumber?: number;
    surfaces: ToothSurface[];
    clinicalNote?: string;
    performedByStaffId?: string;
    performedAt?: string;
    createdBy?: string;
    updatedBy?: string;
    createdAt: string;
    updatedAt: string;
    metadata: Record<string, unknown>;
}

// Periodontal cep haritası — diş başına 6 nokta (DB/B/MB · DL/L/ML). Cep
// derinliği ve sondalamada kanama (BOP) klinik takibin temeli. Diş başına
// en güncel ölçüm tutulur (upsert). — 063
export type PerioSite = 'db' | 'b' | 'mb' | 'dl' | 'l' | 'ml';
export const PERIO_SITES: PerioSite[] = ['db', 'b', 'mb', 'dl', 'l', 'ml'];
export interface PerioTooth {
    id: string;
    organizationId: string;
    customerId: string;
    toothNumber: number;
    pocketDepth: (number | null)[];   // 6 nokta, mm (PERIO_SITES sırası)
    recession: (number | null)[];     // 6 nokta, mm
    bleeding: boolean[];              // 6 nokta, sondalamada kanama
    mobility?: number;               // 0-3 diş sallanması
    note?: string;
    measuredBy?: string;
    createdAt: string;
    updatedAt: string;
}

export type InstallmentCadence = 'weekly' | 'monthly';
export interface TreatmentInstallment {
    id: string;
    organizationId: string;
    customerId: string;
    treatmentPlanId: string;
    sequenceNo: number;
    dueDate: string;
    amount: number;
    createdAt: string;
}

export interface Product {
    id: string;
    organizationId: string;
    name: string;
    price: number;
    category?: string;   // menü gruplaması (Yemek/İçecek/Tatlı…) — 043
    isActive: boolean;
    createdAt: string;
    // ── Depo alanları (074) — migration yoksa varsayılanlarla gelir
    kind?: ProductKind;   // satılık / sarf malzemesi
    unit?: string;        // adet, ml, gr…
    cost?: number;        // birim maliyet
    threshold?: number;   // kritik eşik (0 = uyarı üretme)
    parLevel?: number;    // hedef (dolu raf) seviyesi
    tracksStock?: boolean;
    // ── Kap, barkod, son tarih (158)
    packName?: string;    // şişe, tüp, kutu… boşsa tek tek alınır
    packSize?: number;    // bir kapta kaç birim var
    barcode?: string;
    expiresOn?: string;   // YYYY-MM-DD
}

export type ProductKind = 'retail' | 'consumable';

// Stok defteri — miktar bu satırların toplamıdır, ayrıca saklanmaz (074)
export type StockMovementType = 'in' | 'sale' | 'usage' | 'waste' | 'count';

export interface StockMovement {
    id: string;
    organizationId: string;
    productId: string;
    type: StockMovementType;
    delta: number;        // giriş +, çıkış −
    note?: string;
    reservationId?: string;
    paymentId?: string;
    createdAt: string;
    /** Geçmiş günün seansı sonradan bitirildiyse o günün sonu (158). */
    happenedAt?: string;
}

// ── Modül Switch Sistemi (organizations.modules) ──────────────────────────────
export type ModuleKey = 'randevu' | 'personel' | 'hizmet' | 'kasa' | 'masa' | 'analiz' | 'sira';

export type QueueStatus = 'waiting' | 'called' | 'served' | 'left';
export interface QueueEntry {
    id: string;
    organizationId: string;
    customerName: string;
    customerPhone?: string;
    partySize: number;
    service?: string;
    staffId?: string;
    status: QueueStatus;
    joinedAt: string;
    calledAt?: string;
    notes?: string;
}
export type Modules = Record<ModuleKey, boolean>;

// ── Restoran Masa Modülü (randevu sisteminden ayrı) ───────────────────────────
export interface Table {
    id: string;
    organizationId: string;
    name: string;
    capacity: number;
    zone: string;
    isActive: boolean;
    createdAt: string;
}

export type TableReservationStatus = 'reserved' | 'seated' | 'completed' | 'cancelled';

// Masa adisyon kalemi — randevu AdisyonItem'ından AYRI (adet dahil). 043
export interface MasaAdisyonItem {
    id: string;
    name: string;
    price: number;   // birim fiyat
    qty: number;
    kind: 'product' | 'extra';   // menü ürünü mü, serbest ekstra mı
}

export interface TableReservation {
    id: string;
    organizationId: string;
    tableId: string;
    customerName: string;
    customerPhone?: string;
    customerId?: string;  // müşteri kartı bağı (LTV/geçmiş) — 042
    staffId?: string;     // garson ataması (opsiyonel) — 042
    adisyonItems?: MasaAdisyonItem[];  // masa adisyonu (menü kalemleri) — 043
    seatedAt?: string;   // masaya oturuldu (status→seated) zaman damgası — 044
    partySize: number;
    date: string;        // YYYY-MM-DD
    startTime: string;   // HH:MM
    endTime?: string;    // HH:MM (tahmini, opsiyonel)
    status: TableReservationStatus;
    isPaid?: boolean;    // Tamamlandı ama ödeme henüz alınmadı mı (garson "Kasaya Gönder") — 049
    notes?: string;
    createdAt: string;
}

export type CalendarView = 'month' | 'week' | 'day';

export interface TimeSlot {
    time: string;
    available: boolean;
    reservation?: Reservation;
}

// Diş şeması — FDI numaralandırma (11-48). Append-only log: bir dişin güncel
// durumu, o diş için en son eklenen kayıttır (geçmiş korunur).
export type DentalStatus = 'saglam' | 'curuk' | 'dolgu' | 'kanal' | 'kron' | 'implant' | 'cekildi';
// Diş yüzeyleri (MODBL): Mesial, Oklüzal, Distal, Bukkal, Lingual — 056
export type ToothSurface = 'M' | 'O' | 'D' | 'B' | 'L';
export type DentalRecordType = 'existing' | 'planned';
export interface DentalRecord {
    id: string;
    customerId: string;
    toothNumber: number;
    status: DentalStatus;
    surfaces: ToothSurface[];        // boş = tüm diş (kron/implant/çekildi vb.)
    recordType: DentalRecordType;    // planned = tedavi planındaki işlem — 056
    treatmentPlanId?: string;
    encounterId?: string;
    reservationId?: string;
    createdBy?: string;
    note?: string;
    staffId?: string;
    createdAt: string;
}
