import { useLayoutEffect, useMemo, useRef } from 'react';
import { useSlide } from '@/components/paketler/useSlide';
import { calm } from '@/lib/operasyonYuz';
import { clientLine, everyone, findClients, type Client } from '@/lib/musteriKartligi';
import type { Book } from '@/lib/seansBileti';
import { cn } from '@/utils/cn';
import type { Ctx } from './baglam';
import { ClientCard } from './MusteriKarti';
import { Empty } from './parcalar';
import { warningTag } from './sozler';

// Rehber: solda isimler, sağda seçilenin kartı.

const LETTERS = 'ABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZ', LIMIT = 200;
const letterOf = (k: Client) => { const l = k.name.charAt(0).toLocaleUpperCase('tr'); return LETTERS.includes(l) ? l : '#'; };
const rankOf = (l: string) => { const i = LETTERS.indexOf(l); return i < 0 ? LETTERS.length : i; };

export function Directory({ ctx, book, query }: { ctx: Ctx; book: Book; query: string }) {
    const { b, openId, narrow, tight } = ctx, ref = useRef<HTMLDivElement>(null), finding = !!query.trim(), k = openId ? b.byId.get(openId) : undefined;
    const groups = useMemo((): [string, Client[]][] => {
        if (finding) { const l = findClients(b, query); return l.length ? [['', l.slice(0, LIMIT)]] : []; }
        const m = new Map<string, Client[]>();
        for (const x of everyone(b, 'ad')) { const l = letterOf(x); m.set(l, [...(m.get(l) ?? []), x]); }
        return [...m].sort((x, y) => rankOf(x[0]) - rankOf(y[0]));
    }, [b, query, finding]);
    useSlide(ref, groups.map(([, l]) => l.map((x) => x.id).join()).join('|'), query);
    // Açılışta seçili isim görünür yerde; arama değişince başa döner
    const closed = !openId;
    useLayoutEffect(() => {
        const el = ref.current!, on = finding ? null : el.querySelector<HTMLElement>('[aria-current]');
        el.scrollTop = on ? Math.max(0, on.offsetTop - 120) : 0;
    }, [query, finding, closed]);
    const jump = (letter: string) => {
        const el = ref.current!, to = [...el.querySelectorAll<HTMLElement>('[data-h]')].find((x) => rankOf(x.dataset.h!) >= rankOf(letter));
        if (to) el.scrollTo({ top: to.offsetTop, behavior: calm() ? 'auto' : 'smooth' });
    };
    const has = new Set(groups.map(([l]) => l)), index = !finding && b.list.length > 30;
    return (
        <div className="iki rhb">
            <section className="yz lst" aria-label="Müşteriler">
                <div className={cn('kay', index && 'hrf')} ref={ref}>
                    {!groups.length && <Empty text={finding ? `“${query.trim()}” bulunamadı` : 'Henüz müşteri yok'} />}
                    {groups.map(([letter, l]) => (
                        <section key={letter || 'ara'} data-h={letter || undefined}>
                            {letter && <h3>{letter}</h3>}
                            {l.map((x) => {
                                const line = clientLine(x, b.today, ctx.now), tag = warningTag(x, ctx.hidden);
                                return (
                                    <button key={x.id} type="button" data-id={x.id} data-kay={x.id} className={cn('rst', x.today?.st === 'act' && 'act')} aria-current={x.id === openId || undefined}
                                        onClick={() => ctx.open(x.id)} onContextMenu={(e) => { e.preventDefault(); ctx.open(x.id); ctx.more(x, e.currentTarget); }}>
                                        <span><b>{x.name}</b><span className={line.alert ? 'od' : undefined}>{line.text}</span></span>{tag && <em>{tag}</em>}
                                    </button>
                                );
                            })}
                        </section>
                    ))}
                </div>
                {index && <div className="hrl" aria-hidden="true">{[...LETTERS].map((l) => <button key={l} type="button" tabIndex={-1} className={has.has(l) ? undefined : 'yk'} onClick={() => jump(l)}>{l}</button>)}</div>}
            </section>
            {(k || !narrow) && (
                <section className="yz yan" aria-label="Seçili müşteri">
                    {k ? <ClientCard key={k.id} k={k} ctx={ctx} book={book} wide={!tight} roomy back={narrow ? () => ctx.open(null) : undefined} /> : <Empty text="Müşteri seçilmedi" sub="Soldan bir isme bas." />}
                </section>
            )}
        </div>
    );
}
