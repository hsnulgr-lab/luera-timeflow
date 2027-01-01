import { useState } from 'react';
import { miktarOku, miktarYaz } from '@/lib/miktar';
import { buyPrice, isPiece, packOf, sectionOf, sellsIn, unitCost, unitOf, type Pack } from '@/lib/stokRafi';
import type { NewProduct } from '@/hooks/useShelfWrites';
import type { ProductPatch } from '@/hooks/useProducts';
import type { Product, ProductKind, Service } from '@/types';
import { put, type Ctx } from './baglam';
import { NumberBox, Strip } from './parcalar';
import { Window } from './Pencere';

// Ürünün bilgileri: yeni ürün (Mal geldi içinde) ve düzenleme penceresi.

const LOOSE = 'Tek tek';
const PACKS = [LOOSE, 'şişe', 'tüp', 'kutu', 'paket', 'kavanoz'];
const UNITS = ['ml', 'gr', 'adet', 'çift'];
const USES: [ProductKind, string][] = [['consumable', 'İşlemde kullanıyorum'], ['retail', 'Müşteriye satıyorum']];
const pairs = (list: string[], own?: string) => (own && !list.includes(own) ? [...list, own] : list).map((x): [string, string] => [x, x]);
const fold = (s: string) => s.trim().toLocaleLowerCase('tr');

/** Kap ve içindeki miktar. Ölçü, hareketi olan üründe değişmez: eski kayıtlar başka ölçüyle okunurdu. */
function PackFields({ pack, setPack, size, setSize, unit, setUnit }: { pack: string; setPack: (v: string) => void; size: string; setSize: (v: string) => void; unit: string; setUnit?: (v: string) => void }) {
    return (
        <>
            <div><span>Nasıl alıyorsun?</span><Strip label="Nasıl alınıyor" options={pairs(PACKS, pack)} value={pack} set={setPack} /></div>
            {pack !== LOOSE && (
                <div><span>1 {pack} içinde ne kadar var?</span><div className="hrk-s">
                    <NumberBox text={size} set={setSize} step={isPiece(unit) ? 1 : 10} label={`Bir ${pack} içindeki miktar`} />
                    {setUnit ? <Strip label="Ölçü" options={pairs(UNITS, unit)} value={unit} set={setUnit} /> : <em>{unit}</em>}
                </div></div>
            )}
        </>
    );
}

