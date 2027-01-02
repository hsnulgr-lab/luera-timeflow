import { useState, useEffect, useCallback, useRef, useMemo, createContext, useContext } from 'react';
import { toast } from 'sonner';
import { commsForSector, profileForSector } from '@/lib/sectorProfiles';
import { supabase } from '@/lib/supabase';
import { orgOwnerId } from '@/lib/ownerSettings';
import { loadFailed, useOnReconnect } from '@/lib/baglantiUyarisi';
import { useAuth } from '@/contexts/AuthContext';
import { useModuleGate } from '@/hooks/useModules';
import { readCache, writeCache } from '@/lib/swrCache';
import { getReservationConflictError } from '@/lib/reservationErrors';
import { todayISO, toISODate } from '@/utils/date';
import { buildConfirmationMessage, buildRebookMessage } from '@/services/waTemplates';

import { sendWhatsApp, lastProxyError, WA_FAIL_TEXT } from '@/services/whatsapp';
import { DEFAULT_ARRIVAL_TOLERANCE_MIN, didBecomeClosed, recallDaysFor } from '@/lib/appointmentFlow';
import type { Reservation, Settings, Service, ServiceRecipeLine } from '@/types';
import { readAllPages } from '@/lib/sayfaliOku';
import { changedSettingsColumns, dedupeByName, mergeSettingsFields, pickColumnFields, planServiceWrites, servicesChanged, settingsColumnsOf } from '@/lib/ayarYazimi';

/*
 * HİZMET REÇETESİ — 2026-10-19'a kadar HİÇ KAYDEDİLMİYORDU.
 *
 * Ayarlar → Hizmetler'de reçete girilebiliyordu ama ne okuma ne yazma
 * `recipe`'ye dokunuyordu ve tabloda kolon yoktu: girilen reçete sayfa
 * yenilenince kayboluyor, stoktan hiçbir şey düşmüyordu. Kolon göç 122 ile
 * geldi (`services.recipe jsonb`).
 *
 * Göç çalışmadan masaüstü yayına çıkarsa hizmet kaydı DURMASIN: kolon yok
 * hatasında (PGRST204 / 42703) reçetesiz yeniden yazılır, bu oturumda bir
 * daha denenmez ve çağıran "reçete kaydedilemedi" der (`recipeUnsaved`).
 */
let recipeColumn: boolean | null = null;

function isMissingRecipeColumn(error: { code?: string; message?: string }): boolean {
    return (error.code === 'PGRST204' || error.code === '42703') && /recipe/i.test(error.message ?? '');
}

/**
 * Hizmet notları (138: description, prep_note) — reçeteyle aynı emniyet: göç
 * çalışmadan masaüstü yayına çıkarsa hizmet kaydı durmasın, notsuz yazılsın.
 */
let notesColumns: boolean | null = null;

function isMissingNotesColumn(error: { code?: string; message?: string }): boolean {
    return (error.code === 'PGRST204' || error.code === '42703') && /description|prep_note/i.test(error.message ?? '');
}

function notesRow(s: Service): Record<string, string | null> {
    if (notesColumns === false) return {};
    return { description: s.description?.trim() || null, prep_note: s.prepNote?.trim() || null };
}

/** Bu oturumda not sütunları bulunamadıysa true — Ayarlar uyarı yazar. */
export function notesUnsaved(): boolean {
    return notesColumns === false;
}

/** Bu oturumda reçete sütunu bulunamadıysa true — Ayarlar uyarı yazar. */
export function recipeUnsaved(): boolean {
    return recipeColumn === false;
}

function recipeOf(raw: unknown): ServiceRecipeLine[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const lines = raw
        .filter((l): l is { productId: unknown; quantity: unknown } => !!l && typeof l === 'object')
        .map((l) => ({ productId: String(l.productId ?? ''), quantity: Number(l.quantity) || 0 }))
        .filter((l) => l.productId);
    return lines.length > 0 ? lines : undefined;
}

/** `services` satırı → Service (yükleme ve kayıt sonrası yenileme aynı eşlemeyi kullanır). */
function mapServiceRow(s: any): Service {
    return {
        id: s.id,
        name: s.name,
        duration: s.duration,
        color: s.color,
        price: s.price ? Number(s.price) : undefined,
        recallDays: s.recall_days ? Number(s.recall_days) : undefined,
        // 076 uygulanmadıysa kolon yoktur — hizmet etiketsiz kabul edilir ve
        // kontrendikasyon ad eşleşmesine düşer (bkz. lib/serviceEligibility).
        tags: Array.isArray(s.tags) && s.tags.length > 0 ? (s.tags as string[]) : undefined,
        recipe: recipeOf(s.recipe),
        description: typeof s.description === 'string' && s.description.trim() ? s.description : undefined,
        prepNote: typeof s.prep_note === 'string' && s.prep_note.trim() ? s.prep_note : undefined,
    };
}

// Renkler Luera paletinden (src/utils/palette.ts) — tasarımla uyumlu, sıcak tonlar
const defaultServices: Service[] = [
    { id: '1', name: 'Genel Randevu', duration: 30, color: '#FF5A1F' }, // turuncu
    { id: '2', name: 'Konsültasyon', duration: 60, color: '#8E70B2' }, // erik
    { id: '3', name: 'Kontrol', duration: 15, color: '#3F9D9A' },      // teal
    { id: '4', name: 'Tedavi', duration: 45, color: '#E8973C' },       // amber
    { id: '5', name: 'Toplantı', duration: 90, color: '#CB5E84' },     // gül
];

/**
 * Dokunulmamış yer tutucu mu? Hizmeti olmayan işletmede ayarlar
 * `defaultServices`'i taşır; Ayarlar'ın HERHANGİ bir bölümü kaydedince
 * `updateSettings` onları yeni hizmet sanıp veritabanına yazıyordu
 * (Kurulum v2 bulgusu, 2026-10-30). Kullanıcı birini düzenlediyse artık
 * onun hizmetidir — yazılır.
 */
export function isUntouchedPlaceholder(s: Service): boolean {
    const d = defaultServices.find((x) => x.id === s.id);
    return !!d && s.name === d.name && s.duration === d.duration && s.color === d.color && !s.price;
}

const defaultSettings: Settings = {
    businessName: 'Luera TimeFlow',
    workingHours: [
        { day: 0, dayName: 'Pazar', start: '09:00', end: '18:00', isOff: true },
        { day: 1, dayName: 'Pazartesi', start: '09:00', end: '18:00', isOff: false },
        { day: 2, dayName: 'Salı', start: '09:00', end: '18:00', isOff: false },
        { day: 3, dayName: 'Çarşamba', start: '09:00', end: '18:00', isOff: false },
        { day: 4, dayName: 'Perşembe', start: '09:00', end: '18:00', isOff: false },
        { day: 5, dayName: 'Cuma', start: '09:00', end: '18:00', isOff: false },
        { day: 6, dayName: 'Cumartesi', start: '10:00', end: '15:00', isOff: false },
    ],
    services: defaultServices,
    slotDuration: 30,
};

/** `settings` satırı → Settings (yükleme ve kilit çakışmasında yeniden okuma aynı eşlemeyi kullanır). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function settingsFromRow(row: any, services: Service[]): Settings {
    return {
        businessName: row.business_name,
        workingHours: row.working_hours || defaultSettings.workingHours,
        services,
        slotDuration: row.slot_duration,
        webhookUrl: row.webhook_url || undefined,
        sector: row.sector || 'genel',
        managerPin: row.manager_pin || undefined,
        loyaltyEnabled: row.loyalty_enabled ?? false,
        loyaltyThreshold: row.loyalty_threshold ?? 10,
        loyaltyReward: row.loyalty_reward || 'Ücretsiz hizmet',
        rebookEnabled: row.rebook_enabled ?? false,
        rebookNote: row.rebook_note || '',
        arrivalToleranceMin: row.arrival_tolerance_min ?? undefined,
    };
}

function timeToMinutes(time: string): number {
    if (!time || !time.includes(':')) return 0;
    const [h, m] = time.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return 0;
    return h * 60 + m;
}

function normalizeCustomerPhone(phone?: string): string {
    return (phone || '').replace(/\s+/g, '').trim();
}

type ReservationCustomerInput = Pick<Reservation, 'customerId' | 'customerName' | 'customerPhone' | 'customerEmail' | 'origin'>;

/** Ana listenin başladığı gün: son 90 gün okunur, öncesi yalnız istenince. */
export function reservationCutoff(): string {
    const d = new Date();
    d.setDate(d.getDate() - 90);
    return d.toISOString().slice(0, 10);
}

