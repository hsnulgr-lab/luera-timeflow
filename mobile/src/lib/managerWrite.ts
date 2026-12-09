/**
 * Müdürün YAZMA yolu.
 *
 * Kurallar `managerWriteMap.ts`te; burada yalnız sorgu kuruluyor.
 *
 * ── Üç koruma, üçü de sunucuda ──────────────────────────────────────────────
 * 1) RLS — org süzgeci (`A1`); yanlış salonun satırına yazılamaz.
 * 2) İYİMSER KİLİT (092) — `.eq('updated_at', okunan)`. Kart açıldıktan sonra
 *    başka bir cihaz değiştirdiyse UPDATE sıfır satır günceller ve ekran ezmek
 *    yerine farkı gösterir.
 * 3) ÇAKIŞMA (060) — aynı personelin randevuları üst üste binemez. Ekrandaki
 *    uygunluk kontrolü hızlı geri bildirim; SON SÖZ tetikleyicinin.
 */

import { supabase } from './supabase';
import { waResultOf, type WaResult } from './actionPill.ts';
import { outcomeOf, type WriteOutcome } from './managerWriteMap.ts';
import type { NudgeResult } from './actionPill.ts';
import { forgetOrg, OrgError } from './managerSource';
import { resolveOrg } from './managerSource';
import type { Appt } from './calendar.ts';
import {
    createOutcomeOf, insertRowOf, PAST_LINE, phoneVariants, storedPhone, tooEarly, webhookBody,
    type CreateOutcome, type NewAppointment, type WaFailReason,
} from './createLive.ts';
import { RES_COLS, toAppt } from './managerMap.ts';
import type { CatalogService } from './cashBuild.ts';
import { staffColorOf, staffRoleOf, type AddFailure } from './teamAdd.ts';
import { clampSessions, type PackageSaleInput, type PackageSaleOutcome } from './packageSale.ts';
import { coverRefusalOf, type CoverRefusal } from './createPackage.ts';
import {
    planPaymentFailureOf, planPaymentRow, type PlanPaymentFailure, type PlanPaymentInput,
} from './planPayment.ts';
import type { DaySchedule, NotificationKey, SalonService } from './managerProfile.ts';
import { prefsPatchOf } from './notificationPrefs.ts';
import { fetchOrgSettings, fetchPackageTypes, fetchServices, type HoursRow, type PrefsRow } from './managerSource';
import { waCancellation, waReschedule } from './waText.ts';
import { todayISO } from './calendar.ts';
import { typePatchOf, type PackageType } from './packageBook.ts';
import {
    servicePatchOf, workingHoursOf, type SettingsOutcome,
} from './settingsMap.ts';

/** Vana kapalıysa hiç yazma denenmiyor. */
async function writesPaused(): Promise<boolean> {
    const { data, error } = await supabase
        .from('app_flags').select('value').eq('key', 'MANAGER_WRITES_ENABLED').maybeSingle()
        .returns<{ value?: string } | null>();
    /*
     * Bayrak OKUNAMAZSA yazma DURMUYOR.
     *
     * Ters kurgu ("okunamadıysa kapat") daha güvenli görünür ama bir ağ
     * boşluğu bütün salonu durdururdu. Vananın işi olağan durumu değiştirmek
     * değil, olağandışı durumda müdahale edebilmek — 093'teki gerekçenin
     * aynısı.
     */
    if (error) return false;
    return data?.value === 'off';
}

async function orgId(): Promise<string> {
    const choice = await resolveOrg();
    if (!choice.ok) throw new OrgError(choice.reason);
    return choice.id;
}

/**
 * Randevunun alanlarını günceller.
 *
 * `expectedUpdatedAt` ZORUNLU ve `null` kabul edilmiyor: damgası okunmamış bir
 * randevuya yazmak, kilidi baştan devre dışı bırakmak olurdu.
 */
