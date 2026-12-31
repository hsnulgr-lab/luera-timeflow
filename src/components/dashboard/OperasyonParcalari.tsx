import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/utils/cn';
import { spring, type Rect } from '@/lib/operasyonYuz';

// Operasyon kontrolünün küçük parçaları. Stilleri operasyonCizelgesi.css'te
// (.oc altında). Ekipli Çizelge'nin kendi kopyası var, bkz. lib/operasyonYuz.ts.

/** Sığan en uzun söz. Yazı React'te değil burada yazılır; `room` değişince yeniden denenir. */
export function Fit({ words, room, as: Tag = 'span', className, title }: { words: string[]; room: string; as?: 'span' | 'b'; className?: string; title?: string }) {
    const ref = useRef<HTMLElement>(null);
    const all = words.join('\n');
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        for (const text of all.split('\n')) {
            el.textContent = text;
            if (el.scrollWidth <= el.clientWidth) break;
        }
    }, [all, room]);
    return <Tag ref={ref} className={className} title={title} />;
}

/** Kalan paket hakkı: ortasında sayı olan halka */
export function LeftRing({ left, ratio }: { left: number; ratio: number }) {
    const c = 2 * Math.PI * 11;
    return (
        <span className="oc-left">
            <svg viewBox="0 0 26 26" aria-hidden="true">
                <circle cx="13" cy="13" r="11" />
                {ratio > 0 && <circle cx="13" cy="13" r="11" strokeDasharray={`${c * ratio} ${c}`} />}
            </svg>
            {left}
        </span>
    );
}

/** Yüzen pencere: basılan yerden çıkar, ekranın içinde kalır, kapanınca odak yerine döner. */
export function Pop({ at, className, children, ...rest }: { at: Rect; className: string; children: ReactNode; role?: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        const host = el?.closest<HTMLElement>('.oc');
        if (!el || !host) return;
        const box = host.getBoundingClientRect();
        const w = el.offsetWidth, h = el.offsetHeight;
        const top = Math.max(8, 8 - box.top), bottom = Math.min(box.height, window.innerHeight - box.top) - 8;
        const x = Math.max(10, Math.min(at.x + w > box.width - 10 ? at.x + at.w - w : at.x, box.width - w - 10));
        const y = at.y + at.h + 6 + h > bottom ? Math.max(top, at.y - h - 6) : at.y + at.h + 6;
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.transformOrigin = `${at.x + at.w / 2 - x}px ${at.y + at.h / 2 - y}px`;
        const back = document.activeElement as HTMLElement | null;
        el.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true });
        return () => {
            if (!el.contains(document.activeElement)) return;
            (back?.isConnected && host.contains(back) ? back : host).focus({ preventScroll: true });
        };
    }, [at]);
    useLayoutEffect(() => {
        if (ref.current) spring(ref.current, [{ transform: 'scale(.55)', opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }], 420);
    }, []);
    return <div ref={ref} className={cn('oc-pop', className)} {...rest}>{children}</div>;
}

/** Haber balonu: altta belirir */
export function Toast({ text, bottom, onUndo }: { text: string; bottom: number; onUndo?: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (ref.current) spring(ref.current, [{ transform: 'translateY(70px) scale(.92)', opacity: 0 }, { transform: 'none', opacity: 1 }], 470);
    }, []);
    return (
        <div ref={ref} className={cn('oc-toast', onUndo && 'undo')} role="status" style={{ bottom }}>
            <span>{text}</span>
            {onUndo && <button type="button" onClick={onUndo}>Geri al</button>}
        </div>
    );
}