export function mapDbReservation(row: any): Reservation {
    return {
        id: row.id,
        customerId: row.customer_id || '',
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        customerEmail: row.customer_email || undefined,
        date: row.date,
        startTime: row.start_time?.slice(0, 5) || row.start_time,
        endTime: row.end_time?.slice(0, 5) || row.end_time,
        service: row.service,
        serviceColor: row.service_color || '#CCFF00',
        status: row.status,
        notes: row.notes || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at || undefined,
        reminder24hSent: row.reminder_24h_sent ?? false,
        reminder2hSent: row.reminder_2h_sent ?? false,
        staffId: row.staff_id || undefined,
        staffName: row.staff?.name || undefined,
        staffColor: row.staff?.color || undefined,
        source: row.source || 'manual',
        isPaid: row.is_paid ?? false,
        arrivedAt: row.arrived_at || undefined,
        customerArrivedAt: row.customer_arrived_at || undefined,
        noShowAt: row.no_show_at || undefined,
        customerConfirm: row.customer_confirm === 'yes' || row.customer_confirm === 'no' ? row.customer_confirm : undefined,
        serviceEndedAt: row.service_ended_at || undefined,
        adisyonItems: Array.isArray(row.adisyon_items) ? row.adisyon_items : [],
        groupId: row.group_id || undefined,
        customFields: row.custom_fields || {},
        resourceId: row.resource_id || undefined,
        resourceName: row.resource?.name || undefined,
        endDate: row.end_date || undefined,
        origin: row.origin || undefined,
        originMeta: row.origin_meta || undefined,
    };
}

// Ağır mantık — yalnızca Provider içinde BİR KEZ çalışır
// Sektör iletişim profilini settings.comms'a yazar (066). Yalnız eksikse veya
// sektör değişip org kendi metnini yazmamışsa günceller — custom override korunur.
async function syncSectorComms(orgId: string | null | undefined, sector: string, stored: any) {
    if (!orgId) return;
    if (stored?.custom) return;                       // klinik kendi tonunu yazmış
    const next = { ...commsForSector(sector), sector };
    if (stored && stored.sector === sector) return;   // zaten güncel
    const { error } = await supabase.from('settings').update({ comms: next }).eq('organization_id', orgId);
    // 066 uygulanmadıysa kolon yok — sessiz geç, mesajlaşma nötr profille sürer.
    if (error && error.code !== '42703' && error.code !== 'PGRST204') console.error('comms sync:', error);
}

// Sektörün kontrendikasyon kurallarını settings.risk_rules'a yazar (076).
// comms ile aynı desen: kural TypeScript'te tek kaynakta yaşar, DB trigger'ı
// onu okuyabilsin diye org satırına kopyalanır. Böylece kuralın ikinci bir
// elle yazılmış kopyası SQL içinde tutulmaz ve iki taraf birbirinden kaymaz.
async function syncSectorRules(orgId: string | null | undefined, sector: string, stored: any) {
    if (!orgId) return;
    const flags = profileForSector(sector).riskFlags ?? [];
    const next = flags.map((f) => ({
        key: f.key,
        label: f.label,
        blocks: f.blocks,
        note: f.note ?? null,
        // RegExp JSON'a serileşmez — trigger'ın ~ operatörü için kaynak metni yazılır.
        legacyNamePattern: f.legacyNamePattern?.source ?? null,
        sector,
    }));
    // İçerik karşılaştırması: "stored[0].sector" kontrolü, kuralı olmayan
    // sektörde stored=[] iken hiçbir zaman eşleşmiyor ve her ayar okumasında
    // aynı boş diziyi tekrar yazıyordu (sayfa başına bir gereksiz UPDATE).
    if (JSON.stringify(stored ?? null) === JSON.stringify(next.length > 0 ? next : null)) return;
    if (!stored && flags.length === 0) return;                           // yazacak kural yok
    const { error } = await supabase.from('settings').update({ risk_rules: next.length > 0 ? next : null }).eq('organization_id', orgId);
    // 076 uygulanmadıysa kolon yok — UI kontrolü çalışmaya devam eder.
    if (error && error.code !== '42703' && error.code !== 'PGRST204') console.error('risk_rules sync:', error);
}

export interface UpdateOptions {
    /** Paketten hak düşünce varsayılan bildirimin yerine çağrılır. */
    onCounted?: (done: number, total: number) => void;
}

