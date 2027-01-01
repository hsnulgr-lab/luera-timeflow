import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BookUser, ChevronLeft, Eye, EyeOff, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme } from '@/contexts/ThemeContext';
import { useCustomerHistory } from '@/hooks/useCustomerHistory';
import { useCustomers } from '@/hooks/useCustomers';
import { useCustomerWrites } from '@/hooks/useCustomerWrites';
import { useCashEnabled } from '@/hooks/useModules';
import { useOrgPackages } from '@/hooks/useOrgPackages';
import { useOrgSolo } from '@/hooks/useOrgSolo';
import { useReservations } from '@/hooks/useReservations';
import { useResources } from '@/hooks/useResources';
import { useStaff } from '@/hooks/useStaff';
import { CLEAR, useTicketWrites } from '@/hooks/useTicketWrites';
import { useWhatsApp } from '@/hooks/useWhatsApp';
import { BeautySessionModal } from '@/components/beauty/BeautySessionModal';
import { SUMMARY, type Ctx, type Mode } from '@/components/musteriler/baglam';
import { WinBack } from '@/components/musteriler/GeriGetirme';
import { Deck } from '@/components/musteriler/Kartlik';
import { Empty, SearchBox } from '@/components/musteriler/parcalar';
import { Directory } from '@/components/musteriler/Rehber';
import { START, firstBack, phoneShown, type Place } from '@/components/musteriler/sozler';
import { AddClient, type NewClient } from '@/components/musteriler/YeniMusteri';
import { Menu, type MenuItem } from '@/components/paketler/parcalar';
import { buildClients, comingToday, everyone, firstNameOf, written, type Can, type Client, type Debt } from '@/lib/musteriKartligi';
import { helloLine, statementText } from '@/lib/musteriMesaji';
import { calm, spring } from '@/lib/operasyonYuz';
import { sayDay, tl } from '@/lib/paketKarti';
import { buildBook, jobOf } from '@/lib/seansBileti';
import { commsForSector, profileForSector } from '@/lib/sectorProfiles';
import { evaluateEligibility } from '@/lib/serviceEligibility';
import { advancePatch } from '@/lib/sessionPhase';
import { todayISO } from '@/utils/date';
import { cn } from '@/utils/cn';
import type { Customer } from '@/types';
import '@/components/musteriler/musteriler.css';

// ── Müşteriler · Kartlık (güzellik) ─────────────────────────────────────────
// Her müşterinin kendi gelme düzeni: kim gecikti, kim bugün geliyor, kime
// yazıldı. İçinden Geri getirme ve Rehber açılır. Tasarım:
// docs/musteriler-tasarim. Hesap src/lib/musteriKartligi.ts'te, okuma
// useCustomerHistory'de, kayıt useCustomerWrites'ta (seans adımları
// useTicketWrites'ta), çizim src/components/musteriler altında.
//
// Panel, Kasa, Takvim, Seanslar ve Paketler buraya ?open=<id> ile gelir.

type View = 'kart' | 'rehber' | 'geri';
const TITLE: Record<View, string> = { kart: 'Müşteriler', rehber: 'Rehber', geri: 'Geri getirme' };
const NARROW = 948;
/** Rehber'de liste ile kartın iki sütunu yan yana bundan sonra sığar */
const ROOMY = 1236;

