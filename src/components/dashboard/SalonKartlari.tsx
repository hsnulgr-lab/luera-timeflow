import type { ReactNode } from 'react';
import { Check, Plus, User, Zap } from 'lucide-react';
import { cn } from '@/utils/cn';
import { saatte } from '@/lib/panelGun';
import { unitRing, type RingUnit, type UnitRing } from '@/lib/uniteHalka';
import './salonKartlari.css';

// ── Salon kartları: ünite halkaları + koyu Sıradaki kartı ────────────────────
// Kaynak: Claude Design "Şu an salonda · 3 Halkalar" (2026-12-30, kullanıcı üç
// taslak arasından seçti). Müşteri adı halkada yok: aynı kişi aşağıda "Bugünün
// planı"nda görünüyor.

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
        <div className={cn('sr-rings', cols === 8 ? 'c8' : cols > 5 ? 'c6' : cols === 5 && 'c5', n < 3 && 'few')} style={{ '--cols': cols, '--cols-narrow': narrow } as React.CSSProperties}>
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
    detail: string;
    /** Hatırlatmanın cevabı; mesaj gitmediyse null */
    reply: 'yes' | 'none' | null;
    pkg?: { title: string; done: number; total: number };
}

const OK = <Check className="ok" role="img" aria-label="Gelirim dedi"><title>Hatırlatmaya “Gelirim” dedi</title></Check>;

/** Paket: seans başına bir parça; çok seanslı pakette parça seçilmez, düz çizgi olur. */
function PackageBar({ title, done, total }: NonNullable<NextClient['pkg']>) {
    return (
        <div className="sn-pkg" title={title}>
            <span className="bar" role="img" aria-label={`${title}: ${total} seansın ${done} tanesi yapıldı`}>
                {total <= 12
                    ? Array.from({ length: total }, (_, i) => <i key={i} className={cn(i < done && 'on')} />)
                    : <i className="long"><i style={{ width: `${Math.round((done / total) * 100)}%` }} /></i>}
            </span>
            <span>Paket <b>{done}/{total}</b></span>
        </div>
    );
}

export function SiradakiKart({ time, eta, soon, group, resWord, busyId, onArrived, onOpen, onWalkIn }: {
    /** Bugün sırada kimse yoksa boş */
    time?: string;
    eta: string;
    /** Saati geldi: süre ve "Geldi" düğmesi turuncu */
    soon: boolean;
    /** Aynı saatte başlayan müşteriler */
    group: NextClient[];
    resWord: string;
    busyId: string | null;
    onArrived: (id: string) => void;
    onOpen: (id: string) => void;
    onWalkIn: () => void;
}) {
    if (!time || group.length === 0) {
        return (
            <aside className="sn-card empty" aria-label="Sıradaki">
                <span className="sn-k">Sıradaki</span>
                <h3>Bugün başka {resWord} yok.</h3>
                <button type="button" className="sn-go" onClick={onWalkIn}><Zap />Randevusuz müşteri al</button>
            </aside>
        );
    }
    const etaTag = <span className={cn('sn-eta', soon && 'soon')}>{eta}</span>;
    if (group.length > 1) {
        const shown = group.slice(0, 3);
        return (
            <aside className="sn-card multi" aria-label="Sıradaki">
                <div className="sn-top">
                    <span className="sn-clock">{time}</span>
                    <span className="sn-k">Sıradaki {group.length} müşteri</span>
                    {etaTag}
                </div>
                <div className="sn-list">
                    {shown.map((c) => (
                        <div className="sn-row" key={c.id}>
                            <span className="tx">
                                <span className="nm">
                                    <strong onClick={() => onOpen(c.id)}>{c.name}</strong>
                                    {c.reply === 'yes' ? OK : c.reply === 'none' && <em>cevap yok</em>}
                                </span>
                                <small>{c.detail}</small>
                            </span>
                            <button type="button" className="sn-go sm" title="Geldi olarak işaretle"
                                aria-label={`${c.name}: geldi olarak işaretle`} disabled={busyId === c.id} onClick={() => onArrived(c.id)}>
                                Geldi
                            </button>
                        </div>
                    ))}
                    {group.length > shown.length && <span className="sn-more">+{group.length - shown.length} müşteri daha</span>}
                </div>
            </aside>
        );
    }
    const c = group[0];
    return (
        <aside className="sn-card" aria-label="Sıradaki">
            <div className="sn-when">
                <div className="sn-top"><span className="sn-k">Sıradaki</span>{etaTag}</div>
                <span className="sn-clock">{time}</span>
            </div>
            <div className="sn-who">
                <strong onClick={() => onOpen(c.id)}>{c.name}</strong>
                <div className="sn-sub">
                    <span className="tx">{c.detail}</span>
                    {c.reply && <span className="rp">{c.reply === 'yes' ? <>{OK}Gelirim dedi</> : 'Cevap yok'}</span>}
                </div>
                {c.pkg && <PackageBar {...c.pkg} />}
            </div>
            <button type="button" className={cn('sn-go', soon && 'soon')} disabled={busyId === c.id} onClick={() => onArrived(c.id)}>
                <Check />Geldi olarak işaretle
            </button>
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
