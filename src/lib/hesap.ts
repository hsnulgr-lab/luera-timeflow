import { kurus } from '@/lib/para';
import { adisyonExtras, reservationPrice } from '@/utils/reservationServices';
import type { Payment, Reservation, Service } from '@/types';

/*
 * Bir hesabın tutarı — tek kaynak (2027-01-02).
 *
 * Kasa indirimi, paketi ve kaporayı biliyordu; randevu penceresi, randevu
 * düzenleme ve telefon görünümü bilmiyordu. Aynı hesap başka pencereden
 * alınınca kaporalı müşteriden tam tutar yeniden isteniyordu.
 */

export const CASH_DISCOUNT_AMOUNT = 'cash_discount_amount';
export const CASH_DISCOUNT_CODE_ID = 'cash_discount_code_id';
export const CASH_DISCOUNT_CODE = 'cash_discount_code';
export const CASH_DISCOUNT_PERCENT = 'cash_discount_percent';
export const CASH_DISCOUNT_REDEEMED = 'cash_discount_redeemed';

/** Seans bir paket hakkından karşılanıyorsa o paketin kimliği. */
export const coveringPlanId = (r?: Reservation | null) => String(r?.customFields?.paket_plan_id ?? '');

export const savedDiscountOf = (r?: Reservation | null) =>
    Math.max(0, Number(r?.customFields?.[CASH_DISCOUNT_AMOUNT] ?? 0) || 0);
export const savedPercentOf = (r?: Reservation | null) =>
    r?.customFields?.[CASH_DISCOUNT_CODE] ? Math.max(0, Number(r.customFields[CASH_DISCOUNT_PERCENT] ?? 0) || 0) : 0;

/** Hesabın indirimi. Yüzdeli kod hesaba sonradan eklenen kaleme de işler. */
export function discountOn(r: Reservation | null | undefined, gross: number): number {
    const percent = savedPercentOf(r);
    return kurus(Math.min(gross, percent > 0 ? Math.round(gross * percent / 100) : savedDiscountOf(r)));
}

/** Hizmetin ücreti; pakete dahil seansta 0. */
export const servicePriceOf = (r: Reservation, services: Service[], packagesEnabled: boolean): number =>
    packagesEnabled && coveringPlanId(r) ? 0 : reservationPrice(r, services);

export interface Bill { gross: number; products: number; discount: number; net: number }

/** `members[0]` hesabın temsilcisidir: indirim onun üstünde durur. */
export function billOf(members: Reservation[], services: Service[], packagesEnabled: boolean): Bill {
    const gross = kurus(members.reduce((sum, r) => sum + servicePriceOf(r, services, packagesEnabled) + adisyonExtras(r.adisyonItems), 0));
    const products = kurus(members.reduce((sum, r) => sum + adisyonExtras((r.adisyonItems ?? []).filter((it) => it.kind === 'product')), 0));
    const discount = discountOn(members[0], gross);
    return { gross, products, discount, net: kurus(gross - discount) };
}

/** Hesaba bugüne kadar alınan (kapora, kısmi ödeme, plana mahsup edilen dahil). */
export function paidOn(payments: Payment[], members: Pick<Reservation, 'id'>[]): number {
    const ids = new Set(members.map((r) => r.id));
    return kurus(payments.reduce((sum, p) => sum + (p.reservationId && ids.has(p.reservationId) ? p.amount : 0), 0));
}

/**
 * Hesap alınırken birlikte yazılacaklar: indirimin son tutarı ve bu ödemeyle
 * kullanılmış sayılacak kod.
 */
export function discountAtPayment(r: Reservation | null | undefined, discount: number): {
    fields?: Record<string, string | number | boolean>; codeId?: string;
} {
    const saved = r?.customFields ?? {};
    const codeId = saved[CASH_DISCOUNT_REDEEMED] === true ? '' : String(saved[CASH_DISCOUNT_CODE_ID] || '');
    const fields: Record<string, string | number | boolean> = {};
    if (discount !== savedDiscountOf(r)) fields[CASH_DISCOUNT_AMOUNT] = discount;
    if (codeId) fields[CASH_DISCOUNT_REDEEMED] = true;
    return { codeId: codeId || undefined, fields: Object.keys(fields).length > 0 ? fields : undefined };
}
