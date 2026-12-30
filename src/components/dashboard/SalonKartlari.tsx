import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { Check, Plus, User, Zap } from 'lucide-react';
import { cn } from '@/utils/cn';
import { saatte } from '@/lib/panelGun';
import { packageName, rightsLeft, rightsRing, unitRing, type RingUnit, type UnitRing } from '@/lib/uniteHalka';
import './salonKartlari.css';

// ── Salon kartları: ünite halkaları + buzlu camlı Sıradaki kartı ─────────────
// Kaynak: Claude Design "Şu an salonda · 3 Halkalar" ve "Sıradaki kartı · B Cam ve
// ışık" (2026-12-30, ikisini de kullanıcı taslaklar arasından seçti). Müşteri adı
// halkada yok: aynı kişi aşağıda "Bugünün planı"nda görünüyor.

export interface RingCabin extends RingUnit {
    id: string;
    /** İçerideki ya da hazırlanan müşteri; yoksa ünite boştur */
    personId?: string;
    /** Boş ünitede bugün sıradaki seansın saati */
    nextAt?: string;
}

function Ring({ ring }: { ring: UnitRing }) {
    const live = ring.kind === 'busy' || ring.kind === 'soon' || ring.kind === 'over';
    return (
        <span className="sr-ring">
            <svg viewBox="0 0 76 76" aria-hidden="true">
                <circle className="trk" cx="38" cy="38" r="35" pathLength={ring.kind === 'prep' ? 44 : 100} />
                {live && <circle className="arc" cx="38" cy="38" r="35" pathLength={100} style={{ strokeDashoffset: 100 - ring.ratio * 100 }} />}
            </svg>
            {live ? <span className="num"><b>{ring.value}</b><small>{ring.unit}</small></span>
                : ring.kind === 'prep' ? <User />
                    : <Plus className="add" />}
        </span>
    );
}

export function UniteHalkalari({ cabins, nowMin, resWord, onPerson, onFree }: {
    cabins: RingCabin[];
    nowMin: number;
    resWord: string;
    /** Dolu halka: içerideki müşteriyi gösterir */
    onPerson: (reservationId: string) => void;
    /** Boş halka: o üniteyle yeni seans açar */
    onFree: (cabinId: string) => void;
}) {
    // Sekize kadar tek sıra, fazlası eşit sıralar (10 → 5 + 5). Kart darsa
    // dörderli; hangisinin geçerli olduğuna CSS kapsayıcı sorgusu karar verir.
    const n = cabins.length;
    const cols = Math.ceil(n / Math.ceil(n / 8));
    const narrow = Math.ceil(n / Math.ceil(n / 4));
    return (
        <div className={cn('sr-rings', cols === 8 ? 'c8' : cols > 5 ? 'c6' : cols === 5 && 'c5', n < 3 && 'few')} style={{ '--cols': cols, '--cols-narrow': narrow } as CSSProperties}>
            {cabins.map((c) => {
                const ring = unitRing(c, nowMin);
                const text = ring.kind === 'over' ? 'Süre doldu'
                    : ring.kind === 'prep' ? <>Hazırl<span className="kw">anıyor</span><span className="kd">ık</span></>
                        : ring.kind === 'free' ? (c.nextAt ? <><span className="kw">Sıradaki </span>{c.nextAt}<span className="kd"> dolu</span></> : 'Boş')
                            : `Bitiş ${c.freeAt}`;
                const spoken = ring.kind === 'over' ? 'süresi doldu, müşteriyi göster'
                    : ring.kind === 'prep' ? 'hazırlanıyor, müşteriyi göster'
                        : ring.kind === 'free' ? `boş${c.nextAt ? `, sıradaki ${resWord} ${c.nextAt}` : ''}, ${resWord} ekle`
                            : `${ring.value} ${ring.unit} kaldı, ${saatte(c.freeAt ?? '')} bitiyor, müşteriyi göster`;
                return (
                    <button key={c.id} type="button" className={cn('sr-unit', ring.kind)}
                        title={`${c.name}: ${spoken}`} aria-label={`${c.name}: ${spoken}`}
                        onClick={() => (c.personId ? onPerson(c.personId) : onFree(c.id))}>
                        <Ring ring={ring} />
                        <b className="nm">{c.name}</b>
                        <span className="st">{text}</span>
                    </button>
                );
            })}
        </div>
    );
}

export interface NextClient {
    id: string;
    name: string;
    /** Bugünkü işlem; kendi satırında yazar */
    service: string;
    staff?: string;
    /** Hatırlatmanın cevabı; mesaj gitmediyse null */
    reply: 'yes' | 'none' | null;
    pkg?: { title: string; done: number; total: number };
}

const OK = <Check className="ok" role="img" aria-label="Gelirim dedi"><title>Hatırlatmaya “Gelirim” dedi</title></Check>;

