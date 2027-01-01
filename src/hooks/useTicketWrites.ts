import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { UpdateOptions } from '@/hooks/useReservations';
import { changedSince, inversePatch, type SessionPlan } from '@/lib/cizelge';
import { REASON_TEXT, dayMonth } from '@/lib/paketKarti';
import { leftOf, type Ticket } from '@/lib/seansBileti';
import type { Reservation } from '@/types';

// ── Seanslar sayfasının kayıtları ───────────────────────────────────────────
// Basılan işlem beklemeden çizilir; kayıt reddedilirse bilet eski hâline döner.
// Her işlem geri alınır. Geri almadan önce kayda yeniden bakılır: arada kasa ya
// da telefon değiştirdiyse dokunulmaz. Paketler sayfasıyla aynı kurallar.

export type Patch = Partial<Reservation>;
type Fields = NonNullable<Reservation['customFields']>;
export interface Undo { run: () => Promise<boolean>; stop?: () => void }
export interface Balloon { n: number; text: string; note?: string; undo: boolean; label?: string; ms?: number }
/** Düğmenin adı ve ne kadar durduğu; verilmezse "Geri al", 7 saniye */
export interface BalloonLook { label?: string; ms?: number }

export const CLEAR = null as unknown as undefined;   // undefined "dokunma" demek, null "temizle"
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
export const without = (fields: Reservation['customFields'], ...keys: string[]): Fields =>
    Object.fromEntries(Object.entries(fields ?? {}).filter(([k]) => !keys.includes(k)));
/** Yalnız bizim yazdığımız anahtarlar eski hâline döner; arada eklenen bilgi kalır. */
const fieldsBack = (before: Fields = {}, written: Fields = {}, now: Fields = {}): Fields => {
    const out = { ...now };
    for (const k of new Set([...Object.keys(before), ...Object.keys(written)])) {
        if (before[k] === written[k]) continue;
        if (k in before) out[k] = before[k]; else delete out[k];
    }
    return out;
};
const COUNT_WAIT_MS = 8000;   // sunucudan sayı gelmezse gösterim takılı kalmaz

interface Input {
    /** Ekrandaki bütün seanslar, 90 günden eskiler dahil */
    rows: Reservation[];
    today: string;
    updateReservation: (id: string, patch: Patch, opts?: UpdateOptions) => Promise<Reservation | null>;
    refresh: () => Promise<void> | void;
    correctRights: (planId: string, field: 'total' | 'used', delta: number, reason: string) => Promise<{ ok: boolean; error?: string }>;
    onSaved: (row: Reservation) => void;
}

