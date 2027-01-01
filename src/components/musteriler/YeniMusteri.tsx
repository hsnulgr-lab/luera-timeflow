import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { X } from 'lucide-react';
import { spring } from '@/lib/operasyonYuz';
import { bare, typePhone, type Client } from '@/lib/musteriKartligi';
import type { NeredenKey } from '@/lib/nereden';
import { plain } from '@/lib/seansBileti';
import type { Customer } from '@/types';
import { Choice } from './parcalar';
import { ORIGINS } from './sozler';

// Yeni müşteri. Numara yazılırken kayıtlı olan bulunur; ikinci kayıt açılmaz.

export interface NewClient { name: string; phone: string; allergy: string; origin: NeredenKey | null }

export function AddClient({ from, area, list, archived, close, open, restore, add, importList }: {
    from: Element;
    area: RefObject<HTMLElement | null>;
    list: Client[];
    archived: Customer[];
    close: () => void;
    open: (id: string) => void;
    restore: (c: Customer) => void;
    add: (c: NewClient) => Promise<boolean>;
    importList: () => void;
}) {
    const ref = useRef<HTMLFormElement>(null), [name, setName] = useState(''), [phone, setPhone] = useState(''), [allergy, setAllergy] = useState(''), [origin, setOrigin] = useState<NeredenKey | null>(null), [busy, setBusy] = useState(false);
    const n = bare(phone), full = n.length >= 10, same = full ? list.find((k) => bare(k.phone) === n) : undefined, old = full && !same ? archived.find((c) => bare(c.phone) === n) : undefined;
    const twin = !same && !old && name.trim().length > 3 ? list.find((k) => plain(k.name) === plain(name.trim())) : undefined, ok = !same && !old && full && name.trim().length > 1 && !busy;
    useLayoutEffect(() => {
        const el = ref.current!, a = area.current!.getBoundingClientRect(), r = from.getBoundingClientRect(), w = Math.min(420, a.width - 24);
        Object.assign(el.style, { width: `${w}px`, top: `${r.top - a.top}px`, right: `${Math.max(12, a.right - r.right)}px` });
        // Pencere düğmenin içinden büyür
        spring(el, [{ clipPath: `inset(0 0 ${el.offsetHeight - r.height}px ${w - r.width}px round 20px)`, opacity: 0.4 }, { clipPath: 'inset(0 0 0 0 round 24px)', opacity: 1 }], 380);
        el.querySelector('input')?.focus();
    }, [from, area]);
    const save = async () => {
        if (!ok) return;
        setBusy(true);
        if (!await add({ name: name.trim(), phone: phone.trim(), allergy: allergy.trim(), origin })) setBusy(false);
    };
    return (
        <>
            <div className="prd ince" onClick={close} />
            <form ref={ref} className="yni" role="dialog" aria-modal="true" aria-label="Yeni müşteri" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); } }}>
                <header className="m-b"><h3>Yeni müşteri</h3><button type="button" className="yuv kck" aria-label="Kapat" onClick={close}><X size={17} /></button></header>
                <label className="alan"><small>Telefon</small><input className="gir" inputMode="tel" autoComplete="off" value={phone} placeholder="05.." onChange={(e) => setPhone(typePhone(e.target.value))} /></label>
                {same ? (
                    <div className="var"><span><b>{same.name}</b><span>Bu numarayla kayıtlı</span></span><button type="button" className="dgm" onClick={() => { close(); open(same.id); }}>Kartını aç</button></div>
                ) : old ? (
                    <div className="var"><span><b>{old.name}</b><span>Arşivde kayıtlı, geçmişi duruyor</span></span><button type="button" className="dgm" onClick={() => { close(); restore(old); }}>Geri getir</button></div>
                ) : <>
                    <label className="alan"><small>Ad soyad</small><input className="gir" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></label>
                    {twin && <div className="var"><span><b>{twin.name}</b><span>Aynı isimde kayıt var</span></span><button type="button" className="dgm" onClick={() => { close(); open(twin.id); }}>Kartını aç</button></div>}
                    <label className="alan"><small>Alerji</small><input className="gir" autoComplete="off" value={allergy} placeholder="Yoksa boş bırak" onChange={(e) => setAllergy(e.target.value)} /></label>
                    <Choice label="Nereden geldi" options={ORIGINS} value={origin} set={setOrigin} />
                    <div className="sk-is"><button type="submit" className="dgm ana" disabled={!ok}>Kaydet</button></div>
                    <p className="y-l">Müşterilerin bir listede mi? <button type="button" onClick={importList}>Listeden aktar</button></p>
                </>}
            </form>
        </>
    );
}