/** Paket hakları: küçük halkada kalan hak, yanında paketin adı (kullanıcı altı taslaktan seçti, 2026-12-30). */
function PaketHaklari({ title, done, total }: NonNullable<NextClient['pkg']>) {
    const { left, ratio, word } = rightsRing(done, total);
    const spoken = `${title}: ${total} haktan ${total - left} tanesi kullanıldı, ${left === 0 ? word : `${left} hak kaldı`}`;
    return (
        <div className="sn-pkg" role="img" title={spoken} aria-label={spoken}>
            <span className="rg">
                <svg viewBox="0 0 28 28" aria-hidden="true">
                    <circle className="tr" cx="14" cy="14" r="12.5" />
                    {ratio > 0 && <circle className="on" cx="14" cy="14" r="12.5" pathLength="100" strokeDasharray={`${ratio * 100} 100`} />}
                </svg>
                <span className={cn(left > 99 && 'sm')}>{left}</span>
            </span>
            <b>{word}</b>
            <span className="ad">{packageName(title)}</span>
        </div>
    );
}

/** "Geldi" hareketi en az bu kadar görünür; kayıt daha uzun sürerse onu bekler. */
const LEAVE_MS = 900;

/** Kartın arkasındaki ışık. Turuncu olanı randevu yaklaştıkça belirir. */
const GLOW = <><i className="sn-glow a" /><i className="sn-glow b" /><i className="sn-glow c" /></>;

/** Fare kartın üstündeyken cam hafifçe eğilir, ışık fareyi izler. */
const tilt = {
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
        if (e.pointerType !== 'mouse') return;
        const el = e.currentTarget;
        const box = el.getBoundingClientRect();
        const x = (e.clientX - box.left) / box.width;
        const y = (e.clientY - box.top) / box.height;
        el.style.setProperty('--sn-mx', `${x * 100}%`);
        el.style.setProperty('--sn-my', `${y * 100}%`);
        el.style.setProperty('--sn-ry', `${(x - 0.5) * 5}deg`);
        el.style.setProperty('--sn-rx', `${(0.5 - y) * 4}deg`);
    },
    onPointerLeave: (e: PointerEvent<HTMLElement>) => {
        for (const v of ['--sn-mx', '--sn-my', '--sn-rx', '--sn-ry']) e.currentTarget.style.removeProperty(v);
    },
};

/** Basınca ya da beyaz düğme sağa kaydırılınca işaretler. Yarıda bırakılan kaydırma sayılmaz. */
function GeldiKaydir({ name, busy, onFire }: { name: string; busy: boolean; onFire: () => void }) {
    const from = useRef<number | null>(null);
    const slid = useRef(false);
    const end = (el: HTMLElement) => {
        from.current = null;
        el.style.removeProperty('--sn-x');
        delete el.dataset.drag;
    };
    return (
        <button type="button" className="sn-slide" title="Geldi olarak işaretle" aria-label={`${name}: geldi olarak işaretle`} disabled={busy}
            onPointerDown={(e) => { from.current = e.button === 0 ? e.clientX : null; slid.current = false; }}
            onPointerMove={(e) => {
                if (from.current === null) return;
                const el = e.currentTarget;
                const dx = e.clientX - from.current;
                if (!slid.current && dx > 6) {
                    slid.current = true;
                    el.setPointerCapture(e.pointerId);
                    el.dataset.drag = '1';
                }
                if (slid.current) el.style.setProperty('--sn-x', `${Math.max(0, Math.min(dx, el.clientWidth - 46))}px`);
            }}
            onPointerUp={(e) => {
                const far = slid.current && from.current !== null && e.clientX - from.current > e.currentTarget.clientWidth / 2;
                end(e.currentTarget);
                if (far) onFire();
            }}
            onPointerCancel={(e) => end(e.currentTarget)}
            // Kaydırmanın ardından gelen tıklama ikinci kez işaretlemesin; klavyede (detail 0) kaydırma yok
            onClick={(e) => { if (!slid.current || e.detail === 0) onFire(); }}>
            <span className="tx">Geldi</span>
            <span className="kn"><Check /></span>
        </button>
    );
}

interface NextView {
    time: string;
    eta: string;
    soon: boolean;
    /** Güneşin yüksekliği, 0–1 (`dawn`) */
    rise: number;
    client: NextClient;
}

