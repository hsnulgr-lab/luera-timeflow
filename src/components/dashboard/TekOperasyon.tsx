import {
    memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
    type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode,
} from 'react';
import { Check, ChevronDown, ChevronRight, ChevronUp, Clock, Ellipsis, Eye, EyeOff, Link2, Maximize2, Minimize2, Plus, User } from 'lucide-react';
import { cn } from '@/utils/cn';
import { advancePatch } from '@/lib/sessionPhase';
import { packageName, rightsRing } from '@/lib/uniteHalka';
import type { Away } from '@/lib/panelGun';
import {
    changedSince, daySegments, firstOpening, fitName, hiddenName, inversePatch, minOf, opsItem, phoneText, planMove, planOfSession, shortName,
    slotAt, statusOf, toHM, toMin, unitBusy, type Move, type OpsDay, type OpsItem, type OpsState, type SessionPlan,
} from '@/lib/cizelge';
import { LIST_PAD, dayList, durText, freeSpans, isBrief, nextAfter, soloAction, soloQueue } from '@/lib/tekGun';
import { calm, fmtTL, forgetWidths, place, ruler, spring, type Rect } from '@/lib/operasyonYuz';
import type { SessionPreset } from '@/components/beauty/BeautySessionModal';
import type { Customer, Reservation, Resource, Staff, WorkingHours } from '@/types';
import { Fit, LeftRing, Pop, Toast } from './OperasyonParcalari';
import './operasyonCizelgesi.css';
import './tekOperasyon.css';

// ── Operasyon kontrolü · tek kişilik işletme ─────────────────────────────────
// Solda günün işleri sırayla, sağda seçili ya da sıradaki işin ayrıntısı ve tek
// büyük düğmesi. Kartın üstünde düğme yok: iş yalnız sağdan yapılır (kullanıcı
// kararı). Tasarım: docs/operasyon-kontrolu/tek-kisilik. Hesap src/lib/tekGun.ts
// ve cizelge.ts'te; burası çizer, dokunuşu işleme çevirir ve kaydeder.

const CANCEL_UNDO_MS = 8000;   // AdisyonModal ile aynı: iptal haberi bu süre dolunca gider

type Patch = Partial<Reservation>;
type Person = Pick<Staff, 'id' | 'name' | 'workingHours'>;
const NOBODY: Person = { id: '_ben', name: 'Siz' };   // hiç uzman eklenmemiş hesap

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
    /** Hatırlatmaya "gelemem" denmiş, yeri hâlâ boş saatler */
    freed: Reservation[];
    /** Müşterinin bugünden önceki biten seansları, yeniden eskiye */
    pastOf: (customerId: string) => Reservation[];
    /** Online randevu adresi kurulu mu */
    hasLink: boolean;
    onShare: () => void;
}

interface MenuItem { label: string; note?: string; disabled?: boolean; run: () => void }
interface Menu { at: Rect; title?: string; items: (MenuItem | null)[] }
interface Drag { id: string; el: HTMLElement; x: number; y: number; dx: number; dy: number; touch: boolean; pointer: number; timer: number; on: boolean; move?: Move; why: string }
interface Job { id: string; before: Reservation; written: Reservation; patch: Patch; stop?: () => void }

// ── Kart ─────────────────────────────────────────────────────────────────────

interface CardProps extends Rect {
    id: string;
    st: OpsState;
    alert: boolean;
    picked: boolean;
    /** Tek satır: biten, gelmeyen ya da alçak kart */
    one: boolean;
    name: string;
    line: string;
    /** Canlı işte kapsül, sakin ve biten işte düz yazı */
    pill: boolean;
    text: string;
    /** Hatırlatmaya "gelirim" dedi */
    ok: boolean;
    /** Kalan paket hakkı; paketsizde -1 */
    left: number;
    ratio: number;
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
    return (
        <div ref={ref} role="button" tabIndex={0} data-id={c.id} aria-pressed={c.picked} aria-label={c.label} title={c.label}
            className={cn('oc-card v', c.st, c.alert && 'alert', c.picked && 'picked', c.one && 'one')}
            style={{ transform: place(c), width: c.w, height: c.h }}>
            <span className="who">
                <span className="n">{c.name}</span>
                {c.line && <span className="t">{c.line}</span>}
            </span>
            <span className="end">
                {c.left >= 0 && <LeftRing left={c.left} ratio={c.ratio} />}
                {c.ok && <span className="ok" title="Hatırlatmaya “gelirim” dedi"><Check size={14} strokeWidth={2.8} /></span>}
                {c.text && (c.pill
                    ? <span className={cn('oc-pill', c.alert && 'alert')}>{c.st === 'wait' && <Clock size={12} strokeWidth={2.4} />}{c.text}</span>
                    : <span className="d">{c.st === 'done' && <Check size={12} strokeWidth={2.8} />}{c.text}</span>)}
            </span>
        </div>
    );
});

