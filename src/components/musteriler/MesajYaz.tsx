import { useState, type ReactNode } from 'react';
import { Phone, Send, X } from 'lucide-react';
import { ago, firstNameOf, suggest, toName, visitText, type Client } from '@/lib/musteriKartligi';
import { SEND, SEND_KINDS, SENT, helloLine, isPromo, messageText, type SendKind } from '@/lib/musteriMesaji';
import { hasWa } from '@/lib/phone';
import type { Ctx } from './baglam';

// Müşteriye mesaj. En uygun olan seçili gelir; gidecek yazı olduğu gibi görünür.

/** WhatsApp'ın *kalın* yazısı ekranda da kalın görünür. */
const bold = (text: string): ReactNode => text.split('*').map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p));

/** Gönderilemiyorsa sebebi. Tanıtım sayılan mesaj izne ve günde bir sınırına bakar. */
function stopReason(k: Client, kind: SendKind): string | null {
    if (!hasWa(k.phone)) return 'WhatsApp için geçerli bir telefonu yok';
    if (!isPromo(kind)) return null;
    if (kind === 'ozledik' && !k.last) return 'Henüz gelmedi, özledik mesajı yazılmaz';
    if (k.permit === 'yok') return 'Kampanya mesajı istemiyor';
    return k.sent.some((m) => m.day === 0 && isPromo(m.kind)) ? 'Bugün bir tanıtım mesajı gitti, yarın yazabilirsin' : null;
}

export function MessagePanel({ k, ctx, draft, close, skip, bareHead }: { k: Client; ctx: Ctx; draft?: string; close?: () => void; skip?: () => void; bareHead?: boolean }) {
    const best = suggest(k), hello = helloLine(k.name, ctx.comms), [kind, setKind] = useState<SendKind>(draft ? 'bos' : best.kind), [own, setOwn] = useState(draft ?? `${hello}\n`);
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
    const text = kind === 'bos' ? own : messageText(kind, { customerName: k.name, service: k.last ? visitText(k.last) : undefined, businessName: ctx.businessName, comms: ctx.comms, bookingUrl: ctx.bookingUrl, rebookNote: ctx.rebookNote });
    const stop = stopReason(k, kind), last = k.sent.at(-1), empty = kind === 'bos' && (own.trim().length < 3 || own.trim() === hello);
    const note = stop ?? (last && last.day >= -7 ? `Son mesaj ${ago(-last.day)}: ${SENT[last.kind].toLocaleLowerCase('tr')}`
        : isPromo(kind) && !k.permit ? 'Kampanya izni henüz sorulmadı'
            : kind === 'bos' && best.kind === 'bos' && best.why ? best.why
                : ctx.waOn ? 'Salonun WhatsApp hattından gider' : 'WhatsApp’ta hazır yazıyla açılır, göndermek sende');
    return (
        <div className="msj">{head}
            <div className="cip" role="radiogroup" aria-label="Mesaj türü">
                {[best.kind, ...SEND_KINDS.filter((x) => x !== best.kind)].map((x) => <button key={x} type="button" role="radio" aria-checked={x === kind} onClick={() => setKind(x)}>{SEND[x].name}</button>)}
            </div>
            {kind === 'bos'
                ? <textarea className="blo yzl" rows={6} value={own} aria-label="Mesaj" onChange={(e) => setOwn(e.target.value)} />
                : <div className="blo" key={kind}><p>{bold(text)}</p></div>}
            <div className="m-a">
                <p className={stop ? 'od' : undefined}>{note}</p>
                <div className="sk-is">
                    <button type="button" className="dgm ana" disabled={!!stop || empty} onClick={() => ctx.send(k, kind, text.trim())}><Send size={16} />{ctx.waOn ? 'Gönder' : 'WhatsApp’ta aç'}</button>
                    {next}
                </div>
            </div>
        </div>
    );
}
