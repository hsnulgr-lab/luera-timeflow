import {
    memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
    type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode,
} from 'react';
import { Check, ChevronDown, ChevronUp, Clock, Ellipsis, Eye, EyeOff, Maximize2, Minimize2, Play, Plus, Search, StickyNote, User } from 'lucide-react';
import { cn } from '@/utils/cn';
import { advancePatch } from '@/lib/sessionPhase';
import { packageName, rightsLeft, rightsRing } from '@/lib/uniteHalka';
import type { Away } from '@/lib/panelGun';
import {
    NONE, actionOf, axisOf, changedSince, daySegments, firstOpening, fitName, fitService, fitWords, hiddenName, inversePatch, minOf, nextNote,
    opsItem, phoneText, planMove, planOfSession, queueOf, shortName, slotAt, stackRows, staffChoices, staffNote, statusOf, timeNote, toHM, toMin,
    unitBusy, unitChoices, unitLaneNote, unitNote, type Move, type OpsDay, type OpsItem, type OpsState, type SessionPlan,
} from '@/lib/cizelge';
import type { SessionPreset } from '@/components/beauty/BeautySessionModal';
import type { Customer, Reservation, Resource, Staff, WorkingHours } from '@/types';
import './operasyonCizelgesi.css';

// ── Operasyon kontrolü · Çizelge ─────────────────────────────────────────────
// Bugünün bütün işi tek yerde: saatler yatay, uzmanlar (ya da üniteler) satır.
// Kart tasarımı, alt çubuk ve renk kullanıcının seçtiği taslak:
// docs/operasyon-kontrolu/mark-1-calisma. Hesap src/lib/cizelge.ts'te; burası
// yalnız çizer, dokunuşu işleme çevirir ve kaydeder.

const LANE = 82;       // satır; kart 70
const HEAD = 28;       // saat cetveli
const PAD = 6;
const CANCEL_UNDO_MS = 8000;   // AdisyonModal ile aynı: iptal haberi bu süre dolunca gider

type Patch = Partial<Reservation>;
type Rect = { x: number; y: number; w: number; h: number };

interface Props {
    /** Bugünün iptal dışı randevuları */
    list: Reservation[];
    date: string;
    now: Date;
    staff: Staff[];
    units: Resource[];
    awayOf: (staffId: string) => Away;
    /** Salonun bugünkü çalışma saati */
    hours?: WorkingHours;
    plans: SessionPlan[];
    customerOf: (id: string) => Customer | undefined;
    amountOf: (r: Reservation) => number;
    resWord: string;
    cashOn: boolean;
    selectedId: string | null;
    onSelect: (id: string | null) => void;
    privacy: boolean;
    onPrivacy: (on: boolean) => void;
    /** İptal edilenler dahil en güncel satır; geri almada karşılaştırılır */
    rowOf: (id: string) => Reservation | undefined;
    onUpdate: (id: string, patch: Patch) => Promise<Reservation | null>;
    onNew: (preset: SessionPreset) => void;
    onCash: (r: Reservation) => void;
    onCustomer: (id: string) => void;
    onCompleted: () => void;
    /** İptal haberi gidecekse gönderen işlev, gitmeyecekse null */
    cancelNotice: (r: Reservation) => (() => void) | null;
}

// ── Yazı ölçüsü: kartta hiçbir yazı kesilmesin diye genişlik önceden bilinir ─
const FONT = "'Hanken Grotesk', system-ui, sans-serif";
const widths = new Map<string, number>();
let pen: CanvasRenderingContext2D | null = null;
const ruler = (px: number, weight: number) => (text: string): number => {
    const key = `${weight} ${px} ${text}`;
    let w = widths.get(key);
    if (w === undefined) {
        pen ??= document.createElement('canvas').getContext('2d');
        if (!pen) return text.length * px * 0.55;
        pen.font = `${weight} ${px}px ${FONT}`;
        w = pen.measureText(text).width + 1.5;
        if (widths.size > 4000) widths.clear();
        widths.set(key, w);
    }
    return w;
};

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Yay eğrisi CSS'teki değişkenden okunur; eski tarayıcı linear() bilmiyorsa sade biter. */
function spring(el: Element, frames: Keyframe[], duration: number, curve: '--ys' | '--yh' = '--yh'): Animation | null {
    if (calm() || !el.animate) return null;
    const easing = getComputedStyle(el).getPropertyValue(curve).trim() || 'ease-out';
    try {
        return el.animate(frames, { duration, easing, fill: 'backwards' });
    } catch {
        return el.animate(frames, { duration, easing: 'ease-out', fill: 'backwards' });
    }
}
const place = (b: Rect) => `translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px)`;
const fmtTL = (n: number) => `₺${Math.round(n).toLocaleString('tr-TR')}`;

/** Sığan en uzun söz. Yazı React'te değil burada yazılır; genişlik değişince yeniden denenir. */
function Fit({ words, room, as: Tag = 'span', className, title }: { words: string[]; room: string; as?: 'span' | 'b'; className?: string; title?: string }) {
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

function LeftRing({ left, ratio }: { left: number; ratio: number }) {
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

// ── Kart ─────────────────────────────────────────────────────────────────────

interface CardProps extends Rect {
    id: string;
    st: OpsState;
    alert: boolean;
    dim: boolean;
    picked: boolean;
    thin: boolean;
    name: string;
    line: string;
    /** Alt satır: kapsül (canlı iş), düz yazı ya da "Bitti" */
    foot: 'pill' | 'plain' | 'done' | 'none';
    footText: string;
    tight: boolean;
    clock: boolean;
    /** "Gelirim dedi" tikinin yeri */
    ok: 'foot' | 'line' | 'none';
    left: number;
    ratio: number;
    go: 'start' | 'hover' | 'none';
    goText: string;
    label: string;
}

const Card = memo(function Card(c: CardProps) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        const canvas = el?.parentElement;
        if (!el || !canvas) return;
        const live = () => canvas.dataset.ready !== undefined && canvas.isConnected;
        if (live()) spring(el, [{ opacity: 0, scale: 0.9 }, { opacity: 1, scale: 1 }], 470);
        return () => {
            // Silinen kart bir anda yok olmasın: kopyası küçülerek söner
            if (!live() || calm()) return;
            const copy = el.cloneNode(true) as HTMLElement;
            copy.removeAttribute('data-id');
            copy.setAttribute('aria-hidden', 'true');
            copy.style.pointerEvents = 'none';
            canvas.appendChild(copy);
            const fade = spring(copy, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.9 }], 220, '--ys');
            if (fade) fade.onfinish = () => copy.remove();
            else copy.remove();
        };
    }, []);
    const tick = <span className={cn('ok', c.ok === 'line' && 'up')} title="Hatırlatmaya “gelirim” dedi"><Check size={14} strokeWidth={2.8} /></span>;
    return (
        <div ref={ref} role="button" tabIndex={0} data-id={c.id} aria-pressed={c.picked} aria-label={c.label} title={c.label}
            className={cn('oc-card', c.st, c.alert && 'alert', c.picked && 'picked', c.dim && 'dim', c.thin && 'thin')}
            style={{ transform: place(c), width: c.w, height: c.h }}>
            <span className="n">{c.name}</span>
            {!c.thin && <>
                <span className="t">{c.line}</span>
                <span className="ft">
                    {c.foot === 'pill' && <span className={cn('oc-pill', c.alert && 'alert', c.tight && 'tight')}>{c.clock && <Clock size={12} strokeWidth={2.4} />}{c.footText}</span>}
                    {(c.foot === 'plain' || c.foot === 'done') && <span className="d">{c.foot === 'done' && c.st === 'done' && <Check size={12} strokeWidth={2.8} />}{c.footText}</span>}
                    {c.ok === 'foot' && tick}
                </span>
                {c.ok === 'line' && tick}
                {c.left >= 0 && <LeftRing left={c.left} ratio={c.ratio} />}
                {c.go !== 'none' && (
                    <button type="button" className={cn('oc-go', c.go)} tabIndex={-1} aria-label={c.goText} title={c.goText}>
                        {c.go === 'start' ? <Play size={15} fill="currentColor" strokeWidth={2} /> : c.goText}
                    </button>
                )}
            </>}
        </div>
    );
});

