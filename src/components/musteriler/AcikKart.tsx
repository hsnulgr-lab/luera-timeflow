import { useLayoutEffect, useRef, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { calm, spring } from '@/lib/operasyonYuz';
import type { Client } from '@/lib/musteriKartligi';
import type { Book } from '@/lib/seansBileti';
import type { Ctx } from './baglam';
import { ClientCard } from './MusteriKarti';

// Basılan kart yerinden büyür, kapanınca kendi yerine döner.

type Area = RefObject<HTMLElement | null>;
interface Box { left: number; top: number; width: number; height: number }
const px = (r: Box) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, `${v}px`]));
/** Açık kartın yeri; içerik genişliğe göre akar, yükseklik ondan çıkar. */
function seatOf(area: Area, inner: HTMLElement, narrow: boolean): Box {
    const a = area.current!.getBoundingClientRect(), width = Math.min(1040, a.width - (narrow ? 0 : 64));
    inner.style.width = `${width}px`;
    const height = Math.min(inner.offsetHeight, a.height - (narrow ? 0 : 40));
    return { left: (a.width - width) / 2, top: narrow ? a.height - height : Math.max(20, (a.height - height) / 2), width, height };
}
/** Kapalı kartın yeri. Aynı müşteri iki grupta olabilir: önce basılan gruptaki. */
function homeOf(area: Area, id: string, group: string | null): Box | null {
    const tile = `.mk[data-id="${CSS.escape(id)}"]`, el = (group && area.current?.querySelector(`[data-g="${group}"] ${tile}`)) || area.current?.querySelector(tile);
    if (!el) return null;
    const a = area.current!.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { left: r.left - a.left, top: r.top - a.top, width: r.width, height: r.height };
}

export function OpenCard({ k, ctx, book, area, list, group, close: shut }: { k: Client; ctx: Ctx; book: Book; area: Area; list: Client[]; group: string | null; close: () => void }) {
    const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), veil = useRef<HTMLDivElement>(null);
    const closing = useRef(false), first = useRef(true), { narrow } = ctx;
    useLayoutEffect(() => {
        const el = box.current!, to = seatOf(area, inner.current!, narrow);
        Object.assign(el.style, px(to));
        if (first.current) {
            const from = homeOf(area, k.id, group);
            // Odak karta geçer: Enter ve oklar alttaki kartta kalmaz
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
        // Mesaj ya da bilgi formu açılınca kart yeni boyuna yaylanır
        let seen = 0;
        const watch = new ResizeObserver(() => {
            if (closing.current) return;
            const was = el.getBoundingClientRect().height, now = seatOf(area, inner.current!, narrow);
            Object.assign(el.style, px(now));
            if (seen++ && Math.abs(was - now.height) > 2) spring(el, [{ height: `${was}px`, top: `${now.top + (narrow ? now.height - was : (now.height - was) / 2)}px` }, { height: `${now.height}px`, top: `${now.top}px` }], 350);
        });
        watch.observe(inner.current!);
        watch.observe(area.current!);
        return () => watch.disconnect();
        // Kart yalnız açılırken büyür; grup sonradan değişse de yeniden oynamaz
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [area, narrow, k.id]);
    const close = () => {
        const to = homeOf(area, k.id, group), el = box.current!;
        if (closing.current) return;
        if (!to || calm()) return shut();
        closing.current = true;
        el.removeAttribute('data-acik');   // kapanırken basılan tuş iş yapmaz
        inner.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
        veil.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
        const { left, top, width, height } = el.style, shrink = spring(el, [{ left, top, width, height }, px(to)], 350);
        if (!shrink) return shut();
        shrink.onfinish = () => { closing.current = false; shut(); };
    };
    const i = list.findIndex((x) => x.id === k.id), step = (d: number) => { const n = list[i + d]; if (n) ctx.open(n.id); };
    return (
        <>
            <div className="prd" ref={veil} onClick={close} />
            <div className="ack hr" ref={box} role="dialog" aria-modal="true" aria-label={k.name} tabIndex={-1} data-acik>
                <div ref={inner}>
                    <ClientCard k={k} ctx={ctx} book={book} wide={!narrow} back={narrow ? close : undefined} side={!narrow && ctx.mode.k === 'ozet' && (
                        <span className="gz">
                            {i >= 0 && list.length > 1 && <>
                                <button type="button" className="yuv kck" aria-label="Önceki müşteri" disabled={i === 0} onClick={() => step(-1)}><ChevronLeft size={17} /></button>
                                <button type="button" className="yuv kck" aria-label="Sonraki müşteri" disabled={i === list.length - 1} onClick={() => step(1)}><ChevronRight size={17} /></button>
                            </>}
                            <button type="button" className="yuv kck kpt" aria-label="Kapat" onClick={close}><X size={17} /></button>
                        </span>
                    )} />
                </div>
            </div>
        </>
    );
}