export function BeautyCustomersPage() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const cashOn = useCashEnabled();
    const { dark } = useTheme();
    const { orgId } = useAuth();
    const { packages, refresh, correctRights } = useOrgPackages();
    const { allCustomers, customerById, isArchivedCustomer, addCustomer, updateCustomer, setCustomerArchived, setLoyaltyStamps, markWinback, isLoading: customersLoading, error: customersUnread, refetch: refetchCustomers } = useCustomers();
    const { reservations, settings, isLoading, error: unread, refetch, updateReservation } = useReservations();
    const { resources } = useResources();
    const { staff } = useStaff();
    const { isConnected: waOn, connection: wa } = useWhatsApp();
    const orgSolo = useOrgSolo();
    const today = todayISO();
    const solo = orgSolo === true || staff.filter((s) => s.isActive !== false).length <= 1;

    const [view, setView] = useState<View>('kart');
    // Bağlantıyla gelen müşteri ilk çizimde seçilidir
    const [openId, setOpenId] = useState<string | null>(() => searchParams.get('open'));
    const [arriving, setArriving] = useState(openId);
    useEffect(() => {
        const id = searchParams.get('open');
        if (!id) return;
        // Sayfa açıkken başka müşteriye giden bağlantı da kartını açar
        setView('kart');
        setOpenId(id);
        setArriving(id);
        searchParams.delete('open');
        setSearchParams(searchParams, { replace: true });
    }, [searchParams, setSearchParams]);

    const [mode, setMode] = useState<Mode>(SUMMARY);
    const [query, setQuery] = useState('');
    const [hidden, setHidden] = useState(false);
    const [menu, setMenu] = useState<{ from: Element; items: MenuItem[] } | null>(null);
    const [adding, setAdding] = useState<Element | null>(null);
    const [session, setSession] = useState<Customer | null>(null);
    // null: sayfa henüz ölçülmedi. Bağlantıyla gelen kart, yeri belli olmadan açılmaz
    const [narrow, setNarrow] = useState<boolean | null>(null);
    const [tight, setTight] = useState(false);

    const [clock, setClock] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setClock(new Date()), 30_000);
        return () => clearInterval(timer);
    }, []);
    const now = clock.getHours() * 60 + clock.getMinutes();

    const root = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const el = root.current;
        if (!el) return;
        const measure = () => { setNarrow(el.clientWidth < NARROW); setTight(el.clientWidth < ROOMY); };
        measure();
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, []);

    // ── Kayıtlar ve hesap ────────────────────────────────────────────────────
    const { history, failed: oldUnread, retry, reloadSent } = useCustomerHistory(orgId, today, packages);
    const { pending, held, balloon, say, done, undo, forget, turn, step, finish } = useTicketWrites({
        rows: reservations, today, updateReservation, refresh, correctRights, onSaved: () => undefined,
    });
    const asks = waOn && wa.schedulerOn, reviewUrl = history?.reviewUrl ?? '';
    const can = useMemo((): Can => ({ discount: cashOn, rating: asks || !!reviewUrl, auto: waOn && wa.features.review && (asks || !!reviewUrl) }), [cashOn, asks, reviewUrl, waOn, wa.features.review]);
    const { rows: customers, sending, edit, gift, archive, send } = useCustomerWrites({
        orgId, today, customers: allCustomers, reservations, waOn, asks, updateCustomer, setCustomerArchived, setLoyaltyStamps, markWinback, updateReservation, reloadSent, say, done, forget, turn,
    });
    const rows = useMemo(() => (Object.keys(pending).length ? reservations.map((r) => (pending[r.id] ? { ...r, ...pending[r.id] } : r)) : reservations), [reservations, pending]);
    const plans = useMemo(() => packages.map((p) => (p.id in held ? { ...p, sessionsDone: Math.max(0, held[p.id]) } : p)), [packages, held]);
    const staffById = useMemo(() => new Map(staff.map((s) => [s.id, s.name])), [staff]);
    const book = useMemo(() => {
        const unitById = new Map(resources.map((r) => [r.id, r.name]));
        return buildBook({
            rows, services: settings.services ?? [], customerById, isArchived: isArchivedCustomer, today, solo, units: resources.length > 0, cashOn, sector: settings.sector, plans,
            staffName: (r) => (r.staffId ? staffById.get(r.staffId) ?? r.staffName ?? '' : ''), unitName: (r) => (r.resourceId ? unitById.get(r.resourceId) ?? '' : ''),
        });
    }, [rows, plans, settings.services, settings.sector, customerById, isArchivedCustomer, staffById, resources, today, solo, cashOn]);
    const stamps = useMemo(() => (settings.loyaltyEnabled ? { need: Math.max(1, settings.loyaltyThreshold ?? 10), reward: settings.loyaltyReward || 'Ücretsiz hizmet' } : null), [settings.loyaltyEnabled, settings.loyaltyThreshold, settings.loyaltyReward]);
    const b = useMemo(() => buildClients({
        customers, book, older: history?.older ?? [], services: settings.services ?? [], plans, paid: history?.paid ?? null, ratings: history?.ratings ?? [], stamps,
        sent: sending.length ? [...(history?.sent ?? []), ...sending] : history?.sent ?? [], staffName: (r) => (r.staffId ? staffById.get(r.staffId) ?? '' : ''),
    }), [customers, book, history, settings.services, plans, stamps, sending, staffById]);
    // Ziyaretlerin hepsi okunmadan "gecikti" denmez: son 90 gün de, eskiler de beklenir
    const failed = oldUnread || (!!unread && !reservations.length) || (!!customersUnread && !allCustomers.length);
    const loading = !failed && (!history || (isLoading && !reservations.length) || (customersLoading && !b.list.length));
    const ready = !loading && !failed;
    const archived = useMemo(() => [...customerById.values()].filter((c) => isArchivedCustomer(c.id)), [customerById, isArchivedCustomer]);

    // ── Gezinme ──────────────────────────────────────────────────────────────
    const [place, setPlace] = useState(START), keep = useCallback((p: Partial<Place>) => setPlace((was) => ({ ...was, ...p })), []);
    const move = useRef<{ way: number; focus?: string } | null>(null);
    const firstOf = (v: View): string | null => (v === 'kart' || narrow ? null : v === 'geri' ? firstBack(b) : everyone(b, 'ad')[0]?.id ?? null);
    const open = useCallback((id: string | null) => { setMenu(null); setMode(SUMMARY); setArriving(null); setOpenId(id); }, []);
    /** Kartlık'tan içeri girer ya da geri döner. `id` verilirse Kartlık'ta o müşterinin kartı açılır. */
    const go = (to: View, id?: string) => {
        if (to === view) return;
        if (view === 'kart') keep({ top: root.current?.querySelector('.czd > .kay')?.scrollTop ?? 0 });
        move.current = id ? null : { way: to === 'kart' ? -1 : 1, focus: to === 'kart' ? `[data-ac="${view}"]` : '.grd' };
        setAdding(null);
        setQuery('');
        setView(to);
        open(id ?? firstOf(to));
    };
    useLayoutEffect(() => {
        const m = move.current, el = root.current;
        if (!m || !el) return;
        move.current = null;
        if (m.focus) el.querySelector<HTMLElement>(m.focus)?.focus({ preventScroll: true });
        if (calm()) return;
        for (const part of [el.querySelector('.ttl'), el.children[1]]) if (part) spring(part, [{ transform: `translateX(${m.way * 36}px)`, opacity: 0 }, { opacity: 1, offset: 0.55 }, { transform: 'none', opacity: 1 }], 380);
    }, [view]);
    // Genişlik değişince: geniş ekranda sağ taraf boş kalmaz, dar ekranda liste görünür
    const wasNarrow = useRef(narrow);
    useEffect(() => {
        if (wasNarrow.current !== null && narrow !== null && wasNarrow.current !== narrow && view !== 'kart') open(firstOf(view));
        wasNarrow.current = narrow;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [narrow]);
    /** Yeni ya da bulunan müşterinin kartı; Geri getirme'deyken Kartlık'ta açılır. */
    const show = (id: string) => { setQuery(''); if (view === 'geri') go('kart', id); else open(id); };

    // Bağlantıdaki müşteri arşivdeyse kartı açılmaz, geri getirilebilir
    const lost = arriving && ready && !b.byId.has(arriving) ? arriving : null;
    useEffect(() => {
        if (!lost) return;
        const c = customerById.get(lost);
        if (c && isArchivedCustomer(lost)) done(`${c.name.trim().split(/\s+/)[0]} arşivde`, async () => { const ok = await setCustomerArchived(lost, false); if (ok) setOpenId(lost); return false; }, 'Geçmişi duruyor', { label: 'Geri getir' });
        else if (!customersLoading) say('Müşteri bulunamadı');
        else return;
        setArriving(null);
        setOpenId(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [lost, customersLoading]);

    // ── İşlemler ─────────────────────────────────────────────────────────────
    const advance = (k: Client) => {
        const t = k.today, job = t && jobOf(book, t)?.key, name = firstNameOf(k);
        if (!t || !job) return;
        if (job === 'onayla') void step(t, { status: 'confirmed' }, `${name}, ${sayDay(t.day, today)} ${t.r.startTime} onaylandı`);
        else if (job === 'geldi') void step(t, { ...advancePatch('arrived'), ...(t.r.noShowAt ? { noShowAt: null } : {}) }, `${name} geldi, bekliyor`);
        else if (job === 'al') {
            if (!solo && !t.r.staffId) return say('Önce uzman seç', { note: 'Uzmanı Seanslar’da seçebilirsin.' });
            const verdict = evaluateEligibility(k.c, { name: t.service }, settings.sector);
            if (verdict.blocked) { toast.error('İşlem engelli', { description: verdict.message || 'Karttaki uyarıya bak.' }); return; }
            void step(t, advancePatch('active'), `${name} işleme alındı`);
        } else if (job === 'bitir') void finish(t, advancePatch('completed'), `${name}: işlem bitti${cashOn && t.amount > 0 && !t.paid ? `, ${tl(t.amount)} ödeme bekliyor` : ''}`);
    };
    // Kasa kapalıysa borç satırı da yoktur (buildBook · cashOn)
    const pay = (d: Debt) => navigate(d.planId ? `/kasa?paket=${d.planId}` : `/kasa?reservation=${d.seatId}`);
    const more = (k: Client, from: Element) => {
        const items: MenuItem[] = [], t = k.today, name = firstNameOf(k), closed = !!from.closest('[data-id]'), gone = `${name}: bir adım geri alındı`;
        if (closed) items.push({ label: 'Randevu ver', run: () => setSession(k.c) });
        if (t?.st === 'wait') items.push({ label: 'Geldi’yi geri al', run: () => void step(t, { customerArrivedAt: CLEAR }, gone) });
        if (t?.st === 'act') items.push({ label: t.arrived === undefined ? 'İşleme almayı geri al' : 'Beklemeye geri al', run: () => void step(t, { arrivedAt: CLEAR, serviceEndedAt: CLEAR }, gone) });
        if (t && !closed) items.push({ label: 'Sonraki randevuyu ver', run: () => setSession(k.c) });
        const seat = t ?? k.next;
        if (seat) items.push({ label: 'Randevusunu aç', note: `${sayDay(seat.day, today)} ${seat.r.startTime}`, run: () => navigate(`/reservations?open=${seat.id}`) });
        if (k.phone) items.push({ label: 'Ara', note: phoneShown(k, hidden), run: () => { window.location.href = `tel:${k.c.phone}`; } });
        if (closed && k.debts.length) items.push({ label: 'Kasa’da aç', note: `${tl(k.debts.reduce((n, d) => n + d.amount, 0))} ödenmedi`, run: () => pay(k.debts[0]) });
        items.push({ label: 'Paket sat', run: () => navigate(`/packages?sat=${k.id}`) });
        if (!closed && k.account && !hidden && cashOn) items.push({ label: 'Hesap özeti yaz', note: 'Paketlerinin hesabı', run: () => setMode({ k: 'mesaj', draft: statementText(helloLine(k.name, ctx.comms), k.account!) }) });
        items.push({ label: 'Arşive al', note: 'Geçmişi silinmez', bad: true, run: () => void archive(k, true, seat ? 'Randevusu iptal olmaz' : undefined).then((ok) => { if (ok && view !== 'geri') setOpenId((id) => (id === k.id ? firstOf(view) : id)); }) });
        setMenu({ from, items });
    };
    const ctx: Ctx = {
        b, now, openId: ready && narrow !== null ? openId : null, narrow: !!narrow, tight, hidden, mode, waOn, can, asks, reviewUrl, businessName: settings.businessName, comms: commsForSector(settings.sector),
        bookingUrl: history?.slug ? `${window.location.origin}/book/${history.slug}` : '', rebookNote: settings.rebookNote ?? '',
        skins: (profileForSector(settings.sector).customFieldTemplates ?? []).find((f) => f.key === 'cilt_tipi')?.options ?? [],
        open, setMode, more, edit, pay, go: navigate, step: advance,
        menu: (from, items) => setMenu({ from, items }),
        book: (k) => setSession(k.c),
        gift: (k) => { if (stamps) gift(k, stamps.need); },
        send: (k, kind, text, offer) => { send(k, kind, text, offer); if (view !== 'geri' || root.current?.querySelector('.ack')) setMode(SUMMARY); },
    };
    const add = async (n: NewClient): Promise<boolean> => {
        const c = await addCustomer({ name: n.name, phone: n.phone, email: '', notes: '', origin: n.origin, ...(n.allergy ? { customFields: { alerji: n.allergy } } : {}) });
        if (!c) return false;
        setAdding(null);
        done(`${n.name.split(/\s+/)[0]} eklendi`, async () => { const ok = await setCustomerArchived(c.id, true); if (ok) setOpenId((id) => (id === c.id ? null : id)); return ok; });
        show(c.id);
        return true;
    };

    // ── Klavye: ⌘Z geri al, Esc kapat, oklar müşteri, F ara, N yeni, M mesaj ──
    const keys = useRef<(e: KeyboardEvent) => void>(() => {});
    useLayoutEffect(() => {
        keys.current = (e) => {
            const el = e.target as HTMLElement, typing = !!el.closest?.('input, textarea, select, [contenteditable=true]'), page = root.current;
            if (e.defaultPrevented || session || menu || adding || !page) return;
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); void undo(); return; }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            const card = page.querySelector('.ack[data-acik]'), searching = !!el.closest?.('.ara');
            if (e.key === 'Escape') {
                if (searching) { setQuery(''); el.blur(); }
                else if (mode.k !== 'ozet') setMode(SUMMARY);
                else if (card) page.querySelector<HTMLElement>('.prd')?.click();
                else if (narrow && openId) open(null);
                else if (view !== 'kart') go('kart');
                return;
            }
            if (card && !typing) {
                const way = { ArrowRight: 'Sonraki müşteri', ArrowLeft: 'Önceki müşteri' }[e.key];
                if (way) { e.preventDefault(); page.querySelector<HTMLElement>(`.ack [aria-label="${way}"]`)?.click(); return; }
            }
            const down = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
            if (down && view !== 'kart' && !card && (!typing || searching) && !el.closest?.('[role=radio]')) {
                const l = [...page.querySelectorAll<HTMLElement>('.lst [data-id]')], i = l.findIndex((x) => x.dataset.id === openId);
                if (!l.length) return;
                e.preventDefault();
                const n = l[Math.max(0, Math.min(l.length - 1, i + down))];
                if (n.dataset.id !== openId) open(n.dataset.id!);
                n.scrollIntoView({ block: 'nearest' });
                return;
            }
            if (searching && e.key === 'Enter') {
                const n = page.querySelector<HTMLElement>('.kay [data-id]');
                if (n) { e.preventDefault(); el.blur(); n.click(); }
                return;
            }
            if (typing) return;
            if (e.key === 'f' || e.key === '/') { e.preventDefault(); page.querySelector<HTMLInputElement>('.ara input')?.focus(); }
            else if (e.key === 'n') { e.preventDefault(); setAdding(page.querySelector('.ust-b .kss')); }
            else if (e.key === 'm' && openId && (card || view === 'rehber')) { e.preventDefault(); setMode(mode.k === 'mesaj' ? SUMMARY : { k: 'mesaj' }); }
        };
    });
    useEffect(() => {
        const key = (e: KeyboardEvent) => keys.current(e);
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);

    const closeMenu = useCallback(() => setMenu(null), []);
    const sub = useMemo(() => {
        const n = b.list.length, coming = comingToday(b).length, wrote = written(b), back = wrote.filter((x) => x.came).length;
        if (view === 'geri') return wrote.length ? `Son 45 günde ${wrote.length} kişiye yazıldı, ${back} kişi geldi` : 'Son 45 günde kimseye yazılmadı';
        return view === 'kart' && coming ? `${n} müşteri, bugün ${coming} randevu` : `${n} müşteri`;
    }, [b, view]);
    return (
        <>
            <section ref={root} className={cn('mst', dark && 'koyu', narrow ? 'dar' : tight && 'orta')} data-b={view} aria-label={TITLE[view]} aria-busy={loading || undefined}>
                <header className="ust-b">
                    {view !== 'kart' && <button type="button" className="yuv grd" aria-label="Müşteriler’e dön" title="Müşteriler’e dön" onClick={() => go('kart')}><ChevronLeft size={20} /></button>}
                    <div className="ttl"><h1>{TITLE[view]}</h1><p>{ready ? sub : '\u00a0'}</p></div>
                    {view === 'kart' && <button type="button" className="dgm sess rhd" data-ac="rehber" aria-label="Rehberi aç" disabled={!ready} onClick={() => go('rehber')}><BookUser size={17} /><span>Rehber</span></button>}
                    <button type="button" className="yuv gzl" aria-pressed={hidden} aria-label="Ortak ekran: telefon, sağlık ve notları gizle" title={hidden ? 'Ortak ekran açık' : 'Ortak ekran: telefon, sağlık ve notları gizle'}
                        onClick={() => { setHidden(!hidden); if (mode.k === 'bilgi') setMode(SUMMARY); }}>{hidden ? <EyeOff size={17} /> : <Eye size={17} />}</button>
                    <SearchBox value={query} set={(q) => { setQuery(q); if (view === 'kart' && openId) open(null); }} />
                    <button type="button" className="dgm ana kss" style={adding ? { visibility: 'hidden' } : undefined} aria-label="Yeni müşteri" onClick={(e) => setAdding(e.currentTarget)}><Plus size={17} /><span>Yeni müşteri</span></button>
                </header>
                {failed ? (
                    <div className="yok"><span><b>Müşteriler okunamadı</b><span>Kimin geciktiği bunsuz hesaplanamıyor.</span><button type="button" className="dgm sess dvm" onClick={() => { retry(); if (unread) void refetch(); if (customersUnread) refetchCustomers(); }}>Yeniden dene</button></span></div>
                ) : loading ? <Empty text="Müşteriler açılıyor" />
                    : view === 'kart' ? <Deck ctx={ctx} book={book} query={query} area={root} place={place} keep={keep} paused={!!session || !!menu || !!adding} go={() => go('geri')} />
                        : view === 'rehber' ? <Directory ctx={ctx} book={book} query={query} /> : <WinBack ctx={ctx} book={book} query={query} area={root} />}
                {adding && (
                    <AddClient from={adding} area={root} list={b.list} archived={archived} close={() => setAdding(null)} open={show} add={add} importList={() => navigate('/settings?tab=data')}
                        restore={(c) => void archive(c, false).then((ok) => { if (ok) show(c.id); })} />
                )}
                {menu && <Menu key={menu.items[0]?.label} {...menu} close={closeMenu} area={root} />}
                {balloon && (
                    <div key={balloon.n} className="bln" role="status" ref={(el) => {
                        if (!el || el.dataset.in) return;
                        el.dataset.in = '1';
                        spring(el, [{ transform: 'translate(-50%, 24px) scale(.94)', opacity: 0 }, { transform: 'translate(-50%, 0)', opacity: 1 }], 350);
                    }}>
                        <span><b>{balloon.text}</b>{balloon.note && <small>{balloon.note}</small>}</span>
                        {balloon.undo && <button type="button" onClick={() => void undo()}>{balloon.label ?? 'Geri al'}</button>}
                    </div>
                )}
            </section>
            {session && <BeautySessionModal customer={session} onClose={() => setSession(null)} onCreated={() => { setSession(null); void refresh(); }} />}
        </>
    );
}