interface Look { by: 'staff' | 'unit'; hourPx: number; padY: number; privacy: boolean; cashOn: boolean; unitName: (id?: string) => string; plan?: SessionPlan }

/** Üç satır: ad · işlem · kapsülde süre. Sakin randevuda kapsül yerine ünite (ya da saat). */
function faceOf(it: OpsItem, box: Rect, d: OpsDay, look: Look): Omit<CardProps, 'dim' | 'picked'> {
    const { r, st } = it;
    const { text, alert } = statusOf(it, d.items, d.now);
    const name = look.privacy ? hiddenName(r.customerName) : r.customerName;
    const w = box.w - 21;
    const size = look.hourPx >= 112 ? 14 : 13;
    const p500 = ruler(12.5, 500);
    const span = `${toHM(it.start)} – ${toHM(it.end)}`;
    const label = [name, r.service, r.staffName, look.unitName(r.resourceId), span, text].filter(Boolean).join(' · ');
    const base = { ...box, id: it.id, st, alert, label };
    if (w < 24) {
        const letters = name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toLocaleUpperCase('tr');
        return {
            ...base, thin: true, name: fitWords([letters, letters[0] ?? ''], box.w - 11, ruler(12, 700)), line: '', foot: 'none', footText: '',
            tight: false, clock: false, ok: 'none', left: -1, ratio: 0, go: 'none', goText: '',
        };
    }

    const live = ['next', 'wait', 'act'].includes(st);
    const rights = live && look.plan && w >= 70 ? rightsRing(look.plan.sessionsDone, look.plan.sessionCount) : null;
    const where = look.by === 'staff' ? look.unitName(r.resourceId) : r.staffName ?? '';
    const start = st === 'wait' && w >= 62;
    const said = st === 'next' && r.customerConfirm === 'yes';
    const okFoot = said && w - p500(where) >= 18;

    // Başlat düğmesi ikinci satıra değiyorsa yazı ona yer bırakır
    const lineW = start && look.padY - 2 + 18 + 15 > box.h - 29 ? w - 26 : w;
    let line = fitService(r.service, lineW, p500);
    if (look.by === 'unit' && where) {
        const parts = r.service.split(' ');
        const tries = parts.map((_, i) => `${where} · ${parts.slice(0, parts.length - i).join(' ').replace(/[\s,+·&-]+$/, '')}`);
        line = [...tries, where].find((t) => p500(t) <= lineW) ?? fitService(where, lineW, p500);
    }

    const footW = w - (start ? 28 : 0) - (okFoot ? 18 : 0);
    const far = st === 'next' && !alert && it.start - d.now > 30;
    const less = text.replace('Ödeme bekliyor', 'Ödeme').replace(/ (bekliyor|kaldı|gecikti|sonra)$/, '').replace(/^(.*) aştı$/, '+$1');
    let foot: CardProps['foot'] = 'plain', footText = '', tight = false, clock = false;
    if (st === 'done' || st === 'no') {
        foot = 'done';
        footText = text;
    } else if (far) {
        footText = (look.by === 'staff' && where ? [where, toHM(it.start)] : [span, toHM(it.start)]).find((t) => p500(t) <= footW) ?? '';
    } else if (st === 'next' && !alert) {
        footText = fitWords([text, less, ''], footW, p500);
    } else {
        const pill = ruler(12, 650);
        const icon = st === 'wait' && footW >= 66 ? 14 : 0;
        const fit = [text, less, less.replace(/ dk$/, '')].flatMap((t) => [[t, 0], [t, 1]] as const)
            .find(([t, narrow]) => pill(t) + (narrow ? 9 : 13) + icon <= footW);
        foot = fit ? 'pill' : 'none';
        footText = fit?.[0] ?? '';
        tight = fit?.[1] === 1;
        clock = Boolean(fit) && icon > 0;
    }
    const act = actionOf(st, look.cashOn);
    const go = !act ? 'none' : start ? 'start' : st !== 'wait' && w >= 44 ? 'hover' : 'none';
    return {
        ...base, thin: false, name: look.privacy ? fitWords([name, name.split(' ')[0]], w - (rights ? 25 : 0), ruler(size, 700)) : fitName(name, w - (rights ? 25 : 0), ruler(size, 700)),
        line, foot, footText, tight, clock,
        ok: !said ? 'none' : okFoot ? 'foot' : p500(line) + 15 <= w ? 'line' : 'none',
        left: rights ? rights.left : -1, ratio: rights?.ratio ?? 0,
        go, goText: act ? (go === 'start' ? act.long : act.short) : '',
    };
}

// ── Yüzen pencere: basılan yerden çıkar, ekranın içinde kalır ────────────────

interface MenuItem { label: string; note?: string; disabled?: boolean; current?: boolean; run: () => void }
interface Menu { at: Rect; title?: string; text?: string; items: (MenuItem | null)[] }

function Pop({ at, className, focus, children, ...rest }: { at: Rect; className: string; focus?: boolean; children: ReactNode; role?: string; 'aria-label'?: string }) {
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
        if (focus) {
            const back = document.activeElement as HTMLElement | null;
            el.querySelector<HTMLElement>('button:not([disabled])')?.focus({ preventScroll: true });
            return () => {
                if (!el.contains(document.activeElement)) return;
                (back?.isConnected && host.contains(back) ? back : host).focus({ preventScroll: true });
            };
        }
    }, [at, focus]);
    useLayoutEffect(() => {
        if (ref.current) spring(ref.current, [{ transform: 'scale(.55)', opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }], 420);
    }, []);
    return <div ref={ref} className={cn('oc-pop', className)} {...rest}>{children}</div>;
}

// ── Bölüm ────────────────────────────────────────────────────────────────────

interface Drag { id: string; el: HTMLElement; x: number; y: number; dx: number; dy: number; grab: number; touch: boolean; pointer: number; timer: number; on: boolean; move?: Move }
interface Job { id: string; before: Reservation; written: Reservation; patch: Patch; stop?: () => void }