/** Solda ad ve işlem, sağda durum. Yazılar sığana kadar kısalır, hiçbiri kesilmez. */
function faceOf(it: OpsItem, box: Rect, d: OpsDay, o: { privacy: boolean; plan?: SessionPlan; big: boolean }): Omit<CardProps, 'picked'> {
    const { r, st } = it, { text, alert } = statusOf(it, d.items, d.now);
    const name = o.privacy ? hiddenName(r.customerName) : r.customerName;
    const up = o.big ? 1.5 : 0, one = isBrief(it) || box.h < 42;
    const bold = ruler(14 + up * 1.5, 700), small = ruler(12.5 + up, 500);
    const rights = !one && st !== 'till' && o.plan ? rightsRing(o.plan.sessionsDone, o.plan.sessionCount) : null;
    const quiet = st === 'next' && !alert, ok = st === 'next' && r.customerConfirm === 'yes';
    // "Planlı" bilgi taşımaz; dar kartta "Gelirim dedi" sözünü tik söyler
    const said = quiet && (text === 'Planlı' || (box.w < 330 && text === 'Gelirim dedi')) ? '' : text;

    const right = (said ? ruler(12.5 + up, 600)(said) + 22 : 0) + (rights ? 30 : 0) + (ok ? 20 : 0) + (st === 'wait' ? 14 : 0);
    const w = box.w - 26 - right, shown = fitName(name, w, bold);
    const line = one
        ? (small(r.service) <= w - bold(shown) - 8 ? r.service : '')
        : [`${r.service} · ${durText(it.end - it.start)}`, r.service].find((t) => small(t) <= w) ?? r.service;
    return {
        ...box, id: it.id, st, alert, one, name: shown, line, pill: !isBrief(it) && !quiet, text: said, ok,
        left: rights ? rights.left : -1, ratio: rights?.ratio ?? 0,
        label: [name, r.service, `${toHM(it.start)} – ${toHM(it.end)}`, text].join(' · '),
    };
}

// ── Bölüm ────────────────────────────────────────────────────────────────────

