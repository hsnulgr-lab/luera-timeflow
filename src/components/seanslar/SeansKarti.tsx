import { useState, type ReactNode } from 'react';
import { ArrowLeft, Check, Link2, MessageCircle, MoreHorizontal } from 'lucide-react';
import { RightsRing } from '@/components/paketler/parcalar';
import { dayMonth, sayDay, shortDay } from '@/lib/paketKarti';
import {
    STATE, endedText, freeOf, infoOf, isOpen, jobOf, lastNoteOf, leftOf, lineOf, matchPlan, needText, needsOf, nextOf, recordOf, rightNo, stepsOf, timeText, visitsOf, weekdayShort,
    type Book, type JobKey, type Ticket,
} from '@/lib/seansBileti';
import { toHM } from '@/lib/cizelge';
import { cn } from '@/utils/cn';

// Açılan biletin tamamı. Tasarım: docs/seanslar-tasarim (Bilet).

export interface TicketActions {
    open: (id: string | null) => void;
    run: (t: Ticket, job: JobKey) => void;
    /** Uzman ya da kabin listesi */
    pick: (t: Ticket, field: 'staff' | 'unit', from: Element) => void;
    /** Başka gün ya da saat */
    move: (t: Ticket, from: Element) => void;
    missed: (t: Ticket, from: Element) => void;
    more: (t: Ticket, from: Element) => void;
    message: (t: Ticket) => void;
    openPlan: (planId: string) => void;
    note: (t: Ticket, text: string) => void;
}
export interface TicketCardProps {
    b: Book;
    t: Ticket;
    now: number;
    act: TicketActions;
    narrow: boolean;
    /** Müşterinin 90 günden eski seansları da okundu mu */
    full: boolean;
    side?: ReactNode;
}

function Path({ b, t }: { b: Book; t: Ticket }) {
    const over = endedText(t);
    if (over) return <p className="sk-not"><b>{over[0]}</b> {over[1]}</p>;
    const list = stepsOf(b, t);
    return (
        <ol className={cn('yol-s', list.length === 4 && 'dort')}>
            {list.map((s, i) => <li key={i} className={s.at}><i>{s.at === 'ok' && <Check size={11} strokeWidth={3.2} />}</i><b>{s.label}</b><span>{s.sub ?? '\u00a0'}</span></li>)}
        </ol>
    );
}

/** Paket satırı: hangi paket, bu kaçıncı hak, bitince kaç kalır. Bağlı değilse tek basış ister. */
function PlanRow({ b, t, act }: { b: Book; t: Ticket; act: TicketActions }) {
    const p = t.plan, match = matchPlan(b, t);
    if (match) return (
        <div className="pks ilgi">
            <RightsRing p={{ left: leftOf(match), total: match.sessionCount }} />
            <span><b>{match.title} paketi var</b><span>{leftOf(match)} hakkı duruyor, bu seans bağlı değil</span></span>
            <button type="button" className="dgm" onClick={() => act.run(t, 'bagla')}><Link2 size={16} />Bağla</button>
        </div>
    );
    if (!p) return null;
    const left = leftOf(p), no = rightNo(b, t), free = freeOf(b, p), open = isOpen(t);
    const line = open ? left <= 0 ? 'Paketin hakkı bitmiş' : left === 1 ? 'Son hak, bitince paket biter' : `Bitince ${left - 1} hak kalır`
        : free > 0 ? `${free} hak planlanmadı` : left > 0 ? 'Kalan hakların hepsi planlı' : 'Paket bitti';
    return (
        <button type="button" className="pks" onClick={() => act.openPlan(p.id)}>
            <RightsRing p={{ left, total: p.sessionCount }} />
            <span><b>{no ? `${no}. seans, ${p.sessionCount} seanslık paket` : `${p.sessionCount} seanslık paket`}</b><span className={open && left <= 1 ? 'od' : undefined}>{line}</span></span>
            <em>Paketi aç</em>
        </button>
    );
}

function NoteBox({ b, t, act }: { b: Book; t: Ticket; act: TicketActions }) {
    const [draft, setDraft] = useState<string | null>(null);
    const info = infoOf(t), last = lastNoteOf(b, t);
    const finish = () => {
        if (draft !== null && draft.trim() !== t.note) act.note(t, draft.trim());
        setDraft(null);
    };
    return (
        <div className="sk-notu">
            <small>Not{draft === null && <button type="button" onClick={() => setDraft(t.note)}>{t.note ? 'Düzenle' : 'Not ekle'}</button>}</small>
            {info && <p><b>{info}</b></p>}
            {draft !== null
                ? <textarea autoFocus rows={2} value={draft} placeholder="Bu seans için not" aria-label="Bu seans için not"
                    onFocus={(e) => e.currentTarget.setSelectionRange(draft.length, draft.length)} onChange={(e) => setDraft(e.target.value)} onBlur={finish}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); finish(); }
                        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setDraft(null); }
                    }} />
                : t.note ? <p>{t.note}</p> : null}
            {last && <p className="sn">{dayMonth(last.day, b.today)}: {last.note}</p>}
            {!info && !t.note && !last && draft === null && <p className="sn">Not yok</p>}
        </div>
    );
}