export async function updateAppointment(
    id: string,
    expectedUpdatedAt: string,
    patch: Record<string, unknown>,
    staffName?: string | null,
): Promise<WriteOutcome> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const { data, error } = await supabase
            .from('reservations')
            .update(patch)
            .eq('id', id)
            .eq('organization_id', organizationId)
            .eq('updated_at', expectedUpdatedAt)
            // Yeni damga GERİ İSTENİYOR: sonraki yazma onu kullanacak. Yoksa
            // ikinci değişiklik kendi ilk yazmasına takılırdı.
            .select('updated_at')
            .returns<{ updated_at?: string }[]>();
        const outcome = outcomeOf(error, staffName, data?.length ?? 0);
        if (outcome.ok) {
            return { ok: true, updatedAt: data?.[0]?.updated_at ?? null };
        }
        return outcome;
    } catch (cause) {
        // Org reddi yazma hatası DEĞİL: kimliği unut, çağıran ekran kendi
        // durum bloğunu çizsin.
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

/**
 * Randevuyu SİLER — masaüstünün `deleteReservation`'ıyla aynı işlem.
 *
 * Kartın "Sil" satırı bugüne kadar yalnız kartı KAPATIYORDU: müdür sildiğini
 * sanıyor, randevu duruyordu. İptal (`status: 'cancelled'`) ile silme ayrı iki
 * şey ve kart ikisini ayrı satırda soruyor; birini ötekine çevirmek de doğru
 * olmazdı — iptal edilmiş randevu kayıtta kalır, silinen kalmaz.
 *
 * Masaüstünde olmayan iki koruma burada var: org süzgeci ve iyimser kilit.
 * Kilit, açık duran bir kartın arka planda değişmiş bir randevuyu silmesini
 * engelliyor — silme geri alınamaz olduğu için en çok burada gerekli.
 */
export async function deleteAppointment(
    id: string,
    expectedUpdatedAt: string,
): Promise<WriteOutcome> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const { data, error } = await supabase
            .from('reservations')
            .delete()
            .eq('id', id)
            .eq('organization_id', organizationId)
            .eq('updated_at', expectedUpdatedAt)
            // Silinen satır GERİ İSTENİYOR: "hata yok ama satır da yok" hâli
            // kilidin tutmadığı anlamına geliyor ve `outcomeOf` onu bayat
            // sayıyor. İstenmezse silinmemiş bir randevu silinmiş görünürdü.
            .select('id')
            .returns<{ id: string }[]>();
        return outcomeOf(error, null, data?.length ?? 0);
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

// ── Ekipten çıkar ───────────────────────────────────────────────────────────

/**
 * Personeli ekipten çıkar — masaüstünün "Personel sil"inin aynısı: satır
 * PASİFE alınıyor (`is_active = false`), silinmiyor. Geçmiş randevular,
 * Kasa ve performans adını taşımaya devam ediyor; telefon oturumu düşüyor
 * (staff-api yalnız aktif personeli tanıyor).
 *
 * Satır GERİ İSTENİYOR: RLS bir yazmayı hatasız ama satırsız reddediyor;
 * istenmezse çıkarılmamış biri çıkarılmış görünürdü.
 */
export async function removeStaffMember(
    staffId: string,
): Promise<{ ok: true } | { ok: false; reason: 'offline' | 'not_allowed' | 'failed' }> {
    if (await writesPaused()) return { ok: false, reason: 'failed' };
    try {
        const organizationId = await orgId();
        const { data, error } = await supabase
            .from('staff')
            .update({ is_active: false })
            .eq('id', staffId)
            .eq('organization_id', organizationId)
            .select('id')
            .returns<{ id: string }[]>();
        if (error) {
            return { ok: false, reason: /network|fetch/i.test(error.message ?? '') ? 'offline' : 'failed' };
        }
        return (data?.length ?? 0) === 1 ? { ok: true } : { ok: false, reason: 'not_allowed' };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, reason: /network|fetch/i.test(String(cause)) ? 'offline' : 'failed' };
    }
}

// ── Personel ekle ───────────────────────────────────────────────────────────

/**
 * Personel ekle — masaüstünün "Personel ekle"sinin yazdığı satır
 * (`useStaff.addStaff`): ad, meslek, rol, renk, aktif. Çalışma saati boş
 * (işletmenin saatleri), şifre boş (kişi Telefon bağla ile kendisi
 * belirliyor). Rol ve renk `start_team`in kuralıyla (`teamAdd.ts`).
 *
 * Renk için salonun bütün satırlarının rengi okunuyor (pasifler dahil,
 * sunucu da öyle sayıyor). Satır GERİ İSTENİYOR: RLS reddi hatasız ama
 * satırsız dönebilir; istenmezse eklenmemiş biri eklenmiş görünürdü.
 */
export async function addStaffMember(input: { name: string; specialty: string }): Promise<
    { ok: true; id: string } | { ok: false; reason: AddFailure }
> {
    if (await writesPaused()) return { ok: false, reason: 'failed' };
    const offline = (message: string) => /network|fetch/i.test(message);
    try {
        const organizationId = await orgId();
        const { data: crew, error: crewError } = await supabase
            .from('staff')
            .select('color')
            .eq('organization_id', organizationId)
            .returns<{ color: string | null }[]>();
        if (crewError) return { ok: false, reason: offline(crewError.message ?? '') ? 'offline' : 'failed' };

        const specialty = input.specialty.trim() || null;
        const { data, error } = await supabase
            .from('staff')
            .insert({
                organization_id: organizationId,
                name: input.name.trim(),
                specialty,
                role: staffRoleOf(specialty),
                color: staffColorOf((crew ?? []).map((row) => row.color)),
                is_active: true,
            })
            .select('id')
            .returns<{ id: string }[]>();
        if (error) {
            if (error.code === '42501') return { ok: false, reason: 'not_allowed' };
            return { ok: false, reason: offline(error.message ?? '') ? 'offline' : 'failed' };
        }
        const id = data?.[0]?.id;
        return id ? { ok: true, id } : { ok: false, reason: 'not_allowed' };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, reason: offline(String(cause)) ? 'offline' : 'failed' };
    }
}

