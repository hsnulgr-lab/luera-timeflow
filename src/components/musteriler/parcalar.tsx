import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Gift, Search, TriangleAlert, X } from 'lucide-react';
import { cn } from '@/utils/cn';
import { clientLine, monthMarks, pastDay, rhythmText, visitText, type Client, type Clients } from '@/lib/musteriKartligi';
import { dayMonth, sayDay } from '@/lib/paketKarti';

// Müşteriler sayfasının küçük parçaları. Tasarım: docs/musteriler-tasarim.

// ── Gelme düzeni: nokta geldi, halka beklenen ya da planlı, turuncu çizgi gecikme ──

export function Rhythm({ k, today, now, back, ahead, peek }: { k: Client; today: string; now: number; back: number; ahead: number; peek?: (text: string | null) => void }) {
    const x = (d: number) => `${Math.max(0, Math.min(100, ((d + back) / (back + ahead)) * 100))}%`;
    const shown = k.visits.filter((v) => v.day >= -back), known = k.visits.length > 1;
    const late = known && k.due < 0 && (k.state === 'gecikti' || k.state === 'uzak');
    const ring = k.today ? null : k.next ? k.next.day : known && k.gone > 0 ? Math.max(k.due, late ? -back : 0) : null;
    const from = k.last && k.last.day < -back ? -back : shown[0]?.day ?? 0;
    return (
        <span className="rtm" role="img" aria-label={`${rhythmText(k).join(', ')}. ${clientLine(k, today, now).text}`} onMouseLeave={() => peek?.(null)}>
            <i className="r-c" style={{ left: x(from), right: `calc(100% - ${x(0)})` }} />
            {ring !== null && ring > 0 && <i className="r-i" style={{ left: x(0), right: `calc(100% - ${x(ring)})` }} />}
            {late && <i className="r-g" style={{ left: x(k.due), right: `calc(100% - ${x(0)})` }} />}
            <i className="r-b" style={{ left: x(0) }} />
            {shown.map((v) => (
                <i key={v.day} className={cn('r-n', v === k.last && 'son')} style={{ left: v === k.last ? `min(${x(v.day)}, calc(${x(0)} - 9px))` : x(v.day) }}
                    onMouseEnter={peek && (() => peek(`${pastDay(v.day, today)}, ${visitText(v)}`))} />
            ))}
            {ring !== null && !(late && k.due < -back) && (
                <i className={cn('r-h', late ? 'gec' : k.next && 'pln')} style={{ left: late ? `min(${x(ring)}, calc(${x(0)} - 11px))` : `max(${x(ring)}, calc(${x(0)} + 11px))` }}
                    onMouseEnter={peek && (() => peek(k.next ? `${sayDay(k.next.day, today)} ${k.next.r.startTime}, ${k.next.service}` : `${dayMonth(k.due, today)} gibi ${late ? 'beklenirdi' : 'beklenir'}`))} />
            )}
            {k.today && <i className="r-s" style={{ left: x(0) }} />}
        </span>
    );
}
/** Ay adları: çizginin altında, ilk günlerinin hizasında. */
export function Months({ back, ahead, today }: { back: number; ahead: number; today: string }) {
    const marks = useMemo(() => monthMarks(back, ahead, today).map((m) => ({ ...m, at: ((m.day + back) / (back + ahead)) * 100 })).filter((m) => m.at < 96), [back, ahead, today]);
    return <span className="r-a" aria-hidden="true">{marks.map((m) => <i key={m.day} style={{ left: `${m.at}%` }}>{m.label}</i>)}</span>;
}

// ── Uyarı, damgalar, yerinde yazılan alan ───────────────────────────────────

/** Alerji ve hamilelik: kapatılamaz; ortak ekranda yalnız varlığı görünür. */
export function Warning({ k, hidden }: { k: Client; hidden: boolean }) {
    const list = [...k.health, ...(k.pregnant ? ['Hamile'] : [])];
    if (!list.length) return null;
    return (
        <p className="uyr" role="note">
            <TriangleAlert size={17} strokeWidth={2.2} />
            {hidden ? <b>Sağlık uyarısı var, ortak ekranda gizli</b> : <span>{list.map((x, i) => <span key={x}>{i > 0 && <i>·</i>}<b>{x}</b></span>)}</span>}
        </p>
    );
}

/** Sadakat kartı: damgalar gerçek ziyaretten gelir, burada elle basılmaz. */
export function Stamps({ n, need }: { n: number; need: NonNullable<Clients['stamps']>['need'] }) {
    // Yeni damga bir kez oynar; ilk çizimde oynamaz
    const [seen, setSeen] = useState({ n, from: n });
    if (seen.n !== n) setSeen({ n, from: Math.min(seen.n, n) });
    return (
        <span className="dmg" role="img" aria-label={`${need} damganın ${Math.min(need, n)} tanesi dolu`} style={{ gridTemplateColumns: `repeat(${need > 12 ? Math.ceil(need / 2) : need}, minmax(0, 1fr))` }}>
            {Array.from({ length: need }, (_, i) => (
                <i key={i} className={cn(i < n && 'ok', i < n && i >= seen.from && 'yeni')}>
                    {i === need - 1 ? <Gift size={14} strokeWidth={2.2} /> : i < n ? <Check size={13} strokeWidth={3} /> : null}
                </i>
            ))}
        </span>
    );
}

/** Yerinde yazılan kısa alan: isteği ve notu. */
export function TextNote({ label, value, none, add, hidden, save }: { label: string; value: string; none: string; add: string; hidden: boolean; save: (text: string) => void }) {
    const [text, setText] = useState<string | null>(null), ref = useRef<HTMLTextAreaElement>(null), open = text !== null;
    useEffect(() => { if (open) { ref.current?.focus(); ref.current?.setSelectionRange(9999, 9999); } }, [open]);
    const finish = () => { if (text !== null && text.trim() !== value) save(text.trim()); setText(null); };
    return (
        <div className="sk-notu">
            <small>{label}{!open && !hidden && <button type="button" onClick={() => setText(value)}>{value ? 'Düzenle' : add}</button>}</small>
            {open ? (
                <textarea ref={ref} rows={2} value={text} aria-label={label} onChange={(e) => setText(e.target.value)} onBlur={finish} onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(); } else if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setText(null); }
                }} />
            ) : <p className={value && !hidden ? undefined : 'sn'}>{hidden && value ? 'Ortak ekranda gizli' : value || none}</p>}
        </div>
    );
}

// ── Girişler ────────────────────────────────────────────────────────────────

/** Tek seçimlik düğmeler; seçiliye yeniden basınca seçim kalkar. */
export function Choice<T extends string>({ label, options, value, set }: { label: string; options: [T, string][]; value: T | null; set: (v: T | null) => void }) {
    return (
        <div className="alan">
            <small>{label}</small>
            <div className="cip" role="group" aria-label={label}>
                {options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => set(value === key ? null : key)}>{text}</button>)}
            </div>
        </div>
    );
}
export function SearchBox({ value, set }: { value: string; set: (q: string) => void }) {
    return (
        <label className="ara">
            <Search size={16} />
            <input value={value} onChange={(e) => set(e.target.value)} placeholder="İsim, telefon, hizmet" aria-label="Müşterilerde isim, telefon, hizmet ya da not ara" />
            {value && <button type="button" aria-label="Aramayı temizle" onClick={() => set('')}><X size={14} /></button>}
        </label>
    );
}
export const Empty = ({ text, sub }: { text: string; sub?: string }) => <div className="yok"><span><b>{text}</b>{sub && <span>{sub}</span>}</span></div>;
