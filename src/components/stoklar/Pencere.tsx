import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { calm, spring } from '@/lib/operasyonYuz';
import { keepFocus } from './baglam';

interface WindowProps { title: string; note: string; close: () => void; /** Yazılan bilgi varken dışarı tıklamak ve Esc kapatmaz */ dirty?: boolean; children: ReactNode; foot: ReactNode }

/** Üstten açılan iş penceresi: Mal geldi, Rafı say, Alınacaklar, Ürünü düzenle. */
export function Window({ title, note, close, dirty, children, foot }: WindowProps) {
    const ref = useRef<HTMLDivElement>(null), veil = useRef<HTMLDivElement>(null);
    const nudge = () => { if (ref.current) spring(ref.current, [{ transform: 'translate(-50%, 0) scale(1)' }, { transform: 'translate(-50%, 0) scale(1.012)' }, { transform: 'translate(-50%, 0) scale(1)' }], 260, '--ys'); };
    const leave = () => { if (dirty) nudge(); else close(); };
    const latest = useRef(leave);
    useLayoutEffect(() => { latest.current = leave; });
    useLayoutEffect(() => {
        const el = ref.current!;
        spring(el, [{ transform: 'translate(-50%, 18px) scale(.95)', opacity: 0 }, { transform: 'translate(-50%, 0)', opacity: 1 }], 380);
        if (!calm()) veil.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
        if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    }, []);
    useEffect(() => {
        const back = document.activeElement as HTMLElement | null, el = ref.current!;
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); latest.current(); return; }
            keepFocus(el, e);
        };
        document.addEventListener('keydown', key, true);
        return () => { document.removeEventListener('keydown', key, true); if (back && !el.contains(back)) back.focus?.({ preventScroll: true }); };
    }, []);
    return (
        <>
            <div className="prd" ref={veil} onClick={leave} />
            <div className="pnc" ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
                <header><div><h2>{title}</h2><p>{note}</p></div><button type="button" className="yuv kck" aria-label="Kapat" onClick={close}><X size={17} /></button></header>
                <div className="pnc-g">{children}</div>
                <footer>{foot}</footer>
            </div>
        </>
    );
}
