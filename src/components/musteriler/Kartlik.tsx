import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Digits } from '@/components/paketler/parcalar';
import { useSlide } from '@/components/paketler/useSlide';
import { ORDER, clientLine, comingToday, everyone, findClients, habit, needing, visitText, written, type Client, type Order } from '@/lib/musteriKartligi';
import type { Book } from '@/lib/seansBileti';
import { cn } from '@/utils/cn';
import { OpenCard } from './AcikKart';
import type { Ctx } from './baglam';
import { Empty, Rhythm } from './parcalar';
import { START, warningTag, type Place } from './sozler';

// Kartlık: ilgi bekleyen, bugün gelen ve bütün müşteriler. Tasarım: docs/musteriler-tasarim.

const STEP = 120, TILE = 304;

function Tile({ k, ctx, hidden, open }: { k: Client; ctx: Ctx; hidden: boolean; open: (id: string, el: HTMLElement) => void }) {
    const { b } = ctx, line = clientLine(k, b.today, ctx.now), tag = warningTag(k, ctx.hidden);
    return (
        <button type="button" data-id={k.id} data-kay={k.id} className={cn('mk', k.today?.st)} style={hidden ? { visibility: 'hidden' } : undefined}
            onClick={(e) => open(k.id, e.currentTarget)} onContextMenu={(e) => { e.preventDefault(); ctx.more(k, e.currentTarget); }}>
            <span className="mk-u">
                <span><b title={k.name}>{k.name}</b><span>{k.today?.service ?? (k.last ? visitText(k.last) : k.next?.service ?? 'Ziyareti yok')}</span></span>
                {tag && <em>{tag}</em>}
            </span>
            <Rhythm k={k} today={b.today} now={ctx.now} back={165} ahead={35} />
            <span className="mk-a"><b className={line.alert ? 'od' : undefined}>{line.text}</b><span>{habit(k)}</span></span>
        </button>
    );
}

