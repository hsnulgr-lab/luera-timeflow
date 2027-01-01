import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Digits, Segment } from '@/components/paketler/parcalar';
import { useSlide } from '@/components/paketler/useSlide';
import { GROUPS, ago, clientLine, findClients, firstGroup, groupsOf, habit, visitText, written, type Client, type Group } from '@/lib/musteriKartligi';
import { SENT } from '@/lib/musteriMesaji';
import type { Book } from '@/lib/seansBileti';
import { OpenCard } from './AcikKart';
import { SUMMARY, type Ctx } from './baglam';
import { MessagePanel } from './MesajYaz';
import { Empty, Months, Rhythm, Warning } from './parcalar';

// Geri getirme: solda gecikenler, sağda gidecek mesaj. Gönderince sıradaki gelir.

const BACK = 210, AHEAD = 30, LIMIT = 200;
const ABOUT: Record<Group, string> = {
    gecikti: 'Kendi gelme düzenini biraz geçti, randevusu yok.', uzak: 'Kendi gelme düzeninin iki katını geçti, randevusu yok.',
    yeni: 'İlk kez geldi, ikinci randevusu yok.', puan: 'Düşük puan verdi, henüz konuşulmadı.', yazilan: 'Son 45 günde yazdıkların ve sonrası.',
};

export function WinBack({ ctx, book, query, area }: { ctx: Ctx; book: Book; query: string; area: RefObject<HTMLElement | null> }) {
    const { b, openId, narrow, open } = ctx, ref = useRef<HTMLDivElement>(null), finding = !!query.trim();
    const groups = useMemo(() => groupsOf(b), [b]), sent = useMemo(() => new Map(written(b).map((x) => [x.k.id, x])), [b]);
    const [group, setGroup] = useState<Group>(() => firstGroup(groups)), [card, setCard] = useState(false);
    const list = useMemo(() => (finding ? findClients(b, query) : groups[group]), [b, query, finding, groups, group]);
    const k = openId ? b.byId.get(openId) : undefined, i = list.findIndex((x) => x.id === openId);
    useSlide(ref, list.map((x) => x.id).join(), `${group}|${query}`);
    useLayoutEffect(() => { ref.current!.scrollTop = 0; }, [query, group]);
    const pick = (g: Group) => { setGroup(g); open(narrow ? null : groups[g][0]?.id ?? null); };
    // Yazılan kişi listeden çıkınca aynı sıradaki kişi seçilir
    const at = useRef(0);
    useEffect(() => {
        if (i >= 0) at.current = i;
        else if (!finding && !narrow && !card && list.length && openId) open(list[Math.min(at.current, list.length - 1)].id);
    }, [i, list, finding, narrow, card, openId, open]);
    const line = (x: Client): { text: string; sub: string; alert?: boolean } => {
        const w = group === 'yazilan' && !finding ? sent.get(x.id) : undefined;
        if (w) return { text: w.came ? `${w.came.day - w.m.day} gün sonra geldi` : x.next || x.today ? 'Randevu aldı' : 'Henüz gelmedi', sub: `${SENT[w.m.kind].replace(' mesajı', '')}, ${ago(-w.m.day)}` };
        return { ...clientLine(x, b.today, ctx.now), sub: habit(x) };
    };
    return (
        <div className="gtr">
            <Segment label="Grup" value={finding ? null : group} set={pick} options={GROUPS.map(([g, title]) => [g, <>{title} <em><Digits v={groups[g].length} /></em></>])} />
            <div className="iki">
                <section className="yz lst" aria-label="Müşteriler">
                    <header className="g-h"><p>{finding ? 'Arama sonucu' : ABOUT[group]}</p><Months back={BACK} ahead={AHEAD} today={b.today} /><span /></header>
                    <div className="kay" ref={ref}>
                        {!list.length && <Empty text={finding ? `“${query.trim()}” bulunamadı` : 'Bu grupta kimse yok'} sub={finding || group === 'yazilan' ? undefined : 'Hepsine yazdın ya da herkes düzenli geliyor.'} />}
                        {list.slice(0, LIMIT).map((x) => {
                            const y = line(x);
                            return (
                                <button key={x.id} type="button" data-id={x.id} data-kay={x.id} className="gst" aria-current={x.id === openId || undefined} onClick={() => open(x.id)} onContextMenu={(e) => { e.preventDefault(); open(x.id); ctx.more(x, e.currentTarget); }}>
                                    <span><b>{x.name}</b><span>{x.last ? visitText(x.last) : 'Ziyareti yok'}</span></span>
                                    <Rhythm k={x} today={b.today} now={ctx.now} back={BACK} ahead={AHEAD} />
                                    <span className="g-s"><b className={y.alert ? 'od' : undefined}>{y.text}</b><span>{y.sub}</span></span>
                                </button>
                            );
                        })}
                    </div>
                </section>
                {(k || !narrow) && (
                    <aside className="yz yan" aria-label="Gidecek mesaj">
                        {k ? (
                            <div className="sk">
                                <header className="sk-kim">
                                    {narrow && <button type="button" className="yuv kck" aria-label="Listeye dön" onClick={() => open(null)}><ArrowLeft size={18} /></button>}
                                    <div><h2>{k.name}</h2><p>{k.visits.length} ziyaret{habit(k) ? `, ${habit(k)} gelir` : ''}</p></div>
                                    <button type="button" className="dgm kck2" onClick={() => { ctx.setMode(SUMMARY); setCard(true); }}>Kartını aç</button>
                                </header>
                                <Warning k={k} hidden={ctx.hidden} />
                                <MessagePanel key={k.id} k={k} ctx={ctx} bareHead skip={i >= 0 && i < list.length - 1 ? () => open(list[i + 1].id) : undefined} />
                            </div>
                        ) : <Empty text="Müşteri seçilmedi" />}
                    </aside>
                )}
            </div>
            {card && k && <OpenCard k={k} ctx={ctx} book={book} area={area} list={list} group={null} close={() => setCard(false)} />}
        </div>
    );
}
