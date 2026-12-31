import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, MessageCircle, MoreHorizontal, X } from 'lucide-react';
import { cn } from '@/utils/cn';
import { hasWa } from '@/lib/phone';
import { phoneText } from '@/lib/cizelge';
import { calm, spring } from '@/lib/operasyonYuz';
import {
    dayMonth, dueInstallment, findCards, groupCards, isOpen, jobOf, lastDone, liveText, longDay, nextSession, reasonOf, sayDay, span, timeSpan, tl, todaySession,
    type CardRecord, type CardSession, type Group, type Job, type PackageCard,
} from '@/lib/paketKarti';
import { Boxes, Digits, RightsRing, Segment } from './parcalar';
import { useSlide } from './useSlide';

// ── Kart destesi ve açık kart ───────────────────────────────────────────────
// Her paket bir kart; basılan kart yerinden büyür, kapanınca yerine döner.
// Tasarım: docs/paketler-tasarim/mark-2. Hesap src/lib/paketKarti.ts'te; burası
// çizer ve dokunuşu yukarı iletir.

export interface CardActions {
    open: (id: string | null) => void;
    run: (p: PackageCard, job: Job) => void;
    box: (p: PackageCard, s: CardSession, el: Element) => void;
    more: (p: PackageCard, el: Element) => void;
    message: (p: PackageCard) => void;
}
interface Clock { today: string; nowMin: number }

// ── Açık kartın içi ─────────────────────────────────────────────────────────

/** Hangi seans, saat kaçta, kimde, nerede. Bugünkü yoksa sıradaki, o da yoksa son geliş. */
function SessionInfo({ p, today }: { p: PackageCard; today: string }) {
    const now = todaySession(p), s = isOpen(now) ? now : nextSession(p), last = lastDone(p);
    const [label, what, sub] = s
        ? [s.day === 0 ? 'Bugünkü seans' : 'Sıradaki seans', s.day === 0 ? timeSpan(s) : `${sayDay(s.day, today)} ${s.time}`, [s.who, s.where, `${s.mins} dk`].filter(Boolean).join(', ')]
        : last ? ['Son geliş', sayDay(last.day, today), [last.who, last.where].filter(Boolean).join(', ') || last.time]
            : ['Sıradaki seans', 'Planlanmadı', `Satış ${p.sold === 0 ? 'bugün' : dayMonth(p.sold, today)}`];
    return <div className="sk-seans"><small>{label}</small><b>{what}</b><span>{sub}</span></div>;
}

