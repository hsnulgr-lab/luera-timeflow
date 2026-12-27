import { APP_STORE_TR, DEFTER_FOTOGRAFI_ISTE, DEFTER_HATIRLATMA, DEFTER_HESAPLI, DENEME_CEVABI, EPOSTA_CEVABI, EPOSTA_ISTEGI, HESAPSIZ_FOTO, IPHONE_CEVABI } from './bilgi.ts';
import { ekipYaz, gorunenAd, sohbetLinki, telefonSatiri, type Aday, type Bildirim } from './satis.ts';

// ============================================================
// Satış botu · deneme hesabını kendiliğinden açma (göç 154, 2026-12-23)
// ------------------------------------------------------------
// E-posta → "adres doğru mu?" → "evet" → hesap açılır → giriş bağlantısı aynı
// konuşmaya gider. Kararı ve metinleri KOD verir; model yalnız "kişi onayladı /
// yeni bağlantı istiyor" diye işaret eder (hesap_ac).
//
// Değişmez kurallar:
//   • Kayıtlı bir e-postaya ASLA bağlantı verilmez (başkasının hesabına giriş
//     olurdu). "Bu hesabı bot açtı"nın tek kanıtı app_metadata.satis_hesap.
//   • Hesabına bir kez girmiş kişiye de verilmez: giriş ekranına yönlendirilir.
//   • Bağlantı veritabanına, geçmişe, bildirime yazılmaz (baglantiGizle).
//   • Bir adım bile şüpheliyse bugünkü elle yol: Furkan'a acil bildirim.
// ============================================================

const UYGULAMA = 'https://timeflow.lueratech.com';
/** 24 saatte en çok bu kadar hesap (app_secrets.SATIS_HESAP_GUNLUK ile değişir). */
export const VARSAYILAN_GUNLUK_HESAP = 10;
/** Kişi başına en çok bu kadar giriş bağlantısı. */
export const BAGLANTI_SINIRI = 5;

/**
 * SATIS_HESAP_OTOMATIK: boş = kapalı, "acik" = herkese, numara listesi
 * (virgülle) = yalnız o numaralara (yayından önce deneme için).
 */
export function otomatikMi(deger: string | null | undefined, telefon: string): boolean {
    const d = String(deger ?? '').trim().toLowerCase();
    if (!d) return false;
    if (d === 'acik' || d === 'açık') return true;
    return d.split(',').map((x) => x.replace(/\D/g, '')).filter((x) => x.length >= 10).includes(telefon);
}

// ── Metinler ────────────────────────────────────────────────────────────────

// Furkan onayladı, 2026-12-23.
export const DENEME_CEVABI_OTO = DENEME_CEVABI
    .replace('✓ Hesabınızı Furkan Bey açar, giriş bilgileri buraya gelir', '✓ Hesabınız hemen açılır, giriş bağlantınız buraya gelir')
    .replace('✓ Kurulumu birlikte yapıyorsunuz', '✓ Kurulum ve ilk 300 müşterinizin aktarımı bizden');
export const teyitMetni = (eposta: string) =>
    `Teşekkürler. Hesabınızı bu adrese açıyoruz:\n\n*${eposta}*\n\nAdres doğru mu?`;
export const hataliMetni = (eposta: string) =>
    `Adreste bir yazım hatası görünüyor:\n\n*${eposta}*\n\nE-posta adreslerinde ı, ş, ğ gibi harfler ve boşluk olmaz. Doğrusunu yazar mısınız?`;
