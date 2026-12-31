import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Layers, Plus, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { useOrgPackages } from '@/hooks/useOrgPackages';
import { usePackageCards } from '@/hooks/usePackageCards';
import { usePackageTemplates } from '@/hooks/usePackageTemplates';
import { useCustomers } from '@/hooks/useCustomers';
import { useReservations } from '@/hooks/useReservations';
import { useResources } from '@/hooks/useResources';
import { useStaff } from '@/hooks/useStaff';
import { usePayments } from '@/hooks/usePayments';
import { useCashEnabled } from '@/hooks/useModules';
import { useWhatsApp } from '@/hooks/useWhatsApp';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme } from '@/contexts/ThemeContext';
import { supabase } from '@/lib/supabase';
import { BeautySessionModal } from '@/components/beauty/BeautySessionModal';
import { EditReservationModal } from '@/components/reservations/EditReservationModal';
import { Deck, OpenCard, type CardActions } from '@/components/paketler/PaketKarti';
import { SaleSheet, TemplatesSheet, type SaleInput } from '@/components/paketler/PaketPencereleri';
import { Digits, Menu, type MenuItem } from '@/components/paketler/parcalar';
import {
    REASON_TEXT, carryNote, dayMonth, isCounted, isOpen, jobOf, monthlyDues, monthsLater, sayDay, scheduleNote, tl, todaySession,
    type CardSession, type Job, type PackageCard,
} from '@/lib/paketKarti';
import { changedSince, inversePatch } from '@/lib/cizelge';
import { spring } from '@/lib/operasyonYuz';
import { sendPackageToKasa } from '@/lib/kasaPackageQueue';
import { planTitle } from '@/lib/packageTitle';
import { hasWa, waLink } from '@/lib/phone';
import { commsForSector } from '@/lib/sectorProfiles';
import { advancePatch } from '@/lib/sessionPhase';
import { buildCancelMessage } from '@/services/waTemplates';
import { sendWhatsApp } from '@/services/whatsapp';
import { todayISO } from '@/utils/date';
import { cn } from '@/utils/cn';
import type { Customer, Reservation } from '@/types';
import '@/components/paketler/paketler.css';

// Kaçan hak düşümü onarımı (153): her seans tarayıcı oturumu başına bir kez.
const HEAL_TRIED = new Set<string>();
const HEAL_BATCH = 20;

// ── Paketler · seans kartları ───────────────────────────────────────────────
// Kâğıt seans kartının yerine geçer. Tasarım: docs/paketler-tasarim/mark-2.
// Paket = treatment_plans (055/064/067). Hak denklemi TEK KAYNAK (packageRights):
// kullanılan + planlı + boşta = toplam. Borç = paketin bedeli − bağlı ödemeler.
// Burası veriyi toplar ve işlemleri yazar; hesap src/lib/paketKarti.ts'te, çizim
// src/components/paketler altında.

type Patch = Partial<Reservation>;
type Fields = NonNullable<Reservation['customFields']>;
interface Undo { run: () => Promise<boolean>; stop?: () => void }
interface Sale { renew?: PackageCard; customer?: Customer | null }
interface Balloon { n: number; text: string; note?: string; undo: boolean }

const CANCEL_NOTICE_MS = 8000;   // iptal haberi geri alma süresi dolunca gider
const NARROW = 948;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
const without = (fields: Reservation['customFields'], ...keys: string[]): Fields =>
    Object.fromEntries(Object.entries(fields ?? {}).filter(([k]) => !keys.includes(k)));
/** Yalnız bizim yazdığımız anahtarlar eski hâline döner; arada eklenen bilgi kalır. */
const fieldsBack = (before: Fields = {}, written: Fields = {}, now: Fields = {}): Fields => {
    const out = { ...now };
    for (const k of new Set([...Object.keys(before), ...Object.keys(written)])) {
        if (before[k] === written[k]) continue;
        if (k in before) out[k] = before[k]; else delete out[k];
    }
    return out;
};