export function TekOperasyon(p: Props) {
    const { list, now, date, units, awayOf, hours, plans, resWord, cashOn, selectedId, onSelect, privacy, freed } = p;
    const me: Person = p.staff[0] ?? NOBODY;
    const [size, setSize] = useState({ w: 0, h: 0, root: 0 });
    const [full, setFull] = useState(false);
    const [fonts, setFonts] = useState(0);
    const [menu, setMenu] = useState<Menu | null>(null);
    const [toast, setToast] = useState<{ text: string; undo: boolean; bottom: number; n: number } | null>(null);
    const [pending, setPending] = useState<Record<string, Patch>>({});
    const [hover, setHover] = useState<{ start: number; end: number } | null>(null);
    const [drop, setDrop] = useState<{ box: Rect; text: string; bad: boolean; hx: number; hy: number } | null>(null);
    const [dock, setDock] = useState<{ id: string | null; dir: number }>({ id: null, dir: 1 });

    const root = useRef<HTMLElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLDivElement>(null);
    const hint = useRef<HTMLDivElement>(null);
    const drag = useRef<Drag | null>(null);
    const dropped = useRef(false);   // bırakınca gelen tık seçim sayılmasın
    const menuHeld = useRef(false);
    const touched = useRef(false);
    const jobs = useRef<Job[]>([]);
    const busy = useRef(new Set<string>());
    const toastTimer = useRef(0);
    const fromRect = useRef<DOMRect | null>(null);
    const behind = useRef<[Element, number][]>([]);

    // ── Gün: tek kişi olduğu için bütün işler onun ───────────────────────────
    const nowMin = minOf(now);
    const open = toMin(hours?.start || '09:00'), close = toMin(hours?.end || '19:00');
    // Basılan işlem kaydı beklemeden çizilir; kayıt reddedilirse kart eski yerine döner
    const items = useMemo(() => list
        .map((r) => opsItem(pending[r.id] ? { ...r, ...pending[r.id] } : r, now))
        .filter((i) => i.r.status !== 'cancelled')
        .map((i) => (i.r.staffId === me.id ? i : { ...i, r: { ...i.r, staffId: me.id } })), [list, pending, now, me.id]);
    const day = useMemo<OpsDay>(() => {
        const segs = daySegments(open, close, items, nowMin);
        return { date, now: nowMin, from: segs[0].from, to: segs[segs.length - 1].to, items, staff: [me], units, awayOf };
    }, [date, open, close, nowMin, items, me, units, awayOf]);
    const gaps = useMemo(() => (hours?.isOff || awayOf(me.id) ? [] : freeSpans(items, nowMin, open, close)), [items, nowMin, open, close, hours, awayOf, me.id]);
    const queue = useMemo(() => soloQueue(items, nowMin, cashOn), [items, nowMin, cashOn]);
    const show = useCallback((name: string) => (privacy ? hiddenName(name) : shortName(name)), [privacy]);

    // ── Ölçü ─────────────────────────────────────────────────────────────────
    const slim = size.root > 0 && size.root < 560;
    // Tam ekranda liste ile ayrıntı yan yana durabiliyorsa gün ekrana sığdırılır
    const fit = full && size.root > 820;
    const ax = fit ? 68 : 58;   // saat sütunu
    const grid = useMemo(() => dayList(items, gaps, nowMin >= day.from && nowMin <= day.to ? nowMin : null, fit ? size.h : 0),
        [items, gaps, nowMin, day.from, day.to, fit, size.h]);
    const big = fit && grid.scale > 1.12;
    const roomy = fit && size.h >= 690 && size.root >= 1000;
    const canvasH = LIST_PAD * 2 + grid.height;
    const left = ax + 6, wide = size.w - ax - 16;
    const boxAt = useCallback((start: number, end: number): Rect => ({
        x: left, y: LIST_PAD + grid.yOf(start), w: wide, h: Math.max(36 * grid.scale, Math.min(58 * grid.scale, grid.yOf(end) - grid.yOf(start))),
    }), [grid, left, wide]);
    const boxOf = useCallback((it: { id: string; start: number; end: number }): Rect => {
        const row = grid.rows.find((r) => r.key === it.id);
        return row ? { x: left, y: LIST_PAD + row.y, w: wide, h: row.h } : boxAt(it.start, it.end);
    }, [grid, boxAt, left, wide]);
    const cards = useMemo(() => {
        void fonts;   // yazı tipi inince ölçü değişir
        return size.w ? items.map((it) => faceOf(it, boxOf(it), day, { privacy, big, plan: planOfSession(plans, it.r) })) : [];
    }, [items, boxOf, day, privacy, big, plans, size.w, fonts]);

    const selected = items.find((i) => i.id === selectedId) ?? null;
    const current = selected ?? queue.find((i) => i.id === dock.id) ?? queue[0] ?? null;

    // Olay işleyenler ve bekleyen kayıtlar hep en güncel veriyi görsün
    const live = useRef({ p, day, grid, left, items, queue, current, boxAt, boxOf, selectedId });
    useLayoutEffect(() => { live.current = { p, day, grid, left, items, queue, current, boxAt, boxOf, selectedId }; });
    const find = (id?: string | null) => live.current.items.find((i) => i.id === id);
    const cardEl = (id: string) => canvas.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;

    // ── Haber balonu: altta belirir, 6 saniye durur ──────────────────────────
    const say = (text: string, undo = false, ms = 6000) => {
        const box = root.current?.getBoundingClientRect();
        // Bölümün altı ekranın dışındaysa balon ekranın altına gelir
        const bottom = 28 + (box ? Math.max(0, box.bottom - window.innerHeight) : 0);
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

    // ── İşlemler: Geldi → İşleme al → İşlemi bitir → Kasa ────────────────────
    const take = (it: OpsItem) => void run(it, advancePatch('active'), `${show(it.r.customerName)} işlemde`);
    const advance = (id: string, from: Element) => {
        const it = find(id);
        if (!it || busy.current.has(id)) return;
        const name = show(it.r.customerName);
        if (it.st === 'next' || it.st === 'no') {
            void run(it, { ...advancePatch('arrived'), ...(it.r.noShowAt ? { noShowAt: null } : {}) }, `${name} geldi`);
        } else if (it.st === 'wait') {
            const inside = live.current.items.find((i) => i.st === 'act');
            if (!inside) return take(it);
            // Tek kişi iki işi çoğu zaman sırayla yapar; boya beklerken ikincisi başlayabilir
            openMenu(from, {
                title: `${show(inside.r.customerName)} hâlâ işlemde`,
                items: [
                    { label: 'Önce onu bitir', run: () => advance(inside.id, from) },
                    ...(unitBusy(day, it.r.resourceId, id) ? [] : [{ label: 'İkisi birlikte sürsün', run: () => take(it) }]),
                ],
            });
        } else if (it.st === 'act') {
            void run(it, advancePatch('completed'), it.r.isPaid ? `${name} tamamlandı` : cashOn ? `${name} kasaya geçti` : `${name} işlemi bitti`)
                .then((job) => { if (job) live.current.p.onCompleted(); });
        } else if (it.st === 'till' && cashOn) p.onCash(it.r);
    };
    const move = (it: OpsItem, to: Move) => {
        if (!to.ok) return to.reason ? say(to.reason) : undefined;
        void run(it, { startTime: toHM(to.start), endTime: toHM(to.start + it.end - it.start) }, `${show(it.r.customerName)} ${toHM(to.start)}`);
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
    /** "Ayşe o saatte dolu" → "o saatte dolu": tek kişiye kendi adı söylenmez */
    const plain = (reason: string) => reason.replace(`${me.name} `, '');
    const more = (it: OpsItem, from: Element | Rect) => {
        const act = soloAction(it.st, cashOn), el = from instanceof Element ? from : cardEl(it.id);
        const later = it.st === 'next' ? planMove(day, it, { start: it.start + 15, staffId: it.r.staffId, resourceId: it.r.resourceId }, 'staff') : null;
        openMenu(from, {
            items: [
                ...(act && el ? [{ label: act, note: 'Enter', run: () => advance(it.id, el) }] : []),
                ...(it.r.customerId ? [{ label: 'Müşteri kartı', run: () => p.onCustomer(it.r.customerId) }] : []),
                ...(later ? [{ label: '15 dk ileri al', note: later.ok ? toHM(later.start) : plain(later.reason), disabled: !later.ok, run: () => move(it, later) }] : []),
                ...(it.st === 'next' || it.st === 'wait' ? [null] : []),
                ...(it.st === 'next' ? [{ label: 'Gelmedi', run: () => void run(it, { noShowAt: new Date().toISOString() }, `${show(it.r.customerName)} gelmedi`) }] : []),
                ...(it.st === 'next' || it.st === 'wait' ? [{ label: 'Randevuyu iptal et', run: () => void cancel(it) }] : []),
            ],
        });
    };
    const newAt = (start?: number) => {
        setHover(null);
        onSelect(null);
        // Birden çok aktif uzman varsa (kip eski kalmış hesap) kişiyi pencere sorar
        p.onNew({ date, ...(start == null ? {} : { slot: toHM(start) }), ...(p.staff.length === 1 ? { staffId: me.id } : {}) });
    };
    const addNew = () => newAt(hours?.isOff ? undefined : firstOpening(day, open, close)?.start ?? firstOpening(day, open, close, 30)?.start);

    // ── Seçim ────────────────────────────────────────────────────────────────
    const pick = (id: string | null) => {
        if (id) {
            const at = (x?: string | null) => queue.findIndex((i) => i.id === x);
            setDock({ id, dir: at(id) >= 0 && at(id) < at(current?.id) ? -1 : 1 });
        }
        onSelect(id);
    };
    const step = (dir: number) => {
        if (queue.length < 2) return;
        const i = queue.findIndex((x) => x.id === current?.id);
        const next = queue[((i < 0 ? (dir > 0 ? 0 : -1) : i + dir) + queue.length) % queue.length];
        setMenu(null);
        setDock({ id: next.id, dir });
        onSelect(next.id);
    };
    // Yukarıdaki salon kartından ya da oklardan seçilen kart da ekrana gelir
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
                const el = cardEl(id);
                if (el) spring(el, [{ outline: '3px solid rgba(255,90,31,.95)', outlineOffset: '0px' }, { outline: '3px solid rgba(255,90,31,0)', outlineOffset: '9px' }], 900, '--ys');
            }
        }
        seen.current = next;
    }, [items]);

    useEffect(() => {
        const box = scroll.current, host = root.current;
        if (!box || !host) return;
        let frame = 0;
        const ro = new ResizeObserver(() => {
            // Boyut değişirken kartlar yayla koşmasın, yerinde dursun
            canvas.current?.removeAttribute('data-ready');
            setSize({ w: box.clientWidth, h: box.clientHeight, root: host.clientWidth });
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                frame = requestAnimationFrame(() => canvas.current?.setAttribute('data-ready', ''));
            });
        });
        ro.observe(box);
        ro.observe(host);
        let on = true;
        void document.fonts?.ready.then(() => { if (on) { forgetWidths(); setFonts((n) => n + 1); } });
        return () => { on = false; ro.disconnect(); cancelAnimationFrame(frame); };
    }, []);

    // ── Tam ekran: bölüm bulunduğu yerden büyür ──────────────────────────────
    const toggleFull = () => {
        fromRect.current = root.current?.getBoundingClientRect() ?? null;
        if (!full) {
            behind.current = [];
            for (let e = root.current?.parentElement; e; e = e.parentElement) if (e.scrollTop) behind.current.push([e, e.scrollTop]);
        }
        setMenu(null);
        setToast(null);
        setHover(null);
        setFull((v) => !v);
        root.current?.focus({ preventScroll: true });
    };
    useLayoutEffect(() => {
        const el = root.current, a = fromRect.current;
        if (!el || !a) return;
        if (!full) {
            // Bölüm ekranı kaplarken arkadaki sayfa kısalır; dönünce eski yerine kaydırılır
            behind.current.forEach(([e, top]) => { e.scrollTop = top; });
            spring(el, [{ opacity: 0.4 }, { opacity: 1 }], 420, '--ys');
            return;
        }
        const b = el.getBoundingClientRect();
        const inset = [a.top, b.width - a.right, b.height - a.bottom, a.left].map((n) => `${Math.max(0, n)}px`).join(' ');
        spring(el, [{ clipPath: `inset(${inset} round 22px)` }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], 500, '--ys');
    }, [full]);
    // Gün ekrana yine de sığmıyorsa açılışta şimdiki saat görünür
    useEffect(() => {
        const box = scroll.current, line = live.current.grid.rows.find((r) => r.now);
        if (fit && box && line && !live.current.selectedId) box.scrollTop = Math.max(0, line.y - box.clientHeight * 0.4);
    }, [fit, size.h]);

    // ── Sürükleme: kart parmağı birebir izler, bırakınca yayla oturur ────────
    const pointAt = (x: number, y: number) => {
        const box = canvas.current!.getBoundingClientRect();
        const cx = x - box.left, cy = y - box.top;
        return { x: cx, y: cy, min: live.current.grid.minAt(cy - LIST_PAD), clock: cx < live.current.left - 6 };
    };
    const playDrag = (x: number, y: number) => {
        const d = drag.current, it = d && find(d.id);
        if (!d?.on || !it) return;
        d.x = x;
        d.y = y;
        const { day: dd, grid: g, boxAt: at } = live.current;
        const pt = pointAt(x, y), len = it.end - it.start, raw = g.minAt(pt.y - d.dy - LIST_PAD);
        const start = Math.abs(raw - it.start) < 8 ? it.start : Math.max(dd.from, Math.min(dd.to - len, Math.round(raw / 15) * 15));
        const to = planMove(dd, it, { start, staffId: it.r.staffId, resourceId: it.r.resourceId }, 'staff');
        d.move = to;
        const bad = !to.ok && to.reason !== '';
        d.why = to.ok || !bad ? `${toHM(start)} – ${toHM(start + len)}` : /dolu$/.test(to.reason) ? `${toHM(start)} dolu` : plain(to.reason);
        const text = d.why, box = at(start, start + len);
        const hx = Math.max(0, Math.min(pt.x - d.dx, size.w - 130)), hy = Math.max(0, pt.y - d.dy - 30);
        d.el.dataset.drag = bad ? 'bad' : '';
        d.el.style.transform = `translate(${pt.x - d.dx}px, ${pt.y - d.dy}px)`;
        if (hint.current) hint.current.style.transform = `translate(${hx}px, ${hy}px)`;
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
    const endDrag = (dropIt: boolean) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        window.clearTimeout(d.timer);
        if (!d.on) return;
        dropped.current = true;
        window.setTimeout(() => { dropped.current = false; }, 80);
        const it = find(d.id);
        delete d.el.dataset.drag;
        d.el.dataset.settle = '';
        window.setTimeout(() => { delete d.el.dataset.settle; }, 640);
        if (it) d.el.style.transform = place(live.current.boxOf(it));
        setDrop(null);
        if (!dropIt || !it || !d.move) return;
        if (d.move.ok) move(it, d.move);
        else if (d.move.reason) say(`${d.why}, yerine döndü`);
    };
    const onPointerDown = (e: PointerEvent) => {
        const touch = e.pointerType === 'touch';
        touched.current = touch;
        const el = (e.target as Element).closest<HTMLElement>('.oc-card');
        const it = e.button ? undefined : find(el?.dataset.id);
        if (!el || !it || (it.st !== 'next' && it.st !== 'wait') || busy.current.has(it.id)) return;
        const box = el.getBoundingClientRect();
        drag.current = {
            id: it.id, el, x: e.clientX, y: e.clientY, dx: e.clientX - box.left, dy: e.clientY - box.top,
            touch, pointer: e.pointerId, on: false, timer: touch ? window.setTimeout(beginDrag, 320) : 0, why: '',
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
        const pt = pointAt(e.clientX, e.clientY);
        const slot = pt.clock || (e.target as Element).closest('.oc-card') ? null : slotAt(day, { id: me.id, by: 'staff' }, pt.min);
        const next = slot && typeof slot === 'object' ? slot : null;
        setHover((h) => (h?.start === next?.start && h?.end === next?.end ? h : next));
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
        if (id) return pick(selectedId === id ? null : id);
        if (menuHeld.current) return;
        const gap = target.closest<HTMLElement>('.tk-gap');
        // Klavye ve parmakta boşluğun başı, farede işaret edilen çeyrek
        if (gap && (touched.current || e.detail === 0)) return newAt(Number(gap.dataset.from));
        const pt = pointAt(e.clientX, e.clientY);
        if (pt.clock) return;
        // Seçim açıkken dokunuş önce onu kapatır; farede "+ 15:00" görünüyorsa ona basılmıştır
        if (selectedId && !hover) return onSelect(null);
        const slot = slotAt(day, { id: me.id, by: 'staff' }, pt.min);
        if (slot === 'past') return say('Geçmiş saate randevu verilmez');
        if (slot === 'closed') return say('O saatte çalışmıyorsun');
        if (slot === 'busy') return say('Bu boşluk 15 dakikadan kısa');
        newAt(slot.start);
    };
    const onContext = (e: MouseEvent) => {
        const it = find((e.target as Element).closest<HTMLElement>('.oc-card')?.dataset.id);
        const box = root.current?.getBoundingClientRect();
        if (!it || !box) return;
        e.preventDefault();
        if (drag.current?.touch) return;   // dokunmada uzun basış taşımaktır
        more(it, { x: e.clientX - box.left, y: e.clientY - box.top, w: 1, h: 1 });
    };
    // Dışarı basınca menü kapanır
    useEffect(() => {
        const outside = (e: globalThis.PointerEvent) => {
            const inMenu = Boolean((e.target as Element).closest?.('.oc-menu'));
            menuHeld.current = !inMenu && Boolean(root.current?.querySelector('.oc-menu'));
            if (!inMenu) setMenu(null);
        };
        document.addEventListener('pointerdown', outside, true);
        return () => document.removeEventListener('pointerdown', outside, true);
    }, []);

    // ── Klavye ───────────────────────────────────────────────────────────────
    const onKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement;
        if (e.key === 'Escape') {
            if (drag.current?.on) endDrag(false);
            else if (menu) setMenu(null);
            else if (selectedId) onSelect(null);
            else if (full) toggleFull();
            else return;
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); void undo(); return; }
        if (e.metaKey || e.ctrlKey || e.altKey) return;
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
        const dir = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
        if (dir && !target.closest('.oc-pop, .tk-side')) {
            e.preventDefault();
            const all = [...items].sort((a, b) => a.start - b.start);
            const i = all.findIndex((x) => x.id === (selectedId ?? target.dataset.id));
            const to = i < 0 ? queue[0] ?? all[0] : all[i + dir];
            if (to) { pick(to.id); cardEl(to.id)?.focus({ preventScroll: true }); }
            return;
        }
        const key = e.key.toLocaleLowerCase('tr');
        if (key === 'n') { e.preventDefault(); addNew(); }
        else if (key === 'f') { e.preventDefault(); toggleFull(); }
    };

    // ── Çizim ────────────────────────────────────────────────────────────────
    const count = (st: OpsState) => items.filter((i) => i.st === st).length;
    const free = gaps.reduce((n, g) => n + g.to - g.from, 0);
    const summary = [
        items.length ? `${items.length} ${resWord}` : 'Bugün randevu yok',
        ...([['done', 'bitti'], ['wait', 'bekliyor'], ['till', 'ödeme bekliyor']] as const).flatMap(([st, word]) => (count(st) ? [`${count(st)} ${word}`] : [])),
        ...(free ? [`${durText(free)} boş`] : []),
    ].join(' · ');
    const shareText = p.hasLink ? 'Randevu bağlantısını kopyala' : 'Randevu adresi oluştur';
    const turn = queue.findIndex((i) => i.id === current?.id);

    // "+ 15:00" işareti: alçak boşlukta bütün satırı kaplar, saat yazısı sıkışmaz
    const ghost = (() => {
        if (!hover || drop) return null;
        const box = boxAt(hover.start, hover.end);
        const own = grid.rows.find((r) => r.free && hover.start < r.to && hover.end > r.from);
        if (!own) return box;
        const y = LIST_PAD + own.y;
        return own.h < 70 * grid.scale ? { ...box, y, h: own.h } : { ...box, h: 40, y: Math.min(box.y, y + own.h - 40) };
    })();

    return (
        <section ref={root} tabIndex={-1} aria-label="Operasyon kontrolü" onKeyDown={onKeyDown}
            className={cn('oc tek', full && 'full', fit && 'fit', big && 'big', roomy && 'sbig', slim && 'slim')}>
            <header className="oc-top">
                <div className="oc-ttl">
                    <h2>Operasyon kontrolü</h2>
                    <p>{summary}</p>
                </div>
                <button type="button" className="oc-round" aria-label={shareText} title={shareText} onClick={p.onShare}><Link2 size={18} /></button>
                <button type="button" className="oc-round" aria-pressed={privacy} aria-label="İsimleri gizle" title={privacy ? 'İsimleri göster' : 'İsimleri gizle'}
                    onClick={() => { setToast(null); p.onPrivacy(!privacy); }}>{privacy ? <EyeOff size={18} /> : <Eye size={18} />}</button>
                <button type="button" className="oc-round fs" aria-label={full ? 'Panele dön' : 'Tam ekran'} title={full ? 'Panele dön (Esc)' : 'Tam ekran (F)'}
                    onClick={toggleFull}>{full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
                <button type="button" className="oc-btn main new" aria-label="Yeni randevu" title="Yeni randevu (N)" onClick={addNew}><Plus size={17} strokeWidth={2.4} /><span>Yeni randevu</span></button>
            </header>

            <div className="tk-main">
                <div className="oc-body" style={fit ? undefined : { minHeight: canvasH }}>
                    <div ref={scroll} className="oc-scroll"
                        onScroll={() => { if (drag.current?.on) playDrag(drag.current.x, drag.current.y); else if (drag.current) endDrag(false); }}>
                        <div ref={canvas} className="oc-canvas" style={{ width: size.w, height: canvasH }} onClick={onCanvasClick} onContextMenu={onContext}
                            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => endDrag(true)} onPointerCancel={() => endDrag(false)}
                            onPointerLeave={() => setHover(null)}>
                            {grid.rows.map((r, i) => {
                                const top = `translateY(${LIST_PAD + r.y}px)`;
                                if (r.now) return <div key="now" className="tk-line" style={{ transform: top, width: size.w }}><span className="tk-clock">{toHM(nowMin)}</span><i /></div>;
                                const tall = r.free && r.h > 60 * grid.scale, brief = Boolean(r.it && isBrief(r.it));
                                // Uzun boşlukta iç saatler de yazar: basılan yer hangi saat, belli olsun
                                const inner = tall ? Array.from({ length: 25 }, (_, h) => h * 60)
                                    .filter((m) => m > r.from && m < r.to && grid.yOf(m) - r.y > 24 && r.y + r.h - grid.yOf(m) > 16) : [];
                                return (
                                    <div key={`t${r.key}`} className={cn('tk-t', tall && 'tall', (r.free || brief) && 'mu')} style={{ transform: top, height: r.h, width: ax - 6 }}>
                                        {!(tall && grid.rows[i - 1]?.now && r.from - nowMin <= 5) && <b>{toHM(r.from)}</b>}
                                        {!brief && (!tall || i === grid.rows.length - 1) && <span>{toHM(r.to)}</span>}
                                        {inner.map((m) => <em key={m} style={{ top: grid.yOf(m) - r.y - 7 }}>{toHM(m)}</em>)}
                                    </div>
                                );
                            })}
                            {!grid.rows.length && <p className="tk-none">{hours?.isOff ? 'Bugün kapalısın' : 'Bugün için boş saat kalmadı'}</p>}
                            {size.w > 0 && grid.rows.filter((r) => r.free).map((r) => {
                                const out = freed.some((x) => toMin(x.startTime) < r.to && toMin(x.endTime) > r.from);
                                const on = hover && hover.start < r.to && hover.end > r.from;
                                return (
                                    <button key={r.key} type="button" data-from={r.from} className={cn('tk-gap', on && 'on', out && 'out')}
                                        aria-label={`${toHM(r.from)} – ${toHM(r.to)} boş, randevu ekle`}
                                        style={{ transform: `translate(${left}px, ${LIST_PAD + r.y}px)`, width: wide, height: r.h }}>
                                        <span className="n">{out ? 'Boşaldı' : 'Boş'}</span>
                                        <span className="t">{durText(r.to - r.from)}</span>
                                        <span className="a"><Plus size={13} strokeWidth={2.6} />Ekle</span>
                                    </button>
                                );
                            })}
                            {ghost && hover && <div className="oc-ghost" style={{ transform: place(ghost), width: ghost.w, height: ghost.h }}>+ {toHM(hover.start)}</div>}
                            {drop && <>
                                <div className="oc-ghost" style={{ transform: place(drop.box), width: drop.box.w, height: drop.box.h, opacity: drop.bad ? 0 : 1 }} />
                                <div ref={hint} className={cn('oc-hint', drop.bad && 'bad')} style={{ transform: `translate(${drop.hx}px, ${drop.hy}px)` }}>{drop.text}</div>
                            </>}
                            {cards.map((c) => <Card key={c.id} {...c} picked={c.id === selectedId} />)}
                        </div>
                    </div>
                </div>

                <aside className="tk-side" aria-label="Sıradaki iş">
                    {current ? (
                        <Detail it={current} day={day} dir={dock.dir} room={`${size.root} ${fonts}`} chosen={Boolean(selected)} privacy={privacy} show={show}
                            place={queue.length > 1 && turn >= 0 ? `${turn + 1}/${queue.length}` : ''}
                            customer={p.customerOf(current.r.customerId)} plan={planOfSession(plans, current.r)}
                            past={p.pastOf(current.r.customerId)} amountOf={p.amountOf} resWord={resWord} cashOn={cashOn} busy={Boolean(pending[current.id])}
                            onStep={step} onPick={pick} onCustomer={() => p.onCustomer(current.r.customerId)}
                            onMore={(el) => more(current, el)} onGo={(el) => advance(current.id, el)} />
                    ) : (
                        <div className="tk-idle">
                            <span>{items.length ? 'Bekleyen iş kalmadı.' : 'Boş bir saate basarak randevu ver ya da randevu bağlantını paylaş.'}</span>
                            <button type="button" className="oc-btn" onClick={p.onShare}><Link2 size={16} />{p.hasLink ? 'Bağlantıyı kopyala' : shareText}</button>
                        </div>
                    )}
                </aside>
            </div>

            {menu && (
                <Pop key={`${menu.at.x} ${menu.at.y} ${menu.title ?? ''}`} at={menu.at} className="oc-menu" role="menu">
                    {menu.title && <p>{menu.title}</p>}
                    {menu.items.map((m, i) => (m
                        ? <button key={m.label} type="button" role="menuitem" disabled={m.disabled} onClick={() => { setMenu(null); m.run(); }}>{m.label}{m.note && <small>{m.note}</small>}</button>
                        : <hr key={i} />))}
                </Pop>
            )}
            {toast && <Toast key={toast.n} text={toast.text} bottom={toast.bottom} onUndo={toast.undo ? () => void undo() : undefined} />}
        </section>
    );
}