export const DUZELT_METNI = 'Tabii, doğru adresi yazar mısınız?';
export const acildiMetni = (baglanti: string) => [
    'Hesabınız hazır, 7 günlük ücretsiz denemeniz başladı.',
    `*Giriş bağlantınız:*\n${baglanti}`,
    '24 saat geçerli, tek kullanımlık.',
    'Takılırsanız buraya yazın, yardımcı oluruz.',
].join('\n\n');
/** Hesap açılınca, bağlantıdan sonra AYRI mesaj olarak gider. */
export const IPHONE_METNI = `*iPhone uygulaması:*\n${APP_STORE_TR}\n\nUygulamada e-postanızı yazıp "Şifremi unuttum"a dokunun, gelen kodla şifrenizi belirleyin.`;
/** Giriş bağlantısından sonra giden ikinci mesaj: iPhone + (fotoğraf isteniyorsa) defter hatırlatması; bir kez, yeni bağlantıda tekrar etmez. */
export const ACILIS_EKI = DEFTER_FOTOGRAFI_ISTE ? `${IPHONE_METNI}\n\n${DEFTER_HATIRLATMA}` : IPHONE_METNI;
export const yenilendiMetni = (baglanti: string) =>
    `*Yeni giriş bağlantınız:*\n${baglanti}\n\n24 saat geçerli ve tek kullanımlık.`;
export const GIRMIS_METNI = `Hesabınız açık, buradan girebilirsiniz:\n${UYGULAMA}/login\n\nŞifreniz yoksa e-postanızı yazıp "Şifremi unuttum"u seçin, gelen kodla şifrenizi belirleyin.`;
/** Hesap kendiliğinden açılamadı (Furkan'ın cümlesi, 2026-12-27); Furkan'a aynı anda acil bildirim gider. */
export const ACILAMADI_METNI = 'Hesabınızı birazdan açıp bağlantıyı buradan göndereceğiz.';
const GIRIS_YOLU = `Hesabınıza buradan girebilirsiniz:\n${UYGULAMA}/login\n\nŞifreniz yoksa e-postanızı yazıp "Şifremi unuttum"u seçin, gelen kodla şifrenizi belirleyin.`;
/** Aynı e-postayla ikinci deneme (2026-12-27). */
export const KAYITLI_METNI = `Bu e-postayla daha önce bir TimeFlow hesabı açılmış; her salona bir ücretsiz deneme açabiliyoruz.\n\n${GIRIS_YOLU}\n\nAdresi yanlış yazdıysanız doğrusunu göndermeniz yeterli.`;
/** Aynı numaradan ikinci deneme (2026-12-27). */
export const IKINCI_METNI = `Bu numarayla deneme hesabınız zaten açıldı; her salona bir ücretsiz deneme açabiliyoruz.\n\n${GIRIS_YOLU}\n\nHesabınızın e-postasını değiştirmek istiyorsanız Furkan Bey size buradan yardımcı olacak.`;
/** Otomatik açma KAPALIYKEN elle yol metni. */
export const ELLE_METNI = `Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\n${IPHONE_CEVABI}`;

// ── Okuma ───────────────────────────────────────────────────────────────────

/** Hesap açılabilecek kadar düzgün adres mi (Türkçe harf, çift nokta yok). */
export function epostaUygunMu(e: string | null | undefined): boolean {
    const t = String(e ?? '');
    return t.length <= 120 && !t.includes('..')
        && /^[a-z0-9_%+-][a-z0-9._%+-]*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(t) && !t.includes('.@');
}