export function SiradakiKart({ time, eta, soon, rise, group, resWord, busyId, onArrived, onOpen, onWalkIn }: {
    /** Bugün sırada kimse yoksa boş */
    time?: string;
    eta: string;
    /** Saati geldi: süre yazısı turuncu */
    soon: boolean;
    /** Güneşin yüksekliği, 0–1 (`dawn`) */
    rise: number;
    /** Aynı saatte başlayan müşteriler */
    group: NextClient[];
    resWord: string;
    busyId: string | null;
    onArrived: (id: string) => void;
    onOpen: (id: string) => void;
    onWalkIn: () => void;
}) {
    // Kayıt hemen gider. Kart, hareket bitene kadar basılan müşteride kalır; kayıt
    // olmazsa aynı müşteri yerinde durur.
    const [leaving, setLeaving] = useState<(NextView & { until: number }) | null>(null);
    useEffect(() => {
        if (!leaving || busyId === leaving.client.id) return;
        const t = setTimeout(() => setLeaving(null), Math.max(0, leaving.until - Date.now()));
        return () => clearTimeout(t);
    }, [leaving, busyId]);

    if (!leaving && (!time || group.length === 0)) {
        return (
            <aside className="sn-card empty" aria-label="Sıradaki" {...tilt}>
                {GLOW}
                <h3>Bugün başka {resWord} yok</h3>
                <button type="button" className="sn-go" onClick={onWalkIn}><Zap />Randevusuz müşteri al</button>
            </aside>
        );
    }
    const light = (v: number) => ({ '--sn-k': v.toFixed(3) }) as CSSProperties;
    if (!leaving && group.length > 1) {
        const shown = group.slice(0, 3);
        return (
            <aside className="sn-card multi" aria-label="Sıradaki" style={light(rise)} {...tilt}>
                {GLOW}
                <div className="sn-when">
                    <span className="sn-clock">{time}</span>
                    <span className="sn-k"><span className="kw">Sıradaki </span>{group.length} müşteri</span>
                    <span className={cn('sn-eta', soon && 'soon')}>{eta}</span>
                </div>
                <div className="sn-base">
                    <div className="sn-glass">
                        {shown.map((c) => (
                            <div className="sn-row" key={c.id}>
                                <span className="tx">
                                    <span className="nm">
                                        <strong title={c.name} onClick={() => onOpen(c.id)}>{c.name}</strong>
                                        {c.reply === 'yes' ? OK : c.reply === 'none' && <em>cevap yok</em>}
                                    </span>
                                    <small><b>{c.service}</b>{c.staff && ` · ${c.staff}`}</small>
                                    {c.pkg && <small title={c.pkg.title}>Paket: {rightsLeft(c.pkg.done, c.pkg.total)}</small>}
                                </span>
                                <button type="button" className="sn-go sm" title="Geldi olarak işaretle"
                                    aria-label={`${c.name}: geldi olarak işaretle`} disabled={busyId === c.id} onClick={() => onArrived(c.id)}>
                                    Geldi
                                </button>
                            </div>
                        ))}
                        {group.length > shown.length && <span className="sn-more">+{group.length - shown.length} müşteri daha</span>}
                    </div>
                </div>
            </aside>
        );
    }
    const v: NextView = leaving ?? { time: time ?? '', eta, soon, rise, client: group[0] };
    const c = v.client;
    const fire = () => {
        // Başka bir kayıt sürüyorsa basış işlenmez; hareketi de oynatma
        if (busyId || leaving) return;
        setLeaving({ ...v, until: Date.now() + LEAVE_MS });
        onArrived(c.id);
    };
    return (
        <aside className={cn('sn-card one', c.pkg && 'has-pkg', leaving && 'came')} aria-label="Sıradaki" style={light(v.rise)} {...tilt}>
            {GLOW}
            <div className="sn-when">
                <span className="sn-top">
                    <span className="sn-k">Sıradaki</span>
                    <span className={cn('sn-eta', v.soon && 'soon')}>{v.eta}</span>
                </span>
                <span className="sn-clock" key={`${c.id} ${v.time}`}>{v.time}</span>
            </div>
            <div className="sn-base">
                <i className="sn-orb" />
                <div className="sn-glass">
                    <div className="sn-who" key={c.id}>
                        <span className="nm"><strong title={c.name} onClick={() => onOpen(c.id)}>{c.name}</strong>{c.reply === 'yes' && OK}</span>
                        <span className="sn-sub">
                            <span className="sv" title={c.service}>{c.service}</span>
                            {c.staff && <span>{c.staff}</span>}
                            {c.reply === 'none' && <span>cevap yok</span>}
                        </span>
                    </div>
                    {c.pkg && <PaketHaklari key={`${c.id} paket`} {...c.pkg} />}
                    <GeldiKaydir name={c.name} busy={Boolean(leaving) || busyId === c.id} onFire={fire} />
                </div>
            </div>
        </aside>
    );
}

/** Bekleme odası: kimse yokken hiç görünmez. Basınca en uzun bekleyeni seçer. */
export function Bekleyenler({ people, onPick }: { people: { id: string; name: string; mins: number }[]; onPick: (id: string) => void }): ReactNode {
    if (people.length === 0) return null;
    const list = [...people].sort((a, b) => b.mins - a.mins);
    const top = list[0];
    const all = list.map((p) => `${p.name} ${p.mins} dk`).join(' · ');
    return (
        <button type="button" className="sr-wait" title={`Bekleme odasında: ${all}`} aria-label={`Bekleme odasında: ${all}, müşteriyi göster`} onClick={() => onPick(top.id)}>
            <User />
            {list.length === 1
                ? <><b>{top.name}</b><span className={cn(top.mins >= 10 && 'late')}>{top.mins} dk<span className="kw"> bekliyor</span></span></>
                : <><b>{list.length} <span className="kw">kişi </span>bekliyor</b><span className={cn(top.mins >= 10 && 'late')}><span className="kw">en uzun </span>{top.mins} dk</span></>}
        </button>
    );
}
