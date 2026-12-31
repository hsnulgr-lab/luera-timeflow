import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Digits, RightsRing } from '@/components/paketler/parcalar';
import { useSlide } from '@/components/paketler/useSlide';
import { calm, spring } from '@/lib/operasyonYuz';
import { dayMonth, isoAt, shortDay, tl } from '@/lib/paketKarti';
import { toHM } from '@/lib/cizelge';
import { dayCounts, emptyText, groupTickets, isOpen, leftOf, lineOf, mondayOf, placeText, stepsOf, weekday, weekdayShort, type Book, type Ticket } from '@/lib/seansBileti';
import { cn } from '@/utils/cn';
import { TicketCard, type TicketActions } from './SeansKarti';

// Hafta, biletler ve açılan bilet. Tasarım: docs/seanslar-tasarim (Bilet).

type Area = RefObject<HTMLElement | null>;
const LIMIT = 60;
/** Bundan eski günlerin listesi yüklenmez (useReservations); o seanslar aramada bulunur */
export const OLDEST_DAY = -89;

function Week({ b, day, off, go }: { b: Book; day: number; off: boolean; go: (day: number) => void }) {
    const monday = mondayOf(day, b.today), counts = useMemo(() => dayCounts(b), [b]);
    return (
        <div className={cn('hft', off && 'pasif')}>
            <button type="button" className="yuv kck" aria-label="Önceki hafta" disabled={day - 7 < OLDEST_DAY} onClick={() => go(day - 7)}><ChevronLeft size={17} /></button>
            <div className="gnl" role="radiogroup" aria-label="Gün">
                <i style={{ transform: `translateX(${(day - monday) * 100}%)` }} />
                {Array.from({ length: 7 }, (_, i) => monday + i).map((d) => {
                    const n = counts.get(d) ?? 0;
                    return (
                        <button key={d} type="button" role="radio" aria-checked={d === day} aria-label={`${dayMonth(d, b.today)} ${weekday(d, b.today)}, ${n} seans`} className={d === 0 ? 'bgn' : undefined} onClick={() => go(d)}>
                            <small>{weekdayShort(d, b.today)}</small><b>{Number(isoAt(d, b.today).slice(8))}</b><span>{n ? <>{n}<em> seans</em></> : '–'}</span>
                        </button>
                    );
                })}
            </div>
            <button type="button" className="yuv kck" aria-label="Sonraki hafta" onClick={() => go(day + 7)}><ChevronRight size={17} /></button>
        </div>
    );
}

function Tile({ b, t, now, hidden, dated, pick, open }: { b: Book; t: Ticket; now: number; hidden: boolean; dated?: boolean; pick: (id: string) => void; open: (id: string) => void }) {
    const line = lineOf(b, t, now);
    return (
        <button type="button" data-id={t.id} data-kay={t.id} className={cn('blt', t.st, !isOpen(t) && 'sol')} style={hidden ? { visibility: 'hidden' } : undefined} onFocus={() => pick(t.id)} onClick={() => open(t.id)}>
            <span className="b-u">
                <span className="b-z"><b>{dated ? shortDay(t.day, b.today) : toHM(t.start)}</b><span>{toHM(dated ? t.start : t.end)}</span></span>
                <span className="b-k"><b title={t.name}>{t.name}</b><span title={t.service}>{t.service}</span><span>{placeText(b, t)}</span></span>
            </span>
            <span className="b-d" aria-hidden="true" />
            <span className="b-a">
                <span className="b-s">
                    <b className={line.alert ? 'od' : undefined}>{line.text}</b>
                    {t.st !== 'no' && t.st !== 'iptal' && <span className="b-y" aria-hidden="true">{stepsOf(b, t).map((s, i) => <i key={i} className={s.at} />)}</span>}
                </span>
                {t.plan ? <RightsRing p={{ left: leftOf(t.plan), total: t.plan.sessionCount }} size={38} /> : !t.planId && t.amount > 0 && <span className="b-t">{tl(t.amount)}</span>}
            </span>
        </button>
    );
}

// ── Açılan bilet ─────────────────────────────────────────────────────────────

