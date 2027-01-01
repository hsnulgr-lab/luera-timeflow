import { useState, type ReactNode } from 'react';
import { ArrowLeft, MessageCircle, MoreHorizontal } from 'lucide-react';
import { RightsRing } from '@/components/paketler/parcalar';
import { cameAfter, clientLine, pastDay, rewardText, rhythmText, sayPast, suggest, visitText, FIELD, type Client, type Clients, type Visit } from '@/lib/musteriKartligi';
import { SEND, SENT, isPromo } from '@/lib/musteriMesaji';
import { dayMonth, tl } from '@/lib/paketKarti';
import { needText, type Book } from '@/lib/seansBileti';
import { cn } from '@/utils/cn';
import { SUMMARY, type Ctx } from './baglam';
import { InfoForm } from './Bilgileri';
import { MessagePanel } from './MesajYaz';
import { Months, Rhythm, Stamps, TextNote, Warning } from './parcalar';
import { infoText, phoneShown, stepLabel } from './sozler';

// Müşterinin tamamı. Kartlık, Geri getirme ve Rehber aynı kartı açar.


const VisitRow = ({ v, b }: { v: Visit; b: Clients }) => (
    <div className="ky"><time>{pastDay(v.day, b.today)}</time><b>{visitText(v)}</b><span>{b.solo ? (v.amount > 0 ? tl(v.amount) : '') : v.who}</span></div>
);
function Done({ k, b, plain }: { k: Client; b: Clients; plain?: boolean }) {
    const [all, setAll] = useState(false), l = [...k.visits].reverse();
    if (!l.length) return <div className="sk-kayit"><small>Yaptırdıkları</small><p className="sn">Henüz ziyareti yok</p></div>;
    return (
        <div className="sk-kayit">
            <small>Yaptırdıkları{l.length > 1 && !plain && <button type="button" onClick={() => setAll(!all)}>{all ? 'Hizmete göre' : `${l.length} ziyaretin hepsi`}</button>}</small>
            <div className={all ? 'uzun' : undefined}>
                {all ? l.map((v) => <VisitRow key={v.day} v={v} b={b} />)
                    : k.services.slice(0, 3).map((s) => <div key={s.name} className="ky"><b>{s.name}</b><span>{s.count} kez</span><time className="sag">{sayPast(s.last, b.today)}</time></div>)}
            </div>
        </div>
    );
}
function SentList({ k, b }: { k: Client; b: Clients }) {
    const l = [...k.sent].reverse().slice(0, 2);
    if (!l.length) return null;
    return (
        <div className="sk-kayit"><small>Giden mesajlar</small>
            {l.map((m, i) => {
                const v = isPromo(m.kind) ? cameAfter(k, m) : undefined;
                return <div key={i} className="ky"><time>{sayPast(m.day, b.today)}</time><b>{SENT[m.kind]}</b>{v && <span>{v.day - m.day} gün sonra geldi</span>}</div>;
            })}
        </div>
    );
}

