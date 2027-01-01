import { useLayoutEffect, useRef, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { calm, spring } from '@/lib/operasyonYuz';
import type { Item } from '@/lib/stokRafi';
import { ProductCard } from './UrunKarti';
import { keepFocus, type Ctx } from './baglam';

// Basılan kap yerinden büyür, kapanınca kendi yerine döner (öteki sayfalarla aynı hareket).

type Area = RefObject<HTMLElement | null>;
interface Box { left: number; top: number; width: number; height: number }
const px = (r: Box) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, `${v}px`]));
/** Açık kartın yeri; içerik genişliğe göre akar, yükseklik ondan çıkar. */
function seatOf(area: Area, inner: HTMLElement, narrow: boolean): Box {
    const a = area.current!.getBoundingClientRect(), width = Math.min(920, a.width - (narrow ? 0 : 64));
    inner.style.width = `${width}px`;
    const height = Math.min(inner.offsetHeight, a.height - (narrow ? 0 : 40));
    return { left: (a.width - width) / 2, top: narrow ? a.height - height : Math.max(20, (a.height - height) / 2), width, height };
}
function homeOf(area: Area, id: string): Box | null {
    const el = area.current?.querySelector(`.kpk[data-id="${CSS.escape(id)}"]`);
    if (!el) return null;
    const a = area.current!.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { left: r.left - a.left, top: r.top - a.top, width: r.width, height: r.height };
}

export function OpenProduct({ i, ctx, area, list }: { i: Item; ctx: Ctx; area: Area; list: Item[] }) {
    const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), veil = useRef<HTMLDivElement>(null);
    const closing = useRef(false), first = useRef(true), { narrow } = ctx, { id } = i.p;
    useLayoutEffect(() => {
        const el = box.current!, to = seatOf(area, inner.current!, narrow);
        Object.assign(el.style, px(to));
        if (first.current) {
            const from = homeOf(area, id);
            el.focus({ preventScroll: true });
            if (from) {
                spring(el, [{ ...px(from), borderRadius: '18px' }, { ...px(to), borderRadius: '24px' }], 420);
                if (!calm()) {
                    inner.current!.animate([{ opacity: 0 }, { opacity: 0, offset: 0.15 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
                    veil.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
                }
            }
        }
        first.current = false;
        el.scrollTop = 0;
        const watch = new ResizeObserver(() => { if (!closing.current) Object.assign(el.style, px(seatOf(area, inner.current!, narrow))); });
        watch.observe(inner.current!);
        watch.observe(area.current!);
        return () => watch.disconnect();
    }, [area, narrow, id]);
    const close = () => {
        const to = homeOf(area, id), el = box.current!, shut = () => ctx.open(null);
        if (closing.current) return;
        if (!to || calm()) return shut();
        closing.current = true;
        el.removeAttribute('data-acik');   // kapanırken basılan tuş iş yapmaz
        inner.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
        veil.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
        const { left, top, width, height } = el.style, shrink = spring(el, [{ left, top, width, height }, px(to)], 350);
        if (!shrink) return shut();
        shrink.onfinish = () => {
            closing.current = false;
            shut();
            // Kart yerine döndü: klavye kaldığı yerden sürsün
            requestAnimationFrame(() => area.current?.querySelector<HTMLElement>(`.kpk[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
        };
    };
    const at = list.findIndex((x) => x.p.id === id), step = (d: number) => { const n = list[at + d]; if (n) ctx.open(n.p.id); };
    return (
        <>
            <div className="prd" ref={veil} onClick={close} />
            <div className="ack" ref={box} role="dialog" aria-modal="true" aria-label={i.p.name} tabIndex={-1} data-acik onKeyDown={(e) => keepFocus(e.currentTarget, e.nativeEvent)}>
                <div ref={inner}>
                    <ProductCard key={id} i={i} ctx={ctx} close={narrow ? close : undefined} side={!narrow && (
                        <span className="gz">
                            {at >= 0 && list.length > 1 && <>
                                <button type="button" className="yuv kck" aria-label="Önceki ürün" disabled={at === 0} onClick={() => step(-1)}><ChevronLeft size={17} /></button>
                                <button type="button" className="yuv kck" aria-label="Sonraki ürün" disabled={at === list.length - 1} onClick={() => step(1)}><ChevronRight size={17} /></button>
                            </>}
                            <button type="button" className="yuv kck kpt" aria-label="Kapat" onClick={close}><X size={17} /></button>
                        </span>
                    )} />
                </div>
            </div>
        </>
    );
}
