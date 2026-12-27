// Luera satış botu — saf yardımcılar (ağ yok, veritabanı yok).
// tests/luera-satis.test.mjs doğrudan import eder.

import { APP_STORE_TR, ARAMA_COZUMU, DEFTER_ALINDI, DEFTER_HATIRLATMA, EPOSTA_CEVABI, FIYAT_CEVABI, FOTO_BELIRSIZ, FOTO_SILME_CALISIYOR, FIYATLAR, ILK_CEVAPLAR, IPHONE_CEVABI, KAPANIS, MUSTERI_CEVABI, ODEME, odemeMetni, type PlanKodu } from './bilgi.ts';

export { KAPANIS };

export interface Aday {
    telefon: string;
    whatsapp_adi?: string | null;
    ad?: string | null;
    salon_adi?: string | null;
    sektor?: string | null;
    sehir?: string | null;
    ekip?: string | null;
    aranma_zamani?: string | null;
    kaynak?: string | null;
    notlar?: string | null;
    salon_sahibi?: string | null;
    kullandigi?: string | null;
    dert?: string | null;
    kayip_nedeni?: string | null;
    onerilen_paket?: string | null;
    ozet?: string | null;
    gorusme_at?: string | null;
    /** Numarası gizli kişinin aranmak için verdiği numara (göç 150). */
    aranacak_telefon?: string | null;
    /** Deneme hesabı için verdiği e-posta (göç 151). */
    eposta?: string | null;
    /** Göç 154 · deneme hesabını kendiliğinden açma (hesap.ts). */
    eposta_teyit?: string | null;
    hesap_damga?: string | null;
    hesap_user_id?: string | null;
    hesap_acildi_at?: string | null;
    baglanti_sayisi?: number | null;
    /** Botun bu konuşmada sorduğu soruların konuları (göç 152): bir daha sorulmaz. */
    sorulanlar?: string[] | null;
    sicak_bildirildi_at?: string | null;
    takip_at?: string | null;
    durum?: string | null;
    aday_bildirildi_at?: string | null;
    devir_bildirildi_at?: string | null;
    devir_sebebi?: string | null;
}

export interface Tur {
    role: 'user' | 'assistant';
    content: string;
}

/** aday_kaydet'in yazabileceği alanlar — başka anahtar veritabanına gitmez. */
export const YAZILABILIR = [
    'ad', 'salon_adi', 'sektor', 'sehir', 'ekip', 'salon_sahibi', 'kullandigi', 'dert',
    'aranma_zamani', 'kayip_nedeni', 'onerilen_paket', 'ozet', 'notlar', 'durum', 'aranacak_telefon', 'eposta',
] as const;
const UZUN = new Set(['notlar']);
/** Özet bildirimde tek satır kalsın. */
const KISA_OZET = 140;
/** Modelin yazabileceği aşamalar (göç 147). */
export const DURUMLAR_MODEL = ['gorusme', 'deneme', 'musteri', 'kayip', 'salon_sahibi_degil'] as const;
const DURUMLAR = new Set<string>(DURUMLAR_MODEL);
/** Bu aşamalardaki kişi için Furkan'a "yeni aday" bildirimi gitmez. */
const KAPALI = new Set(['kayip', 'ilgisiz', 'salon_sahibi_degil']);

/**
 * Modelin aday_kaydet girdisini temizler: bilinmeyen anahtar, boş değer ve
 * izinsiz durum düşer; metinler kırpılır.
 */
export function adayYamasi(girdi: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of YAZILABILIR) {
        const v = girdi?.[k];
        if (typeof v !== 'string') continue;
        const t = v.trim().replace(/\s+/g, ' ').slice(0, UZUN.has(k) ? 400 : k === 'ozet' ? KISA_OZET : 120);
        if (!t) continue;
        if (k === 'durum' && !DURUMLAR.has(t)) continue;
        if (k === 'aranacak_telefon') {
            const n = aranacakNumara(t);
            if (n) out[k] = n;
            continue;
        }
        if (k === 'eposta') {
            const e = epostaTemizle(t);
            if (e) out[k] = e;
            continue;
        }
        out[k] = t;
    }
    return out;
}

/** Notlar birikir; aynı not ikinci kez eklenmez. */
export function notEkle(eski: string | null | undefined, yeni: string): string {
    const e = String(eski ?? '').trim();
    if (!e) return yeni;
    if (e.includes(yeni)) return e;
    return `${e} · ${yeni}`.slice(-1000);
}

/** Konuşmada uygun anda öğrenilecekler (form gibi sorulmaz). */
export function eksikAlanlar(a: Aday): string[] {
    const eksik: string[] = [];
    const sorulan = new Set(a.sorulanlar ?? []);
    // Semt sorulmaz (karar 2026-12-23); kişi söylerse yine kaydedilir.
    if (!a.ekip && !sorulan.has('ekip')) eksik.push('ekip');
    if (!a.sektor && !sorulan.has('sektor')) eksik.push('sektor');
    // Salon adı ancak e-postadan sonra (2026-12-25: araya başka soru girmesin).
    if (a.eposta && !a.salon_adi && !sorulan.has('salon_adi')) eksik.push('salon_adi');
    // Görüşme saati artık bot sormaz (karar 2026-12-07): yalnız kişi isterse.
    return eksik;
}

/**
 * Furkan'a "yeni aday" bildirimi: kurulum görüşmesinin saati alındıysa
 * (belge §7 "görüşme saati alındı → devret"). Salon adı vb. olmasa da gider.
 */
export function bildirimeHazir(a: Aday): boolean {
    return Boolean(a.aranma_zamani) && !KAPALI.has(String(a.durum ?? ''));
}

/** "k3" + "a" → "K3A" (K3 ailesi büyük harfli yazılır), "v1" + "A" → "V1a", "k4" + "-ig" → "K4-IG" (paylaşıldığı yer, kısaltılmaz). */
function kodYaz(harf: string, sayi: string, ek?: string, yer?: string): string {
    const kok = `${harf.toUpperCase()}${sayi}`;
    const e = (ek ?? '').replace(/\s+/g, '');
    return (kok === 'K3' ? `${kok}${e.toUpperCase()}` : `${kok}${e.toLowerCase()}`) + (yer ?? '').toUpperCase();
}

/**
 * Reklamın ön mesajı: "(Kod: S2b)" → "S2b", "Kod: S2+" → "S2+",
 * "kod:A1 v2" → "A1v2". Harf kısmı büyük, ek küçük harf.
 */
export function kaynakKodu(metin: string): string | null {
    const m = /\bkod\s*[:：]?\s*([A-Za-z]{1,2})(\d{1,2})(\s*v\d|[A-Za-z]|\+)?(-[A-Za-z]{2,4})?(?![A-Za-z0-9])/i.exec(String(metin ?? ''));
    if (!m) {
        // 2026-12-07+ reklamları: ön mesajın sonunda yalnız "(K1)", "(V2)", "(V1a)".
        const k = /\(\s*([A-Z]{1,2})\s*(\d{1,2})\s*([a-z])?(-[a-z]{2,4})?\s*\)/i.exec(String(metin ?? ''));
        if (k) return kodYaz(k[1], k[2], k[3], k[4]);
        // Sitedeki WhatsApp bağlantısı: "(Kod: SITE)" (2026-12-28).
        return /\(\s*kod\s*[:：]?\s*s[iİ]te\s*\)/i.test(String(metin ?? '')) ? 'SITE' : null;
    }
    return kodYaz(m[1], m[2], m[3], m[4]);
}

/**
 * Meta'nın reklam karşılama mesajı ("Merhaba, ben Furkan, yazdığınız için
 * teşekkürler…") Luera hattından kendiliğinden gider ve webhook'a "bizden
 * giden" olarak düşer. Furkan'ın elle yazdığı sanılırsa bot 12 saat susar.
 */
export const KARSILAMA_KALIPLARI = ['yazdığınız için teşekkürler', 'yazdiginiz icin tesekkurler'];

/**
 * Reklam şablonundaki karşılama (Meta → Konuşmalar → "S2+ · Aralık karşılama").
 * Meta bu mesajı kişiye gösterir ama hattımıza her zaman "giden mesaj" olarak
 * düşmeyebilir. Kişinin ilk mesajında reklam kodu varsa reklamdan geldiği
 * kesindir: karşılamayı görmüş sayılır (SATIS_KARSILAMA_METNI ile değişir).
 */
export const VARSAYILAN_KARSILAMA = 'Merhaba, ben Furkan, yazdığınız için teşekkürler. Salonunuz hangi semtte ve kaç kişi çalışıyorsunuz?';

/**
 * Bizden giden ve karşılama kalıbına uyan mesaj gerçekten Meta'nın otomatik
 * karşılaması mı, yoksa Furkan'ın aynı sözlerle başlayan hazır cevabı mı?
 * Meta karşılaması sohbetin EN BAŞINDA, kişinin ilk mesajıyla neredeyse aynı
 * anda düşer. Furkan'ın elle yazdığı (hazır cevap dahil) sonradan gelir ve
 * bot susmalıdır (2026-12-01: Furkan "Merhaba, yazdığınız için teşekkürler 🙏
 * Önce 7 gün…" diye cevaplıyordu).
 */
export function metaKarsilamasiMi(o: {
    kalibaUyuyor: boolean;
    /** Mesajda reklam bağlamı (externalAdReply / conversionSource) var mı. */
    reklamBaglami: boolean;
    /** Bu kişiye daha önce bizden giden (bot/Furkan/otomatik) mesaj sayısı. */
    oncekiGiden: number;
    /** Kişinin ilk mesajının zamanı (ms); hiç yazmadıysa null. */
    ilkGelen: number | null;
    simdi?: number;
}): boolean {
    if (!o.kalibaUyuyor) return false;
    if (o.reklamBaglami) return true;
    if (o.oncekiGiden > 0) return false;
    if (o.ilkGelen == null) return true;
    return (o.simdi ?? Date.now()) - o.ilkGelen <= 3 * 60_000;
}

