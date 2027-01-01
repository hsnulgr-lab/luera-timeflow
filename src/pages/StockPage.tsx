import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ListChecks, Plus, ShoppingBag } from 'lucide-react';
import { useTheme } from '@/contexts/ThemeContext';
import { useCashEnabled } from '@/hooks/useModules';
import { useProducts } from '@/hooks/useProducts';
import { useReservations } from '@/hooks/useReservations';
import { useShelfWrites } from '@/hooks/useShelfWrites';
import { useStock } from '@/hooks/useStock';
import { Digits, Menu, type MenuItem } from '@/components/paketler/parcalar';
import type { Ask, Ctx } from '@/components/stoklar/baglam';
import { AskBox, Empty, SearchBox } from '@/components/stoklar/parcalar';
import { CountShelf, Receive, Shopping, type ReceiveStart } from '@/components/stoklar/Pencereler';
import { Rack } from '@/components/stoklar/Raf';
import { EditProduct } from '@/components/stoklar/UrunFormu';
import { spring } from '@/lib/operasyonYuz';
import { isoAt, tl } from '@/lib/paketKarti';
import { buildShelf, findProducts, looksLikeBarcode, shopping, summaryParts, worth } from '@/lib/stokRafi';
import { todayISO } from '@/utils/date';
import type { Product } from '@/types';
import { cn } from '@/utils/cn';
import '@/components/stoklar/stoklar.css';

// ── Stoklar ──────────────────────────────────────────────────────────────────
// Raf: her ürün bir kap, acil olan üstte. Elde kalan 074 hareketlerinin toplamı;
// toplamı ve düşümü veritabanı yapar (158). Seansta kullanılan ve Kasa'da satılan
// ürün buradan yazılmaz, kendiliğinden düşer. "Yetecek mi" hesabı lib/stokRafi'de.
// Tasarım: docs/stoklar-tasarim (Raf, kullanıcı seçti 2027-01-01).

const NARROW = 948;
type Job = ({ k: 'mal' } & ReceiveStart) | { k: 'say' } | { k: 'al' } | { k: 'duzenle'; id: string };
type Pop = { from: Element } & ({ items: MenuItem[] } | { ask: Ask });

