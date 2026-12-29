import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Check, ChevronUp } from 'lucide-react';
import { deckIndex, wheelStep, WHEEL_GAP, WHEEL_IDLE, type DeckPick } from '../../lib/opportunityDeck';
import './opportunityDeck.css';

// ── Fırsat destesi ───────────────────────────────────────────────────────────
// Tasarım: Claude Design · "TimeFlow panel · seçici tasarımı", C3 Cüzdan
// (kullanıcı seçti, 2026-12-30). Önceki dönen çarkın yerine geçti.
//
// Önde koyu kart: seçili iş, nedeni ve TEK düğmesi. Üstünden sonraki iki işin
// adı okunur; birine basınca o öne gelir. Fare destenin üstündeyken tekerlek
// işleri tek tek değiştirir. Son işten sonra başa döner.
// Renk yalnız krem, koyu ve turuncu: turuncu "bekletme" demektir.

export type OpportunityKind = 'late' | 'freed' | 'pkg' | 'gift' | 'conf' | 'plan' | 'lost' | 'debt';

export interface Opportunity {
    id: string;
    kind: OpportunityKind;
    /** İşin türü: "Paket bitti" */
    label: string;
    /** Müşteri adı */
    name: string;
    /** Neden, uzun hâli: geniş ekranda */
    context: ReactNode;
    /** Neden, kısa hâli: yer darken kesilmesin diye */
    brief: string;
    actionLabel: string;
    /** İş bitip listeden düşerken düğmede bir an görünür */
    doneLabel?: string;
    /** wa = WhatsApp'a çıkan aksiyonlar (simgesi görünür) */
    actionKind: 'wa' | 'ink';
    disabled?: boolean;
    run: () => void | Promise<void>;
}

const URGENT: OpportunityKind[] = ['late', 'freed'];
const isUrgent = (op: Opportunity) => URGENT.includes(op.kind);

const IconWa = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 00-8.6 15.1L2 22l5-1.3A10 10 0 1012 2zm0 18.2a8.2 8.2 0 01-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1112 20.2zm4.5-6.1c-.2-.1-1.4-.7-1.7-.8-.2-.1-.4-.1-.5.1l-.7.9c-.1.2-.3.2-.5.1a6.7 6.7 0 01-3.3-2.9c-.1-.2 0-.4.1-.5l.4-.5.2-.4v-.4l-.7-1.7c-.2-.4-.4-.4-.5-.4h-.5a.9.9 0 00-.7.3 2.8 2.8 0 00-.9 2.1 4.9 4.9 0 001 2.6 11 11 0 004.2 3.7c1.5.6 2 .6 2.7.6a2.4 2.4 0 001.6-1.1 2 2 0 00.1-1.1z" /></svg>
);

