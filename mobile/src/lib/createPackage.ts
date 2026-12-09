/**
 * Paketten randevu — telefonun eksik bağı (1.0.1, 2026-10-16). Saf, React'siz.
 *
 * ── Kusur ───────────────────────────────────────────────────────────────────
 * Paket satılıyor (`treatment_plans`, tür `paket`), sonra telefondan randevu
 * veriliyordu — ama randevu pakete HİÇ bağlanmıyordu. Bitirince hak düşmedi
 * (`visit.finish` yalnız `custom_fields.paket_plan_id` taşıyan randevuda
 * düşürüyor) ve Kasa hizmeti tam fiyattan istedi. Telefon turunda: Pınar
 * Aksoy, 4 seanslık Aromaterapi Masajı 0/4 kaldı, seans ₺2.200 tahsil edildi.
 * Masaüstü bağı 078'den beri kuruyor (`BeautySessionModal`).
 *
 * ── Karar (kullanıcı, 2026-10-16) ───────────────────────────────────────────
 * Paket GÖRÜNÜR ama KENDİLİĞİNDEN SEÇİLMEZ: müşteri o gün başka bir işlem
 * için gelmiş olabilir, aldığı paketi kullanmak zorunda değil. Masaüstü ilk
 * paketi otomatik seçiyor; telefon bilerek seçmiyor.
 *
 * ── Satır masaüstüyle aynı ──────────────────────────────────────────────────
 * Hizmet = paketin adı, bağ `paket_plan_id` + `paket_seans` ("2/4"). Süre ve
 * renk paketin hizmetinden (ad eşleşmesi, masaüstünün `planService`i); yoksa
 * masaüstünün varsayılanı 60 dk.
 */

import { trLower, type ServiceOption } from './createFlow.ts';
import { DEFAULT_SERVICE_COLOR } from './createLive.ts';

/** Hakkı kalan, randevuya bağlanabilir paket. */
export interface OpenPlan {
    id: string;
    customerId: string;
    title: string;
    /** Toplam seans (en az 1). */
    total: number;
    /** Düşülmüş seans. */
    done: number;
    /**
     * İleri randevulara bağlı, henüz düşülmemiş seans (153). Masaüstünün
     * `packageRights`ıyla aynı tanım: bugün ya da ileri tarihli, iptal
     * edilmemiş, `paket_sayildi` basılmamış.
     */
    held: number;
}

/** Eşleşen hizmeti olmayan paketin süresi — masaüstünün varsayılanı. */
export const PLAN_MINUTES = 60;

/**
 * `treatment_plans` satırları → bağlanabilir paketler.
 *
 * Yalnız `active` (masaüstüyle aynı: teklif ve kapanmış plan randevuya
 * bağlanmaz) ve HAKKI KALAN. Adsız satır seçenek olamaz: randevunun hizmeti
 * paketin adı.
 */
export function openPlansOf(
    rows: readonly Record<string, unknown>[],
    holds: readonly Record<string, unknown>[] = [],
    todayISO = '',
): OpenPlan[] {
    const held = heldByPlan(holds, todayISO);
    const plans: OpenPlan[] = [];
    for (const row of rows) {
        if (row.status !== 'active') continue;
        const id = typeof row.id === 'string' ? row.id : '';
        const customerId = typeof row.customer_id === 'string' ? row.customer_id : '';
        const title = String(row.title ?? '').trim();
        if (!id || !customerId || !title) continue;
        const total = Math.max(1, Math.trunc(Number(row.session_count ?? 1)) || 1);
        const done = Math.max(0, Math.trunc(Number(row.sessions_done ?? 0)) || 0);
        const taken = held.get(id) ?? 0;
        // Boş hak yoksa seçenek değil: kalanlar ileri randevulara bağlı.
        // Sunucu da reddediyor (153); liste baştan doğru olsun.
        if (done + taken >= total) continue;
        plans.push({ id, customerId, title, total, done, held: taken });
    }
    return plans;
}

/**
 * Pakete bağlı bekleyen randevular → paket başına sayı.
 *
 * Satır `fetchPlanHolds`tan: `date`, `status`, `custom_fields`. Masaüstünün
 * `packageRights` süzgeci: bağlı, iptal edilmemiş, sayılmamış, bugün ya da
 * ileri tarihli. `todayISO` boşsa tarih süzgeci uygulanmaz (okuyan taraf
 * zaten bugünden okudu).
 */