// ── Randevu oluştur ─────────────────────────────────────────────────────────

/** Kurulan randevu — takvimin ve onay ekranının okuduğu şekil. */
export type CreatedAppointment = Appt & { updated_at: string | null };

/**
 * Numarası verilmiş müşterinin KİMLİĞİ — masaüstünün `resolveCustomerId`i.
 *
 *   1. Aynı numara (her yazımıyla) aranır; aktif kayıt önce, en eskisi.
 *   2. Arşivdeyse geri açılır — yoksa ekranda görünmeyen bir kişiye randevu
 *      bağlanırdı.
 *   3. Yoksa açılır. Aynı anda başka bir cihaz aynı numarayı açtıysa
 *      tekillik (072) reddeder; o zaman o kayıt yeniden aranıp kullanılır.
 */
async function resolveCustomer(
    organizationId: string,
    userId: string,
    name: string,
    phone: string,
): Promise<string> {
    const lookup = async () => {
        const { data, error } = await supabase.from('customers').select('id, is_active')
            .eq('organization_id', organizationId)
            .in('phone', phoneVariants(phone))
            .order('is_active', { ascending: false })
            .order('created_at', { ascending: true })
            .limit(1)
            .returns<{ id: string; is_active: boolean | null }[]>();
        if (error) throw error;
        return data?.[0] ?? null;
    };

    const existing = await lookup();
    if (existing) {
        if (existing.is_active === false) {
            const { error } = await supabase.from('customers')
                .update({ is_active: true, updated_at: new Date().toISOString() })
                .eq('id', existing.id).eq('organization_id', organizationId);
            if (error) throw error;
        }
        return existing.id;
    }

    const { data, error } = await supabase.from('customers')
        .insert({
            user_id: userId,
            organization_id: organizationId,
            name: name.trim(),
            phone: storedPhone(phone),
            email: null,
            notes: '',
        })
        .select('id')
        .single()
        .returns<{ id: string }>();
    if (!error && data) return data.id;
    if (error?.code === UNIQUE_VIOLATION) {
        const raced = await lookup();
        if (raced) return raced.id;
    }
    throw error ?? new Error('customer_insert_empty');
}

/** Postgres: tekillik ihlali. */
const UNIQUE_VIOLATION = '23505';

/**
 * Yeni randevu.
 *
 * Ekrandaki uygunluk rayı HIZLI geri bildirim; son söz sunucunun. 060 ya da
 * 076 reddederse kayıt oluşmaz ve sonuç müdüre NE YAPACAĞINI söyler.
 *
 * Müşteri kaydı randevudan ÖNCE açılıyor (masaüstü de öyle): randevu çakışmaya
 * takılırsa kayıt kalır — aynı kişi bir sonraki denemede yeniden kullanılır,
 * ikinci kayıt açılmaz.
 */
export async function createAppointment(
    input: NewAppointment,
    staffName: string | null,
    context: { nowMs: number; toleranceMin: number },
): Promise<{ outcome: CreateOutcome; row: CreatedAppointment | null }> {
    if (tooEarly(input.dateISO, input.startMinutes, context.nowMs, context.toleranceMin)) {
        return { outcome: { ok: false, kind: 'past', message: PAST_LINE }, row: null };
    }
    if (await writesPaused()) return { outcome: { ok: false, kind: 'paused' }, row: null };
    try {
        const organizationId = await orgId();
        const { data: sessionData } = await supabase.auth.getSession();
        const userId = sessionData?.session?.user?.id;
        if (!userId) throw new OrgError('no_session');

        const digits = storedPhone(input.customerPhone).replace(/\D/g, '');
        const customerId = input.customerId
            ?? (digits.length >= 10
                ? await resolveCustomer(organizationId, userId, input.customerName, input.customerPhone ?? '')
                : null);

        const { data, error } = await supabase.from('reservations')
            .insert(insertRowOf({ ...input, customerId }, { userId, organizationId }))
            .select(`${RES_COLS}, updated_at`)
            .single()
            .returns<Record<string, unknown>>();
        const outcome = createOutcomeOf(error, staffName);
        if (!outcome.ok || !data) return { outcome: outcome.ok ? { ok: false, kind: 'failed' } : outcome, row: null };
        return { outcome, row: { ...toAppt(data), updated_at: (data.updated_at as string | null) ?? null } };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { outcome: { ok: false, kind: 'failed' }, row: null };
    }
}

/**
 * Müşteriye randevu onayı — masaüstüyle AYNI yol ve aynı tür (`confirmation`).
 *
 * Proxy salonun "randevu onayı" anahtarına bakıyor; kapalıysa göndermiyor.
 * Gönderim otomatik DEĞİL (kullanıcı kararı): müdür onay ekranında metni görüp
 * düğmeye basıyor.
 */