/** Reklam şablonlarındaki karşılamalar (Furkan'ın ekran görüntülerinden, 2026-12-01). */
export const KOD_KARSILAMA: Record<string, string> = {
    A1: 'Merhaba, yazdığınız için teşekkürler! Ben Furkan, TimeFlow\'u ben yapıyorum. Salonunuz hangi alanda ve kaç kişi çalışıyorsunuz? Birazdan döneceğim.',
    S2: 'Merhaba, yazdığınız için teşekkürler. Salonunuzda kaç kişi çalışıyor, randevuları şu an nerede tutuyorsunuz? Size uygun paketi ve indirimli fiyatı hemen söyleyeyim.',
    S3: 'Merhaba, yazdığınız için teşekkürler. Salonunuzda kaç kişi çalışıyor, randevuları şu an nerede tutuyorsunuz? Size asistanın gerçek bir konuşmasını göstereyim.',
};

/**
 * Modele verilecek karşılama: hatta düşen gerçek metin; yoksa reklamdan
 * geldiyse o kodun şablonu (bilinmeyen kodda S2b/S2+ Aralık şablonu).
 * `sablon` verilirse (SATIS_KARSILAMA_METNI) bilinmeyen kodlar için o kullanılır.
 */
export function karsilamaMetni(dusen: string | null | undefined, kaynak: string | null | undefined, sablon = VARSAYILAN_KARSILAMA): string | null {
    if (dusen && dusen.trim()) return dusen.trim();
    if (!kaynak) return null;
    const kok = kodKoku(kaynak);
    if (K_KODLARI.has(kok)) return null; // V2/V1a/V1c/K1/K2: karşılama şablonu yok, bot doğrudan anlatır
    return KOD_KARSILAMA[kok] ?? sablon ?? null;
}
export function otomatikKarsilamaMi(metin: string, ekKaliplar: string[] = []): boolean {
    const t = String(metin ?? '').toLocaleLowerCase('tr-TR');
    return [...KARSILAMA_KALIPLARI, ...ekKaliplar]
        .map((k) => k.trim().toLocaleLowerCase('tr-TR'))
        .some((k) => k && t.includes(k));
}

/** Bildirimde görünen ad: kendi söylediği ad, yoksa WhatsApp adı. */
export function gorunenAd(a: Aday): string {
    return (a.ad || a.whatsapp_adi || '').trim() || 'İsimsiz';
}

// ── Numarası gizli kişi (WhatsApp kullanıcı adı) ─────────────────────────────
// 2026-12-03 NUR (@carkcinur): kullanıcı adıyla yazan kişinin mesajı yalnız
// gizli kimlikle (…@lid) geldi, yanında numara YOKTU; Evolution da bilmiyordu.
// Bot "numara yok" deyip mesajı sessizce atmıştı. Artık böyle kişi
// "lid:<kimlik>" anahtarıyla kaydedilir ve cevap gizli kimliğe gönderilir.
export const GIZLI_ONEK = 'lid:';

export function numaraGizliMi(t: string | null | undefined): boolean {
    return String(t ?? '').startsWith(GIZLI_ONEK);
}

/**
 * Kişinin anahtarı. Numara varsa numara; yoksa gizli kimlik. `gizliKayitVar`:
 * bu kişi daha önce numarası gizliyken yazmış ve kaydı o anahtarla açılmış →
 * numara sonradan görünse de aynı konuşma sürsün (iki ayrı aday olmasın).
 */
export function kisiAnahtari(o: { telefon: string | null | undefined; lid: string | null | undefined; gizliKayitVar?: boolean }): string | null {
    const lid = String(o.lid ?? '').trim();
    const tel = String(o.telefon ?? '').trim();
    if (lid && (!tel || o.gizliKayitVar)) return `${GIZLI_ONEK}${lid}`;
    return tel || null;
}

/** Evolution'a verilecek alıcı: numara ya da "<kimlik>@lid". */
export function gonderimAdresi(t: string): string {
    return numaraGizliMi(t) ? `${t.slice(GIZLI_ONEK.length)}@lid` : t;
}

/**
 * Kişinin yazdığı numara → "905321234567". "0532 123 45 67", "532…",
 * "+90 532…" kabul; Türkiye dışı ya da eksik numara olduğu gibi (yalnız rakam,
 * en az 10 hane). Okunamıyorsa null.
 */
export function aranacakNumara(v: unknown): string | null {
    const d = String(v ?? '').replace(/\D/g, '');
    if (d.length === 10 && d.startsWith('5')) return `90${d}`;
    if (d.length === 11 && d.startsWith('05')) return `9${d}`;
    if (d.length === 12 && d.startsWith('905')) return d;
    if (d.length >= 10 && d.length <= 15 && !d.startsWith('0')) return d;
    return null;
}

/** Bildirimdeki 📞 satırı: numara; gizliyse verdiği numara ya da "henüz yok". */
export function telefonSatiri(a: Pick<Aday, 'telefon' | 'aranacak_telefon'>): string {
    if (!numaraGizliMi(a.telefon)) return telefonYaz(a.telefon);
    return a.aranacak_telefon
        ? `${telefonYaz(a.aranacak_telefon)} (WhatsApp'ta numarası gizli, bu numarayı verdi)`
        : 'Numara gizli (WhatsApp kullanıcı adı) · aranacak numara henüz alınmadı';
}

/** Bildirimde aramak için bağlantı; numara gizliyse verdiği numara, o da yoksa yok. */
export function aramaLinki(a: Pick<Aday, 'telefon' | 'aranacak_telefon'>): string | undefined {
    const n = numaraGizliMi(a.telefon) ? (a.aranacak_telefon || '') : a.telefon;
    return n ? `tel:+${String(n).replace(/\D/g, '')}` : undefined;
}

/** Bildirimde WhatsApp sohbetini açan bağlantı; numara gizliyse yok. */
export function sohbetLinki(a: Pick<Aday, 'telefon'>): string | undefined {
    return numaraGizliMi(a.telefon) ? undefined : `https://wa.me/${String(a.telefon).replace(/\D/g, '')}`;
}

/** +90 532 123 45 67 */
export function telefonYaz(t: string): string {
    if (numaraGizliMi(t)) return 'Numara gizli (WhatsApp kullanıcı adı)';
    const d = String(t).replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('90')) {
        return `+90 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10)}`;
    }
    return `+${d}`;
}

// ── Telegram (2026-12-11) ────────────────────────────────────────────────────
// ntfy iPhone'a anlık bildirimi iki kez sessizce kesti; Telegram asıl kanal,
// ntfy yedek. Aynı Bildirim iki kanala da gider. Öncelik ≤ 2 sessiz gelir.

const htmlKac = (t: string) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Telegram sendMessage gövdesi (chat_id hariç). */
export function telegramGovdesi(b: Bildirim): Record<string, unknown> {
    const govde: Record<string, unknown> = {
        text: `<b>${htmlKac(b.title)}</b>${b.message ? `\n${htmlKac(b.message)}` : ''}`.slice(0, 4000),
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        disable_notification: b.priority <= 2,
    };
    if (b.click && /^https:\/\//.test(b.click)) {
        govde.reply_markup = { inline_keyboard: [[{ text: 'Sohbeti aç', url: b.click }]] };
    }
    return govde;
}

export interface Bildirim {
    title: string;
    message: string;
    /** Dokununca açılacak bağlantı; numara gizliyse yok. */
    click?: string;
    priority: number;
    tags: string[];
    /** ntfy zamanlama: unix saniye (metin). Yoksa hemen gider. */
    delay?: string;
}

/**
 * Modelin verdiği "2026-12-02T12:00" (İstanbul saati) → ISO (UTC).
 * Türkiye yıl boyu UTC+3. Bozuk ya da geçmiş/çok uzak tarih → null.
 */