// ── Sağdaki ayrıntı: kim, ne durumda, ne yapılacak, sonra kim ────────────────

const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const dayName = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/** Gelişten bitişe tek çizgi; dolu kısım geçen süre */
function Track({ it, now }: { it: OpsItem; now: number }) {
    const over = it.st === 'act' && now > it.end, from = it.began ?? it.start;
    const fill = it.st === 'act' ? 30 + 70 * Math.min(1, Math.max(0.03, (now - from) / Math.max(1, it.end - from)))
        : it.st === 'wait' ? Math.min(26, 8 + now - (it.arrived ?? now))
            : it.st === 'till' || it.st === 'done' ? 100 : 0;
    const points = [
        { word: 'Geldi', at: it.arrived, ok: it.arrived != null, x: 0 },
        { word: it.began != null ? 'Başladı' : now > it.start ? 'Başlayacaktı' : 'Başlayacak', at: it.began ?? it.start, ok: it.began != null, x: 30 },
        { word: it.ended != null ? 'Bitti' : now > it.end ? 'Bitecekti' : 'Bitecek', at: it.ended ?? it.end, ok: it.ended != null, x: 100 },
    ];
    return (
        <div className={cn('ad-track', over && 'over')}>
            <div className="bar">
                <i style={{ width: `${fill}%` }} />
                {points.map((q) => <s key={q.x} className={cn(q.ok && 'ok')} style={{ left: `${q.x}%` }} />)}
            </div>
            {points.map((q, i) => <div key={q.x} className={cn('pt', `p${i}`, q.ok && 'ok')}><small>{q.word}</small><b>{q.at == null ? '–' : toHM(q.at)}</b></div>)}
        </div>
    );
}