interface TicketProps extends Clock {
    p: PackageCard;
    act: CardActions;
    cashOn: boolean;
    narrow: boolean;
    /** Aynı müşterinin öteki süren paketi */
    other?: PackageCard;
    /** Okunurken null */
    records: CardRecord[] | null;
    side?: ReactNode;
}
function Ticket({ p, act, cashOn, narrow, other, records, side, today, nowMin }: TicketProps) {
    const [all, setAll] = useState(false);
    const job = jobOf(p, cashOn), why = reasonOf(p), due = dueInstallment(p), late = !!due && due.day < 0;
    const ending = p.until !== null && p.left > 0 && p.until <= 14;
    const canWrite = hasWa(p.phone);
    const loose = p.loose && p.free > 0 && !p.cancelled ? p.loose : undefined;
    const plan = !p.cancelled && !p.closed && !loose ? () => act.run(p, 'planla') : undefined;
    const main = (
        <>
            <header className="sk-kim">
                {narrow && <button type="button" className="yuv" aria-label="Kartlara dön" onClick={() => act.open(null)}><ArrowLeft size={18} /></button>}
                <div>
                    <h2>{p.name}</h2>
                    <p>{p.title}{p.phone && <><i>·</i><span>{phoneText(p.phone)}</span></>}</p>
                    {why?.key === 'uzak' && <p className="od">{-(p.seen ?? p.sold)} gündür gelmedi</p>}
                </div>
                <span className={cn('hap', p.left === 1 && p.total > 1 && !p.cancelled && 'alert')}>
                    {p.cancelled ? 'İptal edildi' : p.left <= 0 ? 'Bitti' : p.left === 1 && p.total > 1 ? 'Son hak' : <><Digits v={p.left} /> hak kaldı</>}
                </span>
                {side}
            </header>
            <Boxes p={p} today={today} nowMin={nowMin} narrow={narrow} onBox={p.cancelled ? undefined : (s, el) => act.box(p, s, el)} onPlan={plan} />
            {loose && (loose.done
                ? <p className="sk-not"><b>{sayDay(loose.day, today)} {loose.time}</b> seansı bitti ama paketten düşmedi. Bağlarsan 1 hak düşer.</p>
                : <p className="sk-not"><b>{sayDay(loose.day, today)} {loose.time}</b> randevusu {loose.from}, bu pakete bağlı değil. Bağlarsan 1 hak ayrılır.</p>)}
            {p.closed && p.left > 0 && !p.cancelled && <p className="sk-not">Müşteri pasif. Yeni seans açmak için önce müşteriyi geri al.</p>}
            <div className="sk-is">
                {job ? <button type="button" className="dgm ana" onClick={(e) => { if (e.detail < 2) act.run(p, job.key); /* çift tık iki adım atmasın */ }}>{job.label}</button>
                    : canWrite ? <button type="button" className="dgm" onClick={() => act.message(p)}><MessageCircle size={17} />Mesaj yaz</button>
                        : <button type="button" className="dgm" aria-haspopup="menu" onClick={(e) => act.more(p, e.currentTarget)}>Diğer işlemler</button>}
                {job && canWrite && <button type="button" className="yuv" aria-label="WhatsApp’tan yaz" title="WhatsApp’tan yaz" onClick={() => act.message(p)}><MessageCircle size={18} /></button>}
                {(job || canWrite) && <button type="button" className="yuv" aria-label="Diğer işlemler" aria-haspopup="menu" onClick={(e) => act.more(p, e.currentTarget)}><MoreHorizontal size={18} /></button>}
            </div>
            {(p.info || p.lastNote) && <div className="sk-notu"><small>Not</small><p>{p.info && <b>{p.info}. </b>}{p.lastNote && <>{sayDay(p.lastNote.day, today)}: {p.lastNote.text}</>}</p></div>}
        </>
    );
    const more = (
        <>
            <SessionInfo p={p} today={today} />
            <div className="sk-karo">
                <div>
                    <small>Ödeme</small>
                    <b>{p.debt > 0 ? <><Digits v={tl(p.debt)} /> kaldı</> : p.price > 0 ? 'Tamamı ödendi' : 'Ücretsiz'}</b>
                    <span className={late ? 'od' : undefined}>
                        {due ? late ? `${dayMonth(due.day, today)} taksiti ${-due.day} gün geçti` : `Taksit ${dayMonth(due.day, today)}, ${tl(due.left)}` : p.price > 0 ? `Fiyat ${tl(p.price)}` : 'Bedel yazılmadı'}
                    </span>
                </div>
                <div>
                    <small>Son gün</small>
                    <b>{p.until === null ? 'Süresiz' : longDay(p.until, today)}</b>
                    <span className={ending ? 'od' : undefined}>{p.until === null ? 'Hak yanmaz' : p.until < 0 ? 'Süresi geçti' : p.until === 0 ? 'Bugün doluyor' : `${span(p.until)} var`}</span>
                </div>
            </div>
            <div className="sk-kayit">
                <small>Kayıtlar</small>
                {records === null ? <p>Okunuyor</p> : (all ? records : records.slice(0, 3)).map((x, i) => (
                    <div key={`${x.at}${i}`}><time>{dayMonth(x.day, today)}</time><b>{x.text}</b>{x.amount ? <span>{tl(x.amount)}</span> : null}</div>
                ))}
                {records && records.length > 3 && !all && <button type="button" onClick={() => setAll(true)}>{records.length - 3} kayıt daha</button>}
            </div>
            {other && <button type="button" className="sk-oteki" onClick={() => act.open(other.id)}><small>Öteki paketi</small><b>{other.title}</b><span>{other.left} hak</span><ChevronRight size={16} /></button>}
        </>
    );
    return narrow ? <div className="sk">{main}{more}</div> : <div className="sk genis ayr"><div>{main}</div><div>{more}</div></div>;
}

