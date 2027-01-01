import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { BalloonLook, Undo } from '@/hooks/useTicketWrites';
import type { UpdateOptions } from '@/hooks/useReservations';
import { stampWinback } from '@/lib/geriKazan';
import type { Offer } from '@shared/musteriIndirimi';
import { FIELD, applyPatch, backPatch, firstNameOf, heldElsewhere, wroteStamp, type Client, type ClientPatch, type SentRow } from '@/lib/musteriKartligi';
import { SENT, sentKind, waKindOf, type SendKind, type SentKind } from '@/lib/musteriMesaji';
import { waLink } from '@/lib/phone';
import { lower } from '@/lib/seansBileti';
import { undoDiscount } from '@/services/discountCodes';
import { WA_FAIL_TEXT, lastProxyError, openDiscount, sendWhatsApp } from '@/services/whatsapp';
import type { Customer, Reservation } from '@/types';

// ── Müşteriler sayfasının kayıtları ─────────────────────────────────────────
// Yazılan beklemeden görünür; kayıt reddedilirse eski hâline döner. Hepsi geri
// alınır ve yalnız yazılan alan döner: arada başka cihazdan değiştiyse
// dokunulmaz. Balon ve geri alma sırası seans adımlarıyla ortaktır.

/** Gönder'e basınca vazgeçme süresi; giden mesaj geri alınamaz. */
const SEND_WAIT_MS = 5000;

interface Input {
    orgId: string | null | undefined;
    today: string;
    customers: Customer[];
    reservations: Reservation[];
    waOn: boolean;
    /** Değerlendirme 1-5 puan sorar; kapalıysa Google bağlantısı gider */
    asks: boolean;
    updateCustomer: (id: string, patch: Partial<Customer>) => Promise<boolean>;
    setCustomerArchived: (id: string, archive: boolean) => Promise<boolean>;
    setLoyaltyStamps: (id: string, stamps: number) => Promise<boolean>;
    markWinback: (id: string, at: string | null) => Promise<{ was: string | null } | null>;
    updateReservation: (id: string, patch: Partial<Reservation>, opts?: UpdateOptions) => Promise<Reservation | null>;
    reloadSent: () => Promise<void>;
    say: (text: string, opts?: { note?: string; undo?: boolean } & BalloonLook) => void;
    done: (text: string, run: Undo['run'], note?: string, look?: BalloonLook) => Undo;
    forget: (job: Undo) => void;
    turn: <T>(id: string, key: string, job: () => Promise<T>) => Promise<T | null>;
}