export function heldByPlan(rows: readonly Record<string, unknown>[], todayISO = ''): Map<string, number> {
    const counts = new Map<string, number>();
    for (const row of rows) {
        const fields = (row.custom_fields ?? {}) as Record<string, unknown>;
        const planId = typeof fields.paket_plan_id === 'string' ? fields.paket_plan_id.trim() : '';
        if (!planId) continue;
        if (row.status === 'cancelled') continue;
        if (String(fields.paket_sayildi ?? '') === 'true') continue;
        const date = typeof row.date === 'string' ? row.date.slice(0, 10) : '';
        if (todayISO && date < todayISO) continue;
        counts.set(planId, (counts.get(planId) ?? 0) + 1);
    }
    return counts;
}

/** Bu müşterinin paketleri. Yeni müşterinin (kimliksiz) paketi olamaz. */
export function plansFor(plans: readonly OpenPlan[], customerId: string | null | undefined): OpenPlan[] {
    return customerId ? plans.filter((plan) => plan.customerId === customerId) : [];
}

/**
 * Paketin hizmeti — önce birebir ad, sonra masaüstünün "biri ötekini
 * içeriyor" kuralı. Birebir önce: "Masaj" ve "Aromaterapi Masajı" ikisi
 * katalogdaysa "Aromaterapi Masajı" paketi kendi hizmetini bulmalı.
 */
export function planServiceOf(title: string, services: readonly ServiceOption[]): ServiceOption | null {
    const key = trLower(title.trim());
    if (!key) return null;
    const own = services.filter((service) => !service.plan);
    return own.find((service) => trLower(service.name.trim()) === key)
        ?? own.find((service) => {
            const name = trLower(service.name.trim());
            return Boolean(name) && (key.includes(name) || name.includes(key));
        })
        ?? null;
}

/**
 * Paket → hizmet seçeneği. Fiyat ₺0: seansın bedeli paketin satışında
 * alındı. Bağ `plan` alanında taşınıyor; randevu satırı onu `custom_fields`e
 * yazıyor (`createLive.insertRowOf`).
 */
export function planOption(plan: OpenPlan, services: readonly ServiceOption[]): ServiceOption {
    const own = planServiceOf(plan.title, services);
    return {
        id: `paket:${plan.id}`,
        name: plan.title,
        minutes: own?.minutes ?? PLAN_MINUTES,
        price: 0,
        color: own?.color || DEFAULT_SERVICE_COLOR,
        // Kapalı hizmet kararı paketin hizmetinin etiketleriyle verilir.
        tags: own?.tags ?? [],
        plan: {
            id: plan.id,
            customerId: plan.customerId,
            // Sıra ve kalan bağlı bekleyenleri de sayar: dördüncü randevu "2/6" yazmasın.
            seans: `${plan.done + plan.held + 1}/${plan.total}`,
            left: plan.total - plan.done - plan.held,
        },
    };
}

/** "kalan 4 seans · ₺0" — masaüstünün paket satırıyla aynı söz. */
export function planMeta(service: ServiceOption): string {
    return service.plan ? `kalan ${service.plan.left} seans · ₺0` : '';
}

/**
 * Müşteri satırının ipucu: paketi olduğu SEÇMEDEN önce belli olsun.
 * "son 2 Ağu" → "son 2 Ağu · paketi var".
 */
export function packageHint(hint: string, count: number): string {
    if (count <= 0) return hint;
    const mark = count === 1 ? 'paketi var' : `${count} paketi var`;
    return hint ? `${hint} · ${mark}` : mark.charAt(0).toLocaleUpperCase('tr-TR') + mark.slice(1);
}

/**
 * Müşteri değişince seçili PAKET düşer: başkasının paketinden seans
 * yazılamaz. Normal hizmet kalır.
 */
export function keepServiceFor(service: ServiceOption | null, customerId: string | null): ServiceOption | null {
    if (!service?.plan) return service;
    return service.plan.customerId === customerId ? service : null;
}

/** Özet çubuğunun tutarı: paketten seans "₺0 · paket", fiyatsız hizmet çizgi. */
export function priceLabel(service: ServiceOption | null, format: (amount: number) => string): string {
    if (!service) return '—';
    if (service.plan) return `${format(0)} · paket`;
    return service.price === null ? '—' : format(service.price);
}

