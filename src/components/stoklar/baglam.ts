import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { MenuItem } from '@/components/paketler/parcalar';
import type { ShelfWrites } from '@/hooks/useShelfWrites';
import { miktarYaz } from '@/lib/miktar';
import { calm, spring } from '@/lib/operasyonYuz';
import type { Shelf } from '@/lib/stokRafi';
import type { Product, Reservation, Service } from '@/types';

// Stoklar sayfasının parçalarına verilen ortak bilgi ve küçük kancaları.

/** Basılan yerde açılan tek soruluk pencere: miktar ya da tarih. */
export type Ask =
    | { title: string; note: string; kind?: 'sayi'; value: number; unit: string; step: number; run: (n: number) => void }
    | { title: string; note: string; kind: 'tarih'; value: string; run: (date: string) => void };

export interface Ctx {
    shelf: Shelf;
    services: Service[];
    visits: Map<string, Reservation>;
    /** Listeden kaldırılanlar da içinde: geçmişi ve geri getirmesi olan */
    catalog: Product[];
    writes: ShelfWrites;
    /** Hareket listesi yeniden okunsun diye her okumada artar */
    version: number;
    narrow: boolean;
    openId: string | null;
    open: (id: string | null) => void;
    menu: (from: Element, items: MenuItem[]) => void;
    ask: (from: Element, ask: Ask) => void;
    edit: (p: Product) => void;
    /** Kasa modülü kapalıysa yok */
    openCash?: () => void;
}

/** Yazılan sayıyı kutuya koyar; 0 boş değil "0" görünür. */
export const put = (n: number): string => miktarYaz(Math.round(n * 100) / 100) || '0';

/** Kayıt değişince yer değiştiren kart eski yerinden kayar, yeni gelen belirir; gün ya da arama değişince oynamaz. */
export function useShift(ref: RefObject<HTMLElement | null>, order: string, scope: string) {
    const last = useRef<{ order: string; scope: string; at: Map<string, [number, number]> } | null>(null);
    useLayoutEffect(() => {
        const was = last.current, at = new Map<string, [number, number]>(), play = was && was.order !== order && was.scope === scope && !calm();
        ref.current?.querySelectorAll<HTMLElement>('[data-kay]').forEach((el) => {
            const id = el.dataset.kay!, now: [number, number] = [el.offsetLeft, el.offsetTop], old = was?.at.get(id);
            at.set(id, now);
            if (!play) return;
            if (old && (old[0] !== now[0] || old[1] !== now[1])) spring(el, [{ transform: `translate(${old[0] - now[0]}px, ${old[1] - now[1]}px)` }, { transform: 'none' }], 450, '--ys');
            else if (!old && was.at.size) spring(el, [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], 260);
        });
        last.current = { order, scope, at };
    });
}

/** Aynı kayıt iki kez gönderilirse bir kez yazılsın; içeriği değişirse yeni kayıttır. */
export function useTicket() {
    const held = useRef({ sign: '', ids: [] as string[] });
    return (sign: string, n = 1): string[] => {
        if (held.current.sign !== sign) held.current = { sign, ids: Array.from({ length: n }, () => crypto.randomUUID()) };
        return held.current.ids;
    };
}

/** Tab, açık pencerenin ya da kartın içinde döner; arkadaki rafa kaçmaz. */
export function keepFocus(el: HTMLElement, e: KeyboardEvent): void {
    if (e.key !== 'Tab') return;
    const l = [...el.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), select')], at = document.activeElement;
    if (!l.length) return;
    if (e.shiftKey && (at === l[0] || at === el)) { e.preventDefault(); l[l.length - 1].focus(); }
    else if (!e.shiftKey && at === l[l.length - 1]) { e.preventDefault(); l[0].focus(); }
}