export function BeautyPackages() {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const cashOn = useCashEnabled();
    const { dark } = useTheme();
    const { orgId, user } = useAuth();
    const { packages, isLoading: packagesLoading, refresh, addPackage, correctRights, markRenewalOffered, setCancelled } = useOrgPackages();
    const { templates, addTemplate, updateTemplate, removeTemplate } = usePackageTemplates();
    const { customers, customerById, isArchivedCustomer, addCustomer } = useCustomers();
    const { reservations, settings, isLoading: reservationsLoading, updateReservation, fetchReservationById } = useReservations();
    const { resources } = useResources();
    const { staff } = useStaff();
    const { addPayment } = usePayments();
    const { isConnected: waOn } = useWhatsApp();
    const today = todayISO();
    // Hak ekleme ve geri verme yalnız yöneticide; her biri deftere yazılır
    const canCorrect = user?.role === 'Admin';

    const [openId, setOpenId] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [sale, setSale] = useState<Sale | null>(null);
    const [saleCustomerId, setSaleCustomerId] = useState<string | null>(null);
    const [defsOpen, setDefsOpen] = useState(false);
    const [menu, setMenu] = useState<{ from: Element; items: MenuItem[] } | null>(null);
    const [balloon, setBalloon] = useState<Balloon | null>(null);
    const [session, setSession] = useState<{ customer: Customer; planId: string } | null>(null);
    const [editRes, setEditRes] = useState<Reservation | null>(null);
    const [narrow, setNarrow] = useState(false);
    // Basılan işlem kaydı beklemeden çizilir; kayıt reddedilirse kart eski hâline döner
    const [pending, setPending] = useState<Record<string, Patch>>({});
    // Hak sunucuda düşerken sayı iki kez oynamasın: işlem bitene dek bu değer geçerli
    const [held, setHeld] = useState<Record<string, number>>({});

    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 30_000);
        return () => clearInterval(timer);
    }, []);
    const [orgSolo, setOrgSolo] = useState(false);
    useEffect(() => {
        if (!orgId) return;
        let live = true;
        void supabase.from('organizations').select('solo').eq('id', orgId).maybeSingle()
            .then(({ data }) => { if (live && data) setOrgSolo(Boolean(data.solo)); });
        return () => { live = false; };
    }, [orgId]);
    const solo = orgSolo || staff.filter((s) => s.isActive !== false).length <= 1;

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

    // Müşteri kartından "Paket Sat" ile gelindiğinde (?sat=<id>) satış penceresi o
    // müşteriyle, Kasa'daki "Paketi aç" ile gelindiğinde (?paket=<planId>) o kart açılır.
    const wanted = searchParams.toString();
    const [read, setRead] = useState('');
    if (read !== wanted) {
        setRead(wanted);
        if (searchParams.get('sat')) setSaleCustomerId(searchParams.get('sat'));
        if (searchParams.get('paket')) setOpenId(searchParams.get('paket'));
    }
    // Param temizlenir ki geri/yenilemede tekrar açılmasın.
    useEffect(() => {
        if (!searchParams.has('sat') && !searchParams.has('paket')) return;
        searchParams.delete('sat');
        searchParams.delete('paket');
        setSearchParams(searchParams, { replace: true });
    }, [searchParams, setSearchParams]);

    // ── Kaçan hak düşümünü onar (153) ────────────────────────────────────────
    // Hak, seans tamamlanınca ayrı bir istekle düşülüyor (useReservations).
    // O istek ağda kaybolursa seans "tamamlandı + pakete bağlı + sayılmadı"
    // kalır ve paket fazla hak gösterir. Sayfa açılınca bir kez yeniden
    // deneniyor: 078/094 çekirdeği sayılmışı yeniden saymaz (paket_sayildi),
    // yani tekrar zararsız. Yalnız aktif paketler — bitmiş pakette düşülecek
    // hak yok, orada sessiz bayrak basmak sorunu gizlerdi.
    useEffect(() => {
        if (packagesLoading || !packages.length) return;
        const activeIds = new Set(packages.filter((p) => p.status === 'active').map((p) => p.id));
        const pending = reservations.filter((r) => r.status === 'completed'
            && !r.customFields?.paket_sayildi
            && activeIds.has(String(r.customFields?.paket_plan_id ?? ''))
            && !HEAL_TRIED.has(r.id)).slice(0, HEAL_BATCH);
        if (!pending.length) return;
        pending.forEach((r) => HEAL_TRIED.add(r.id));
        void (async () => {
            let counted = 0;
            for (const r of pending) {
                const { data, error } = await supabase.rpc('consume_plan_session', {
                    p_plan_id: String(r.customFields?.paket_plan_id),
                    p_reservation_id: r.id,
                });
                if (error) { console.error('Paket hakkı onarılamadı:', error); continue; }
                if ((data as { counted?: boolean } | null)?.counted) counted += 1;
            }
            if (!counted) return;
            toast.success(`${counted} tamamlanmış seans paketten düşüldü`, {
                description: 'Tamamlanırken düşülememişti; haklar güncellendi.',
            });
            void refresh();
        })().catch(console.error);
    }, [packagesLoading, packages, reservations, refresh]);

    // ── Kartlar ──────────────────────────────────────────────────────────────
    const rows = useMemo(() => (Object.keys(pending).length ? reservations.map((r) => (pending[r.id] ? { ...r, ...pending[r.id] } : r)) : reservations), [reservations, pending]);
    const placeOf = useCallback((id?: string) => resources.find((r) => r.id === id)?.name ?? '', [resources]);
    const { cards, open, loading, failed, loadPaid, reload } = usePackageCards({
        orgId, packages, held, plansLoading: packagesLoading, rows, rowsLoading: reservationsLoading, customerById, isArchived: isArchivedCustomer, placeOf, solo, today, now, openId,
    });
    const running = useMemo(() => cards.filter((p) => p.left > 0 && !p.cancelled).length, [cards]);
    const owed = useMemo(() => cards.reduce((sum, p) => sum + (p.cancelled ? 0 : p.debt), 0), [cards]);
    const activeCustomers = useMemo(() => customers.filter((c) => !isArchivedCustomer(c.id)), [customers, isArchivedCustomer]);
    const ownTemplates = useMemo(() => [...templates].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [templates]);
    const other = useMemo(() => (open ? cards.find((x) => x.id !== open.card.id && x.plan.customerId === open.card.plan.customerId && x.left > 0 && !x.cancelled) : undefined), [cards, open]);

    // Bekleyen kayıtlar ve geri alma hep en güncel veriyi ve işlevi görsün
    const live = useRef({ reservations, open, correctRights, setCancelled, updateReservation, refresh, loadPaid, reload });
    // Yeni yazılan satır, liste onu gösterene dek buradan okunur
    const fresh = useRef(new Map<string, Reservation>());
    useLayoutEffect(() => {
        if (live.current.reservations !== reservations) fresh.current.clear();
        live.current = { reservations, open, correctRights, setCancelled, updateReservation, refresh, loadPaid, reload };
    });
    const rowOf = (id: string) => fresh.current.get(id) ?? live.current.reservations.find((r) => r.id === id) ?? live.current.open?.rows.find((r) => r.id === id);
    // Aynı randevunun işleri sıraya girer: kayıt sürerken basılan sonraki adım kaybolmaz,
    // aynı düğmeye ikinci basış sayılmaz.
    const queue = useRef(new Map<string, { key: string; tail: Promise<unknown> }>());
    const turn = async <T,>(id: string, key: string, job: () => Promise<T>): Promise<T | null> => {
        const was = queue.current.get(id);
        if (was?.key === key) return null;
        const tail = (was?.tail ?? Promise.resolve()).then(job), me = { key, tail: tail.catch(() => null) };
        queue.current.set(id, me);
        try { return await tail; } finally { if (queue.current.get(id) === me) queue.current.delete(id); }
    };

    // ── Haber balonu ve geri alma ────────────────────────────────────────────
    const undos = useRef<Undo[]>([]);
    const say = useCallback((text: string, opts: { note?: string; undo?: boolean } = {}) =>
        setBalloon((b) => ({ n: (b?.n ?? 0) + 1, text, note: opts.note, undo: !!opts.undo })), []);
    useEffect(() => {
        if (!balloon) return;
        const timer = setTimeout(() => setBalloon(null), balloon.undo ? 7000 : 3200);
        return () => clearTimeout(timer);
    }, [balloon]);
    const done = (text: string, run: Undo['run'], note?: string): Undo => {
        const job: Undo = { run };
        undos.current = [...undos.current.slice(-19), job];
        say(text, { undo: true, note });
        return job;
    };
    const undo = useCallback(async () => {
        const job = undos.current.pop();
        if (!job) return;
        job.stop?.();
        if (await job.run()) say('Geri alındı');
    }, [say]);

    const save = async (id: string, patch: Patch, onCounted?: (n: number) => void): Promise<Reservation | null> => {
        setPending((all) => ({ ...all, [id]: patch }));
        const saved = await live.current.updateReservation(id, patch, onCounted && { onCounted });
        if (saved) fresh.current.set(id, saved);
        setPending((all) => { const rest = { ...all }; delete rest[id]; return rest; });
        live.current.reload();
        return saved;   // Olmadıysa sebebini kayıt yolu söylüyor
    };
    const hold = (planId: string, n: number | null) => setHeld((all) => {
        const rest = { ...all };
        if (n === null) delete rest[planId]; else rest[planId] = n;
        return rest;
    });
    /** Sayıyı sunucudan okuyup sabitlemeyi kaldırır. */
    const settle = async (planId: string) => { await live.current.refresh(); hold(planId, null); live.current.reload(); };
    const revert = async (before: Reservation, written: Reservation, patch: Patch): Promise<boolean> => {
        const row = rowOf(before.id);
        if (!row || changedSince(written, row, patch)) {
            say(`${firstName(before.customerName)} bu arada değişti, geri alınmadı`);
            return false;
        }
        return !!await save(before.id, { ...inversePatch(before, patch), ...(patch.customFields ? { customFields: fieldsBack(before.customFields, written.customFields, row.customFields) } : {}) });
    };
    const undoTurn = async (id: string, job: () => Promise<boolean>) => !!await turn(id, 'geri al', job);
    const step = (r: Reservation, patch: Patch, text: string, note?: string): Promise<Undo | null> => turn(r.id, text, async () => {
        const before = rowOf(r.id) ?? r, saved = await save(r.id, patch);
        return saved && done(text, () => undoTurn(r.id, () => revert(before, saved, patch)), note);
    });
    /** Hak düzeltmesi: sayı ve deftere yazılan sebep. Olmazsa nedenini söyler. */
    const correct = async (planId: string, field: 'total' | 'used', delta: number, reason: string): Promise<boolean> => {
        const r = await live.current.correctRights(planId, field, delta, reason);
        if (!r.ok) toast.error(r.error ?? 'Hak düzeltilemedi');
        else live.current.reload();
        return r.ok;
    };

    // ── Seans: Geldi → İşleme al → İşlemi bitir ──────────────────────────────
    const finish = (p: PackageCard, s: CardSession) => turn(s.r!.id, 'bitir', async () => {
        const r = s.r!, base = p.plan.sessionsDone, patch = advancePatch('completed'), left = p.left - 1;
        const before = rowOf(r.id) ?? r;
        hold(p.id, base);
        // Hakkı bu işlem düşürür; onarım aynı seansı "kaçmış" sanıp araya girmesin.
        // Yanıt gelmezse (ağ) sayı takılı kalmaz ve seans onarıma bırakılır.
        HEAL_TRIED.add(r.id);
        const guard = window.setTimeout(() => { HEAL_TRIED.delete(r.id); void settle(p.id); }, 8000);
        const saved = await save(r.id, patch, (n) => { window.clearTimeout(guard); hold(p.id, n); void settle(p.id); });
        if (!saved) { window.clearTimeout(guard); HEAL_TRIED.delete(r.id); hold(p.id, null); return; }
        done(left > 0 ? `${firstName(p.name)}: 1 hak düştü, ${left} kaldı` : `${firstName(p.name)}: son hak kullanıldı, paket bitti`, () => undoTurn(r.id, async () => {
            hold(p.id, base);
            const ok = await revert(before, saved, patch);
            await settle(p.id);
            return ok;
        }));
    });
    /** Gelmedi: hak dursun (randevu paketten ayrılır) ya da düşsün (kutu kapanır). */
    const missed = async (p: PackageCard, s: CardSession, drop: boolean) => {
        const r = s.r!, name = firstName(p.name), noShowAt = r.noShowAt || new Date().toISOString();
        if (!drop) {
            await step(r, { noShowAt, customFields: { ...without(r.customFields, 'paket_plan_id', 'paket_seans'), paket_gelmedi: p.id } }, `${name} gelmedi, hak duruyor`);
            return;
        }
        await turn(r.id, 'gelmedi', async () => {
            const before = rowOf(r.id) ?? r, patch: Patch = { noShowAt, customFields: { ...r.customFields, paket_sayildi: true } };
            hold(p.id, p.plan.sessionsDone + 1);
            const saved = await save(r.id, patch);
            const ok = !!saved && await correct(p.id, 'used', 1, REASON_TEXT.noShow(dayMonth(s.day, today)));
            if (saved && !ok) await revert(before, saved, patch);
            hold(p.id, null);
            if (!saved || !ok) return;
            done(`${name} gelmedi, 1 hak düştü`, () => undoTurn(r.id, async () => {
                hold(p.id, p.plan.sessionsDone);
                const back = await revert(before, saved, patch) && await correct(p.id, 'used', -1, REASON_TEXT.undo);
                await settle(p.id);
                return back;
            }));
        });
    };
    const giveBack = (p: PackageCard, s: CardSession) => turn(s.r?.id ?? p.id, 'geri ver', async () => {
        const r = s.r, text = `${firstName(p.name)}: hak geri verildi, ${p.left + 1} kaldı`;
        if (r && !isCounted(rowOf(r.id) ?? r)) return say('Hak henüz işleniyor, birazdan yeniden dene');
        if (!await correct(p.id, 'used', -1, REASON_TEXT.giveBack(r ? dayMonth(s.day, today) : ''))) return;
        const again = () => correct(p.id, 'used', 1, REASON_TEXT.undo);
        if (!r) { done(text, again); return; }
        // Bitmiş seans pakette kalır, hakkı düşmemiş sayılır: sonradan iptal edilirse
        // hak ikinci kez dönmesin (156). Gelinmeyen randevu paketten ayrılır.
        const before = rowOf(r.id) ?? r;
        const patch: Patch = { customFields: s.st === 'done' ? { ...r.customFields, paket_hak_yok: true }
            : { ...without(r.customFields, 'paket_plan_id', 'paket_seans', 'paket_sayildi'), paket_gelmedi: p.id } };
        const saved = await save(r.id, patch);
        done(text, () => undoTurn(r.id, async () => (!saved || await revert(before, saved, patch)) && again()));
    });
    const cancelSession = async (p: PackageCard, s: CardSession) => {
        const r = s.r!, notify = waOn && !!r.customerPhone;
        const job = await step(r, { status: 'cancelled' }, `${sayDay(s.day, today)} randevusu iptal edildi, hak boşta`, notify ? 'Müşteriye haber gidecek' : undefined);
        if (!job || !notify) return;
        // Randevu penceresiyle aynı haber; giden haber geri alınamaz, kayıt da düşer
        const timer = window.setTimeout(() => {
            undos.current = undos.current.filter((x) => x !== job);
            const text = buildCancelMessage({ customerName: r.customerName, date: r.date, startTime: r.startTime, service: r.service, businessName: settings.businessName, comms: commsForSector(settings.sector) });
            void sendWhatsApp(r.customerPhone, text, 'cancellation', r.customerId || undefined).then((res) => {
                if (!res.ok && res.reason !== 'not_connected') toast.error('İptal mesajı gönderilemedi', { description: 'Randevu iptal edildi; müşteriye ayrıca haber verin.' });
            });
        }, CANCEL_NOTICE_MS);
        job.stop = () => window.clearTimeout(timer);
    };
    /** WhatsApp'tan ya da online gelen randevuyu pakete bağlar. Bitmişse hak hemen düşer. */
    const link = async (p: PackageCard) => {
        const l = p.loose;
        if (!l) return;
        const at = `${sayDay(l.day, today)} ${l.time}`;
        if (!l.done) {
            await step(l.r, { customFields: { ...l.r.customFields, paket_plan_id: p.id, paket_seans: `${p.total - p.free + 1}/${p.total}` } }, `${at} pakete bağlandı, 1 hak ayrıldı`);
            return;
        }
        const sent = await turn(l.r.id, 'bağla', async () => supabase.rpc('cover_reservation_from_plan', { p_plan_id: p.id, p_reservation_id: l.r.id }));
        if (!sent) return;
        const { error } = sent;
        if (error) {
            console.error('Seans pakete bağlanamadı:', error);
            toast.error('Seans pakete bağlanamadı', { description: /already_paid/.test(error.message) ? 'Bu seansın ödemesi alınmış.' : 'Sayfayı yenileyip yeniden dene.' });
        } else say(`${at} pakete bağlandı, 1 hak düştü`);
        await Promise.all([fetchReservationById(l.r.id), refresh()]);
        reload();
    };

    // ── Paket ────────────────────────────────────────────────────────────────
    // Burada ödeme ALINMAZ: yöntem, tutar ve fiş Kasa'da belirlenir.
    const sendToKasa = (p: PackageCard) => {
        sendPackageToKasa(p.id);
        toast.success(`${p.name} kasaya gönderildi · ${tl(p.debt)}`);
        navigate(`/kasa?paket=${p.id}`);
    };
    // Yeni seans penceresi, basılan paket seçili olarak.
    const planSession = (p: PackageCard) => { if (p.customer) setSession({ customer: p.customer, planId: p.id }); };
    const cancelPackage = async (p: PackageCard) => {
        if (!await setCancelled(p.id, true)) { toast.error('Paket iptal edilemedi'); return; }
        // İptal pakete bağlı kalan randevu Kasa'da ₺0 görünürdü: bağları çözülür
        const planned = p.sessions.filter((s) => s.r && isOpen(s)).map((s) => s.r!);
        await Promise.all(planned.map((r) => save(r.id, { customFields: without(r.customFields, 'paket_plan_id', 'paket_seans') })));
        setOpenId(null);
        done(`${firstName(p.name)}: paket iptal edildi`, async () => {
            if (!await live.current.setCancelled(p.id, false)) { toast.error('Paket geri açılamadı'); return false; }
            await Promise.all(planned.map((r) => save(r.id, { customFields: r.customFields ?? {} })));
            return true;
        });
    };
    const reopenPackage = async (p: PackageCard) => {
        if (!await setCancelled(p.id, false)) { toast.error('Paket geri açılamadı'); return; }
        done(`${firstName(p.name)}: paket geri açıldı`, () => live.current.setCancelled(p.id, true));
    };
    // Biten pakette yenileme teklifi: taslak açılır, paket bir kez damgalanır.
    const message = async (p: PackageCard) => {
        if (!hasWa(p.phone)) { toast.error('Müşterinin geçerli telefonu kayıtlı değil'); return; }
        const over = p.left <= 0 && !p.cancelled, name = firstName(p.name);
        window.open(waLink(p.phone, over ? `Merhaba ${name} 🌸 *${p.plan.title}* paketiniz tamamlandı — emeğinize sağlık! Yenilemek isterseniz size özel bir plan hazırlayalım ✨` : `Merhaba ${name}`)!, '_blank');
        if (over && !p.plan.renewalOfferedAt && await markRenewalOffered(p.id)) reload();
        say(`${name} için mesaj hazır`);
    };
    const run = (p: PackageCard, job: Job) => {
        const s = todaySession(p), name = firstName(p.name);
        if (job === 'geldi' && s?.r) void step(s.r, { ...advancePatch('arrived'), ...(s.r.noShowAt ? { noShowAt: null } : {}) }, `${name} geldi, bekliyor`);
        else if (job === 'al' && s?.r) void step(s.r, advancePatch('active'), `${name} işleme alındı`);
        else if (job === 'bitir' && s?.r) void finish(p, s);
        else if (job === 'bagla') void link(p);
        else if (job === 'ode') sendToKasa(p);
        else if (job === 'planla') planSession(p);
        else if (job === 'yenile') setSale({ renew: p });
        else if (job === 'ac') void reopenPackage(p);
    };

    // ── Menüler ──────────────────────────────────────────────────────────────
    const missedItems = (p: PackageCard, s: CardSession): MenuItem[] => [
        { label: 'Gelmedi, hak dursun', run: () => void missed(p, s, false) },
        { label: 'Gelmedi, hak düşsün', run: () => void missed(p, s, true) },
    ];
    const boxMenu = (p: PackageCard, s: CardSession, from: Element) => {
        const r = s.r, when = r ? [`${sayDay(s.day, today)} ${s.time}`, s.who].filter(Boolean).join(', ') : s.plain === 'defterden' ? 'Defterden aktarıldı' : undefined;
        const items: MenuItem[] = [];
        if (s.st === 'done' || s.st === 'no') {
            if (canCorrect) items.push({ label: 'Hakkı geri ver', note: when, run: () => void giveBack(p, s) });
            else if (r) items.push({ label: 'Randevuyu aç', note: when, run: () => setEditRes(r) });
        } else if (r && s.st === 'act') {
            items.push(
                { label: 'İşlemi bitir', note: '1 hak düşer', run: () => void finish(p, s) },
                { label: 'Beklemeye geri al', run: () => void step(r, { arrivedAt: null, serviceEndedAt: null } as unknown as Patch, `${firstName(p.name)} beklemeye alındı`) },
            );
        } else if (r) {
            if (s.day === 0) items.push(s.st === 'wait' ? { label: 'İşleme al', run: () => run(p, 'al') } : { label: 'Geldi', run: () => run(p, 'geldi') });
            if (s.day === 0 && s.st === 'next') items.push(...missedItems(p, s));
            items.push(
                { label: 'Başka güne al', note: when, run: () => setEditRes(r) },
                { label: 'Randevuyu iptal et', note: 'Hak boşa çıkar', bad: true, run: () => void cancelSession(p, s) },
            );
        }
        if (items.length) setMenu({ from, items });
    };
    const moreMenu = (p: PackageCard, from: Element) => {
        const job = jobOf(p, cashOn)?.key, s = todaySession(p), planned = p.sessions.filter(isOpen).length, name = firstName(p.name);
        const items: MenuItem[] = [];
        if (s?.st === 'next') items.push(...missedItems(p, s));
        if (!p.cancelled && !p.closed && p.free > 0 && job !== 'planla' && !p.loose) items.push({ label: 'Seans planla', run: () => planSession(p) });
        if (!p.cancelled && cashOn && p.debt > 0 && job !== 'ode') items.push({ label: 'Ödeme al', note: `${tl(p.debt)} kaldı`, run: () => sendToKasa(p) });
        if (p.customer) items.push({ label: 'Müşteri kartı', run: () => navigate(`/customers?open=${p.customer!.id}`) });
        if (canCorrect && !p.cancelled) {
            if (p.total < 50) items.push({ label: 'Bir hak ekle', run: () => void correct(p.id, 'total', 1, REASON_TEXT.add).then((ok) => { if (ok) done(`${name}: 1 hak eklendi, ${p.left + 1} kaldı`, () => correct(p.id, 'total', -1, REASON_TEXT.undo)); }) });
            if (p.free > 0) items.push({ label: 'Bir hak düş', note: 'Randevusuz gelen seans', run: () => void correct(p.id, 'used', 1, REASON_TEXT.use).then((ok) => { if (ok) done(`${name}: 1 hak düştü, ${p.left - 1} kaldı`, () => correct(p.id, 'used', -1, REASON_TEXT.undo)); }) });
        }
        if (!p.cancelled) items.push({ label: 'Paketi iptal et', note: planned ? `Bağlı ${planned} randevu paketsiz kalır` : undefined, bad: true, run: () => void cancelPackage(p) });
        setMenu({ from, items });
    };
    const act: CardActions = { open: (id) => { setMenu(null); setOpenId(id); }, run, box: boxMenu, more: moreMenu, message: (p) => void message(p) };

    // ── Satış ────────────────────────────────────────────────────────────────
    const sell = async (s: SaleInput): Promise<{ ok: boolean; customer?: Customer }> => {
        const customer = s.customer ?? (s.newCustomer ? await addCustomer({ name: s.newCustomer.name.trim(), phone: s.newCustomer.phone.trim(), customFields: {} }) : null);
        if (!customer) return { ok: false };   // sebebini müşteri kaydı söylüyor
        const owedNow = s.price - s.paid, name = firstName(customer.name);
        const created = await addPackage({
            customerId: customer.id,
            // Ad sayıyı zaten söylüyorsa tekrar eklenmez (telefonla aynı kural).
            title: planTitle(s.title, s.count),
            sessionCount: s.count, validUntil: s.months ? monthsLater(today, s.months) : undefined,
            // Defterde alınmış para bugünkü kasaya yazılmaz: bedel = kalan borç
            totalAmount: s.carry ? owedNow : s.price,
            sessionsDone: s.used,
            notes: s.carry ? carryNote(s.used, s.paid) : s.dues ? scheduleNote(monthlyDues(owedNow, s.dues, today)) : undefined,
        });
        if (!created) { toast.error('Paket kaydedilemedi'); return { ok: false, customer }; }
        const paidNow = s.carry ? 0 : s.paid;
        if (paidNow > 0) {
            const payment = await addPayment({ customerId: customer.id, treatmentPlanId: created.id, type: 'service', method: s.method, amount: paidNow, description: `${created.title} · peşinat` });
            if (!payment) toast.error(`Paket satıldı ama ${tl(paidNow)} ödeme yazılamadı`, { description: 'Karttaki üç noktadan “Ödeme al” ile Kasa’dan yeniden al.', duration: 12_000 });
        }
        await loadPaid();
        setSale(null); setSaleCustomerId(null); setQuery(''); setOpenId(created.id);
        const text = s.carry ? `${name}: eski paket eklendi, ${s.count - s.used} hak kaldı` : `${name}: ${s.count} seanslık paket satıldı`;
        // Para alındıysa geri alma yok: ödeme Kasa'nın kaydı
        if (paidNow > 0) say(text);
        else done(text, async () => { setOpenId(null); return live.current.setCancelled(created.id, true); });
        return { ok: true };
    };
    const saleCustomer = saleCustomerId ? customerById.get(saleCustomerId) : undefined;
    const saleOpen = sale ?? (saleCustomer && !isArchivedCustomer(saleCustomer.id) ? { customer: saleCustomer } : null);
    const closeSale = () => { setSale(null); setSaleCustomerId(null); };

    // ── Klavye: ⌘Z geri al, Esc kapat, Enter asıl iş, oklar kart, F ara, N sat ─
    const sheet = !!saleOpen || defsOpen, outside = !!session || !!editRes;
    const keys = useRef<(e: KeyboardEvent) => void>(() => {});
    useLayoutEffect(() => {
        keys.current = (e) => {
            const el = e.target as HTMLElement, typing = !!el.closest?.('input, textarea, select, [contenteditable=true]');
            if (e.defaultPrevented || outside || menu || sheet) return;
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); void undo(); return; }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'Escape') {
                if (typing && root.current?.contains(el)) { setQuery(''); el.blur(); }
                else if (openId) root.current?.querySelector<HTMLElement>('.prd')?.click();
                return;
            }
            if (typing) return;
            if (openId && open) {
                const way = { ArrowRight: 'Sonraki paket', ArrowLeft: 'Önceki paket' }[e.key];
                if (way) { e.preventDefault(); root.current?.querySelector<HTMLElement>(`.ack [aria-label="${way}"]`)?.click(); return; }
                if (e.key === 'Enter' && !el.closest?.('button:not([data-id]), a')) {
                    const job = jobOf(open.card, cashOn);
                    if (job) { e.preventDefault(); run(open.card, job.key); }
                    return;
                }
            }
            if (e.key === 'f' || e.key === '/') { e.preventDefault(); root.current?.querySelector<HTMLInputElement>('.ara input')?.focus(); }
            else if (e.key === 'n') { e.preventDefault(); setSale({}); }
        };
    });
    useEffect(() => {
        const key = (e: KeyboardEvent) => keys.current(e);
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, []);
    const closeMenu = useCallback(() => setMenu(null), []);

    return (
        <>
            <section ref={root} className={cn('pkt', dark && 'koyu', narrow && 'dar')} aria-label="Paketler">
                <header className="ust-b">
                    <div className="ttl">
                        <h1>Paketler</h1>
                        <p>{cards.length ? <><Digits v={running} /> süren paket{owed > 0 && <>, <Digits v={tl(owed)} /> alınacak</>}</> : loading ? '\u00a0' : 'Seans kartları burada durur'}</p>
                    </div>
                    <label className="ara">
                        <Search size={16} />
                        <input value={query} onChange={(e) => { setQuery(e.target.value); if (openId) setOpenId(null); }} placeholder="İsim, telefon, paket" aria-label="Paketlerde ara" />
                        {query && <button type="button" aria-label="Aramayı temizle" onClick={() => setQuery('')}><X size={14} /></button>}
                    </label>
                    <button type="button" className="dgm sess" aria-label="Paket tanımları" onClick={() => setDefsOpen(true)}><Layers size={17} /><span>Paket tanımları</span></button>
                    <button type="button" className="dgm ana kss" aria-label="Paket sat" onClick={() => setSale({})}><Plus size={17} /><span>Paket sat</span></button>
                </header>
                <Deck cards={cards} query={query} openId={open ? openId : null} narrow={narrow} loading={loading} failed={failed} paused={sheet || outside || !!menu} open={act.open} today={today} nowMin={now.getHours() * 60 + now.getMinutes()}>
                    {(list) => open && (
                        <OpenCard area={root} list={list} p={open.card} records={open.records} other={other} act={act} cashOn={cashOn} narrow={narrow} today={today} nowMin={now.getHours() * 60 + now.getMinutes()} />
                    )}
                </Deck>
                {menu && <Menu {...menu} close={closeMenu} area={root} />}
                {saleOpen && (
                    <SaleSheet key={saleOpen.renew?.id ?? saleOpen.customer?.id ?? 'new'} cards={cards} customers={activeCustomers} templates={ownTemplates} services={settings.services ?? []} sector={settings.sector}
                        today={today} narrow={narrow} renew={saleOpen.renew} customer={saleOpen.customer} close={closeSale} openCard={(id) => { closeSale(); setOpenId(id); }} sell={sell} />
                )}
                {defsOpen && (
                    <TemplatesSheet templates={ownTemplates} narrow={narrow} close={() => setDefsOpen(false)}
                        save={async (id, input) => {
                            const ok = id ? await updateTemplate(id, input) : await addTemplate(input);
                            if (!ok) toast.error('Tanım kaydedilemedi');
                            return ok;
                        }}
                        remove={async (t) => {
                            if (!await removeTemplate(t.id)) { toast.error('Tanım silinemedi'); return; }
                            done(`${t.name} silindi`, () => addTemplate({ name: t.name, sessionCount: t.sessionCount, price: t.price, color: t.color, validityMonths: t.validityMonths }));
                        }} />
                )}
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
                <BeautySessionModal customer={session.customer} preset={{ planId: session.planId }} onClose={() => setSession(null)} onCreated={() => { setSession(null); void refresh(); }} />
            )}
            {editRes && (
                <EditReservationModal reservation={reservations.find((r) => r.id === editRes.id) || editRes} isOpen={!!editRes} onClose={() => { setEditRes(null); reload(); }} />
            )}
        </>
    );
}