function History({ b, t, act, full }: { b: Book; t: Ticket; act: TicketActions; full: boolean }) {
    const [all, setAll] = useState(false);
    const next = nextOf(b, t), past = visitsOf(b, t).filter((x) => x.id !== t.id && !isOpen(x)).reverse(), log = recordOf(b, t);
    // Bir yıla yaklaşan kayıtta gün adı yetmez, yılı da yazılır
    const when = (day: number) => (day < -300 ? `${shortDay(day, b.today)} ${new Date(new Date(`${b.today}T12:00:00`).getTime() + day * 86_400_000).getFullYear()}` : dayMonth(day, b.today));
    return (
        <>
            <div className="sk-kayit">
                <small>Öteki seansları</small>
                {next && <button type="button" className="ky" onClick={() => act.open(next.id)}><time>{sayDay(next.day, b.today)}</time><b>{next.service}</b><span>{toHM(next.start)}</span></button>}
                {past.slice(0, next ? 2 : 3).map((x) => (
                    <button key={x.id} type="button" className="ky" onClick={() => act.open(x.id)}><time>{when(x.day)}</time><b>{x.service}</b><span>{(x.st === 'done' && x.who) || STATE[x.st]}</span></button>
                ))}
                {!next && !past.length && <p className="sn">{!t.r.customerId ? `${b.words.customer} kaydı yok` : full ? 'İlk seansı' : '\u00a0'}</p>}
            </div>
            <div className="sk-kayit">
                <small>Bu seansın kaydı</small>
                {(all ? log : log.slice(0, 2)).map(([at, text], i) => <div key={i} className="ky"><time>{at}</time><b>{text}</b></div>)}
                {!all && log.length > 2 && <button type="button" className="kat2" onClick={() => setAll(true)}>{log.length - 2} kayıt daha</button>}
            </div>
        </>
    );
}

function Tile({ name, value, sub, missing, press }: { name: string; value: string; sub?: string; missing?: boolean; press?: (from: Element) => void }) {
    const inner = <><small>{name}</small><b>{value}</b>{sub && <span>{sub}</span>}</>, cls = missing ? 'bos' : undefined;
    return press ? <button type="button" className={cls} aria-haspopup="menu" onClick={(e) => press(e.currentTarget)}>{inner}</button> : <div className={cls}>{inner}</div>;
}

export function TicketCard({ b, t, now, act, narrow, full, side }: TicketCardProps) {
    const job = jobOf(b, t), line = lineOf(b, t, now), needs = needsOf(b, t, now), wide = !narrow;
    const inside = t.day === 0 && (t.st === 'wait' || t.st === 'act'), late = needs.includes('gelen') || (needs.includes('sonuc') && (t.st === 'next' || t.st === 'onay'));
    const free = isOpen(t) && t.day >= 0, unit = b.units || !!t.where, tiles = 1 + (b.solo ? 0 : 1) + (unit ? 1 : 0);
    const top = (
        <>
            <header className="sk-kim">
                {narrow && <button type="button" className="yuv" aria-label="Listeye dön" data-geri><ArrowLeft size={18} /></button>}
                <div><h2>{t.name}</h2><p>{t.service}{t.phone && <><i>·</i><span>{t.phone}</span></>}</p></div>
                <span className={cn('hap', line.alert && 'alert')}>{inside || needs[0] === 'gelen' ? line.text : line.alert && needs[0] ? needText(b, needs[0]) : STATE[t.st]}</span>
                {side}
            </header>
            <Path b={b} t={t} />
            <div className="sk-is">
                {job ? <button type="button" className="dgm ana" onClick={() => act.run(t, job.key)}>{job.label}</button>
                    : <button type="button" className="dgm" onClick={() => act.message(t)}><MessageCircle size={17} />Mesaj yaz</button>}
                {late && <button type="button" className="dgm iki2" aria-haspopup={t.planId ? 'menu' : undefined} onClick={(e) => act.missed(t, e.currentTarget)}>Gelmedi</button>}
                {job && <button type="button" className="yuv" aria-label="WhatsApp’tan yaz" title="WhatsApp’tan yaz" onClick={() => act.message(t)}><MessageCircle size={18} /></button>}
                <button type="button" className="yuv" aria-label="Diğer işlemler" aria-haspopup="menu" onClick={(e) => act.more(t, e.currentTarget)}><MoreHorizontal size={18} /></button>
            </div>
            <PlanRow b={b} t={t} act={act} />
        </>
    );
    const note = <NoteBox key={t.id} b={b} t={t} act={act} />;
    const rest = (
        <>
            <div className={cn('karo', tiles === 2 && 'iki-k', tiles === 1 && 'bir')}>
                <Tile name={t.day === 0 ? 'Bugün' : `${sayDay(t.day, b.today)}, ${weekdayShort(t.day, b.today)}`} value={timeText(t)} sub={`${t.mins} dk`} press={free && t.st !== 'act' ? (el) => act.move(t, el) : undefined} />
                {!b.solo && <Tile name="Uzman" value={t.who || (free ? 'Seç' : 'Yok')} sub={t.who ? undefined : 'Atanmadı'} missing={free && !t.who} press={free ? (el) => act.pick(t, 'staff', el) : undefined} />}
                {unit && <Tile name={b.words.unit} value={t.where || (free ? 'Seç' : 'Yok')} sub={t.where ? undefined : 'Atanmadı'} missing={free && !t.where} press={free && b.units ? (el) => act.pick(t, 'unit', el) : undefined} />}
            </div>
            {!wide && note}
            <History key={`g${t.id}`} b={b} t={t} act={act} full={full} />
        </>
    );
    return wide ? <div className="sk genis"><div>{top}{note}</div><div>{rest}</div></div> : <div className="sk">{top}{rest}</div>;
}