interface DetailProps {
    it: OpsItem;
    day: OpsDay;
    dir: number;
    /** Değişince yazılar yeniden sığdırılır */
    room: string;
    chosen: boolean;
    privacy: boolean;
    show: (name: string) => string;
    /** "2/5": sıradaki kaçıncı iş */
    place: string;
    customer?: Customer;
    plan?: SessionPlan;
    past: Reservation[];
    amountOf: (r: Reservation) => number;
    resWord: string;
    cashOn: boolean;
    busy: boolean;
    onStep: (dir: number) => void;
    onPick: (id: string) => void;
    onCustomer: () => void;
    onMore: (el: Element) => void;
    onGo: (el: Element) => void;
}

function Detail({ it, day, dir, room, chosen, privacy, show, place: turn, customer, plan, past, amountOf, resWord, cashOn, busy, onStep, onPick, onCustomer, onMore, onGo }: DetailProps) {
    const { r, st } = it, { text, alert } = statusOf(it, day.items, day.now);
    const act = soloAction(st, cashOn), next = nextAfter(it, day.items, day.now);
    const name = privacy ? hiddenName(r.customerName) : r.customerName;
    const label = chosen ? 'Seçili randevu' : st === 'act' ? 'Şimdi' : st === 'till' ? 'Kasada' : 'Sıradaki iş';
    const visits = customer?.totalReservations ?? 0;
    const known = visits > 1 ? `${visits} ${resWord}` : customer ? `İlk ${resWord}` : '';
    const contact = [phoneText(r.customerPhone || customer?.phone), known].filter(Boolean).join(' · ') || 'Telefon yok';
    const note = privacy ? '' : [r.notes, customer?.notes].map((n) => n?.trim()).filter(Boolean).join(' · ');
    const amount = amountOf(r), price = amount > 0 ? (privacy ? '₺•••' : fmtTL(amount)) : '';
    const ring = plan && rightsRing(plan.sessionsDone, plan.sessionCount);

    // İş değişince içindekiler gidilen yönden sırayla gelir; düğmeler yerinde durur
    const ref = useRef<HTMLDivElement>(null), last = useRef(it.id);
    useLayoutEffect(() => {
        if (last.current === it.id || !ref.current) return;
        last.current = it.id;
        [...ref.current.children].filter((el) => !el.matches('.tk-go')).forEach((el, i) =>
            spring(el, [{ transform: `translateY(${dir * 30}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], 400 + i * 22));
    }, [it.id, dir]);

    let history: ReactNode = null;
    if (!privacy && r.customerId) {
        history = (
            <div className="ad-past">
                <small>Son gelişleri</small>
                {past.slice(0, 3).map((o) => <div key={o.id}><time>{dayName(o.date)}</time><b>{o.service}</b><span>{amountOf(o) > 0 ? fmtTL(amountOf(o)) : ''}</span></div>)}
                {/* Randevular son 90 günle yüklenir (useReservations) */}
                {!past.length && <p>{visits > 1 ? 'Son 3 ayda gelişi yok' : 'İlk gelişi'}</p>}
            </div>
        );
    }

    return (
        <div ref={ref} className="tk-job" aria-live="polite">
            <div className="tk-who">
                <div className="oc-step">
                    <button type="button" aria-label="Önceki iş" title="Önceki iş" onClick={() => onStep(-1)}><ChevronUp size={17} strokeWidth={2.4} /></button>
                    <button type="button" aria-label="Sonraki iş" title="Sonraki iş" onClick={() => onStep(1)}><ChevronDown size={17} strokeWidth={2.4} /></button>
                </div>
                <div>
                    <small>{label}{turn && ` · ${turn}`}</small>
                    <Fit as="b" room={room} title={name} words={privacy ? [name] : [name, shortName(name)]} />
                    <span>{privacy ? '•••' : contact}</span>
                </div>
                <span className={cn('oc-pill', alert && 'alert')}>{text}</span>
            </div>
            <Track it={it} now={day.now} />
            <div className="tk-go">
                {act && <button type="button" className="oc-btn main" disabled={busy} onClick={(e) => onGo(e.currentTarget)}>{act}</button>}
                {r.customerId && <button type="button" className={cn(act ? 'oc-round' : 'oc-btn wide')} aria-label="Müşteri kartı" title="Müşteri kartı" onClick={onCustomer}><User size={18} />{!act && 'Müşteri kartı'}</button>}
                <button type="button" className="oc-round" aria-label="Diğer işlemler" title="Diğer işlemler" onClick={(e) => onMore(e.currentTarget)}><Ellipsis size={18} /></button>
            </div>
            <div className="ad-tiles">
                <div><small>İşlem</small><b>{r.service}</b><span>{toHM(it.start)} – {toHM(it.end)} · {durText(it.end - it.start)}</span></div>
                {plan && ring
                    ? <div><small>Paket</small><b className="r"><LeftRing left={ring.left} ratio={ring.ratio} />hak kaldı</b><span>{packageName(plan.title)} · {plan.sessionCount} seans</span></div>
                    : <div><small>Ücret</small><b>{price || 'Yazılmamış'}</b><span>{r.isPaid ? 'Ödendi' : st === 'no' ? 'Alınmadı' : 'Henüz ödenmedi'}</span></div>}
            </div>
            {note && <div className="ad-note"><small>Not</small><p>{note}</p></div>}
            {history}
            {next && (
                <button type="button" className="ad-next" onClick={() => onPick(next.it.id)}>
                    <small>Sonra</small>
                    <span className="n"><b>{show(next.it.r.customerName)}</b> {next.it.r.service}</span>
                    <span className={cn('w', next.alert && 'alert')}>{next.text}</span>
                    <ChevronRight size={16} strokeWidth={2.4} />
                </button>
            )}
        </div>
    );
}