export async function sendConfirmation(input: {
    phone: string; text: string; customerId: string | null;
}): Promise<{ ok: true } | { ok: false; reason: WaFailReason | null }> {
    try {
        const choice = await resolveOrg();
        const { data, error } = await supabase.functions.invoke('whatsapp-proxy', {
            body: {
                action: 'send',
                phone: input.phone,
                text: input.text,
                kind: 'confirmation',
                customerId: input.customerId,
                // Çok üyeli hesapta sunucu salonu tahmin etmesin.
                orgId: choice.ok ? choice.id : undefined,
            },
        });
        if (error) return { ok: false, reason: null };
        const body = (data ?? {}) as { ok?: boolean; reason?: WaFailReason; error?: string };
        if (body.ok === true) return { ok: true };
        return { ok: false, reason: body.reason ?? null };
    } catch {
        return { ok: false, reason: null };
    }
}

/**
 * Akıştaki "Yaz" — Müdür 34 · v2.
 *
 * Mesaj SALONUN numarasından, sunucunun tek gönderim kapısından gidiyor
 * (`whatsapp-proxy` → `sendWA`). Eskiden müdürün kendi WhatsApp'ı metinsiz
 * açılıyordu: müdür uygulamadan çıkıyor, mesajı elle yazıyor, kart sonucu
 * hiç bilmiyordu.
 *
 * `kind: 'manual'` — müdürün elle tetiklediği mesaj; kota dışı
 * (`_shared/wa.ts · UNMETERED`), onay anahtarına da bağlı değil.
 *
 * Sonuç HİÇBİR ZAMAN fırlatılmıyor: kart her hâlde bir satır yazabilmeli.
 */
export async function sendWaNudge(input: {
    phone: string; text: string; customerId: string | null;
}): Promise<WaResult> {
    try {
        const choice = await resolveOrg();
        const { data, error } = await supabase.functions.invoke('whatsapp-proxy', {
            body: {
                action: 'send',
                phone: input.phone,
                text: input.text,
                kind: 'manual',
                customerId: input.customerId,
                orgId: choice.ok ? choice.id : undefined,
            },
        });
        if (error) return 'failed';
        return waResultOf(data as { ok?: boolean; reason?: string; queued?: boolean } | null);
    } catch {
        return 'failed';
    }
}

/**
 * Telefondan iptalde müşteriye haber (1.0.2, 2026-11-09) — masaüstündeki
 * "Müşteriye haber ver" kutusunun karşılığı. Eskiden telefondan iptal edilen
 * randevu için müşteriye hiçbir şey gitmiyordu; aynı salon masaüstünden iptal
 * edince haber veriyordu.
 *
 * Metin masaüstündekinin aynısı (`waText.waCancellation`; işletme adı ve ton
 * sahibin ayar satırından). Tür `cancellation`: işlemin karşılığı, kotaya
 * girmez (sunucunun izin listesinde). Sonuç fırlatılmaz.
 */
export async function sendCancelNotice(appointment: Appt): Promise<WaResult> {
    if (!appointment.customer_phone) return 'invalid_phone';
    try {
        const settings = await fetchOrgSettings('business_name, comms');
        const text = waCancellation({
            customerName: appointment.customer_name,
            dateISO: appointment.date,
            startTime: appointment.start_time,
            service: appointment.service,
            businessName: String(settings?.business_name ?? '').trim(),
            comms: settings?.comms ?? null,
            todayISO: todayISO(),
        });
        const choice = await resolveOrg();
        const { data, error } = await supabase.functions.invoke('whatsapp-proxy', {
            body: {
                action: 'send',
                phone: appointment.customer_phone,
                text,
                kind: 'cancellation',
                customerId: appointment.customer_id,
                orgId: choice.ok ? choice.id : undefined,
            },
        });
        if (error) return 'failed';
        return waResultOf(data as { ok?: boolean; reason?: string; queued?: boolean } | null);
    } catch {
        return 'failed';
    }
}

/**
 * Taşımadan sonra müşteriye haber (2026-11-10) — "taşındı" sayfasındaki
 * "WhatsApp'tan haber ver". Eskiden taşınan randevu için müşteriye hiçbir şey
 * gitmiyordu; yeni saati ancak 24 saat önceki hatırlatmada öğreniyordu.
 *
 * `appointment` TAŞINMIŞ hâli (yeni saat); `oldStartTime` eski saat. Tür
 * `reschedule`: işlemin karşılığı, kotaya girmez (sunucunun izin listesinde).
 * Sonuç fırlatılmaz.
 */
export async function sendRescheduleNotice(appointment: Appt, oldStartTime: string): Promise<WaResult> {
    if (!appointment.customer_phone) return 'invalid_phone';
    try {
        const settings = await fetchOrgSettings('business_name, comms');
        const text = waReschedule({
            customerName: appointment.customer_name,
            dateISO: appointment.date,
            startTime: appointment.start_time,
            oldStartTime,
            service: appointment.service,
            businessName: String(settings?.business_name ?? '').trim(),
            comms: settings?.comms ?? null,
            todayISO: todayISO(),
        });
        const choice = await resolveOrg();
        const { data, error } = await supabase.functions.invoke('whatsapp-proxy', {
            body: {
                action: 'send',
                phone: appointment.customer_phone,
                text,
                kind: 'reschedule',
                customerId: appointment.customer_id,
                orgId: choice.ok ? choice.id : undefined,
            },
        });
        if (error) return 'failed';
        return waResultOf(data as { ok?: boolean; reason?: string; queued?: boolean } | null);
    } catch {
        return 'failed';
    }
}