export function OperasyonCizelgesi(p: Props) {
    const { list, now, date, staff, units, awayOf, hours, plans, customerOf, resWord, cashOn, selectedId, onSelect, privacy } = p;
    const [by, setBy] = useState<'staff' | 'unit'>('staff');
    const [full, setFull] = useState(false);
    const [size, setSize] = useState({ w: 0, h: 0, bar: 0, root: 0 });
    const [fonts, setFonts] = useState(0);
    const [query, setQuery] = useState('');
    const [found, setFound] = useState<Rect | null>(null);
    const [menu, setMenu] = useState<Menu | null>(null);
    const [toast, setToast] = useState<{ text: string; undo: boolean; bottom: number; n: number } | null>(null);
    const [pending, setPending] = useState<Record<string, Patch>>({});
    const [hover, setHover] = useState<{ lane: string; start: number; end: number } | null>(null);
    const [drop, setDrop] = useState<{ box: Rect; text: string; bad: boolean; hx: number; hy: number } | null>(null);
    const [dock, setDock] = useState<{ id: string | null; dir: number }>({ id: null, dir: 1 });

    const root = useRef<HTMLElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLDivElement>(null);
    const dockEl = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const hint = useRef<HTMLDivElement>(null);
    const thumb = useRef<HTMLElement>(null);
    const drag = useRef<Drag | null>(null);
    const dropped = useRef(false);   // bırakınca gelen tık seçim sayılmasın
    const menuHeld = useRef(false);
    const jobs = useRef<Job[]>([]);
    const busy = useRef(new Set<string>());
    const toastTimer = useRef(0);
    const fromRect = useRef<DOMRect | null>(null);

    // ── Gün ──────────────────────────────────────────────────────────────────
    const nowMin = minOf(now);
    const open = toMin(hours?.start || '09:00'), close = toMin(hours?.end || '19:00');
    // Basılan işlem kaydı beklemeden çizilir; kayıt reddedilirse kart eski yerine döner
    const items = useMemo(() => list
        .map((r) => opsItem(pending[r.id] ? { ...r, ...pending[r.id] } : r, now))
        .filter((i) => i.r.status !== 'cancelled'), [list, pending, now]);
    const segs = useMemo(() => daySegments(open, close, items, nowMin), [open, close, items, nowMin]);
    const day = useMemo<OpsDay>(() => ({
        date, now: nowMin, from: segs[0].from, to: segs[segs.length - 1].to, items, staff, units, awayOf,
    }), [date, nowMin, segs, items, staff, units, awayOf]);
    const queue = useMemo(() => queueOf(items, nowMin, cashOn), [items, nowMin, cashOn]);
    const unitName = useCallback((id?: string) => units.find((u) => u.id === id)?.name ?? '', [units]);
    const show = useCallback((name: string) => (privacy ? hiddenName(name) : shortName(name)), [privacy]);

    // ── Ölçü ─────────────────────────────────────────────────────────────────
    const ax = size.w < 760 ? 104 : 132;
    const axis = useMemo(() => axisOf(segs, Math.max(0, size.w - ax - 8)), [segs, size.w, ax]);
    const hourPx = axis.perMin * 60;
    const lanes = useMemo(() => {
        const keyOf = (i: OpsItem) => (by === 'unit' ? i.r.resourceId : i.r.staffId) || NONE;
        const rows: { id: string; name: string; known: boolean }[] = (by === 'unit' ? units : staff).map((l) => ({ id: l.id, name: l.name, known: true }));
        // Atanmamış ve artık çalışmayan uzmandaki seans da görünür, plandan düşmez
        for (const i of [...items].sort((a, b) => Number(keyOf(a) === NONE) - Number(keyOf(b) === NONE))) {
            const id = keyOf(i);
            if (rows.some((l) => l.id === id)) continue;
            const old = by === 'unit' ? i.r.resourceName || 'Eski ünite' : i.r.staffName || 'Eski uzman';
            rows.push({ id, name: id === NONE ? 'Atanmamış' : old, known: false });
        }
        const placed = rows.map((l) => {
            const mine = items.filter((i) => keyOf(i) === l.id).sort((a, b) => a.start - b.start);
            return { ...l, mine, ...stackRows(mine), away: by === 'staff' && l.known ? awayOf(l.id) : null };
        });
        const total = placed.reduce((n, l) => n + l.rows, 0);
        const rowH = full && size.h ? Math.max(72, Math.min(LANE, (size.h - HEAD - 1) / total)) : LANE;
        const tops = placed.map((_, i) => placed.slice(0, i).reduce((n, l) => n + l.rows, 0) * rowH);
        return { rowH, height: total * rowH, all: placed.map((l, i) => ({ ...l, y: tops[i], h: l.rows * rowH })) };
    }, [by, units, staff, items, awayOf, full, size.h]);
    const canvasW = ax + axis.width + 8;
    const canvasH = Math.max(full ? size.h - 1 : 0, HEAD + lanes.height);
    const padY = Math.max(5, Math.floor((lanes.rowH - 2 * PAD - 50) / 2));
    const boxAt = useCallback((lane: { y: number }, row: number, start: number, end: number): Rect => ({
        x: ax + axis.x(start) + 1, y: HEAD + lane.y + PAD + row * lanes.rowH, w: Math.max(4, axis.x(end) - axis.x(start) - 2), h: lanes.rowH - 2 * PAD,
    }), [ax, axis, lanes.rowH]);

    const needle = query.trim().toLocaleLowerCase('tr');
    const cards = useMemo(() => {
        void fonts;   // yazı tipi inince ölçü değişir
        if (!size.w) return [];
        return lanes.all.flatMap((lane) => lane.mine.map((it) => faceOf(it, boxAt(lane, lane.row.get(it.id) ?? 0, it.start, it.end), day, {
            by, hourPx, padY, privacy, cashOn, unitName, plan: planOfSession(plans, it.r),
        })));
    }, [lanes, boxAt, day, by, hourPx, padY, privacy, cashOn, unitName, plans, size.w, fonts]);

    const selected = items.find((i) => i.id === selectedId) ?? null;
    const current = selected ?? queue.find((i) => i.id === dock.id) ?? queue[0] ?? null;

    // Olay işleyenler ve bekleyen kayıtlar hep en güncel veriyi görsün
    const live = useRef({ p, day, lanes, axis, ax, items, queue, current, boxAt, selectedId, by });
    useLayoutEffect(() => { live.current = { p, day, lanes, axis, ax, items, queue, current, boxAt, selectedId, by }; });
    const find = (id?: string | null) => live.current.items.find((i) => i.id === id);
    const cardEl = (id: string) => canvas.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;

    // ── Haber balonu: altta belirir, 6 saniye durur ──────────────────────────
    const say = (text: string, undo = false, ms = 6000) => {
        const box = root.current?.getBoundingClientRect();
        // Bölümün altı ekranın dışındaysa balon ekranın altına gelir
        const below = box ? Math.max(0, box.bottom - window.innerHeight) : 0;
        const bottom = below + (dockEl.current?.offsetHeight ?? 88) + 28;
        setToast((t) => ({ text, undo, bottom, n: (t?.n ?? 0) + 1 }));
        window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => {
            const el = root.current?.querySelector('.oc-toast');
            const fade = el && spring(el, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(18px)' }], 250, '--ys');
            if (fade) fade.onfinish = () => setToast(null);
            else setToast(null);
        }, ms);
    };
    useEffect(() => () => window.clearTimeout(toastTimer.current), []);

    // ── Kayıt ve geri alma ───────────────────────────────────────────────────
    const save = async (id: string, patch: Patch): Promise<Reservation | null> => {
        busy.current.add(id);
        setPending((all) => ({ ...all, [id]: patch }));
        const saved = await live.current.p.onUpdate(id, patch);
        busy.current.delete(id);
        setPending((all) => { const rest = { ...all }; delete rest[id]; return rest; });
        return saved;
    };
    const run = async (it: OpsItem, patch: Patch, text: string, ms?: number): Promise<Job | null> => {
        if (busy.current.has(it.id)) return null;
        const before = live.current.p.rowOf(it.id) ?? it.r;
        const saved = await save(it.id, patch);
        if (!saved) return null;   // Sebebini kayıt yolu söylüyor
        const job: Job = { id: it.id, before, written: saved, patch };
        jobs.current = [...jobs.current.slice(-19), job];
        say(text, true, ms);
        return job;
    };
    const undo = async () => {
        const job = jobs.current[jobs.current.length - 1];
        if (!job) return say('Geri alınacak işlem yok');
        if (busy.current.has(job.id)) return;
        jobs.current = jobs.current.slice(0, -1);
        const row = live.current.p.rowOf(job.id);
        const name = show(job.before.customerName);
        if (!row || changedSince(job.written, row, job.patch)) return say(`${name} bu arada değişti, geri alınmadı`);
        job.stop?.();
        const saved = await save(job.id, inversePatch(job.before, job.patch));
        if (!saved) return;
        if (job.patch.status === 'completed') live.current.p.onCompleted();
        say(`Geri alındı: ${name}`);
    };

    const openMenu = (from: Element | Rect, m: Omit<Menu, 'at'>) => {
        const box = root.current?.getBoundingClientRect();
        if (!box) return;
        const a = from instanceof Element ? from.getBoundingClientRect() : null;
        setHover(null);
        setMenu({ ...m, at: a ? { x: a.left - box.left, y: a.top - box.top, w: a.width, h: a.height } : from as Rect });
    };

    // ── İşlemler ─────────────────────────────────────────────────────────────
    const take = (it: OpsItem, unitId?: string) => {
        const unit = unitName(unitId ?? it.r.resourceId), name = show(it.r.customerName);
        void run(it, { ...advancePatch('active'), ...(unitId && unitId !== it.r.resourceId ? { resourceId: unitId } : {}) },
            unit ? `${name}, ${unit} içinde işlemde` : `${name} işleme alındı`);
    };
    const pickUnit = (it: OpsItem, from: Element, taking: boolean) => openMenu(from, {
        title: taking ? `${unitName(it.r.resourceId)} dolu, nereye alalım?` : 'Ünite',
        items: unitChoices(day, it, taking).map((c) => ({
            label: c.name, note: c.note, disabled: c.disabled, current: c.current,
            run: () => (taking ? take(it, c.id) : c.current ? undefined : void run(it, { resourceId: c.id }, `${show(it.r.customerName)}: ${c.name}`)),
        })),
    });
    const pickStaff = (it: OpsItem, from: Element) => openMenu(from, {
        title: 'Uzman',
        items: staffChoices(day, it).map((c) => ({
            label: c.name, note: c.note, disabled: c.disabled, current: c.current,
            run: () => (c.current ? undefined : void run(it, { staffId: c.id }, `${show(it.r.customerName)} artık ${c.name} ile`)),
        })),
    });
    /** Sırası gelen iş: Geldi → Kabine al → Bitir → Kasa */
    const advance = (id: string, from: Element) => {
        const it = find(id);
        if (!it || busy.current.has(id)) return;
        const name = show(it.r.customerName);
        if (it.st === 'next' || it.st === 'no') {
            // Geç gelende "Gelmedi" damgası da kalkar (098)
            void run(it, { ...advancePatch('arrived'), ...(it.r.noShowAt ? { noShowAt: null } : {}) }, `${name} geldi`);
        } else if (it.st === 'wait') {
            if (unitBusy(day, it.r.resourceId, id)) pickUnit(it, from, true);
            else take(it);
        } else if (it.st === 'act') {
            void run(it, advancePatch('completed'), it.r.isPaid ? `${name} tamamlandı` : cashOn ? `${name} kasaya geçti` : `${name} işlemi bitti`)
                .then((job) => { if (job) live.current.p.onCompleted(); });
        } else if (it.st === 'till' && cashOn) p.onCash(it.r);
    };
    const move = (it: OpsItem, to: Move) => {
        if (!to.ok) return to.reason ? say(to.reason) : undefined;
        const newStaff = (to.staffId ?? '') !== (it.r.staffId ?? ''), newUnit = (to.resourceId ?? '') !== (it.r.resourceId ?? '');
        const patch: Patch = {
            ...(to.start !== it.start ? { startTime: toHM(to.start), endTime: toHM(to.start + it.end - it.start) } : {}),
            ...(newStaff ? { staffId: to.staffId } : {}), ...(newUnit ? { resourceId: to.resourceId } : {}),
        };
        void run(it, patch, [`${show(it.r.customerName)} ${toHM(to.start)}`, newStaff && staff.find((s) => s.id === to.staffId)?.name, newUnit && unitName(to.resourceId)].filter(Boolean).join(', '));
    };
    const cancel = async (it: OpsItem) => {
        const send = p.cancelNotice(it.r);
        onSelect(null);
        const job = await run(it, { status: 'cancelled' }, `${show(it.r.customerName)} iptal edildi${send ? ', müşteriye haber gidecek' : ''}`, CANCEL_UNDO_MS);
        if (!job || !send) return;
        // Haber geri alma süresi dolunca gider; giden haber geri alınamaz, kayıt da düşer
        const timer = window.setTimeout(() => { jobs.current = jobs.current.filter((j) => j !== job); send(); }, CANCEL_UNDO_MS);
        job.stop = () => window.clearTimeout(timer);
    };
    const more = (it: OpsItem, from: Element | Rect) => {
        const act = it.st === 'no' ? { long: 'Geldi' } : actionOf(it.st, cashOn);
        const el = from instanceof Element ? from : cardEl(it.id);
        const later = it.st === 'next' ? planMove(day, it, { start: it.start + 15, staffId: it.r.staffId, resourceId: it.r.resourceId }, 'staff') : null;
        openMenu(from, {
            items: [
                ...(act && el ? [{ label: act.long, note: 'Enter', run: () => advance(it.id, el) }] : []),
                ...(it.r.customerId ? [{ label: 'Müşteri kartı', run: () => p.onCustomer(it.r.customerId) }] : []),
                ...(later ? [{ label: '15 dk ileri al', note: later.ok ? toHM(later.start) : later.reason, disabled: !later.ok, run: () => move(it, later) }] : []),
                ...(it.st === 'next' || it.st === 'wait' ? [null] : []),
                ...(it.st === 'next' ? [{ label: 'Gelmedi', run: () => void run(it, { noShowAt: new Date().toISOString() }, `${show(it.r.customerName)} gelmedi`) }] : []),
                ...(it.st === 'next' || it.st === 'wait' ? [{ label: 'Randevuyu iptal et', run: () => void cancel(it) }] : []),
            ],
        });
    };
    const addNew = () => {
        const slot = hours?.isOff ? null : firstOpening(day, open, close);
        onSelect(null);
        p.onNew({ date, ...(slot ? { slot: toHM(slot.start), staffId: slot.staffId } : {}) });
    };

    // ── Seçim ────────────────────────────────────────────────────────────────
    const pick = (id: string | null) => {
        if (id) {
            const at = (x?: string | null) => queue.findIndex((i) => i.id === x);
            setDock({ id, dir: at(id) >= 0 && at(id) < at(current?.id) ? -1 : 1 });
        }
        onSelect(id);
    };
    const closeFind = () => { setQuery(''); setFound(null); };
    const step = useCallback((dir: number, wrap: boolean): boolean => {
        const { queue: q, current: c, p: props } = live.current;
        const i = q.findIndex((x) => x.id === c?.id);
        const to = i < 0 ? (dir > 0 ? 0 : q.length - 1) : i + dir;
        if (q.length < 2 || (!wrap && (to < 0 || to >= q.length))) return false;
        const next = q[(to + q.length) % q.length];
        setMenu(null);
        setDock({ id: next.id, dir });
        props.onSelect(next.id);
        return true;
    }, []);
    // Yukarıdaki halkadan ya da çubuktan seçilen kart da ekrana gelir
    useEffect(() => {
        if (!selectedId) return;
        canvas.current?.querySelector(`[data-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
    }, [selectedId]);

    // Durumu değişen kart parlar: kendi basışımız da, telefondan gelen de
    const seen = useRef(new Map<string, OpsState>());
    useEffect(() => {
        const next = new Map(items.map((i) => [i.id, i.st]));
        if (seen.current.size) {
            for (const [id, st] of next) {
                if (seen.current.get(id) === st || st === 'no') continue;
                const el = canvas.current?.querySelector(`[data-id="${CSS.escape(id)}"]`);
                if (el) spring(el, [{ outline: '3px solid rgba(255,90,31,.95)', outlineOffset: '0px' }, { outline: '3px solid rgba(255,90,31,0)', outlineOffset: '9px' }], 900, '--ys');
            }
        }
        seen.current = next;
    }, [items]);

    // ── Yerleşim ölçümü ──────────────────────────────────────────────────────
    useEffect(() => {
        const box = scroll.current, host = root.current;
        if (!box || !host) return;
        let frame = 0, first = true;
        const ro = new ResizeObserver(() => {
            // Boyut değişirken kartlar yayla koşmasın, yerinde dursun
            canvas.current?.removeAttribute('data-ready');
            setSize({ w: box.clientWidth, h: box.clientHeight, bar: box.offsetHeight - box.clientHeight, root: host.clientWidth });
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                if (first) {
                    first = false;
                    const { axis: a, ax: left, day: d } = live.current;
                    box.scrollLeft = Math.max(0, a.x(d.now) - (box.clientWidth - left) * 0.45);
                }
                frame = requestAnimationFrame(() => canvas.current?.setAttribute('data-ready', ''));
            });
        });
        ro.observe(box);
        ro.observe(host);
        let on = true;
        void document.fonts?.ready.then(() => { if (on) { widths.clear(); setFonts((n) => n + 1); } });
        return () => { on = false; ro.disconnect(); cancelAnimationFrame(frame); };
    }, []);
    useLayoutEffect(() => {
        const el = thumb.current, on = el?.parentElement?.querySelector<HTMLElement>('[aria-checked="true"]');
        if (!el || !on) return;
        el.style.width = `${on.offsetWidth}px`;
        el.style.transform = `translateX(${on.offsetLeft}px)`;
    }, [by, size.root, fonts]);

    // ── Tam ekran: bölüm bulunduğu yerden büyür ──────────────────────────────
    const toggleFull = () => {
        fromRect.current = root.current?.getBoundingClientRect() ?? null;
        setMenu(null);
        setFound(null);
        setFull((v) => !v);
        root.current?.focus({ preventScroll: true });
    };
    useLayoutEffect(() => {
        const el = root.current, a = fromRect.current;
        if (!el || !a) return;
        if (!full) { spring(el, [{ opacity: 0.4 }, { opacity: 1 }], 420, '--ys'); return; }
        const b = el.getBoundingClientRect();
        const inset = [a.top, b.width - a.right, b.height - a.bottom, a.left].map((n) => `${Math.max(0, n)}px`).join(' ');
        spring(el, [{ clipPath: `inset(${inset} round 22px)` }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], 500, '--ys');
    }, [full]);

    // ── Sürükleme: kart parmağı birebir izler, bırakınca yayla oturur ────────
    const pointAt = (x: number, y: number) => {
        const box = canvas.current!.getBoundingClientRect();
        const { lanes: ls, axis: a, ax: left } = live.current;
        const cx = x - box.left, cy = y - box.top;
        return { x: cx, y: cy, min: a.at(cx - left), lane: ls.all.findIndex((l) => cy - HEAD >= l.y && cy - HEAD < l.y + l.h) };
    };
    const playDrag = (x: number, y: number) => {
        const d = drag.current, it = d && find(d.id);
        if (!d?.on || !it) return;
        d.x = x;
        d.y = y;
        const { day: dd, lanes: ls, boxAt: at, by: mode } = live.current;
        const pt = pointAt(x, y), len = it.end - it.start;
        const raw = pt.min - d.grab;
        const start = Math.abs(raw - it.start) < 8 ? it.start : Math.max(dd.from, Math.min(dd.to - len, Math.round(raw / 15) * 15));
        const lane = ls.all[pt.lane >= 0 ? pt.lane : pt.y < HEAD ? 0 : ls.all.length - 1];
        const mine = ((mode === 'unit' ? it.r.resourceId : it.r.staffId) || NONE) === lane.id;
        const move: Move = !lane.known && !mine
            ? { ok: false, reason: mode === 'unit' ? 'Bir ünite seç' : 'Bir uzman seç' }
            : planMove(dd, it, {
                start, staffId: mode === 'staff' && !mine ? lane.id : it.r.staffId, resourceId: mode === 'unit' && !mine ? lane.id : it.r.resourceId,
            }, mode);
        d.move = move;
        const bad = !move.ok && move.reason !== '';
        const hx = Math.min(pt.x - d.dx, ax + axis.width - 122), hy = Math.max(0, pt.y - d.dy - 30);
        d.el.dataset.drag = bad ? 'bad' : '';
        d.el.style.transform = `translate(${pt.x - d.dx}px, ${pt.y - d.dy}px)`;
        if (hint.current) hint.current.style.transform = `translate(${hx}px, ${hy}px)`;
        const text = bad ? move.reason : `${toHM(start)} – ${toHM(start + len)}`;
        const box = at(lane, 0, start, start + len);
        setDrop((o) => (o && o.text === text && o.box.x === box.x && o.box.y === box.y ? o : { box, text, bad, hx, hy }));
    };
    const beginDrag = () => {
        const d = drag.current;
        if (!d || d.on) return;
        d.on = true;
        setMenu(null);
        setHover(null);
        d.el.dataset.drag = '';
        try { d.el.setPointerCapture(d.pointer); } catch { /* parmak kalkmış */ }
        playDrag(d.x, d.y);
    };
    const endDrag = (drop: boolean) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        window.clearTimeout(d.timer);
        if (!d.on) return;
        dropped.current = true;
        window.setTimeout(() => { dropped.current = false; }, 80);
        const it = find(d.id), { lanes: ls, boxAt: at } = live.current;
        const lane = ls.all.find((l) => l.row.has(d.id));
        delete d.el.dataset.drag;
        d.el.dataset.settle = '';
        window.setTimeout(() => { delete d.el.dataset.settle; }, 640);
        if (it && lane) d.el.style.transform = place(at(lane, lane.row.get(d.id) ?? 0, it.start, it.end));
        setDrop(null);
        if (!drop || !it || !d.move) return;
        if (d.move.ok) move(it, d.move);
        else if (d.move.reason) say(`${d.move.reason}, yerine döndü`);
    };
    const onPointerDown = (e: PointerEvent) => {
        const el = (e.target as Element).closest<HTMLElement>('.oc-card');
        if (e.button || !el?.dataset.id || (e.target as Element).closest('.oc-go')) return;
        const it = find(el.dataset.id);
        if (!it || (it.st !== 'next' && it.st !== 'wait') || busy.current.has(it.id)) return;
        const box = el.getBoundingClientRect(), touch = e.pointerType === 'touch';
        drag.current = {
            id: it.id, el, x: e.clientX, y: e.clientY, dx: e.clientX - box.left, dy: e.clientY - box.top, grab: pointAt(e.clientX, e.clientY).min - it.start,
            touch, pointer: e.pointerId, on: false, timer: touch ? window.setTimeout(beginDrag, 320) : 0,
        };
    };
    const onPointerMove = (e: PointerEvent) => {
        const d = drag.current;
        if (d?.on) return playDrag(e.clientX, e.clientY);
        if (d) {
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 5) return;
            if (d.touch) return endDrag(false);   // parmak kaydırıyor, taşımıyor
            return beginDrag();
        }
        if (e.pointerType === 'touch' || menu) return;
        const pt = pointAt(e.clientX, e.clientY), lane = lanes.all[pt.lane];
        const free = (e.target as Element).closest('.oc-card, .oc-hours, .oc-names') || pt.x < ax || !lane ? null : slotAt(day, { id: lane.id, by }, pt.min);
        const next = free && typeof free === 'object' ? { lane: lane.id, ...free } : null;
        setHover((h) => (h?.lane === next?.lane && h?.start === next?.start && h?.end === next?.end ? h : next));
    };
    useEffect(() => {
        const box = scroll.current;
        if (!box) return;
        const hold = (e: TouchEvent) => { if (drag.current?.on) e.preventDefault(); };
        box.addEventListener('touchmove', hold, { passive: false });
        return () => box.removeEventListener('touchmove', hold);
    }, []);

    // ── Basma ────────────────────────────────────────────────────────────────
    const onCanvasClick = (e: MouseEvent) => {
        if (dropped.current) return;
        const target = e.target as Element;
        const id = target.closest<HTMLElement>('.oc-card')?.dataset.id;
        const go = target.closest('.oc-go');
        if (id && go) { closeFind(); return advance(id, go); }
        if (id) { closeFind(); return pick(selectedId === id ? null : id); }
        if (menuHeld.current || target.closest('.oc-hours, .oc-names')) return;
        const pt = pointAt(e.clientX, e.clientY), lane = lanes.all[pt.lane];
        if (!lane || pt.x < ax || pt.min < axis.from || pt.min >= axis.to) return;
        // Seçim açıkken dokunuş önce onu kapatır; farede "+ 15:00" ipucu görünüyorsa ona basılmıştır
        if (selectedId && !hover) return onSelect(null);
        const slot = slotAt(day, { id: lane.id, by }, pt.min);
        if (slot === 'past') return say('Geçmiş saate randevu verilmez');
        if (slot === 'closed') return say(`${lane.name} ${lane.away ?? 'o saatte çalışmıyor'}`);
        if (slot === 'busy') return say('Bu boşluk 15 dakikadan kısa');
        setHover(null);
        onSelect(null);
        p.onNew({ date, slot: toHM(slot.start), ...(lane.id === NONE || !lane.known ? {} : by === 'unit' ? { resourceId: lane.id } : { staffId: lane.id }) });
    };
    const onContext = (e: MouseEvent) => {
        const it = find((e.target as Element).closest<HTMLElement>('.oc-card')?.dataset.id);
        const box = root.current?.getBoundingClientRect();
        if (!it || !box) return;
        e.preventDefault();
        if (drag.current?.touch) return;   // dokunmada uzun basış taşımaktır
        more(it, { x: e.clientX - box.left, y: e.clientY - box.top, w: 1, h: 1 });
    };
    // Dışarı basınca menü ve arama kapanır
    useEffect(() => {
        const outside = (e: globalThis.PointerEvent) => {
            const target = e.target as Element;
            const inMenu = Boolean(target.closest?.('.oc-menu'));
            menuHeld.current = !inMenu && Boolean(root.current?.querySelector('.oc-menu'));
            if (!inMenu) setMenu(null);
            if (!target.closest?.('.oc-found, .oc-find, .oc-canvas')) { setQuery(''); setFound(null); }
        };
        document.addEventListener('pointerdown', outside, true);
        return () => document.removeEventListener('pointerdown', outside, true);
    }, []);

    // Tekerlek çubukta işi gezer; uçlarda ve sayfa zaten kayarken sayfanındır
    useEffect(() => {
        const el = dockEl.current;
        if (!el) return;
        let sum = 0, last = 0, page = 0;
        const elsewhere = (e: WheelEvent) => { if (!el.contains(e.target as Node)) page = performance.now(); };
        const wheel = (e: WheelEvent) => {
            const t = performance.now();
            if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            if (t - page < 250) { page = t; return; }
            const { queue: q, current: c } = live.current;
            const i = q.findIndex((x) => x.id === c?.id), end = q.length < 2 || (e.deltaY > 0 ? i >= q.length - 1 : i === 0);
            if (end && t - last > 350) return;
            e.preventDefault();
            if (end) { last = t; return; }
            if (t - last < 230) return;
            sum += e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY;
            if (Math.abs(sum) < 24) return;
            step(sum > 0 ? 1 : -1, false);
            sum = 0;
            last = t;
        };
        window.addEventListener('wheel', elsewhere, { passive: true, capture: true });
        el.addEventListener('wheel', wheel, { passive: false });
        return () => { window.removeEventListener('wheel', elsewhere, { capture: true }); el.removeEventListener('wheel', wheel); };
    }, [step]);

    // ── Klavye ───────────────────────────────────────────────────────────────
    const roam = (dx: number, dy: number) => {
        const from = find(selectedId ?? (document.activeElement as HTMLElement | null)?.dataset.id);
        const go = (it?: OpsItem) => { if (it) { pick(it.id); cardEl(it.id)?.focus({ preventScroll: true }); } };
        if (!from) return go(queue[0] ?? items[0]);
        const at = lanes.all.findIndex((l) => l.row.has(from.id));
        if (dx) return go(lanes.all[at].mine[lanes.all[at].mine.findIndex((i) => i.id === from.id) + dx]);
        for (let i = at + dy; i >= 0 && i < lanes.all.length; i += dy) {
            const near = [...lanes.all[i].mine].sort((a, b) => Math.abs(a.start - from.start) - Math.abs(b.start - from.start))[0];
            if (near) return go(near);
        }
    };
    const onKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement, typing = target.matches('input');
        if (e.key === 'Escape') {
            if (drag.current?.on) endDrag(false);
            else if (menu) setMenu(null);
            else if (query) { closeFind(); root.current?.focus({ preventScroll: true }); }
            else if (selectedId) onSelect(null);
            else if (full) toggleFull();
            else return;
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); void undo(); return; }
        if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
        if (menu) {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const all = [...(root.current?.querySelectorAll<HTMLElement>('.oc-menu button:not([disabled])') ?? [])];
            all[(all.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
            return;
        }
        const card = target.classList.contains('oc-card') ? target.dataset.id : target === root.current ? selectedId : null;
        if ((e.key === 'Enter' || e.key === ' ') && card) {
            e.preventDefault();
            const el = cardEl(card);
            if (e.key === ' ') pick(selectedId === card ? null : card);
            else if (el) advance(card, el);
            return;
        }
        const arrow = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>)[e.key];
        if (arrow && !target.closest('.oc-pop, .oc-seg, .oc-dock')) { e.preventDefault(); roam(...arrow); return; }
        const key = e.key.toLocaleLowerCase('tr');
        if (key === 'n') { e.preventDefault(); addNew(); }
        else if (key === 'f') { e.preventDefault(); toggleFull(); }
        else if (key === '/') { e.preventDefault(); input.current?.focus(); }
    };

    // ── Arama ────────────────────────────────────────────────────────────────
    const matches = needle ? items.filter((i) => i.r.customerName.toLocaleLowerCase('tr').includes(needle)) : [];
    const lit = needle ? new Set(matches.map((i) => i.id)) : null;
    const hits = [...matches].sort((a, b) => a.start - b.start).slice(0, 5);
    const onFind = (value: string) => {
        setQuery(value);
        const box = root.current?.getBoundingClientRect(), a = input.current?.getBoundingClientRect();
        if (box && a) setFound((f) => f ?? { x: a.left - box.left, y: a.top - box.top, w: a.width, h: a.height });
    };

    const count = (st: OpsState) => items.filter((i) => i.st === st).length;
    const summary = [`${items.length} ${resWord}`, ...([['done', 'bitti'], ['wait', 'bekliyor'], ['till', 'ödeme bekliyor']] as const)
        .flatMap(([st, word]) => (count(st) ? [`${count(st)} ${word}`] : []))].join(' · ');
    const nowX = axis.x(nowMin), nowIn = nowMin >= axis.from && nowMin <= axis.to;
    const p12 = ruler(12, 500), noteW = ax - 22;
    const hoverLane = hover && lanes.all.find((l) => l.id === hover.lane);

    return (
        <section ref={root} tabIndex={-1} aria-label="Operasyon kontrolü" onKeyDown={onKeyDown}
            className={cn('oc', full && 'full', selected && 'picked', size.root > 0 && size.root < 980 && 'tightTop', size.root > 0 && size.root < 560 && 'tiny')}
            style={{ '--ax': `${ax}px`, '--fs': `${hourPx >= 112 ? 14 : 13}px`, '--py': `${padY}px` } as CSSProperties}>
            <header className="oc-top">
                <div className="oc-ttl">
                    <h2>Operasyon kontrolü</h2>
                    <p>{items.length ? summary : 'Bugün randevu yok'}</p>
                </div>
                <div className="oc-find">
                    <Search size={17} strokeWidth={2} />
                    <input ref={input} type="search" value={query} placeholder="Müşteri ara" aria-label="Müşteri ara" autoComplete="off"
                        onChange={(e) => onFind(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { e.stopPropagation(); closeFind(); pick(hits[0].id); cardEl(hits[0].id)?.focus({ preventScroll: true }); } }} />
                </div>
                <div className="oc-seg" role="radiogroup" aria-label="Satırlar">
                    <i ref={thumb} />
                    <button type="button" role="radio" aria-checked={by === 'staff'} onClick={() => { setBy('staff'); setHover(null); }}>Uzmanlar</button>
                    <button type="button" role="radio" aria-checked={by === 'unit'} onClick={() => { setBy('unit'); setHover(null); }}>Üniteler</button>
                </div>
                <button type="button" className="oc-round" aria-pressed={privacy} aria-label="İsimleri gizle" title={privacy ? 'İsimleri göster' : 'İsimleri gizle'}
                    onClick={() => { closeFind(); setToast(null); p.onPrivacy(!privacy); }}>
                    {privacy ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
                <button type="button" className="oc-round" aria-label={full ? 'Panele dön' : 'Tam ekran'} title={full ? 'Panele dön (Esc)' : 'Tam ekran (F)'} onClick={toggleFull}>
                    {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
                </button>
                <button type="button" className="oc-btn main new" aria-label="Yeni randevu" title="Yeni randevu (N)" onClick={addNew}><Plus size={17} strokeWidth={2.4} /><span>Yeni randevu</span></button>
            </header>

            {lanes.all.length === 0 && <p className="oc-empty">Önce Ayarlar'dan {by === 'unit' ? 'kabin/ünite' : 'uzman'} ekleyin, gün planı burada satırlara ayrılacak.</p>}
            <div className="oc-body" hidden={lanes.all.length === 0} style={full ? undefined : { height: HEAD + 1 + lanes.height + size.bar }}>
                <div ref={scroll} className="oc-scroll" onScroll={() => { if (drag.current?.on) playDrag(drag.current.x, drag.current.y); else if (drag.current) endDrag(false); }}>
                    <div ref={canvas} className="oc-canvas" style={{ width: canvasW, height: canvasH }}
                        onClick={onCanvasClick} onContextMenu={onContext} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
                        onPointerUp={() => endDrag(true)} onPointerCancel={() => endDrag(false)} onPointerLeave={() => setHover(null)}>
                        <div className="oc-hours" style={{ width: canvasW }}>
                            <span className="corner" />
                            {axis.ticks.map((m, i) => (
                                <span key={m} className="h" style={{
                                    left: ax + axis.x(m), transform: `translateX(${i === axis.ticks.length - 1 ? -100 : i ? -50 : 0}%)`,
                                    opacity: nowIn && Math.abs(axis.x(m) - nowX) < 38 ? 0 : 1,
                                }}>{toHM(m)}</span>
                            ))}
                            {nowIn && <span className="oc-clock" style={{ transform: `translateX(${ax + nowX}px)` }}>{toHM(nowMin)}</span>}
                        </div>
                        <div className="oc-floor">
                            {axis.ticks.map((m) => <i key={m} style={{ left: ax + axis.x(m), top: 0, bottom: 0, width: 1 }} />)}
                            {axis.segs.filter((s) => s.kind === 'gap').map((s) => <i key={`g${s.from}`} className="fold" style={{ left: ax + s.x, width: s.w, top: 0, bottom: 0 }} />)}
                            {lanes.all.map((l) => <i key={l.id} style={{ left: 0, right: 0, top: l.y + l.h, height: 1 }} />)}
                            {lanes.all.filter((l) => l.away).map((l) => <i key={`a${l.id}`} className="hatch" style={{ left: ax, right: 0, top: l.y, height: l.h }} />)}
                            <i className="past" style={{ left: ax, top: 0, bottom: 0, width: Math.max(0, nowMin <= axis.from ? 0 : nowX) }} />
                        </div>
                        <div className="oc-names">
                            <div style={{ height: canvasH - HEAD }}>
                                {lanes.all.map((l) => {
                                    const note = by === 'unit' ? unitLaneNote(day, l.id, resWord) : staffNote(day, l.id, now, hoursOf(staff, l.id, hours, now), resWord);
                                    return (
                                        <div key={l.id} className="oc-lane" style={{ top: l.y, height: l.h }}>
                                            <b title={l.name}>{l.name}</b>
                                            <span className={cn(note.alert && 'alert')} title={note.words[0]}>{fitWords(note.words, noteW, p12)}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                        {nowIn && <i className="oc-now" style={{ transform: `translateX(${ax + nowX}px)` }} />}
                        {hover && hoverLane && !drop && (() => {
                            const b = boxAt(hoverLane, 0, hover.start, hover.end);
                            return <div className="oc-ghost" style={{ transform: place(b), width: b.w, height: b.h }}>+ {toHM(hover.start)}</div>;
                        })()}
                        {drop && <>
                            <div className="oc-ghost" style={{ transform: place(drop.box), width: drop.box.w, height: drop.box.h, opacity: drop.bad ? 0 : 1 }} />
                            <div ref={hint} className={cn('oc-hint', drop.bad && 'bad')} style={{ transform: `translate(${drop.hx}px, ${drop.hy}px)` }}>{drop.text}</div>
                        </>}
                        {cards.map((c) => (
                            <Card key={c.id} {...c} picked={c.id === selectedId} dim={lit !== null && !lit.has(c.id)} />
                        ))}
                    </div>
                </div>
            </div>

            <div ref={dockEl} className="oc-dock" role="group" aria-label="Sıradaki iş">
                {current ? <>
                    <div className="oc-step">
                        <button type="button" aria-label="Önceki iş" title="Önceki iş" onClick={() => step(-1, true)}><ChevronUp size={17} strokeWidth={2.4} /></button>
                        <button type="button" aria-label="Sonraki iş" title="Sonraki iş" onClick={() => step(1, true)}><ChevronDown size={17} strokeWidth={2.4} /></button>
                    </div>
                    <DockJob it={current} day={day} dir={dock.dir} width={size.root - 36} room={`${size.root} ${fonts}`} chosen={Boolean(selected)} privacy={privacy} show={show}
                        customer={customerOf(current.r.customerId)} plan={planOfSession(plans, current.r)} amount={p.amountOf(current.r)} unit={unitName(current.r.resourceId)}
                        resWord={resWord} cashOn={cashOn} busy={Boolean(pending[current.id])}
                        onStaff={(el) => pickStaff(current, el)} onUnit={(el) => pickUnit(current, el, false)} onMore={(el) => more(current, el)}
                        onNote={(el, text) => openMenu(el, { title: 'Not', text, items: [] })}
                        onCustomer={() => p.onCustomer(current.r.customerId)} onGo={(el) => advance(current.id, el)} />
                </> : <span className="oc-idle">Bekleyen iş yok. Boş bir saate basarak randevu ver.</span>}
            </div>

            {query && found && (
                <Pop at={found} className="oc-found">
                    {hits.map((it) => {
                        const s = statusOf(it, items, nowMin), act = actionOf(it.st, cashOn);
                        return (
                            <div key={it.id} className="row">
                                <button type="button" onClick={() => { closeFind(); pick(it.id); }}>
                                    <time>{toHM(it.start)}</time>
                                    <span className="who">
                                        <b>{privacy ? hiddenName(it.r.customerName) : it.r.customerName}</b>
                                        <span className={cn(s.alert && 'alert')}>{[it.st === 'next' && !s.alert ? it.r.service : s.text, it.r.staffName].filter(Boolean).join(' · ')}</span>
                                    </span>
                                </button>
                                {act && <button type="button" className={cn('oc-btn small', (it.st === 'wait' || s.alert) && 'main')}
                                    onClick={() => { const el = cardEl(it.id); closeFind(); if (el) advance(it.id, el); }}>{act.short}</button>}
                            </div>
                        );
                    })}
                    {hits.length === 0 && <p>Bugün bu isimde {resWord} yok</p>}
                </Pop>
            )}

            {menu && (
                <Pop key={`${menu.at.x} ${menu.at.y} ${menu.title ?? ''}`} at={menu.at} className="oc-menu" role={menu.items.length ? 'menu' : 'note'} focus>
                    {menu.title && <p>{menu.title}</p>}
                    {menu.text && <div className="oc-note">{menu.text}</div>}
                    {menu.items.map((m, i) => (m ? (
                        <button key={m.label} type="button" role="menuitem" disabled={m.disabled} onClick={() => { setMenu(null); m.run(); }}>
                            {m.label}
                            {(m.note || m.current) && <small>{m.current ? '✓ ' : ''}{m.note}</small>}
                        </button>
                    ) : <hr key={`line${i}`} />))}
                </Pop>
            )}

            {toast && <Toast key={toast.n} text={toast.text} bottom={toast.bottom} onUndo={toast.undo ? () => void undo() : undefined} />}
        </section>
    );
}

/** Uzmanın bugünkü mesaisi: kendi saati varsa o, yoksa salonunki. */
function hoursOf(staff: Staff[], id: string, salon: WorkingHours | undefined, now: Date): WorkingHours | undefined {
    const own = staff.find((s) => s.id === id)?.workingHours;
    return own?.length ? own.find((w) => w.day === now.getDay()) : salon;
}

function Toast({ text, bottom, onUndo }: { text: string; bottom: number; onUndo?: () => void }) {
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

// ── Alt çubuk: kim · işlem · uzman · ünite · durum · not · düğmeler ──────────

function DockJob({ it, day, dir, width, room, chosen, privacy, show, customer, plan, amount, unit, resWord, cashOn, busy, onStaff, onUnit, onMore, onNote, onCustomer, onGo }: {
    it: OpsItem;
    day: OpsDay;
    dir: number;
    width: number;
    /** Değişince yazılar yeniden sığdırılır */
    room: string;
    chosen: boolean;
    privacy: boolean;
    show: (name: string) => string;
    customer?: Customer;
    plan?: SessionPlan;
    amount: number;
    unit: string;
    resWord: string;
    cashOn: boolean;
    busy: boolean;
    onStaff: (el: Element) => void;
    onUnit: (el: Element) => void;
    onMore: (el: Element) => void;
    onNote: (el: Element, text: string) => void;
    onCustomer: () => void;
    onGo: (el: Element) => void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const last = useRef(it.id);
    useLayoutEffect(() => {
        if (last.current === it.id || !ref.current) return;
        last.current = it.id;
        [...ref.current.children].filter((el) => !el.matches('.oc-acts')).forEach((el, i) => {
            spring(el, [{ transform: `translateY(${dir * 30}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], 400 + i * 22);
        });
    }, [it.id, dir]);

    const { r, st } = it;
    const narrow = width < 980, wide = width >= 1300;
    const { text, alert } = statusOf(it, day.items, day.now);
    const act = st === 'no' ? { long: 'Geldi' } : actionOf(st, cashOn);
    const open = st === 'next' || st === 'wait' || st === 'act';
    const name = privacy ? hiddenName(r.customerName) : r.customerName;
    const note = privacy ? '' : [r.notes, customer?.notes].map((n) => n?.trim()).filter(Boolean).join(' · ');
    const phone = phoneText(r.customerPhone || customer?.phone);
    const visits = customer?.totalReservations ?? 0;
    const known = visits > 1 ? `${visits} ${resWord}` : customer ? `İlk ${resWord}` : '';
    const staffLine = nextNote(day, it, show), unitLine = unitNote(day, it);
    const rights = plan && rightsLeft(plan.sessionsDone, plan.sessionCount);
    const ring = plan && rightsRing(plan.sessionsDone, plan.sessionCount);
    // Uzun işlem adı sondan kelime kelime kısalır
    const services = r.service.split(' ').map((_, i, all) => all.slice(0, all.length - i).join(' ').replace(/[\s,+·&-]+$/, ''));
    const price = amount > 0 ? (privacy ? '₺•••' : fmtTL(amount)) : '';

    return (
        <div ref={ref} className={cn('oc-job', narrow && 'narrow', wide && 'wide')} aria-live="polite">
            <div className="oc-cell who">
                <small>{chosen ? 'Seçili randevu' : 'Sıradaki iş'}</small>
                <Fit as="b" room={room} title={name} words={privacy ? [name] : [name, shortName(name)]} />
                <Fit room={room} words={narrow
                    ? [...[[r.service, r.staffName, unit], [r.service, r.staffName]].map((l) => l.filter(Boolean).join(' · ')), ...services]
                    : privacy ? ['•••'] : [[phone, known].filter(Boolean).join(' · ') || 'Telefon yok', phone || known || 'Telefon yok']} />
            </div>
            {!narrow && <>
                <div className="oc-cell">
                    <small>İşlem</small>
                    <Fit as="b" room={room} title={r.service} words={services} />
                    {plan && rights && ring ? (
                        <span className="rights" title={plan.title}>
                            <LeftRing left={ring.left} ratio={ring.ratio} />
                            <Fit room={room} words={[...(wide ? [`${packageName(plan.title)}, ${rights.toLocaleLowerCase('tr')}`] : []), rights]} />
                        </span>
                    ) : <span>{[`${it.end - it.start} dk`, price].filter(Boolean).join(' · ')}</span>}
                </div>
                <div className="oc-cell">
                    <small>Uzman</small>
                    {open ? <button type="button" title="Uzmanı değiştir" onClick={(e) => onStaff(e.currentTarget)}><span>{r.staffName || 'Seç'}</span><ChevronDown size={14} strokeWidth={2.4} /></button>
                        : <b>{r.staffName || '–'}</b>}
                    <Fit room={room} className={cn(staffLine.alert && 'alert')} words={staffLine.words} />
                </div>
                <div className="oc-cell">
                    <small>Ünite</small>
                    {open && day.units.length > 0 ? <button type="button" title="Üniteyi değiştir" onClick={(e) => onUnit(e.currentTarget)}><span>{unit || 'Seç'}</span><ChevronDown size={14} strokeWidth={2.4} /></button>
                        : <b>{unit || '–'}</b>}
                    <Fit room={room} className={cn(unitLine.alert && 'alert')} words={day.units.length ? unitLine.words : ['Tanımlı değil', 'Yok']} />
                </div>
            </>}
            <div className="oc-cell">
                <small>Durum</small>
                <b className={cn(alert && 'alert')}>{text}</b>
                <Fit room={room} words={timeNote(it)} />
            </div>
            {wide && <div className="oc-cell">
                <small>Not</small>
                <p className={cn(!note && 'none')} title={note || undefined}>{note || (privacy ? '•••' : 'Not yok')}</p>
            </div>}
            <div className="oc-acts">
                {!wide && note && <button type="button" className="oc-round" aria-label="Notu oku" title={note} onClick={(e) => onNote(e.currentTarget, note)}><StickyNote size={17} /></button>}
                {r.customerId && <button type="button" className="oc-round" aria-label="Müşteri kartı" title="Müşteri kartı" onClick={onCustomer}><User size={18} /></button>}
                <button type="button" className="oc-round" aria-label="Diğer işlemler" title="Diğer işlemler" onClick={(e) => onMore(e.currentTarget)}><Ellipsis size={18} /></button>
                {act && <button type="button" className="oc-btn main" disabled={busy} onClick={(e) => onGo(e.currentTarget)}>{act.long}</button>}
            </div>
        </div>
    );
}
