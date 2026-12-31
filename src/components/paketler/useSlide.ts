import { useLayoutEffect, useRef, type RefObject } from 'react';
import { calm, spring } from '@/lib/operasyonYuz';

/** Yer değiştiren kart eski yerinden kayar; süzgeç ya da arama değişince kaymaz. */
export function useSlide(ref: RefObject<HTMLElement | null>, order: string, scope: string) {
    const last = useRef<{ order: string; scope: string; at: Map<string, [number, number]> } | null>(null);
    useLayoutEffect(() => {
        const was = last.current, at = new Map<string, [number, number]>();
        const play = was && was.order !== order && was.scope === scope && !calm();
        ref.current?.querySelectorAll<HTMLElement>('[data-kay]').forEach((el) => {
            const id = el.dataset.kay!, now: [number, number] = [el.offsetLeft, el.offsetTop], old = was?.at.get(id);
            at.set(id, now);
            if (play && old && (old[0] !== now[0] || old[1] !== now[1])) {
                spring(el, [{ transform: `translate(${old[0] - now[0]}px, ${old[1] - now[1]}px)` }, { transform: 'none' }], 500, '--ys');
            }
        });
        last.current = { order, scope, at };
    });
}