/**
 * Akıştaki "Personele söyle" — müdürden personele KASITLI bildirim.
 *
 * Personel zaten olay anında bildirim alıyor (atama, müşteri geldi, iptal,
 * saat değişti). Bu düğme YENİ BİR OLAY DUYURMUYOR: müdür, personelin
 * kaçırdığını düşündüğü kartı kasten yeniden gönderiyor — telefon cepte,
 * sessizde, kabinde olabilir. Sunucu başlığı bu yüzden `Müdür:` ile açıyor.
 *
 * METNİ SUNUCU KURUYOR. Telefon yalnız HANGİ randevu ve HANGİ kart olduğunu
 * söylüyor; ad, hizmet ve saat veritabanından okunuyor. Telefonun elindeki
 * kopya bayat olabilir ve personele bayat bilgi göndermek, hiç göndermemekten
 * kötü.
 *
 * Sonuç fırlatılmıyor ama YUTULMUYOR da: kart "söylendi" damgasını ancak
 * gerçekten gönderildiyse basabilmeli. `no_staff` ayrı duruyor — personeli
 * olmayan randevuda gönderilecek kimse yok ve bu bir hata değil.
 */
export async function sendStaffNudge(input: {
    reservationId: string; kind: string;
}): Promise<NudgeResult> {
    try {
        const { data, error } = await supabase.functions.invoke('staff-nudge', {
            body: { reservationId: input.reservationId, kind: input.kind },
        });
        if (error) return 'failed';
        const body = (data ?? {}) as { sent?: number; note?: string; error?: string };
        if (body.note === 'no_staff') return 'no_staff';
        if (typeof body.sent !== 'number') return 'failed';
        // `sent: 0` abonelik yok demek — personelin telefonu bağlı değil ya
        // da bildirim izni kapalı. Damga basılmamalı (olmayan bir teslimatı
        // iddia ederdi), ama bu bir HATA da değil: "tekrar dene" demek
        // müdüre işe yaramayacak bir hamle önermekti (2026-10-15, telefon).
        return body.sent > 0 ? 'ok' : 'unreachable';
    } catch {
        return 'failed';
    }
}

/**
 * Salonun dış otomasyon adresine "randevu kuruldu" — masaüstünün
 * `fireWebhook`i: 8 saniyelik zaman aşımı, sonucu BEKLENMEZ, hatası randevuyu
 * bozmaz. Adres yoksa hiç çağrılmıyor.
 */
export function fireCreatedWebhook(url: string | null, row: CreatedAppointment, staffName: string | null): void {
    if (!url) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: webhookBody({
            id: row.id,
            customer_name: row.customer_name,
            customer_phone: row.customer_phone ?? '',
            date: row.date,
            start_time: row.start_time,
            end_time: row.end_time,
            service: row.service,
            status: row.status,
            notes: row.notes,
            staff_id: row.staff_id ?? null,
        }, staffName, new Date().toISOString()),
        signal: controller.signal,
    })
        .catch(() => undefined)
        .finally(() => clearTimeout(timer));
}

// ── Ayarlar ─────────────────────────────────────────────────────────────────

/**
 * Çalışma saatleri — okunan SATIRA, kilitli.
 *
 * `updated_at` eşleşmezse 0 satır güncellenir ve bu bir hata DEĞİLDİR;
 * `stale` dönüyor, ekran güncel saatleri okuyup gösteriyor. Masaüstünün
 * ayar sayfası satırı bütünüyle ezdiği için telefonun kilitsiz yazması,
 * masaüstünde az önce değiştirilmiş başka bir ayarı geri almaya açıktı —
 * `working_hours` dışında hiçbir kolona dokunulmuyor.
 */
/**
 * Bir bildirim anahtarını yazar (105).
 *
 * `saveWorkingHours` ile birebir aynı desen: yazma kapısı, iyimser kilit,
 * dönen satırın kendisi. İki ayrı davranış öğrenmesin diye.
 *
 * Yazılan şey TEK ANAHTAR değil, birleştirilmiş nesne (`prefsPatchOf`):
 * bilinmeyen anahtarlar korunuyor. Gövdeyi sıfırdan kurmak, ileride eklenen
 * bir anahtarı sessizce silmek olurdu.
 */