export function NewProductForm({ query, services, catalog, add, choose, cancel }: { query: string; services: Service[]; catalog: Product[]; add: (n: NewProduct) => void; choose: (p: Product) => void; cancel: () => void }) {
    const scanned = /^\d{6,}$/.test(query);
    const [name, setName] = useState(scanned ? '' : query), [barcode, setBarcode] = useState(scanned ? query : ''), [kind, setKind] = useState<ProductKind>('consumable'), [price, setPrice] = useState('');
    const [pack, setPack] = useState('şişe'), [size, setSize] = useState('500'), [unit, setUnit] = useState('ml'), [bound, setBound] = useState<Record<string, string>>({});
    const loose = pack === LOOSE, sells = kind === 'retail', measure = loose ? 'adet' : unit, held = miktarOku(size) ?? 0, cost = miktarOku(price);
    const twin = name.trim() ? catalog.find((p) => fold(p.name) === fold(name)) : undefined;
    const lines = sells ? [] : Object.entries(bound).map(([service, t]) => ({ service, qty: miktarOku(t) }));
    const ready = name.trim() && !twin && (loose || held > 0) && (!sells || !price.trim() || cost !== null) && lines.every((l) => l.qty !== null);
    const save = () => {
        if (!ready) return;
        add({
            name: name.trim(), kind, unit: measure, pack: loose ? null : { name: pack, size: held }, price: sells ? cost ?? 0 : 0, barcode: barcode.trim(),
            bound: lines.flatMap((l) => (l.qty ? [{ service: l.service, qty: l.qty }] : [])),
        });
    };
    return (
        <div className="ynu">
            <label><span>Ürünün adı</span><input className="gir" value={name} autoFocus onChange={(e) => setName(e.target.value)} placeholder="örn. Papatya toniği" /></label>
            {twin && <p className="ipu">Bu adla bir ürün var. <button type="button" className="bgl" onClick={() => choose(twin)}>Onu seç</button></p>}
            {barcode && <label><span>Barkod</span><input className="gir" inputMode="numeric" value={barcode} onChange={(e) => setBarcode(e.target.value)} /></label>}
            <div><span>Ne için alıyorsun?</span><Strip label="Ne için" options={USES} value={kind} set={(k) => { setKind(k); if (k === 'retail') setPack(LOOSE); }} /></div>
            <PackFields pack={pack} setPack={setPack} size={size} setSize={setSize} unit={unit} setUnit={setUnit} />
            {sells && <label><span>Satış fiyatı. Kasa’da bu fiyatla görünür.</span><input className="gir" inputMode="decimal" value={price} placeholder="₺" onChange={(e) => setPrice(e.target.value)} /></label>}
            {!sells && services.length > 0 && (
                <div><span>Hangi hizmette kullanılıyor? Seans bitince bu kadarı düşer.</span>
                    <div className="cip">{services.map((s) => (
                        <button key={s.id} type="button" aria-pressed={s.id in bound} onClick={() => setBound((was) => {
                            const next = { ...was };
                            if (s.id in next) delete next[s.id]; else next[s.id] = isPiece(measure) ? '1' : '10';
                            return next;
                        })}>{s.name}</button>
                    ))}</div>
                    {Object.keys(bound).length > 0 && <ul className="bgs">{services.filter((s) => s.id in bound).map((s) => (
                        <li key={s.id}><b>{s.name}</b><NumberBox text={bound[s.id]} set={(t) => setBound((was) => ({ ...was, [s.id]: t }))} label={`${s.name}, seans başına`} /><em>{measure}</em></li>
                    ))}</ul>}
                </div>
            )}
            <div className="ynu-a"><button type="button" className="dgm" onClick={cancel}>Vazgeç</button><button type="button" className="dgm ana" disabled={!ready} onClick={save}>Listeye ekle</button></div>
        </div>
    );
}

