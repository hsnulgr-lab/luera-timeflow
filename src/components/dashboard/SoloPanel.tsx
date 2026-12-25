import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronUp, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { usePayments } from '@/hooks/usePayments';
import { EditReservationModal } from '@/components/reservations/EditReservationModal';
import { buildRebookInvite } from '@/services/waTemplates';
import { commsForSector } from '@/lib/sectorProfiles';
import { packLanes } from '@/lib/calendarGrid';
import { waLink } from '@/lib/phone';
import { minsSince, phaseOf } from '@/lib/sessionPhase';
import {
    dueCustomers, endOf, extendInfo, fittingServices, freeGapsOf, hhmm, isMissed, planAxis, rulerTicks,
    splitDay, startOf, summarizePast, type DayHours, type Tick,
} from '@/lib/soloPanel';
import { adisyonExtras } from '@/utils/reservationServices';
import { cn } from '@/utils/cn';
import type { Customer, Reservation, Service, Settings, TreatmentPlan } from '@/types';
import { timeLocative } from '../../../supabase/functions/_shared/booking/tr.ts';
import './soloPanel.css';

// ── Tek kişilik panel · "Şu an" + "Günün planı" ─────────────────────────────
// Tasarım: docs/panel-tek-kisilik/YeniDolu · YeniSakin · YeniAcik (4. tur,
// 2026-12-26 onaylandı). Yalnız solo salonda, Salon durumu + Operasyon
// kontrolünün yerine çizilir. Hesap src/lib/soloPanel.ts'te; burası görünüm.

const fmtTL = (n: number) => `₺${Math.round(n).toLocaleString('tr-TR')}`;
const durTR = (min: number) => {
    const h = Math.floor(min / 60), m = Math.round(min % 60);
    return [h && `${h} ${m ? 'sa' : 'saat'}`, (m || !h) && `${m} dk`].filter(Boolean).join(' ');
};
const shortDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
const stamp = (iso?: string | null) => (iso ? new Date(iso).toTimeString().slice(0, 5) : '');
const minOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();
const FIRST = 'ilk randevusu';
const capital = (s: string) => s.charAt(0).toLocaleUpperCase('tr') + s.slice(1);

interface Props {
    now: Date;
    today: string;
    todayList: Reservation[];
    /** İptal dışı tüm randevular: hizmet sıklığı ve dönüş hesabı için. */
    history: Reservation[];
    customers: Customer[];
    customerById: Map<string, Customer>;
    pkgByCustomer: Map<string, TreatmentPlan>;
    settings: Settings;
    hours: DayHours;
    /** "seans" / "randevu" */
    resWord: string;
    cashOn: boolean;
    busy: boolean;
    amountOf: (r: Reservation) => number;
    bookingUrl: string;
    privacy: boolean;
    mask: (name: string) => string;
    onPrivacy: (on: boolean) => void;
    onAdvance: (r: Reservation, to: 'arrived' | 'active' | 'completed') => Promise<void>;
    onUpdate: (id: string, patch: Partial<Reservation>) => Promise<unknown>;
    onCash: (r: Reservation) => void;
    onCustomer: (id?: string) => void;
    onAdd: (o: { slot?: string; serviceId?: string; customer?: Customer | null }) => void;
    onShare: () => void;
    onWalkIn: () => void;
    /** Randevusuz müşteri formu açıkken iki bölümün arasına girer. */
    children?: ReactNode;
}

interface Action { label: string; run?: () => void; href?: string; warn?: boolean }

/** Ad ince, soyad kalın; tek kelimelik ad kalın. */
function Name({ children }: { children: string }) {
    const parts = children.trim().split(/\s+/);
    const last = parts.pop() ?? '';
    return <span className="sp-name">{parts.length > 0 && `${parts.join(' ')} `}<b>{last}</b></span>;
}

const initials = (name: string) => {
    const p = name.trim().split(/\s+/);
    return ((p[0]?.[0] ?? '') + (p.length > 1 ? p[p.length - 1][0] : '')).toLocaleUpperCase('tr');
};

