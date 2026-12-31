import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme } from '@/contexts/ThemeContext';
import { useCustomers } from '@/hooks/useCustomers';
import { useCashEnabled } from '@/hooks/useModules';
import { useOlderSessions } from '@/hooks/useOlderSessions';
import { useOrgPackages } from '@/hooks/useOrgPackages';
import { useOrgSolo } from '@/hooks/useOrgSolo';
import { useReservations } from '@/hooks/useReservations';
import { useResources } from '@/hooks/useResources';
import { useStaff } from '@/hooks/useStaff';
import { useStaffTimeOff } from '@/hooks/useStaffTimeOff';
import { CLEAR, firstName, useTicketWrites, type Patch } from '@/hooks/useTicketWrites';
import { useWhatsApp } from '@/hooks/useWhatsApp';
import { supabase } from '@/lib/supabase';
import { BeautySessionModal } from '@/components/beauty/BeautySessionModal';
import { Digits, Menu, type MenuItem } from '@/components/paketler/parcalar';
import { OLDEST_DAY, TicketDeck } from '@/components/seanslar/BiletDestesi';
import { DayTimePicker } from '@/components/seanslar/GunSaat';
import type { TicketActions } from '@/components/seanslar/SeansKarti';
import {
    buildBook, canPlanNext, choicesFor, freeOf, isOpen, jobOf, lower, matchPlan, matchesPerson, needsOf, openSlots, usedPlusPlanned, waitingList, weekday,
    type JobKey, type Slot, type Ticket,
} from '@/lib/seansBileti';
import { toHM } from '@/lib/cizelge';
import { spring } from '@/lib/operasyonYuz';
import { dayMonth, dayOff, isoAt, sayDay, tl } from '@/lib/paketKarti';
import { hasWa, waLink } from '@/lib/phone';
import { commsForSector } from '@/lib/sectorProfiles';
import { evaluateEligibility } from '@/lib/serviceEligibility';
import { advancePatch } from '@/lib/sessionPhase';
import { buildCancelMessage } from '@/services/waTemplates';
import { sendWhatsApp } from '@/services/whatsapp';
import { todayISO } from '@/utils/date';
import { cn } from '@/utils/cn';
import type { Customer } from '@/types';
import '@/components/seanslar/seanslar.css';

// ── Seanslar · Bilet (güzellik ve estetik) ──────────────────────────────────
// Günün akışı burada yürür: onay → geldi → işlem → bitti → hak ya da ödeme.
// Tasarım: docs/seanslar-tasarim. Ödeme burada ALINMAZ; hesap Kasa'da açılır.
// Hesap src/lib/seansBileti.ts'te, kayıtlar useTicketWrites'ta, çizim
// src/components/seanslar altında.

const CANCEL_NOTICE_MS = 8000;   // iptal haberi geri alma süresi dolunca gider
const NARROW = 948;
const MAX_FOUND = 20;            // aramada eski seansları okunacak en çok müşteri