export function gorusmeAni(iso: unknown, simdi = Date.now()): string | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(iso ?? '').trim());
    if (!m) return null;
    const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+03:00`);
    if (!Number.isFinite(ms)) return null;
    if (ms < simdi - 3600_000 || ms > simdi + 60 * 86400_000) return null;
    return new Date(ms).toISOString();
}

/** Hatırlatma görüşmeden bu kadar önce düşer. */
export const HATIRLATMA_ONCE_MS = 15 * 60_000;
/** ntfy.sh en fazla 3 gün ileri zamanlar. */
const NTFY_EN_UZAK_MS = 3 * 86400_000 - 60_000;

/** Görüşmeden 15 dk önce düşecek bildirim; zamanlanamıyorsa null. */
export function hatirlatmaBildirimi(a: Aday, simdi = Date.now()): Bildirim | null {
    const g = a.gorusme_at ? Date.parse(a.gorusme_at) : NaN;
    if (!Number.isFinite(g)) return null;
    const ne = g - HATIRLATMA_ONCE_MS;
    if (ne - simdi < 60_000 || ne - simdi > NTFY_EN_UZAK_MS) return null;
    const satirlar = [
        a.aranma_zamani ? `📅 ${a.aranma_zamani}` : null,
        salonSatiri(a) ? `🏠 ${salonSatiri(a)}` : null,
        a.onerilen_paket ? `📦 ${a.onerilen_paket}` : null,
        a.ozet ? `💬 ${a.ozet}` : null,
        `📞 ${telefonSatiri(a)}`,
    ].filter((x): x is string => Boolean(x));
    return {
        title: `15 dk sonra görüşme: ${gorunenAd(a)}`,
        message: satirlar.join('\n'),
        click: aramaLinki(a),
        priority: 5,
        tags: ['alarm_clock'],
        delay: String(Math.floor(ne / 1000)),
    };
}

/** "2 kişiyiz" → "2 kişi", "tek başıma" → "tek başına"; tanınmazsa olduğu gibi. */
export function ekipYaz(v: string | null | undefined): string | null {
    const t = String(v ?? '').trim();
    if (!t) return null;
    const n = /(\d+)\s*(kişi|kisi|personel|çalışan)/i.exec(t);
    if (n) return `${n[1]} kişi`;
    if (/tek\s*başı|yalnız|kendim|tek kişi/i.test(t)) return 'tek başına';
    return t;
}

/** Yazan kişi salon sahibi mi: yalnız bir şey söylüyorsa satır olur. */
function sahiplikSatiri(v: string | null | undefined): string | null {
    const t = String(v ?? '').trim().toLocaleLowerCase('tr-TR');
    if (t === 'evet') return 'Salon sahibiyle konuşuldu';
    if (t === 'hayır' || t === 'hayir') return '⚠️ Yazan kişi salon sahibi değil';
    return null; // belirsiz / boş → gösterme
}

/** Salon · tür · yer tek satırda (çalışan sayısı ayrı satırda). */
function salonSatiri(a: Aday): string | null {
    const parcalar = [a.salon_adi, a.sektor, a.sehir].map((x) => String(x ?? '').trim()).filter(Boolean);
    return parcalar.length ? parcalar.join(' · ') : null;
}

function adayDokumu(a: Aday, gorusmeyiYaz = true): string[] {
    const satir = (etiket: string, v?: string | null) => (v && String(v).trim() ? `${etiket}: ${String(v).trim()}` : null);
    return [
        `👤 ${gorunenAd(a)}`,
        salonSatiri(a) ? `🏠 ${salonSatiri(a)}` : null,
        satir('👥 Çalışan', ekipYaz(a.ekip)),
        gorusmeyiYaz ? satir('📅 Görüşme', a.aranma_zamani) : null,
        satir('📦 Önerilen', a.onerilen_paket),
        a.ozet && String(a.ozet).trim() ? `💬 ${String(a.ozet).trim()}` : null,
        satir('📒 Randevuları şu an', a.kullandigi),
        satir('😣 Derdi', a.dert),
        sahiplikSatiri(a.salon_sahibi),
        satir('❌ Vazgeçme nedeni', a.kayip_nedeni),
        satir('📝 Not', a.notlar),
        satir('📣 Kaynak', a.kaynak),
        `📞 ${telefonSatiri(a)}`,
    ].filter((x): x is string => Boolean(x));
}

export function adayBildirimi(a: Aday): Bildirim {
    return {
        title: `Sıcak aday · görüşme ayarlandı · ${a.aranma_zamani ?? ''}`.trim(),
        message: adayDokumu(a).join('\n'),
        click: sohbetLinki(a),
        priority: 4,
        tags: ['telephone_receiver'],
    };
}

/**
 * Sıcak aday (karar 2026-12-07): ilk mesajda ya da "iki bilgi öğrenildi" diye
 * GİTMEZ. Yalnız olaylarda: deneme istedi (bu bildirim), e-posta verdi
 * (denemeBildirimi), görüşme istedi (adayBildirimi / devir), bot cevap
 * veremedi (aksaklik / devir).
 */
export function denemeIstediBildirimi(a: Aday): Bildirim {
    return {
        title: `Sıcak aday · deneme istiyor: ${gorunenAd(a)}`,
        message: [...adayDokumu(a), a.eposta ? `✉️ ${a.eposta}` : '✉️ E-posta bekleniyor'].join('\n'),
        click: aramaLinki(a),
        priority: 5,
        tags: ['fire'],
    };
}

/** Reklamdan biri ilk kez yazdı: sessiz bildirim. */
export function yeniKonusmaBildirimi(a: Aday, ilkMesaj: string): Bildirim {
    return {
        title: `Yeni konuşma: ${gorunenAd(a)}${a.kaynak ? ` · ${a.kaynak}` : ''}`,
        message: [`💬 ${String(ilkMesaj ?? '').trim().slice(0, 200)}`, `📞 ${telefonSatiri(a)}`].join('\n'),
        click: sohbetLinki(a),
        priority: 2,
        tags: ['speech_balloon'],
    };
}

// ── Takip (cevapsız kalana TEK mesaj) ────────────────────────────────────────
// Kullanıcı kararı 2026-12-03: bot cevapsız kalan kişiye bir kez, derdine
// dayalı yazar; sonra bir daha yazmaz. WhatsApp'ın 24 saatlik penceresi
// içinde (kişinin son mesajından 16–23,5 saat sonra) ve gündüz 10:00–19:00.

/** Takip mesajı gitmeyecek aşamalar. */
const TAKIPSIZ = new Set(['gorusme', 'deneme', 'musteri', 'kayip', 'ilgisiz', 'salon_sahibi_degil', 'devredildi']);
export const TAKIP_EN_ERKEN_MS = 16 * 3600_000;
export const TAKIP_EN_GEC_MS = 23.5 * 3600_000;
/** Ertesi gün penceresi gündüze denk gelmezse (sabah susan): aynı gün, en erken bu kadar sonra. */
export const TAKIP_AYNI_GUN_MS = 4 * 3600_000;

/** İstanbul saatiyle saat (0–23). */
export function istanbulSaatKac(d = new Date()): number {
    return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', hour: '2-digit', hour12: false }).format(d)) % 24;
}

export function takipUygunMu(o: {
    aday: Aday & { sessiz_bitis?: string | null };
    /** Kişinin son mesajı (ms). */
    sonGelen: number | null;
    /** Botun son mesajı (ms). */
    sonGiden: number | null;
    /** Furkan bu kişiye hiç elle yazdı mı. */
    furkanYazdi: boolean;
    simdi?: number;
}): boolean {
    const simdi = o.simdi ?? Date.now();
    const a = o.aday;
    if (a.takip_at) return false;
    if (a.aranma_zamani) return false;
    if (TAKIPSIZ.has(String(a.durum ?? ''))) return false;
    if (o.furkanYazdi) return false;
    if (a.sessiz_bitis && Date.parse(a.sessiz_bitis) > simdi) return false;
    if (o.sonGelen == null || o.sonGiden == null) return false;
    if (o.sonGiden <= o.sonGelen) return false; // son sözü kişi söylemiş: bot zaten cevaplıyor
    const gecen = simdi - o.sonGelen;
    if (gecen > TAKIP_EN_GEC_MS) return false;
    const saat = istanbulSaatKac(new Date(simdi));
    if (saat < 10 || saat >= 19) return false;
    if (gecen >= TAKIP_EN_ERKEN_MS) return true;
    // Sabah susan (ör. 10:03): 16–23,5 saat penceresi geceye düşer, hiç gitmezdi.
    // O zaman aynı gün, en erken 4 saat sonra gönderilir.
    return gecen >= TAKIP_AYNI_GUN_MS && !gunduzKesisir(o.sonGelen + TAKIP_EN_ERKEN_MS, o.sonGelen + TAKIP_EN_GEC_MS);
}

/** [bas, bit] aralığında İstanbul saatiyle 10:00–19:00'a düşen bir an var mı (30 dk adım). */
export function gunduzKesisir(bas: number, bit: number): boolean {
    for (let t = bas; t <= bit; t += 30 * 60_000) {
        const h = istanbulSaatKac(new Date(t));
        if (h >= 10 && h < 19) return true;
    }
    return false;
}

/** Kişinin derdine/bugünkü düzenine göre tek cümlelik çözüm. */
export function dertCozumu(a: Aday): string {
    const t = `${a.dert ?? ''} ${a.kullandigi ?? ''}`.toLocaleLowerCase('tr-TR');
    if (/ar[ıi]yor|arama|teyit|telefonla hat[ıi]rlat/.test(t)) {
        return `Hatırlatma aramalarını elle yaptığınızı söylemiştiniz. ${ARAMA_COZUMU}`;
    }
    if (/gelmeyen|iptal|boş saat|bos saat/.test(t)) {
        return 'Gelmeyen müşteriden bahsetmiştiniz. TimeFlow randevusu olan müşteriye 1 gün ve 2 saat önce sizin WhatsApp numaranızdan otomatik hatırlatma gönderiyor; müşteri Evet/Hayır yazıyor, boşalan saat panelde hemen görünüyor.';
    }
    if (/telefon|mesaj|yetiş|yetis|susm/.test(t)) {
        return 'Mesajlara yetişmekte zorlandığınızı söylemiştiniz. TimeFlow\'un akıllı asistanı WhatsApp mesajlarına gece de cevap veriyor: boş saati bulup randevuyu takvime yazıyor. Her pakette var, ek ücret yok.';
    }
    if (/paket|seans/.test(t)) {
        return 'Paket seans takibinden bahsetmiştiniz. TimeFlow\'da paketli işlemde seans kendiliğinden düşüyor; randevuda kalan seans görünüyor.';
    }
    if (/defter|kafam|not al/.test(t)) {
        return 'Randevuları defterde tuttuğunuzu söylemiştiniz. Defter hatırlatma göndermiyor; TimeFlow\'da randevu takvime düşüyor, TimeFlow hatırlatmayı sizin WhatsApp numaranızdan otomatik gönderiyor.';
    }
    return 'TimeFlow randevusu olan müşteriye 1 gün ve 2 saat önce sizin WhatsApp numaranızdan otomatik hatırlatma gönderiyor; müşteri Evet/Hayır yazıyor, gelmeyecekse saat önceden boşalıyor.';
}

/**
 * Takip mesajının kendisi: kısa, derde dayalı, tek davet. Botun son mesajı
 * kapanışla bittiyse aynı kapanış üst üste gelmesin diye "başlayalım" daveti.
 */
export function takipMesaji(a: Aday, sonBotMesaji = ''): string {
    const kapanis = kapanisVarMi(sonBotMesaji)
        ? 'Deneme kartsız; hazır olduğunuzda \'başlayalım\' yazmanız yeterli. İyi çalışmalar.'
        : `${KAPANIS} İyi çalışmalar.`;
    return [
        'Merhaba, önceki konuşmamızla ilgili kısa bir not:',
        dertCozumu(a),
        kapanis,
    ].join('\n\n');
}

/** Görüşme bildirildikten sonra saat değiştiyse. */
export function saatDegistiBildirimi(a: Aday): Bildirim {
    return { ...adayBildirimi(a), title: `Görüşme saati değişti · ${a.aranma_zamani ?? ''}`.trim() };
}

const SEBEP: Record<string, string> = {
    bilinmeyen_soru: 'Cevaplayamadığı soru',
    insan_istiyor: 'Sıcak aday · sizinle konuşmak istiyor',
    arama_istiyor: 'Sıcak aday · aranmak istiyor',
    satin_almak_istiyor: 'Satın almak / denemek istiyor',
    odeme_fatura: 'Ödeme / fatura sorusu',
    demo_istiyor: 'Asistanı görmek istiyor',
    android_bekliyor: 'Android bekliyor',
    baska_sektor: 'Salon dışı işletme',
    defter_fotografi: 'Defter fotoğrafı geldi, müşterileri siz gireceksiniz',
    // Fotoğraf istenmezken (2026-12-28): kişiye "Furkan size buradan yazacak" dendi.
    fotograf_geldi: 'Fotoğraf geldi, siz yazacaksınız',
    defter_aktarimi: 'Defter aktarımı bekliyor',
    is_birligi: 'İş birliği teklifi',
    sikayet: 'Şikâyet',
    diger: 'Size iletildi',
};

export function devirBildirimi(a: Aday, sebep: string, ozet: string): Bildirim {
    return {
        title: `${SEBEP[sebep] ?? SEBEP.diger}: ${gorunenAd(a)}`,
        message: [ozet && String(ozet).trim() ? `💬 ${String(ozet).trim().slice(0, 300)}` : null, ...adayDokumu(a)].filter(Boolean).join('\n'),
        click: sohbetLinki(a),
        priority: 5,
        tags: ['speech_balloon'],
    };
}

/** Modele her turda giden "bildiklerin" bloğu. */
export function bilinenlerMetni(a: Aday, saat: string, karsilama?: string | null, ilkCevap = false, hesapNotu: string | null = null): string {
    const satirlar = [
        `Şu an (İstanbul): ${saat}`,
        a.whatsapp_adi ? `WhatsApp adı: ${a.whatsapp_adi}` : null,
        a.kaynak ? `Geldiği reklam: ${a.kaynak}` : 'Reklam kodu yok.',
        karsilama
            ? `Meta'nın otomatik karşılama mesajı bu kişiye GÖNDERİLDİ: «${karsilama.slice(0, 300)}» — içindeki soruyu tekrar sorma.`
            : null,
    ].filter(Boolean) as string[];
    const kayit = YAZILABILIR
        .filter((k) => k !== 'durum' && (a as Record<string, unknown>)[k])
        .map((k) => `- ${k}: ${(a as Record<string, unknown>)[k]}`);
    satirlar.push(kayit.length ? `Kaydettiklerin:\n${kayit.join('\n')}` : 'Henüz kayıtlı bilgi yok.');
    const eksik = eksikAlanlar(a);
    if (a.durum) satirlar.push(`Aşama: ${a.durum}`);
    const tamam = Boolean(a.eposta && a.salon_adi);
    if (eksik.length && !tamam && !KAPALI.has(String(a.durum ?? ''))) satirlar.push(`Uygun anda öğrenilecek: ${eksik.join(', ')}`);
    if ((a.sorulanlar ?? []).length) {
        satirlar.push(`Bu konuşmada SORDUĞUN sorular (cevap gelmese de bir daha SORMA): ${(a.sorulanlar ?? []).map((k) => SORU_ADI[k] ?? k).join(', ')}`);
    }
    // hesapNotu yalnız otomatik hesap açıkken gelir (hesap.ts · hesapSatiri).
    if (hesapNotu) satirlar.push(hesapNotu);
    if (tamam && hesapNotu === null) satirlar.push('E-posta ve salon adı alındı: YENİ SORU SORMA. Kişinin sorusu varsa cevapla; yoksa yalnız sonraki adımı söyle (Furkan Bey hesabı açıp giriş bilgilerini buradan gönderecek).');
    const kok = kodKoku(a.kaynak);
    if (ilkCevap && kok in ILK_CEVAPLAR) satirlar.push(`İLK CEVAP · ${kok} reklamı: "Reklam kodları" bölümündeki ${kok} metnini AYNEN yaz (kişi başka bir şey sorduysa önce tek cümleyle onu cevapla). Koddan hiç bahsetme. Metin:\n${ILK_CEVAPLAR[kok as keyof typeof ILK_CEVAPLAR]}`);
    else if (ilkCevap && K_KODLARI.has(kok)) satirlar.push(`İLK CEVAP · ${kok} reklamı: "Merhaba, TimeFlow'un akıllı asistanıyım." ile başla, sonra "Reklam kodları" bölümündeki ${kok} talimatına uy. Koddan hiç bahsetme.`);
    if (ilkCevap && !K_KODLARI.has(kok)) {
        satirlar.push('İLK CEVAP: "Merhaba, TimeFlow\'un akıllı asistanıyım." ile başla (randevu almak isteyen müşteriyse onun yerine "Salon sahibi olmayanlar" bölümündeki sabit metni yaz).');
    }
    if (!ilkCevap) satirlar.push('Kendini bu konuşmada zaten tanıttın: tanıtım cümlesini TEKRARLAMA (yalnız "bot musun" diye sorulursa).');
    if (a.devir_bildirildi_at) satirlar.push('Bu konuşma daha önce Furkan Bey\'e iletildi.');
    if (numaraGizliMi(a.telefon)) {
        satirlar.push(a.aranacak_telefon
            ? `NUMARASI GİZLİ (WhatsApp kullanıcı adıyla yazıyor). Aranacak numarayı verdi: ${telefonYaz(a.aranacak_telefon)}. Görüşmeyi teyit ederken "bu numaradan" DEME, "${telefonYaz(a.aranacak_telefon)} numarasından" de.`
            : 'NUMARASI GİZLİ (WhatsApp kullanıcı adıyla yazıyor): Furkan Bey bu kişiyi göremez ve arayamaz. Görüşme saatini aldığında "Furkan Bey sizi hangi numaradan arasın?" diye sor ve numarayı aday_kaydet\'e aranacak_telefon olarak yaz. Numara gelmeden "bu numaradan arayacak" DEME.');
    }
    return satirlar.join('\n');
}

