import type { Payment, PaymentMethod, PaymentType } from '@/types';

/** `payments` satırı → Payment. Okuma, canlı haber ve Kasa kapısı aynı çeviriyi kullanır. */
export interface PaymentDbRow {
    id: string;
    organization_id: string;
    customer_id?: string | null;
    reservation_id?: string | null;
    product_id?: string | null;
    staff_id?: string | null;
    treatment_plan_id?: string | null;
    installment_id?: string | null;
    created_by?: string | null;
    type: PaymentType;
    description?: string | null;
    amount: number | string;
    /** 162: tahsilatın ürün payı. Boş = 162'den önceki kayıt, bilinmiyor. */
    product_amount?: number | string | null;
    method: PaymentMethod;
    paid_at: string;
    created_at: string;
    /** 111: bu satır bir düzeltmeyse yerine geçtiği kayıt. */
    corrected_from?: string | null;
}

export function mapPaymentRow(row: PaymentDbRow): Payment {
    return {
        id: row.id,
        organizationId: row.organization_id,
        customerId: row.customer_id || undefined,
        reservationId: row.reservation_id || undefined,
        productId: row.product_id || undefined,
        staffId: row.staff_id || undefined,
        treatmentPlanId: row.treatment_plan_id || undefined,
        installmentId: row.installment_id || undefined,
        createdBy: row.created_by || undefined,
        type: row.type,
        description: row.description || undefined,
        amount: Number(row.amount),
        productAmount: row.product_amount === null || row.product_amount === undefined ? undefined : Number(row.product_amount),
        method: row.method,
        paidAt: row.paid_at,
        createdAt: row.created_at,
        correctedFrom: row.corrected_from || undefined,
    };
}

/** Satırın ürün payı: ürün satışıysa tamamı, hesap tahsilatıysa yazılan pay. */
export function productPartOf(p: Pick<Payment, 'amount' | 'type' | 'productId' | 'productAmount'>): number {
    if (p.type === 'product' || p.productId) return p.amount;
    return Math.min(p.amount, Math.max(0, p.productAmount ?? 0));
}