export function StockPage() {
    const navigate = useNavigate(), { dark } = useTheme(), cash = useCashEnabled();
    const { allProducts, products, isLoading: productsLoading, updateProduct, refetch: refetchProducts } = useProducts();
    const { reservations, settings, isLoading, isSettingsLoading, error: unread, refetch: refetchRows, refetchSettings } = useReservations();
    // Hizmetler ve kapalı günler gelmeden bitiş günü hesaplanmaz; bir kez geldikten sonra tazeleme rafı silmez
    const [settled, setSettled] = useState(!isSettingsLoading);
    if (!settled && !isSettingsLoading) setSettled(true);
    const stock = useStock(), { levels, days, failures, version, isReady, trouble, orgId, refetch, refetchSoon, retryFailures } = stock;

    const refetchServices = useCallback(() => (orgId ? refetchSettings(orgId) : undefined), [orgId, refetchSettings]);
    const writes = useShelfWrites({ stock, updateProduct, refetchProducts, refetchServices }), { balloon, say, undo } = writes;

    // Gece yarısını açık geçiren sayfa yeni güne döner
    const [today, setToday] = useState(todayISO);
    useEffect(() => {
        const timer = setInterval(() => { const now = todayISO(); if (now !== today) { setToday(now); refetchSoon(); } }, 30_000);
        return () => clearInterval(timer);
    }, [today, refetchSoon]);

    const services = useMemo(() => settings.services ?? [], [settings.services]);
    const shelf = useMemo(() => {
        const off = new Set((settings.workingHours ?? []).filter((w) => w.isOff).map((w) => w.day));
        return buildShelf({ products, levels, days, services, rows: reservations, today, closed: (day) => off.has(new Date(`${isoAt(day, today)}T12:00:00`).getDay()) });
    }, [products, levels, days, services, reservations, today, settings.workingHours]);
    const visits = useMemo(() => new Map(reservations.map((r) => [r.id, r])), [reservations]);

    const [openId, setOpenId] = useState<string | null>(null), [day, setDay] = useState<number | null>(null), [query, setQuery] = useState('');
    const [job, setJob] = useState<Job | null>(null), [pop, setPop] = useState<Pop | null>(null), [retrying, setRetrying] = useState(false);
    const closePop = useCallback(() => setPop(null), []), closeJob = useCallback(() => setJob(null), []);
    const open = useCallback((id: string | null) => { setPop(null); setOpenId(id); }, []);
    const pickDay = (d: number | null) => { open(null); setDay(d); };

    const [narrow, setNarrow] = useState(false), root = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const el = root.current;
        if (!el) return;
        const measure = () => setNarrow(el.clientWidth < NARROW);
        measure();
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, []);

    const ctx: Ctx = {
        shelf, services, visits, catalog: allProducts, writes, version, narrow, openId, open, openCash: cash ? () => navigate('/kasa') : undefined,
        menu: (from, items) => setPop({ from, items }),
        ask: (from, ask) => setPop({ from, ask }),
        edit: (p) => setJob({ k: 'duzenle', id: p.id }),
    };
    const receive = (lines: ReceiveStart['lines'] = [], text?: string) => { open(null); setJob({ k: 'mal', lines, query: text }); };
    const editing = job?.k === 'duzenle' ? allProducts.find((p) => p.id === job.id) : undefined;

    /** Aramada Enter: tek ürün kaldıysa açılır, kayıtsız barkod yeni ürüne gider. */
    const enter = () => {
        const q = query.trim(), list = findProducts(shelf.items, q, (i) => i.p), exact = list.filter((i) => i.p.barcode === q), one = exact.length === 1 ? exact[0] : list.length === 1 ? list[0] : null;
        if (one) { setDay(null); setQuery(''); open(one.p.id); return; }
        const aside: Product[] = q ? findProducts(shelf.untracked, q, (p) => p) : [];
        if (!list.length && aside.length === 1) ctx.edit(aside[0]);
        else if (!list.length && !aside.length && looksLikeBarcode(q)) { setQuery(''); receive([], q); }
    };
    const retry = async () => {
        setRetrying(true);
        if (await retryFailures()) say('Malzemeler stoktan düşüldü');
        setRetrying(false);
    };

    // ── Klavye: ⌘Z geri al, Esc kapat, oklar ürün, F ara, M mal geldi, S say; rakam = barkod okuyucu ──
    const keys = useRef<(e: KeyboardEvent) => void>(() => {});
    useLayoutEffect(() => {
        keys.current = (e) => {
            const el = e.target as HTMLElement, page = root.current, typing = !!el.closest?.('input, textarea, select, [contenteditable=true]');
            if (e.defaultPrevented || job || pop || !page) return;
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); void undo(); return; }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const card = page.querySelector('.ack[data-acik]'), box = page.querySelector<HTMLInputElement>('.ust-b .ara input');
            if (e.key === 'Escape') {
                if (el === box) { setQuery(''); el.blur(); }
                else if (card) page.querySelector<HTMLElement>('.prd')?.click();
                else if (day !== null) pickDay(null);
                return;
            }
            if (typing || !shelf.items.length) return;
            const way = card && !el.closest?.('[role=radio]') ? { ArrowRight: 'Sonraki ürün', ArrowLeft: 'Önceki ürün' }[e.key] : undefined;
            if (way) { e.preventDefault(); page.querySelector<HTMLElement>(`.ack [aria-label="${way}"]`)?.click(); return; }
            // Okuyucu rakamları klavye gibi yazar: nerede olunursa olunsun aramaya düşer
            if (/^\d$/.test(e.key)) { open(null); setQuery(''); box?.focus(); return; }
            if (e.key === 'f' || e.key === '/') { e.preventDefault(); open(null); box?.focus(); }
            else if (e.key === 'm') { e.preventDefault(); receive(); }
            else if (e.key === 's') { e.preventDefault(); open(null); setJob({ k: 'say' }); }
        };
    });
    useEffect(() => {
        const key = (e: KeyboardEvent) => keys.current(e);
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);

    // Randevular okunmadan "yeter" denmez: bitecek malı gizlerdi
    const failed = (!isReady && !!trouble) || (!!unread && !reservations.length);
    const ready = !failed && settled && isReady && !(productsLoading && !allProducts.length) && !(isLoading && !reservations.length);
    const any = allProducts.some((p) => p.isActive), buy = ready ? shopping(shelf).length : 0, value = ready ? worth(shelf) : 0, says = summaryParts(shelf).slice(0, narrow ? 2 : 3);
    return (
        <section ref={root} className={cn('rfl', dark && 'koyu', narrow && 'dar')} aria-label="Stoklar" aria-busy={(!ready && !failed) || undefined}>
            <header className="ust-b">
                <div className="ttl"><h1>Stoklar</h1><p>{!ready ? '\u00a0' : any ? <>{says.join(', ')}{value >= 1 && !narrow && says.length < 3 && <span className="dgr">, rafta {tl(value)} değerinde mal</span>}</> : 'Henüz ürün yok'}</p></div>
                {ready && any && <>
                    {buy > 0 && <button type="button" className="dgm sess alb" onClick={() => { open(null); setJob({ k: 'al' }); }}><ShoppingBag size={16} /><span>Alınacaklar</span> <b><Digits v={buy} /></b></button>}
                    {shelf.items.length > 0 && <button type="button" className="dgm sess sab" aria-label="Rafı say" onClick={() => { open(null); setJob({ k: 'say' }); }}><ListChecks size={17} /><span>Rafı say</span></button>}
                    <SearchBox value={query} set={(q) => { setQuery(q); if (openId) open(null); }} enter={enter} />
                    <button type="button" className="dgm ana kss" aria-label="Mal geldi" onClick={() => receive()}><Plus size={17} /><span>Mal geldi</span></button>
                </>}
            </header>
            {ready && failures.length > 0 && (
                <div className="uyr" role="alert"><span><b>{failures.length} seansın malzemesi düşülemedi.</b> O ürünler olduğundan fazla görünüyor.</span><button type="button" className="dgm" disabled={retrying} onClick={() => void retry()}>Yeniden dene</button></div>
            )}
            {failed ? (
                <Empty text="Stok okunamadı" note={trouble === 'missing' ? 'Stok güncellemesi henüz tamamlanmadı.' : 'Ne kadar yeteceği bunsuz hesaplanamıyor.'}><button type="button" className="dgm sess dvm" onClick={() => { void refetch(); void refetchProducts(); if (unread) void refetchRows(); }}>Yeniden dene</button></Empty>
            ) : !ready ? <Empty text="Raf açılıyor" />
                : !any ? (
                    <div className="yz ilk"><b>Rafındaki ürünleri bir kez ekle, gerisini seanslar düşsün</b><p>Ürünü yazarsın, hangi hizmette ne kadar gittiğini seçersin. Seans bitince miktar kendiliğinden azalır, bitmeden haber verir.</p>
                        <button type="button" className="dgm ana kss" onClick={() => receive()}><Plus size={17} />İlk ürünü ekle</button>
                        <span>Excel listen varsa <button type="button" className="bgl" onClick={() => navigate('/settings?tab=data')}>Ayarlar’daki içe aktarmadan</button> hepsini birden alabilirsin.</span></div>
                ) : <Rack ctx={ctx} query={query} day={day} setDay={pickDay} area={root} addNew={(q) => { setQuery(''); receive([], q); }} />}
            {job?.k === 'mal' && <Receive key={`${job.lines.length}/${job.query ?? ''}`} ctx={ctx} start={job} close={closeJob} />}
            {job?.k === 'say' && <CountShelf ctx={ctx} close={closeJob} />}
            {job?.k === 'al' && <Shopping ctx={ctx} close={closeJob} received={(lines) => receive(lines)} />}
            {editing && <EditProduct key={editing.id} p={editing} ctx={ctx} close={closeJob} />}
            {pop && ('items' in pop ? <Menu key={`m${pop.items[0]?.label}`} from={pop.from} items={pop.items} close={closePop} area={root} /> : <AskBox key={`a${pop.ask.title}`} from={pop.from} ask={pop.ask} close={closePop} area={root} />)}
            {balloon && (
                <div key={balloon.n} className="bln" role="status" ref={(el) => {
                    if (!el || el.dataset.in) return;
                    el.dataset.in = '1';
                    spring(el, [{ transform: 'translate(-50%, 24px) scale(.94)', opacity: 0 }, { transform: 'translate(-50%, 0)', opacity: 1 }], 350);
                }}>
                    <span><b>{balloon.text}</b>{balloon.note && <small>{balloon.note}</small>}</span>
                    {balloon.undo && <button type="button" onClick={() => void undo()}>Geri al</button>}
                </div>
            )}
        </section>
    );
}
