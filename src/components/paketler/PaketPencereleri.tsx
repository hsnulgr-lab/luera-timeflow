import { useMemo, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import type { PackageTemplate, TemplateInput } from '@/hooks/usePackageTemplates';
import { evaluateEligibility } from '@/lib/serviceEligibility';
import { hasWa } from '@/lib/phone';
import { phoneText } from '@/lib/cizelge';
import { packageName } from '@/lib/uniteHalka';
import { dayOff, dayMonth, longDay, monthlyDues, monthsLater, tl, type CardSession, type PackageCard } from '@/lib/paketKarti';
import type { Customer, PaymentMethod, Service } from '@/types';
import { Boxes, Money, Segment, Sheet, SheetClose, Stepper } from './parcalar';

// Paket sat · Defterden aktar · Paket tanımları. Tasarım: docs/paketler-tasarim/mark-2.

const MONTHS = [0, 3, 6, 12];
/** Tanımda seçenek dışı bir süre varsa (ör. 9 ay) o da listede durur. */
const monthOptions = (value: number): [number, string][] => [...new Set([...MONTHS, value])].sort((a, b) => a - b)
    .map((m) => [m, m ? `${m} ay` : 'Süresiz']);
const low = (s: string) => s.toLocaleLowerCase('tr');

// ── Paket sat ────────────────────────────────────────────────────────────────

export interface SaleInput {
    customer: Customer | null;
    newCustomer: { name: string; phone: string } | null;
    title: string;
    count: number;
    price: number;
    /** 0 = süresiz */
    months: number;
    /** Şimdi alınan; aktarmada bugüne kadar alınmış olan */
    paid: number;
    method: PaymentMethod;
    /** Kalan için aylık taksit sayısı; 0 = taksitsiz */
    dues: number;
    /** Defterden aktarma: para bugünkü kasaya yazılmaz */
    carry: boolean;
    used: number;
}
interface SaleProps {
    cards: PackageCard[];
    customers: Customer[];
    templates: PackageTemplate[];
    services: Service[];
    sector?: string | null;
    today: string;
    narrow: boolean;
    /** Yenilenen paket: müşteri ve paket dolu gelir */
    renew?: PackageCard;
    /** Müşteri kartından gelindiyse */
    customer?: Customer | null;
    close: () => void;
    openCard: (id: string) => void;
    /** Kaydedilemezse eklenmiş müşteriyi döndürür ki ikinci kez eklenmesin */
    sell: (s: SaleInput) => Promise<{ ok: boolean; customer?: Customer }>;
}
export function SaleSheet({ cards, customers, templates, services, sector, today, narrow, renew, customer: given, close, openCard, sell }: SaleProps) {
    // Tanım yoksa hizmetlerden satılır; fiyat seans sayısıyla çarpılır
    const options = useMemo(() => (templates.length
        ? templates.map((t) => ({ id: t.id, name: packageName(t.name), count: t.sessionCount, price: t.price, months: t.validityMonths ?? 0, unit: 0, target: { name: t.name } as Pick<Service, 'name'>, note: `${t.sessionCount} seans, ${tl(t.price)}` }))
        : services.map((s) => ({ id: s.id, name: s.name, count: 0, price: 0, months: 0, unit: s.price ?? 0, target: s as Pick<Service, 'name'>, note: s.price ? `Seansı ${tl(s.price)}` : `${s.duration} dk` }))), [templates, services]);
    const first = renew ? options.find((o) => o.name === renew.title && (o.unit > 0 || o.count === renew.total)) : undefined;

    const [carry, setCarry] = useState(false);
    const [query, setQuery] = useState('');
    const [customer, setCustomer] = useState<Customer | null>(renew?.customer ?? given ?? null);
    const [fresh, setFresh] = useState<{ name: string; phone: string } | null>(null);
    const [picked, setPicked] = useState(first?.id ?? (renew ? 'own' : ''));
    const [title, setTitle] = useState(renew?.title ?? '');
    const [count, setCount] = useState(renew?.total ?? 6);
    const [price, setPrice] = useState(renew?.price ?? 0);
    const [unit, setUnit] = useState(0);   // fiyat elle yazılınca seansla çarpılmaz
    const [months, setMonths] = useState(first?.months ?? 0);
    const [pay, setPay] = useState<'all' | 'part' | 'later'>('all');
    const [part, setPart] = useState(0);
    const [method, setMethod] = useState<PaymentMethod>('card');
    const [dues, setDues] = useState(0);
    const [used, setUsed] = useState(1);
    const [saving, setSaving] = useState(false);

    const found = useMemo(() => {
        const q = low(query.trim()), no = query.replace(/\D/g, '').replace(/^0/, '');
        return q ? customers.filter((c) => low(c.name).includes(q) || (no.length > 2 && (c.phone ?? '').replace(/\D/g, '').includes(no))).slice(0, 5) : [];
    }, [customers, query]);
    const pick = (o: (typeof options)[number]) => {
        const n = o.count || count;
        setPicked(o.id); setTitle(o.name); setCount(n); setMonths(o.months); setUnit(o.unit);
        setPrice(o.count ? o.price : Math.round(o.unit * n));
        setUsed((u) => Math.min(u, n - 1));
    };
    const recount = (n: number) => { setCount(n); setUsed((u) => Math.min(u, n - 1)); if (unit) setPrice(Math.round(unit * n)); };

    const paid = carry || pay === 'part' ? Math.min(part, price) : pay === 'all' ? price : 0;
    const owed = price - paid, split = !carry && pay !== 'all' && owed > 0 && dues > 0 ? monthlyDues(owed, dues, today) : [];
    const target = options.find((o) => o.id === picked)?.target;
    // Uygulanamayacak işlemi satmak iade borcu yaratır; satılmış olanı aktarmak yalnız kayıttır
    const verdict = customer && title.trim() ? evaluateEligibility(customer, { ...target, name: target && picked !== 'own' ? target.name : title }, sector) : null;
    const blocked = !!verdict?.blocked && !carry;
    const other = customer && !renew ? cards.find((p) => p.plan.customerId === customer.id && !p.cancelled && p.left > 0) : undefined;
    const ready = (!!customer || (!!fresh && fresh.name.trim().length > 1 && hasWa(fresh.phone))) && !!picked && !!title.trim() && !blocked && !saving;

    const save = async () => {
        if (!ready) return;
        setSaving(true);
        const r = await sell({ customer, newCustomer: customer ? null : fresh, title: title.trim(), count, price, months, paid, method, dues: split.length, carry, used: carry ? used : 0 });
        if (r.ok) return;
        if (r.customer) { setCustomer(r.customer); setFresh(null); }
        setSaving(false);
    };
    const preview: PackageCard = {
        id: 'x', name: '', phone: '', title, total: picked ? count : 6, used: carry && picked ? used : 0, left: count, free: count, price, debt: owed, sold: 0, until: null,
        installments: [], cancelled: false, closed: false, seen: null, coming: false, info: '', lastNote: null,
        plan: { id: 'x', customerId: '', title, totalAmount: price, status: 'active', createdAt: today, sessionCount: count, sessionsDone: 0 },
        sessions: carry && picked ? Array.from({ length: used }, (_, i): CardSession => ({ id: `x${i}`, st: 'done', day: -999 + i, time: '', end: 0, mins: 0, who: '', where: '', plain: '' })) : [],
    };
    return (
        <Sheet label={renew ? 'Paketi yenile' : 'Paket sat'} close={close} narrow={narrow} locked={!!query.trim() || (!!picked && !renew)}>
            <header className="pn-bas">
                <h2>{renew ? 'Paketi yenile' : carry ? 'Eski paketi ekle' : 'Paket sat'}</h2>
                {!renew && <Segment label="Tür" value={carry ? 1 : 0} set={(v) => { setCarry(!!v); setPart(0); }} options={[[0, 'Yeni satış'], [1, 'Defterden aktar']]} />}
                <SheetClose close={close} />
            </header>
            <div className="pn-ic">
                <div className="frm">
                    <section>
                        <h3>Müşteri</h3>
                        {customer ? (
                            <div className="kisi"><b>{customer.name}</b><span>{phoneText(customer.phone)}</span>{!renew && <button type="button" onClick={() => { setCustomer(null); setQuery(''); }}>Değiştir</button>}</div>
                        ) : (
                            <>
                                <input className="gir" value={fresh ? fresh.name : query} placeholder="İsim ya da telefon" aria-label="Müşteri ara" autoComplete="off"
                                    onChange={(e) => { if (fresh) setFresh({ ...fresh, name: e.target.value }); else setQuery(e.target.value); }}
                                    onKeyDown={(e) => { if (e.key === 'Enter' && !fresh && found[0]) { e.preventDefault(); setCustomer(found[0]); } }} />
                                {fresh ? (
                                    <>
                                        <input className="gir" value={fresh.phone} onChange={(e) => setFresh({ ...fresh, phone: e.target.value })} placeholder="Telefon, 05xx xxx xx xx" aria-label="Yeni müşterinin telefonu" inputMode="tel" autoFocus />
                                        <p className="ack-not">Yeni müşteri olarak eklenecek. <button type="button" className="bag" onClick={() => setFresh(null)}>Listeden seç</button></p>
                                    </>
                                ) : query.trim() && (
                                    <div className="onr">
                                        {found.map((c) => <button key={c.id} type="button" onClick={() => setCustomer(c)}><b>{c.name}</b><span>{phoneText(c.phone)}</span></button>)}
                                        <button type="button" onClick={() => { const digits = query.replace(/\D/g, ''); setFresh(digits.length > 6 ? { name: '', phone: query.trim() } : { name: query.trim(), phone: '' }); }}><b>“{query.trim()}”</b><span>Yeni müşteri olarak ekle</span></button>
                                    </div>
                                )}
                            </>
                        )}
                        {other && <p className="ack-not">Süren paketi var: {other.title}, {other.left} hak. <button type="button" className="bag" onClick={() => openCard(other.id)}>Aç</button></p>}
                    </section>
                    <section>
                        <h3>Paket</h3>
                        <div className="tnm">
                            {options.map((o) => <button key={o.id} type="button" aria-pressed={picked === o.id} onClick={() => pick(o)}><b>{o.name}</b><span>{o.note}</span></button>)}
                            <button type="button" aria-pressed={picked === 'own'} className="tek" onClick={() => { setPicked('own'); setTitle(''); setUnit(0); }}><b>Özel paket</b></button>
                        </div>
                        {picked === 'own' && <input className="gir" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Paketin adı" aria-label="Paketin adı" maxLength={80} />}
                        {verdict?.blocked && <p className="ack-not od">{carry ? 'Dikkat' : 'Bu müşteriye satılamaz'}: {verdict.message}</p>}
                        {picked && (
                            <div className="stl">
                                <div><small>Seans</small><Stepper label="Seans sayısı" value={count} set={recount} min={1} max={50} /></div>
                                <div><small>Fiyat</small><Money label="Fiyat" value={price} set={(n) => { setPrice(n); setUnit(0); }} /></div>
                                <div className="gns"><small>Geçerlilik</small><Segment label="Geçerlilik" value={months} set={setMonths} options={monthOptions(months)} /></div>
                            </div>
                        )}
                    </section>
                    {picked && (carry ? (
                        <section>
                            <h3>Bugüne kadar</h3>
                            <div className="stl">
                                <div><small>Kullanılan seans</small><Stepper label="Kullanılan seans" value={used} set={setUsed} min={0} max={count - 1} /></div>
                                <div><small>Alınan ödeme</small><Money label="Alınan ödeme" value={part} set={setPart} /></div>
                            </div>
                            <p className="ack-not">Bu para bugünkü kasaya yazılmaz.</p>
                        </section>
                    ) : price > 0 && (
                        <section>
                            <h3>Ödeme</h3>
                            <div className="stl">
                                <Segment label="Şimdi alınan" value={pay} set={setPay} options={[['all', 'Tamamı'], ['part', 'Bir kısmı'], ['later', 'Sonra']]} />
                                {pay === 'part' && <Money label="Şimdi alınan" value={part} set={setPart} />}
                                {pay !== 'later' && <Segment label="Ödeme yolu" value={method} set={setMethod} options={[['cash', 'Nakit'], ['card', 'Kart'], ['transfer', 'Havale']]} />}
                            </div>
                            {pay !== 'all' && owed > 0 && (
                                <div className="stl"><div><small>Kalan {tl(owed)} için aylık taksit</small><Segment label="Taksit" value={dues} set={setDues} options={[[0, 'Yok'], [2, '2'], [3, '3'], [4, '4'], [6, '6']]} /></div></div>
                            )}
                        </section>
                    ))}
                </div>
                <div className="onz" aria-hidden="true">
                    <b className={customer || fresh?.name ? '' : 'bs'}>{customer?.name || fresh?.name || 'Müşteri'}</b>
                    <span className={title ? '' : 'bs'}>{title || 'Paket'}</span>
                    <Boxes p={preview} today={today} narrow />
                    <dl>
                        <div><dt>Fiyat</dt><dd>{picked ? tl(price) : '–'}</dd></div>
                        <div><dt>{carry ? 'Alınmış' : 'Şimdi alınan'}</dt><dd>{picked ? tl(paid) : '–'}</dd></div>
                        <div className={owed > 0 ? 'kl' : ''}><dt>Kalan</dt><dd>{picked ? tl(owed) : '–'}</dd></div>
                        {split.length > 0 && <div><dt>İlk taksit</dt><dd>{dayMonth(dayOff(split[0].dueDate, today), today)}, {tl(split[0].amount)}</dd></div>}
                        {months > 0 && <div><dt>Son gün</dt><dd>{longDay(dayOff(monthsLater(today, months), today), today)}</dd></div>}
                    </dl>
                </div>
            </div>
            <footer className="pn-alt2">
                <button type="button" className="dgm" onClick={close}>Vazgeç</button>
                <button type="button" className="dgm ana" disabled={!ready} onClick={() => void save()}>{saving ? 'Kaydediliyor' : carry ? 'Paketi ekle' : picked && price === 0 ? 'Ücretsiz ver' : 'Paketi sat'}</button>
            </footer>
        </Sheet>
    );
}

// ── Paket tanımları ──────────────────────────────────────────────────────────

interface Draft { id: string | null; name: string; count: number; price: number; months: number; color?: string }
const draftOf = (t: PackageTemplate): Draft => ({ id: t.id, name: t.name, count: t.sessionCount, price: t.price, months: t.validityMonths ?? 0, color: t.color });
const inputOf = (d: Omit<Draft, 'id'>): TemplateInput => ({ name: d.name.trim(), sessionCount: d.count, price: d.price, validityMonths: d.months || undefined, color: d.color });

interface TemplatesProps {
    templates: PackageTemplate[];
    narrow: boolean;
    close: () => void;
    /** id yoksa yeni tanım; yazılamazsa false döner ve satır açık kalır */
    save: (id: string | null, input: TemplateInput) => Promise<boolean>;
    remove: (t: PackageTemplate) => void;
}
export function TemplatesSheet({ templates, narrow, close, save, remove }: TemplatesProps) {
    // Açık satır yerelde düzenlenir; satır kapanınca yazılır
    const [draft, setDraft] = useState<Draft | null>(null);
    const [saving, setSaving] = useState(false);
    const edit = (d: Partial<Draft>) => setDraft((x) => (x ? { ...x, ...d } : x));
    const settle = async (then: () => void) => {
        if (saving) return;
        const was = draft && templates.find((t) => t.id === draft.id);
        const same = !draft || !draft.name.trim() || (was && JSON.stringify(inputOf(draft)) === JSON.stringify(inputOf(draftOf(was))));
        if (!same) {
            setSaving(true);
            const ok = await save(draft!.id, inputOf(draft!));
            setSaving(false);
            if (!ok) return;
        }
        then();
    };
    const form = draft && (
        <div className="stl">
            <input className="gir" value={draft.name} onChange={(e) => edit({ name: e.target.value })} aria-label="Paketin adı" placeholder="Paketin adı" maxLength={80} autoFocus={!draft.id} />
            <div><small>Seans</small><Stepper label="Seans" value={draft.count} set={(count) => edit({ count })} min={1} max={50} /></div>
            <div><small>Fiyat</small><Money label="Fiyat" value={draft.price} set={(price) => edit({ price })} /></div>
            <div className="gns"><small>Geçerlilik</small><Segment label="Geçerlilik" value={draft.months} set={(months) => edit({ months })} options={monthOptions(draft.months)} /></div>
            <button type="button" className="sil" onClick={() => { const t = templates.find((x) => x.id === draft.id); setDraft(null); if (t) remove(t); }}>{draft.id ? 'Tanımı sil' : 'Vazgeç'}</button>
        </div>
    );
    const line = (d: Draft, open: boolean, run: () => void) => (
        <button type="button" aria-expanded={open} onClick={run}>
            <b>{d.name || 'Adsız paket'}</b><span>{d.count} seans</span><span>{tl(d.price)}</span><span>{d.months ? `${d.months} ay` : 'Süresiz'}</span><ChevronRight size={16} />
        </button>
    );
    return (
        <Sheet label="Paket tanımları" close={() => void settle(close)} narrow={narrow}>
            <header className="pn-bas"><h2>Paket tanımları</h2><SheetClose close={() => void settle(close)} /></header>
            <div className="tnl">
                {!templates.length && !draft && <p className="ack-not">Sattığın paketleri bir kez tanımla, satışta tek basışla seç.</p>}
                {templates.map((t) => {
                    const open = draft?.id === t.id;
                    return <div key={t.id} className={open ? 'ac' : undefined}>{line(open ? draft! : draftOf(t), open, () => void settle(() => setDraft(open ? null : draftOf(t))))}{open && form}</div>;
                })}
                {draft && !draft.id && <div className="ac">{line(draft, true, () => void settle(() => setDraft(null)))}{form}</div>}
            </div>
            <footer className="pn-alt2">
                <p className="ack-not">Satılmış paketler değişmez.</p>
                <button type="button" className="dgm" disabled={saving} onClick={() => void settle(() => setDraft({ id: null, name: '', count: 6, price: 0, months: 0 }))}><Plus size={16} />Yeni tanım</button>
                <button type="button" className="dgm ana" disabled={saving} onClick={() => void settle(close)}>{saving ? 'Kaydediliyor' : 'Tamam'}</button>
            </footer>
        </Sheet>
    );
}
