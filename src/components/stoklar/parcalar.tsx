import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { Minus, Plus, Search, X } from 'lucide-react';
import { Digits } from '@/components/paketler/parcalar';
import { usePopover } from '@/components/paketler/usePopover';
import { miktarOku } from '@/lib/miktar';
import { FULL } from '@/lib/stokRafi';
import { cn } from '@/utils/cn';
import { put, type Ask } from './baglam';

// Stoklar sayfasının küçük parçaları. Tasarım: docs/stoklar-tasarim (Raf).

/** Miktar değişince bir an koyulaşır. */
export function Glow({ v }: { v: string }) {
    const ref = useRef<HTMLSpanElement>(null), last = useRef(v);
    useEffect(() => {
        const el = ref.current;
        if (last.current === v || !el) return;
        last.current = v;
        el.classList.add('vur');
        const timer = setTimeout(() => el.classList.remove('vur'), 1100);
        return () => clearTimeout(timer);
    }, [v]);
    return <span ref={ref} className="vrg"><Digits v={v} /></span>;
}

export function Gauge({ at, urgent, vague }: { at: number; urgent: boolean; vague: boolean }) {
    return <span className={cn('dlk', urgent && 'acl', vague && 'blr')} aria-hidden="true"><i style={{ width: vague ? '100%' : `${Math.min(100, Math.max(0, (at / FULL) * 100))}%` }} /></span>;
}

export const Empty = ({ text, note, children }: { text: string; note?: string; children?: ReactNode }) => (
    <div className="yok"><span><b>{text}</b>{note && <span>{note}</span>}{children}</span></div>
);

/** Tek seçimli düğme şeridi; seçili alan altta kayar. */
export function Strip<T extends string>({ label, value, set, options, wide }: { label: string; value: T | null; set: (v: T) => void; options: [T, string][]; wide?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const box = ref.current;
        if (!box) return;
        const place = () => {
            const on = box.querySelector<HTMLElement>('[aria-checked=true]'), i = box.querySelector('i');
            if (!i) return;
            i.style.opacity = on ? '1' : '0';
            if (on) { i.style.width = `${on.offsetWidth}px`; i.style.transform = `translateX(${on.offsetLeft}px)`; }
        };
        place();
        const watch = new ResizeObserver(place);
        watch.observe(box);
        return () => watch.disconnect();
    });
    const arrow = (e: KeyboardEvent<HTMLDivElement>) => {
        const way = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!way) return;
        e.preventDefault();
        e.stopPropagation();
        const i = options.findIndex(([k]) => k === value), next = options[(i + way + options.length) % options.length][0];
        set(next);
        ref.current?.querySelectorAll<HTMLElement>('[role=radio]')[options.findIndex(([k]) => k === next)]?.focus();
    };
    return (
        <div className={cn('seg', wide && 'dolu')} ref={ref} role="radiogroup" aria-label={label} onKeyDown={arrow}>
            <i />{options.map(([k, text]) => <button key={k} type="button" role="radio" aria-checked={value === k} tabIndex={value === k || value === null ? 0 : -1} onClick={() => set(k)}>{text}</button>)}
        </div>
    );
}

/** Sayı kutusu ve iki yanında − +. Basılı tutunca hızlanır, Shift ile on katı gider. */
export function NumberBox({ text, set, step = 1, label, hint, enter, auto }: { text: string; set: (t: string) => void; step?: number; label: string; hint?: string; enter?: () => void; auto?: boolean }) {
    const latest = useRef(text), timer = useRef(0);
    useLayoutEffect(() => { latest.current = text; });
    const go = (way: number, times = 1) => { latest.current = put(Math.max(0, (miktarOku(latest.current) ?? 0) + way * step * times)); set(latest.current); };
    const release = () => clearTimeout(timer.current);
    useEffect(() => () => clearTimeout(timer.current), []);
    const press = (way: number) => (e: PointerEvent) => {
        if (e.button) return;
        go(way, e.shiftKey ? 10 : 1);
        let n = 0;
        const again = () => { n++; go(way, n > 12 ? 5 : 1); timer.current = window.setTimeout(again, n > 4 ? 60 : 130); };
        timer.current = window.setTimeout(again, 420);
    };
    const side = (way: number) => (
        <button type="button" tabIndex={-1} aria-label={`${label}, ${way > 0 ? 'artır' : 'azalt'}`} onPointerDown={press(way)} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
            onClick={(e) => { if (e.detail === 0) go(way); }}>{way > 0 ? <Plus size={16} /> : <Minus size={16} />}</button>
    );
    return (
        <span className="syi">
            {side(-1)}
            <input value={text} inputMode="decimal" aria-label={label} placeholder={hint} autoFocus={auto} onFocus={(e) => e.currentTarget.select()} onChange={(e) => set(e.target.value)} onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); go(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey ? 10 : 1); }
                else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); enter?.(); }
            }} />
            {side(1)}
        </span>
    );
}

export function SearchBox({ value, set, enter }: { value: string; set: (s: string) => void; enter: () => void }) {
    return (
        <label className="ara"><Search size={16} />
            <input value={value} onChange={(e) => set(e.target.value)} placeholder="Ürün ara ya da barkod okut" aria-label="Ürün adı ya da barkod ara" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); enter(); } }} />
            {value && <button type="button" aria-label="Aramayı temizle" onClick={() => set('')}><X size={14} /></button>}
        </label>
    );
}

export function AskBox({ from, ask, close, area }: { from: Element; ask: Ask; close: () => void; area: RefObject<HTMLElement | null> }) {
    const ref = useRef<HTMLDivElement>(null);
    usePopover(ref, { from, close, area, ownArrows: true });
    // Yer bulunduktan sonra odak düğmeden sayıya geçer: doğrudan yazılsın
    useLayoutEffect(() => { ref.current?.querySelector('input')?.focus({ preventScroll: true }); }, []);
    const [text, setText] = useState(ask.kind === 'tarih' ? ask.value : put(ask.value));
    const n = ask.kind === 'tarih' ? null : miktarOku(text), ready = ask.kind === 'tarih' ? !!text : n !== null;
    const save = () => {
        if (!ready) return;
        close();
        if (ask.kind === 'tarih') ask.run(text);
        else ask.run(n!);
    };
    return (
        <div ref={ref} className="mnu ayr" role="dialog" aria-label={ask.title}>
            <b>{ask.title}</b><span>{ask.note}</span>
            <div className="ayr-s">
                {ask.kind === 'tarih'
                    ? <input className="gir" type="date" value={text} aria-label={ask.title} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
                    : <><NumberBox text={text} set={setText} step={ask.step} label={ask.title} enter={save} /><em>{ask.unit}</em></>}
            </div>
            <button type="button" className="dgm ana" disabled={!ready} onClick={save}>Kaydet</button>
        </div>
    );
}
