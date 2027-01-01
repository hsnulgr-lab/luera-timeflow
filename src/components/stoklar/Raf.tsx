import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { Digits } from '@/components/paketler/parcalar';
import { sayDay } from '@/lib/paketKarti';
import {
    DAY_GROUPS, DAY_GROUP_NAME, FULL, GROUP_NAME, LOOKBACK, dayNumber, dayShelf, dayTitle, detail, endingOn, expiring, expiryText, findProducts, groupOf, inPacks, lasting,
    looksLikeBarcode, mondayOf, sectionOf, sentence, urgent, weekday, weekdayShort, type DayItem, type GroupKey, type Item, type Shelf,
} from '@/lib/stokRafi';
import type { Product } from '@/types';
import { cn } from '@/utils/cn';
import { OpenProduct } from './AcikUrun';
import { useShift, type Ctx } from './baglam';
import { Empty, Glow } from './parcalar';

// Raf: her ürün bir kap. Kabın doluluğu kaç gün yettiğini gösterir; acil olan
// üstte. Üstteki şeritten gün seçilince raf o günün ihtiyacına döner.

function Tile({ i, ctx, of, day }: { i: Item; ctx: Ctx; of?: DayItem; day: number | null }) {
    const { p, qty } = i, { today } = ctx.shelf, fresh = i.state === 'yeni', none = !fresh && (of?.left ?? qty) <= 0, vague = i.day === null && !none && !fresh, dated = !of && !none && expiring(i);
    const fill = vague ? 100 : fresh ? 0 : Math.min(100, Math.max(none ? 0 : 9, ((i.at - Math.max(0, day ?? 0)) / FULL) * 100));
    return (
        <button type="button" className={cn('kpk', (of ? of.group === 'eksik' : urgent(i)) && 'acl', none && 'bos', vague && 'blr', ctx.openId === p.id && 'sakli')} data-id={p.id} data-kay={p.id} onClick={() => ctx.open(p.id)}>
            <span className="kap" aria-hidden="true"><i style={{ height: `${fill}%` }} /></span>
            <span className="k-u"><b>{p.name}</b><span>{fresh && !of ? sectionOf(p) : <Glow v={of ? of.have : inPacks(p, qty)} />}</span></span>
            <span className="k-a"><b>{of ? of.head : sentence(i, today)}</b><span className={dated ? 'od' : undefined}>{of ? of.sub : none ? detail(i) : dated ? expiryText(i, today) : lasting(i)}</span></span>
        </button>
    );
}

/** Stoğu tutulmayan ürün: basınca düzenleme açılır, oradan yeniden tutulur. */
const Untracked = ({ p, ctx }: { p: Product; ctx: Ctx }) => (
    <button type="button" className="kpk tts" data-kay={p.id} onClick={() => ctx.edit(p)}>
        <span className="kap" aria-hidden="true" />
        <span className="k-u"><b>{p.name}</b><span>{sectionOf(p)}</span></span>
        <span className="k-a"><b>Stoğu tutulmuyor</b><span>Azalması izlenmez</span></span>
    </button>
);

/** Yedi günlük şerit. Seçili gün yoksa beyaz parça görünmez. */
function Week({ shelf, from, day, turn, pick }: { shelf: Shelf; from: number; day: number | null; turn: (way: number) => void; pick: (day: number) => void }) {
    const note = (d: number) => {
        const ends = d < 0 ? 0 : endingOn(shelf, d), n = shelf.sessions.get(d) ?? 0;
        return ends ? <i>{ends} biter</i> : !n && shelf.closed(d) ? '–' : `${n} seans`;
    };
    return (
        <div className="hft ince">
            <button type="button" className="yuv kck" aria-label="Önceki hafta" disabled={from - 1 <= -LOOKBACK + 7} onClick={() => turn(-1)}><ChevronLeft size={17} /></button>
            <div className="gnl" role="group" aria-label="Gün">
                <i style={{ transform: `translateX(${Math.min(6, Math.max(0, (day ?? 0) - from)) * 100}%)`, opacity: day === null || day < from || day > from + 6 ? 0 : 1 }} />
                {Array.from({ length: 7 }, (_, n) => from + n).map((d) => (
                    <button key={d} type="button" aria-pressed={d === day} aria-label={dayTitle(d, shelf.today)} className={d === 0 ? 'bgn' : undefined} onClick={() => pick(d)}>
                        <small>{weekdayShort(d, shelf.today)}</small><b>{dayNumber(d, shelf.today)}</b><span>{note(d)}</span>
                    </button>
                ))}
            </div>
            <button type="button" className="yuv kck" aria-label="Sonraki hafta" disabled={from >= 7} onClick={() => turn(1)}><ChevronRight size={17} /></button>
        </div>
    );
}

