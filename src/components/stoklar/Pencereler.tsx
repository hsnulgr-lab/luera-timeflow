import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { Digits } from '@/components/paketler/parcalar';
import { miktarOku, miktarYaz } from '@/lib/miktar';
import { amount, buyPrice, buyUnit, findProducts, fmt, inPacks, isPiece, looksLikeBarcode, packOf, sectionOf, sentence, shopping, toCount, unitCost, unitOf, type Item } from '@/lib/stokRafi';
import type { NewProduct } from '@/hooks/useShelfWrites';
import type { Product } from '@/types';
import { cn } from '@/utils/cn';
import { put, useTicket, type Ctx } from './baglam';
import { Empty, NumberBox, Strip } from './parcalar';
import { Window } from './Pencere';
import { NewProductForm } from './UrunFormu';

/** Alınacaklar: bu hafta bitecek olanlar, iki haftaya yetecek miktarla */
export function Shopping({ ctx, close, received }: { ctx: Ctx; close: () => void; received: (lines: [id: string, n: number][]) => void }) {
    const [typed, setTyped] = useState<Record<string, string>>({});
    const list = shopping(ctx.shelf), first = toCount(ctx.shelf), text = (i: Item) => typed[i.p.id] ?? put(i.buy);
    const full = list.map((i): [Item, number] => [i, miktarOku(text(i)) ?? 0]).filter(([, n]) => n > 0);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(full.map(([i, n]) => `${i.p.name}: ${fmt(n)} ${buyUnit(i.p)}`).join('\n'));
            close();
            ctx.writes.say('Liste kopyalandı', 'Toptancına WhatsApp’tan yapıştırabilirsin.');
        } catch { ctx.writes.say('Liste kopyalanamadı', 'Tarayıcı panoya yazmaya izin vermedi.'); }
    };
    return (
        <Window title="Alınacaklar" note="Bu hafta bitecekler, iki haftaya yetecek miktarla" close={close} foot={
            <div className="sk-is">
                <button type="button" className="dgm" disabled={!full.length} onClick={() => void copy()}>Listeyi kopyala</button>
                <button type="button" className="dgm ana" disabled={!full.length} onClick={() => received(full.map(([i, n]) => [i.p.id, n]))}>Bunlar geldi</button>
            </div>
        }>
            {list.length ? <ul className="sat blk al">{list.map((i) => (
                <li key={i.p.id}><span><b>{i.p.name}</b><span className="od">{sentence(i, ctx.shelf.today)}</span></span>
                    <NumberBox text={text(i)} set={(t) => setTyped((was) => ({ ...was, [i.p.id]: t }))} label={`${i.p.name}, kaç ${buyUnit(i.p)} alınacak`} /><em>{buyUnit(i.p)}</em></li>
            ))}</ul> : <Empty text="Alınacak bir şey yok" note="Bu hafta biten ürün olursa burada görünür." />}
            {first.length > 0 && <p className="ipu">Önce sayılacak: {first.slice(0, 6).map((i) => i.p.name).join(', ')}{first.length > 6 && ` ve ${first.length - 6} ürün daha`}</p>}
        </Window>
    );
}

// ── Mal geldi ───────────────────────────────────────────────────────────────

interface Line { p: Product; text: string; byPack: boolean; price: string; expires: string; fresh?: NewProduct }
export interface ReceiveStart { lines: [id: string, n: number][]; query?: string }