/**
 * Geçmişi modele uygun hâle getirir: ardışık aynı rolleri birleştirir, ilk
 * mesaj kullanıcı olacak şekilde baştan kırpar, en çok `enCok` tur tutar.
 */
export function gecmisiDuzenle(gecmis: Tur[], enCok = 30): Tur[] {
    const birlesik: Tur[] = [];
    for (const t of gecmis) {
        if (!t || (t.role !== 'user' && t.role !== 'assistant')) continue;
        const c = String(t.content ?? '').trim();
        if (!c) continue;
        const son = birlesik[birlesik.length - 1];
        if (son && son.role === t.role) son.content = `${son.content}\n${c}`;
        else birlesik.push({ role: t.role, content: c });
    }
    let kirp = birlesik.slice(-enCok);
    while (kirp.length && kirp[0].role !== 'user') kirp = kirp.slice(1);
    return kirp;
}

/** Gelen mesaj satırlarını modelin göreceği tek kullanıcı metnine çevirir. */
export function gelenMetni(satirlar: { metin: string | null }[]): string {
    return satirlar.map((s) => String(s.metin ?? '').trim()).filter(Boolean).join('\n');
}

/** İstanbul saatiyle "Salı 1 Aralık 2026, 14:05". */
export function istanbulSaati(d = new Date()): string {
    return new Intl.DateTimeFormat('tr-TR', {
        timeZone: 'Europe/Istanbul', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        hour: '2-digit', minute: '2-digit',
    }).format(d);
}

/**
 * Kaydetme aracından sonra model sık sık kişiye cevap yazmak yerine "Kaydı
 * güncelledim", "Mesajınızı aldım" deyip geçiyordu (Işıl 2 Aralık + deneme
 * 2026-12-03). Araç sonucu modele bunu hatırlatır.
 */
export const ARAC_SONRASI_NOT = 'Kaydedildi (kişi bunu görmez). Kişiye cevabını bu araçtan ÖNCE yazdıysan TEKRAR ETME: yalnız eksikse tek bir soru ekle, eksik değilse hiçbir şey yazma. Henüz yazmadıysan şimdi yaz: yalnız akıştaki sıradaki adım, kısa. "Kaydettim", "kaydı güncelledim", "mesajınızı aldım", "Not:" gibi ifadeler YAZMA.';

/** furkana_ilet sonrası (2026-12-23: bu not yokken model cevabını baştan yazıyordu). */
export const ILETILDI_NOTU = 'İletildi (kişi bunu görmez). Kişiye cevabını bu araçtan ÖNCE yazdıysan TEKRAR ETME, hiçbir şey yazma. Henüz yazmadıysan şimdi yaz.';

/**
 * Bir turdaki metin parçalarını birleştirir: model asıl cevabı araç
 * çağrısıyla aynı adımda yazıp, araçtan sonra yalnız kısa bir ek yazabiliyor;
 * eskiden yalnız son parça gönderiliyordu ve asıl cevap kayboluyordu
 * (Işıl 2 Aralık "Mesajınız bana ulaştı", deneme "Not: …"). Aynı parça iki kez
 * yazıldıysa bir kez alınır; "Not:" öneki atılır.
 */
/** Modelin iç işini anlatan cümleler (kişiye gitmemeli). */
const IC_CUMLE = /yukar[ıi]da|cevab[ıi]m|ekleyecek|eklenecek|başka bir şey yok|kay[ıi]t|kayd|güncelle|not (ald|ett|eder)|tamamlad|bilgileri(nizi)? (ald|kaydett)|furkan bey'e (iletirim|not)/i;

export function turMetni(parcalar: string[]): string {
    const temiz: string[] = [];
    for (const p of parcalar) {
        const t = String(p ?? '').trim().replace(/^not:\s*/i, '');
        if (!t) continue;
        // Araçtan sonra gelen ek parça: iç işini anlatıyorsa ("Kaydı tamamladım.",
        // "Cevabım yukarıda.") ya da kısa ve soru değilse kişiye gitmez.
        if (temiz.length > 0) {
            if (IC_CUMLE.test(t) && t.length < 160) continue;
            if (t.length < 60 && !t.includes('?')) continue;
            // Asıl cevap zaten soruyla bitiyorsa sonradan gelen, soru içermeyen
            // ek iç nottur ("Tamam, görüşme saatini söylediğinizde Furkan Bey'e not ederim.").
            if (temiz[temiz.length - 1].trim().endsWith('?') && !t.includes('?')) continue;
        }
        if (temiz.some((x) => x === t || x.includes(t))) continue;
        const yeni = tekrarParagraflariAt(temiz.join('\n\n'), t);
        if (yeni) temiz.push(yeni);
    }
    return temiz.join('\n\n');
}

/** Karşılaştırma için kelime kökleri (ilk 5 harf; "kullanır" ≈ "kullanırsınız"). */
function kokler(metin: string): Set<string> {
    return new Set((metin.toLocaleLowerCase('tr-TR').match(/[\p{L}\d]{3,}/gu) ?? []).map((w) => w.slice(0, 5)));
}
function benzerlik(a: string, b: string): number {
    const x = kokler(a); const y = kokler(b);
    const kucuk = Math.min(x.size, y.size);
    return kucuk < 4 ? 0 : [...x].filter((w) => y.has(w)).length / kucuk;
}

/**
 * Model cevabını araçtan sonra başka kelimelerle BAŞTAN yazabiliyor (2026-12-23,
 * defter cevabı aynı mesajda iki kez gitti). Bütünü öncekine benziyorsa ondan
 * yalnız yeni soru kalır; değilse yalnız tekrar eden paragrafları atılır.
 */
