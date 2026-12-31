import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { usePopover } from '@/components/paketler/usePopover';
import { dayMonth, isoAt } from '@/lib/paketKarti';
import { toHM } from '@/lib/cizelge';
import { mondayOf, weekday, weekdayShort, type Slot, type Ticket } from '@/lib/seansBileti';
import { cn } from '@/utils/cn';

const COLUMNS = 5, WEEKS_AHEAD = 26;

/** Başka güne ya da saate alma: hafta şeridi ve o günün boş saatleri. */
export function DayTimePicker({ t, today, from, area, slots, move, close }: {
    t: Ticket;
    today: string;
    from: Element;
    area: RefObject<HTMLElement | null>;
    slots: (day: number) => Slot[];
    move: (day: number, slot: Slot) => void;
    close: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const [day, setDay] = useState(Math.max(0, t.day)), monday = mondayOf(day, today);
    usePopover(ref, { from, area, close, ownArrows: true });
    const list = useMemo(() => slots(day), [slots, day]);
    const arrows = (e: KeyboardEvent) => {
        const way = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[e.key];
        if (!way) return;
        const all = [...e.currentTarget.querySelectorAll('button')], n = all[all.indexOf(document.activeElement as HTMLButtonElement) + way];
        e.preventDefault();
        n?.focus();
    };
    return (
        <div ref={ref} className="mnu gs" role="dialog" aria-label="Gün ve saat seç">
            <div className="gs-b">
                <button type="button" className="yuv kck" aria-label="Önceki hafta" disabled={monday <= 0} onClick={() => setDay(Math.max(0, day - 7))}><ChevronLeft size={17} /></button>
                <b>{dayMonth(monday, today)} – {dayMonth(monday + 6, today)}</b>
                <button type="button" className="yuv kck" aria-label="Sonraki hafta" disabled={monday >= WEEKS_AHEAD * 7} onClick={() => setDay(day + 7)}><ChevronRight size={17} /></button>
            </div>
            <div className="gnl" role="radiogroup" aria-label="Gün">
                <i style={{ transform: `translateX(${(day - monday) * 100}%)` }} />
                {Array.from({ length: 7 }, (_, i) => monday + i).map((d) => (
                    <button key={d} type="button" role="radio" aria-checked={d === day} aria-label={`${dayMonth(d, today)} ${weekday(d, today)}`} disabled={d < 0} className={d === 0 ? 'bgn' : undefined} onClick={() => setDay(d)}>
                        <small>{weekdayShort(d, today)}</small><b>{Number(isoAt(d, today).slice(8))}</b>
                    </button>
                ))}
            </div>
            <div className="gs-s" role="group" aria-label="Boş saatler" onKeyDown={arrows}>
                {list.map((s) => {
                    const on = day === t.day && s.start === t.start;
                    return <button key={s.start} type="button" aria-pressed={on} className={cn(on && 'on')} onClick={() => { close(); if (!on) move(day, s); }}>{toHM(s.start)}</button>;
                })}
                {!list.length && <p>{t.who ? `${t.who} için bu gün boş saat yok.` : 'Bu gün boş saat yok.'}<br />Başka bir güne bakabilirsin.</p>}
            </div>
        </div>
    );
}