const px = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, `${v}px`]));
/** Açık biletin sayfadaki yeri; içerik genişliğe göre akar, yükseklik ondan çıkar. */
function seatOf(area: Area, inner: HTMLElement, narrow: boolean) {
    const a = area.current!.getBoundingClientRect(), w = Math.min(1000, a.width - (narrow ? 0 : 64));
    inner.style.width = `${w}px`;
    const h = Math.min(inner.offsetHeight, a.height - (narrow ? 0 : 40));
    return px({ left: (a.width - w) / 2, top: narrow ? a.height - h : Math.max(20, (a.height - h) / 2), width: w, height: h });
}
/** Biletin listedeki yeri; ekranda yoksa null. */
function homeOf(area: Area, id: string) {
    const a = area.current?.getBoundingClientRect(), k = area.current?.querySelector(`.blt[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    return a && k ? px({ left: k.left - a.left, top: k.top - a.top, width: k.width, height: k.height }) : null;
}

/** Basılan bilet yerinden büyür, kapanınca kendi yerine döner. */
function OpenTicket({ b, t, now, act, narrow, full, area, list }: { b: Book; t: Ticket; now: number; act: TicketActions; narrow: boolean; full: boolean; area: Area; list: Ticket[] }) {
    const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), veil = useRef<HTMLDivElement>(null);
    const closing = useRef(false), first = useRef(true);
    useLayoutEffect(() => {
        const el = box.current!, to = seatOf(area, inner.current!, narrow), from = homeOf(area, t.id);
        Object.assign(el.style, to);
        if (first.current) {
            // Odak karta geçer: Enter ve oklar alttaki bilette kalmaz
            el.focus({ preventScroll: true });
            if (from) {
                spring(el, [{ ...from, borderRadius: '18px' }, { ...to, borderRadius: '24px' }], 420);
                if (!calm()) {
                    inner.current!.animate([{ opacity: 0 }, { opacity: 0, offset: 0.15 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
                    veil.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
                }
            }
        }
        first.current = false;
        const watch = new ResizeObserver(() => { if (!closing.current) Object.assign(el.style, seatOf(area, inner.current!, narrow)); });
        watch.observe(inner.current!);
        watch.observe(area.current!);
        return () => watch.disconnect();
    }, [area, narrow, t.id]);
    const close = () => {
        const to = homeOf(area, t.id), el = box.current!;
        if (closing.current) return;
        if (!to || calm()) return act.open(null);
        closing.current = true;
        el.removeAttribute('data-acik');   // kapanırken basılan Enter iş yapmaz
        inner.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
        veil.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
        const { left, top, width, height } = el.style, shrink = spring(el, [{ left, top, width, height }, to], 350);
        if (!shrink) return act.open(null);
        shrink.onfinish = () => act.open(null);
    };
    const i = list.findIndex((x) => x.id === t.id), step = (d: number) => { const n = list[i + d]; if (n) act.open(n.id); };
    return (
        <>
            <div className="prd" ref={veil} onClick={close} />
            <div className="ack hr" ref={box} role="dialog" aria-modal="true" aria-label={`${t.name} seansı`} tabIndex={-1} data-acik
                onClick={(e) => { if ((e.target as Element).closest('[data-geri]')) close(); }}>
                <div ref={inner}>
                    <TicketCard key={t.id} b={b} t={t} now={now} act={act} narrow={narrow} full={full} side={narrow ? undefined : (
                        <span className="gz">
                            {i >= 0 && list.length > 1 && <>
                                <button type="button" className="yuv kck" aria-label="Önceki seans" disabled={i === 0} onClick={() => step(-1)}><ChevronLeft size={17} /></button>
                                <button type="button" className="yuv kck" aria-label="Sonraki seans" disabled={i === list.length - 1} onClick={() => step(1)}><ChevronRight size={17} /></button>
                            </>}
                            <button type="button" className="yuv kck kpt" aria-label="Kapat" onClick={close}><X size={17} /></button>
                        </span>
                    )} />
                </div>
            </div>
        </>
    );
}

// ── Deste ────────────────────────────────────────────────────────────────────

export function TicketDeck({ b, now, day, query, waiting, openId, loading, paused, narrow, full, area, act, go }: {
    b: Book;
    now: number;
    day: number;
    query: string;
    waiting: boolean;
    openId: string | null;
    loading: boolean;
    /** Menü ya da pencere açıkken ok tuşları biletlerde gezmez */
    paused: boolean;
    narrow: boolean;
    full: boolean;
    area: Area;
    act: TicketActions;
    go: (day: number) => void;
}) {
    const ref = useRef<HTMLDivElement>(null), [unfolded, setUnfolded] = useState(false);
    const groups = useMemo(() => groupTickets(b, now, day, query, waiting), [b, now, day, query, waiting]);
    const list = useMemo(() => groups.filter((g) => !g.folded || unfolded).flatMap((g) => g.list.slice(0, LIMIT)), [groups, unfolded]);
    const scope = `${day}|${query}|${waiting}`, empty = emptyText(b, day, query, waiting), t = openId ? b.byId.get(openId) : undefined;
    useSlide(ref, `${unfolded} ${list.map((x) => x.id).join()}`, scope);
    useLayoutEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [scope]);

    // Kapanınca odak aynı bilete döner; oklar oradan devam eder
    const [last, setLast] = useState<string | null>(null);
    if (openId && openId !== last) setLast(openId);
    const was = useRef<string | null>(null);
    useEffect(() => {
        if (!openId && was.current) ref.current?.querySelector<HTMLElement>(`.blt[data-id="${CSS.escape(was.current)}"]`)?.focus({ preventScroll: true });
        was.current = openId;
    }, [openId]);
    useEffect(() => {
        if (openId || paused) return;
        const key = (e: KeyboardEvent) => {
            const way = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[e.key], on = e.target as HTMLElement;
            if (!way || e.metaKey || e.ctrlKey || e.altKey || on.closest?.('input, textarea, select, [role=radio], [role=menu], [role=dialog]')) return;
            const l = [...(ref.current?.querySelectorAll<HTMLElement>('.blt') ?? [])];
            if (!l.length) return;
            e.preventDefault();
            const i = l.findIndex((x) => x.dataset.id === last);
            let n = l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + way))];
            if (i >= 0 && Math.abs(way) === 2) {
                // Gruplar farklı uzunlukta: bir alt sıradaki en yakın bilet
                const a = l[i].getBoundingClientRect();
                n = l.map((x) => ({ x, r: x.getBoundingClientRect() })).filter(({ r }) => (way > 0 ? r.top > a.top + 5 : r.top < a.top - 5))
                    .sort((m, k) => Math.abs(m.r.top - a.top) - Math.abs(k.r.top - a.top) || Math.abs(m.r.left - a.left) - Math.abs(k.r.left - a.left))[0]?.x ?? l[i];
            }
            n.focus({ preventScroll: true });
            n.scrollIntoView({ block: 'nearest' });
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [openId, paused, last]);

    return (
        <div className="czd">
            <Week b={b} day={day} off={waiting || !!query.trim()} go={go} />
            <div className="kay" ref={ref}>
                {!groups.length && <div className="yok">{!loading && <span><b>{empty[0]}</b>{empty[1] && <span>{empty[1]}</span>}</span>}</div>}
                {groups.map((g) => {
                    const shown = !g.folded || unfolded, title = <h3>{g.title} <Digits v={g.list.length} /></h3>;
                    return (
                        <section key={g.key}>
                            {g.folded ? <button type="button" className="kat" aria-expanded={shown} onClick={() => setUnfolded(!shown)}>{title}<ChevronDown size={16} /></button> : title}
                            {shown && <div className="izg">{g.list.slice(0, LIMIT).map((x) => <Tile key={x.id} b={b} t={x} now={now} hidden={x.id === openId} dated={g.dated} pick={setLast} open={act.open} />)}</div>}
                            {shown && g.list.length > LIMIT && <p className="fzl">{g.list.length - LIMIT} seans daha var, aramayı daralt.</p>}
                        </section>
                    );
                })}
            </div>
            {t && <OpenTicket b={b} t={t} now={now} act={act} narrow={narrow} full={full} area={area} list={list} />}
        </div>
    );
}
