import { useState, type ReactNode } from 'react';
import { MoreHorizontal, X } from 'lucide-react';
import { useStockHistory } from '@/hooks/useStock';
import { miktarOku } from '@/lib/miktar';
import { dayMonth, sayDay } from '@/lib/paketKarti';
import { amount, detail, expiryText, inPacks, isPiece, movementText, packOf, sentence, signed, subtitle, unbound, unitOf, urgent, type Item, type Need } from '@/lib/stokRafi';
import type { StockMovement } from '@/types';
import { put, useTicket, type Ctx } from './baglam';
import { Gauge, Glow, NumberBox, Strip } from './parcalar';

// Ürünün tamamı: ne kadar var, ne zaman biter, nerede kullanılıyor, kim aldı.

const stepOf = (unit: string) => (isPiece(unit) ? 1 : 10);

/** Ekle, çıkar, say: tek yer. Kaydetmeden önce sonucu gösterir. */
function MoveBox({ i, ctx }: { i: Item; ctx: Ctx }) {
    const { p, qty } = i, unit = unitOf(p), pack = packOf(p), fresh = i.state === 'yeni';
    const [kind, setKind] = useState<'ekle' | 'cikar' | 'say'>(fresh || i.state === 'say' ? 'say' : 'ekle');
    const [byPack, setByPack] = useState(true), [waste, setWaste] = useState(false), [typed, setTyped] = useState<string | null>(null), [busy, setBusy] = useState(false);
    const ticket = useTicket(), packed = !!pack && byPack && kind === 'ekle';
    const usual = i.bound.length ? Math.max(1, Math.round(i.bound.reduce((n, b) => n + b.qty, 0) / i.bound.length)) : 1;
    // Yazılmadıysa öneri durur ve kayıttan sonra kendini yeniler: iki kez basınca aynı mal iki kez girmesin diye alınacak miktarı izler
    const text = typed ?? (kind === 'say' ? '' : put(kind === 'cikar' ? usual : pack && !byPack ? i.buy * pack.size : i.buy));
    const pick = (k: typeof kind) => { setKind(k); setTyped(null); };

    const n = miktarOku(text), moved = n === null ? null : kind === 'ekle' ? n * (packed ? pack.size : 1) : kind === 'cikar' ? -n : n - qty;
    const ready = moved !== null && (kind === 'say' || moved !== 0) && !busy;
    const save = async () => {
        if (!ready || n === null || moved === null) return;
        setBusy(true);
        const [id] = ticket(`${kind}|${waste}|${moved}`);
        const ok = kind === 'say' ? await ctx.writes.countAll([{ i, counted: n }])
            : await ctx.writes.move(id, i, kind === 'ekle' ? 'in' : waste ? 'waste' : 'usage', Math.abs(moved), kind === 'ekle' ? `${p.name}: ${packed ? `${put(n)} ${pack.name}` : amount(p, n)} eklendi` : `${p.name}: ${amount(p, n)} çıkarıldı`);
        setBusy(false);
        if (!ok) return;
        ticket('');
        pick(kind === 'say' ? 'ekle' : kind);
    };
    const result = () => {
        if (moved === null) return kind !== 'say' ? 'Miktarı yaz' : fresh ? 'Rafta gördüğün miktarı yaz' : <>Kayıtta {amount(p, qty)}</>;
        if (kind !== 'say') return <>{amount(p, qty)} iken <b>{amount(p, qty + moved)}</b> olur</>;
        if (fresh) return <>İlk sayım, <b>{amount(p, qty + moved)}</b></>;
        return Math.abs(moved) < 0.005 ? 'Kayıtla aynı' : <>Kayıttan <b>{amount(p, Math.abs(moved))} {moved < 0 ? 'eksik' : 'fazla'}</b></>;
    };
    return (
        <div className="hrk">
            <Strip label="Ne yapacaksın" wide options={[['ekle', 'Ekle'], ['cikar', 'Çıkar'], ['say', 'Say']]} value={kind} set={pick} />
            <div className="hrk-s">
                <NumberBox key={kind} text={text} set={setTyped} step={packed ? 1 : stepOf(unit)} label={kind === 'say' ? 'Rafta kaç var' : 'Miktar'} hint={kind === 'say' ? 'Rafta kaç?' : '0'} enter={() => void save()} />
                {kind === 'ekle' && pack ? <Strip label="Birim" options={[['k', pack.name], ['b', unit]]} value={byPack ? 'k' : 'b'} set={(v) => { setByPack(v === 'k'); setTyped(null); }} />
                    : kind === 'cikar' ? <Strip label="Neden" options={[['i', 'İşlemde'], ['f', 'Fire']]} value={waste ? 'f' : 'i'} set={(v) => setWaste(v === 'f')} /> : <em>{unit}</em>}
            </div>
            <div className="hrk-a"><span>{result()}</span><button type="button" className="dgm ana" disabled={!ready} onClick={() => void save()}>{kind === 'ekle' ? 'Ekle' : kind === 'cikar' ? 'Çıkar' : 'Kaydet'}</button></div>
        </div>
    );
}