export function EditProduct({ p, ctx, close }: { p: Product; ctx: Ctx; close: () => void }) {
    const was = packOf(p), i = ctx.shelf.byId.get(p.id), used = !!i && (i.state !== 'yeni' || i.bound.length > 0) || p.tracksStock === false;
    const [name, setName] = useState(p.name), [kind, setKind] = useState<ProductKind>(sellsIn(p) ? 'retail' : 'consumable'), [section, setSection] = useState(p.category ?? '');
    const [pack, setPack] = useState(was?.name ?? LOOSE), [size, setSize] = useState(was ? put(was.size) : '500'), [unit, setUnit] = useState(unitOf(p));
    const [cost, setCost] = useState<string | null>(null), [price, setPrice] = useState(miktarYaz(p.price)), [low, setLow] = useState(miktarYaz(p.threshold)), [barcode, setBarcode] = useState(p.barcode ?? '');
    const [tracks, setTracks] = useState(p.tracksStock !== false), [busy, setBusy] = useState(false);

    const loose = pack === LOOSE, held = miktarOku(size), next: Pack | null = loose ? null : { name: pack, size: held ?? 0 };
    // Alış fiyatı kap başına yazılır, birim başına saklanır. Yazılmadıysa kap değişince kendisi değişir.
    const known = buyPrice({ ...p, packName: next?.name, packSize: next?.size || undefined });
    const read = (t: string) => (t.trim() ? miktarOku(t) : 0);
    const costs = cost === null ? undefined : read(cost), sale = read(price), least = read(low);
    const sells = kind === 'retail', bad = !name.trim() || (!loose && !held) || costs === null || (sells && sale === null) || (tracks && least === null);
    const patch = (): ProductPatch => {
        const all: ProductPatch = {
            name: name.trim(), kind, category: section.trim(), unit, packName: next?.name ?? null, packSize: next?.size ?? null, barcode: barcode.trim() || null, tracksStock: tracks,
            ...(costs !== undefined && costs !== null && { cost: unitCost(costs, next) }), ...(sells && { price: sale ?? 0 }), ...(tracks && { threshold: least ?? 0 }),
        };
        const old: ProductPatch = { ...p, kind: sellsIn(p) ? 'retail' : 'consumable', category: p.category ?? '', unit: unitOf(p), packName: was?.name ?? null, packSize: was?.size ?? null, barcode: p.barcode ?? null, tracksStock: p.tracksStock !== false, cost: p.cost ?? 0, threshold: p.threshold ?? 0 };
        return Object.fromEntries(Object.entries(all).filter(([k, v]) => v !== old[k as keyof ProductPatch])) as ProductPatch;
    };
    const change = patch(), changed = Object.keys(change).length > 0;
    const save = async () => {
        if (bad || busy) return;
        if (!changed) return close();
        setBusy(true);
        const ok = await ctx.writes.edit(p, change, `${name.trim()} güncellendi`);
        setBusy(false);
        if (ok) close();
    };
    const sections = [...new Set(ctx.catalog.filter((x) => x.isActive && x.category?.trim()).map((x) => x.category!.trim()))].sort((a, b) => a.localeCompare(b, 'tr')).slice(0, 10);
    return (
        <Window title="Ürünü düzenle" note={sectionOf(p)} close={close} dirty={changed} foot={<><span className="snc">{bad ? 'Eksik ya da okunamayan alan var' : changed ? 'Kaydedilmedi' : 'Değişiklik yok'}</span><button type="button" className="dgm ana" disabled={bad || !changed || busy} onClick={() => void save()}>Kaydet</button></>}>
            <div className="ynu dzn">
                <label><span>Ürünün adı</span><input className="gir" value={name} onChange={(e) => setName(e.target.value)} /></label>
                <div><span>Ne için alıyorsun?</span><Strip label="Ne için" options={USES} value={kind} set={setKind} /></div>
                <PackFields pack={pack} setPack={setPack} size={size} setSize={setSize} unit={unit} setUnit={used ? undefined : setUnit} />
                {loose && !used && <div><span>Ölçüsü</span><Strip label="Ölçü" options={pairs(UNITS, unit)} value={unit} set={setUnit} /></div>}
                <div className="gln-e">
                    <label><span>Alış fiyatı, 1 {loose ? unit : pack}</span><input className="gir" inputMode="decimal" value={cost ?? miktarYaz(known)} placeholder="₺" onChange={(e) => setCost(e.target.value)} /></label>
                    {sells && <label><span>Satış fiyatı</span><input className="gir" inputMode="decimal" value={price} placeholder="₺" onChange={(e) => setPrice(e.target.value)} /></label>}
                    <label><span>Alt sınır, {unit}. Altına inince uyarır.</span><input className="gir" inputMode="decimal" value={low} placeholder="Yok" disabled={!tracks} onChange={(e) => setLow(e.target.value)} /></label>
                    <label><span>Barkod</span><input className="gir" inputMode="numeric" value={barcode} placeholder="Okut ya da yaz" onChange={(e) => setBarcode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></label>
                </div>
                <div><label><span>Bölüm</span><input className="gir" value={section} placeholder={sells ? 'Satılık' : 'Genel'} onChange={(e) => setSection(e.target.value)} /></label>
                    {sections.length > 0 && <div className="cip">{sections.map((x) => <button key={x} type="button" aria-pressed={fold(section) === fold(x)} onClick={() => setSection(fold(section) === fold(x) ? '' : x)}>{x}</button>)}</div>}
                </div>
                <div><span>{tracks ? 'Seans ve satışla kendiliğinden düşer.' : 'Azalması izlenmez, rafta en altta durur.'}</span><Strip label="Stoğu tutulsun mu" options={[['evet', 'Stoğu tutulsun'], ['hayir', 'Tutulmasın']]} value={tracks ? 'evet' : 'hayir'} set={(v) => setTracks(v === 'evet')} /></div>
            </div>
        </Window>
    );
}