function tekrarParagraflariAt(onceki: string, yeni: string): string {
    const eski = onceki.split(/\n{2,}/);
    const bastan = benzerlik(onceki, yeni) >= 0.6;
    return yeni.split(/\n{2,}/)
        .filter((p) => !eski.some((e) => e.trim() === p.trim() || benzerlik(e, p) >= 0.6))
        .filter((p) => !bastan || (p.includes('?') && !onceki.trim().endsWith('?')))
        .join('\n\n').trim();
}

// ── Teklif (2026-12-23) ──────────────────────────────────────────────────────
/** Bitmiş ANKARA50 teklifi ya da üstü çizili fiyat cevaba sızdı mı (eski konuşmaların geçmişinde duruyor). */
export function eskiTeklifMi(cevap: string, gelen = ''): boolean {
    if (/~[^~\n]*\d[^~\n]*~/.test(cevap)) return true;
    if (/ankara\s*50|%\s*50|yar[ıi] fiyat|indirim|kupon/i.test(gelen)) return false;
    return /ankara\s*50|%\s*50|yar[ıi] fiyat|ankara indirimi|\b(?:399|649|999),50/i.test(cevap);
}
export const ESKI_TEKLIF_NOTU = '[Sistem notu, kişi görmez] Cevabında bitmiş teklif (ANKARA50, %50, yarı fiyat) ya da üstü çizili fiyat vardı. Geçerli tek teklif KURUCU SALON. Kişinin son mesajına cevabını bu teklifle, kısa olarak yeniden yaz.';
/** Yeniden yazdırma da sızdırırsa: o satırlar atılır; geriye bir şey kalmazsa fiyat cevabı. */
export function eskiTeklifiAt(cevap: string, gelen = ''): string {
    if (!eskiTeklifMi(cevap, gelen)) return cevap;
    const kalan = cevap.split('\n').filter((x) => !eskiTeklifMi(x, gelen)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return kalan || FIYAT_CEVABI;
}

// ── Fiyat (2026-12-25) ───────────────────────────────────────────────────────
/** Kişi fiyat mı soruyor ("ücretsiz mi" fiyat sorusu değildir). */
export function fiyatSorusuMu(gelen: string): boolean {
    return /fiyat|ücret(?!siz)|ne kadar|kaç (?:para|tl|lira)|kaça/i.test(String(gelen ?? '').toLocaleLowerCase('tr-TR'));
}
/** Kişi açıkça bütün fiyatları / paketleri mi istiyor (2026-12-27)? "Fiyatlar hakkında bilgi" bu değildir. */
export function tumFiyatlarMi(gelen: string): boolean {
    const g = String(gelen ?? '').toLocaleLowerCase('tr-TR');
    return /(?:fiyat|ücret|paket)\S*\s+(?:liste|tablo)|(?:tüm|bütün|diğer|öbür|öteki|başka|hangi)\s+(?:\S+\s+)?(?:fiyat|ücret|paket)(?!li)|(?:fiyat|ücret|paket)lar\S*\s+hepsi|paketler\S*\s+(?:ne|hangi|kaç)/.test(g);
}
/** İki ayrı salonu olan kişi: her salonun fiyatı ayrı söylenir. */
const ikiSalonMu = (g: string) => /(?:iki|2|ikinci|diğer|öbür|öteki)\s+(?:ayrı\s+)?(?:salon|şube|dükk[aâ]n|işletme)|eşimin/.test(g);
/** Fiyat cevabında kural dışı bir şey varsa modele gidecek not; yoksa null. */
export function fiyatNotu(cevap: string, gelen: string): string | null {
    const c = String(cevap ?? '');
    if (fiyatSorusuMu(gelen) && /furkan bey[^.!?\n]*(?:dönecek|dönsün|yazacak|iletece|bilgi verecek|söyleyecek|paylaşacak)/i.test(c)) {
        return '[Sistem notu, kişi görmez] Fiyat sorusunu Furkan Bey\'e bırakma, fiyatı sen söylersin. Kişi sayısı bilinmiyorsa yalnız onu sor; biliniyorsa yalnız ona uyan tek fiyatı "ilk 10 salona, aylık pakette, 12 ay sabit" koşuluyla yaz.';
    }
    // Paketleri karşılaştıran soruda birden çok fiyat olağandır.
    const g = String(gelen ?? '').toLocaleLowerCase('tr-TR');
    if (/işletme|paketler|arasında|fark/i.test(g) || tumFiyatlarMi(g) || ikiSalonMu(g)) return null;
    const kac = Object.values(FIYATLAR).filter((f) => new RegExp(`(?<![\\d.])${f.kurucu.toLocaleString('tr-TR').replace('.', '\\.?')}(?!\\d)`).test(c)).length;
    return kac > 1
        ? '[Sistem notu, kişi görmez] Cevabında birden çok paketin fiyatı var. Kişi sayısı biliniyorsa yalnız ona uyan tek fiyatı koşuluyla yaz; bilinmiyorsa fiyat yazma, yalnız kişi sayısını sor.'
        : null;
}

// ── Ödeme bağlantısı (2026-12-25) ────────────────────────────────────────────
// Bağlantıyı yalnız kod yazar (odemeMetni): model uyduramaz, erken gönderemez.
/** Geçmişte bağlantının yerine geçer; model bunu görür. */
export const ODEME_YERI = '[ödeme bağlantısı]';
const odemeKalibi = () => /(?:https?:\/\/)?[^\s/]*\/satin-al[^\s)*]*/gi;
export const odemeVarMi = (metin: string) => odemeKalibi().test(String(metin ?? ''));
export const odemeGizle = (metin: string) => String(metin ?? '').replace(odemeKalibi(), ODEME_YERI);
/** Modelin kendi yazdığı ödeme bağlantısını / kodunu taşıyan satırları atar. */
export function odemeyiAt(cevap: string): string {
    const kod = new RegExp(Object.values(ODEME).map((o) => `\\b${o.kod}\\b`).join('|'), 'i');
    return String(cevap ?? '').split('\n').filter((x) => !odemeVarMi(x) && !x.includes(ODEME_YERI) && !kod.test(x))
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
export const ODEME_SONUCU = 'Giriş adımını, bağlantıyı ve kodu SİSTEM bu mesajda kişiye kendisi yazacak. Kişi ayrıca bir soru sorduysa yalnız onu cevapla; sormadıysa tek cümle yaz: "Ödeme bağlantınız hazır." Bağlantı ve kod YAZMA.';

export function paketKodu(ad: unknown): PlanKodu | null {
    return (Object.keys(FIYATLAR) as PlanKodu[]).find((k) => FIYATLAR[k].ad === ad) ?? null;
}
/** Kişiye uyan paket: önerilen paket, yoksa kişi sayısı. Belli değilse null (o zaman sorulur). */
export function uyanPaket(a: Aday): PlanKodu | null {
    const onerilen = paketKodu(a.onerilen_paket);
    if (onerilen) return onerilen;
    const e = String(a.ekip ?? '').toLocaleLowerCase('tr-TR');
    if (/(?:personelim|çalışanım|elemanım|kalfam|yardımcım)/.test(e)) return 'pro';
    const n = Number(/\d+/.exec(e)?.[0] ?? 0);
    if (n >= 2 || /\b(?:iki|dört|beş|altı|yedi|sekiz|dokuz|on)\b|(?:^|\s)üç(?:\s|$)|ekib|ekip/u.test(e)) return 'pro';
    return n === 1 || /tek|yaln[ıi]z|sadece ben|kendim|bir kişi/.test(e) ? 'baslangic' : null;
}

/** Denemenin son günü, bir kez: paketi belliyse tek bağlantı, değilse kişi sayısı sorulur. */
export const DENEME_BITIS_MS = 24 * 3600_000;
export function denemeBitisMetni(a: Aday, bitis: number, simdi = Date.now()): string {
    const gun = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date(t));
    const giris = `Merhaba, 7 günlük TimeFlow denemeniz ${gun(bitis) === gun(simdi) ? 'bugün' : 'yarın'} bitiyor.`;
    const paket = uyanPaket(a);
    return paket
        ? `${giris} Devam etmek isterseniz:\n\n${odemeMetni(paket)}`
        : `${giris} Devam etmek isterseniz yazın, ödeme bağlantınızı gönderelim.\n\nSalonunuzda kaç kişi çalışıyorsunuz?`;
}
export function denemeBitisBildirimi(a: Aday): Bildirim {
    const paket = uyanPaket(a);
    return {
        title: `Denemesi bitiyor: ${gorunenAd(a)}`,
        message: [paket ? `💬 ${FIYATLAR[paket].ad} paketinin ödeme bağlantısı gönderildi.` : '💬 Paketi belli değildi, bot kişi sayısını sordu.', ...adayDokumu(a)].filter(Boolean).join('\n'),
        click: sohbetLinki(a),
        priority: 4,
        tags: ['hourglass'],
    };
}

const SADE_KELIME = /^(merhaba(lar)?|selam(lar)?|iyi|günler|akşamlar|kolay|gelsin|bilgi|bilgisi|hakkında|alabilir|alabilirmiyim|öğrenebilir|miyim|almak|öğrenmek|istiyorum|istiyordum|için|yazıyorum|acaba|lütfen|peki|ne|kadar|nedir|kaç|para|tl|aylık|aylığı|ayda|paket(ler|leri|leriniz)?|program(ı|ın|ınız|ınızın)?|timeflow|kurucu|salon|teklif(i|iniz)?|hatırlatma|fiyat\p{L}*|ücret(i|ler|leri|iniz|leriniz)?)$/u;

/**
 * Reklamın hazır ilk mesajı ya da yalın fiyat sorusu: cevap sabittir, modele
 * gitmez (aynen gider, Furkan'a iletilmez). Kişi başka bir şey de yazdıysa null.
 */
export function hazirIlkCevap(gelen: string, kaynak: string | null | undefined): string | null {
    const kok = kodKoku(kaynak);
    if (kok && !/^(K(4|3[ABC])|SITE)$/.test(kok)) return null;
    const kelime = String(gelen ?? '').replace(/\(?\s*kod\s*[:：]?\s*(?:k\s*\d\s*[a-z]?(?:-[a-z]{2,4})?|s[iİ]te)\s*\)?|\(\s*k\s*\d\s*[a-z]?(?:-[a-z]{2,4})?\s*\)/gi, ' ')
        .toLocaleLowerCase('tr-TR').match(/[\p{L}\d]+/gu) ?? [];
    if (!kelime.every((w) => SADE_KELIME.test(w))) return null;
    if (kelime.some((w) => /^(fiyat|ücret)/.test(w)) || /\b(ne kadar|kaç (para|tl))/.test(kelime.join(' '))) return FIYAT_CEVABI;
    return kok ? ILK_CEVAPLAR[kok as keyof typeof ILK_CEVAPLAR] : null;
}