export function Receive({ ctx, start, close }: { ctx: Ctx; start: ReceiveStart; close: () => void }) {
    const { shelf, catalog } = ctx, empty = !catalog.length;
    const line = (p: Product, n = 1, fresh?: NewProduct): Line => ({ p, text: put(n), byPack: !!packOf(p), price: miktarYaz(buyPrice(p)), expires: '', fresh });
    const [lines, setLines] = useState<Line[]>(() => start.lines.flatMap(([id, n]) => { const p = catalog.find((x) => x.id === id); return p ? [line(p, n)] : []; }));
    const [query, setQuery] = useState(''), [fresh, setFresh] = useState<string | null>(start.query ?? (empty ? '' : null)), [extra, setExtra] = useState(false), [busy, setBusy] = useState(false);
    const search = useRef<HTMLInputElement>(null), ticket = useTicket();

    // Listeden kaldırılanlar da bulunur; seçilince malıyla birlikte geri gelir
    const found = useMemo(() => {
        const q = query.trim();
        if (!q) return [];
        const exact = catalog.filter((p) => p.barcode === q);
        return (exact.length ? exact : findProducts(catalog, q, (p) => p).sort((a, b) => Number(b.isActive) - Number(a.isActive))).slice(0, 5);
    }, [catalog, query]);
    const have = (p: Product) => Math.max(0, shelf.byId.get(p.id)?.qty ?? 0);
    const change = (at: number, next: Partial<Line>) => setLines((was) => was.map((l, n) => (n === at ? { ...l, ...next } : l)));
    const add = (p: Product, made?: NewProduct) => {
        setLines((was) => {
            const at = was.findIndex((l) => l.p.id === p.id);
            return at < 0 ? [line(p, 1, made), ...was] : was.map((l, n) => (n === at ? { ...l, text: put((miktarOku(l.text) ?? 0) + 1) } : l));
        });
        setQuery('');
        setFresh(null);
        setTimeout(() => search.current?.focus());
    };
    const addFresh = (n: NewProduct) => add({
        id: crypto.randomUUID(), organizationId: '', name: n.name, price: n.price, isActive: true, createdAt: '', kind: n.kind, unit: n.unit, packName: n.pack?.name, packSize: n.pack?.size, barcode: n.barcode || undefined,
    }, n);

    const total = (l: Line) => Math.round((miktarOku(l.text) ?? 0) * (l.byPack ? packOf(l.p)?.size ?? 1 : 1) * 100) / 100;
    const full = lines.filter((l) => total(l) > 0), unread = lines.some((l) => (l.text.trim() && miktarOku(l.text) === null) || (l.price.trim() && miktarOku(l.price) === null));
    const ready = full.length > 0 && !unread && !busy && fresh === null;
    const save = async () => {
        if (!ready) return;
        setBusy(true);
        const rows = full.map((l) => {
            const price = miktarOku(l.price), paid = price !== null && price !== buyPrice(l.p) ? unitCost(price, packOf(l.p)) : undefined;
            return { productId: l.p.id, name: l.p.name, qty: total(l), cost: paid, expires: l.expires || undefined, fresh: l.fresh, before: l.fresh ? undefined : l.p };
        });
        const ids = ticket(JSON.stringify(rows.map((r) => [r.productId, r.qty, r.cost, r.expires])), rows.length);
        const ok = await ctx.writes.receive(rows.map((r, n) => ({ ...r, id: ids[n] })));
        setBusy(false);
        if (ok) close();
    };
    const buy = shopping(shelf), searching = query.trim() !== '';
    return (
        <Window title="Mal geldi" note="Ürünü yaz ya da barkodunu okut, miktarını gir" close={close} dirty={lines.length > 0 || (fresh !== null && !empty)} foot={<>
            <span className="snc">{unread ? 'Okunamayan bir sayı var' : full.length ? <><Digits v={full.length} /> ürün eklenecek</> : 'Henüz ürün seçmedin'}</span>
            <button type="button" className="dgm ana" disabled={!ready} onClick={() => void save()}>Stoğa ekle</button>
        </>}>
            {fresh === null ? (
                <div className="ara grs"><Search size={16} />
                    <input ref={search} value={query} autoFocus={!start.lines.length} onChange={(e) => setQuery(e.target.value)} placeholder="Ürün adı ya da barkod" aria-label="Eklenecek ürün" onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        if (found[0]) add(found[0]); else if (searching) setFresh(query.trim());
                    }} />
                    {query && <button type="button" aria-label="Temizle" onClick={() => setQuery('')}><X size={14} /></button>}
                </div>
            ) : <NewProductForm query={fresh} services={ctx.services} catalog={catalog} add={addFresh} choose={(p) => add(p)} cancel={() => { setFresh(null); if (empty && !lines.length) close(); }} />}
            {searching && fresh === null && (
                <ul className="sat oner">
                    {found.map((p) => {
                        const i = shelf.byId.get(p.id);
                        return <li key={p.id}><button type="button" onClick={() => add(p)}><span><b>{p.name}</b><span>{!p.isActive ? 'Listeden kaldırılmıştı, geri gelir' : i ? sentence(i, shelf.today) : 'Stoğu tutulmuyordu, tutulmaya başlar'}</span></span><em>{i && i.state !== 'yeni' ? inPacks(p, i.qty) : ''}</em></button></li>;
                    })}
                    <li><button type="button" className="ynb" onClick={() => setFresh(query.trim())}><Plus size={16} /><b>{looksLikeBarcode(query) ? 'Bu barkodla yeni ürün ekle' : `“${query.trim()}” yeni ürün olarak ekle`}</b></button></li>
                </ul>
            )}
            {!searching && lines.length > 0 && (
                <ul className="gln">{lines.map((l, n) => {
                    const { p } = l, pack = packOf(p), unit = unitOf(p), sum = total(l);
                    return (
                        <li key={p.id}>
                            <div className="gln-s">
                                <span><b>{p.name}</b><span>{l.fresh && 'Yeni, '}{sum ? `${amount(p, have(p))} iken ${amount(p, have(p) + sum)} olur` : 'miktarı yaz'}</span></span>
                                <NumberBox text={l.text} set={(t) => change(n, { text: t })} step={l.byPack || isPiece(unit) ? 1 : 10} label={`${p.name} miktarı`} />
                                {pack ? <Strip label="Birim" options={[['k', pack.name], ['b', unit]]} value={l.byPack ? 'k' : 'b'} set={(v) => change(n, { byPack: v === 'k' })} /> : <em>{unit}</em>}
                                <button type="button" className="yuv kck" aria-label={`${p.name} çıkar`} onClick={() => setLines((was) => was.filter((_, x) => x !== n))}><X size={15} /></button>
                            </div>
                            {extra && (
                                <div className="gln-e">
                                    <label><span>Alış fiyatı, 1 {pack?.name ?? unit}</span><input className="gir" inputMode="decimal" value={l.price} placeholder="₺" onChange={(e) => change(n, { price: e.target.value })} /></label>
                                    <label><span>Son kullanma tarihi</span><input className="gir" type="date" value={l.expires} onChange={(e) => change(n, { expires: e.target.value })} /></label>
                                </div>
                            )}
                        </li>
                    );
                })}</ul>
            )}
            {!searching && lines.length > 0 && !extra && <button type="button" className="bgl sol" onClick={() => setExtra(true)}>Alış fiyatı ya da son tarih de gir</button>}
            {!searching && !lines.length && fresh === null && (
                <div className="yok kck-y"><span><b>Gelen ürünleri buraya topla</b><span>Hepsi tek seferde stoğa girer.</span>
                    {buy.length > 0 && <button type="button" className="dgm" onClick={() => setLines(buy.map((i) => line(i.p, i.buy)))}>Alınacakları getir</button>}</span></div>
            )}
        </Window>
    );
}