export function useCustomerWrites(input: Input) {
    const [pending, setPending] = useState<Record<string, Customer>>({});
    const [sending, setSending] = useState<SentRow[]>([]);
    const live = useRef(input), fresh = useRef(new Map<string, Customer>());
    useLayoutEffect(() => {
        if (live.current.customers !== input.customers) fresh.current.clear();
        live.current = input;
    });
    const rowOf = (id: string) => fresh.current.get(id) ?? live.current.customers.find((c) => c.id === id);
    const rows = useMemo(() => (Object.keys(pending).length ? input.customers.map((c) => pending[c.id] ?? c) : input.customers), [input.customers, pending]);

    /** Yalnız değişen alanlar, müşterinin en yeni kaydının üstüne yazılır. */
    const write = async (id: string, patch: ClientPatch): Promise<{ before: Customer; saved: Customer } | null> => {
        const before = rowOf(id);
        if (!before) return null;
        const { next, change } = applyPatch(before, patch);
        setPending((all) => ({ ...all, [id]: next }));
        const ok = await live.current.updateCustomer(id, change);
        if (ok) fresh.current.set(id, next);
        setPending((all) => { const rest = { ...all }; delete rest[id]; return rest; });
        if (!ok) return null;
        // Hatırlatmalar randevudaki numaraya gider: ileri randevular da değişir
        if (change.name !== undefined || change.phone !== undefined) await renameAhead(id, next);
        return { before, saved: next };
    };
    const renameAhead = async (id: string, c: Customer) => {
        const { reservations, today, updateReservation } = live.current;
        const ahead = reservations.filter((r) => r.customerId === id && r.date >= today && r.status !== 'completed' && r.status !== 'cancelled');
        const all = await Promise.all(ahead.map((r) => updateReservation(r.id, { customerName: c.name, customerPhone: c.phone.replace(/\s+/g, '') })));
        if (all.some((r) => !r)) toast.warning('Randevularından biri eski bilgiyle kaldı', { description: 'Seanslar’dan randevusuna bak.' });
    };
    const edit = (k: Client, patch: ClientPatch, text: string) => void turnOf(k.id, text, async () => {
        const w = await write(k.id, patch);
        if (w) live.current.done(text, () => undoEdit(k, patch, w.before));
    });
    const undoEdit = async (k: Client, patch: ClientPatch, before: Customer) => !!await turnOf(k.id, 'geri al', async () => {
        const now = rowOf(k.id);
        if (!now || heldElsewhere(now, before, patch)) { live.current.say(`${firstNameOf(k)} bu arada değişti, geri alınmadı`); return false; }
        return !!await write(k.id, backPatch(before, patch));
    });
    const turnOf = <T,>(id: string, key: string, job: () => Promise<T>) => live.current.turn(`m:${id}`, key, job);

    /** Hediyesi verildi: eşik kadar damga düşer. Geri alırken o kadar eklenir, arada basılan damga kalır. */
    const gift = (k: Client, need: number) => void turnOf(k.id, 'hediye', async () => {
        const have = () => rowOf(k.id)?.loyaltyStamps ?? 0, put = async (n: number) => {
            const ok = await live.current.setLoyaltyStamps(k.id, n), row = rowOf(k.id);
            if (ok && row) fresh.current.set(k.id, { ...row, loyaltyStamps: n });
            return ok;
        };
        if (have() >= need && await put(have() - need)) live.current.done(`${firstNameOf(k)}: hediyesi verildi`, async () => !!await turnOf(k.id, 'geri al', () => put(have() + need)));
    });
    const archive = async (c: { id: string; name: string }, on: boolean, note?: string): Promise<boolean> => {
        const first = c.name.trim().split(/\s+/)[0], ok = await turnOf(c.id, on ? 'arşiv' : 'geri getir', () => live.current.setCustomerArchived(c.id, on));
        if (ok) live.current.done(on ? `${first} arşive alındı` : `${first} geri getirildi`, async () => !!await turnOf(c.id, 'geri al', () => live.current.setCustomerArchived(c.id, !on)), note);
        return !!ok;
    };

    // ── Mesaj ────────────────────────────────────────────────────────────────
    const unsend = useCallback((row: SentRow) => setSending((l) => l.filter((x) => x !== row)), []);
    /** Düşük puandan sonra yazıldıysa konuşulmuş sayılır. */
    const seen = (k: Client, kind: SendKind): ClientPatch['fields'] => (k.low && kind === 'bos' ? { [FIELD.seen]: k.rating!.id } : {});
    const missed = (kind: SendKind) => kind === 'ozledik' || kind === 'indirim';
    const send = (k: Client, kind: SendKind, text: string, offer?: Offer) => {
        const { orgId, waOn, asks, done, forget, reloadSent } = live.current, first = firstNameOf(k), at = new Date(), wa = waKindOf(kind, asks);
        const shown: SentKind = kind === 'puan' && !asks ? 'google' : kind, word = lower(SENT[shown]);
        if (!waOn) { void openChat(k, kind, text, at, word, offer); return; }
        const row: SentRow = { customerId: k.id, phone: k.phone, kind: sentKind(wa, text) ?? shown, at: at.toISOString() };
        setSending((l) => [...l, row]);
        const job = done(`${first}: ${word} gidiyor`, async () => { unsend(row); return true; }, '5 saniye içinde vazgeçebilirsin', { label: 'Vazgeç', ms: SEND_WAIT_MS });
        const timer = window.setTimeout(() => {
            forget(job);
            void sendWhatsApp(k.c.phone, text, wa, k.id, { offer, reservationId: kind === 'puan' ? k.last?.id : undefined }).then(async (res) => {
                if (!res.ok && !res.queued) {
                    unsend(row);
                    toast.error(`${first}: mesaj gitmedi`, { description: res.reason && res.reason !== 'failed' ? WA_FAIL_TEXT[res.reason] : lastProxyError ?? 'Biraz sonra yeniden dene.' });
                    return;
                }
                if (!res.ok) toast.info(`${first}: mesaj sırada`, { description: 'WhatsApp şu an cevap vermedi, kendiliğinden yeniden denenecek.' });
                if (missed(kind)) stampWinback(orgId, k.id, at);
                const mark = seen(k, kind);
                if (mark && Object.keys(mark).length) await write(k.id, { fields: mark });
                // Satır kalır: sunucunun kaydı gelince aynı mesaj iki kez sayılmaz (buildClients)
                await reloadSent();
            });
        }, SEND_WAIT_MS);
        job.stop = () => window.clearTimeout(timer);
    };
    /** Hat bağlı değil: yazı WhatsApp'ta hazır açılır, göndermek kullanıcıda. Geri alınınca yazılanların hepsi döner. */
    const openChat = async (k: Client, kind: SendKind, text: string, at: Date, word: string, offer?: Offer) => {
        const { orgId, done, markWinback } = live.current, first = firstNameOf(k), url = waLink(k.phone, text);
        if (!url) return;
        let deal: Awaited<ReturnType<typeof openDiscount>> = null;
        if (offer) {
            // Sekme basıldığı anda açılmazsa tarayıcı engeller; adresi, kod kaydedilince yazılır
            const tab = window.open('', '_blank');
            deal = await openDiscount(k.id, offer);
            if (!deal) { tab?.close(); toast.error(`${first}: indirim kodu kaydedilemedi`, { description: lastProxyError ?? 'Biraz sonra yeniden dene.' }); return; }
            if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, '_blank', 'noopener');
        } else window.open(url, '_blank', 'noopener');
        const patch: ClientPatch = { fields: { ...seen(k, kind), ...(kind === 'puan' ? { [FIELD.asked]: at.toISOString() } : { [FIELD.wrote]: wroteStamp(at, kind) }) } };
        void turnOf(k.id, `yaz ${at.getTime()}`, async () => {
            const w = await write(k.id, patch);
            if (!w) return;
            const was = missed(kind) ? await markWinback(k.id, at.toISOString()) : null;
            if (missed(kind)) stampWinback(orgId, k.id, at);
            done(`${first}: ${word} WhatsApp’ta açıldı`, async () => {
                if (missed(kind)) stampWinback(orgId, k.id, null);
                if (was) await live.current.markWinback(k.id, was.was);
                if (deal) await undoDiscount(deal.id, deal.retired);
                return undoEdit(k, patch, w.before);
            }, 'Göndermediysen geri al');
        });
    };
    return { rows, sending, edit, gift, archive, send };
}