export function BeautyReservationsPage() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const cashOn = useCashEnabled();
    const { dark } = useTheme();
    const { orgId } = useAuth();
    const { packages, refresh, correctRights } = useOrgPackages();
    const { allCustomers, customerById, isArchivedCustomer } = useCustomers();
    const { reservations, settings, isLoading, updateReservation, deleteReservation, fetchReservationById } = useReservations();
    const { resources } = useResources();
    const { staff } = useStaff();
    const { timeOff } = useStaffTimeOff();
    const { isConnected: waOn } = useWhatsApp();
    const orgSolo = useOrgSolo();
    const today = todayISO();
    const solo = orgSolo === true || staff.filter((s) => s.isActive !== false).length <= 1;

    // Derin bağlantı: /reservations?date=… ya da ?open=…
    const [day, setDay] = useState(() => { const d = searchParams.get('date'); return d && /^\d{4}-\d\d-\d\d$/.test(d) ? Math.max(OLDEST_DAY, dayOff(d, today)) : 0; });
    const [openId, setOpenId] = useState<string | null>(() => searchParams.get('open'));
    const [arriving, setArriving] = useState(openId);   // günü bilinmeyen bağlantı
    useEffect(() => {
        if (!searchParams.has('date') && !searchParams.has('open')) return;
        searchParams.delete('date');
        searchParams.delete('open');
        setSearchParams(searchParams, { replace: true });
    }, [searchParams, setSearchParams]);

    const [query, setQuery] = useState('');
    const [waiting, setWaiting] = useState(false);
    const [menu, setMenu] = useState<{ from: Element; items: MenuItem[] } | null>(null);
    const [moving, setMoving] = useState<{ id: string; from: Element } | null>(null);
    const [session, setSession] = useState<{ customer: Customer | null; date?: string; planId?: string } | null>(null);
    // null: sayfa henüz ölçülmedi. Bağlantıyla gelen bilet, yeri belli olmadan açılmaz
    const [narrow, setNarrow] = useState<boolean | null>(null);

    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 30_000);
        return () => clearInterval(timer);
    }, []);
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const root = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const el = root.current;
        if (!el) return;
        const measure = () => setNarrow(el.clientWidth < NARROW);
        measure();
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, []);

    // ── Seanslar: liste, okunan eskiler ve kaydı süren işlemler ──────────────
    const openCustomer = reservations.find((r) => r.id === openId)?.customerId ?? '';
    const lookUp = useMemo(() => {
        const found = query.trim().length < 3 ? [] : allCustomers.filter((c) => matchesPerson(c.name, c.phone, query));
        return [openCustomer, ...(found.length <= MAX_FOUND ? found.map((c) => c.id) : [])].filter(Boolean);
    }, [openCustomer, query, allCustomers]);
    const { found: older, patch: patchOlder } = useOlderSessions(orgId, lookUp, today);
    const all = useMemo(() => {
        const seen = new Set(reservations.map((r) => r.id)), extra = [...older.values()].flat().filter((r) => !seen.has(r.id));
        return extra.length ? [...reservations, ...extra] : reservations;
    }, [reservations, older]);
    const { pending, held, balloon, say, undo, forget, turn, step, finish, reopen, missed, unmiss } = useTicketWrites({
        rows: all, today, updateReservation, refresh, correctRights, onSaved: (row) => patchOlder(row.id, row),
    });
    const rows = useMemo(() => (Object.keys(pending).length ? all.map((r) => (pending[r.id] ? { ...r, ...pending[r.id] } : r)) : all), [all, pending]);
    const book = useMemo(() => {
        const staffById = new Map(staff.map((s) => [s.id, s.name])), unitById = new Map(resources.map((r) => [r.id, r.name]));
        return buildBook({
            rows, services: settings.services ?? [], customerById, isArchived: isArchivedCustomer, today, solo, units: resources.length > 0, cashOn, sector: settings.sector,
            plans: packages.map((p) => (p.id in held ? { ...p, sessionsDone: Math.max(0, held[p.id]) } : p)),
            staffName: (r) => (r.staffId ? staffById.get(r.staffId) ?? r.staffName ?? '' : ''), unitName: (r) => (r.resourceId ? unitById.get(r.resourceId) ?? '' : ''),
        });
    }, [rows, packages, held, settings.services, settings.sector, customerById, isArchivedCustomer, staff, resources, today, solo, cashOn]);
    const words = book.words;
    const openTicket = openId ? book.byId.get(openId) : undefined;

    // Bağlantıyla gelen seans listede yoksa (90 günden eski) ayrıca okunur
    if (arriving && openTicket) {
        setArriving(null);
        setDay(Math.max(OLDEST_DAY, openTicket.day));
    }
    const missing = arriving && !openTicket && !isLoading ? arriving : null;
    useEffect(() => { if (missing) void fetchReservationById(missing); }, [missing, fetchReservationById]);

    const needy = useMemo(() => waitingList(book, nowMin).length, [book, nowMin]);
    const ofDay = useMemo(() => book.tickets.filter((t) => t.day === day && t.st !== 'iptal'), [book, day]);

    const closeMenu = useCallback(() => setMenu(null), []);
    const closeMove = useCallback(() => setMoving(null), []);
    const open = (id: string | null) => {
        setMenu(null);
        setMoving(null);
        setArriving(null);
        setOpenId(id);
        // Başka günün seansına (geçmişten ya da sıradakinden) gidilince gün de oraya gider
        const t = id ? book.byId.get(id) : undefined;
        if (t && !query.trim() && !waiting && t.day >= OLDEST_DAY) setDay(t.day);
    };
    const go = (d: number) => { open(null); setQuery(''); setWaiting(false); setDay(Math.max(OLDEST_DAY, d)); };

    // ── Seansın adımları ─────────────────────────────────────────────────────
    const when = (t: Ticket) => `${sayDay(t.day, today)} ${toHM(t.start)}`;
    const complete = (t: Ticket, patch: Patch, word: string) => void finish(t, patch, `${firstName(t.name)}: ${word}${cashOn && t.amount > 0 && !t.paid ? `, ${tl(t.amount)} ödeme bekliyor` : ''}`);
    const run = (t: Ticket, job: JobKey) => {
        const name = firstName(t.name);
        if (job === 'onayla') void step(t, { status: 'confirmed' }, `${name}, ${when(t)} onaylandı`);
        else if (job === 'geldi') void step(t, { ...advancePatch('arrived'), ...(t.r.noShowAt ? { noShowAt: null } : {}) }, `${name} geldi, bekliyor`);
        else if (job === 'al') {
            if (!solo && !t.r.staffId) return say('Önce uzman seç', { note: 'Uzman kutusuna basınca liste açılır.' });
            const verdict = t.customer ? evaluateEligibility(t.customer, { name: t.service }, settings.sector) : { blocked: false, message: '' };
            if (verdict.blocked) { toast.error('İşlem engelli', { description: verdict.message || `${words.customer} kartındaki uyarıya bak.` }); return; }
            void step(t, advancePatch('active'), `${name} işleme alındı`);
        } else if (job === 'bitir') complete(t, advancePatch('completed'), 'işlem bitti');
        // Geçmiş gün: bitiş saati şimdi değil, o günkü bitişidir
        else if (job === 'yapildi') complete(t, { status: 'completed', serviceEndedAt: t.r.serviceEndedAt || new Date(`${t.r.date}T${toHM(t.end)}:00`).toISOString() }, 'yapıldı yazıldı');
        else if (job === 'kasa') navigate(`/kasa?reservation=${t.id}`);
        else if (job === 'planla') planNext(t);
        else if (job === 'bagla') {
            const p = matchPlan(book, t);
            if (p) void step(t, { customFields: { ...t.r.customFields, paket_plan_id: p.id, paket_seans: `${usedPlusPlanned(book, p) + 1}/${p.sessionCount}` } }, `${name}: pakete bağlandı, 1 hak ayrıldı`);
        }
    };
    const planNext = (t: Ticket) => { if (t.customer) setSession({ customer: t.customer, planId: t.planId || undefined }); };

    const cancel = async (t: Ticket) => {
        const r = t.r, notify = waOn && t.day >= 0 && !!r.customerPhone;
        const job = await step(t, { status: 'cancelled' }, `${firstName(t.name)}: iptal edildi${t.planId ? ', hak boşta' : ''}`, notify ? `${words.to} haber gidecek` : undefined);
        if (!job || !notify) return;
        // Giden haber geri alınamaz: süre dolunca geri alma da düşer
        const timer = window.setTimeout(() => {
            forget(job);
            const text = buildCancelMessage({ customerName: r.customerName, date: r.date, startTime: r.startTime, service: r.service, businessName: settings.businessName, comms: commsForSector(settings.sector) });
            void sendWhatsApp(r.customerPhone, text, 'cancellation', r.customerId || undefined).then((res) => {
                if (!res.ok && res.reason !== 'not_connected') toast.error('İptal mesajı gönderilemedi', { description: `Randevu iptal edildi; ${lower(words.to)} ayrıca haber verin.` });
            });
        }, CANCEL_NOTICE_MS);
        job.stop = () => window.clearTimeout(timer);
    };
    /** Kayıt kalıcı silinir, geri alınamaz. Düşmüş hakkı veritabanı geri verir (157); dönmediyse söylenir. */
    const remove = (t: Ticket) => turn(t.id, 'sil', async () => {
        const p = t.counted ? t.plan : undefined;
        if (!await deleteReservation(t.id)) { toast.error('Kayıt silinemedi'); return; }
        patchOlder(t.id, null);
        setOpenId((id) => (id === t.id ? null : id));
        if (!p) return say(`${firstName(t.name)}: kayıt silindi`);
        const { data } = await supabase.from('treatment_plans').select('sessions_done').eq('id', p.id).maybeSingle();
        await refresh();
        if (data && Number(data.sessions_done) < p.sessionsDone) say(`${firstName(t.name)}: kayıt silindi, hak döndü`);
        else toast.warning('Kayıt silindi ama hak geri dönmedi', { description: `Paketler’de ${lower(words.of)} kartından hakkı geri ver.`, duration: 12_000 });
    });

    // ── Gün, saat, uzman, kabin ──────────────────────────────────────────────
    const movingTicket = moving ? book.byId.get(moving.id) : undefined;
    const slots = useCallback((d: number): Slot[] => {
        if (!movingTicket) return [];
        const date = isoAt(d, today);
        return openSlots({
            t: movingTicket, items: rows.filter((r) => r.date === date), day: d, today, now: nowMin, hours: settings.workingHours ?? [], step: settings.slotDuration ?? 30,
            staff: staff.find((s) => s.id === movingTicket.r.staffId), timeOff, units: resources,
        });
    }, [movingTicket, rows, today, nowMin, settings.workingHours, settings.slotDuration, staff, timeOff, resources]);
    const move = (t: Ticket, d: number, slot: Slot) => {
        const patch: Patch = { startTime: toHM(slot.start), endTime: toHM(slot.start + t.mins) };
        if (slot.unitId && slot.unitId !== t.r.resourceId) patch.resourceId = slot.unitId;
        if (d !== t.day) {
            patch.date = isoAt(d, today);
            if (t.r.customerConfirm) patch.customerConfirm = CLEAR;   // cevap eski gün içindi
            if (t.r.customerArrivedAt) patch.customerArrivedAt = CLEAR;
        }
        if (t.st === 'onay') patch.status = 'confirmed';
        if (t.r.noShowAt) patch.noShowAt = null;
        void step(t, patch, `${firstName(t.name)}: ${d === t.day ? sayDay(d, today) : dayMonth(d, today)} ${toHM(slot.start)} saatine alındı`);
        if (d !== t.day && !query.trim() && !waiting) setDay(d);
    };
    const pick = (t: Ticket, field: 'staff' | 'unit', from: Element) => {
        const items = rows.filter((r) => r.date === t.r.date), current = field === 'staff' ? t.r.staffId : t.r.resourceId;
        const list = choicesFor(t, items, field, field === 'staff' ? staff.filter((s) => s.isActive !== false) : resources, timeOff);
        if (!list.length) return say(field === 'staff' ? 'Ekipte uzman yok' : `${words.unit} tanımlı değil`);
        setMenu({
            from, items: list.map((c) => ({
                label: c.name, note: c.note, off: c.off && c.id !== current, on: c.id === current,
                run: () => { if (c.id !== current) void step(t, field === 'staff' ? { staffId: c.id } : { resourceId: c.id }, `${firstName(t.name)}: ${field === 'staff' ? 'uzman ' : ''}${c.name}`); },
            })),
        });
    };

    // ── Menüler ──────────────────────────────────────────────────────────────
    const missedItems = (t: Ticket): MenuItem[] => (t.planId ? [
        { label: 'Gelmedi, hak dursun', run: () => void missed(t, false) },
        ...(t.plan ? [{ label: 'Gelmedi, hak düşsün', run: () => void missed(t, true) }] : []),
    ] : [{ label: 'Gelmedi', run: () => void missed(t, false) }]);
    const askRemove = (t: Ticket, from: Element) => setMenu({
        from, items: [
            { label: 'Evet, kaydı sil', note: 'Geri alınamaz', bad: true, run: () => void remove(t) },
            { label: 'Vazgeç', run: () => undefined },
        ],
    });
    const more = (t: Ticket, from: Element) => {
        const items: MenuItem[] = [], name = firstName(t.name), back = t.counted ? 'Hak geri döner' : undefined, gone = `${name}: bir adım geri alındı`;
        if (t.st === 'wait') items.push({ label: 'Geldi’yi geri al', run: () => void step(t, { customerArrivedAt: CLEAR }, gone) });
        if (t.st === 'act') items.push({ label: t.arrived === undefined ? 'İşleme almayı geri al' : 'Beklemeye geri al', run: () => void step(t, { arrivedAt: CLEAR, serviceEndedAt: CLEAR }, gone) });
        if (t.st === 'done' && t.day === 0 && (t.counted || !t.paid)) items.push({ label: 'Bitirmeyi geri al', note: back, run: () => void reopen(t) });
        if (t.st === 'no') {
            const kept = packages.find((p) => p.id === t.keptPlanId && p.status === 'active');
            items.push({ label: 'Gelmedi’yi geri al', note: back, run: () => void unmiss(t, kept && freeOf(book, kept) > 0 ? kept : undefined) });
        }
        if (t.st === 'iptal') items.push({ label: 'İptali geri al', run: () => void step(t, { status: 'confirmed' }, `${name}: iptal geri alındı`) });
        if (t.day === 0 && (t.st === 'next' || t.st === 'onay') && t.start <= nowMin && !needsOf(book, t, nowMin).includes('gelen')) items.push(...missedItems(t));
        if (canPlanNext(book, t) && jobOf(book, t)?.key !== 'planla') items.push({ label: 'Sonraki seansı planla', run: () => planNext(t) });
        if (t.customer) items.push({ label: `${words.customer} kartı`, run: () => navigate(`/customers?open=${t.customer!.id}`) });
        if (isOpen(t)) items.push({ label: 'Randevuyu iptal et', note: t.planId ? 'Hak boşa çıkar' : undefined, bad: true, run: () => void cancel(t) });
        items.push({ label: 'Kaydı sil', note: t.counted ? `Hak ${lower(words.to)} döner` : 'Seansın izi kalmaz', bad: true, run: () => askRemove(t, from) });
        setMenu({ from, items });
    };
    const act: TicketActions = {
        open, run, pick, more,
        move: (t, from) => { setMenu(null); setMoving({ id: t.id, from }); },
        missed: (t, from) => { if (t.planId) setMenu({ from, items: missedItems(t) }); else void missed(t, false); },
        message: (t) => {
            if (!hasWa(t.phone)) { toast.error(`${words.of} geçerli telefonu kayıtlı değil`); return; }
            window.open(waLink(t.phone, `Merhaba ${firstName(t.name)}`)!, '_blank');
        },
        openPlan: (id) => navigate(`/packages?paket=${id}`),
        note: (t, text) => void step(t, { notes: text }, text ? 'Not yazıldı' : 'Not silindi'),
    };
    const addSession = () => setSession({ customer: null, date: isoAt(Math.max(0, day), today) });

    // ── Klavye: ⌘Z geri al, Esc kapat, Enter asıl iş, oklar bilet, F ara, N yeni ─
    const keys = useRef<(e: KeyboardEvent) => void>(() => {});
    useLayoutEffect(() => {
        keys.current = (e) => {
            const el = e.target as HTMLElement, typing = !!el.closest?.('input, textarea, select, [contenteditable=true]');
            if (e.defaultPrevented || session || menu || moving) return;
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); void undo(); return; }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'Escape') {
                if (typing && root.current?.contains(el)) { setQuery(''); el.blur(); }
                else if (openId) root.current?.querySelector<HTMLElement>('.prd')?.click();
                return;
            }
            if (typing) return;
            if (openTicket) {
                const way = { ArrowRight: 'Sonraki seans', ArrowLeft: 'Önceki seans' }[e.key];
                if (way) { e.preventDefault(); root.current?.querySelector<HTMLElement>(`.ack [aria-label="${way}"]`)?.click(); return; }
                if (e.key === 'Enter' && root.current?.querySelector('[data-acik]') && !el.closest?.('button:not([data-id]), a')) {
                    const job = jobOf(book, openTicket);
                    if (job) { e.preventDefault(); run(openTicket, job.key); }
                    return;
                }
            }
            if (e.key === 'f' || e.key === '/') { e.preventDefault(); root.current?.querySelector<HTMLInputElement>('.ara input')?.focus(); }
            else if (e.key === 'n') { e.preventDefault(); addSession(); }
        };
    });
    useEffect(() => {
        const key = (e: KeyboardEvent) => keys.current(e);
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);

    const loading = isLoading && !book.tickets.length, finished = ofDay.filter((t) => t.st === 'done').length;
    return (
        <>
            <section ref={root} className={cn('sns', dark && 'koyu', narrow && 'dar')} aria-label="Seanslar">
                <header className="ust-b">
                    <div className="ttl">
                        <h1>Seanslar</h1>
                        <p>{loading ? '\u00a0' : `${day === 0 ? 'Bugün' : `${dayMonth(day, today)} ${weekday(day, today)}`} ${ofDay.length ? `${ofDay.length} seans, ${finished} bitti` : 'seans yok'}`}</p>
                    </div>
                    {day !== 0 && <button type="button" className="dgm sess bgnd" onClick={() => go(0)}>Bugün</button>}
                    {(needy > 0 || waiting) && (
                        <button type="button" className="dgm sess ilg" aria-pressed={waiting} aria-label={`İlgi bekleyen ${needy} seans`} onClick={() => { open(null); setQuery(''); setWaiting(!waiting); }}>
                            <i /><span>İlgi bekleyen</span><b><Digits v={needy} /></b>
                        </button>
                    )}
                    <label className="ara">
                        <Search size={16} />
                        <input value={query} onChange={(e) => { setQuery(e.target.value); if (e.target.value) setWaiting(false); if (openId) open(null); }} placeholder="Bütün günlerde ara" aria-label="İsim, telefon ya da hizmet ara" />
                        {query && <button type="button" aria-label="Aramayı temizle" onClick={() => setQuery('')}><X size={14} /></button>}
                    </label>
                    <button type="button" className="dgm ana kss" aria-label="Yeni seans" onClick={addSession}><Plus size={17} /><span>Yeni seans</span></button>
                </header>
                <TicketDeck b={book} now={nowMin} day={day} query={query} waiting={waiting && !query.trim()} openId={openTicket && narrow !== null ? openId : null} loading={loading} paused={!!session || !!menu || !!moving}
                    narrow={!!narrow} full={!!openTicket && older.has(openTicket.r.customerId)} area={root} act={act} go={go} />
                {menu && <Menu key={menu.items[0]?.label} {...menu} close={closeMenu} area={root} />}
                {moving && movingTicket && <DayTimePicker t={movingTicket} today={today} from={moving.from} area={root} slots={slots} close={closeMove} move={(d, slot) => move(movingTicket, d, slot)} />}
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
            {session && (
                <BeautySessionModal customer={session.customer} preset={{ date: session.date, planId: session.planId }} onClose={() => setSession(null)} onCreated={() => { setSession(null); void refresh(); }} />
            )}
        </>
    );
}