// ── Rafı say ────────────────────────────────────────────────────────────────

/** Gerçek sayıyı yaz, farkı sistem bulur. Boş bırakılan değişmez. */
export function CountShelf({ ctx, close }: { ctx: Ctx; close: () => void }) {
    const { items } = ctx.shelf, [typed, setTyped] = useState<Record<string, [pack: string, rest: string]>>({}), [busy, setBusy] = useState(false);
    const sections = [...new Set(items.map((i) => sectionOf(i.p)))].sort((a, b) => a.localeCompare(b, 'tr'));
    const [section, setSection] = useState(sections.length > 1 && items.length > 30 ? sections[0] : '');
    // Sayılması gereken üstte; sıra yazarken değişmesin diye açılıştaki hâliyle kalır
    const [order] = useState(() => new Map([...items].sort((a, b) => Number(b.state === 'say' || b.state === 'yeni') - Number(a.state === 'say' || a.state === 'yeni') || sectionOf(a.p).localeCompare(sectionOf(b.p), 'tr') || a.p.name.localeCompare(b.p.name, 'tr')).map((i, n) => [i.p.id, n])));
    const list = items.filter((i) => !section || sectionOf(i.p) === section).sort((a, b) => (order.get(a.p.id) ?? 1e6) - (order.get(b.p.id) ?? 1e6));
    const countOf = (i: Item): number | null => {
        const t = typed[i.p.id];
        if (!t || (!t[0].trim() && !t[1].trim())) return null;
        const packs = t[0].trim() ? miktarOku(t[0]) : 0, rest = t[1].trim() ? miktarOku(t[1]) : 0;
        return packs === null || rest === null ? NaN : Math.round((packs * (packOf(i.p)?.size ?? 1) + rest) * 100) / 100;
    };
    const all = items.map((i): [Item, number | null] => [i, countOf(i)]).filter((x): x is [Item, number] => x[1] !== null);
    const full = all.filter(([, n]) => !Number.isNaN(n)), unread = all.length - full.length, off = full.filter(([i, n]) => i.state !== 'yeni' && n !== i.qty).length;
    const fill = (i: Item, at: 0 | 1, t: string) => setTyped((was) => { const next = [...(was[i.p.id] ?? ['', ''])] as [string, string]; next[at] = t; return { ...was, [i.p.id]: next }; });
    const move = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const l = [...e.currentTarget.closest('.pnc-g')!.querySelectorAll<HTMLInputElement>('input')];
        l[l.indexOf(e.currentTarget) + (e.key === 'ArrowUp' ? -1 : 1)]?.focus();
    };
    const save = async () => {
        if (!full.length || unread || busy) return;
        setBusy(true);
        const ok = await ctx.writes.countAll(full.map(([i, counted]) => ({ i, counted })));
        setBusy(false);
        if (ok) close();
    };
    const box = (i: Item, at: 0 | 1, name: string) => (
        <label><input className="gir" inputMode="decimal" value={typed[i.p.id]?.[at] ?? ''} placeholder="0" aria-label={`${i.p.name}, ${at ? name : `dolu ${name}`}`} onKeyDown={move} onChange={(e) => fill(i, at, e.target.value)} />{name}</label>
    );
    return (
        <Window title="Rafı say" note="Gördüğün sayıyı yaz. Boş bıraktığın ürün değişmez." close={close} dirty={all.length > 0} foot={<>
            <span className="snc">{unread ? 'Okunamayan bir sayı var' : full.length ? <><Digits v={full.length} /> / {items.length} sayıldı{off ? `, ${off} tanesinde fark var` : ''}</> : `${items.length} ürün`}</span>
            <button type="button" className="dgm ana" disabled={!full.length || unread > 0 || busy} onClick={() => void save()}>Sayımı kaydet</button>
        </>}>
            {sections.length > 1 && <Strip label="Bölüm" options={[['', 'Hepsi'], ...sections.map((x): [string, string] => [x, x])]} value={section} set={setSection} />}
            <ul className="sym">{list.map((i) => {
                const n = countOf(i), { p } = i, pack = packOf(p), d = n === null || Number.isNaN(n) ? null : Math.round((n - i.qty) * 100) / 100;
                return (
                    <li key={p.id}><span><b>{p.name}</b><span>{i.state === 'yeni' ? 'Henüz sayılmadı' : `Kayıtta ${inPacks(p, i.qty)}`}</span></span>
                        <span className={cn('frk', (Number.isNaN(n) || (d && i.state !== 'yeni')) && 'od')}>{Number.isNaN(n) ? 'okunamadı' : d === null ? '' : i.state === 'yeni' ? 'ilk sayım' : d === 0 ? 'tuttu' : `${amount(p, Math.abs(d))} ${d < 0 ? 'eksik' : 'fazla'}`}</span>
                        {pack && box(i, 0, pack.name)}{box(i, 1, unitOf(p))}</li>
                );
            })}</ul>
        </Window>
    );
}
