import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Check, Minus, Plus, X } from 'lucide-react';
import { cn } from '@/utils/cn';
import { boxColumns, boxesOf, shortDay, liveText, type CardSession, type PackageCard } from '@/lib/paketKarti';
import { spring } from '@/lib/operasyonYuz';
import { usePopover } from './usePopover';

// Paketler sayfasının küçük parçaları. Tasarım: docs/paketler-tasarim/mark-2.

/** Sayı değişince yeni rakam aşağıdan gelir; ilk çizimde oynamaz. */
export function Digits({ v }: { v: string | number }) {
    const [seen, setSeen] = useState({ v, n: 0 });
    if (seen.v !== v) setSeen({ v, n: seen.n + 1 });
    return <span className="rkm"><span key={seen.n} className={seen.n ? 'yeni' : undefined}>{v}</span></span>;
}

/** Kalan hak: panelde seçilen halka. Son hakta turuncu, bitince işaret. */
export function RightsRing({ p, size = 40 }: { p: Pick<PackageCard, 'left' | 'total'>; size?: number }) {
    const r = size / 2 - 2, round = 2 * Math.PI * r;
    return (
        <span className={cn('hlk', p.left === 1 && p.total > 1 && 'son', p.left <= 0 && 'bos')} style={{ width: size, height: size }}
            role="img" aria-label={`${p.total} seansın ${p.left} hakkı kaldı`}>
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                <circle cx={size / 2} cy={size / 2} r={r} className="yol" />
                <circle cx={size / 2} cy={size / 2} r={r} className="yay" style={{ strokeDasharray: `${(round * p.left) / p.total} ${round}` }} />
            </svg>
            {p.left > 0 ? <Digits v={p.left} /> : <Check size={15} strokeWidth={2.4} />}
        </span>
    );
}

// ── Seans kutuları: kâğıt kartın ekran hâli ─────────────────────────────────

interface BoxesProps {
    p: PackageCard;
    today: string;
    nowMin?: number;
    narrow?: boolean;
    /** Basılan kutunun menüsü; verilmezse kutular yalnız gösterir */
    onBox?: (s: CardSession, el: Element) => void;
    onPlan?: () => void;
}
export function Boxes({ p, today, nowMin = 0, narrow = false, onBox, onPlan }: BoxesProps) {
    const list = boxesOf(p);
    const cols = boxColumns(list.reduce((n, b) => n + ('no' in b ? 1 : 2), 0), narrow);
    const words = (s: CardSession): [string, string] => {
        if (!s.r) return ['Bitti', s.plain ?? ''];
        if (s.st === 'act') return ['İşlemde', liveText(p, nowMin)?.text ?? ''];
        if (s.st === 'wait') return ['Bekliyor', s.at === undefined ? '' : `${String(Math.floor(s.at / 60)).padStart(2, '0')}:${String(s.at % 60).padStart(2, '0')} geldi`];
        if (s.st === 'next') return [s.day === 0 ? 'Bugün' : shortDay(s.day, today), s.missed ? 'Gelmedi' : s.time];
        return [shortDay(s.day, today), s.st === 'no' ? (s.r.noShowAt ? 'Gelmedi' : 'İptal') : s.who || s.time];
    };
    return (
        <div className={cn('kts', cols >= 6 && 'sik')} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
            role="group" aria-label={`${p.total} seans, ${p.used} bitti, ${p.free} boşta`}>
            {list.map((b) => {
                if (!('no' in b)) return (
                    <div key={b.kind} className={cn('kt cift', b.kind === 'before' ? 'done' : 'bos')}>
                        <small>{b.from}–{b.to}</small><b>{b.to - b.from + 1} seans</b><span>{b.kind === 'before' ? 'bitti' : 'boşta'}</span>
                    </div>
                );
                if (b.kind === 'free') return b.first && onPlan
                    ? <button key={b.no} type="button" className="kt bos ilk" onClick={onPlan}><small>{b.no}</small><b><Plus size={15} strokeWidth={2.4} />Planla</b></button>
                    : <div key={b.no} className="kt bos"><small>{b.no}</small></div>;
                const [head, sub] = words(b.s);
                const inner = <><small>{b.no}{b.s.st === 'done' && <Check size={13} strokeWidth={2.6} />}</small><b>{head}</b><span>{sub}</span></>;
                return onBox
                    ? <button key={b.no} type="button" className={cn('kt', b.s.st)} aria-haspopup="menu" onClick={(e) => onBox(b.s, e.currentTarget)}>{inner}</button>
                    : <div key={b.no} className={cn('kt', b.s.st)}>{inner}</div>;
            })}
        </div>
    );
}