export function Deck({ ctx, book, query, area, place, keep, paused, go }: {
    ctx: Ctx;
    book: Book;
    query: string;
    area: RefObject<HTMLElement | null>;
    place: Place;
    keep: (p: Partial<Place>) => void;
    /** Menü ya da pencere açıkken ok tuşları kartlarda gezmez */
    paused: boolean;
    go: () => void;
}) {
    const { b, openId } = ctx, ref = useRef<HTMLDivElement>(null), finding = !!query.trim();
    const [order, setOrder] = useState<Order>(place.order), [count, setCount] = useState(place.count), [cols, setCols] = useState(4);
    const all = useMemo(() => everyone(b, order), [b, order]), found = useMemo(() => findClients(b, query), [b, query]);
    const need = useMemo(() => needing(b), [b]), today = useMemo(() => comingToday(b), [b]), wroteAny = useMemo(() => written(b).length > 0, [b]);
    const groups = (finding ? [{ key: 'ara', title: 'Bulunan', list: found.slice(0, count), n: found.length }] : [
        { key: 'ilgi', title: 'İlgi bekleyen', list: need.slice(0, Math.max(3, cols)), n: need.length },
        { key: 'bugun', title: 'Bugün', list: today, n: today.length },
        { key: 'hepsi', title: 'Bütün müşteriler', list: all.slice(0, count), n: all.length },
    ]).filter((g) => g.list.length || (g.key === 'ilgi' && wroteAny));
    useSlide(ref, groups.map((g) => g.list.map((k) => k.id).join()).join('|'), `${query}|${order}|${count}|${cols}`);

    useLayoutEffect(() => {
        const el = ref.current!, measure = () => setCols(Math.max(1, Math.floor((el.clientWidth - 48 + 14) / TILE)));
        measure();
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, []);
    // Arama değişince başa döner; içeriden dönünce kaldığı yerden sürer
    const [asked, setAsked] = useState(query);
    if (asked !== query) { setAsked(query); setCount(START.count); }
    const came = useRef(true), [back] = useState(place.top);
    useLayoutEffect(() => { ref.current!.scrollTop = came.current ? back : 0; came.current = false; }, [query, back]);
    useEffect(() => keep({ order, count }), [order, count, keep]);

    // Açılan kart basılan yerden büyür; kapanınca odak aynı karta döner
    const [group, setGroup] = useState<string | null>(null), pressed = useRef<HTMLElement | null>(null), was = useRef<string | null>(null);
    const open = (id: string, el: HTMLElement) => { pressed.current = el; setGroup(el.closest('section')?.dataset.g ?? null); ctx.open(id); };
    const seen = useMemo(() => [...new Map(groups.flatMap((g) => g.list).map((k) => [k.id, k])).values()], [groups]), k = openId ? b.byId.get(openId) : undefined;
    useEffect(() => {
        if (!openId && was.current) {
            const el = pressed.current;
            (el?.isConnected && el.dataset.id === was.current ? el : ref.current?.querySelector<HTMLElement>(`.mk[data-id="${CSS.escape(was.current)}"]`))?.focus({ preventScroll: true });
        }
        was.current = openId;
    }, [openId]);
    useEffect(() => {
        if (openId || paused) return;
        const key = (e: KeyboardEvent) => {
            const way = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key], on = e.target as HTMLElement;
            if (!way || e.metaKey || e.ctrlKey || e.altKey || on.closest?.('textarea, select, [role=radio], [role=menu], [role=dialog]')) return;
            if (on.closest?.('input') && !(e.key === 'ArrowDown' && on.closest('.ara'))) return;
            const l = [...ref.current!.querySelectorAll<HTMLElement>('.mk')], i = l.indexOf(on);
            if (!l.length) return;
            e.preventDefault();
            let n = l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + way[0]))];
            if (i >= 0 && way[1]) {
                // Gruplar farklı uzunlukta: bir alt sıradaki en yakın kart
                const a = on.getBoundingClientRect();
                n = l.map((x) => ({ x, r: x.getBoundingClientRect() })).filter(({ r }) => (way[1] > 0 ? r.top > a.top + 5 : r.top < a.top - 5))
                    .sort((m, o) => Math.abs(m.r.top - a.top) - Math.abs(o.r.top - a.top) || Math.abs(m.r.left - a.left) - Math.abs(o.r.left - a.left))[0]?.x ?? on;
            }
            n.focus({ preventScroll: true });
            n.scrollIntoView({ block: 'nearest' });
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [openId, paused]);

    return (
        <div className="czd">
            <div className="kay" ref={ref}>
                {!groups.length && <Empty text={finding ? `“${query.trim()}” bulunamadı` : 'Henüz müşteri yok'} sub={finding ? 'İsim, telefon, hizmet ya da not yazabilirsin.' : 'Yeni müşteri ile ekleyebilirsin.'} />}
                {groups.map((g) => (
                    <section key={g.key} data-g={g.key}>
                        <header className="g-b">
                            <h3>{g.title} <Digits v={g.n} /></h3>
                            {g.key === 'ilgi' && <button type="button" className="g-git" data-ac="geri" onClick={go}>Geri getirme<ChevronRight size={16} /></button>}
                            {g.key === 'hepsi' && g.n > 8 && (
                                <button type="button" aria-haspopup="menu" onClick={(e) => ctx.menu(e.currentTarget, (Object.keys(ORDER) as Order[]).map((o) => ({ label: ORDER[o], on: o === order, run: () => setOrder(o) })))}>{ORDER[order]}<ChevronDown size={15} /></button>
                            )}
                        </header>
                        {g.list.length ? <div className="izg">{g.list.map((x) => <Tile key={x.id} k={x} ctx={ctx} open={open} hidden={x.id === openId && (group === null || group === g.key)} />)}</div>
                            : <p className="g-yok">Şu an ilgi bekleyen yok.</p>}
                        {(g.key === 'hepsi' || g.key === 'ara') && g.n > g.list.length && <button type="button" className="dgm sess dvm" onClick={() => setCount(count + STEP)}>{Math.min(STEP, g.n - g.list.length)} müşteri daha göster</button>}
                    </section>
                ))}
            </div>
            {k && <OpenCard k={k} ctx={ctx} book={book} area={area} list={seen} group={group} close={() => { ctx.open(null); setGroup(null); }} />}
        </div>
    );
}