export async function saveNotificationPref(
    key: NotificationKey,
    value: boolean,
    row: PrefsRow,
): Promise<SettingsOutcome<PrefsRow>> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const next = prefsPatchOf(row.raw, key, value);
        const stampedAt = new Date().toISOString();
        let query = supabase.from('settings')
            .update({ notification_prefs: next, updated_at: stampedAt })
            .eq('organization_id', organizationId)
            .eq('user_id', row.userId);
        query = row.stamp === null ? query.is('updated_at', null) : query.eq('updated_at', row.stamp);
        const { data, error } = await query
            .select('user_id, notification_prefs, updated_at')
            .returns<Record<string, unknown>[]>();
        if (error) return { ok: false, kind: 'failed' };
        const saved = data?.[0];
        // Hata yok ama satır da yok: başka bir cihaz az önce değiştirmiş.
        // Kontrol edilmezse yazma "başarılı" görünür ve müdür yapılmamış bir
        // değişikliği yapılmış sanar — kilidin hiç olmamasından kötü.
        if (!saved) return { ok: false, kind: 'stale' };
        return {
            ok: true,
            value: {
                raw: saved.notification_prefs ?? next,
                userId: String(saved.user_id ?? row.userId),
                stamp: (saved.updated_at as string | null) ?? stampedAt,
            },
        };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

export async function saveWorkingHours(
    schedules: readonly DaySchedule[],
    row: HoursRow,
): Promise<SettingsOutcome<HoursRow>> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const next = workingHoursOf(schedules, row.raw);
        const stampedAt = new Date().toISOString();
        let query = supabase.from('settings')
            .update({ working_hours: next, updated_at: stampedAt })
            .eq('organization_id', organizationId)
            .eq('user_id', row.userId);
        query = row.stamp === null ? query.is('updated_at', null) : query.eq('updated_at', row.stamp);
        const { data, error } = await query
            .select('user_id, working_hours, updated_at')
            .returns<Record<string, unknown>[]>();
        if (error) return { ok: false, kind: 'failed' };
        const saved = data?.[0];
        if (!saved) return { ok: false, kind: 'stale' };
        return {
            ok: true,
            value: {
                raw: saved.working_hours ?? next,
                userId: String(saved.user_id ?? row.userId),
                stamp: (saved.updated_at as string | null) ?? stampedAt,
            },
        };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

/**
 * Hizmet ekle ya da güncelle — `services` tablosu.
 *
 * Yalnız müdürün değiştirdiği dört alan yazılıyor (`servicePatchOf`);
 * uygunluk etiketleri ve dönüş periyodu masaüstünde kaldığı gibi kalıyor.
 * Başarıda katalog yeniden okunuyor: ekran KENDİ tahminini değil, satırın
 * gerçek hâlini gösteriyor.
 */
export async function saveSalonService(
    service: SalonService,
    isNew: boolean,
): Promise<SettingsOutcome<CatalogService[]>> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const patch = servicePatchOf(service);
        if (isNew) {
            const { data: sessionData } = await supabase.auth.getSession();
            const userId = sessionData?.session?.user?.id;
            if (!userId) throw new OrgError('no_session');
            const { error } = await supabase.from('services')
                .insert({ ...patch, user_id: userId, organization_id: organizationId });
            if (error) return { ok: false, kind: 'failed' };
        } else {
            const { data, error } = await supabase.from('services')
                .update(patch)
                .eq('id', service.id)
                .eq('organization_id', organizationId)
                .select('id')
                .returns<{ id: string }[]>();
            if (error) return { ok: false, kind: 'failed' };
            // Satır yok: başka bir cihaz az önce sildi.
            if (!data || data.length === 0) return { ok: false, kind: 'stale' };
        }
        return { ok: true, value: await fetchServices() };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

/**
 * Hizmeti sil. Randevular hizmeti ADIYLA taşıyor; geçmiş randevular etkilenmez
 * (masaüstü de satırı silerek kaldırıyor). Bekleme listesindeki bağ 020'nin
 * `on delete set null`u ile düşer.
 */
export async function deleteSalonService(id: string): Promise<SettingsOutcome<CatalogService[]>> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const { error } = await supabase.from('services')
            .delete()
            .eq('id', id)
            .eq('organization_id', organizationId);
        if (error) return { ok: false, kind: 'failed' };
        return { ok: true, value: await fetchServices() };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

// ── Paket türleri (1.0.1) ───────────────────────────────────────────────────

/**
 * Paket türü ekle ya da güncelle — `package_templates` (069), masaüstünün
 * "Paket tanımları"yla aynı satır.
 *
 * Güncelleme yalnız ad, seans ve bedeli yazıyor (`typePatchOf`); renk ve
 * geçerlilik masaüstünde kaldığı gibi kalıyor. Satılmış paketler türü
 * KOPYALADIĞI için (başlık, seans, bedel) değişiklik onlara dokunmaz.
 * Başarıda liste yeniden okunuyor: ekran kendi tahminini değil, satırların
 * gerçek hâlini gösteriyor.
 */
export async function savePackageType(
    input: { id: string | null; name: string; sessions: number; price: number },
): Promise<SettingsOutcome<PackageType[]>> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const patch = typePatchOf(input);
        if (input.id === null) {
            const { error } = await supabase.from('package_templates')
                .insert({ ...patch, organization_id: organizationId });
            if (error) return { ok: false, kind: 'failed' };
        } else {
            const { data, error } = await supabase.from('package_templates')
                .update({ ...patch, updated_at: new Date().toISOString() })
                .eq('id', input.id)
                .eq('organization_id', organizationId)
                .eq('is_active', true)
                .select('id')
                .returns<{ id: string }[]>();
            if (error) return { ok: false, kind: 'failed' };
            // Satır yok: başka bir cihaz az önce kaldırdı.
            if (!data || data.length === 0) return { ok: false, kind: 'stale' };
        }
        return { ok: true, value: await fetchPackageTypes() };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