// ── Menü ─────────────────────────────────────────────────────────────────────

export interface MenuItem {
    label: string;
    note?: string;
    bad?: boolean;
    /** Seçilemez: dolu uzman, dolu kabin */
    off?: boolean;
    /** Şu an seçili olan */
    on?: boolean;
    run: () => void;
}
export function Menu({ from, items, close, area }: { from: Element; items: MenuItem[]; close: () => void; area: RefObject<HTMLElement | null> }) {
    const ref = useRef<HTMLDivElement>(null);
    usePopover(ref, { from, close, area });
    return (
        <div ref={ref} className="mnu" role="menu">
            {items.map((o) => (
                <button key={o.label} type="button" role="menuitem" disabled={o.off} className={o.bad ? 'kotu' : undefined} onClick={() => { close(); o.run(); }}>
                    <b>{o.label}{o.on && <Check size={15} strokeWidth={2.6} />}</b>{o.note && <span>{o.note}</span>}
                </button>
            ))}
        </div>
    );
}

// ── Pencere ve girişler ─────────────────────────────────────────────────────

/** Ortalanmış pencere. Girilen bilgi varken dışarı tıklamak kapatmaz. */
export function Sheet({ label, close, narrow, locked, children }: { label: string; close: () => void; narrow: boolean; locked?: boolean; children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        spring(el, narrow ? [{ transform: 'translateY(60px)', opacity: 0 }, { transform: 'none', opacity: 1 }] : [{ transform: 'scale(.94)', opacity: 0 }, { transform: 'none', opacity: 1 }], 350);
        el.querySelector<HTMLElement>('input, .ana')?.focus({ preventScroll: true });
        // Yalnız açılışta: genişlik değişince yeniden oynamaz
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const shut = useRef(close);
    useLayoutEffect(() => { shut.current = close; });
    useEffect(() => {
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); shut.current(); } };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);
    const nudge = () => { if (ref.current) spring(ref.current, [{ transform: 'scale(1)' }, { transform: 'scale(1.012)' }, { transform: 'scale(1)' }], 260, '--ys'); };
    return (
        <div className="pn-alt" onPointerDown={(e) => { if (e.target === e.currentTarget) { if (locked) nudge(); else close(); } }}>
            <div ref={ref} className="pn" role="dialog" aria-modal="true" aria-label={label}>{children}</div>
        </div>
    );
}
export const SheetClose = ({ close }: { close: () => void }) => <button type="button" className="yuv kck" aria-label="Kapat" onClick={close}><X size={17} /></button>;

export function Segment<T extends string | number>({ value, set, options, label }: { value: T | null; set: (v: T) => void; options: [T, ReactNode][]; label: string }) {
    const ref = useRef<HTMLDivElement>(null);
    // Yazı tipi inince ya da sayı değişince seçili düğmenin genişliği değişir
    const place = () => {
        const on = ref.current?.querySelector<HTMLElement>('[aria-checked=true]'), i = ref.current?.querySelector('i');
        if (!i) return;
        i.style.opacity = on ? '1' : '0';
        if (on) { i.style.width = `${on.offsetWidth}px`; i.style.transform = `translateX(${on.offsetLeft}px)`; }
    };
    useLayoutEffect(place);
    useEffect(() => { void document.fonts?.ready.then(place); }, []);
    return (
        <div className="seg" ref={ref} role="radiogroup" aria-label={label}>
            <i />{options.map(([k, text]) => <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => set(k)}>{text}</button>)}
        </div>
    );
}
export function Stepper({ value, set, min, max, label }: { value: number; set: (n: number) => void; min: number; max: number; label: string }) {
    return (
        <div className="adm" role="group" aria-label={label}>
            <button type="button" aria-label="Azalt" disabled={value <= min} onClick={() => set(value - 1)}><Minus size={16} /></button>
            <b><Digits v={value} /></b>
            <button type="button" aria-label="Artır" disabled={value >= max} onClick={() => set(value + 1)}><Plus size={16} /></button>
        </div>
    );
}
const digits = (s: string) => Number(s.replace(/\D/g, '').slice(0, 7)) || 0;
export function Money({ value, set, label }: { value: number; set: (n: number) => void; label: string }) {
    return (
        <label className="prg"><span>₺</span>
            <input inputMode="numeric" aria-label={label} value={value ? value.toLocaleString('tr-TR') : ''} placeholder="0" onChange={(e) => set(digits(e.target.value))} />
        </label>
    );
}