function NeedRow({ i, need, today }: { i: Item; need: Need; today: string }) {
    const { v, qty, left } = need, missing = i.state !== 'yeni' && left === null;
    return (
        <li className={missing ? 'eks' : undefined}>
            <span><b>{v.service}</b><span>{sayDay(v.day, today)} {v.time}, {v.client}</span></span>
            <em>{i.state === 'yeni' ? amount(i.p, qty) : left === null ? `${amount(i.p, qty)} yok` : left === 0 ? 'son kalan' : `${amount(i.p, left)} kalır`}</em>
        </li>
    );
}

/** Satırın düzeltmesi: seansta gidense seansa, elle girilense kaydın kendisine yazılır. */
function movementMenu(m: StockMovement, i: Item, title: string, ctx: Ctx, from: Element) {
    const undo = { label: 'Geri al', bad: true, run: () => void ctx.writes.correct(m, i, title, 0) };
    // Satış Kasa’nın kaydıdır, buradan değiştirilmez; Kasa’sı kapalı salonda yalnız bilgi verir
    if (m.type === 'sale' || m.paymentId) return ctx.openCash ? ctx.menu(from, [{ label: 'Kasa’yı aç', note: 'Satış oradan geri alınır', run: ctx.openCash }]) : ctx.writes.say('Bu kayıt Kasa’dan gelmiş', 'Satış geri alınınca ürün de stoğa döner.');
    if (m.type === 'count') return ctx.menu(from, [{ ...undo, note: 'Sayımdan önceki miktara döner' }]);
    ctx.menu(from, [
        { label: 'Miktarı düzelt', run: () => ctx.ask(from, { title, note: 'Gerçekte ne kadardı?', value: Math.abs(m.delta), unit: unitOf(i.p), step: 1, run: (n) => void ctx.writes.correct(m, i, title, n) }) },
        { ...undo, note: m.delta < 0 ? 'Miktar stoğa döner' : 'Eklenen miktar çıkar' },
    ]);
}

const FEW = 4, MORE = 40;
function History({ i, ctx }: { i: Item; ctx: Ctx }) {
    const [limit, setLimit] = useState(FEW), { rows, isLoading, failed, isPartial } = useStockHistory({ productId: i.p.id, limit, version: ctx.version });
    if (isLoading || (!rows.length && !failed)) return null;
    return (
        <section className="blm">
            <header><h3>Giren çıkan</h3>{(isPartial || limit > FEW) && <button type="button" className="bgl" onClick={() => setLimit(isPartial ? (limit === FEW ? MORE : limit + MORE) : FEW)}>{!isPartial ? 'Son dördü' : limit === FEW ? 'Hepsi' : 'Daha eskisi'}</button>}</header>
            {failed ? <p className="ipu">Kayıtlar okunamadı.</p> : (
                <ul className="sat cft">{rows.map((m) => {
                    const { title, sub } = movementText(m, m.reservationId ? ctx.visits.get(m.reservationId) : undefined, ctx.shelf.today), text = m.delta === 0 ? 'tuttu' : signed(i.p, m.delta);
                    return (
                        <li key={m.id}><button type="button" aria-haspopup="menu" aria-label={`${title}, ${text}. Düzelt ya da geri al`} onClick={(e) => movementMenu(m, i, title, ctx, e.currentTarget)}>
                            <span><b>{title}</b><span>{sub}</span></span><em className={m.delta > 0 ? 'art' : undefined}>{text}</em>
                        </button></li>
                    );
                })}</ul>
            )}
        </section>
    );
}