export function ClientCard({ k, ctx, book, wide, side, back, roomy }: {
    k: Client;
    ctx: Ctx;
    book: Book;
    wide: boolean;
    /** Sağ üstteki düğmeler: önceki, sonraki, kapat */
    side?: ReactNode;
    /** Dar ekranda listeye dönüş */
    back?: () => void;
    /** Rehber: yer var, bütün ziyaretler solda durur */
    roomy?: boolean;
}) {
    const [more, setMore] = useState(false), [peek, setPeek] = useState<string | null>(null);
    const { b, mode, hidden } = ctx, line = clientLine(k, b.today, ctx.now), [often, last] = rhythmText(k), t = k.today, step = stepLabel(book, k), close = () => ctx.setMode(SUMMARY);
    const who = [phoneShown(k, hidden), !b.solo && k.who && `Uzmanı ${k.who}`].filter(Boolean) as string[];
    const place = (x: NonNullable<Client['today']>) => [x.who, x.where].filter(Boolean).join(', ');
    const lone = k.debts.length === 1 && k.plans.some((p) => p.id === k.debts[0].planId);
    const left = <>
        <header className="sk-kim">
            {back && <button type="button" className="yuv kck" aria-label="Listeye dön" onClick={back}><ArrowLeft size={18} /></button>}
            <div><h2>{k.name}</h2><p>{who.map((x, i) => <span key={x}>{i > 0 && <i>·</i>}{x} </span>)}</p></div>
            <span className={cn('hap', line.alert && 'alert')}>{line.text}</span>{side}
        </header>
        <Warning k={k} hidden={hidden} />
        <div className="dzn">
            <p><b>{peek ?? often}</b><span>{peek ? '' : last}</span></p>
            <Rhythm key={k.id} k={k} today={b.today} now={ctx.now} back={330} ahead={45} peek={setPeek} />
            <Months back={330} ahead={45} today={b.today} />
        </div>
        {t && <div className="pkt bgs"><span><b>{t.r.startTime} {t.service}</b><span>{[place(t), `${t.mins} dk`].filter(Boolean).join(', ')}</span></span></div>}
        {!t && k.unwritten && (
            <button type="button" className="pkt" onClick={() => ctx.go(`/reservations?open=${k.unwritten!.id}`)}>
                <span><b>{dayMonth(k.unwritten.day, b.today)} {k.unwritten.r.startTime} {k.unwritten.service}</b><span className="od">{needText(book, 'sonuc')}</span></span><em>Seansı aç</em>
            </button>
        )}
        <div className="sk-is">
            <button type="button" className="dgm ana" onClick={() => (step ? ctx.step(k) : ctx.book(k))}>{step ?? 'Randevu ver'}</button>
            <button type="button" className="dgm" aria-pressed={mode.k === 'mesaj'} onClick={() => ctx.setMode(mode.k === 'mesaj' ? SUMMARY : { k: 'mesaj' })}><MessageCircle size={17} />{t ? SEND.bos.button : SEND[suggest(k, ctx.can).kind].button}</button>
            <button type="button" className="yuv" aria-label="Diğer işlemler" aria-haspopup="menu" onClick={(e) => ctx.more(k, e.currentTarget)}><MoreHorizontal size={18} /></button>
        </div>
        <TextNote key={`i${k.id}`} label="Yaptırmak istediği" value={k.wish} none="Yazılmadı" add="Ekle" hidden={hidden} save={(x) => ctx.edit(k, { fields: { [FIELD.wish]: x || undefined } }, x ? 'İsteği yazıldı' : 'İsteği silindi')} />
        <TextNote key={`n${k.id}`} label="Not" value={k.note} none="Not yok" add="Not ekle" hidden={hidden} save={(x) => ctx.edit(k, { notes: x }, x ? 'Not yazıldı' : 'Not silindi')} />
        <div className="sk-notu"><small>Bilgileri{!hidden && <button type="button" onClick={() => ctx.setMode({ k: 'bilgi' })}>Düzenle</button>}</small><p>{infoText(k, hidden)}</p></div>
        {roomy && k.visits.length > 0 && (
            <div className="sk-kayit"><small>Ziyaretleri</small>
                {[...k.visits].reverse().slice(0, more ? undefined : 6).map((v) => <VisitRow key={v.day} v={v} b={b} />)}
                {!more && k.visits.length > 6 && <button type="button" className="kat2" onClick={() => setMore(true)}>{k.visits.length - 6} ziyaret daha</button>}
            </div>
        )}
    </>;
    const right = mode.k === 'mesaj' ? <MessagePanel key={k.id + (mode.draft ?? '')} k={k} ctx={ctx} draft={mode.draft} close={close} />
        : mode.k === 'bilgi' ? <InfoForm key={k.id} k={k} ctx={ctx} close={close} /> : <>
            {(k.plans.length > 0 || k.debts.length > 0) && <div className="grp">
                {k.plans.map((p) => (
                    <button key={p.id} type="button" className="pkt" onClick={() => ctx.go(`/packages?paket=${p.id}`)}>
                        <RightsRing p={p} size={40} /><span><b>{p.title}</b><span>{p.left === 1 ? 'Son hakkı kaldı' : `${p.left} hakkı var`}</span></span><em>Paketi aç</em>
                    </button>
                ))}
                {k.debts.map((d) => (
                    <button key={d.planId ?? 'seans'} type="button" className="pkt" onClick={() => ctx.pay(d)}><span><b>{tl(d.amount)} ödenmedi</b>{!lone && <span>{d.what}</span>}</span><em>Kasa’da aç</em></button>
                ))}
            </div>}
            {b.stamps && (
                <div className="sdk">
                    <p><b>Sadakat kartı</b>{k.stamps >= b.stamps.need && <button type="button" onClick={() => ctx.gift(k)}>Hediyesini verdim</button>}</p>
                    <Stamps key={k.id} n={k.stamps} need={b.stamps.need} /><small>{rewardText(k.stamps, b.stamps)}</small>
                </div>
            )}
            <Done key={k.id} k={k} b={b} plain={roomy} />
            {k.rating && (
                <div className="sk-kayit">
                    <small>Verdiği puan{k.low && <button type="button" onClick={() => ctx.edit(k, { fields: { [FIELD.seen]: k.rating!.id } }, 'Görüşüldü yazıldı')}>Görüştüm</button>}</small>
                    <p className="pn"><b className={k.low ? 'od' : undefined}>5 üzerinden {k.rating.n}</b>{k.rating.comment && !hidden && <span>“{k.rating.comment}”</span>}</p>
                </div>
            )}
            <SentList k={k} b={b} />
        </>;
    if (wide) return <div className={cn('sk genis', mode.k !== 'ozet' && 'kipli')}><div>{left}</div><div key={mode.k} className="gec">{right}</div></div>;
    return <div className="sk">{mode.k !== 'ozet' ? right : <>{left}{right}</>}</div>;
}