export function useTicketWrites(input: Input) {
    const [pending, setPending] = useState<Record<string, Patch>>({});
    // Hak sunucuda işlenirken gösterilecek kullanılan sayısı
    const [held, setHeld] = useState<Record<string, number>>({});
    const [balloon, setBalloon] = useState<Balloon | null>(null);

    const live = useRef(input);
    const fresh = useRef(new Map<string, Reservation>());   // yeni yazılan satır, liste onu gösterene dek
    useLayoutEffect(() => {
        if (live.current.rows !== input.rows) fresh.current.clear();
        live.current = input;
    });
    const rowOf = (id: string) => fresh.current.get(id) ?? live.current.rows.find((r) => r.id === id);

    // Aynı seansın işleri sıraya girer; aynı düğmeye ikinci basış sayılmaz
    const queue = useRef(new Map<string, { key: string; tail: Promise<unknown> }>());
    const turn = async <T,>(id: string, key: string, job: () => Promise<T>): Promise<T | null> => {
        const was = queue.current.get(id);
        if (was?.key === key) return null;
        const tail = (was?.tail ?? Promise.resolve()).then(job), me = { key, tail: tail.catch(() => null) };
        queue.current.set(id, me);
        try { return await tail; } finally { if (queue.current.get(id) === me) queue.current.delete(id); }
    };

    // ── Haber balonu ve geri alma ────────────────────────────────────────────
    const undos = useRef<Undo[]>([]);
    const say = useCallback((text: string, opts: { note?: string; undo?: boolean } & BalloonLook = {}) =>
        setBalloon((b) => ({ n: (b?.n ?? 0) + 1, text, note: opts.note, undo: !!opts.undo, label: opts.label, ms: opts.ms })), []);
    useEffect(() => {
        if (!balloon) return;
        const timer = setTimeout(() => setBalloon(null), balloon.ms ?? (balloon.undo ? 7000 : 3200));
        return () => clearTimeout(timer);
    }, [balloon]);
    const done = (text: string, run: Undo['run'], note?: string, look?: BalloonLook): Undo => {
        const job: Undo = { run };
        undos.current = [...undos.current.slice(-19), job];
        say(text, { undo: true, note, ...look });
        return job;
    };
    const forget = (job: Undo) => { undos.current = undos.current.filter((x) => x !== job); };
    const undo = useCallback(async () => {
        const job = undos.current.pop();
        if (!job) return;
        job.stop?.();
        if (await job.run()) say('Geri alındı');
    }, [say]);

    // ── Kayıt ────────────────────────────────────────────────────────────────
    const drop = (id: string) => setPending((all) => { const rest = { ...all }; delete rest[id]; return rest; });
    /** `show`: kayıttan sonra da gösterilecek hâl (hak sayılana dek); bırakmak çağırana düşer. */
    const save = async (id: string, patch: Patch, opts: { show?: Patch; onCounted?: (n: number) => void } = {}): Promise<Reservation | null> => {
        setPending((all) => ({ ...all, [id]: opts.show ?? patch }));
        const saved = await live.current.updateReservation(id, patch, opts.onCounted && { onCounted: opts.onCounted });
        if (saved) { fresh.current.set(id, saved); live.current.onSaved(saved); }
        if (!saved || !opts.show) drop(id);
        return saved;   // Olmadıysa sebebini kayıt yolu söylüyor
    };
    const hold = (planId: string, n: number | null) => setHeld((all) => {
        const rest = { ...all };
        if (n === null) delete rest[planId]; else rest[planId] = n;
        return rest;
    });
    const settle = async (planId: string, id?: string) => { await live.current.refresh(); hold(planId, null); if (id) drop(id); };
    const revert = async (before: Reservation, written: Reservation, patch: Patch): Promise<boolean> => {
        const row = rowOf(before.id);
        if (!row || changedSince(written, row, patch)) {
            say(`${firstName(before.customerName)} bu arada değişti, geri alınmadı`);
            return false;
        }
        return !!await save(before.id, { ...inversePatch(before, patch), ...(patch.customFields ? { customFields: fieldsBack(before.customFields, written.customFields, row.customFields) } : {}) });
    };
    const undoTurn = async (id: string, job: () => Promise<boolean>) => !!await turn(id, 'geri al', job);
    const step = (t: Ticket, patch: Patch, text: string, note?: string): Promise<Undo | null> => turn(t.id, text, async () => {
        const before = rowOf(t.id) ?? t.r, saved = await save(t.id, patch);
        return saved && done(text, () => undoTurn(t.id, () => revert(before, saved, patch)), note);
    });
    const correct = async (planId: string, delta: number, reason: string): Promise<boolean> => {
        const r = await live.current.correctRights(planId, 'used', delta, reason);
        if (!r.ok) toast.error(r.error ?? 'Hak düzeltilemedi');
        return r.ok;
    };

    // ── Bitir: pakete bağlıysa hak da düşer ─────────────────────────────────
    /** Hakkı düşüren istek ayrı gider (useReservations); sayı gelene dek düşmüş gösterilir. */
    const complete = async (id: string, fields: Reservation['customFields'], plan: SessionPlan, base: number, patch: Patch) => {
        hold(plan.id, base + 1);
        const guard = window.setTimeout(() => void settle(plan.id, id), COUNT_WAIT_MS);
        const saved = await save(id, patch, {
            show: { ...patch, customFields: { ...fields, paket_sayildi: true } },
            onCounted: () => { window.clearTimeout(guard); void settle(plan.id, id); },
        });
        if (!saved) { window.clearTimeout(guard); hold(plan.id, null); }
        return saved;
    };
    const finish = (t: Ticket, patch: Patch, text: string) => turn(t.id, 'bitir', async () => {
        const before = rowOf(t.id) ?? t.r, p = t.plan;
        if (!p || leftOf(p) <= 0) {
            const saved = await save(t.id, patch);
            if (saved) done(text, () => undoTurn(t.id, () => revert(before, saved, patch)));
            return;
        }
        const base = p.sessionsDone, left = leftOf(p) - 1, saved = await complete(t.id, before.customFields, p, base, patch);
        if (!saved) return;
        done(left > 0 ? `${firstName(t.name)}: 1 hak düştü, ${left} kaldı` : `${firstName(t.name)}: son hak kullanıldı, paket bitti`, () => undoTurn(t.id, async () => {
            hold(p.id, base);
            const ok = await revert(before, saved, patch);
            await settle(p.id);
            return ok;
        }));
    });
    /** Bitirmeyi geri alır; düşen hakkı veritabanı geri verir (156). */
    const reopen = (t: Ticket) => turn(t.id, 'aç', async () => {
        const before = rowOf(t.id) ?? t.r, p = t.counted ? t.plan : undefined, patch: Patch = { status: 'confirmed', serviceEndedAt: CLEAR };
        const back: Patch = { status: 'completed', serviceEndedAt: before.serviceEndedAt };
        if (p) hold(p.id, p.sessionsDone - 1);
        const saved = await save(t.id, patch);
        if (p) await settle(p.id);
        if (saved) done(p ? `${firstName(t.name)}: geri alındı, hak döndü` : `${firstName(t.name)}: bir adım geri alındı`, () => undoTurn(t.id, async () =>
            !!(p ? await complete(t.id, rowOf(t.id)?.customFields, p, p.sessionsDone - 1, back) : await save(t.id, back))));
    });

    // ── Gelmedi ──────────────────────────────────────────────────────────────
    /** Gelmedi: hak dursun (seans paketten ayrılır) ya da düşsün. */
    const missed = async (t: Ticket, takeRight: boolean) => {
        const name = firstName(t.name), noShowAt = t.r.noShowAt || new Date().toISOString(), p = t.plan;
        if (!t.planId) { await step(t, { noShowAt }, `${name} gelmedi`); return; }
        if (!takeRight || !p) {
            await step(t, { noShowAt, customFields: { ...without(t.r.customFields, 'paket_plan_id', 'paket_seans'), paket_gelmedi: t.planId } }, `${name} gelmedi, hak duruyor`);
            return;
        }
        await turn(t.id, 'gelmedi', async () => {
            const before = rowOf(t.id) ?? t.r, patch: Patch = { noShowAt, customFields: { ...before.customFields, paket_sayildi: true } };
            hold(p.id, p.sessionsDone + 1);
            const saved = await save(t.id, patch), ok = !!saved && await correct(p.id, 1, REASON_TEXT.noShow(dayMonth(t.day, live.current.today)));
            if (saved && !ok) await revert(before, saved, patch);
            hold(p.id, null);
            if (!saved || !ok) return;
            done(`${name} gelmedi, 1 hak düştü`, () => undoTurn(t.id, async () => {
                hold(p.id, p.sessionsDone);
                const back = await revert(before, saved, patch) && await correct(p.id, -1, REASON_TEXT.undo);
                await settle(p.id);
                return back;
            }));
        });
    };
    /** Gelmedi’yi geri alır: düşen hak döner, duran hak seansa yeniden bağlanır. */
    const unmiss = async (t: Ticket, relink: SessionPlan | undefined) => {
        const name = firstName(t.name), p = t.counted ? t.plan : undefined;
        if (!p) {
            const fields = without(t.r.customFields, 'paket_gelmedi');
            await step(t, { noShowAt: null, ...(t.keptPlanId ? { customFields: relink ? { ...fields, paket_plan_id: relink.id, paket_seans: `${relink.sessionsDone + 1}/${relink.sessionCount}` } : fields } : {}) }, `${name}: bir adım geri alındı`);
            return;
        }
        await turn(t.id, 'geldi', async () => {
            const before = rowOf(t.id) ?? t.r, patch: Patch = { noShowAt: null, customFields: without(before.customFields, 'paket_sayildi') };
            hold(p.id, p.sessionsDone - 1);
            // Önce hak: olmazsa seans gelmedi olarak kalır
            const ok = await correct(p.id, -1, REASON_TEXT.undo), saved = ok ? await save(t.id, patch) : null;
            if (ok && !saved) await correct(p.id, 1, REASON_TEXT.undo);
            hold(p.id, null);
            if (!saved) return;
            done(`${name}: geri alındı, hak döndü`, () => undoTurn(t.id, async () => await revert(before, saved, patch) && await correct(p.id, 1, REASON_TEXT.undo)));
        });
    };

    return { pending, held, balloon, say, done, undo, forget, turn, step, finish, reopen, missed, unmiss };
}