const px = (r: Record<string, number>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, `${v}px`]));
type Area = RefObject<HTMLElement | null>;
/** Açık kartın sayfadaki yeri; içerik genişliğe göre akar, yükseklik ondan çıkar. */
function seatOf(area: Area, inner: HTMLElement, narrow: boolean) {
    const a = area.current!.getBoundingClientRect(), w = Math.min(1000, a.width - (narrow ? 0 : 64));
    inner.style.width = `${w}px`;
    const h = Math.min(inner.offsetHeight, a.height - (narrow ? 0 : 40));
    return px({ left: (a.width - w) / 2, top: narrow ? a.height - h : Math.max(20, (a.height - h) / 2), width: w, height: h });
}
/** Kartın destedeki yeri; listede yoksa null. */
function homeOf(area: Area, id: string) {
    const a = area.current?.getBoundingClientRect(), k = area.current?.querySelector(`.czk[data-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    return a && k ? px({ left: k.left - a.left, top: k.top - a.top, width: k.width, height: k.height }) : null;
}

/** Basılan kart yerinden büyür, kapanınca kendi yerine döner. */
export function OpenCard({ area, list, ...t }: Omit<TicketProps, 'side'> & { area: Area; list: PackageCard[] }) {
    const { p, act, narrow } = t;
    const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), veil = useRef<HTMLDivElement>(null);
    const closing = useRef(false), first = useRef(true);
    useLayoutEffect(() => {
        const el = box.current!, to = seatOf(area, inner.current!, narrow), from = homeOf(area, p.id);
        closing.current = false;
        Object.assign(el.style, to);
        if (from && first.current) {
            spring(el, [{ ...from, borderRadius: '18px' }, { ...to, borderRadius: '24px' }], 420);
            if (!calm()) {
                inner.current!.animate([{ opacity: 0 }, { opacity: 0, offset: 0.15 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
                veil.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
            }
        }
        first.current = false;
        const watch = new ResizeObserver(() => { if (!closing.current) Object.assign(el.style, seatOf(area, inner.current!, narrow)); });
        watch.observe(inner.current!);
        watch.observe(area.current!);
        return () => watch.disconnect();
    }, [area, narrow, p.id]);
    const close = () => {
        const to = homeOf(area, p.id), el = box.current!;
        if (closing.current) return;
        if (!to || calm()) return act.open(null);
        closing.current = true;
        inner.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
        veil.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' });
        const { left, top, width, height } = el.style;
        const shrink = spring(el, [{ left, top, width, height }, to], 350);
        if (!shrink) return act.open(null);
        shrink.onfinish = () => act.open(null);
    };
    const i = list.findIndex((x) => x.id === p.id), step = (d: number) => { const n = list[i + d]; if (n) act.open(n.id); };
    return (
        <>
            <div className="prd" ref={veil} onClick={close} />
            <div className="ack hr" ref={box} role="dialog" aria-modal="true" aria-label={`${p.name} seans kartı`}>
                <div ref={inner}>
                    <Ticket key={p.id} {...t} side={narrow ? undefined : (
                        <span className="gz">
                            {i >= 0 && list.length > 1 && <>
                                <button type="button" className="yuv kck" aria-label="Önceki paket" disabled={i === 0} onClick={() => step(-1)}><ChevronLeft size={17} /></button>
                                <button type="button" className="yuv kck" aria-label="Sonraki paket" disabled={i === list.length - 1} onClick={() => step(1)}><ChevronRight size={17} /></button>
                            </>}
                            <button type="button" className="yuv kck kpt" aria-label="Kapat" onClick={close}><X size={17} /></button>
                        </span>
                    )} />
                </div>
            </div>
        </>
    );
}
// ── Kart ─────────────────────────────────────────────────────────────────────

interface CardProps extends Clock { p: PackageCard; double: boolean; hidden: boolean; picked: boolean; pick: (id: string) => void; open: (id: string) => void }
const Card = memo(function Card({ p, double, hidden, picked, pick, open, today, nowMin }: CardProps) {
    const s = todaySession(p), live = isOpen(s) ? s : undefined, why = reasonOf(p), due = dueInstallment(p), next = nextSession(p);
    const busy = live && live.st !== 'next' ? 1 : 0, planned = p.sessions.filter((x) => x.st === 'next').length;
    const line = live
        ? live.st === 'next' ? `Bugün ${live.time}${live.missed ? ', gelmedi' : ''}` : live.st === 'act' ? `İşlemde, ${liveText(p, nowMin)!.text}` : liveText(p, nowMin)!.text
        : p.cancelled ? 'İptal edildi' : next ? `${sayDay(next.day, today)} ${next.time}` : p.left <= 0 ? 'Bitti' : 'Planlanmadı';
    return (
        <button type="button" data-kay={p.id} data-id={p.id} aria-current={picked || undefined} style={hidden ? { visibility: 'hidden' } : undefined}
            className={cn('czk hr', live ? live.st : p.left <= 0 || p.cancelled ? 'done' : 'sade', double && 'ciftli')} onFocus={() => pick(p.id)} onClick={() => open(p.id)}>
            <span className="ust"><span className="k"><b title={p.name}>{p.name}</b><span title={p.title}>{p.title}</span></span><RightsRing p={p} /></span>
            <span className="mn" aria-hidden="true">
                {Array.from({ length: p.total }, (_, i) => <i key={i} className={i < p.used ? 'd' : i < p.used + busy ? 'a' : i < p.used + busy + planned ? 'p' : undefined} />)}
            </span>
            <span className="alt">
                {why && !live && why.key !== 'son' ? <span className="ned"><b>{why.text}</b></span> : <span><b>{line}</b></span>}
                {p.debt > 0 && !p.cancelled && <span className={due && due.day < 0 ? 'od' : undefined}>{tl(p.debt)}</span>}
            </span>
        </button>
    );
});

// ── Deste ────────────────────────────────────────────────────────────────────

type Tab = 'hepsi' | Exclude<Group, 'suren'>;
const STEP = 60;   // çok paketli salonda kartlar kaydırdıkça çizilir

interface DeckProps extends Clock {
    cards: PackageCard[];
    query: string;
    openId: string | null;
    narrow: boolean;
    loading: boolean;
    /** Ödemeler okunamadı: yanlış borç göstermek yerine söylenir */
    failed: boolean;
    /** Pencere açıkken ok tuşları kartlarda gezmez */
    paused: boolean;
    open: (id: string | null) => void;
    /** Önceki/sonraki paket ekrandaki sırayı izler */
    children?: (list: PackageCard[]) => ReactNode;
}
export function Deck({ cards, query, openId, narrow, loading, failed, paused, open, today, nowMin, children }: DeckProps) {
    const [tab, setTab] = useState<Tab>('hepsi'), ref = useRef<HTMLDivElement>(null);
    const groups = useMemo(() => groupCards(cards), [cards]);
    const q = query.trim(), scope = q || tab;
    const list = useMemo(() => (q ? findCards(cards, q) : tab === 'hepsi' ? [...groups.bugun, ...groups.ilgi, ...groups.suren] : groups[tab]), [cards, groups, q, tab]);
    const double = useMemo(() => {
        const n = new Map<string, number>();
        for (const p of cards) if (p.left > 0 && !p.cancelled) n.set(p.plan.customerId, (n.get(p.plan.customerId) ?? 0) + 1);
        return n;
    }, [cards]);
    const [more, setMore] = useState({ scope, n: STEP });
    const limit = more.scope === scope ? more.n : STEP;
    const shown = list.slice(0, limit);
    useSlide(ref, shown.map((p) => p.id).join(), scope);
    useLayoutEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [scope]);

    // Kart kapanınca çerçeve üstünde kalır; oklar oradan devam eder
    const [last, setLast] = useState<string | null>(null);
    if (openId && openId !== last) setLast(openId);
    const picked = last && list.some((p) => p.id === last) ? last : narrow ? null : list[0]?.id ?? null;
    useEffect(() => {
        if (openId || paused) return;
        const key = (e: KeyboardEvent) => {
            const way = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[e.key], on = e.target as HTMLElement;
            if (!way || e.metaKey || e.ctrlKey || e.altKey || on.closest?.('input, textarea, select, [role=radio], [role=menu], [role=dialog]')) return;
            const l = [...(ref.current?.querySelectorAll<HTMLElement>('.czk') ?? [])];
            if (!l.length) return;
            e.preventDefault();
            const cols = l.findIndex((x) => x.offsetTop > l[0].offsetTop), i = l.findIndex((x) => x.dataset.id === picked);
            const to = i < 0 ? 0 : i + (Math.abs(way) === 2 ? (cols < 0 ? 0 : cols) * Math.sign(way) : way);
            const n = l[Math.max(0, Math.min(l.length - 1, to))];
            n.focus({ preventScroll: true });
            n.scrollIntoView({ block: 'nearest' });
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [openId, paused, picked]);

    const tabs: [Tab, string, number][] = [
        ['hepsi', 'Süren', groups.bugun.length + groups.ilgi.length + groups.suren.length], ['bugun', 'Bugün', groups.bugun.length],
        ['ilgi', 'İlgi bekleyen', groups.ilgi.length], ['biten', 'Biten', groups.biten.length],
    ];
    const empty = failed ? 'Paket ödemeleri okunamadı. İnternetini kontrol edip sayfayı yenile.' : q ? `“${q}” için paket yok.` : cards.length ? 'Burada paket yok.' : loading ? '' : 'Henüz paket yok. İlk paketi sat ya da defterindekileri aktar.';
    return (
        <div className="czd">
            <Segment label="Göster" value={q ? null : tab} set={setTab} options={tabs.map(([k, name, n]) => [k, <>{name} <em><Digits v={n} /></em></>])} />
            <div className="kay" ref={ref} onScroll={(e) => {
                const el = e.currentTarget;
                if (shown.length < list.length && el.scrollHeight - el.scrollTop - el.clientHeight < 900) setMore({ scope, n: limit + STEP });
            }}>
                {!list.length && <div className="yok">{empty}</div>}
                <div className="izg">
                    {shown.map((p) => (
                        <Card key={p.id} p={p} today={today} nowMin={isOpen(todaySession(p)) ? nowMin : 0} double={!p.cancelled && p.left > 0 && (double.get(p.plan.customerId) ?? 0) > 1}
                            hidden={p.id === openId} picked={p.id === picked} pick={setLast} open={open} />
                    ))}
                </div>
            </div>
            {children?.(list)}
        </div>
    );
}
