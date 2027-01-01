// Müşteriler sayfasından elle gönderilen özledik, indirim ve değerlendirme.
//
// Aynı mesajlar kendiliğinden de gidiyor (remind, wa-scheduler). Elle giden,
// otomatiğin baktığı yere yazılmazsa müşteri aynı mesajı iki kez alır:
//   özledik, indirim → customers.winback_sent_at (90 gün yeniden gitmez)
//   değerlendirme    → reservations.review_sent (o ziyarete bir kez)
// Mesaj gitmezse yazılanların hepsi geri alınır: kod silinir, ziyaret yeniden
// sorulabilir olur. Kuyruğa alınan mesaj gitmiş sayılır, birazdan gidecek.

import { normalizePhone } from './phone.ts';
import { dropOffer, openOffer, retireOffers, type Offer } from './musteriIndirimi.ts';
import type { SendResult } from './wa.ts';

// deno-lint-ignore no-explicit-any
type Admin = any;

/** Bu türler yalnız işletmenin kendi müşterisine gider. */
export const CLIENT_KINDS: ReadonlySet<string> = new Set(['winback', 'satisfaction', 'review']);

export interface ClientMessage {
    orgId: string;
    customerId: string;
    phone: string;
    /** satisfaction: 1-5 puan sorusu, cevabını zamanlayıcı okur (131). review: Google bağlantısı. */
    kind: 'winback' | 'satisfaction' | 'review';
    offer?: Offer | null;
    /** Değerlendirilen ziyaret */
    reservationId?: string | null;
}
interface Visit { id: string; date: string }
export type ClientResult = Omit<SendResult, 'reason'> & { reason?: SendResult['reason'] | 'already_asked' };

export async function sendToClient(admin: Admin, m: ClientMessage, deliver: () => Promise<SendResult>, now = new Date()): Promise<ClientResult> {
    const { orgId, customerId } = m;
    let offer: string | null = null, visit: Visit | null = null;
    const undo = async () => {
        if (offer) await dropOffer(admin, orgId, offer);
        if (visit) await releaseVisit(admin, orgId, visit.id);
    };
    if (m.offer && !(offer = await openOffer(admin, orgId, customerId, m.offer, now))) return { ok: false, reason: 'failed' };
    if (m.kind !== 'winback') {
        const claim = await claimVisit(admin, m, now);
        if (typeof claim === 'string') return { ok: false, reason: claim };
        visit = claim;
    }

    let res: SendResult;
    try { res = await deliver(); } catch (e) { await undo(); throw e; }
    if (!res.ok && !res.queued) { await undo(); return res; }

    if (offer) await retireOffers(admin, orgId, customerId, offer, now);
    if (m.kind === 'winback') {
        await admin.from('customers').update({ winback_sent_at: now.toISOString() }).eq('id', customerId).eq('organization_id', orgId);
    }
    // Aynı gün iki işlem yaptıran müşteriye ikinci kez sorulmaz
    if (visit) {
        await admin.from('reservations').update({ review_sent: true })
            .eq('organization_id', orgId).eq('customer_id', customerId).eq('date', visit.date).eq('status', 'completed');
    }
    return res;
}

/** Ziyareti ayırır: iki cihaz aynı anda basarsa ya da otomatik sorduysa ikinci kez sorulmaz. */
async function claimVisit(admin: Admin, m: ClientMessage, now: Date): Promise<Visit | 'already_asked' | 'failed'> {
    const { data: visit } = await admin.from('reservations').update({ review_sent: true })
        .eq('id', m.reservationId).eq('organization_id', m.orgId).eq('customer_id', m.customerId)
        .eq('status', 'completed').eq('review_sent', false)
        .select('id, date').maybeSingle();
    if (!visit) return 'already_asked';
    if (m.kind === 'review') return visit;

    const phone = normalizePhone(m.phone) ?? m.phone;
    const { error } = await admin.from('wa_feedback').insert({
        organization_id: m.orgId, reservation_id: visit.id, customer_id: m.customerId, phone,
    });
    if (!error) return visit;
    if (error.code !== '23505') {
        console.error('puan sorusu yazılamadı:', error);
        await releaseVisit(admin, m.orgId, visit.id);
        return 'failed';
    }
    // Daha önce sorulmuş ama mesajı gidememiş: aynı satır yeniden açılır (ziyaret başına tek satır)
    const { data: again } = await admin.from('wa_feedback').update({ status: 'asked', asked_at: now.toISOString(), phone })
        .eq('reservation_id', visit.id).eq('organization_id', m.orgId).eq('status', 'expired')
        .select('id').maybeSingle();
    return again ? visit : 'already_asked';
}

async function releaseVisit(admin: Admin, orgId: string, id: string): Promise<void> {
    await admin.from('wa_feedback').update({ status: 'expired' }).eq('reservation_id', id).eq('organization_id', orgId).eq('status', 'asked');
    await admin.from('reservations').update({ review_sent: false }).eq('id', id).eq('organization_id', orgId);
}