// ── Paketten karşıla (153 · tek kişilik kumanda) ────────────────────────────
/*
 * Botun, online randevunun ya da kuaför takviminin açtığı randevu pakete
 * bağlı değil. Masaüstü Kasa'da "Paketten karşıla" var; telefonda para yalnız
 * TEK KİŞİLİK kumandada alınıyor ve orada bu yol yoktu — paketli müşteriden
 * tam ücret alınıyor ya da hak hiç düşmüyordu.
 *
 * Karar korunuyor (2026-10-16): paket GÖRÜNÜR ama KENDİLİĞİNDEN SEÇİLMEZ.
 * Kumanda yalnız öneriyor; karşılamak kullanıcının dokunuşu + onayı.
 */

/** Kumandada önerilen paket. */
export interface CoverOffer {
    planId: string;
    title: string;
    /** Boş hak (ileri randevulara bağlı olanlar düşülmüş). */
    left: number;
    /** Paketin adı randevunun hizmetiyle eşleşiyor mu (masaüstü Kasa'nın kuralı). */
    matches: boolean;
}

/**
 * Müşterinin boş hakkı olan paketleri, hizmete uyan önce.
 *
 * Eşleşme masaüstü Kasa'nın `pkgServiceMatch`i: ad biri ötekini içeriyor.
 * Uymayan paket de listede kalıyor (müşteri hizmeti farklı adla almış
 * olabilir) — onay cümlesi farkı söylüyor.
 */
export function coverOffersFor(
    plans: readonly OpenPlan[],
    customerId: string | null | undefined,
    service: string,
): CoverOffer[] {
    const wanted = trLower(service.trim());
    const offers = plansFor(plans, customerId).map((plan) => {
        const name = trLower(plan.title);
        return {
            planId: plan.id,
            title: plan.title,
            left: plan.total - plan.done - plan.held,
            matches: Boolean(wanted) && (name.includes(wanted) || wanted.includes(name)),
        };
    }).filter((offer) => offer.left > 0);
    // Kararlı sıra: eşleşenler önce, kendi aralarında satış sırası.
    return [...offers.filter((offer) => offer.matches), ...offers.filter((offer) => !offer.matches)];
}

/** Onay uyarısı — sistem uyarısıyla (mudur/cash'in "Geri al"ı gibi). */
export function coverDialog(offer: CoverOffer, service: string): {
    title: string; message: string; cancel: string; confirm: string;
} {
    const lines = [
        `${offer.title} paketinden 1 hak düşülecek (kalan ${offer.left} → ${offer.left - 1}).`,
        'Hizmet ücreti alınmaz; adisyonda ürün varsa yalnız o tahsil edilir.',
    ];
    if (!offer.matches && service.trim()) {
        lines.push(`Randevunun hizmeti (${service.trim()}) paketle tam eşleşmiyor.`);
    }
    return { title: 'Paketten karşıla', message: lines.join('\n\n'), cancel: 'Vazgeç', confirm: 'Paketten karşıla' };
}

export type CoverRefusal = 'full' | 'unavailable' | 'paid' | 'linked' | 'missing' | 'paused' | 'offline' | 'failed';

/** Sunucu hatası → sebep (153'ün mesajları; PostgREST kodu ezebiliyor, metinden). */
export function coverRefusalOf(error: { code?: string | null; message?: string | null; details?: string | null }): CoverRefusal {
    const text = `${error.code ?? ''} ${error.message ?? ''} ${error.details ?? ''}`;
    if (/package_rights_full/.test(text)) return 'full';
    if (/package_plan_unavailable|plan_not_found|reservation_cancelled/.test(text)) return 'unavailable';
    if (/reservation_already_paid/.test(text)) return 'paid';
    if (/reservation_already_linked/.test(text)) return 'linked';
    // Göç 153 uygulanmamış: fonksiyon yok.
    if (/PGRST202|cover_reservation_from_plan/.test(text)) return 'missing';
    return 'failed';
}

export function coverProblem(code: CoverRefusal): string {
    switch (code) {
        case 'full': return 'Paketin boş hakkı kalmadı — kalan haklar ileri randevulara bağlı.';
        case 'unavailable': return 'Bu paket artık kullanılamıyor (iptal edilmiş ya da bitmiş).';
        case 'paid': return 'Bu seansın ödemesi alınmış; paketten karşılanırsa müşteri iki kez ödemiş olur.';
        case 'linked': return 'Bu seans zaten bir pakete bağlı.';
        case 'missing': return 'Paketten karşılama henüz açık değil. Bu seansı Kasa\'dan karşılayın.';
        case 'paused': return 'Şu an kayıt yapılamıyor. Kısa bir süre sonra tekrar deneyin.';
        case 'offline': return 'Bağlantı yok. Bağlanınca tekrar deneyin.';
        default: return 'Paketten karşılanamadı. Tekrar deneyin.';
    }
}
