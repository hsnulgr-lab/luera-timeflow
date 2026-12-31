import { useLayoutEffect, type RefObject } from 'react';
import { spring } from '@/lib/operasyonYuz';

interface PopoverInput { from: Element; close: () => void; area: RefObject<HTMLElement | null>; /** Yukarı/aşağı oklarını içerik kendisi yönetir */ ownArrows?: boolean }
/** Basılan yerden açılan küçük pencerenin yeri, kapanması ve tuşları. */
export function usePopover(ref: RefObject<HTMLDivElement | null>, { from, close, area, ownArrows = false }: PopoverInput) {
    useLayoutEffect(() => {
        const m = ref.current, box = area.current?.getBoundingClientRect();
        if (!m || !box) return;
        const a = from.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
        const x = Math.min(Math.max(a.left + a.width / 2 - w / 2, box.left + 10), box.right - w - 10);
        // Azıcık sığmıyorsa yukarı kayar; kartın üstünü örtmesin diye ancak yer yoksa yukarı açılır
        const last = box.bottom - 8 - h, below = a.bottom + 6 - last <= a.height;
        const y = below ? Math.min(a.bottom + 6, last) : Math.max(box.top + 8, a.top - 6 - h);
        m.style.left = `${x - box.left}px`;
        m.style.top = `${y - box.top}px`;
        m.style.transformOrigin = `${a.left + a.width / 2 - x}px ${below ? 0 : h}px`;
        spring(m, [{ transform: 'scale(.86)', opacity: 0 }, { transform: 'none', opacity: 1 }], 350);
        m.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
        const outside = (e: Event) => { if (!m.contains(e.target as Node)) close(); };
        const key = (e: KeyboardEvent) => {
            const l = [...m.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], i = l.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); (from as HTMLElement).focus?.(); }
            else if (!ownArrows && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault(); e.stopPropagation();
                l[(i + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length]?.focus();
            } else if (e.key === 'Enter') e.stopPropagation();
        };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', key, true);
        return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', key, true); };
    }, [ref, from, area, close, ownArrows]);
}