/**
 * Paket türünü kaldır = PASİFLEŞTİR (masaüstünün `removeTemplate`i). Satır
 * silinmiyor: satılmış paketlerin izi kalsın. Satış ekranı yalnız etkinleri
 * okuyor, tür oradan düşüyor.
 */
export async function removePackageType(id: string): Promise<SettingsOutcome<PackageType[]>> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const { data, error } = await supabase.from('package_templates')
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('organization_id', organizationId)
            .eq('is_active', true)
            .select('id')
            .returns<{ id: string }[]>();
        if (error) return { ok: false, kind: 'failed' };
        if (!data || data.length === 0) return { ok: false, kind: 'stale' };
        return { ok: true, value: await fetchPackageTypes() };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

// ── Müşteri notu (Müdür 23 v2) ──────────────────────────────────────────────

export type NoteOutcome = { ok: true } | { ok: false; kind: 'paused' | 'stale' | 'failed' };

/**
 * Müşterinin notunu yaz — `customers.notes`, masaüstünün okuduğu alanın
 * AYNISI. Kart birden çok paragrafı ayrı satır gösteriyor ama kayıt tek metin;
 * sayfa ham metni açıp ham metni yazıyor.
 *
 * Başarısızsa kart eski notu gösterir ve sayfa açık kalır; "kaydedildi"
 * denmez. Satır yoksa (başka cihaz müşteriyi sildi) `stale`.
 */
export async function saveCustomerNotes(customerId: string, text: string): Promise<NoteOutcome> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const clean = text.trim();
        const { data, error } = await supabase.from('customers')
            .update({ notes: clean || null })
            .eq('id', customerId)
            .eq('organization_id', organizationId)
            .select('id')
            .returns<{ id: string }[]>();
        if (error) return { ok: false, kind: 'failed' };
        if (!data || data.length === 0) return { ok: false, kind: 'stale' };
        return { ok: true };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

// ── Paket sat (Müdür 35) ─────────────────────────────────────────────────────

/**
 * Paketi yazar — masaüstünün `useOrgPackages.addPackage`iyle AYNI satır.
 *
 * ÇİFT OLUŞTURMA: kimlik istemcide üretiliyor. Cevap kaybolur ve "Yeniden
 * dene"ye basılırsa aynı kimlik ikinci kez yazılamıyor (23505); o durumda
 * satırın gerçekten orada olduğu okunup BAŞARI sayılıyor.
 *
 * Para satırı YAZILMIYOR: peşinat ve taksit masaüstünün işi.
 */
export async function createPackage(input: PackageSaleInput): Promise<PackageSaleOutcome> {
    if (await writesPaused()) return { ok: false, kind: 'paused' };
    try {
        const organizationId = await orgId();
        const payload: Record<string, unknown> = {
            id: input.id,
            organization_id: organizationId,
            customer_id: input.customerId,
            title: input.title.trim(),
            total_amount: Math.max(0, Math.round(input.totalAmount)),
            session_count: clampSessions(input.sessionCount),
            sessions_done: 0,
            status: 'active',
            plan_kind: 'paket',
        };
        let { error } = await supabase.from('treatment_plans').insert(payload);
        // 077 yoksa tür kolonu yok — kolonsuz yeniden (masaüstünün düşüşü).
        if (error && `${error.message ?? ''} ${error.details ?? ''}`.includes('plan_kind')) {
            delete payload.plan_kind;
            ({ error } = await supabase.from('treatment_plans').insert(payload));
        }
        if (!error) return { ok: true };
        if (error.code === '23505') {
            const { data } = await supabase.from('treatment_plans').select('id')
                .eq('id', input.id).eq('organization_id', organizationId).maybeSingle();
            return data ? { ok: true } : { ok: false, kind: 'failed' };
        }
        // Müşteri silinmiş: yabancı anahtar tutmuyor.
        if (error.code === '23503') return { ok: false, kind: 'stale' };
        return { ok: false, kind: 'failed' };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, kind: 'failed' };
    }
}

// ── Paket ödemesi (1.0.1) ───────────────────────────────────────────────────

export type PlanPaymentOutcome = { ok: true } | { ok: false; failure: PlanPaymentFailure };

/**
 * Paketin peşinatı ya da kalan borcu — masaüstü Kasa'nın paket biletiyle
 * AYNI `payments` satırı (`planPayment.planPaymentRow`).
 *
 * Tutarın sınırı sunucuda (061): sıfır ve kalan borcu aşan tutar reddediliyor.
 * ÇİFT TAHSİLAT YOK: kimlik istemcide üretiliyor; cevap kaybolup yeniden
 * basılırsa aynı kimlik ikinci kez yazılamıyor (23505) — o durumda satırın
 * gerçekten orada olduğu okunup BAŞARI sayılıyor (`createPackage`in kuralı).
 */
