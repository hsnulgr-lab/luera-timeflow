// ── Hizmet reçetesi: işlemde tüketilen sarf malzemesi ────────────────────────
// "Dip boya = 60 ml boya 7.1 + 60 ml oksidan 20 vol". Reçete hizmetin kendi
// kaydında durur (Ayarlar → Hizmetler). Seans bitince stoktan DÜŞEN veritabanı
// (158 · stock_session_lines); buradaki hesap ekranda göstermek ve maliyet
// çıkarmak içindir, kuralı oradakiyle aynı kalmalı.
//
// Personel renk sayacında miktarı değiştirebilir; düzeltme randevunun
// custom_fields'ına yazılır ve reçetenin varsayılanını EZER. Böylece uzun saç
// gerçekten fazla boya yazar, kısa saç az — reçete yalnız iyi bir başlangıçtır.
import type { Product, Reservation, Service } from '../types/index.ts';
import { reservationServiceLines } from '../utils/reservationServices.ts';

/** Randevuya yazılan miktar düzeltmeleri: { productId: miktar } (JSON). */
export const KF_USAGE_KEY = 'kf_sarf';

export interface UsageLine {
    productId: string;
    name: string;
    unit: string;
    quantity: number;
}

/** Randevuya yazılmış düzeltmeleri oku; bozuk JSON sessizce yok sayılır. */
export function usageOverrides(reservation: Reservation): Record<string, number> {
    const raw = reservation.customFields?.[KF_USAGE_KEY];
    if (!raw) return {};
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!parsed || typeof parsed !== 'object') return {};
        const out: Record<string, number> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            const n = Number(value);
            if (Number.isFinite(n) && n >= 0) out[key] = n;
        }
        return out;
    } catch {
        return {};
    }
}

export function encodeUsage(lines: UsageLine[]): string {
    const map: Record<string, number> = {};
    for (const line of lines) map[line.productId] = line.quantity;
    return JSON.stringify(map);
}

/** Hizmetin reçetesi — takibi kapalı ve silinmiş ürünler elenir. */
export function recipeFor(serviceName: string, services: Service[], products: Product[]): UsageLine[] {
    const service = services.find((s) => s.name === serviceName);
    if (!service?.recipe?.length) return [];
    const lines: UsageLine[] = [];
    for (const line of service.recipe) {
        const product = products.find((p) => p.id === line.productId);
        if (!product || product.tracksStock === false) continue;
        lines.push({
            productId: product.id,
            name: product.name,
            unit: product.unit || 'adet',
            quantity: Number(line.quantity) || 0,
        });
    }
    return lines;
}

/**
 * Seansın bütün hizmetlerinin reçetesi, ürün başına toplanmış. "Dip boya +
 * Kesim" tek bir hizmet adı gibi arandığı için hiçbir şey bulunmuyordu.
 */
export function recipeOf(reservation: Reservation, services: Service[], products: Product[]): UsageLine[] {
    // Adında " + " geçen gerçek bir hizmet olabilir: önce bütün ad.
    const whole = !reservation.customFields?.hizmetler && services.some((s) => s.name === reservation.service);
    const names = whole
        ? [reservation.service]
        : reservationServiceLines(reservation, services).map((line) => services.find((s) => s.id === line.id)?.name ?? line.name);
    const total = new Map<string, UsageLine>();
    for (const line of names.flatMap((name) => recipeFor(name, services, products))) {
        total.set(line.productId, { ...line, quantity: line.quantity + (total.get(line.productId)?.quantity ?? 0) });
    }
    return [...total.values()];
}

/**
 * Bu randevuda gerçekten düşülecek satırlar: reçete + randevuya yazılmış
 * düzeltmeler. Düzeltmede 0 yazmak "bu üründen kullanılmadı" demektir ve satır
 * düşer. Reçetede olmayan bir ürün düzeltmeye eklenmişse o da sayılır.
 */
export function usageFor(
    reservation: Reservation,
    services: Service[],
    products: Product[],
): UsageLine[] {
    const overrides = usageOverrides(reservation);
    const base = recipeOf(reservation, services, products);
    const seen = new Set(base.map((line) => line.productId));
    const lines = base.map((line) => (
        line.productId in overrides ? { ...line, quantity: overrides[line.productId] } : line
    ));
    for (const [productId, quantity] of Object.entries(overrides)) {
        if (seen.has(productId)) continue;
        const product = products.find((p) => p.id === productId);
        if (!product || product.tracksStock === false) continue;
        lines.push({ productId, name: product.name, unit: product.unit || 'adet', quantity });
    }
    return lines.filter((line) => line.quantity > 0);
}
