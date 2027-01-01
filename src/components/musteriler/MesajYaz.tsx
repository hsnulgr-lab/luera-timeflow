import { useState, type ReactNode } from 'react';
import { Phone, Send, X } from 'lucide-react';
import { Segment } from '@/components/paketler/parcalar';
import { ago, firstNameOf, promoWait, suggest, toName, visitText, wasAsked, type Client } from '@/lib/musteriKartligi';
import { SEND, SEND_KINDS, SENT, helloLine, isPromo, messageText, type SendKind } from '@/lib/musteriMesaji';
import { hasWa } from '@/lib/phone';
import { DISCOUNT_DAYS, DISCOUNT_PERCENTS, newCode } from '@shared/musteriIndirimi';
import type { Ctx } from './baglam';

// Müşteriye mesaj. En uygun olan seçili gelir; gidecek yazı olduğu gibi görünür.

/** WhatsApp'ın *kalın* yazısı ekranda da kalın görünür. */
const bold = (text: string): ReactNode => text.split('*').map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p));

/** Gönderilemiyorsa sebebi. Tanıtım sayılan mesaj izne ve günde bir sınırına bakar. */
function stopReason(k: Client, kind: SendKind, ctx: Ctx): string | null {
    if (!hasWa(k.phone)) return 'WhatsApp için geçerli bir telefonu yok';
    if (kind === 'puan') return !k.last ? 'Henüz gelmedi, değerlendirme istenmez' : wasAsked(k) ? 'Son ziyareti için istendi' : ctx.can.rating ? null : 'Google yorum bağlantın yok, Ayarlar’daki WhatsApp bölümüne ekle';
    if (!isPromo(kind)) return null;
    if (kind !== 'randevu' && !k.last) return 'Henüz gelmedi, özledik mesajı yazılmaz';
    return k.permit === 'yok' ? 'Kampanya mesajı istemiyor' : promoWait(k, kind, ctx.now);
}

export function MessagePanel({ k, ctx, draft, close, skip, bareHead }: { k: Client; ctx: Ctx; draft?: string; close?: () => void; skip?: () => void; bareHead?: boolean }) {
    // Seçili gelen, mesaj yazılırken değişmez: kayıt yenilenince düğmelerin yeri oynamasın
    const [best] = useState(() => suggest(k, ctx.can)), hello = helloLine(k.name, ctx.comms), [kind, setKind] = useState<SendKind>(draft ? 'bos' : best.kind), [own, setOwn] = useState(draft ?? `${hello}\n`);
    const [percent, setPercent] = useState<number>(15), [code] = useState(() => newCode()), offer = kind === 'indirim' ? { code, percent } : undefined;
    const head = !bareHead && (
        <header className="m-b"><h3>{toName(firstNameOf(k))} mesaj</h3>{close && <button type="button" className="yuv kck" aria-label="Mesajı kapat" onClick={close}><X size={17} /></button>}</header>
    );
    const next = skip && <button type="button" className="dgm iki2" onClick={skip}>Atla</button>;
    if (k.stop) return (
        <div className="msj">{head}
            <p className="sk-not"><b>Mesaj istemediğini yazmış.</b> Buradan mesaj gitmez, istersen arayabilirsin.</p>
            <div className="m-a"><div className="sk-is">{k.phone && <a className="dgm ana" href={`tel:${k.c.phone}`}><Phone size={16} />Ara</a>}{next}</div></div>
        </div>
    );
    const text = kind === 'bos' ? own : messageText(kind, { customerName: k.name, service: k.last ? visitText(k.last) : undefined, businessName: ctx.businessName, comms: ctx.comms, bookingUrl: ctx.bookingUrl, rebookNote: ctx.rebookNote, offer, gone: k.gone, asks: ctx.asks, reviewUrl: ctx.reviewUrl });
    const stop = stopReason(k, kind, ctx), last = k.sent.at(-1), empty = kind === 'bos' && (own.trim().length < 3 || own.trim() === hello);
    const kinds = SEND_KINDS.filter((x) => x !== best.kind && (x !== 'indirim' || ctx.can.discount));
    const note = stop ?? (offer && k.plans.length ? 'Kod paket ödemesinde geçmez' : last && last.day >= -7 ? `Son mesaj ${ago(-last.day)}: ${SENT[last.kind].toLocaleLowerCase('tr')}`
        : isPromo(kind) && !k.permit ? 'Kampanya izni henüz sorulmadı'
            : kind === 'bos' && best.kind === 'bos' && best.why ? best.why
                : ctx.waOn ? 'Salonun WhatsApp hattından gider' : 'WhatsApp’ta hazır yazıyla açılır, göndermek sende');
    return (
        <div className="msj">{head}
            <div className="cip" role="radiogroup" aria-label="Mesaj türü">
                {[best.kind, ...kinds].map((x) => <button key={x} type="button" role="radio" aria-checked={x === kind} onClick={() => setKind(x)}>{SEND[x].name}</button>)}
            </div>
            {offer && <div className="m-y"><Segment label="İndirim" value={percent} set={setPercent} options={DISCOUNT_PERCENTS.map((n) => [n as number, `%${n}`])} /><span>{DISCOUNT_DAYS} gün geçerli</span></div>}
            {kind === 'bos'
                ? <textarea className="blo yzl" rows={6} value={own} aria-label="Mesaj" onChange={(e) => setOwn(e.target.value)} />
                : <div className="blo" key={kind}><p>{bold(text)}</p></div>}
            <div className="m-a">
                <p className={stop ? 'od' : undefined}>{note}</p>
                <div className="sk-is">
                    <button type="button" className="dgm ana" disabled={!!stop || empty} onClick={() => ctx.send(k, kind, text.trim(), offer)}><Send size={16} />{ctx.waOn ? 'Gönder' : 'WhatsApp’ta aç'}</button>
                    {next}
                </div>
            </div>
        </div>
    );
}