interface Part { key: string; name: string; rows: { i: Item; of?: DayItem }[] }
const ORDER: GroupKey[] = ['simdi', 'hafta', 'yeni', 'yeter', 'bagsiz'];

export function Rack({ ctx, query, day, setDay, area, addNew }: { ctx: Ctx; query: string; day: number | null; setDay: (d: number | null) => void; area: RefObject<HTMLElement | null>; addNew: (query: string) => void }) {
    const { shelf } = ctx, [from, setFrom] = useState(() => mondayOf(0, shelf.today)), [shown, setShown] = useState(true), [asideShown, setAside] = useState(false);
    const searching = query.trim() !== '', at = searching ? null : day;
    const found = useMemo(() => findProducts(shelf.items, query, (i) => i.p), [shelf, query]);
    const aside = useMemo(() => (at === null ? findProducts(shelf.untracked, query, (p) => p) : []), [shelf, query, at]);
    const parts = useMemo((): Part[] => {
        if (at !== null) {
            const rows = dayShelf(shelf, at);
            return DAY_GROUPS.map((k) => ({ key: k, name: DAY_GROUP_NAME[k][at === 0 ? 0 : 1], rows: rows.filter((r) => r.group === k).map((r) => ({ i: r.i, of: r })) })).filter((g) => g.rows.length);
        }
        return ORDER.map((k) => ({ key: k, name: GROUP_NAME[k], rows: found.filter((i) => groupOf(i) === k).map((i) => ({ i })) })).filter((g) => g.rows.length);
    }, [shelf, found, at]);

    const box = useRef<HTMLDivElement>(null);
    useShift(box, parts.map((g) => `${g.key}:${g.rows.map((r) => r.i.p.id).join()}`).join('|'), `${at}/${query}/${shown}/${asideShown}`);
    useLayoutEffect(() => { if (box.current) box.current.scrollTop = 0; }, [at, query]);

    const open = ctx.openId ? shelf.byId.get(ctx.openId) : undefined, sessions = at === null ? 0 : shelf.sessions.get(at) ?? 0;
    const head = (name: string, n: number, bad = false) => <h3 className={bad ? 'od' : undefined}>{name} <Digits v={n} /></h3>;
    return (
        <div className="czd">
            <Week shelf={shelf} from={from} day={at} turn={(way) => { setFrom(from + way * 7); if (day !== null) setDay(day + way * 7); }} pick={(d) => setDay(day === d ? null : d)} />
            {at !== null && (
                <div className="gn-b"><h2>{sayDay(at, shelf.today)} <span>{weekday(at, shelf.today)}{sessions > 0 && `, ${sessions} seans`}</span></h2><button type="button" className="dgm sess" onClick={() => setDay(null)}>Bütün raf</button></div>
            )}
            <div className="kay" ref={box}>
                {at === null && !parts.length && !aside.length && (looksLikeBarcode(query)
                    ? <Empty text="Bu barkod kayıtlı değil" note="Ürünü bir kez ekle, sonra barkodla bulunur."><button type="button" className="dgm sess dvm" onClick={() => addNew(query.trim())}>Yeni ürün olarak ekle</button></Empty>
                    : searching ? <Empty text={`“${query.trim()}” bulunamadı`} note="Yeni ürünse “Mal geldi” ile ekleyebilirsin." /> : <Empty text="Rafta ürün yok" />)}
                {at !== null && !parts.length && <Empty text={shelf.closed(at) && !sessions ? 'Salon kapalı' : 'Bu gün hareket yok'} />}
                {parts.map((g) => {
                    const folds = g.key === 'yeter' && parts.length > 1, on = !folds || shown;
                    return (
                        <section key={g.key}>
                            {folds ? <button type="button" className="kat" aria-expanded={on} onClick={() => setShown(!shown)}>{head(g.name, g.rows.length)}<ChevronDown size={16} /></button> : head(g.name, g.rows.length, g.key === 'eksik')}
                            {on && <div className="izg">{g.rows.map((r) => <Tile key={r.i.p.id} i={r.i} of={r.of} day={at} ctx={ctx} />)}</div>}
                        </section>
                    );
                })}
                {aside.length > 0 && (
                    <section>
                        <button type="button" className="kat" aria-expanded={asideShown || searching} onClick={() => setAside(!asideShown)}>{head('Stoğu tutulmayan', aside.length)}<ChevronDown size={16} /></button>
                        {(asideShown || searching) && <div className="izg">{aside.map((p) => <Untracked key={p.id} p={p} ctx={ctx} />)}</div>}
                    </section>
                )}
            </div>
            {open && <OpenProduct i={open} ctx={ctx} area={area} list={parts.flatMap((g) => g.rows.map((r) => r.i))} />}
        </div>
    );
}