function useReservationsState() {
    const { user, orgId } = useAuth();
    // Modül kapısı (Faz 5): randevu kapalıysa (saf restoran) rezervasyon fetch +
    // realtime başlamaz; settings HER ZAMAN yüklenir (sektör/işletme adı core veri).
    const randevuOn = useModuleGate('randevu');
    const [reservations, setReservations] = useState<Reservation[]>([]);
    const [settings, setSettings] = useState<Settings>(defaultSettings);
    const [isLoading, setIsLoading] = useState(true);
    const [isSettingsLoading, setIsSettingsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [settingsError, setSettingsError] = useState<string | null>(null);

    // Webhook URL'yi ref'te tut — CRUD callback'leri stale closure olmadan erişsin
    const webhookUrlRef = useRef<string | undefined>(undefined);
    const customerResolvePromisesRef = useRef<Map<string, Promise<string | null>>>(new Map());
    const settingsRequestRef = useRef(0);
    // Okunan ayar satırının sahibi (işletme sahibi); kayıt da o satıra gider.
    const settingsUserRef = useRef<string | null>(null);
    // Yazım tabanı (lib/ayarYazimi): veritabanından en son okunan/yazılan ayar
    // satırı ve damgası. Yalnız bundan farklı kolonlar, bu damgayla yazılır.
    // null = satır henüz yok/okunmadı → ilk oluşturma yolu (upsert).
    const settingsRowRef = useRef<{ base: Settings; stamp: string | null } | null>(null);
    // Hizmet tabanı: ekranda gösterilen liste + yüklemede DB'de görülen TÜM
    // kimlikler (ad ikizleri dahil). Silme yalnız bu kümeden yapılır.
    const servicesBaseRef = useRef<{ shown: Service[]; loadedIds: Set<string> } | null>(null);
    useEffect(() => { webhookUrlRef.current = settings.webhookUrl; }, [settings.webhookUrl]);

    // Güncelleme ÖNCESİ satırı okumak için — updateReservation, kaydın bu
    // güncellemeyle ilk kez kapanıp kapanmadığını bilmek zorunda (didBecomeClosed).
    // Liste doğrudan bağımlılığa alınırsa callback her rezervasyon değişiminde
    // yeniden kurulur; webhookUrlRef ile aynı desen kullanılıyor.
    const reservationsRef = useRef<Reservation[]>([]);
    useEffect(() => { reservationsRef.current = reservations; }, [reservations]);

    // ─── Standart webhook gönderici ──────────────────────────────────────────
    const fireWebhook = useCallback((event: string, payload: object) => {
        const url = webhookUrlRef.current;
        if (!url) return;
        const body = JSON.stringify({
            event,
            source: 'timeflow',
            timestamp: new Date().toISOString(),
            data: payload,
        });
        // Fire-and-forget with 8s timeout — UI'ı bloklamaz, hata sessizce loglanır
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: controller.signal,
        })
            .catch(err => console.error('Webhook error:', err))
            .finally(() => clearTimeout(timer));
    }, []);

    // ─── Rezervasyonları getir ────────────────────────────────────────────────
    const fetchReservations = useCallback(async (currentOrgId?: string | null) => {
        if (!user) return;
        setIsLoading(true);
        setError(null);

        const resolvedOrgId = currentOrgId ?? orgId;

        // SWR: önce son bilinen liste anında gösterilir (hard refresh'te
        // "randevu yok" flaşını önler), ağdan gelen taze veri üzerine yazar.
        if (resolvedOrgId) {
            const cached = readCache<Reservation[]>(`reservations:${resolvedOrgId}`);
            if (cached) { setReservations(cached); setIsLoading(false); }
        }

        // Son 90 gün + gelecekteki tüm rezervasyonlar. Eskiden `.limit(500)`
        // vardı: tarih azalan sıralı olduğundan yoğun salonda (tekrarlayan
        // gelecek randevularla) bugün ve geçmiş haftalar sessizce düşüyor;
        // kasa, pano ve prim eksik sayıyordu. Artık kısa sayfa gelene kadar
        // sayfalı okunur; `id` sayfa sınırında sıralamayı kararlı tutar.
        const cutoff = reservationCutoff();

        const { rows: data, error } = await readAllPages<Record<string, unknown>>((from, to) => {
            let query = supabase
                .from('reservations')
                .select('*, staff(name, color)');
            // Tenant izolasyonu — orgId bilindiğinde açık filtre (RLS'e ek savunma)
            if (resolvedOrgId) query = query.eq('organization_id', resolvedOrgId);
            return query
                .gte('date', cutoff)
                .order('date', { ascending: false })
                .order('start_time', { ascending: true })
                .order('id', { ascending: true })
                .range(from, to);
        });

        if (error) {
            loadFailed('Rezervasyonlar yüklenemedi', error);
            console.error('Error fetching reservations:', error);
            setError('Rezervasyonlar yüklenemedi');
        } else {
            const rows = (data || []).map(mapDbReservation);
            setReservations(rows);
            if (resolvedOrgId) writeCache(`reservations:${resolvedOrgId}`, rows);
        }
        setIsLoading(false);
    }, [user, orgId]);

    // Ziyaret ekranı geçmiş bir randevuya doğrudan bağlanabilir. Ana liste
    // performans için son 90 günle sınırlı olduğundan yalnızca
    // provider state'inde aramak eski deep-link'leri yanlışlıkla 404 yapar.
    // Tam kimlikli sorgu tenant filtresiyle çalışır ve bulunan satırı ortak
    // listeye bir kez merge eder; böylece alt bileşenler de aynı bağlamı görür.
    const fetchReservationById = useCallback(async (id: string): Promise<Reservation | null> => {
        if (!orgId || !id) return null;
        const { data, error } = await supabase
            .from('reservations')
            .select('*, staff(name, color)')
            .eq('organization_id', orgId)
            .eq('id', id)
            .maybeSingle();

        if (error) {
            console.error('Error fetching reservation by id:', error);
            loadFailed('Randevu yüklenemedi', error);
            return null;
        }
        if (!data) return null;

        const reservation = mapDbReservation(data);
        setReservations((previous) => [
            reservation,
            ...previous.filter((item) => item.id !== reservation.id),
        ]);
        return reservation;
    }, [orgId]);

    // ─── Ayarları getir ──────────────────────────────────────────────────────
    const fetchSettings = useCallback(async (currentOrgId?: string | null) => {
        const requestId = ++settingsRequestRef.current;
        if (!user) {
            setIsSettingsLoading(false);
            return;
        }

        setIsSettingsLoading(true);
        setSettingsError(null);

        const resolvedOrgId = currentOrgId ?? orgId;
        if (!resolvedOrgId) {
            setIsSettingsLoading(false);
            return;
        }

        // SWR: işletme adı/hizmetler hard refresh'te anında gelsin
        if (resolvedOrgId) {
            const cachedSettings = readCache<Settings>(`settings:${resolvedOrgId}`);
            if (cachedSettings) setSettings(cachedSettings);
        }

        // Ayar satırı işletme SAHİBİNİN (lib/ownerSettings): settings kullanıcı
        // başına bir satır; ekip üyesi kendi boş satırını değil sahibinkini görür
        // ve kaydeder. Sahip okunamazsa eski davranış: kendi satırı.
        const settingsUserId = (await orgOwnerId(resolvedOrgId)) ?? user.id;
        settingsUserRef.current = settingsUserId;
        if (requestId !== settingsRequestRef.current) return;

        // maybeSingle: çoklu satırda .single() patlardı; yokken null döner
        const { data: settingsData, error: settingsErr } = await supabase
            .from('settings')
            .select('*')
            .eq('user_id', settingsUserId)
            .maybeSingle();

        if (requestId !== settingsRequestRef.current) return;

        if (settingsErr) {
            console.error('Ayarlar yüklenemedi:', settingsErr);
            loadFailed('Ayarlar yüklenemedi', settingsErr);
            setSettingsError('Salon ayarları yüklenemedi');
            // Ağ/RLS hatasını "kayıt yok" sanıp dental ayarları genel
            // varsayılanlarla ezme. Varsa org cache'i ekranda kalır.
            setIsSettingsLoading(false);
            return;
        }

        // Servisler org bazlı paylaşılır — aynı organizasyondaki tüm kullanıcılar
        // aynı hizmet kataloğunu görür (RLS de organization_id'ye dayanır).
        const { data: servicesData, error: servicesErr } = await supabase
            .from('services')
            .select('*')
            .eq('organization_id', resolvedOrgId)
            .order('created_at');

        if (requestId !== settingsRequestRef.current) return;

        if (servicesErr) {
            console.error('Hizmetler yüklenemedi:', servicesErr);
            loadFailed('Hizmetler yüklenemedi', servicesErr);
            setSettingsError('Hizmet kataloğu yüklenemedi');
            setIsSettingsLoading(false);
            return;
        }

        const allServices: Service[] = (servicesData || []).map(mapServiceRow);
        // Aynı adlı ikiz ekranda bir kez görünür; elenen ikiz SİLİNMEZ
        // (updateSettings yalnız ekranda gösterileni silebilir).
        const services = dedupeByName(allServices);
        servicesBaseRef.current = {
            shown: services.length > 0 ? services : defaultSettings.services,
            loadedIds: new Set(allServices.map((x) => x.id)),
        };

        if (settingsData) {
            const fresh = settingsFromRow(settingsData, services.length > 0 ? services : defaultSettings.services);
            setSettings(fresh);
            settingsRowRef.current = { base: fresh, stamp: (settingsData.updated_at as string | null) ?? null };
            if (resolvedOrgId) writeCache(`settings:${resolvedOrgId}`, fresh);
            // Sektörel WhatsApp profilini DB'ye senkronla (066). Edge function
            // sektör tablosunu kod içinde taşımaz, yalnız bu kolonu okur.
            // Klinik kendi metnini yazdıysa (custom) dokunulmaz.
            void syncSectorComms(resolvedOrgId, fresh.sector || 'genel', settingsData.comms);
            void syncSectorRules(resolvedOrgId, fresh.sector || 'genel', settingsData.risk_rules);
        } else {
            settingsRowRef.current = null;
            // Fallback: handle_new_user trigger bu kaydı oluşturur,
            // ama organizasyon bulunabilirse manuel oluştur. Yalnız sahip (ya da
            // sahibi okunamadıysa kendisi) için: ekip üyesi adına varsayılan
            // değerlerle ikinci bir satır açılmaz (2026-11-08).
            if (resolvedOrgId && settingsUserId === user.id) {
                await supabase.from('settings').insert({
                    user_id: user.id,
                    organization_id: resolvedOrgId,
                    business_name: defaultSettings.businessName,
                    slot_duration: defaultSettings.slotDuration,
                    working_hours: defaultSettings.workingHours,
                });

                if (services.length === 0) {
                    await supabase.from('services').insert(
                        defaultServices.map(s => ({
                            user_id: user.id,
                            organization_id: resolvedOrgId,
                            name: s.name,
                            duration: s.duration,
                            color: s.color,
                        }))
                    );
                }
            }

            setSettings({
                ...defaultSettings,
                services: services.length > 0 ? services : defaultSettings.services,
            });
        }
        setIsSettingsLoading(false);
    }, [user, orgId]);

    // ─── Yükleme + Real-time subscription ────────────────────────────────────
    useEffect(() => {
        if (!user || !orgId) return;

        fetchSettings(orgId);
        if (!randevuOn) { setIsLoading(false); return; }   // rezervasyon verisi + kanalı yalnız modül açıkken
        fetchReservations(orgId);

        // Aynı org'daki tüm değişiklikleri dinle — çoklu kullanıcı desteği.
        // Tam tabloyu yeniden çekmek yerine değişen satırı doğrudan state'e merge
        // ediyoruz — websocket gecikmesinin üstüne ekstra round-trip binmesin diye
        // (eski hâli ~500 satırlık join'li bir SELECT'i her event'te tetikliyordu).
        const channel = supabase
            .channel(`reservations:${orgId}`)
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'reservations', filter: `organization_id=eq.${orgId}` },
                (payload) => {
                    if (payload.eventType === 'DELETE') {
                        const oldId = (payload.old as any)?.id;
                        if (oldId) setReservations(prev => prev.filter(r => r.id !== oldId));
                        return;
                    }

                    const rawRow = payload.new as any;
                    const newId = rawRow?.id;
                    if (!newId) return;

                    // staff(name,color) join'i postgres_changes payload'ında gelmiyor —
                    // anında göstermek için aynı staffId'ye sahip mevcut bir satırdan
                    // local olarak doldur (round-trip yok); sonra tek satırlık düzeltme
                    // sorgusuyla kesinleştir.
                    setReservations(prev => {
                        const fallbackStaff = rawRow.staff_id
                            ? prev.find(r => r.staffId === rawRow.staff_id)
                            : undefined;
                        const mapped = mapDbReservation(rawRow);
                        if (fallbackStaff) {
                            mapped.staffName = mapped.staffName ?? fallbackStaff.staffName;
                            mapped.staffColor = mapped.staffColor ?? fallbackStaff.staffColor;
                        }
                        const exists = prev.some(r => r.id === newId);
                        return exists
                            ? prev.map(r => r.id === newId ? mapped : r)
                            : [mapped, ...prev];
                    });

                    // Fire-and-forget: staff adı/rengi dahil kesin veriyi getir ve düzelt.
                    supabase
                        .from('reservations')
                        .select('*, staff(name, color)')
                        .eq('id', newId)
                        .single()
                        .then(({ data, error }) => {
                            if (error || !data) return;
                            const corrected = mapDbReservation(data);
                            setReservations(prev => prev.map(r => r.id === newId ? corrected : r));
                        });
                }
            )
            .subscribe();

        return () => { supabase.removeChannel(channel); };
    }, [user, orgId, randevuOn]); // eslint-disable-line react-hooks/exhaustive-deps

    // Kopukken kanal olay kaçırmış olabilir: bağlantı dönünce tam liste yeniden.
    useOnReconnect(() => {
        if (!user || !orgId) return;
        void fetchSettings(orgId);
        if (randevuOn) void fetchReservations(orgId);
    });

    // ─── Rezervasyon ekle ────────────────────────────────────────────────────
    // Masaüstü ve mobil manuel akışların tek davranışı olsun: telefonlu
    // her randevu bir customer_id alır. Böylece hasta detayi, randevu geçmişi
    // ve diş şeması ayrı bir "hasta kaydet" adımı istemez.
    const resolveCustomerId = useCallback(async (input: ReservationCustomerInput): Promise<string | null> => {
        if (input.customerId) return input.customerId;
        if (!user || !orgId) return null;

        const phone = normalizeCustomerPhone(input.customerPhone);
        if (!phone) return null; // Kimliksiz walk-in akışlarını müşteriye dönüştürme.

        const pending = customerResolvePromisesRef.current.get(phone);
        if (pending) return pending;

        const resolve = async (): Promise<string | null> => {
            const { data: matches, error: lookupError } = await supabase
                .from('customers')
                .select('id, is_active')
                .eq('organization_id', orgId)
                .eq('phone', phone)
                .order('is_active', { ascending: false })
                .order('created_at', { ascending: true })
                .limit(1);

            if (lookupError) {
                console.error('Error resolving reservation customer:', lookupError);
                toast.error('Hasta kaydı kontrol edilemedi');
                return null;
            }

            const existing = matches?.[0];
            if (existing) {
                // Arşivlenmiş hasta yeniden randevu aldıysa detay sayfasında tekrar
                // görünebilmesi için kaydı geri getir.
                if (existing.is_active === false) {
                    const { error } = await supabase
                        .from('customers')
                        .update({ is_active: true, updated_at: new Date().toISOString() })
                        .eq('id', existing.id)
                        .eq('organization_id', orgId);
                    if (error) {
                        console.error('Error restoring reservation customer:', error);
                        toast.error('Arşivlenmiş hasta geri getirilemedi');
                        return null;
                    }
                }
                return existing.id;
            }

            const { data: created, error: createError } = await supabase
                .from('customers')
                .insert({
                    user_id: user.id,
                    organization_id: orgId,
                    name: input.customerName.trim(),
                    phone,
                    email: input.customerEmail?.trim() || null,
                    notes: '',
                    // Nereden geldi (135) — yalnız yeni satıra; bulunan/geri
                    // getirilen müşterinin ilk teması ezilmez.
                    ...(input.origin ? { origin: input.origin } : {}),
                })
                .select('id')
                .single();

            if (createError || !created) {
                console.error('Error creating reservation customer:', createError);
                toast.error('Hasta kaydı oluşturulamadı');
                return null;
            }
            return created.id;
        };

        const promise = resolve();
        customerResolvePromisesRef.current.set(phone, promise);
        try {
            return await promise;
        } finally {
            customerResolvePromisesRef.current.delete(phone);
        }
    }, [user, orgId]);

    // Eski customer_id'siz randevular için tembel onarım. Dental dashboard
    // bunu bugünün kayıtlarında arka planda, butonlar da tıklama anında
    // çağırır; böylece eski veri de doğru hasta ekranına gider.
    const ensureReservationCustomer = useCallback(async (reservation: Reservation): Promise<string | null> => {
        if (!orgId) return null;

        if (reservation.customerId) {
            const { error } = await supabase
                .from('customers')
                .update({ is_active: true, updated_at: new Date().toISOString() })
                .eq('id', reservation.customerId)
                .eq('organization_id', orgId)
                .eq('is_active', false);
            if (error) console.error('Error restoring linked customer:', error);
            return reservation.customerId;
        }

        const customerId = await resolveCustomerId(reservation);
        if (!customerId) return null;

        const normalizedPhone = normalizeCustomerPhone(reservation.customerPhone);
        const { error } = await supabase
            .from('reservations')
            .update({
                customer_id: customerId,
                ...(normalizedPhone ? { customer_phone: normalizedPhone } : {}),
                updated_at: new Date().toISOString(),
            })
            .eq('id', reservation.id)
            .eq('organization_id', orgId);

        if (error) {
            console.error('Error linking reservation customer:', error);
            toast.error('Randevu hasta kaydına bağlanamadı');
            return null;
        }

        setReservations(prev => prev.map(r => r.id === reservation.id
            ? { ...r, customerId, customerPhone: normalizedPhone || r.customerPhone }
            : r));
        return customerId;
    }, [orgId, resolveCustomerId]);

    const addReservation = useCallback(async (reservation: Omit<Reservation, 'id' | 'createdAt'>) => {
        if (!user) return null;

        if (!orgId) {
            toast.error('İşletme bilgisi alınamadı', { description: 'Sayfayı yenileyin.' });
            return null;
        }

        // Temel validasyon
        if (!reservation.customerName?.trim()) {
            toast.error('Müşteri adı gerekli');
            return null;
        }
        if (!reservation.date || !reservation.startTime || !reservation.endTime) {
            toast.error('Tarih ve saat alanları gerekli');
            return null;
        }
        if (timeToMinutes(reservation.endTime) <= timeToMinutes(reservation.startTime)) {
            toast.error('Bitiş saati başlangıç saatinden sonra olmalı');
            return null;
        }
        // Geçmişe randevu oluşturulamaz. Geç kaydedilen bir "şimdi gelen" (walk-in)
        // için tolerans kadar (vars. 2s) geriye izin verilir; öncesi engellenir.
        const startAt = new Date(`${reservation.date}T${reservation.startTime}:00`);
        const tolMs = (settings.arrivalToleranceMin ?? DEFAULT_ARRIVAL_TOLERANCE_MIN) * 60_000;
        if (!Number.isNaN(startAt.getTime()) && startAt.getTime() < Date.now() - tolMs) {
            toast.error('Geçmişe randevu oluşturulamaz');
            return null;
        }

        const normalizedPhone = normalizeCustomerPhone(reservation.customerPhone);
        let resolvedCustomerId = reservation.customerId || '';
        if (!resolvedCustomerId && normalizedPhone) {
            resolvedCustomerId = await resolveCustomerId(reservation) || '';
            // Telefonlu bir randevuyu hasta bağlantısız kaydetmeyelim. Aksi
            // halde UI'daki "otomatik kaydedilir" sözü yine boşa döner.
            if (!resolvedCustomerId) return null;
        }

        const { data, error } = await supabase
            .from('reservations')
            .insert({
                user_id: user.id,
                organization_id: orgId,
                customer_id: resolvedCustomerId || null,
                customer_name: reservation.customerName,
                customer_phone: normalizedPhone || reservation.customerPhone,
                customer_email: reservation.customerEmail || null,
                date: reservation.date,
                start_time: reservation.startTime,
                end_time: reservation.endTime,
                service: reservation.service,
                service_color: reservation.serviceColor || '#CCFF00',
                status: reservation.status || 'confirmed',
                notes: reservation.notes || '',
                staff_id: reservation.staffId || null,
                group_id: reservation.groupId || null,
                recurrence_rule:  reservation.recurrenceRule || null,
                recurrence_until: reservation.recurrenceUntil || null,
                // 051/052 — yalnız değer varsa gönder (migration öncesi kırılmasın)
                ...(reservation.resourceId ? { resource_id: reservation.resourceId } : {}),
                ...(reservation.endDate ? { end_date: reservation.endDate } : {}),
                ...(reservation.customFields && Object.keys(reservation.customFields).length
                    ? { custom_fields: reservation.customFields } : {}),
                ...(reservation.origin ? { origin: reservation.origin } : {}),
            })
            .select()
            .single();

        if (error) {
            const conflictError = getReservationConflictError(error);
            toast.error(conflictError?.message ?? 'Rezervasyon oluşturulamadı');
            console.error('Error adding reservation:', error);
            if (conflictError && orgId) await fetchReservations(orgId);
            return null;
        }

        const newRes = mapDbReservation(data);
        setReservations(prev => [newRes, ...prev]);
        fireWebhook('reservation.created', {
            id: newRes.id,
            customer_name:  newRes.customerName,
            customer_phone: newRes.customerPhone,
            customer_email: newRes.customerEmail ?? null,
            date:           newRes.date,
            start_time:     newRes.startTime,
            end_time:       newRes.endTime,
            service:        newRes.service,
            status:         newRes.status,
            notes:          newRes.notes ?? '',
            staff_id:       newRes.staffId ?? null,
            staff_name:     newRes.staffName ?? null,
        });

        // Randevu onayı: müşteri elinde yazılı kayıt olsun diye anında gider.
        // İptal edilmiş/geçmiş kayıtlar için gönderilmez. Kapatma anahtarı
        // org_whatsapp.features.confirmation — kontrol proxy'de, üç kaynak
        // (panel, online booking, WhatsApp botu) aynı anahtara bakar.
        if (newRes.customerPhone && newRes.status !== 'cancelled') {
            (async () => {
                const { data: org } = await supabase.from('organizations')
                    .select('maps_url').eq('id', orgId).maybeSingle();
                const msg = buildConfirmationMessage({
                    customerName: newRes.customerName,
                    date: newRes.date,
                    startTime: newRes.startTime,
                    service: newRes.service,
                    businessName: settings.businessName,
                    staffName: newRes.staffName,
                    mapsUrl: org?.maps_url || undefined,
                    comms: commsForSector(settings.sector),
                    prepNote: settings.services.find((s) => s.name === newRes.service)?.prepNote,
                });
                const res = await sendWhatsApp(newRes.customerPhone, msg, 'confirmation', newRes.customerId);
                if (!res.ok) {
                    console.warn('Randevu onayı gönderilemedi:', res.reason, lastProxyError);
                    // 'not_connected' için susuyoruz: WhatsApp hiç kurulmamış
                    // işletmede her randevuda uyarı çıkmasın, üstelik Layout'taki
                    // bant zaten bu durumu söylüyor. Diğerleri kullanıcının
                    // yapabileceği bir şey olduğunu gösterir, sessiz kalmamalı.
                    if (res.reason && res.reason !== 'not_connected') {
                        toast.warning(`Onay mesajı gönderilemedi — ${WA_FAIL_TEXT[res.reason]}`);
                    }
                }
            })().catch(() => {});   // bağlantı yoksa randevu yine oluşmuş olmalı
        }
        return newRes;
    }, [user, orgId, fireWebhook, resolveCustomerId, fetchReservations, settings]);

    /**
     * Yazılmış bir randevunun yan işleri: liste, webhook, paket sayacı, dönüş
     * tarihi, yeni randevu daveti. Kasa kapısı (162) satırı kendisi yazdığı için
     * ayrıdır; iki yol da buradan geçer.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const afterWrite = useCallback((prevRow: Reservation | undefined, serverRow: any, updates: Partial<Reservation>, opts?: UpdateOptions): Reservation => {
        const id: string = serverRow.id;
        // Server'dan gelen satırı kullan — trigger/default değerleri korunur
        const updated = mapDbReservation(serverRow);
        setReservations(prev => prev.map(r => r.id === id ? updated : r));
        fireWebhook('reservation.updated', {
            id,
            customer_name:  updated.customerName,
            customer_phone: updated.customerPhone,
            date:           updated.date,
            start_time:     updated.startTime,
            end_time:       updated.endTime,
            service:        updated.service,
            status:         updated.status,
            notes:          updated.notes ?? '',
            staff_id:       updated.staffId ?? null,
        });

        // Paket motoru (güzellik): pakete bağlı seans tamamlanınca sayaç ilerler.
        // Randevu, oluşturulurken custom_fields.paket_plan_id ile plana bağlanır
        // (BeautySessionModal). Çifte sayımı randevudaki paket_sayildi bayrağı önler.
        if (updates.status === 'completed' && updated.customFields?.paket_plan_id
            && !updated.customFields?.paket_sayildi) {
            (async () => {
                const planId = String(updated.customFields!.paket_plan_id);
                // Hak düşümü TEK transaction'da (078). Eskiden oku-değiştir-yaz
                // idi: iki cihaz aynı anda tamamlarsa ikisi de aynı sessions_done
                // değerini okuyup hakkı bir kez düşürüyordu. Bayrak da ayrı bir
                // istekle yazıldığı için arada hata olunca hak düşmüş ama randevu
                // işaretlenmemiş kalabiliyordu.
                const { data, error: rpcErr } = await supabase.rpc('consume_plan_session', {
                    p_plan_id: planId,
                    p_reservation_id: id,
                });
                // 078 uygulanmamışsa fonksiyon yoktur — eski yola düş. Atomik
                // değildir ama paket sayacının hiç işlememesinden iyidir.
                const missingFn = rpcErr && (rpcErr.code === 'PGRST202'
                    || /consume_plan_session/.test(`${rpcErr.message || ''} ${rpcErr.details || ''}`));
                if (rpcErr && !missingFn) {
                    console.error('Paket seansı sayılamadı:', rpcErr);
                    // Sessiz kalırsa paket fazla hak gösterir (153). Paketler
                    // sayfası açılınca kaçan düşümü kendisi yeniden dener.
                    toast.error('Paket hakkı düşülemedi', {
                        description: 'Seans tamamlandı ama paketten düşülmedi. Paketler sayfası açılınca yeniden denenecek.',
                    });
                    return;
                }

                let result = (data || {}) as { counted?: boolean; reason?: string; done?: number; total?: number; completed?: boolean };
                if (missingFn) {
                    const { data: plan } = await supabase.from('treatment_plans')
                        .select('id, session_count, sessions_done, status').eq('id', planId).maybeSingle();
                    if (!plan) return;
                    const total = Math.max(1, Number(plan.session_count ?? 1));
                    const done = Math.min(total, Math.max(0, Number(plan.sessions_done ?? 0)) + 1);
                    const { error: planErr } = await supabase.from('treatment_plans')
                        .update({ sessions_done: done, ...(done >= total ? { status: 'completed' } : {}) })
                        .eq('id', planId);
                    if (planErr) { console.error('Paket seansı sayılamadı:', planErr); return; }
                    await supabase.from('reservations')
                        .update({ custom_fields: { ...updated.customFields, paket_sayildi: true } })
                        .eq('id', id);
                    result = { counted: true, done, total, completed: done >= total };
                }
                // Seans bu arada geri alınmış (156): hak düşmedi, işaret de basılmaz.
                if (result.reason === 'not_completed') return;
                setReservations(prev => prev.map(r => r.id === id
                    ? { ...r, customFields: { ...r.customFields, paket_sayildi: true } } : r));
                if (!result.counted) {
                    // Hakkı bitmiş pakete bağlı seans: hak düşülmedi ama Kasa onu
                    // paketten (₺0) sayar — kullanıcı bilmeli. 153'ten sonra yeni
                    // bağ hakkı aşamaz; bu yalnız eski bağlarda ya da toplam
                    // sonradan düşürülünce olur. "Zaten sayılmış" sessiz kalır.
                    if (result.reason === 'plan_exhausted') {
                        toast.warning('Paketin hakkı bitmiş', {
                            description: `Bu seans paketten düşülemedi (${result.done ?? '?'}/${result.total ?? '?'}). Ücretini Kasa'dan alın ya da paketi Paketler sayfasında düzeltin.`,
                        });
                    }
                    return;
                }
                if (opts?.onCounted) opts.onCounted(result.done ?? 0, result.total ?? 0);
                else toast.success(`Paket seansı işlendi · ${result.done}/${result.total}${result.completed ? ' · paket tamamlandı' : ''}`);
            })().catch(console.error);
        }

        // Ödeme ve hizmet iki farklı ekrandan, farklı sırayla tamamlanabilir.
        // Otomasyonları yalnız kayıt ilk kez gerçekten "kapalı" duruma
        // geçtiğinde çalıştır: hem hizmet tamamlanmış hem tahsil edilmiş olmalı.
        // Karşılaştırma serverRow ile YAPILMAZ — o güncellenmiş satırdır ve
        // kapanışı yapan güncellemede geçişi görünmez kılar (bkz. didBecomeClosed).
        const becameClosed = didBecomeClosed(prevRow, updated, updates);

        // Hizmet bazlı dönüş (recall): yalnız tahsilat gerçekten tamamlanınca
        // müşterinin recall_date'i ileri atılır. Dashboard'un "Kasaya gönder"
        // adımı status='completed', isPaid=false yazar; bu ara durumda mesaj/
        // otomasyon çalıştırmak kasada bekleyen müşteriye erken dönüş daveti
        // gönderebiliyordu.
        // remind cron'u bu tarihe 2 gün kala WhatsApp hatırlatması gönderir (065).
        if (becameClosed && updated.customerId) {
            // Hizmette gün yazılmamışsa sektörün kendi dönüş periyodu kullanılır
            // (güzellik: 30 gün "bakım yenileme"). Sektörün recall kavramı yoksa
            // fallback de yoktur — o sektörde recall gönderilmez.
            const days = recallDaysFor(
                updated.service,
                settings.services,
                commsForSector(settings.sector).recall?.afterDays,
            );
            if (days) {
                const next = new Date(`${updated.date}T12:00:00`);
                next.setDate(next.getDate() + days);
                const nextISO = next.toISOString().slice(0, 10);
                supabase.from('customers')
                    .update({ recall_date: nextISO, recall_reminded_for: null })
                    .eq('id', updated.customerId)
                    .then(({ error: recallErr }) => { if (recallErr) console.error('Recall tarihi yazılamadı:', recallErr); });
            }
        }

        // Boşluk doldurma: panelden iptal → bekleyenleri bilgilendir (fire-and-forget)
        if (updates.status === 'cancelled' && (serverRow as any).organization_id) {
            supabase.functions.invoke('notify-waitlist', {
                body: { organization_id: (serverRow as any).organization_id, date: updated.date },
            }).catch(() => {});
        }

        // Sıradaki Randevu Otomasyonu: ödeme tamamlanınca WhatsApp ile tekrar-randevu daveti
        // (idempotent: rebook_sent; gönderim başarılıysa işaretlenir)
        if (becameClosed && !(serverRow as any).rebook_sent
            && settings.rebookEnabled && updated.customerPhone) {
            (async () => {
                // Zamanlayıcı açık işletmede davet sunucudan, ödemeden 1,5 saat
                // sonra gider (132): kasada, müşteri karşıdayken telefonuna
                // düşüyordu. Okunamazsa göndermek yerine susmak: çift davet olmasın.
                const { data: wa, error: waErr } = await supabase.from('org_whatsapp')
                    .select('features').eq('organization_id', (serverRow as { organization_id?: string }).organization_id ?? '').maybeSingle();
                if (waErr || (wa?.features as Record<string, unknown> | null)?.scheduler_v2 === true) return;
                let bookingUrl = '';
                const { data: org } = await supabase.from('organizations')
                    .select('slug').eq('id', (serverRow as any).organization_id).maybeSingle();
                if (org?.slug) bookingUrl = `${window.location.origin}/book/${org.slug}`;
                const msg = buildRebookMessage({
                    customerName: updated.customerName,
                    service: updated.service,
                    businessName: settings.businessName,
                    note: settings.rebookNote,
                    bookingUrl,
                    comms: commsForSector(settings.sector),
                });
                // Bağlı değilse proxy zaten reason:'not_connected' döner; ayrıca
                // settings'te instance kontrolü yapmıyoruz (bağlantı org_whatsapp'ta).
                const res = await sendWhatsApp(updated.customerPhone, msg, 'rebook', updated.customerId);
                if (res.ok) await supabase.from('reservations').update({ rebook_sent: true }).eq('id', id);
            })().catch(() => {});
        }

        return updated;
    }, [fireWebhook, settings]);

    /**
     * Kasa kapısının döndürdüğü satırlar. `before` kasiyerin ekranındaki hâlidir:
     * canlı haber cevaptan önce gelip listeyi "ödendi" yapmış olabilir, o zaman
     * listeden okumak kapanışı kaçırırdı (bkz. didBecomeClosed).
     */
    const applyCollected = useCallback((rows: unknown[], before: Reservation[], closed: boolean) => {
        for (const raw of rows as Record<string, unknown>[]) {
            const prev = before.find((r) => r.id === raw.id);
            const row = { ...raw, staff: prev?.staffName ? { name: prev.staffName, color: prev.staffColor } : null };
            if (closed && !prev?.isPaid) afterWrite(prev, row, { isPaid: true });
            else { const next = mapDbReservation(row); setReservations((list) => list.map((r) => r.id === next.id ? next : r)); }
        }
    }, [afterWrite]);

    /** Verilen randevuları sunucudan tazeler; silinmiş olan listeden düşer. */
    const refreshReservations = useCallback(async (ids: string[]): Promise<void> => {
        if (!orgId || ids.length === 0) return;
        const { data, error } = await supabase.from('reservations').select('*, staff(name, color)')
            .eq('organization_id', orgId).in('id', ids);
        if (error || !data) { console.error('Randevular tazelenemedi:', error); return; }
        const fresh = new Map(data.map((row) => [row.id as string, mapDbReservation(row)]));
        setReservations((list) => list.flatMap((r) => !ids.includes(r.id) ? [r] : fresh.has(r.id) ? [fresh.get(r.id)!] : []));
    }, [orgId]);

    // ─── Rezervasyon güncelle ────────────────────────────────────────────────
    const updateReservation = useCallback(async (id: string, updates: Partial<Reservation>, opts?: UpdateOptions): Promise<Reservation | null> => {
        // Kapanış geçişi için güncelleme ÖNCESİ durum — DB yanıtı beklenmeden,
        // henüz hiçbir yazma olmadan alınır (bkz. didBecomeClosed).
        const prevRow = reservationsRef.current.find((r) => r.id === id);
        const dbUpdates: any = { updated_at: new Date().toISOString() };

        if (updates.customerId !== undefined) dbUpdates.customer_id = updates.customerId || null;
        if (updates.customerName !== undefined) dbUpdates.customer_name = updates.customerName;
        if (updates.customerPhone !== undefined) dbUpdates.customer_phone = updates.customerPhone;
        if (updates.customerEmail !== undefined) dbUpdates.customer_email = updates.customerEmail;
        if (updates.date !== undefined) dbUpdates.date = updates.date;
        if (updates.startTime !== undefined) dbUpdates.start_time = updates.startTime;
        if (updates.endTime !== undefined) dbUpdates.end_time = updates.endTime;
        if (updates.service !== undefined) dbUpdates.service = updates.service;
        if (updates.serviceColor !== undefined) dbUpdates.service_color = updates.serviceColor;
        if (updates.status !== undefined) dbUpdates.status = updates.status;
        if (updates.notes !== undefined) dbUpdates.notes = updates.notes;
        if (updates.isPaid !== undefined) dbUpdates.is_paid = updates.isPaid;
        // staff_name/staff_color kolonu yok — ad ve renk select'teki staff() join'inden gelir
        if (updates.staffId !== undefined) dbUpdates.staff_id = updates.staffId ?? null;
        if (updates.arrivedAt !== undefined) dbUpdates.arrived_at = updates.arrivedAt;
        if (updates.customerArrivedAt !== undefined) dbUpdates.customer_arrived_at = updates.customerArrivedAt;
        if (updates.serviceEndedAt !== undefined) dbUpdates.service_ended_at = updates.serviceEndedAt;
        if (updates.adisyonItems !== undefined) dbUpdates.adisyon_items = updates.adisyonItems;
        if (updates.customFields !== undefined) dbUpdates.custom_fields = updates.customFields;
        if (updates.resourceId !== undefined) dbUpdates.resource_id = updates.resourceId ?? null;
        if (updates.endDate !== undefined) dbUpdates.end_date = updates.endDate ?? null;
        // 098: masaüstü de "Gelmedi" damgasını yazar/temizler (eskiden yalnız telefon)
        if (updates.noShowAt !== undefined) dbUpdates.no_show_at = updates.noShowAt ?? null;
        // Başka güne alınan randevuda eski günün "Gelirim" cevabı geçmez (null = temizle)
        if (updates.customerConfirm !== undefined) dbUpdates.customer_confirm = updates.customerConfirm ?? null;

        const { data: serverRow, error } = await supabase
            .from('reservations')
            .update(dbUpdates)
            .eq('id', id)
            .select('*, staff(name, color)')
            .single();

        if (error) {
            const conflictError = getReservationConflictError(error);
            toast.error(conflictError?.message ?? 'Rezervasyon güncellenemedi');
            console.error('Error updating reservation:', error);
            if (conflictError && orgId) await fetchReservations(orgId);
            return null;
        }

        if (!serverRow) {
            // Başka bir tab/kullanıcı bu rezervasyonu silmiş olabilir; listeyi yenile
            toast.error('Rezervasyon bulunamadı, liste yenileniyor');
            if (orgId) await fetchReservations(orgId);
            return null;
        }
        return afterWrite(prevRow, serverRow, updates, opts);
    }, [afterWrite, fetchReservations, orgId]);

    // ─── Atanmamış randevuyu sahiplen (yarış-korumalı) ───────────────────────
    // İki personel aynı anda "Ben alıyorum" derse yalnızca ilki başarılı olur:
    // UPDATE ... WHERE staff_id IS NULL atomik olduğundan ikinci istek 0 satır
    // etkiler → false döner ve "başkası aldı" bilgisi verilir. Realtime kanalı
    // zaten diğer cihazlarda kartı anında kaldırır; bu koruma yarış penceresini kapatır.
    const claimReservation = useCallback(async (id: string, staffId: string): Promise<boolean> => {
        const { data: serverRow, error } = await supabase
            .from('reservations')
            .update({ staff_id: staffId, updated_at: new Date().toISOString() })
            .eq('id', id)
            .is('staff_id', null)          // ATOMİK KORUMA: yalnızca hâlâ atanmamışsa
            .select('*, staff(name, color)')
            .maybeSingle();

        if (error) {
            const conflictError = getReservationConflictError(error);
            toast.error(conflictError?.message ?? 'Sahiplenme başarısız');
            console.error('Error claiming reservation:', error);
            if (conflictError && orgId) await fetchReservations(orgId);
            return false;
        }
        if (!serverRow) {
            // 0 satır → başka bir personel az önce sahiplendi; gerçek durumu çek
            toast.error('Bu randevu alınmış', { description: 'Başka bir personel az önce aldı.' });
            if (orgId) fetchReservations(orgId);
            return false;
        }
        const updated = mapDbReservation(serverRow);
        setReservations(prev => prev.map(r => r.id === id ? updated : r));
        return true;
    }, [orgId, fetchReservations]);

    // ─── Rezervasyon sil ─────────────────────────────────────────────────────
    const deleteReservation = useCallback(async (id: string): Promise<boolean> => {
        const { error } = await supabase
            .from('reservations')
            .delete()
            .eq('id', id);

        if (error) {
            toast.error('Rezervasyon silinemedi');
            console.error('Error deleting reservation:', error);
            return false;
        }

        setReservations(prev => prev.filter(r => r.id !== id));
        fireWebhook('reservation.deleted', { id });
        return true;
    }, [fireWebhook]);

    // ─── Yardımcı sorgular ───────────────────────────────────────────────────
    const getReservationsByDate = useCallback((date: string) => {
        return reservations.filter(r => r.date === date);
    }, [reservations]);

    const getTodayReservations = useCallback(() => {
        const today = todayISO();
        return reservations
            .filter(r => r.date === today)
            .sort((a, b) => a.startTime.localeCompare(b.startTime));
    }, [reservations]);

    const getUpcomingReservations = useCallback((limit = 5) => {
        const now = new Date();
        const todayStr = toISODate(now);
        const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;

        return reservations
            .filter(r =>
                r.status !== 'cancelled' && r.status !== 'completed' &&
                (r.date > todayStr || (r.date === todayStr && r.startTime >= currentTime))
            )
            .sort((a, b) => a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date))
            .slice(0, limit);
    }, [reservations]);

    const getStats = useCallback(() => {
        const today = todayISO();
        const todayRes = reservations.filter(r => r.date === today);
        return {
            total: reservations.length,
            today: todayRes.length,
            pending: reservations.filter(r => r.status === 'pending').length,
            confirmed: reservations.filter(r => r.status === 'confirmed').length,
            cancelled: reservations.filter(r => r.status === 'cancelled').length,
            completed: reservations.filter(r => r.status === 'completed').length,
        };
    }, [reservations]);

    // ─── Ayarları güncelle ───────────────────────────────────────────────────
    const updateSettings = useCallback(async (newSettings: Settings): Promise<boolean> => {
        if (!user) return false;

        if (!orgId) {
            toast.error('Organizasyon bilgisi alınamadı');
            return false;
        }

        // Bellekteki ayar: tabandaki (DB'nin bildiğimiz son hâli) kolon alanları
        // + bu çağrının değişiklikleri. Kilit turunda telefonun yeni saatleri
        // okunduysa ekran da onları gösterir.
        const syncedSettings = (prev: Settings, next: Settings): Settings => {
            const b = settingsRowRef.current?.base;
            return b ? { ...mergeSettingsFields(prev, next), ...pickColumnFields(b) } : mergeSettingsFields(prev, next);
        };

        // ── 1) settings satırı: yalnız değişen kolonlar, updated_at kilidiyle ──
        // Çağıranlar `{...settings, X}` gönderir; bellekteki öteki alanlar bayat
        // olabilir (telefon az önce saatleri değiştirmiş olabilir). Satırın
        // tamamını yazmak onları sessizce geri alıyordu (lib/ayarYazimi).
        const row = settingsRowRef.current;
        const stampedAt = new Date().toISOString();
        if (!row) {
            // Satır yok ya da hiç okunamadı: ilk oluşturma yolu (eski davranış).
            const { data: created, error: settingsError } = await supabase
                .from('settings')
                .upsert({
                    user_id: settingsUserRef.current ?? user.id,
                    organization_id: orgId,
                    ...settingsColumnsOf(newSettings),
                    updated_at: stampedAt,
                }, { onConflict: 'user_id' })
                .select('updated_at')
                .maybeSingle();
            if (settingsError) {
                toast.error('Ayarlar kaydedilemedi');
                console.error('Error updating settings:', settingsError);
                return false;
            }
            settingsRowRef.current = { base: newSettings, stamp: (created?.updated_at as string | null) ?? stampedAt };
        } else {
            const ownerId = settingsUserRef.current ?? user.id;
            let current = row;
            const changed = changedSettingsColumns(current.base, newSettings);
            // İkinci tur: kilit, bizim YAZMADIĞIMIZ bir kolon (telefonda saat,
            // Bildirimler'de tercih, comms senkronu…) yüzünden tuttuysa satır
            // yeniden okunur ve yalnız bizim kolonlarla bir kez daha denenir.
            for (let attempt = 0; Object.keys(changed).length > 0; attempt++) {
                let query = supabase
                    .from('settings')
                    .update({ ...changed, updated_at: stampedAt })
                    .eq('user_id', ownerId);
                query = current.stamp === null ? query.is('updated_at', null) : query.eq('updated_at', current.stamp);
                const { data: saved, error: settingsError } = await query.select('updated_at');
                if (settingsError) {
                    toast.error('Ayarlar kaydedilemedi');
                    console.error('Error updating settings:', settingsError);
                    return false;
                }
                if (saved && saved.length > 0) {
                    const merged = mergeSettingsFields(current.base, newSettings);
                    settingsRowRef.current = {
                        base: merged,
                        stamp: (saved[0]?.updated_at as string | null) ?? stampedAt,
                    };
                    break;
                }
                // Kilit tuttu: satır başka yerde değişti. Aynı kolon mu?
                const { data: latest } = await supabase
                    .from('settings').select('*').eq('user_id', ownerId).maybeSingle();
                const latestBase = latest ? settingsFromRow(latest, current.base.services) : null;
                const sameColumnChanged = !latestBase || Object.keys(changed).some((col) => {
                    const k = col as keyof typeof changed;
                    return JSON.stringify(settingsColumnsOf(latestBase)[k]) !== JSON.stringify(settingsColumnsOf(current.base)[k]);
                });
                if (sameColumnChanged || attempt >= 1) {
                    toast.error('Ayarlar başka yerde değişti, yenilendi. Değişikliğinizi tekrar yapın.');
                    void fetchSettings(orgId);
                    return false;
                }
                current = { base: latestBase, stamp: (latest?.updated_at as string | null) ?? null };
            }
        }

        // ── 2) Hizmetler: yalnız liste bu çağrıda gerçekten değiştiyse ──
        // Eskiden her ayar kaydı DB'deki bütün hizmet kimliklerini okuyup
        // bellekte olmayanları siliyordu: telefondan eklenen ya da yüklemede
        // elenen aynı adlı hizmet, saat değişince kalıcı gidiyordu.
        const svcBase = servicesBaseRef.current;
        if (svcBase && !servicesChanged(svcBase.shown, newSettings.services)) {
            setSettings((prev) => syncedSettings(prev, newSettings));
            return true;
        }

        // Hizmetleri diff ile güncelle — mevcut ID'ler KORUNUR.
        const { data: existingRows, error: exErr } = await supabase
            .from('services').select('id').eq('organization_id', orgId);
        if (exErr) {
            toast.error('Hizmetler güncellenemedi');
            console.error('Error reading services:', exErr);
            return false;
        }

        // DB'de gerçekten var olan ID'ler — varsayılan ('1'..'5') ID'ler buraya girmez,
        // dolayısıyla onlar otomatik olarak "yeni satır" (insert) sayılır.
        const existingIds = new Set((existingRows || []).map((r: any) => r.id as string));
        const { toDelete, toUpdate, toInsert } = planServiceWrites(
            svcBase?.shown ?? [],
            svcBase?.loadedIds ?? new Set<string>(),
            existingIds,
            newSettings.services,
            isUntouchedPlaceholder,
        );

        // 1) Kaldırılan hizmetleri sil
        if (toDelete.length > 0) {
            const { error } = await supabase.from('services').delete().in('id', toDelete);
            if (error) {
                toast.error('Hizmetler güncellenemedi');
                console.error('Error deleting services:', error);
                return false;
            }
        }

        // 2) Mevcut hizmetleri güncelle (ID korunur)
        for (const s of toUpdate) {
            const row = { name: s.name, duration: s.duration, color: s.color, price: s.price || null, recall_days: s.recallDays || null, tags: s.tags ?? [] };
            const full = () => ({ ...row, ...notesRow(s), ...(recipeColumn !== false ? { recipe: s.recipe ?? [] } : {}) });
            let { error } = await supabase.from('services').update(full()).eq('id', s.id);
            // Eksik kolon hatası tek tek gelir (önce biri, sonra öteki): en çok iki kez düşürülür.
            for (let i = 0; i < 2 && error; i++) {
                if (isMissingRecipeColumn(error)) recipeColumn = false;
                else if (isMissingNotesColumn(error)) notesColumns = false;
                else break;
                ({ error } = await supabase.from('services').update(full()).eq('id', s.id));
            }
            if (error) {
                toast.error('Hizmetler güncellenemedi');
                console.error('Error updating service:', error);
                return false;
            }
        }

        // 3) Yeni hizmetleri ekle (ID'yi DB üretir)
        if (toInsert.length > 0) {
            const rows = toInsert.map(s => ({
                user_id: user.id,
                organization_id: orgId,
                name: s.name,
                duration: s.duration,
                color: s.color,
                price: s.price || null,
                recall_days: s.recallDays || null,
                tags: s.tags ?? [],
            }));
            const full = () => toInsert.map((s, i) => ({
                ...rows[i], ...notesRow(s), ...(recipeColumn !== false ? { recipe: s.recipe ?? [] } : {}),
            }));
            let { error } = await supabase.from('services').insert(full());
            for (let i = 0; i < 2 && error; i++) {
                if (isMissingRecipeColumn(error)) recipeColumn = false;
                else if (isMissingNotesColumn(error)) notesColumns = false;
                else break;
                ({ error } = await supabase.from('services').insert(full()));
            }
            if (error) {
                toast.error('Hizmetler kaydedilemedi');
                console.error('Error inserting services:', error);
                return false;
            }
        }

        const { data: servicesData, error: servicesRefreshError } = await supabase
            .from('services')
            .select('*')
            .eq('organization_id', orgId)
            .order('created_at');

        if (servicesRefreshError) {
            toast.error('Hizmetler yenilenemedi');
            console.error('Error refreshing services:', servicesRefreshError);
            return false;
        }

        const allUpdated: Service[] = (servicesData || []).map(mapServiceRow);
        const updatedServices = dedupeByName(allUpdated);
        servicesBaseRef.current = {
            shown: updatedServices.length > 0 ? updatedServices : newSettings.services,
            loadedIds: new Set(allUpdated.map((x) => x.id)),
        };

        setSettings((prev) => ({
            ...syncedSettings(prev, newSettings),
            services: updatedServices.length > 0 ? updatedServices : newSettings.services,
        }));
        return true;
    }, [user, orgId, fetchSettings]);

    // ─── Çakışma kontrolü (kaynak = personel bazlı doluluk) ──────────────────
    // Çakışma yalnızca AYNI kaynak içinde geçerlidir:
    //   • Personel seçiliyse → sadece o personelin randevularıyla (farklı
    //     personeller paralel çalışır, çakışma sayılmaz).
    //   • Personel seçili değilse → yalnızca diğer "atanmamış" randevularla
    //     (tek kişilik işletme / walk-in havuzu kendi içinde çakışır).
    // Böylece bir personelin dolu saati başkasının boş saatini bloklamaz.
    const checkConflict = useCallback((date: string, startTime: string, endTime: string, excludeId?: string, staffId?: string, resourceId?: string, resourceCapacity = 1): Reservation | null => {
        const startMin = timeToMinutes(startTime);
        const endMin = timeToMinutes(endTime);
        const target = staffId || null;

        const overlaps = (r: Reservation) => {
            if (r.id === excludeId) return false;
            if (r.date !== date) return false;
            if (r.status === 'cancelled') return false;
            const rStart = timeToMinutes(r.startTime);
            const rEnd = timeToMinutes(r.endTime);
            return startMin < rEnd && rStart < endMin;
        };

        const conflict = reservations.find(r => {
            // Yalnızca aynı kaynağı (aynı personel; ya da ikisi de atanmamış) karşılaştır
            if ((r.staffId || null) !== target) return false;
            return overlaps(r);
        });
        if (conflict) return conflict;

        // Fiziksel kaynak çakışması (051): aynı kaynakta örtüşen randevu sayısı
        // kapasiteyi doldurduysa çakışma (capacity>1 = grup dersi kontenjanı).
        if (resourceId) {
            const sameResource = reservations.filter(r => r.resourceId === resourceId && overlaps(r));
            if (sameResource.length >= Math.max(1, resourceCapacity)) return sameResource[0];
        }

        return null;
    }, [reservations]);

    return useMemo(() => ({
        reservations,
        settings,
        isLoading,
        isSettingsLoading,
        error,
        settingsError,
        orgId,
        addReservation,
        ensureReservationCustomer,
        updateReservation,
        applyCollected,
        refreshReservations,
        claimReservation,
        deleteReservation,
        getReservationsByDate,
        getTodayReservations,
        getUpcomingReservations,
        getStats,
        updateSettings,
        checkConflict,
        sendWebhook: fireWebhook,
        refetch: fetchReservations,
        fetchReservationById,
        refetchSettings: fetchSettings,
    }), [
        reservations, settings, isLoading, isSettingsLoading, error, settingsError, orgId,
        addReservation, ensureReservationCustomer, updateReservation, applyCollected, refreshReservations, claimReservation, deleteReservation,
        getReservationsByDate, getTodayReservations, getUpcomingReservations,
        getStats, updateSettings, checkConflict, fireWebhook, fetchReservations, fetchReservationById, fetchSettings,
    ]);
}

// ─── Paylaşılan kaynak (Context) ─────────────────────────────────────────────
// Tüm uygulamada TEK fetch / TEK state. Provider mantığı bir kez çalıştırır;
// her sayfa aynı veriyi okur ve anında senkron kalır.
export type ReservationsContextValue = ReturnType<typeof useReservationsState>;

export const ReservationsContext = createContext<ReservationsContextValue | null>(null);

// Provider'ın kullanacağı iç state hook'u
export { useReservationsState };

// Tüketici hook — sayfalar bunu çağırmaya devam eder (imza birebir aynı)
export function useReservations(): ReservationsContextValue {
    const ctx = useContext(ReservationsContext);
    if (!ctx) {
        throw new Error('useReservations, <ReservationsProvider> içinde kullanılmalıdır');
    }
    return ctx;
}
