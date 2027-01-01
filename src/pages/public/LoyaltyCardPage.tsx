import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Gift } from 'lucide-react';
import type { LoyaltyCard } from '@shared/sadakatKarti';
import './loyaltyCard.css';

// ── Müşterinin sadakat kartı · /kart/<kod> ───────────────────────────────────
// Giriş istemez. Onaylı tasarım: "Cüzdan" (docs/sadakat-karti-tasarim/mark-1).
// Her ziyaret kartta bir delik açar. Sayfaya dönülünce kart tazelenir; yeni
// damga geldiyse deliği o anda açılır.

const FN_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/loyalty-card`;
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

type View = { state: 'loading' | 'missing' | 'failed' } | { state: 'ready'; card: LoyaltyCard };

async function readCard(token: string): Promise<View> {
    try {
        const res = await fetch(FN_URL, {
            method: 'POST', headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${ANON}` },
            body: JSON.stringify({ token }),
        });
        const json = await res.json();
        if (res.ok && json.card) return { state: 'ready', card: json.card };
        // İşlev yüklü değilse de 404 gelir; "kart yok" yalnız işlevin kendi sözü.
        return { state: json.error === 'card_not_found' ? 'missing' : 'failed' };
    } catch {
        return { state: 'failed' };
    }
}

/** Ayarlardaki sayılar için düzgün dolan sıralar; başka bir sayıda en yakını. */
const COLUMNS: Record<number, number> = { 5: 5, 6: 3, 8: 4, 10: 5, 12: 4, 15: 5, 20: 5 };
const columnsFor = (need: number) => COLUMNS[need] ?? (need < 5 ? need : need % 4 === 0 ? 4 : 5);

const leftText = (left: number) => (left === 0 ? 'Hediyeniz hazır' : left === 1 ? 'Bir ziyaret kaldı' : `${left} ziyaret kaldı`);

function Card({ card }: { card: LoyaltyCard }) {
    const { salon, logoUrl, name, stamps, need, reward } = card;
    const left = need - stamps;
    return (
        <section className="sk-card">
            <header>
                <span className="sk-logo" aria-hidden="true">{logoUrl ? <img src={logoUrl} alt="" /> : salon.trim().charAt(0).toLocaleUpperCase('tr')}</span>
                <div><h1>{salon}</h1><small>Sadakat kartı</small></div>
            </header>
            <div className="sk-holes" style={{ '--c': columnsFor(need) } as CSSProperties} role="img"
                aria-label={`${need} ziyaretin ${stamps} tanesi doldu. ${leftText(left)}: ${reward}`}>
                {Array.from({ length: need }, (_, i) => (
                    <i key={i} data-on={i < stamps || undefined} style={{ '--i': i } as CSSProperties}>{i === need - 1 && <Gift strokeWidth={1.8} />}</i>
                ))}
            </div>
            <footer>
                <p><small>{left ? 'Hediyeniz' : 'Hediyeniz hazır'}</small><b>{reward}</b></p>
                <p>{name && <small>{name}</small>}{left > 0 && <span>{leftText(left)}</span>}</p>
            </footer>
        </section>
    );
}

export function LoyaltyCardPage() {
    const { token = '' } = useParams();
    return <Page key={token} token={token} />;
}

function Page({ token }: { token: string }) {
    const [view, setView] = useState<View>({ state: 'loading' });
    const [round, setRound] = useState(0);

    useEffect(() => {
        let turn = 0;
        const load = async () => {
            const mine = ++turn, next = await readCard(token);
            // Tazeleme tutmadıysa eldeki kart durur.
            if (mine === turn) setView((was) => (next.state === 'failed' && was.state === 'ready' ? was : next));
        };
        const back = () => { if (document.visibilityState === 'visible') void load(); };
        void load();
        document.addEventListener('visibilitychange', back);
        return () => { turn = -1; document.removeEventListener('visibilitychange', back); };
    }, [token, round]);

    const salon = view.state === 'ready' ? view.card.salon : '';
    useEffect(() => { document.title = salon ? `${salon} · Sadakat kartı` : 'Sadakat kartı'; }, [salon]);

    // Telefonun üst çubuğu sayfanın renginde olsun (uygulamanınki turuncu).
    useEffect(() => {
        const meta = document.querySelector('meta[name="theme-color"]'), was = meta?.getAttribute('content');
        const dark = matchMedia('(prefers-color-scheme: dark)');
        const paint = () => meta?.setAttribute('content', dark.matches ? '#120E08' : '#F3ECE0');
        paint();
        dark.addEventListener('change', paint);
        return () => { dark.removeEventListener('change', paint); if (was) meta?.setAttribute('content', was); };
    }, []);

    return (
        <main className="sk-page">
            <meta name="robots" content="noindex" />
            {view.state === 'loading' && <div className="sk-wait" role="status" aria-label="Kart açılıyor" />}
            {view.state === 'ready' && (
                <>
                    <Card card={view.card} />
                    {view.card.bookSlug && <div className="sk-foot"><Link className="sk-button" to={`/book/${view.card.bookSlug}`}>Randevu al</Link></div>}
                </>
            )}
            {view.state === 'missing' && (
                <section className="sk-note"><h1>Kart bulunamadı</h1><p>Bağlantı geçersiz ya da salon kartı kapattı. Salona yazarsanız yenisini gönderir.</p></section>
            )}
            {view.state === 'failed' && (
                <>
                    <section className="sk-note" role="alert"><h1>Kart açılamadı</h1><p>İnternet bağlantınızı kontrol edip yeniden deneyin.</p></section>
                    <div className="sk-foot"><button type="button" className="sk-button" onClick={() => { setView({ state: 'loading' }); setRound(round + 1); }}>Yeniden dene</button></div>
                </>
            )}
        </main>
    );
}
