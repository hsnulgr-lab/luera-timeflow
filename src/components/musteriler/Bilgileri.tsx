import { useState } from 'react';
import { X } from 'lucide-react';
import { FIELD, bare, firstNameOf, typePhone, type Client, type ClientPatch } from '@/lib/musteriKartligi';
import { filledText } from '@/lib/saglikNotu';
import type { Ctx } from './baglam';
import { Choice } from './parcalar';
import { ORIGINS, consentText } from './sozler';

// Müşterinin bilgileri. İşlem öncesi uygunluk kontrolü alerji ve hamileliğe bakar.


export function InfoForm({ k, ctx, close }: { k: Client; ctx: Ctx; close: () => void }) {
    const raw = k.c.customFields?.alerji, was = typeof raw === 'string' ? raw.trim() : filledText(k.c, 'alerji'), pregnantWas = k.pregnant;
    const [name, setName] = useState(k.name), [phone, setPhone] = useState(k.phone), [allergy, setAllergy] = useState(was), [pregnant, setPregnant] = useState(pregnantWas);
    const [skin, setSkin] = useState<string | null>(k.skin || null), [origin, setOrigin] = useState(k.origin), [permit, setPermit] = useState(k.permit), [consent, setConsent] = useState(false);
    const changed = phone !== k.phone, ok = name.trim().length > 1 && (!changed || bare(phone).length >= 10), taken = changed ? ctx.b.list.find((x) => x.id !== k.id && bare(phone).length >= 10 && bare(x.phone) === bare(phone)) : undefined;
    const save = () => {
        if (!ok || taken) return;
        const patch: ClientPatch = {}, fields: NonNullable<ClientPatch['fields']> = {};
        if (name.trim() !== k.name) patch.name = name.trim();
        if (changed) patch.phone = phone.trim();
        if (origin !== k.origin) patch.origin = origin;
        if (allergy.trim() !== was) fields.alerji = allergy.trim() || undefined;
        if (pregnant !== pregnantWas) fields.hamilelik = pregnant || undefined;
        if ((skin ?? '') !== k.skin) fields.cilt_tipi = skin ?? undefined;
        if (permit !== k.permit) fields[FIELD.permit] = permit ?? undefined;
        if (consent) fields[FIELD.consent] = new Date().toISOString();
        if (Object.keys(fields).length) patch.fields = fields;
        if (Object.keys(patch).length) ctx.edit(k, patch, `${firstNameOf(k)}: bilgileri kaydedildi`);
        close();
    };
    return (
        <form className="msj" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <header className="m-b"><h3>Bilgileri</h3><button type="button" className="yuv kck" aria-label="Kaydetmeden kapat" onClick={close}><X size={17} /></button></header>
            <div className="a-iki">
                <label className="alan"><small>Ad soyad</small><input className="gir" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></label>
                <label className="alan"><small>Telefon</small><input className="gir" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(typePhone(e.target.value))} /></label>
            </div>
            {taken && <p className="m-n od">Bu numara {taken.name} adına kayıtlı</p>}
            <label className="alan"><small>Alerji</small><input className="gir" autoComplete="off" value={allergy} placeholder="Yoksa boş bırak" onChange={(e) => setAllergy(e.target.value)} /></label>
            <Choice label="Hamilelik" options={[['evet', 'Hamile']]} value={pregnant ? 'evet' : null} set={(v) => setPregnant(!!v)} />
            {ctx.skins.length > 0 && <Choice label="Cilt tipi" options={ctx.skins.map((x): [string, string] => [x, x])} value={skin} set={setSkin} />}
            <Choice label="Nereden geldi" options={ORIGINS} value={origin} set={setOrigin} />
            <Choice label="Kampanya mesajı izni" options={[['var', 'Verdi'], ['yok', 'Vermedi']]} value={permit} set={setPermit} />
            {k.consent ? <div className="alan"><small>KVKK açık rızası</small><p className="a-y">{consentText(k, ctx.b.today)}</p></div>
                : <Choice label="KVKK açık rızası" options={[['evet', 'İmzalı onay alındı']]} value={consent ? 'evet' : null} set={(v) => setConsent(!!v)} />}
            <div className="m-a"><div className="sk-is"><button type="submit" className="dgm ana" disabled={!ok || !!taken}>Kaydet</button></div></div>
        </form>
    );
}