/** Kalan paket seansı: her seans halkada bir dilim. */
function PackageRing({ plan }: { plan: TreatmentPlan }) {
    const left = Math.max(0, plan.sessionCount - plan.sessionsDone);
    const C = 2 * Math.PI * 25, seg = C / plan.sessionCount, gap = plan.sessionCount > 16 ? 0 : 5;
    const arc = gap === 0 ? `${seg * left} ${C}`
        : Array.from({ length: left }, (_, i) => `${seg - gap} ${i < left - 1 ? gap : C}`).join(' ');
    return (
        <div className="sp-pkg">
            <div>
                <svg viewBox="0 0 58 58" aria-hidden="true">
                    <circle className="trk" cx="29" cy="29" r="25" strokeDasharray={gap ? `${seg - gap} ${gap}` : undefined} />
                    {left > 0 && <circle cx="29" cy="29" r="25" strokeDasharray={arc} />}
                </svg>
                <b>{left}</b>
            </div>
            <p><b>{left} seans kaldı</b><span>{plan.title}</span></p>
        </div>
    );
}

/** Kalan süre her saniye işler; süre dolunca aşımı sayar. Yalnız bu parça tazelenir. */
function LiveTimer({ endMs, children }: { endMs: number; children: ReactNode }) {
    const [t, setT] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setT(Date.now()), 1000);
        return () => clearInterval(id);
    }, []);
    const left = Math.ceil((endMs - t) / 1000);
    const over = left <= 0;
    const min = Math.floor(Math.abs(left) / 60);
    return (
        <div>
            <span className={cn('sp-k', over && 'warn')}>{over ? 'Süre aşıldı' : 'Bitmesine'}</span>
            <div className="sp-num">
                {over ? <Big parts={[[String(min), 'dk']]} />
                    : min >= 60 ? <Big parts={hm(min)} />
                        : <Big parts={[[`${min}:${String(left % 60).padStart(2, '0')}`, '']]} />}
                {children}
            </div>
        </div>
    );
}

type NumPart = [value: string, unit: string];
/** 614 → 10 sa 14 dk */
const hm = (min: number): NumPart[] => min < 60 ? [[String(min), 'dk']]
    : [[String(Math.floor(min / 60)), 'sa'], ...(min % 60 ? [[String(min % 60), 'dk'] as NumPart] : [])];
const Big = ({ parts }: { parts: NumPart[] }) => (
    <span className="sp-big">{parts.map(([v, u]) => <span key={u + v.length}><b>{v}</b>{u && <small>{u}</small>}</span>)}</span>
);

const Ruler = ({ ticks }: { ticks: Tick[] }) => (
    <div className="sp-ruler" aria-hidden="true">
        {ticks.map((t, i) => <i key={i} className={cn(t.tone, t.big && 'big', t.now && 'now')} />)}
    </div>
);

/** "Yönet": yukarı açılan menü. Not, menünün yerinde yazılır. */
function Manage({ actions, note, onNote }: { actions: Action[]; note: string; onNote: (text: string) => Promise<boolean> }) {
    const [open, setOpen] = useState<'menu' | 'note' | null>(null);
    const [text, setText] = useState('');
    const [saving, setSaving] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
        const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
        document.addEventListener('pointerdown', down);
        document.addEventListener('keydown', key);
        return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
    }, [open]);
    return (
        <div className="sp-manage" ref={ref}>
            <button type="button" className="sp-manage-btn" aria-expanded={open !== null} onClick={() => setOpen(open ? null : 'menu')}>
                Yönet<ChevronUp aria-hidden="true" />
            </button>
            {open === 'menu' && (
                <div className="sp-pop">
                    <button type="button" onClick={() => { setText(note); setOpen('note'); }}>{note ? 'Notu düzenle' : 'Not ekle'}</button>
                    {actions.map((a) => a.href
                        ? <a key={a.label} href={a.href} target="_blank" rel="noreferrer" onClick={() => setOpen(null)}>{a.label}</a>
                        : <button key={a.label} type="button" className={cn(a.warn && 'warn')} onClick={() => { setOpen(null); a.run?.(); }}>{a.label}</button>)}
                </div>
            )}
            {open === 'note' && (
                <form className="sp-pop note" onSubmit={async (e) => {
                    e.preventDefault();
                    setSaving(true);
                    const ok = await onNote(text.trim());
                    setSaving(false);
                    if (ok) setOpen(null);
                }}>
                    <textarea autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="Randevu notu" placeholder="Hassas cilt, düşük doz" />
                    <div>
                        <button type="button" onClick={() => setOpen(null)}>Vazgeç</button>
                        <button type="submit" className="ink" disabled={saving}>Kaydet</button>
                    </div>
                </form>
            )}
        </div>
    );
}