export async function collectPlanPayment(input: PlanPaymentInput): Promise<PlanPaymentOutcome> {
    if (await writesPaused()) return { ok: false, failure: 'paused' };
    try {
        const organizationId = await orgId();
        const { data: sessionData } = await supabase.auth.getSession();
        const userId = sessionData?.session?.user?.id;
        if (!userId) throw new OrgError('no_session');
        const { error } = await supabase.from('payments')
            .insert(planPaymentRow(input, { organizationId, userId }));
        if (!error) return { ok: true };
        if (error.code === '23505') {
            const { data } = await supabase.from('payments').select('id')
                .eq('id', input.id).eq('organization_id', organizationId).maybeSingle();
            return data ? { ok: true } : { ok: false, failure: 'failed' };
        }
        return { ok: false, failure: planPaymentFailureOf(error) };
    } catch (cause) {
        if (cause instanceof OrgError) { forgetOrg(); throw cause; }
        return { ok: false, failure: 'offline' };
    }
}

// ── Kasa · düzelt ve geri al (111 · v4 C2/C3) ───────────────────────────────

export type PaymentWriteOutcome = { ok: true } | { ok: false; code: string };

/**
 * Sunucunun hayırları — 111 ve 061 `raise exception` metnini taşıyor ve
 * PostgREST onu `message`a koyuyor. Sırası önemli değil: adların hiçbiri
 * ötekinin parçası değil.
 */
const PAYMENT_REFUSALS = [
    'no_change', 'zero_amount', 'bad_method', 'already_voided', 'payment_not_found',
    'subscription_inactive', 'installment_payment_exceeds_balance', 'plan_payment_exceeds_balance',
    'plan_payment_amount_must_be_positive',
] as const;

function paymentRefusal(error: { code?: string | null; message?: string | null }): string {
    const message = String(error.message ?? '');
    const known = PAYMENT_REFUSALS.find((code) => message.includes(code));
    if (known) return known;
    if (error.code === '42501') return 'subscription_inactive';
    // İstek hiç gitmedi: supabase-js ağ hatasını fırlatmıyor, `message`a yazıyor.
    if (/network request failed|failed to fetch/i.test(message)) return 'offline';
    return 'failed';
}

/**
 * Tahsilatı DÜZELT — tutar ve/veya yöntem (v4 · C3).
 *
 * Bir güncelleme DEĞİL: sunucu eski satırı damgalıyor ve yenisini eskisinin
 * tam kopyası olarak yazıyor, ikisi tek işlemde (`correct_payment`). Saat
 * (`paid_at`) yerinde kalıyor; düzeltmenin saati yeni satırın `created_at`i.
 */
export async function correctPayment(
    paymentId: string,
    amount: number,
    method: string,
): Promise<PaymentWriteOutcome> {
    if (await writesPaused()) return { ok: false, code: 'paused' };
    try {
        const { error } = await supabase.rpc('correct_payment', {
            p_payment: paymentId,
            p_amount: amount,
            p_method: method,
        });
        return error ? { ok: false, code: paymentRefusal(error) } : { ok: true };
    } catch {
        return { ok: false, code: 'offline' };
    }
}

/**
 * Tahsilatı GERİ AL (v4 · C2) — damgalar ve adisyonu yeniden açar.
 *
 * Adisyon yalnız başka canlı tahsilat kalmadıysa açılıyor (bölünmüş ödeme);
 * kararı sunucu kilitle veriyor (`revert_payment`). Açılan adisyon Gün'de
 * G4 kartına, Kasa'da turuncu şeride döner.
 */
/**
 * Paketten karşıla (153 · tek kişilik kumanda): bağsız seansı pakete bağlar;
 * seans bitmişse hak AYNI işlemde düşer (`cover_reservation_from_plan`).
 * Hak hesabı ve bütün retler sunucuda; burada yalnız sebep çevriliyor.
 */
export async function coverFromPackage(
    planId: string,
    reservationId: string,
): Promise<{ ok: true } | { ok: false; code: CoverRefusal }> {
    if (await writesPaused()) return { ok: false, code: 'paused' };
    try {
        const { error } = await supabase.rpc('cover_reservation_from_plan', {
            p_plan_id: planId, p_reservation_id: reservationId,
        });
        return error ? { ok: false, code: coverRefusalOf(error) } : { ok: true };
    } catch {
        return { ok: false, code: 'offline' };
    }
}

export async function revertPayment(paymentId: string): Promise<PaymentWriteOutcome> {
    if (await writesPaused()) return { ok: false, code: 'paused' };
    try {
        const { error } = await supabase.rpc('revert_payment', { p_payment: paymentId });
        return error ? { ok: false, code: paymentRefusal(error) } : { ok: true };
    } catch {
        return { ok: false, code: 'offline' };
    }
}