/** Mesajın içindeki e-posta (model kaydetmeyi unutursa diye). */
export function epostaBul(metin: string): string | null {
    const m = String(metin ?? '').match(/[^\s@<>,;:()"'*]+@[^\s@<>,;:()"'*]+\.[a-zçğıöşü]{2,}/iu);
    const e = m ? m[0].toLowerCase() : null;
    return e && !e.endsWith('@lueratech.com') ? e : null;
}

const EVET = new Set(['evet', 'evt', 'eved', 'doğru', 'dogru', 'aynen', 'tamam', 'tmm', 'tamamdır', 'ok', 'okey', 'olur', 'onaylıyorum', 'onayliyorum', 'kesinlikle', 'tabii', 'tabi', 'açın', 'acin', 'açabilirsiniz', 'acabilirsiniz']);
const DOLGU = new Set(['adres', 'adresim', 'adresi', 'bu', 'o', 'e', 'posta', 'mail', 'mailim', 'lütfen', 'lutfen', 'teşekkürler', 'tesekkurler', 'teşekkür', 'tesekkur', 'ederim', 'hocam', 'bey', 'furkan', 'hanım']);
const HAYIR = new Set(['hayır', 'hayir', 'yanlış', 'yanlis', 'değil', 'degil']);
const HAYIR_DOLGU = new Set([...DOLGU, 'doğru', 'dogru', 'yazmışım', 'yazmisim', 'yazdım', 'yazdim', 'pardon', 'olmuş', 'olmus']);

/** "Adres doğru mu?" sorusuna YALIN cevap mı; içinde başka bir şey varsa 'belirsiz' (modele gider). */
export function teyitCevabi(gelen: string): 'evet' | 'hayir' | 'belirsiz' {
    const t = String(gelen ?? '').trim();
    if (!t || t.includes('?') || t.includes('@') || t.includes('[')) return 'belirsiz';
    const sozler = t.toLocaleLowerCase('tr').replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (sozler.length === 0) return /^(?:👍|✅|👌|🆗)+$/u.test(t.replace(/\p{Emoji_Modifier}|\uFE0F|\s/gu, '')) ? 'evet' : 'belirsiz';
    if (sozler.some((s) => HAYIR.has(s))) return sozler.every((s) => HAYIR.has(s) || HAYIR_DOLGU.has(s)) ? 'hayir' : 'belirsiz';
    return sozler.some((s) => EVET.has(s)) && sozler.every((s) => EVET.has(s) || DOLGU.has(s)) ? 'evet' : 'belirsiz';
}

/** Kayıtlara giden yerine geçer; model de geçmişte yalnız bunu görür. */
export const BAGLANTI_YERI = '[giriş bağlantısı]';
/** Metinde giriş bağlantısı var mı (o mesaj önizlemesiz gönderilir). */
export const baglantiVarMi = (metin: string) => baglantiGizle(metin) !== String(metin ?? '');
export function baglantiGizle(metin: string): string {
    return String(metin ?? '').replace(/(?:https?:\/\/)?[^\s/]*\/baglanti\/?#\S+/gi, BAGLANTI_YERI);
}

/** Kişi aynı mesajda soru da sorduysa modelin cevabı (hesap / e-posta cümleleri ve soruları olmadan). */
export function yanCevap(cevap: string, gelen: string): string {
    if (!/\?|(?:^|\s)m[ıiuü](?:s|y|d|\s|$)/iu.test(gelen)) return '';
    return String(cevap ?? '').split(/\n{2,}/).map((p) => p.trim())
        .filter((p) => p && (p.includes('ilk 300 müşterinizi') || !/\?\s*$/.test(p) && !/hesab|e-posta|adres|teşekkür|apps\.apple|giriş bağlantı|ödeme bağlantı/iu.test(p)))
        .join('\n\n');
}
export const birlestir = (once: string, sabit: string) => (once ? `${once}\n\n${sabit}` : sabit);

export type TeyitDurumu = 'yok' | 'bekliyor' | 'acik';
export function teyitDurumu(a: Aday): TeyitDurumu {
    if (a.hesap_user_id) return 'acik';
    return a.eposta && a.eposta_teyit === a.eposta ? 'bekliyor' : 'yok';
}

/** Hesabı olmayan kişi defter fotoğrafı gönderdi: önce hesap (2026-12-27). */
export function hesapsizFotoMetni(a: Aday, oto: boolean): string {
    if (oto && teyitDurumu(a) === 'bekliyor') return `${HESAPSIZ_FOTO}\n\n*${a.eposta}*\n\nAdres doğru mu?`;
    return a.eposta ? HESAPSIZ_FOTO : `${HESAPSIZ_FOTO}\n\n${EPOSTA_ISTEGI}`;
}

/** Hesap açılmayacak aşamalar. */
const KAPALI = new Set(['kayip', 'ilgisiz', 'salon_sahibi_degil', 'musteri']);
export const hesapVerilirMi = (a: Aday) => !KAPALI.has(String(a.durum ?? ''));

// ── Model talimatı (yalnız özellik açıkken) ─────────────────────────────────

export const HESAP_ARACI = {
    name: 'hesap_ac',
    description: 'Deneme hesabını açtırır ya da yeni giriş bağlantısı gönderttirir. YALNIZ iki durumda çağır: (1) "Adres doğru mu?" sorusuna kişi doğru dedi, (2) hesabı açılmış kişi bağlantının çalışmadığını, süresinin geçtiğini ya da yenisini istediğini söyledi. Mesajı ve bağlantıyı sistem gönderir; sen yazma.',
    input_schema: { type: 'object', properties: {} },
} as const;
export const HESAP_ARACI_SONUCU = 'Sistem hesabı ve bağlantıyı bu mesajda kişiye kendisi yazacak. Kişi ayrıca bir soru sorduysa yalnız onu cevapla; sormadıysa tek cümle yaz: "Hesabınız için gereken her şey hazır." Bağlantı YAZMA.';

/** Elle açılışı anlatan cümlelerin karşılığı. Soldaki metin bilgi.ts'te AYNEN durmalı (test denetler). */
export const DEGISIMLER: [string, string][] = [
    ["Hesabı Furkan Bey kişinin e-posta adresiyle açar, uygulama linkini WhatsApp'tan gönderir, kurulumu birlikte yaparlar.",
        'Kişi e-postasını yazıp adresi onaylayınca hesap hemen açılır, giriş bağlantısı bu konuşmaya gelir. Bağlantı telefonun tarayıcısında açılır, kurulum ekranı adım adım götürür; kurulumda ve ilk 300 müşterinin aktarımında biz yardımcı oluruz. Aktarım sorulursa "Defterdeki müşterilerim ne olacak" cevabını ver.'],
    ['Hesabı ve kurulumu Furkan Bey yapar. Ürünümüz', 'Deneme hesabını sistem açar, kuruluma Furkan Bey yardım eder. Ürünümüz'],
    ['KARTSIZ DENEMEYE davet etmek. Hesabı ve kurulumu Furkan Bey yapar.', 'KARTSIZ DENEMEYE davet etmek. Deneme hesabını sistem açar, kuruluma Furkan Bey yardım eder.'],
    ['Hesabınızı ve kurulumu Furkan Bey bizzat yapıyor.', 'Kurulumda Furkan Bey size bizzat yardımcı oluyor.'],
    ['("hesabınızı açacağım" değil, "Furkan Bey hesabınızı açacak")', '("sizi arayacağım" değil, "Furkan Bey sizi arayacak")'],
    ['(Bağlantı YOK; deneme hesabını Furkan Bey açar.)', '(Bağlantı YOK; giriş bağlantısını sistem gönderir.)'],
    [DENEME_CEVABI, DENEME_CEVABI_OTO],
    // Bot telefon görüşmesi önermez; yalnız kişi isterse (2026-12-23).
    ['Görüşmeyi sen önermezsin.', 'Görüşmeyi ve telefonla aramayı sen ÖNERMEZSİN; "telefonda birlikte kuralım", "sizi arayalım" gibi cümle kurma.'],
    ['- Kurulum: Furkan Bey telefonda birlikte yapar, yaklaşık 10 dakika. Hesap açılır, hizmetler', '- Kurulum: biz yardımcı oluruz, yaklaşık 10 dakika. Hizmetler'],
    ['siz uğraşmıyorsunuz, Furkan Bey telefonda 10 dakikada birlikte kuruyor.', 'siz uğraşmıyorsunuz, kurulum ve ilk 300 müşterinizin aktarımı bizden.'],
    ['(Furkan Bey telefonda birlikte kurar)', '(ilk 300 müşterinin aktarımı da bizden)'],
    ['randevu sınırı yok, kurulumu Furkan Bey telefonda birlikte yapıyor. Rakip', 'randevu sınırı yok, kurulum ve ilk 300 müşterinin aktarımı bizden. Rakip'],
    [`ve kişiye aynen şunu yaz: "Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}" Ardından ayrı paragrafta: "${IPHONE_CEVABI}" Hesabın ne zaman açılacağına dair saat ya da dakika SÖYLEME. Salonun adı henüz bilinmiyorsa ve daha önce SORMADIYSAN en sona tek soru olarak sor; sorduysan sorma. E-posta ve salon adı alındıktan sonra yeni soru sorma.`,
        '. Adresi teyit eden mesajı SİSTEM yazar: kişi aynı mesajda bir şey sorduysa yalnız onu cevapla, sormadıysa tek cümle yaz: "E-posta adresinizi not ettim." Teyit beklenirken kişi adresin doğru olduğunu söylerse hesap_ac çağır; düzeltirse yeni adresi aday_kaydet ile yaz. Hesap açıldıktan sonra bağlantı çalışmıyorsa ya da kişi yenisini isterse yine hesap_ac çağır. Giriş bağlantısını sen YAZMA, uydurma. E-posta alındıktan sonra yeni soru sorma.'],
];
export function otomatikMetin(metin: string): string {
    return DEGISIMLER.reduce((m, [eski, yeni]) => m.split(eski).join(yeni), metin);
}

/** "Bu kişi" bölümüne eklenen durum satırı. */
export function hesapSatiri(a: Aday): string {
    const d = teyitDurumu(a);
    if (d === 'acik') return `DENEME HESABI AÇILDI, giriş bağlantısı gönderildi. Sorularını cevapla; yeni bağlantı isterse hesap_ac çağır. Defterini / müşteri listesini sorarsa: "${DEFTER_HESAPLI}" İkinci bir deneme isterse kibarca her salona bir ücretsiz deneme açıldığını söyle.`;
    if (d === 'bekliyor') return `ADRES TEYİDİ BEKLENİYOR: ${a.eposta}. Kişi doğru derse hesap_ac çağır; yeni adres yazarsa aday_kaydet ile eposta yaz.`;
    return a.eposta ? `E-posta alındı (${a.eposta}) ama henüz teyit edilmedi. Yeni soru sorma.` : '';
}

// ── Bildirim ────────────────────────────────────────────────────────────────

export function epostaBildirimNotu(a: Aday): string {
    if (a.hesap_user_id) {
        return a.eposta === a.eposta_teyit ? '👉 Hesabı zaten açık, bir şey yapmanız gerekmiyor.' : '👉 Hesabı başka adresle açılmıştı; adres değişikliğine siz bakın.';
    }
    return epostaUygunMu(a.eposta)
        ? '👉 Şimdilik bir şey yapmanız gerekmiyor: kişi adresi onaylayınca hesap kendiliğinden açılır.'
        : '👉 Adres hatalı görünüyor, bot doğrusunu istiyor.';
}

/** Test hesabının bildirimi başından belli olsun, gerçek denemeyle karışmasın. */
export const testBasligi = (b: Bildirim, test: boolean): Bildirim => (test ? { ...b, title: `TEST · ${b.title}` } : b);

/** Defterini soran salona "Furkan size buradan yazacak" dendi: bildirimde görünen iş (2026-12-28). */
export const DEFTER_BEKLIYOR = 'defter aktarımı bekliyor';
const DEFTER_ISI = '👉 İlk 300 müşterisi için kişiye siz yazacaksınız. Yalnız isim ve telefon girin.';

/** `defter`: kişi defterindeki müşterileri sormuştu, aktarım Furkan'ı bekliyor. */
export function hesapBildirimi(a: Aday, s: HesapSonucu, defter = false): Bildirim {
    const elle = s.tur === 'elle';
    const ek = defter ? ` · ${DEFTER_BEKLIYOR}` : '';
    if (s.tur === 'kayitli') {
        return {
            title: `İkinci deneme açılmadı: ${gorunenAd(a)}${ek}`,
            message: [`✉️ ${a.eposta ?? '-'} zaten kayıtlı`, `📞 ${telefonSatiri(a)}`, defter ? DEFTER_ISI : '👉 Kişiye giriş adresi yazıldı, bir şey yapmanız gerekmiyor.'].join('\n'),
            click: sohbetLinki(a),
            priority: 3,
            tags: ['information_source'],
        };
    }
    return {
        title: `${elle ? 'Hesabı siz açın' : 'Deneme açıldı'}: ${gorunenAd(a)}${ek}`,
        message: [
            `🏠 Salon: ${a.salon_adi?.trim() || 'henüz belli değil, kurulumda yazınca haber gelir'}`,
            `👥 Çalışan: ${ekipYaz(a.ekip) || 'belli değil'}`,
            `📣 Reklam kodu: ${a.kaynak?.trim() || 'yok'}`,
            `📞 ${telefonSatiri(a)}`,
            `✉️ ${a.eposta ?? '-'}`,
            elle ? `⚠️ ${s.sebep}` : null,
            elle ? (a.hesap_user_id ? '👉 Hesabı var, yeni giriş bağlantısını siz gönderin.' : `👉 Kişiye "${ACILAMADI_METNI}" dendi.`) : null,
            defter ? `📒 Defter: ${DEFTER_BEKLIYOR}` : null,
            s.tur === 'acildi' ? `👉 Giriş bağlantısı kendiliğinden gönderildi${defter ? '.' : ', bir şey yapmanız gerekmiyor.'}` : null,
            defter ? DEFTER_ISI : null,
            s.tur === 'acildi' && !s.denemeVar ? '⚠️ 7 günlük deneme görünmüyor, hesabı kontrol edin.' : null,
        ].filter(Boolean).join('\n'),
        click: sohbetLinki(a),
        priority: elle ? 5 : 4,
        tags: [elle ? 'warning' : 'tada'],
    };
}

/** Salon adı hesap açıldıktan sonra, kurulum ekranında yazıldı. */
export function salonAdiBildirimi(a: Aday): Bildirim {
    return {
        title: `Salon adı belli oldu: ${a.salon_adi ?? ''}`,
        message: [`👤 ${gorunenAd(a)}`, `👥 Çalışan: ${ekipYaz(a.ekip) || 'belli değil'}`, `📣 Reklam kodu: ${a.kaynak?.trim() || 'yok'}`, `📞 ${telefonSatiri(a)}`].join('\n'),
        click: sohbetLinki(a),
        priority: 3,
        tags: ['house'],
    };
}

// ── Hesap açma ──────────────────────────────────────────────────────────────

export type HesapSonucu =
    | { tur: 'kayitli' } // e-posta başka bir hesaba ait: ikinci deneme açılmaz
    | { tur: 'acildi'; baglanti: string; userId: string; denemeVar: boolean }
    | { tur: 'yenilendi'; baglanti: string }
    | { tur: 'girmis' }
    | { tur: 'elle'; sebep: string };

const elle = (sebep: string): HesapSonucu => ({ tur: 'elle', sebep });

/**
 * Hesabı açar (ya da açılmışsa yeni bağlantı üretir). Çağıran, kişinin
 * kirasını elinde tutar: aynı kişi için iki kez koşmaz. Hiçbir zaman atmaz.
 */
// deno-lint-ignore no-explicit-any
export async function hesapAc(admin: any, aday: Aday, gunlukSinir = VARSAYILAN_GUNLUK_HESAP, simdi = Date.now()): Promise<HesapSonucu> {
    try {
        if (aday.hesap_user_id) return await yeniBaglanti(admin, aday);
        const eposta = aday.eposta ?? '';
        if (!epostaUygunMu(eposta) || aday.eposta_teyit !== eposta) return elle('E-posta teyit edilmemiş ya da hatalı.');

        const { count, error: sayimHata } = await admin.from('satis_adaylari').select('telefon', { count: 'exact', head: true })
            .gte('hesap_acildi_at', new Date(simdi - 24 * 3600_000).toISOString());
        if (sayimHata || count == null) return elle('Günlük hesap sayısı okunamadı.');
        if (count >= gunlukSinir) return elle(`Günlük otomatik hesap sınırı doldu (${gunlukSinir}).`);

        // Damga hesaptan ÖNCE yazılır: yarıda kalırsa hesap yine tanınır.
        let damga = aday.hesap_damga ?? null;
        if (!damga) {
            damga = crypto.randomUUID();
            const { error } = await admin.from('satis_adaylari').update({ hesap_damga: damga }).eq('telefon', aday.telefon);
            if (error) return elle('Kayıt yazılamadı.');
        }

        const { data: varOlan, error: aramaHata } = await admin.rpc('checkout_claim_user', { p_email: eposta });
        if (aramaHata) return elle('E-posta kayıtlı mı bakılamadı.');
        let userId: string;
        if (varOlan) {
            const { data: u } = await admin.auth.admin.getUserById(varOlan);
            if (u?.user?.app_metadata?.satis_hesap !== damga) {
                return { tur: 'kayitli' };
            }
            if (u.user.last_sign_in_at) return { tur: 'girmis' };
            userId = String(varOlan);
        } else {
            // user_metadata.name VERİLMEZ: kurulum ekranı kişi adıyla aynı
            // işletme adını "yazılmamış" sayar; ad aşağıda işletmeye yazılır.
            const { data, error } = await admin.auth.admin.createUser({
                email: eposta, email_confirm: true, app_metadata: { satis_hesap: damga },
            });
            if (error || !data?.user?.id) return elle(`Hesap açılamadı (${String(error?.message ?? 'bilinmiyor').slice(0, 120)}).`);
            userId = data.user.id;
        }
        const { error: yazHata } = await admin.from('satis_adaylari')
            .update({ hesap_user_id: userId, hesap_acildi_at: new Date(simdi).toISOString() }).eq('telefon', aday.telefon);
        if (yazHata) return elle('Hesap açıldı ama kaydedilemedi.');

        const denemeVar = await isletmeyiHazirla(admin, userId, aday.salon_adi ?? null);
        const baglanti = await baglantiUret(admin, { ...aday, hesap_user_id: userId }, eposta);
        return baglanti ? { tur: 'acildi', baglanti, userId, denemeVar } : elle('Hesap açıldı ama giriş bağlantısı üretilemedi.');
    } catch (e) {
        return elle(`Beklenmeyen hata (${String((e as Error)?.message ?? e).slice(0, 120)}).`);
    }
}

// deno-lint-ignore no-explicit-any
async function yeniBaglanti(admin: any, aday: Aday): Promise<HesapSonucu> {
    const { data: u, error } = await admin.auth.admin.getUserById(aday.hesap_user_id);
    if (error || !u?.user?.email) return elle('Kişi yeni giriş bağlantısı istedi ama hesabı bulunamadı.');
    if (!aday.hesap_damga || u.user.app_metadata?.satis_hesap !== aday.hesap_damga) return elle('Hesap bu konuşmadan açılmış görünmüyor.');
    // Bir kez girilmiş hesapta veri olabilir: artık yalnız e-postanın sahibi girer.
    if (u.user.last_sign_in_at) return { tur: 'girmis' };
    if ((aday.baglanti_sayisi ?? 0) >= BAGLANTI_SINIRI) return elle('Kişi çok kez yeni giriş bağlantısı istedi.');
    const baglanti = await baglantiUret(admin, aday, u.user.email);
    return baglanti ? { tur: 'yenilendi', baglanti } : elle('Yeni giriş bağlantısı üretilemedi.');
}

// deno-lint-ignore no-explicit-any
async function baglantiUret(admin: any, aday: Aday, eposta: string): Promise<string | null> {
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: eposta });
    const jeton: string | undefined = data?.properties?.hashed_token;
    if (error || !jeton) return null;
    await admin.from('satis_adaylari').update({ baglanti_sayisi: (aday.baglanti_sayisi ?? 0) + 1 }).eq('telefon', aday.telefon);
    return `${UYGULAMA}/baglanti#t=${encodeURIComponent(jeton)}&git=panel`;
}

/** Kişinin TimeFlow hesabı var mı (bot açtı ya da e-postası kayıtlı). Ödeme bağlantısı hesapsıza gitmez. */
// deno-lint-ignore no-explicit-any
export async function hesabiVarMi(admin: any, aday: Aday): Promise<boolean> {
    if (aday.hesap_user_id) return true;
    if (!epostaUygunMu(aday.eposta)) return false;
    const { data } = await admin.rpc('checkout_claim_user', { p_email: aday.eposta });
    return Boolean(data);
}

/** Furkan'ın deneme amaçlı hesabı mı (göç 155). Tablo yoksa ya da okunamazsa: değil. */
// deno-lint-ignore no-explicit-any
export async function testHesabiMi(admin: any, userId: string | null | undefined): Promise<boolean> {
    if (!userId) return false;
    try {
        const { data } = await admin.from('satis_test_hesaplari').select('user_id').eq('user_id', userId).maybeSingle();
        return Boolean(data);
    } catch {
        return false;
    }
}

/** Kişinin kurulumda yazdığı salon adı; hâlâ e-posta (ilk değer) ya da boşsa null. */
// deno-lint-ignore no-explicit-any
export async function kurulumdakiSalonAdi(admin: any, userId: string): Promise<string | null> {
    const { data } = await admin.from('settings').select('business_name').eq('user_id', userId).limit(1).maybeSingle();
    const ad = String(data?.business_name ?? '').trim();
    return ad && !ad.includes('@') ? ad.slice(0, 120) : null;
}

/** Bu hesabın kartsız denemesi ne zaman bitiyor; deneme değilse ya da kartla abone olduysa null. */
// deno-lint-ignore no-explicit-any
export async function denemeBitisi(admin: any, userId: string): Promise<number | null> {
    const { data: org } = await admin.from('organizations').select('id').eq('owner_id', userId).limit(1).maybeSingle();
    if (!org?.id) return null;
    const { data: hak } = await admin.from('org_entitlement').select('state, trial_ends_at, dodo_subscription_id').eq('organization_id', org.id).maybeSingle();
    if (hak?.state !== 'trial' || hak.dodo_subscription_id) return null;
    const t = Date.parse(hak.trial_ends_at ?? '');
    return Number.isFinite(t) ? t : null;
}

/** Salon adını işletmeye yazar, 7 günlük denemenin başladığına bakar. Olmazsa akış durmaz. */
// deno-lint-ignore no-explicit-any
async function isletmeyiHazirla(admin: any, userId: string, salonAdi: string | null): Promise<boolean> {
    try {
        const { data: org } = await admin.from('organizations').select('id').eq('owner_id', userId).limit(1).maybeSingle();
        if (!org?.id) return false;
        const ad = String(salonAdi ?? '').trim();
        if (ad) {
            await admin.from('organizations').update({ name: ad }).eq('id', org.id);
            await admin.from('settings').update({ business_name: ad }).eq('organization_id', org.id).eq('user_id', userId);
        }
        const { data: hak } = await admin.from('org_entitlement').select('state').eq('organization_id', org.id).maybeSingle();
        return hak?.state === 'trial';
    } catch {
        return false;
    }
}