export function SoloPanel(p: Props) {
    const { now, todayList, settings, customerById, pkgByCustomer, cashOn, mask, busy } = p;
    const navigate = useNavigate();
    const { payments } = usePayments();
    const nowMin = minOfDay(now);
    const services: Service[] = useMemo(() => settings.services || [], [settings.services]);
    const comms = commsForSector(settings.sector);

    const [picked, setPicked] = useState<string | null>(null);
    const [svcId, setSvcId] = useState<string | null>(null);
    const [showPast, setShowPast] = useState(false);
    const [editing, setEditing] = useState<string | null>(null);
    // Uzatmadan önceki bitiş; "Geri al" ve cetvelin sarı kısmı buradan okur
    const [extended, setExtended] = useState<{ id: string; end: string } | null>(null);
    const [extending, setExtending] = useState(false);

    // ── Para: liste fiyatı değil gerçek tahsilat ──────────────────────────────
    const paidById = useMemo(() => {
        const m = new Map<string, number>();
        for (const x of payments) if (x.reservationId) m.set(x.reservationId, (m.get(x.reservationId) ?? 0) + x.amount);
        return m;
    }, [payments]);
    const paidOf = (r: Reservation) => paidById.get(r.id) ?? 0;
    // Paketten karşılanan seansın hizmeti ücretsizdir (Kasa ile aynı kural)
    const amountOf = (r: Reservation) => r.customFields?.paket_plan_id ? adisyonExtras(r.adisyonItems) : p.amountOf(r);
    const debtOf = (r: Reservation) => Math.max(0, amountOf(r) - paidOf(r));

    const { current, next, past, plan } = useMemo(() => splitDay(todayList, now, cashOn), [todayList, now, cashOn]);
    const gaps = useMemo(() => freeGapsOf(todayList, p.hours, nowMin), [todayList, p.hours, nowMin]);
    const items = useMemo(() => (showPast ? [...past, ...plan] : plan), [showPast, past, plan]);
    const pastSum = summarizePast(past, cashOn, amountOf, paidOf);

    const due = useMemo(() => dueCustomers({
        customers: p.customers, reservations: p.history, services, todayISO: p.today,
        sector: settings.sector, sectorRecallDays: commsForSector(settings.sector).recall?.afterDays,
        packageOf: (id) => pkgByCustomer.get(id),
    }), [p.customers, p.history, services, p.today, settings.sector, pkgByCustomer]);

    // ── Metinler ──────────────────────────────────────────────────────────────
    const noteOf = (r: Reservation) => (r.notes || customerById.get(r.customerId)?.notes || '').trim();
    const visitOf = (r: Reservation): string => {
        const c = customerById.get(r.customerId);
        if (c?.lastVisit && c.lastVisit.slice(0, 10) < p.today) return shortDate(c.lastVisit);
        return c && !c.lastVisit && c.totalReservations <= 1 ? FIRST : '';
    };
    const planOf = (r: Reservation) => {
        const x = pkgByCustomer.get(r.customerId);
        return x && x.sessionCount > 1 ? x : undefined;
    };
    const statusOf = (r: Reservation): { text: string; tone: 'gr' | 'am' | 'or' } | null => {
        if (isMissed(r, nowMin)) return { text: 'gelmedi', tone: 'am' };
        const ph = phaseOf(r);
        if (ph === 'active') return { text: 'işlemde', tone: 'or' };
        if (ph === 'arrived') return { text: 'bekliyor', tone: 'am' };
        if (ph === 'completed') return { text: paidOf(r) > 0 ? 'tahsil edildi' : 'tamamlandı', tone: 'gr' };
        if (ph === 'done') return !cashOn ? { text: 'bitti', tone: 'gr' }
            : { text: debtOf(r) > 0 ? `${fmtTL(debtOf(r))} ödenmedi` : 'kasada kapanmadı', tone: 'am' };
        if (r.status === 'pending') return { text: 'onay bekliyor', tone: 'am' };
        if (r.customerConfirm === 'yes') return { text: 'gelirim dedi', tone: 'gr' };
        if (r.customerConfirm === 'no') return { text: 'gelemem dedi', tone: 'am' };
        return null;
    };

    // ── Eylemler ──────────────────────────────────────────────────────────────
    const arrive = (r: Reservation) => r.noShowAt
        // "Geç geldi" gelmedi damgasını da temizler
        ? void p.onUpdate(r.id, { customerArrivedAt: new Date().toISOString(), noShowAt: null })
        : void p.onAdvance(r, 'arrived');
    const markMissed = async (r: Reservation) => {
        if (!await p.onUpdate(r.id, { noShowAt: new Date().toISOString() })) return;
        toast('Gelmedi olarak kaydedildi', { action: { label: 'Geri Al', onClick: () => void p.onUpdate(r.id, { noShowAt: null }) } });
    };
    const mainAction = (r: Reservation): Action | null => {
        const ph = phaseOf(r);
        if (ph === 'active') return { label: 'İşlemi bitir', run: () => void p.onAdvance(r, 'completed') };
        if (ph === 'arrived') return { label: 'İşleme al', run: () => void p.onAdvance(r, 'active') };
        if (ph === 'done') return cashOn ? { label: debtOf(r) > 0 ? 'Tahsil et' : 'Kasada kapat', run: () => p.onCash(r) } : null;
        if (ph === 'completed') return { label: `Yeni ${p.resWord}`, run: () => p.onAdd({ customer: customerById.get(r.customerId) ?? null }) };
        if (r.status === 'pending') return { label: 'Onayla', run: () => void p.onUpdate(r.id, { status: 'confirmed' }) };
        return { label: 'Geldi', run: () => arrive(r) };
    };
    const moreActions = (r: Reservation): Action[] => {
        const wa = waLink(r.customerPhone), waiting = phaseOf(r) === 'wait';
        return [
            ...(wa ? [{ label: 'WhatsApp yaz', href: wa }] : []),
            ...(waiting || phaseOf(r) === 'arrived' ? [{ label: 'Saati değiştir', run: () => setEditing(r.id) }] : []),
            { label: 'Müşteri kartı', run: () => p.onCustomer(r.customerId) },
            ...(waiting && !r.noShowAt ? [{ label: 'Gelmedi', run: () => void markMissed(r), warn: true }] : []),
        ];
    };
    const manage = (r: Reservation) => (
        <Manage key={r.id} actions={moreActions(r)} note={r.notes ?? ''}
            onNote={async (text) => {
                const ok = Boolean(await p.onUpdate(r.id, { notes: text }));
                if (ok) toast.success(text ? 'Not kaydedildi' : 'Not silindi');
                return ok;
            }} />
    );

    // ── Şu an ─────────────────────────────────────────────────────────────────
    const ph = current ? phaseOf(current) : null;
    const ext = current && ph === 'active' ? extendInfo(current, todayList, nowMin) : null;
    const wasExtended = Boolean(current && extended?.id === current.id && extended.end < current.endTime);
    const setEnd = async (r: Reservation, end: string, before: { id: string; end: string } | null) => {
        if (extending) return;
        setExtending(true);
        if (await p.onUpdate(r.id, { endTime: end })) setExtended(before);
        setExtending(false);
    };

    const nowCard = (() => {
        if (!current) {
            // Karşılama "bugün seans yok / iş bitti" diyor; burada onu tekrar etmek
            // yerine kalan boş saat ya da günün tahsilatı söylenir
            const free = gaps.reduce((n, g) => n + g.to - g.from, 0);
            const [k, title] = free > 0 ? ['Şu an boş', `Bugün ${durTR(free)} boş yeriniz var.`]
                : p.hours.off ? ['Bugün', 'Bugün kapalısınız.']
                    : ['Gün tamam', pastSum.paid > 0 ? `Bugün ${fmtTL(pastSum.paid)} tahsil ettiniz.` : 'Mesai bitti.'];
            return (
                <div className="sp-now idle">
                    <span className="sp-k">{k}</span>
                    <p>{title}</p>
                    <div className="sp-acts">
                        {free > 0 ? <button type="button" className="sp-hap or" onClick={p.onWalkIn}>Randevusuz müşteri al</button>
                            : <button type="button" className="sp-hap or" onClick={() => p.onAdd({})}>{capital(p.resWord)} ekle</button>}
                    </div>
                </div>
            );
        }
        const r = current, s = startOf(r), e = endOf(r), eta = s - nowMin;
        const act = mainAction(r);
        const debt = debtOf(r);
        const steps = [
            { t: 'Geldi', at: stamp(r.customerArrivedAt) }, { t: 'İşlemde', at: stamp(r.arrivedAt) }, { t: 'Tahsilat', at: '' },
        ].slice(0, cashOn ? 3 : 2);
        const step = ph === 'done' ? 2 : ph === 'active' ? 1 : ph === 'arrived' ? 0 : -1;

        // Cetvel: işlemde süre, beklerken randevuya kalan, uzaktaysa bütün gün
        const arrivedMin = r.customerArrivedAt ? minOfDay(new Date(r.customerArrivedAt)) : s;
        const prevEnd = Math.max(0, ...todayList.filter((x) => x.id !== r.id && endOf(x) <= s).map(endOf));
        const range = ph === 'arrived' ? { from: Math.min(arrivedMin, s), to: Math.max(s, nowMin, arrivedMin + 10) }
            : ph !== 'wait' || eta < 0 ? { from: s, to: e }
                : eta <= 60 ? { from: Math.min(nowMin, Math.max(prevEnd, s - 60)), to: Math.max(s, nowMin + 1) }
                    : { from: Math.min(p.hours.open, s), to: Math.max(p.hours.close, e), mark: [s, e] as [number, number] };
        const ticks = rulerTicks({
            ...range, now: ph === 'done' ? Math.min(range.to, r.serviceEndedAt ? Math.max(s, minOfDay(new Date(r.serviceEndedAt))) : range.to)
                : ph === 'wait' && eta > 60 ? nowMin : Math.min(nowMin, range.to),
            extFrom: wasExtended && extended ? endOf({ ...r, endTime: extended.end }) : undefined,
        });

        const follower = ext?.follower;
        // Süre aşıldıysa ara, bitişten değil şu andan sayılır
        const slack = follower ? startOf(follower) - Math.max(e, nowMin) : 0;
        const warn = ph === 'active' && follower && (wasExtended || nowMin >= e)
            ? `${mask(follower.customerName)} ${follower.startTime}${timeLocative(follower.startTime)}, ${slack <= 0 ? 'ara kalmaz' : nowMin >= e ? `${slack} dk var` : `arada ${slack} dk kalır`}`
            : '';
        const pkg = planOf(r), visit = visitOf(r), status = ph === 'wait' ? statusOf(r) : null;
        const mid = warn || (ph === 'done' && r.serviceEndedAt ? `İşlem ${stamp(r.serviceEndedAt)}${timeLocative(stamp(r.serviceEndedAt))} bitti`
            : [status ? capital(status.text) : ph === 'wait' && r.reminder24hSent && 'Hatırlatmaya cevap bekleniyor', noteOf(r), pkg && `${pkg.sessionCount - pkg.sessionsDone} seans kaldı`]
                .filter(Boolean).join(' · ') || (visit && visit !== FIRST ? `Son gelişi ${visit}` : ''));
        const first = ph === 'wait' && visit === FIRST ? 'İlk randevusu' : '';

        const fixed: { k: string; warn?: boolean; parts: NumPart[] } | null = ph === 'active' ? null
            : ph === 'done' ? { k: debt > 0 ? 'Tahsil edilecek' : r.customFields?.paket_plan_id ? 'Paketten karşılandı' : 'Ücret yok', warn: debt > 0, parts: [[fmtTL(debt), '']] }
                : ph === 'arrived' ? { k: 'Bekliyor', warn: true, parts: hm(r.customerArrivedAt ? minsSince(r.customerArrivedAt, now) : 0) }
                    : eta < 0 ? { k: 'Gecikti', warn: true, parts: hm(-eta) }
                        : { k: 'Girmesine', parts: hm(eta) };

        return (
            <div className="sp-now">
                <div className="sp-now-top">
                    <span className="sp-av">{initials(r.customerName)}</span>
                    <div className="sp-who">
                        <button type="button" onClick={() => p.onCustomer(r.customerId)}><Name>{mask(r.customerName)}</Name></button>
                        <span>{r.service}{ph === 'wait' && eta > 60 && ` · ${r.startTime}–${r.endTime}`}</span>
                    </div>
                    <ol className="sp-steps" aria-label="Aşama">
                        {steps.map((x, i) => (
                            <li key={x.t} className={cn(i < step && 'past', i === step && 'on')} aria-current={i === step ? 'step' : undefined}>
                                <i /><span>{x.t}</span><small>{x.at}</small>
                            </li>
                        ))}
                    </ol>
                </div>
                <div className="sp-now-main">
                    {fixed ? (
                        <div>
                            <span className={cn('sp-k', fixed.warn && 'warn')}>{fixed.k}</span>
                            <div className="sp-num"><Big parts={fixed.parts} /></div>
                        </div>
                    ) : (
                        <LiveTimer endMs={new Date(`${r.date}T${r.endTime}:00`).getTime() + (e >= 1440 ? 86_400_000 : 0)}>
                            <span className="sp-ext">
                                {ext?.to && (
                                    <button type="button" className="sp-pill" disabled={extending}
                                        onClick={() => void setEnd(r, ext.to!, wasExtended ? extended : { id: r.id, end: r.endTime })}>+5 dk</button>
                                )}
                                {wasExtended && extended && (
                                    <button type="button" className="sp-pill" disabled={extending}
                                        onClick={() => void setEnd(r, extended.end, null)}>Geri al</button>
                                )}
                            </span>
                        </LiveTimer>
                    )}
                    <div className="sp-acts">
                        {act && <button type="button" className="sp-hap or" disabled={busy} onClick={act.run}>{act.label}</button>}
                        {manage(r)}
                    </div>
                </div>
                <Ruler ticks={ticks} />
                <div className="sp-ends">
                    <span>{hhmm(range.from)}</span>
                    <span className={cn(warn && 'warn')} aria-live="polite">{warn || [first, mid].filter(Boolean).join(' · ')}</span>
                    <span>{hhmm(range.to)}</span>
                </div>
            </div>
        );
    })();

    const nextCard = (() => {
        if (!next) return (
            <div className="sp-sq sp-next">
                <span className="sp-eb">Sonrası boş</span>
                <p className="sp-share">Randevu bağlantınızı paylaşın, müşteri saatini kendi seçsin.</p>
                <button type="button" className="sp-pill wide" onClick={p.onShare}>{p.bookingUrl ? 'Bağlantıyı kopyala' : 'Randevu bağlantısını kur'}</button>
            </div>
        );
        const eta = startOf(next) - nowMin, here = phaseOf(next) === 'arrived';
        const pkg = planOf(next), note = noteOf(next), visit = visitOf(next), st = statusOf(next), wa = waLink(next.customerPhone);
        return (
            <div className="sp-sq sp-next">
                <div className="sp-next-top">
                    <span className="sp-eb">Sıradaki</span>
                    <span><b>{next.startTime}</b> · {here ? 'geldi, bekliyor' : eta > 0 ? `${durTR(eta)} sonra` : eta === 0 ? 'şimdi' : `${durTR(-eta)} gecikti`}</span>
                </div>
                <Person r={next} mask={mask} onOpen={p.onCustomer} />
                {pkg && <PackageRing plan={pkg} />}
                <p className="sp-note">
                    {st && !here && <b className={st.tone}>{capital(st.text)}. </b>}
                    {note || (visit === FIRST ? 'İlk randevusu.' : visit && `Son gelişi ${visit}.`)}
                </p>
                {here ? <button type="button" className="sp-pill wide" disabled={busy} onClick={() => void p.onAdvance(next, 'active')}>İşleme al</button>
                    : wa && <a className="sp-pill wide" href={wa} target="_blank" rel="noreferrer">WhatsApp yaz</a>}
            </div>
        );
    })();

    // ── Günün planı ───────────────────────────────────────────────────────────
    const axis = useMemo(() => planAxis({ items, gaps, nowMin }), [items, gaps, nowMin]);
    const placed = useMemo(() => packLanes(items), [items]);
    const box = (a: number, b: number) => ({ top: axis.y(a) + 3, height: Math.max(26, axis.y(b) - axis.y(a) - 6) });
    const selRes = todayList.find((r) => r.id === picked) ?? null;
    const gap = selRes ? null : gaps.find((g) => g.id === picked) ?? gaps[0] ?? null;
    const shown = selRes ?? (gap ? null : next ?? current ?? null);
    const fits = gap ? fittingServices(gap, services, p.history) : [];
    const svc = fits.find((s) => s.id === svcId) ?? null;
    const people = due.filter((d) => svc ? d.service.id === svc.id : gap && d.service.duration <= gap.to - gap.from).slice(0, 2);
    const pick = (id: string) => { setPicked(id); setSvcId(null); };
    const nowIn = axis.height > 0 && nowMin >= axis.from && nowMin <= axis.to;

    const aside = (() => {
        if (gap) return (
            <div className="sp-sq">
                <span className="sp-eb">Boş saat</span>
                <div className="sp-gap-top"><b>{hhmm(gap.from)}–{hhmm(gap.to)}</b><span>{durTR(gap.to - gap.from)}</span></div>
                {fits.length > 0 && <>
                    <p className="sp-sub">Bu araya sığan işler</p>
                    <div className="sp-chips">
                        {fits.map((s) => (
                            <button key={s.id} type="button" className="sp-pill" aria-pressed={svc?.id === s.id}
                                onClick={() => setSvcId(svc?.id === s.id ? null : s.id)}><span>{s.name}</span><small>{s.duration} dk</small></button>
                        ))}
                    </div>
                </>}
                {people.map((d) => {
                    const href = waLink(d.customer.phone, buildRebookInvite({
                        customerName: d.customer.name, service: d.service.name, bookingUrl: p.bookingUrl || undefined,
                        businessName: settings.businessName, emoji: comms.emoji,
                    }));
                    return (
                        <div key={d.customer.id} className="sp-due">
                            <div>
                                <button type="button" onClick={() => p.onCustomer(d.customer.id)}><Name>{mask(d.customer.name)}</Name></button>
                                <span>{d.packageLeft > 0 ? `Paketinde ${d.packageLeft} seans var, ${d.days} gün oldu` : `${d.service.name} zamanı geldi, ${d.days} gün oldu`}</span>
                            </div>
                            {href && <a className="sp-pill" href={href} target="_blank" rel="noreferrer" aria-label={`${mask(d.customer.name)} kişisine WhatsApp yaz`}>Yaz</a>}
                        </div>
                    );
                })}
                <button type="button" className="sp-hap ink wide" onClick={() => p.onAdd({ slot: hhmm(gap.from), serviceId: svc?.id })}>
                    {svc ? `${svc.name} ekle` : `${capital(p.resWord)} ekle`}
                </button>
            </div>
        );
        if (!shown) return null;
        const pkg = planOf(shown), st = statusOf(shown), note = noteOf(shown), visit = visitOf(shown), money = paidOf(shown);
        const act = mainAction(shown), wa = waLink(shown.customerPhone);
        // Şu anki kişinin düğmesi yukarıda duruyor; aynı eylem iki kez çizilmez
        const isNow = shown.id === current?.id;
        const rows: { k: string; v: string; tone?: string }[] = [
            ...(st ? [{ k: 'durum', v: st.text, tone: st.tone }] : []),
            ...(!st && shown.reminder24hSent ? [{ k: 'hatırlatma', v: 'cevap bekleniyor' }] : []),
            ...(money > 0 ? [{ k: 'ödeme', v: fmtTL(money) }] : []),
            ...(note ? [{ k: 'not', v: note }] : []),
            ...(visit ? [{ k: visit === FIRST ? 'geliş' : 'son geliş', v: visit }] : []),
        ];
        return (
            <div className="sp-sq">
                <div className="sp-next-top"><span className="sp-eb">{capital(p.resWord)}</span><b>{shown.startTime}</b></div>
                <Person r={shown} mask={mask} onOpen={p.onCustomer} />
                {pkg && <PackageRing plan={pkg} />}
                {rows.length > 0 && <dl>{rows.map((x) => <div key={x.k}><dt>{x.k}</dt><dd className={x.tone}>{x.v}</dd></div>)}</dl>}
                <div className="sp-side-acts">
                    {isNow || !act ? wa && <a className="sp-pill ink" href={wa} target="_blank" rel="noreferrer">WhatsApp yaz</a>
                        : <button type="button" className="sp-pill ink" disabled={busy} onClick={act.run}>{act.label}</button>}
                    {!isNow && manage(shown)}
                </div>
            </div>
        );
    })();

    const edit = editing ? todayList.find((r) => r.id === editing) : undefined;
    return (
        <div className="sp">
            <section className="sp-row" aria-label="Şu an">{nowCard}{nextCard}</section>
            {p.children}
            <section aria-label="Günün planı">
                <div className="sp-line">
                    <h2 className="sp-eb">Bugün{todayList.length > 0 && ` · ${todayList.length} ${p.resWord}`}</h2>
                    <i />
                    <label title="Ortak ekranda müşteri soyadını gizler">
                        <Lock aria-hidden="true" />Gizlilik
                        <input type="checkbox" checked={p.privacy} onChange={(e) => p.onPrivacy(e.target.checked)} />
                    </label>
                </div>
                <div className="sp-row plan">
                    <div className="sp-plan">
                        {past.length > 0 && (
                            <div className="sp-past">
                                {pastSum.done > 0 && <b>{pastSum.done} iş bitti</b>}
                                {pastSum.paid > 0 && <span>{fmtTL(pastSum.paid)} tahsil edildi</span>}
                                {pastSum.missed > 0 && <span>{pastSum.missed} kişi gelmedi</span>}
                                {pastSum.open.length > 0 && (
                                    <button type="button" className="debt" onClick={() => { setShowPast(true); pick(pastSum.open[0].id); }}>
                                        {pastSum.debt > 0 ? `${fmtTL(pastSum.debt)} ödenmedi` : `${pastSum.open.length} iş kasada kapanmadı`}
                                    </button>
                                )}
                                <button type="button" className="tog" aria-expanded={showPast} onClick={() => setShowPast(!showPast)}>{showPast ? 'Gizle' : 'Göster'}</button>
                            </div>
                        )}
                        {axis.height === 0 ? (
                            <p className="sp-none">
                                {p.hours.off ? 'Bugün kapalı. Çalışma saatlerini Ayarlar’dan değiştirebilirsiniz.' : 'Bugün için başka iş yok, mesai bitti.'}
                                {' '}<button type="button" onClick={() => navigate('/calendar')}>Takvimi aç</button>
                            </p>
                        ) : (
                            <div className="sp-grid" style={{ height: axis.height + 10 }}>
                                {axis.hours.map((h) => <span key={h} className="sp-hour" style={{ top: axis.y(h) }}>{hhmm(h)}</span>)}
                                {gaps.map((g) => {
                                    const on = g.id === gap?.id, left = g.to - g.from - (on && svc ? svc.duration : 0);
                                    return (
                                        <button key={g.id} type="button" className={cn('sp-gap', on && svc && 'filled')} aria-pressed={on}
                                            aria-label={`${hhmm(g.from)}–${hhmm(g.to)} boş, seçenekleri göster`} style={box(g.from, g.to)} onClick={() => pick(g.id)}>
                                            <span>{on && svc ? left > 0 && `${durTR(left)} daha boş` : `${durTR(left)} boş`}</span>
                                            {!on && <b>Doldur</b>}
                                        </button>
                                    );
                                })}
                                {gap && svc && (() => {
                                    const end = gap.from + svc.duration, b = box(gap.from, end);
                                    return (
                                        <div className="sp-ghost" style={{ top: b.top + 8, height: Math.max(30, b.height - (end === gap.to ? 16 : 8)) }}>
                                            <b>{svc.name}</b><span>{hhmm(gap.from)}–{hhmm(end)}</span>
                                        </div>
                                    );
                                })()}
                                {nowIn && <>
                                    <i className="sp-nowline" style={{ top: axis.y(nowMin) }} aria-hidden="true" />
                                    <b className="sp-nowpill" style={{ top: axis.y(nowMin) }}>{hhmm(nowMin)}</b>
                                </>}
                                {placed.map(({ item: r, lane, lanes }) => {
                                    const b = box(startOf(r), endOf(r)), st = statusOf(r), phase = phaseOf(r);
                                    const on = (selRes ?? (gap ? null : shown))?.id === r.id;
                                    return (
                                        <button key={r.id} type="button" aria-pressed={on} onClick={() => pick(r.id)}
                                            className={cn('sp-ap', b.height < 54 && 'one', lanes > 1 && 'multi', st && 'has', phase === 'active' && 'live', st?.tone,
                                                (phase === 'done' || phase === 'completed' || isMissed(r, nowMin)) && 'dim')}
                                            style={{ ...b, '--l': lane, '--n': lanes } as CSSProperties}>
                                            <span className="tx">
                                                <Name>{mask(r.customerName)}</Name>
                                                <small>
                                                    <span className="tm">{r.startTime}–{r.endTime} · </span>
                                                    <span className="sv">{r.service}</span>
                                                    {st && <em><span className="sep">  ·  </span>{st.text}</em>}
                                                </small>
                                            </span>
                                            {lanes === 1 && <span className="du">{durTR(endOf(r) - startOf(r))}</span>}
                                            <i aria-hidden="true" />
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                    <aside className="sp-aside" aria-label="Seçilen">
                        {aside}
                        {(current || gaps.length === 0) && <button type="button" className="sp-pill wide walk" onClick={p.onWalkIn}>Randevusuz müşteri al</button>}
                    </aside>
                </div>
            </section>
            {edit && <EditReservationModal reservation={edit} isOpen onClose={() => setEditing(null)} />}
        </div>
    );
}

function Person({ r, mask, onOpen }: { r: Reservation; mask: (n: string) => string; onOpen: (id?: string) => void }) {
    return (
        <div className="sp-person">
            <span className="sp-av">{initials(r.customerName)}</span>
            <div>
                <button type="button" onClick={() => onOpen(r.customerId)}><Name>{mask(r.customerName)}</Name></button>
                <span>{r.service} · {durTR(endOf(r) - startOf(r))}</span>
            </div>
        </div>
    );
}