/**
 * Gelen fotoğraf defter sayfası mı? (2026-12-27) Bot fotoğrafı görmez, konuşmadan anlar.
 *   kesin  = son turlarda defterin fotoğrafı konuşuldu,
 *   belki  = yalnız hesap açılınca giden hatırlatmanın hemen ardından geldi
 *            (giriş ekranının görüntüsü de olabilir),
 *   yok    = fotoğraf değil ya da başka bir konu (cevabı model verir).
 */
export function defterFotografi(gelen: string, gecmis: Tur[]): 'kesin' | 'belki' | 'yok' {
    const satir = String(gelen ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (!satir.includes('[görsel]')) return 'yok';
    const yazi = satir.filter((x) => x !== '[görsel]').join(' ').toLocaleLowerCase('tr-TR');
    if (yazi) return yazi.length < 80 && !yazi.includes('?') && /defter|müşteri liste/.test(yazi) ? 'kesin' : 'yok';
    const son = gecmis.slice(-6);
    const konusuldu = son.some((t) => {
        const m = t.content.split(DEFTER_HATIRLATMA).join('').toLocaleLowerCase('tr-TR');
        return t.role === 'assistant'
            ? /defter(?:inizin| sayfalarının) fotoğraf/.test(m)
            : /defter/.test(m) && /foto|resim|resmi|gönder|yolla|çek(?:ip|er|ey|iyo)|\bat(?:ay|ıy|ar|sam)/.test(m);
    });
    const sonBot = [...son].reverse().find((t) => t.role === 'assistant')?.content ?? '';
    if (konusuldu || sonBot.includes(DEFTER_ALINDI)) return 'kesin';
    return sonBot.includes(DEFTER_HATIRLATMA) || sonBot.includes(FOTO_BELIRSIZ) ? 'belki' : 'yok';
}

/**
 * Fotoğraf İSTENMEZKEN gelen fotoğraf (DEFTER_FOTOGRAFI_ISTE = false, 2026-12-28):
 *   sade   = yalnız fotoğraf (ya da "defterim bu"): sabit cevap, modele gitmez,
 *   yazili = yanında başka yazı var: model yazıyı cevaplar, sabit cümle eklenir,
 *   yok    = fotoğraf değil. Fotoğrafın içine hiçbir durumda bakılmaz.
 */
export function gelenFotograf(gelen: string): 'sade' | 'yazili' | 'yok' {
    const satir = String(gelen ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (!satir.includes('[görsel]')) return 'yok';
    const yazi = satir.filter((x) => x !== '[görsel]').join(' ').toLocaleLowerCase('tr-TR');
    return !yazi || (yazi.length < 80 && !yazi.includes('?') && /defter|müşteri liste/.test(yazi)) ? 'sade' : 'yazili';
}

/**
 * Yazılı fotoğrafın cevabı: yazının cevabı + sabit cümle. Modelin fotoğraf ya da
 * "size buradan yazacak" üzerine kurduğu cümle atılır, aynı şey iki kez söylenmez.
 */
export function fotografCevabi(cevap: string, sabit: string): string {
    const kalan = String(cevap ?? '').replace(sabit, '').split(/\n{2,}/)
        .map((p) => p.split(/(?<=[.!?])\s+/).filter((c) => !/fotoğraf|görsel|size buradan (?:yazacak|dönecek)/iu.test(c)).join(' ').trim())
        .filter(Boolean);
    return [...kalan, sabit].join('\n\n');
}

/** Bot bu cevapta "Furkan size buradan yazacak" sözünü verdi mi (defter aktarımı, 2026-12-28). */
export const aktarimSozuMu = (metin: string) => /furkan size buradan yazacak/iu.test(String(metin ?? ''));

/** Kişi defterindeki müşterilerin aktarımını sordu mu (bot aktarım cevabını verdiyse de evet). */
export function defterSorduMu(turlar: Tur[]): boolean {
    return turlar.some((t) => {
        const m = String(t.content ?? '').toLocaleLowerCase('tr-TR');
        return t.role === 'assistant'
            ? /ilk 300 müşterinizi(?!\p{L})/u.test(m)
            : /defter\p{L}*\s+(?:\p{L}+\s+)?(?:müşteri|liste|isim)|(?:müşteri|liste)\p{L}*[^.?!\n]{0,30}(?:aktar|taşı|ne olacak|gireceksiniz|girer misiniz)|(?:aktar|taşı)\p{L}*[^.?!\n]{0,20}(?:müşteri|liste)/u.test(m);
    });
}

/**
 * Fotoğrafın altına yazılan yazı salonun müşterilerinin bilgisi mi (telefon,
 * borç, sağlık, alerji…)? Öyleyse yazı hiçbir kayda ve modele girmez, yerine
 * yalnız "[görsel]" yazılır (Furkan, 2026-12-27). Olağan bir soru ("bu ekran çıkıyor") kalır.
 */
export function musteriBilgisiMi(yazi: string): boolean {
    const t = String(yazi ?? '').toLocaleLowerCase('tr-TR');
    return /\d(?:[\s().-]*\d){6,}/.test(t)
        || /borc|borç|alaca[kğ]|veresiye|alerji|hastal[ıi]|hamile|gebe|tansiyon|diyabet|şeker hasta|epilepsi|ilaç|ameliyat/.test(t);
}

// ── "Fotoğrafı sileriz" sözü (2026-12-27): silme çalışana kadar yasak ────────
const SILME_SOZU = /(?:foto|görsel|resim|resmi|defter|sayfa)[^.!?\n]*\b(?:sil(?:er(?:iz|im)?|iyoruz|iyorum|eceğiz|eceğim|inir|iniyor|inecek|inmiş|dik|dim)|imha|sakla(?:mıyoruz|mayız|mayacağız|nmaz|nmıyor)|tutm(?:uyoruz|ayız))(?![\p{L}])/iu;
export const silmeSozuMu = (metin: string, calisiyor = FOTO_SILME_CALISIYOR) => !calisiyor && SILME_SOZU.test(String(metin ?? ''));
export const SILME_NOTU = '[Sistem notu, kişi görmez] Cevabında fotoğrafın silineceğine dair söz vardı; bu sözü VEREMEYİZ. Cevabı o söz olmadan yeniden yaz; kişi bunu sorduysa "Furkan Bey size buradan dönecek." de.';
/** Yeniden yazdırma da söz verirse: o cümle atılır; bir şey kalmazsa Furkan'a yönlendirir. */
export function silmeSozunuAt(metin: string, calisiyor = FOTO_SILME_CALISIYOR): string {
    if (!silmeSozuMu(metin, calisiyor)) return metin;
    const kalan = metin.split('\n').map((s) => (silmeSozuMu(s, calisiyor)
        ? (s.match(/[^.!?]+[.!?]*\s*/g) ?? [s]).filter((c) => !silmeSozuMu(c, calisiyor)).join('').trim() : s))
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return kalan || 'Bu konuda Furkan Bey size buradan dönecek.';
}

/** İçi boş / iç işi sızdıran cevap: gönderilmeden bir kez yeniden yazdırılır. */
export function bosCevapMi(metin: string): boolean {
    const t = String(metin ?? '').toLocaleLowerCase('tr-TR').trim();
    if (!t) return true;
    if (/kayd[ıi] (güncelle|tamamla)|kaydettim|kaydedildi|bilgileri(nizi)? (kaydett|not ett)|not aldım|cevab[ıi]m yukar[ıi]da/.test(t) && t.length < 120) return true;
    if (/^(mesaj[ıi]n[ıi]z[ıi]? (ald[ıi]m|bana ula[şs]t[ıi])|anlad[ıi]m)[.!]?/.test(t) && t.length < 180) return true;
    return false;
}

/** Boş cevaptan sonra modele giden düzeltme notu (kişi görmez). */
export const BOS_CEVAP_NOTU = '[Sistem notu, kişi görmez] Son cevabın içi boştu ya da iç işini anlatıyordu. Kişinin son mesajına şimdi gerçek cevabını yaz: akıştaki sıradaki adım, kısa. "Mesajınızı aldım", "kaydettim" deme.';

/** Model metni boş/bozuksa ve hata olduysa kişiye giden tek cümle. */
export const YEDEK_CEVAP = 'Mesajınızı aldım. Furkan Bey en kısa sürede size buradan dönecek.';

// ── Aksaklık + bekçi (2026-12-03, NUR olayı) ────────────────────────────────
// Bot bir mesaja cevap veremezse ASLA sessiz kalmaz: Furkan'a acil bildirim.

export const AKSAKLIK_SEBEP: Record<string, string> = {
    numara_yok: 'Kişi tanınamadı (numara da gizli kimlik de yok)',
    kayit: 'Mesaj kaydedilemedi',
    isle: 'Cevap hazırlanırken hata oldu',
    gonderim: 'Cevap WhatsApp\'a gönderilemedi',
    kira: 'Konuşma kilitli kaldı, mesaj işlenemedi',
};

/** Bot cevap veremedi: acil bildirim (öncelik 5). */
export function aksaklikBildirimi(o: { ad?: string | null; telefon?: string | null; metin?: string | null; sebep: string; ayrinti?: string | null }): Bildirim {
    const kisi = { telefon: o.telefon || '' };
    return {
        title: `⚠️ Bot cevap veremedi: ${String(o.ad ?? '').trim() || 'İsimsiz'}`,
        message: [
            o.metin ? `💬 ${String(o.metin).trim().slice(0, 200)}` : null,
            `🔧 ${AKSAKLIK_SEBEP[o.sebep] ?? o.sebep}${o.ayrinti ? ` (${String(o.ayrinti).slice(0, 120)})` : ''}`,
            o.telefon ? `📞 ${telefonYaz(o.telefon)}` : null,
            '👉 WhatsApp\'tan kendiniz cevaplayın.',
        ].filter(Boolean).join('\n'),
        click: o.telefon ? sohbetLinki(kisi) : undefined,
        priority: 5,
        tags: ['warning'],
    };
}

/** Bekçi webhook'tan kaçan mesajı yakaladı ve işledi: bilgi bildirimi. */
export function bekciBildirimi(o: { ad?: string | null; telefon: string; metin: string; gecikmeDk: number }): Bildirim {
    return {
        title: `Kaçan mesaj yakalandı: ${String(o.ad ?? '').trim() || 'İsimsiz'}`,
        message: [
            `💬 ${String(o.metin).trim().slice(0, 200)}`,
            `⏱ ${o.gecikmeDk} dk gecikmeyle bota ulaştı, bot şimdi cevaplıyor.`,
            `📞 ${telefonYaz(o.telefon)}`,
        ].join('\n'),
        click: sohbetLinki({ telefon: o.telefon }),
        priority: 4,
        tags: ['rotating_light'],
    };
}

// ── Güvenlik ağı (2026-12-11) ───────────────────────────────────────────────
// Gelen mesaja 2 dakika içinde cevap gitmediyse (hata, zaman aşımı, kredi,
// gönderim) Furkan'a acil bildirim. Mesaj başına bir kez.

export const CEVAPSIZ_ESIK_MS = 2 * 60_000;
export const CEVAPSIZ_PENCERE_MS = 60 * 60_000;

/** Gelen mesajdan sonraki mesajlara bakar: cevap gitti mi, gitmeyi denedi mi. */
export function cevapDurumu(sonrakiler: { yon: string; metin: string | null }[]): 'cevaplandi' | 'gitmedi' | 'hic' {
    if (sonrakiler.some((m) => m.yon === 'furkan' || (m.yon === 'out' && !String(m.metin ?? '').startsWith('[gitmedi]')))) return 'cevaplandi';
    return sonrakiler.some((m) => m.yon === 'out') ? 'gitmedi' : 'hic';
}

export function cevapsizBildirimi(o: { ad?: string | null; telefon: string; kaynak?: string | null; metin: string; zaman: string; durum: 'gitmedi' | 'hic' }): Bildirim {
    const saat = new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' }).format(new Date(o.zaman));
    return {
        title: `🔴 Cevapsız mesaj: ${o.kaynak || 'kodsuz'} · ${saat}`,
        message: [
            `👤 ${String(o.ad ?? '').trim() || 'İsimsiz'}`,
            `💬 ${String(o.metin).trim().slice(0, 200)}`,
            o.durum === 'hic' ? '❗ Kişiye hiçbir şey gitmedi.' : '❗ Botun cevabı WhatsApp\'tan gönderilemedi, kişiye hiçbir şey gitmedi.',
            `📞 ${telefonYaz(o.telefon)}`,
            '👉 WhatsApp\'tan kendiniz cevaplayın.',
        ].join('\n'),
        click: sohbetLinki({ telefon: o.telefon }),
        priority: 5,
        tags: ['rotating_light'],
    };
}

// ── Hat nöbeti (2026-12-11) ─────────────────────────────────────────────────
// 9–11 Aralık: hat "open" göründüğü halde iki gün hiç mesaj almadı, bekçi de
// yakalayamadı (mesaj Evolution'a hiç düşmüyordu). Hat yenileme (instance
// restart) düzeltti. Nöbet her 10 dakikada bir:
//  · hat bağlı değilse yeniler (15 dk'da en fazla bir kez) ve uyarır;
//  · bağlı görünüp 4 saattir gelen mesaj yoksa, konuşma sürmüyorsa önlem
//    olarak sessizce yeniler. Sağlıklı hatta yenileme birkaç saniyelik
//    kopmadır; o arada gelen mesajı WhatsApp bağlanınca teslim eder.

export const HAT_SESSIZLIK_MS = 4 * 60 * 60_000;
export const HAT_YENILEME_ARASI_MS = 15 * 60_000;
export const HAT_KONUSMA_SURUYOR_MS = 20 * 60_000;
export const HAT_UYARI_ARASI_MS = 60 * 60_000;

export function hatKarari(o: {
    durum: string;               // Evolution connectionState: open | connecting | close | '' (okunamadı)
    simdi: number;
    sonGelen: number | null;     // son gelen müşteri mesajı
    sonHareket: number | null;   // son mesaj (gelen ya da giden)
    sonYenileme: number | null;  // nöbetin son yenilemesi
}): { yenile: boolean; sebep: 'kopuk' | 'sessizlik' | null } {
    const once = (t: number | null, ms: number) => t === null || o.simdi - t >= ms;
    if (o.durum !== 'open') {
        return once(o.sonYenileme, HAT_YENILEME_ARASI_MS) ? { yenile: true, sebep: 'kopuk' } : { yenile: false, sebep: null };
    }
    if (once(o.sonGelen, HAT_SESSIZLIK_MS) && once(o.sonYenileme, HAT_SESSIZLIK_MS) && once(o.sonHareket, HAT_KONUSMA_SURUYOR_MS)) {
        return { yenile: true, sebep: 'sessizlik' };
    }
    return { yenile: false, sebep: null };
}

export function hatBildirimi(durum: string): Bildirim {
    return {
        title: '🔴 Luera hattı bağlı değil',
        message: [
            `Durum: ${durum || 'okunamadı'}. Hat yenilendi ama bağlanmadı; şu an gelen mesajlar bota ulaşmıyor.`,
            'Telefonda WhatsApp → Bağlı cihazlar\'da hattın durumuna bakın; çıkış yapılmışsa yeniden QR ile bağlanmalı.',
        ].join('\n'),
        priority: 5,
        tags: ['rotating_light'],
    };
}

/** Bekçinin baktığı pencere: son 60 dk; son 2 dk webhook'un kendisine bırakılır. */
export const BEKCI_PENCERE_MS = 60 * 60_000;
export const BEKCI_BEKLE_MS = 2 * 60_000;

/**
 * Evolution'ın son mesajlarından bize HİÇ ulaşmamış gelen mesajlar
 * (provider_msg_id veritabanında yok). Bizden gidenler, grup/yayın ve
 * pencere dışı olanlar düşer.
 */
// deno-lint-ignore no-explicit-any
export function kacanMesajlar(kayitlar: any[], kayitliIdler: Set<string>, simdi = Date.now()): any[] {
    return (kayitlar ?? []).filter((r) => {
        const k = r?.key ?? {};
        const jid = String(k.remoteJid ?? '');
        if (!k.id || k.fromMe === true) return false;
        if (!jid || jid.includes('@g.us') || jid.includes('@broadcast') || jid.includes('@newsletter')) return false;
        const ms = Number(r.messageTimestamp) * 1000;
        if (!Number.isFinite(ms) || ms < simdi - BEKCI_PENCERE_MS || ms > simdi - BEKCI_BEKLE_MS) return false;
        return !kayitliIdler.has(String(k.id));
    });
}

// ── Kapanış + kartsız deneme (karar 2026-12-07) ─────────────────────────────
// Bot görüşme önermez; cevabın sonunda çağrı gerekiyorsa tek kapanış cümlesi.
// Aynı kapanış üst üste iki mesajda gitmez (talimata ek, kodda da emniyet).
// 2026-12-25: cümle değişti (bilgi.ts · KAPANIS); eskisi süren konuşmalarda duruyor, o da tanınır.
const kapanisKalibi = () => /7 gün ücretsiz, kart yok\.\s*E-postanızı yazın, hesabınız açılsın[.!]?|[^\n.!?]*denemenizi hemen açalım, kart gerekmiyor[.!]?/i;

export function kapanisVarMi(metin: string | null | undefined): boolean {
    return kapanisKalibi().test(String(metin ?? ''));
}

/** Botun bir önceki mesajı kapanışla bittiyse bu cevaptan kapanışı çıkarır. */
export function kapanisTekrariniAt(cevap: string, oncekiBotMesaji: string | null | undefined): string {
    if (!kapanisVarMi(oncekiBotMesaji) || !kapanisVarMi(cevap)) return cevap;
    const temiz = cevap.replace(kapanisKalibi(), '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return temiz || cevap;
}

/** "Ayse@Ornek.com " → "ayse@ornek.com"; e-posta değilse null. */
export function epostaTemizle(v: unknown): string | null {
    const t = String(v ?? '').trim().toLowerCase().replace(/^mailto:/, '');
    return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(t) && t.length <= 120 ? t : null;
}

/**
 * Kartsız deneme isteyen adayın e-postası geldi: Furkan'a sıcak aday
 * bildirimi (salon adı, telefon, e-posta). Salon adı sonradan gelirse
 * `guncelleme` ile bir kez daha gider.
 */
export function denemeBildirimi(a: Aday, guncelleme = false, not?: string): Bildirim {
    return {
        title: `${guncelleme ? 'Deneme · salon adı geldi' : 'Sıcak aday · e-posta geldi'}: ${gorunenAd(a)}`,
        message: [
            `🏠 ${a.salon_adi && String(a.salon_adi).trim() ? String(a.salon_adi).trim() : 'Salon adı henüz yok'}`,
            `📞 ${telefonSatiri(a)}`,
            `✉️ ${a.eposta ?? '-'}`,
            a.kaynak ? `📣 Kaynak: ${a.kaynak}` : null,
            not ?? '👉 Hesabı açıp giriş bilgilerini WhatsApp\'tan gönderin (kişiye "kısa süre içinde" dendi; saat verilmedi).',
        ].filter(Boolean).join('\n'),
        click: sohbetLinki(a),
        priority: 5,
        tags: ['fire'],
    };
}

// ── Sorulan sorular (karar 2026-12-07) ──────────────────────────────────────
// Bir konuşmada aynı soru iki kez sorulmaz. Botun gönderdiği her mesajdaki
// soru cümlelerinin konusu satis_adaylari.sorulanlar'a yazılır; modele "bir
// daha sorma" diye verilir ve kod da tekrar eden soru cümlesini atar.

const SORU_KALIPLARI: [string, RegExp][] = [
    ['salon_adi', /salon(?:unuz)?(?:un)? ad[ıi]|salonunuzun ismi|salonun ismi/],
    ['sehir', /semt|ilçe|hangi şehir|hangi bölge|neredesiniz|salonunuz nerede/],
    ['ekip', /kaç kişi/],
    ['sektor', /hangi hizmet|hizmetler var|hangi alanda|ne iş yap/],
    ['kullandigi', /nasıl tutuyorsunuz|nerede tutuyorsunuz|defter, telefon|hangi program|hatırlatmaları kim/],
    ['hatirlatma', /hatırlatmaları kim|hatırlatmayı şu an|tek tek mi ar[ıi]yorsunuz/],
    ['dert', /ne yoruyor|en büyük dert|en çok zorlan|en çok ne/],
    ['salon_sahibi', /sahibi (?:ya da yöneticisi )?siz misiniz|yöneticisi siz misiniz|kendi salonunuz için mi/],
    ['eposta', /e-?posta/],
    ['gorusme', /hangi saat|hangi gün/],
    ['numara', /hangi numara/],
    ['bilgisayar', /bilgisayar[ıi]n[ıi]z var m[ıi]/],
    ['android_haber', /haber verelim mi/],
];

/** Kod tekrarını atmaz: onaylı metinlerin parçası (deneme e-postası) ya da gerektiğinde yeniden sorulur. */
const SORU_KORUNAN = new Set(['eposta', 'gorusme', 'numara']);

export const SORU_ADI: Record<string, string> = {
    salon_adi: 'salon adı', sehir: 'semt', ekip: 'kişi sayısı', sektor: 'hizmetler',
    kullandigi: 'randevuyu nasıl tuttuğu', hatirlatma: 'hatırlatmayı nasıl yaptığı', dert: 'en büyük dert', salon_sahibi: 'salon sahibi mi',
    eposta: 'e-posta', gorusme: 'görüşme saati', numara: 'aranacak numara',
    bilgisayar: 'salonda bilgisayar var mı', android_haber: 'Android hazır olunca haber verelim mi',
};

/** Metindeki soru cümleleri ("…?") */
function soruCumleleri(metin: string): string[] {
    return (String(metin ?? '').match(/[^.!?\n]*\?/g) ?? []).map((x) => x.trim()).filter(Boolean);
}

function cumleKonulari(cumle: string): string[] {
    const t = cumle.toLocaleLowerCase('tr-TR');
    return SORU_KALIPLARI.filter(([, re]) => re.test(t)).map(([k]) => k);
}

/** Bir mesajda sorulan soruların konuları. */
export function soruKonulari(metin: string): string[] {
    return [...new Set(soruCumleleri(metin).flatMap(cumleKonulari))];
}

/** Konuşma geçmişindeki bot mesajlarından + kayıttan sorulmuş konular. */
export function sorulanlariBirlestir(kayitli: string[] | null | undefined, botMesajlari: string[]): string[] {
    const s = new Set(kayitli ?? []);
    for (const m of botMesajlari) {
        for (const k of soruKonulari(m)) s.add(k);
        // Yeni kapanış soru değil ama e-posta ister (gelen adres kaydedilsin diye).
        if (/e-postanızı yazın/i.test(m)) s.add('eposta');
    }
    return [...s];
}

/**
 * Sorulmuş olsa da yeniden sorulabilecek konular (2026-12-25): fiyat soruldu ama
 * kişi sayısı belli değil; ya da "hangi alanda, kaç kişi" sorusunun yalnız yarısı
 * cevaplandı (eksik yarı bir kez daha sorulur).
 */
export function yenidenSorulabilir(a: Aday, gelen: string, botMesajlari: string[]): string[] {
    const bir = (k: string) => botMesajlari.filter((m) => soruKonulari(m).includes(k)).length < 2;
    if (!a.ekip && (fiyatSorusuMu(gelen) || (a.sektor && bir('ekip')))) return ['ekip'];
    return !a.sektor && a.ekip && bir('sektor') ? ['sektor'] : [];
}

/**
 * Daha önce sorulmuş konuyu yeniden soran cümleyi cevaptan atar. `soruYasak`
 * (e-posta ve salon adı alındı) ise bilgi toplayan her soru cümlesi atılır.
 * Geriye bir şey kalmazsa cevap olduğu gibi döner (sessiz kalmaktansa).
 */
export function soruTekrariniAt(cevap: string, sorulanlar: string[] | null | undefined, soruYasak = false, serbest: string[] = []): string {
    const sorulan = new Set(sorulanlar ?? []);
    let sonuc = String(cevap ?? '');
    for (const cumle of soruCumleleri(sonuc)) {
        const konular = cumleKonulari(cumle).filter((k) => !SORU_KORUNAN.has(k));
        if (!konular.length || konular.some((k) => serbest.includes(k))) continue;
        if (soruYasak || konular.some((k) => sorulan.has(k))) sonuc = sonuc.replace(cumle, '');
    }
    sonuc = sonuc.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return sonuc || cevap;
}

// ── Reklam kodları K1 / K2 (karar 2026-12-07) ───────────────────────────────
/** İlk cevabı "Reklam kodları" bölümünde tanımlı reklamlar (2026-12-10: V2, V1a, V1c eklendi). */
export const K_KODLARI = new Set(['K1', 'K2', 'K3A', 'K3B', 'K3C', 'K4', 'SITE', 'V2', 'V1a', 'V1c']);

/** Kodun kökü: "A1v2" → "A1", "K4-IG" → "K4" (sürüm ve yer eki atılır); "V2" kendisi kalır. */
export function kodKoku(kaynak: string | null | undefined): string {
    return String(kaynak ?? '').replace(/-[A-Z]{2,4}$/i, '').replace(/(.)v\d+$/i, '$1');
}

/** Reklamdan gelen ilk cevapta kodun kendisi yazılmaz (selam kimlikDuzelt'te başa konur). */
export function reklamKoduAt(cevap: string): string {
    const temiz = String(cevap ?? '')
        .replace(/\s*\(\s*(?:Kod\s*:?\s*)?(?:[KV]\s*\d\s*[a-z]?(?:-[a-z]{2,4})?|SITE)\s*\)/gi, '')
        .replace(/\b(?:K[124]|K3[ABC]?|V1[ac]|V2)\b(?:-[A-Z]{2,4}\b)?\s*(?:reklam[a-zçğıöşü]*\s*)?/g, '')
        .replace(/^\s*merhaba\s*[👋!,.]*\s*/iu, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    return temiz || cevap;
}

// ── E-posta gelince (karar 2026-12-07) ──────────────────────────────────────
/** E-posta yeni geldiyse cevapta hesap açılış saati ve App Store bağlantısı mutlaka olsun. */
export function epostaCevabiniTamamla(cevap: string): string {
    let c = String(cevap ?? '').trim();
    if (!/kısa süre içinde buradan gönderiyoruz/.test(c)) c = soruOncesineEkle(c, EPOSTA_CEVABI);
    if (!c.includes(APP_STORE_TR)) c = soruOncesineEkle(c, IPHONE_CEVABI);
    return c;
}

/** Paragrafı ekler; cevap bir soruyla bitiyorsa soru en sonda kalsın diye ondan önceye (2026-12-11 telefon testi). */
function soruOncesineEkle(c: string, ek: string): string {
    const p = c.split(/\n{2,}/).filter(Boolean);
    if (p.length > 1 && /\?\s*$/.test(p[p.length - 1])) return [...p.slice(0, -1), ek, p[p.length - 1]].join('\n\n');
    return `${c}\n\n${ek}`.trim();
}

/** Onaylı deneme metni gönderildi mi (kişi denemek istedi). */
export function denemeMetniMi(cevap: string): boolean {
    // 2026-12-11 yeni metin; eski metin de (geçmiş konuşmalar) tanınır.
    return /denemenizi hazırlıyoruz|Denemeniz kartsız, 7 gün boyunca ödeme bilgisi istemiyoruz/i.test(String(cevap ?? ''));
}

// ── Kimlik (karar 2026-12-08) ───────────────────────────────────────────────
// İlk cevap tanıtımla başlar: reklam kodu / Meta karşılaması varsa tam olarak
// "TimeFlow'un akıllı asistanıyım.", yoksa "Merhaba, TimeFlow'un akıllı
// asistanıyım." Tanıtım bir kez; eski kimlik cümleleri hiç gitmez.
export const KIMLIK = "TimeFlow'un akıllı asistanıyım.";
const MUSTERI_KALIBI = /burası salonlar için randevu programı/i;

const kimlikKalibi = () => /(?:merhaba\s*[,!.]?\s*(?:👋\s*)?)?(?:teşekkürler\s*[,!.]?\s*)?(?:ben\s+)?timeflow['’]un akıllı asistanıyım\s*[.,!]?[ \t]*/giu;
const eskiKimlikKalibi = () => /[ \t]*,?[ \t]*(?:luera['’]n[ıi]n dijital asistan[ıi]y[ıi]m|furkan bey adına yazıyorum)/giu;

/** Kişi "bot musun / gerçek kişi misin" diye mi soruyor (o zaman tanıtım tekrar edilebilir). */
export function kimlikSorusuMu(gelen: string): boolean {
    return /\b(bot|robot|yapay zek|gerçek (?:bir )?(?:kişi|insan)|insan m[ıi]s[ıi]n|kimsin|kiminle)/i.test(String(gelen ?? ''));
}

function duzle(c: string): string {
    return c.replace(/[ \t]+([,.!?])/g, '$1').replace(/([,.!?])[ \t]*[,.]+/g, '$1')
        .replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
        .replace(/^[\s,.!]+/, '').trim();
}

/**
 * İlk cevapsa tanıtımı başa sabitler (modelin yazdığı selam/tanıtım atılır);
 * değilse tanıtım tekrarını atar (kimlik sorulduysa dokunmaz). Eski kimlik
 * ("Luera'nın dijital asistanıyım", "Furkan Bey adına yazıyorum") her zaman atılır.
 */
export function kimlikDuzelt(cevap: string, o: { ilk: boolean; reklamdan: boolean; kimlikSoruldu?: boolean }): string {
    // Randevu almak isteyen müşteriye giden sabit metin: tanıtım eklenmez, aynen gider.
    if (MUSTERI_KALIBI.test(String(cevap ?? ''))) return MUSTERI_CEVABI;
    let c = String(cevap ?? '').replace(eskiKimlikKalibi(), '');
    if (o.ilk) {
        c = duzle(c.replace(kimlikKalibi(), '').replace(/^\s*merhaba\s*[,!.]?\s*(?:👋\s*)?/iu, ''));
        // 2026-12-11: reklamdan gelse de her ilk cevap "Merhaba, …" ile başlar.
        const giris = `Merhaba, ${KIMLIK}`;
        return c ? `${giris} ${c}` : giris;
    }
    if (!o.kimlikSoruldu) c = c.replace(kimlikKalibi(), '');
    c = duzle(c);
    return c || String(cevap ?? '');
}