/** İki sütun (açık kart) ya da tek sütun (dar ekran) */
export function ProductCard({ i, ctx, side, close }: { i: Item; ctx: Ctx; side?: ReactNode; close?: () => void }) {
    const { p, qty, bound } = i, { today } = ctx.shelf, { writes } = ctx, unit = unitOf(p), bad = urgent(i);
    const more = (from: Element) => ctx.menu(from, [
        { label: 'Ürünü düzenle', note: 'Ad, ölçü, fiyat, alt sınır, barkod', run: () => ctx.edit(p) },
        {
            label: p.expiresOn ? 'Son tarihi değiştir' : 'Son tarih ekle',
            run: () => ctx.ask(from, { kind: 'tarih', title: 'Son kullanma tarihi', note: 'Yaklaşınca burada ve kartta görünür.', value: p.expiresOn ?? '', run: (d) => { if (d !== p.expiresOn) void writes.edit(p, { expiresOn: d }, `${p.name}: son tarihi yazıldı`); } }),
        },
        ...(p.expiresOn ? [{ label: 'Son tarihi sil', run: () => void writes.edit(p, { expiresOn: null }, `${p.name}: son tarihi silindi`) }] : []),
        { label: 'Listeden kaldır', note: 'Geçmişi durur, geri getirilir', bad: true, run: () => void writes.edit(p, { isActive: false }, `${p.name} listeden kaldırıldı`, 'Seanslarda artık düşmez.').then((ok) => { if (ok) ctx.open(null); }) },
    ]);

    const free = ctx.services.filter((s) => !bound.some((b) => b.id === s.id));
    const bindMenu = (from: Element) => ctx.menu(from, free.map((s) => ({
        label: s.name,
        run: () => ctx.ask(from, { title: s.name, note: `Bir seansta ne kadar ${p.name.toLocaleLowerCase('tr')} gidiyor?`, value: isPiece(unit) ? 1 : 10, unit, step: 1, run: (n) => void writes.bind(p, { id: s.id, service: s.name }, n, 0) }),
    })));
    const unpriced = i.sells && !p.price && !bound.length;

    const top = (
        <>
            <div className="sk-kim">
                <div><h2>{p.name}</h2><p>{subtitle(p)}</p></div>
                <button type="button" className="yuv kck" aria-label="Diğer işlemler" aria-haspopup="menu" onClick={(e) => more(e.currentTarget)}><MoreHorizontal size={18} /></button>
                {close && <button type="button" className="yuv kck" aria-label="Kapat" onClick={close}><X size={17} /></button>}
            </div>
            <div className="yet">
                <div><b className={bad ? 'od' : undefined}>{sentence(i, today)}</b>{i.state !== 'yeni' && <b><Glow v={inPacks(p, qty)} /></b>}</div>
                <Gauge at={i.at} urgent={bad} vague={i.day === null && qty > 0} />
                <div><span>{detail(i)}</span></div>
                {i.expires !== null && i.expires <= 45 && <p className="skt">{i.expires <= 0 ? expiryText(i, today) : `Son kullanma tarihi ${dayMonth(i.expires, today)}${i.day !== null && i.day > i.expires ? ', bitmeden geçiyor' : ''}`}</p>}
                {i.low && i.day !== null && i.day < 7 && <p className="skt">Alt sınırın altında, {amount(p, p.threshold ?? 0)}</p>}
            </div>
            <MoveBox i={i} ctx={ctx} />
        </>
    );
    const recipe = (
        <section className="blm">
            <header><h3>{i.sells && !bound.length ? 'Nasıl düşüyor' : 'Hangi hizmette ne kadar gidiyor'}</h3>{free.length > 0 && <button type="button" className="bgl" aria-haspopup="menu" onClick={(e) => bindMenu(e.currentTarget)}>Hizmet bağla</button>}</header>
            {bound.length ? (
                <ul className="sat">{bound.map((b) => (
                    <li key={b.id}><button type="button" onClick={(e) => ctx.ask(e.currentTarget, { title: b.service, note: 'Bir seansta giden miktar. 0 yazarsan bağ kalkar.', value: b.qty, unit, step: 1, run: (n) => void writes.bind(p, b, n, b.qty) })}><b>{b.service}</b><em>{amount(p, b.qty)}</em></button></li>
                ))}</ul>
            ) : unpriced ? <p className="ipu">Satış fiyatı yazılmadı, Kasa’da görünmüyor. <button type="button" className="bgl" onClick={() => ctx.edit(p)}>Fiyat yaz</button></p>
                : <p className="ipu">{i.sells ? 'Kasa’da satılınca kendiliğinden düşer.' : unbound(i) ? 'Bir hizmete bağlarsan her seansta kendiliğinden düşer.' : 'Hizmete bağlı değil, miktarı elle çıkarılıyor.'}</p>}
        </section>
    );
    const first = i.state === 'yeni' ? -1 : i.next.findIndex((x) => x.left === null), hidden = first > 3 ? first - 2 : 0;
    const shown = hidden ? [...i.next.slice(0, 2), i.next[first]] : i.next.slice(0, 4);
    const ahead = shown.length > 0 && (
        <section className="blm">
            <header><h3>Sıradaki seanslar</h3></header>
            <ul className="sat cft">{shown.flatMap((x, n) => [
                ...(hidden && n === 2 ? [<li key="ara" className="ara-s">{hidden} seans daha, hepsine yetiyor</li>] : []),
                <NeedRow key={x.v.id} i={i} need={x} today={today} />,
            ])}</ul>
        </section>
    );
    return side
        ? <div className="sk genis">{side}<div>{top}{recipe}</div><div>{ahead}<History i={i} ctx={ctx} /></div></div>
        : <div className="sk">{top}{ahead}{recipe}<History i={i} ctx={ctx} /></div>;
}