export function OpportunityDeck({ items, busy, onAct }: {
    items: Opportunity[];
    /** Aksiyonu süren kaydın id'si — buton kilitlenir */
    busy?: string | null;
    onAct: (op: Opportunity) => void;
}) {
    const rootRef = useRef<HTMLDivElement>(null);
    const wheel = useRef({ ...WHEEL_IDLE, outside: -1e9 });
    const stepBy = useRef<(d: number) => void>(() => {});
    const [pick, setPick] = useState<DeckPick | null>(null);
    // Son basılan iş. Listeden düşünce kartı bir an "oldu" deyip yana çekilir;
    // düşmediyse (pencere açıldı, işlem olmadı) hiçbir şey söylenmez.
    const [acted, setActed] = useState<{ op: Opportunity; out: boolean } | null>(null);

    const n = items.length;
    const done = acted && !items.some((i) => i.id === acted.op.id) ? acted : null;
    const doneId = done?.op.id;
    const holding = Boolean(done && !done.out);

    useEffect(() => {
        if (!acted) return;
        const t = window.setTimeout(
            () => setActed(doneId && !acted.out ? { ...acted, out: true } : null),
            doneId ? (acted.out ? 320 : 800) : 4000,
        );
        return () => window.clearTimeout(t);
    }, [acted, doneId]);

    const cur = deckIndex(items.map((i) => ({ id: i.id, urgent: isUrgent(i) })), pick);
    const show = (to: number) => {
        if (n === 0) return;
        const index = ((to % n) + n) % n;
        setActed(null);
        setPick({ id: items[index].id, index, seen: items.map((i) => i.id) });
    };
    const go = (to: number) => {
        show(to);
        // Basılan şerit karta dönüşüp yok oluyor; odak destede kalsın, oklar sürsün
        rootRef.current?.focus({ preventScroll: true });
    };

    // Tekerlek: React'in onWheel'i sayfa kaymasını durduramıyor, elle bağlanır.
    // Bir kez bağlanır, güncel sırayı stepBy'dan okur. Dışarıda başlayan
    // kaydırma destenin üstünden geçerken kesilmez; yoksa panelde yukarı çıkan
    // kullanıcı destede takılı kalırdı.
    useEffect(() => { stepBy.current = (d) => show(cur + d); });
    const many = n > 1;
    useEffect(() => {
        const root = rootRef.current;
        if (!root || !many) return;
        const outside = (e: WheelEvent) => {
            if (!root.contains(e.target as Node)) wheel.current.outside = e.timeStamp;
        };
        const over = (e: WheelEvent) => {
            if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
            if (e.timeStamp - wheel.current.outside <= WHEEL_GAP) { wheel.current.outside = e.timeStamp; return; }
            e.preventDefault();
            // Firefox satır ya da sayfa sayar, ötekiler piksel
            const { state, step } = wheelStep(wheel.current, e.deltaY * [1, 20, 200][e.deltaMode], e.timeStamp);
            Object.assign(wheel.current, state);
            if (step) stepBy.current(step);
        };
        window.addEventListener('wheel', outside, { passive: true, capture: true });
        root.addEventListener('wheel', over, { passive: false });
        return () => {
            window.removeEventListener('wheel', outside, { capture: true });
            root.removeEventListener('wheel', over);
        };
    }, [many]);

    // Kuyruk boşken modül GİZLENMEZ, sakin bir hâle geçer: yeni kurulan salonda
    // hiç görünmeyen bir yerin varlığını kullanıcı öğrenemiyordu.
    if (n === 0 && !done) {
        return (
            <div className="opp-mod is-empty">
                <strong>Bugün takip işi yok</strong>
                <span>Biten paket, hediye hak eden müşteri ve uzaklaşanlar burada sıraya girer.</span>
            </div>
        );
    }

    const onKeyDown = (e: KeyboardEvent) => {
        const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
        if (!step || n < 2) return;
        e.preventDefault();
        go(cur + step);
    };
    // Kartın üstünde imleci izleyen hafif ışık
    const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
        const box = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty('--lx', `${e.clientX - box.left}px`);
        e.currentTarget.style.setProperty('--ly', `${e.clientY - box.top}px`);
    };

    const total = n + (holding ? 1 : 0);
    const cards = items.map((op, i) => ({ op, at: ((i - cur + n) % n) + (holding ? 1 : 0), out: false }));
    if (done) cards.push({ op: done.op, at: 0, out: done.out });

    return (
        <div className="opp-deck" ref={rootRef} tabIndex={-1} role="group" aria-label="Bugünün takip işleri" onKeyDown={onKeyDown}>
            <div className="opp-stack" data-n={Math.min(total, 3)}>
                {cards.map(({ op, at, out }) => {
                    const front = at === 0 && !out;
                    const finished = front && op.id === doneId;
                    return (
                        <div
                            key={op.id}
                            className={`opp-card${isUrgent(op) ? ' urgent' : ''}`}
                            data-at={out ? 'out' : at > 2 ? 'back' : at}
                            onPointerMove={front ? onPointerMove : undefined}
                        >
                            {front && (
                                <div className="opp-front">
                                    <div className="opp-txt">
                                        <span className="opp-nm" title={op.name}>{op.name}</span>
                                        <span className="opp-why" title={`${op.label} · ${op.brief}`}>
                                            <i aria-hidden="true" />
                                            <span><b>{op.label}</b> · <span className="long">{op.context}</span><span className="short">{op.brief}</span></span>
                                        </span>
                                    </div>
                                    {total > 1 && (
                                        <div className="opp-nav">
                                            <span className="opp-count">{(finished ? Math.min(cur, n) : cur) + 1}/{total}</span>
                                            <button type="button" aria-label="Önceki iş" title="Önceki iş" disabled={n < 2} onClick={() => go(cur - 1)}><ChevronUp /></button>
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        className={`opp-act${finished ? ' done' : ''}`}
                                        disabled={finished || op.disabled || busy === op.id}
                                        title={op.disabled ? 'Müşterinin telefonu kayıtlı değil' : undefined}
                                        onClick={() => { if (op.doneLabel) setActed({ op, out: false }); onAct(op); }}
                                    >
                                        {finished
                                            ? <><Check />{op.doneLabel}</>
                                            : busy === op.id ? '…' : <>{op.actionKind === 'wa' && <IconWa />}{op.actionLabel}</>}
                                    </button>
                                </div>
                            )}
                            {(at === 1 || at === 2) && !out && (
                                <button type="button" className="opp-next" onClick={() => go(items.indexOf(op))}>
                                    <b>{op.name}</b><span>{op.label}</span>
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
