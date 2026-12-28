// Botun ağzı — müşteriye giden HER cümle burada.
//
// Neden tek dosya: mesajlar edge fonksiyonunun içine serpiştirilmişti ve
// canlıda tek bir konuşmada üslup dört kez değişti — "istersiniz" → "istersin"
// → "sana uygun" → "Onaylıyor musun" → "Seni bekliyoruz". Ayrıca sektör
// profili (sectorProfiles.ts → settings.comms) hiç okunmuyordu: diş kliniği
// "Dolgu" için 💆 ve 🌷 emojisi alıyordu.
//
// ÜÇ KURAL
//
// 1. HER ZAMAN "SİZ". Türkçede bir işletme müşterisine "siz" der; "sen" tanış
//    olmayanda, yaşlıda ve avukat/klinik gibi sektörlerde yanlış düşer. Sıcaklık
//    sen/sen'den değil kelime seçiminden gelir. Avukat profilinin persona'sı
//    zaten "asla senli benli konuşma" diyor — o kural artık tüm bota işliyor.
//
// 2. MESAJ BAŞINA EN FAZLA BİR EMOJİ, o da sektörün kendi emojisi. Detay
//    satırlarında emoji yerine *kalın* etiket kullanılır: 💼🗓️⏰ dizilimi
//    ikon taklidi yapıyordu ve şablon gibi duruyordu. 👋 🙏 👉 🎁 📍 de yok
//    (kullanıcı kararı, 2026-11-06): bazı mesajlarda üç emojiye çıkıyordu.
//
// 3. SEKTÖR SÖZCÜĞÜ yalnız cümle içinde: "yeni bir bakım için". Künyenin
//    etiketi her sektörde *Hizmet:* ("Bakım: Lazer epilasyon" uyumsuzdu) ve
//    müşterinin kaydına her yerde "randevu" denir, "kayıt" değil (2026-11-06).
//    Sözcüğe ek ELLE yapıştırılmaz: "${'{'}serviceWord}nız" → "bakımnız" yanlış
//    çıkıyordu.
//
// Saf modül: tests/wa-booking.test.mjs doğrudan import eder.

import { genitiveSuffix, timeLocative } from './tr.ts';

export interface Comms {
    persona: string;
    audience: string;
    /** "tedavi" | "işlem" | "seans" — hizmetin sektördeki adı. */
    serviceWord: string;
    /** İyelik hâli: "tedavinizi". Türkçe ek uyumu kural uydurmaya gelmez. */
    servicePhrase: string;
    emoji: string;
    recall?: { concept: string; afterDays: number };
    guardrail?: string;
}

export const NEUTRAL_COMMS: Comms = {
    persona: 'Randevulu hizmet veren bir işletmesin; samimi, nazik ve net ol.',
    audience: 'müşterimiz',
    serviceWord: 'randevu',
    servicePhrase: 'randevunuzu',
    emoji: '🗓️',
};

/** settings.comms ham JSON'undan güvenli profil. Yoksa nötr — bot susmaz. */
// deno-lint-ignore no-explicit-any
export function resolveComms(raw: any): Comms {
    if (!raw || typeof raw !== 'object' || !raw.persona) return NEUTRAL_COMMS;
    return {
        persona: String(raw.persona),
        audience: String(raw.audience ?? NEUTRAL_COMMS.audience),
        serviceWord: String(raw.serviceWord ?? NEUTRAL_COMMS.serviceWord),
        servicePhrase: String(raw.servicePhrase ?? NEUTRAL_COMMS.servicePhrase),
        emoji: String(raw.emoji ?? NEUTRAL_COMMS.emoji),
        recall: raw.recall?.concept
            ? { concept: String(raw.recall.concept), afterDays: Number(raw.recall.afterDays) || 90 }
            : undefined,
        guardrail: raw.guardrail ? String(raw.guardrail) : undefined,
    };
}

export interface Ctx {
    comms: Comms;
    businessName: string;
    /** Tanınan müşterinin ilk adı; yer tutucu ise null (bkz. identity.ts). */
    firstName?: string | null;
}

/** Saat listesi: satır başına dört tane. Tek uzun satır telefonda kayıyor. */
function timeGrid(times: string[]): string {
    const rows: string[] = [];
    for (let i = 0; i < times.length; i += 4) rows.push(times.slice(i, i + 4).join(' · '));
    return rows.join('\n');
}

/** Randevu künyesi — üç mesajda aynı biçim, emoji yerine kalın etiket. */
function detailBlock(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    return `*Hizmet:* ${o.service}\n*Tarih:* ${o.dateLabel}\n*Saat:* ${o.time}`;
}

/**
 * Hizmetin hazırlık notu (138): "Seanstan bir gün önce bölgeyi tıraş edin".
 * Onay ve 24 saat hatırlatmasının künyesinden sonra tek satır; boşsa hiçbir şey.
 * Satır sonları tek boşluğa iner: künye düzeni bozulmasın.
 */
function prepLine(prep?: string | null): string {
    const t = String(prep ?? '').replace(/\s+/g, ' ').trim();
    return t ? `\n\n*Hazırlık:* ${t}` : '';
}

// ── Karşılama ───────────────────────────────────────────────────────────────

export function greeting(c: Ctx, services: { name: string; duration: number }[]): string {
    const list = services.slice(0, 8)
        .map((s) => `• *${s.name}* · ${s.duration} dk`)
        .join('\n');
    const hello = c.firstName
        ? `Merhaba ${c.firstName}! ${c.comms.emoji}`
        : `Merhaba! ${c.comms.emoji}`;
    const gen = genitiveSuffix(c.businessName) ?? '';
    return `${hello}\nBen *${c.businessName}*${gen} dijital asistanıyım.\n\n`
        + `Hangi ${c.comms.serviceWord} için gelmek istersiniz?\n\n${list}\n\n`
        + `Hizmetin adını yazmanız yeterli, gerisini ben hallederim.`;
}

/**
 * Birden fazla hizmet aynı ölçüde uydu — tahmin etmek yerine soruyoruz.
 * "diş" hem "Diş teli" hem "Diş temizliği" olabilir; yanlış hizmetle randevu,
 * randevusuzluktan kötüdür.
 */
export function askWhichService(c: Ctx, candidates: { name: string; duration: number }[]): string {
    const list = candidates.map((s) => `• *${s.name}* · ${s.duration} dk`).join('\n');
    return `Bunlardan hangisini kastettiniz?\n\n${list}`;
}

export function askDay(c: Ctx, serviceName: string): string {
    return `*${serviceName}*, tabii. Hangi gün gelmek istersiniz?\n\n`
        + `"yarın", "cumartesi" ya da "20 Ağustos" diyebilirsiniz. `
        + `Müsait günleri görmek isterseniz *hangi günler* yazmanız yeterli.`;
}

/**
 * "Hangi günler müsaitsiniz?" — canlıda bot bu soruya aynı saat listesini
 * tekrar gönderdi. Gün sorusu ayrı bir istek ve ayrı bir cevabı olmalı.
 */
export function offerDays(c: Ctx, o: { serviceName: string; days: { iso: string; label: string }[] }): string {
    if (o.days.length === 0) {
        return `*${o.serviceName}* için önümüzdeki iki hafta dolu görünüyor. `
            + `Bizi arayabilirsiniz, size bir yer açalım.`;
    }
    const list = o.days.map((d) => `• ${d.label}`).join('\n');
    return `*${o.serviceName}* için en yakın müsait günler:\n\n${list}\n\n`
        + `Hangisini isterseniz yazın, o günün saatlerini göstereyim.`;
}

// ── Saat ────────────────────────────────────────────────────────────────────

export function offerTimes(c: Ctx, o: { dateLabel: string; serviceName: string; times: string[] }): string {
    return `${o.dateLabel} günü *${o.serviceName}* için şu saatlerde yerimiz var:\n\n`
        + `${timeGrid(o.times)}\n\nHangisi size uygun?`;
}

export function timeTaken(c: Ctx, o: { wanted: string; dateLabel: string; times: string[] }): string {
    if (o.times.length === 0) {
        return `${o.wanted} maalesef dolu ve ${o.dateLabel} için başka uygun saat kalmadı. `
            + `Başka bir gün deneyelim mi?`;
    }
    return `${o.wanted} maalesef dolu. ${o.dateLabel} için kalan saatler:\n\n${timeGrid(o.times)}\n\n`
        + `Hangisini ayarlayalım?`;
}

export function dayFull(c: Ctx, dateLabel: string): string {
    return `${dateLabel} maalesef dolu. Başka bir gün deneyelim mi? `
        + `*hangi günler* yazarsanız müsait günleri sıralayayım.`;
}

export function slotJustTaken(c: Ctx, times: string[]): string {
    if (times.length === 0) {
        return `O saat az önce doldu ve bugün için başka yer kalmadı. Başka bir gün deneyelim mi?`;
    }
    return `O saat az önce doldu. Kalan saatler:\n\n${timeGrid(times)}\n\nHangisini seçelim?`;
}

// ── Onay ────────────────────────────────────────────────────────────────────

export function summary(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    return `Son bir kontrol edelim:\n\n`
        + `${detailBlock(c, o)}\n\nOnaylıyor musunuz? *Evet* yazmanız yeterli.`;
}

export function confirmNudge(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    return `Onaylamak için *Evet*, vazgeçmek için *Hayır* yazabilirsiniz.\n\n`
        + `${o.service} · ${o.dateLabel} · ${o.time}`;
}

export function declined(c: Ctx, o: { dateLabel: string; times: string[] }): string {
    if (o.times.length === 0) return `Tamamdır. Başka bir gün bakmamı ister misiniz?`;
    return `Tamamdır. ${o.dateLabel} için başka bir saat ister misiniz?\n\n${timeGrid(o.times)}`;
}

// ── Sonuç ───────────────────────────────────────────────────────────────────

export function created(c: Ctx, o: {
    service: string; dateLabel: string; time: string;
    manageUrl?: string | null;
    /** Hizmetin hazırlık notu (138). */
    prep?: string | null;
    /** Otomatik onay kapalıysa randevu 'pending' — "hazır" demek yanıltıcı. */
    pending?: boolean;
}): string {
    const head = o.pending
        ? `Randevu talebinizi aldım. ${c.comms.emoji}`
        : `Randevunuz oluşturuldu. ${c.comms.emoji}`;
    const tail = o.pending
        ? `Ekibimiz onaylayınca size haber vereceğim.`
        : `Sizi bekliyoruz.`;
    const manage = o.manageUrl ? `\n\nİptal veya değişiklik için:\n${o.manageUrl}` : '';
    return `${head}\n\n${detailBlock(c, o)}${prepLine(o.prep)}\n\n${tail}${manage}`;
}

/**
 * Müşteri randevusunu YÖNETİM LİNKİNDEN iptal etti (booking-manage).
 *
 * Bu iki mesaj bota değil web akışına aitti ve kendi ağzıyla konuşuyordu
 * ("Randevunuz iptal edildi ❌", "🗓️⏰💼" dizilimi). Aynı müşteri aynı gün
 * hem bottan hem linkten mesaj alabiliyor; iki farklı ses tek işletmeden
 * geliyormuş gibi durmuyordu.
 */
export function cancelledByCustomer(c: Ctx, o: {
    service: string; dateLabel: string; time: string;
}): string {
    const who = c.firstName ? `${c.firstName}, randevunuzu` : 'Randevunuzu';
    return `${who} iptal ettim.\n\n${detailBlock(c, o)}\n\n`
        + `Yeni bir randevu için buraya yazmanız yeterli.`;
}

/**
 * İşletme randevuyu panelden iptal etti ("Müşteriye haber ver" işaretliyken).
 * Kimin istediği bilinmez (müşteri telefonla da istemiş olabilir), bu yüzden
 * gerekçe ya da özür yok; yalnız bilgi ve yeni randevu yolu.
 */
export function cancelledByBusiness(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    return `${helloLine(c)}\n*${c.businessName}* olarak randevunuzu iptal ettik.\n\n`
        + `${detailBlock(c, o)}\n\nYeni bir randevu için bu mesaja yazmanız yeterli.`;
}

/** Müşteri randevusunu linkten başka bir saate taşıdı. */
export function rescheduledByCustomer(c: Ctx, o: {
    service: string; dateLabel: string; time: string;
}): string {
    return `Randevunuzu taşıdım. ${c.comms.emoji}\n\n${detailBlock(c, o)}\n\nGörüşmek üzere.`;
}

/**
 * İşletme randevuyu aynı gün başka saate taşıdı (telefonun "taşındı"
 * sayfasındaki "WhatsApp'tan haber ver", 2026-11-10; metin kullanıcı onaylı).
 * İptaldeki gibi gerekçe yok; eski saat yeni saatin yanında, itiraz yolu tek
 * cümle — cevabı asistan karşılar.
 */
export function rescheduledByBusiness(c: Ctx, o: {
    service: string; dateLabel: string; time: string; oldTime: string;
}): string {
    return `${helloLine(c)}\n*${c.businessName}* olarak randevunuzun saatini değiştirdik.\n\n`
        + `${detailBlock(c, { ...o, time: `${o.time} _(önceki: ${o.oldTime})_` })}\n\n`
        + 'Uygun değilse bu mesaja yazmanız yeterli.';
}

export function conversationCancelled(c: Ctx): string {
    return `Tamamdır, iptal ettim. Yeni bir randevu için istediğiniz zaman yazabilirsiniz.`;
}

export function eligibilityBlocked(c: Ctx, reason: string | null): string {
    const why = reason ? ` (${reason})` : '';
    return `Bu ${c.comms.serviceWord} için randevuyu buradan oluşturamıyorum${why}.\n\n`
        + `Kayıtlarımızdaki bilgiler nedeniyle ekibimizin onayı gerekiyor. `
        + `Bize yazmanız ya da telefonla ulaşmanız yeterli, hemen ilgileneceğiz.`;
}

export function createFailed(c: Ctx): string {
    return `Şu anda randevu oluşturamadım. Kısa süre sonra tekrar deneyebilir `
        + `ya da bizi arayabilirsiniz.`;
}

// ── Bilgi cevapları (Dalga 2) ───────────────────────────────────────────────
//
// Bu bölümdeki HİÇBİR sayı model tarafından üretilmez. Tutar, tarih, saat ve
// kalan seans veritabanından okunup buraya parametre olarak geçilir; modelin
// tek işi konuyu adlandırmaktı (bkz. inquiry.ts).

export interface AppointmentLine {
    service: string;
    dateLabel: string;
    time: string;
    staffName?: string | null;
    /** Onay bekliyorsa müşteriye söylenir — "kesin" sanıp gelmesin. */
    pending?: boolean;
}

export function myAppointments(c: Ctx, rows: AppointmentLine[], manageUrl?: string | null): string {
    if (rows.length === 0) {
        return `Yaklaşan bir randevunuz görünmüyor. `
            + `Randevu almak isterseniz hemen ayarlayabilirim — hangi ${c.comms.serviceWord} için gelmek istersiniz?`;
    }
    const list = rows.map((r) => {
        const who = r.staffName ? ` · ${r.staffName}` : '';
        const flag = r.pending ? ' _(onay bekliyor)_' : '';
        return `• *${r.dateLabel}* ${r.time} — ${r.service}${who}${flag}`;
    }).join('\n');
    const head = rows.length === 1 ? `Yaklaşan randevunuz:` : `Yaklaşan randevularınız:`;
    const manage = manageUrl ? `\n\nDeğiştirmek ya da iptal etmek için:\n${manageUrl}` : '';
    return `${head}\n\n${list}${manage}`;
}

export interface PackageLine { title: string; done: number; total: number; reserved?: number }

export function myPackages(c: Ctx, rows: PackageLine[]): string {
    if (rows.length === 0) {
        return `Adınıza kayıtlı, devam eden bir paket göremedim. `
            + `Paketlerimizi merak ediyorsanız bize yazın, detaylıca anlatalım.`;
    }
    const list = rows.map((r) => {
        const left = Math.max(0, r.total - r.done);
        // Randevusu alınmış haklar da müşterinin; ayrıca söylenir ki "kaldı"
        // ile takvimdeki randevuları çelişmesin.
        const planned = r.reserved ? ` (${r.reserved} tanesi randevulu)` : '';
        return `• *${r.title}* — ${left} seans kaldı${planned} _(${r.done}/${r.total})_`;
    }).join('\n');
    return `Paket durumunuz:\n\n${list}\n\nSeans planlamak isterseniz yazmanız yeterli.`;
}

export function myBalance(c: Ctx, o: { balanceText: string; overpaidText?: string | null }): string {
    if (o.overpaidText) {
        return `Hesabınızda *${o.overpaidText}* alacağınız görünüyor. `
            + `Bir sonraki randevunuzda mahsup edeceğiz.`;
    }
    return `Güncel bakiyeniz: *${o.balanceText}*.\n\n`
        + `Ödeme ve detaylar için salonda size yardımcı oluruz.`;
}

export function noBalance(c: Ctx): string {
    return `Ödenmemiş bir bakiyeniz görünmüyor, hesabınız temiz. ${c.comms.emoji}`;
}

/**
 * Kişisel veri istenen bir soru ama yazan numara hiçbir müşteri kaydıyla
 * eşleşmiyor. Veri VERİLMEZ — "randevum ne zaman" diye soran herkese kayıt
 * okumak, numarayı bilen herkese başkasının bilgisini açmak olurdu.
 */
export function notRecognized(c: Ctx): string {
    return `Bu numarayı kayıtlarımızda bulamadım, o yüzden bilgilerinizi buradan paylaşamıyorum. `
        + `Bizi arayabilir ya da adınızı yazıp yeni bir ${c.comms.serviceWord} alabilirsiniz.`;
}

/**
 * Netleştirme sorusu — botun SORU SORDUĞU tek yer.
 *
 * Anlaşılmayan mesaja karşılamayı tekrar göndermek, müşteriye "bir daha dene"
 * demenin kibarcasıydı; canlıda müşteri ikinci denemede de aynı şeyi yazıp
 * vazgeçiyordu. Numaralı seçenek hem yazmayı kolaylaştırır hem de cevabı
 * kural katmanında kesin çözülür — modele hiç gidilmez.
 */
export function askClarify(c: Ctx, o: { question: string; options: readonly { label: string }[] }): string {
    const list = o.options.map((op, i) => `*${i + 1}.* ${op.label}`).join('\n');
    return `${o.question}\n\n${list}\n\n`
        + `Numarasını yazmanız yeterli; dilerseniz kendi cümlenizle de anlatabilirsiniz. ${c.comms.emoji}`;
}

export interface HoursLine { label: string; text: string }

export function hoursInfo(c: Ctx, o: { lines: HoursLine[]; phone?: string | null }): string {
    if (o.lines.length === 0) {
        return `Çalışma saatlerimiz henüz sistemde tanımlı değil. `
            + `${o.phone ? `Bize ${o.phone} numarasından ulaşabilirsiniz.` : 'Bize yazarsanız hemen bilgi verelim.'}`;
    }
    const list = o.lines.map((l) => `${l.label}: ${l.text}`).join('\n');
    return `*${c.businessName}* çalışma saatlerimiz:\n\n${list}\n\n`
        + `Randevu almak isterseniz hemen bakabilirim.`;
}

export interface PriceLine { name: string; priceText: string | null; duration: number }

export function priceInfo(c: Ctx, rows: PriceLine[]): string {
    const priced = rows.filter((r) => r.priceText);
    if (priced.length === 0) {
        return `Fiyatlarımız hizmetin kapsamına göre değişiyor, o yüzden buradan net bir rakam vermek doğru olmaz. `
            + `Bize yazarsanız ekibimiz size özel bilgi versin.`;
    }
    const list = priced.map((r) => `• *${r.name}* · ${r.priceText} _(${r.duration} dk)_`).join('\n');
    const note = priced.length < rows.length
        ? `\n\nListede olmayan ${c.comms.serviceWord}ler için bize yazmanız yeterli.`
        : '';
    return `Güncel fiyatlarımız:\n\n${list}${note}\n\n`
        + `Randevu oluşturmamı isterseniz ${c.comms.serviceWord} adını yazmanız yeterli.`;
}

export function locationInfo(c: Ctx, o: {
    address?: string | null; mapsUrl?: string | null; phone?: string | null;
}): string {
    if (!o.address && !o.mapsUrl) {
        return `Adres bilgimiz henüz sistemde tanımlı değil. `
            + `${o.phone ? `Bize ${o.phone} numarasından ulaşabilirsiniz.` : 'Bize yazarsanız tarif edelim.'}`;
    }
    const parts = [`*${c.businessName}*`];
    if (o.address) parts.push(o.address);
    if (o.mapsUrl) parts.push(`Yol tarifi:\n${o.mapsUrl}`);
    if (o.phone) parts.push(`Telefon: ${o.phone}`);
    return parts.join('\n\n');
}

/**
 * Müşteri insana bağlanmak istedi. Bot ISRAR ETMEZ ve konuşmayı bırakır —
 * "size nasıl yardımcı olabilirim" diye devam etmek, tam olarak istenmeyen şey.
 */
export function handoff(c: Ctx, phone?: string | null): string {
    const call = phone ? `\n\nDilerseniz ${phone} numarasından da ulaşabilirsiniz.` : '';
    return `Tabii, ekibimize haber verdim — en kısa sürede size dönecekler. ${c.comms.emoji}${call}`;
}

// ── İptal / erteleme (Dalga 3) ──────────────────────────────────────────────

/** Hangi randevunun iptal edileceği belirsiz — müşteri seçsin. */
export function whichAppointment(c: Ctx, rows: AppointmentLine[], verb: 'iptal' | 'ertele'): string {
    const list = rows.map((r, i) => `${i + 1}. *${r.dateLabel}* ${r.time} — ${r.service}`).join('\n');
    const what = verb === 'iptal' ? 'iptal etmek' : 'ertelemek';
    return `Birden fazla randevunuz var. Hangisini ${what} istersiniz?\n\n${list}\n\n`
        + `Numarasını yazmanız yeterli.`;
}

export function confirmCancel(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    return `Bu randevunuzu iptal edeyim mi?\n\n${detailBlock(c, o)}\n\n`
        + `Onaylıyorsanız *Evet* yazmanız yeterli.`;
}

export function cancelDone(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    const who = c.firstName ? `${c.firstName}, randevunuzu` : 'Randevunuzu';
    return `${who} iptal ettim.\n\n${detailBlock(c, o)}\n\n`
        + `Yeni bir ${c.comms.serviceWord} için istediğiniz zaman yazabilirsiniz.`;
}

export function cancelKept(c: Ctx): string {
    return `Tamamdır, randevunuz duruyor. Başka bir isteğiniz olursa yazmanız yeterli.`;
}

export function nothingToCancel(c: Ctx): string {
    return `Yaklaşan bir randevunuz görünmüyor, iptal edecek bir şey yok. `
        + `Yeni bir ${c.comms.serviceWord} almak isterseniz yardımcı olayım.`;
}

/** Erteleme başladı: hangi randevunun taşınacağı belli, yeni gün soruluyor. */
export function rescheduleStart(c: Ctx, o: { service: string; dateLabel: string; time: string }): string {
    return `Mevcut randevunuz:\n\n${detailBlock(c, o)}\n\n`
        + `Hangi güne taşıyalım? "yarın", "cumartesi" ya da "20 Ağustos" diyebilirsiniz.`;
}

export function rescheduleDone(c: Ctx, o: {
    service: string; dateLabel: string; time: string; fromLabel: string; fromTime: string;
}): string {
    return `Randevunuzu taşıdım. ${c.comms.emoji}\n\n`
        + `~${o.fromLabel} ${o.fromTime}~\n${detailBlock(c, o)}\n\nGörüşmek üzere.`;
}

export function tooLateToChange(c: Ctx, phone?: string | null): string {
    const call = phone ? ` ${phone} numarasından bize ulaşabilirsiniz.` : ' Bize yazmanız yeterli.';
    return `Bu randevuyu buradan değiştiremiyorum — saatine çok az kaldı ya da geçmişte kalmış.${call}`;
}

// ── 24 saat onay döngüsü (Dalga 3) ──────────────────────────────────────────

/** Müşteri hatırlatmaya "Evet" dedi. Tek satır — konuşmayı uzatmaz. */
export function reminderConfirmed(c: Ctx, o: { dateLabel: string; time: string }): string {
    return `Harika, sizi ${o.dateLabel} saat ${o.time}${timeLocative(o.time)} bekliyoruz. ${c.comms.emoji}`;
}

/** Müşteri "Hayır" dedi → randevu iptal edildi ve yeri serbest bırakıldı. */
export function reminderDeclined(c: Ctx): string {
    return `Randevunuzu iptal ettim. `
        + `Uygun olduğunuz bir gün yazın, yenisini ayarlayalım.`;
}

// ── Konuşma dışı ────────────────────────────────────────────────────────────

export function mediaUnsupported(c: Ctx): string {
    return `Sesli mesajları ve görselleri okuyamıyorum. Yazarsanız hemen yardımcı olurum.`;
}

export function optedOut(c: Ctx): string {
    return `Anlaşıldı, bundan sonra otomatik mesaj göndermeyeceğiz.\n\n`
        + `Tekrar almak isterseniz *BAŞLAT* yazmanız yeterli.`;
}

/**
 * Akış koruması devreye girdi. Botun SUSMASI yerine bu mesaj gider — canlıda
 * limit dolunca hiçbir şey dönmüyordu ve hem müşteri hem işletme "bot bozuldu"
 * sanıyordu. Saatte bir kez gönderilir, sonra gerçekten sessiz kalınır.
 */
export function cooldown(c: Ctx): string {
    return `Şu an çok fazla mesaj aldım, biraz yavaşlamam gerekiyor. ${c.comms.emoji}\n\n`
        + `Birazdan yazarsanız kaldığımız yerden devam ederiz. Acele bir durumsa `
        + `bizi arayabilirsiniz.`;
}

export function optedIn(c: Ctx): string {
    return `Tekrar hoş geldiniz! ${c.comms.emoji} Bilgilendirme mesajlarınız yeniden açık.`;
}

// ── Zamanlayıcı (131) ───────────────────────────────────────────────────────
//
// wa-scheduler ve cevap işleyicisi (scheduler/replies) bu metinleri gönderir.
// Görünüm konuşmadaki onay mesajlarıyla aynı: selam ayrı satırda, randevu
// etiketli satırlarla, en çok bir süs emojisi. Tarih ve saat etiketlerini
// çağıran hazırlar ("Yarın, 30 Ekim Cuma"); ekler tr.ts'ten.

function helloLine(c: Ctx): string {
    return c.firstName ? `Merhaba ${c.firstName} ${c.comms.emoji}` : `Merhaba ${c.comms.emoji}`;
}

function withMaps(text: string, mapsUrl?: string | null): string {
    return mapsUrl ? `${text}\n\n*Konum:* ${mapsUrl}` : text;
}

/**
 * 24 saat hatırlatması. "Gelebilecek misiniz?" yalnız asistan AÇIKKEN sorulur:
 * kapalıyken cevabı okuyan olmaz, soru sormanın en kötü hâli budur (085).
 */
export function reminder24h(c: Ctx, o: {
    service: string; dateLabel: string; time: string; mapsUrl?: string | null; askConfirm: boolean;
    /** Hizmetin hazırlık notu (138): bir gün önce en çok burada işe yarar. */
    prep?: string | null;
}): string {
    const ask = o.askConfirm ? `\n\nGelebilecek misiniz? *Evet* ya da *Hayır* yazmanız yeterli.` : '';
    return withMaps(
        `${helloLine(c)}\n*${c.businessName}* olarak randevunuzu hatırlatmak istedik.\n\n`
        + `${detailBlock(c, { service: o.service, dateLabel: o.dateLabel, time: o.time })}${prepLine(o.prep)}${ask}`,
        o.mapsUrl,
    );
}

export function reminder2h(c: Ctx, o: { service: string; time: string; mapsUrl?: string | null }): string {
    return withMaps(
        `${helloLine(c)}\nRandevunuza 2 saat kaldı.\n\n`
        + `*Hizmet:* ${o.service}\n*Saat:* ${o.time}\n\nGörüşmek üzere.`,
        o.mapsUrl,
    );
}

/** 24 saat hatırlatmasına 4 saatte cevap gelmedi: tek cümlelik, kibar dürtme. */
export function attendanceNudge(c: Ctx, o: { when: string }): string {
    const who = c.firstName ? `${c.firstName}, ` : '';
    return `Merhaba ${who}${o.when} randevunuz için gelebilecek misiniz? *Evet* ya da *Hayır* yazmanız yeterli.`;
}

/** Ziyaretten 30 dk sonra (21'den sonraysa ertesi sabah: "dünkü"). */
export function satisfactionAsk(c: Ctx, o: { sameDay: boolean }): string {
    const hello = c.firstName ? `Merhaba ${c.firstName} ${c.comms.emoji}` : `Merhaba ${c.comms.emoji}`;
    return `${hello}\n${o.sameDay ? 'Bugünkü' : 'Dünkü'} ziyaretiniz için teşekkür ederiz.\n\n`
        + 'Memnun kaldınız mı? 1 ile 5 arasında bir puan yazmanız yeterli (5 = çok memnun).';
}

export function feedbackHappy(c: Ctx, o: { reviewUrl: string | null }): string {
    const who = c.firstName ? ` ${c.firstName}` : '';
    return o.reviewUrl
        ? `Çok teşekkür ederiz${who}! ${c.comms.emoji}\n\nDeneyiminizi Google'da paylaşırsanız bize çok yardımcı olur:\n${o.reviewUrl}`
        : `Çok teşekkür ederiz${who}, sizi yeniden görmeyi dört gözle bekliyoruz. ${c.comms.emoji}`;
}

export function feedbackUnhappy(c: Ctx, o: { reviewUrl: string | null }): string {
    const who = c.firstName ? ` ${c.firstName}` : '';
    const link = o.reviewUrl
        ? `\n\nDilerseniz deneyiminizi Google'da da paylaşabilirsiniz:\n${o.reviewUrl}`
        : '';
    return `Geri bildiriminiz için teşekkürler${who}. Daha iyisini yapabilmek için ekibimiz sizinle iletişime geçecek.${link}`;
}

/** Bekleme listesine sırayla teklif: ilk "Evet" alır. */
export function slotOffer(c: Ctx, o: { service: string; dateLabel: string; time: string; minutes: number }): string {
    return `${helloLine(c)}\nBeklediğiniz randevu için yer açıldı:\n\n`
        + `${detailBlock(c, { service: o.service, dateLabel: o.dateLabel, time: o.time })}\n\n`
        + `İster misiniz? *Evet* yazarsanız sizin adınıza ayırıyorum. Teklif ${o.minutes} dakika geçerli.`;
}

export function slotTaken(): string {
    return 'Maalesef bu saat az önce doldu. Bekleme listesinde kalmaya devam ediyorsunuz; '
        + 'yeni bir yer açılınca haber vereceğim.';
}

export function slotDeclined(): string {
    return 'Anladım, teşekkürler. Bekleme listesinde kalmaya devam ediyorsunuz.';
}

export function slotOfferExpired(): string {
    return 'Bu teklifin süresi doldu. Bekleme listesinde kalmaya devam ediyorsunuz; '
        + 'yeni bir yer açılınca haber vereceğim.';
}

/**
 * Sıradaki randevu daveti (132): ödemeden 1,5 saat sonra, zamanlayıcıdan.
 * Teşekkür yok — memnuniyet sorusu bitişten 30 dk sonra zaten teşekkür etti;
 * iki mesajda iki kez teşekkür şablon kokar. İşletme adı da yok: hattın kendisi
 * işletme, adın "'daki/'deki" eki ise ada göre değişir.
 */
export function rebookInvite(c: Ctx, o: { service: string; note?: string | null; bookingUrl?: string | null }): string {
    const note = o.note?.trim() ? `\n\n*${o.note.trim()}*` : '';
    const link = o.bookingUrl ? `\n\n${o.bookingUrl}` : '';
    const how = o.bookingUrl ? 'Uygun gününüzü yazmanız ya da bağlantıdan seçmeniz yeterli.' : 'Uygun gününüzü yazmanız yeterli.';
    return `${helloLine(c)}\nBir sonraki *${o.service}* randevunuzu şimdiden ayırtmak ister misiniz?\n\n${how}${note}${link}`;
}

// ── Tek ses: panelden, web'den ve remind'dan giden duyurular ────────────────
//
// Kullanıcı kararı (2026-11-07): asistanın konuşması ile işletmenin kendiliğinden
// gönderdiği mesajlar aynı ağızdan çıkar. Eskiden bunların her biri kendi
// dosyasında ayrı yazılmıştı (panelde, public-booking'de, remind'da) ve remind
// metni her seferinde Gemini'ye baştan yazdırıyordu: aynı işletmeden bir gün
// "Merhaba Nisa 👋 … 🙏 👉", ertesi gün başka bir ses geliyordu.
//
// Panelin Ayarlar → WhatsApp önizlemesi de BU fonksiyonları çağırır
// (src/services/waTemplates.ts → @shared): önizleme gönderilenin ta kendisi.

export interface BookingItem {
    service: string;
    dateLabel: string;
    time: string;
    staff?: string | null;
    /** Hizmetin hazırlık notu (138). */
    prep?: string | null;
}

function bookingBlock(c: Ctx, it: BookingItem): string {
    const staff = it.staff?.trim() ? `\n*Uzman:* ${it.staff.trim()}` : '';
    return `${detailBlock(c, it)}${staff}${prepLine(it.prep)}`;
}

/**
 * Randevu onayı — panelden ya da online randevu sayfasından kayıt düşünce.
 * Birden çok hizmet tek mesajda gider. `pending`: otomatik onay kapalı, randevu
 * işletmenin onayını bekliyor.
 */
export function bookingConfirmation(c: Ctx, o: {
    items: BookingItem[];
    pending?: boolean;
    manageUrl?: string | null;
    mapsUrl?: string | null;
}): string {
    const many = o.items.length > 1;
    const head = o.pending
        ? `*${c.businessName}* olarak randevu ${many ? 'taleplerinizi' : 'talebinizi'} aldık.`
        : `*${c.businessName}* olarak ${many ? 'randevularınızı' : 'randevunuzu'} oluşturduk.`;
    const tail = o.pending
        ? 'Onaylanınca size haber vereceğiz.'
        : 'Sizi bekliyoruz. Değişiklik gerekirse bu mesaja yazmanız yeterli.';
    const manage = o.manageUrl ? `\n\nİptal veya değişiklik için:\n${o.manageUrl}` : '';
    return withMaps(
        `${helloLine(c)}\n${head}\n\n${o.items.map((it) => bookingBlock(c, it)).join('\n\n')}\n\n${tail}${manage}`,
        o.mapsUrl,
    );
}

/** Google değerlendirme daveti (zamanlayıcısız işletmede tahsilattan ~3 saat sonra). */
export function reviewInvite(c: Ctx, o: { reviewUrl: string }): string {
    return `${helloLine(c)}\nBugünkü ziyaretiniz için teşekkür ederiz.\n\n`
        + `Memnun kaldıysanız Google'da kısa bir değerlendirme bırakmanız bizim için çok değerli:\n${o.reviewUrl}`;
}

/** Dönüş hatırlatması: diş kontrolü, dip boyası… Kavram sektörden. */
export function recallInvite(c: Ctx): string {
    const concept = c.comms.recall?.concept ?? 'kontrol';
    return `${helloLine(c)}\n*${c.businessName}* olarak yazıyoruz: *${concept}* zamanınız geldi.\n\n`
        + 'Size uygun bir gün için bu mesaja yazmanız yeterli.';
}

/** "Sizi özledik": 60+ gündür gelmeyen müşteri. İndirim satırı ayrı eklenir. */
export function winback(c: Ctx): string {
    return `${helloLine(c)}\n*${c.businessName}* olarak sizi özledik, bir süredir görüşemedik.\n\n`
        + `Yeni bir ${c.comms.serviceWord} planlamak isterseniz bu mesaja yazmanız yeterli.`;
}

/**
 * Winback'e eklenen müşteriye özel indirim (071). `until` çağıranın hazırladığı
 * "20 Kasım" gibi bir tarih; süresiz kodda null.
 */
export function discountLine(o: { percent: number; code: string; until: string | null }): string {
    const until = o.until ? ` (${o.until} tarihine kadar)` : '';
    return `\n\n*Size özel %${o.percent} indirim*${until}\nKod: *${o.code}*\nRandevunuzda bu kodu söylemeniz yeterli.`;
}

/**
 * Bütün seansları biten paket. Satış dili yok: yalnız devam etmek isterse.
 * "Emeğinize sağlık" YOK: emeği veren işletme, müşteriye söylenmez (kullanıcı
 * düzeltmesi, 2026-11-07).
 */
export function renewalInvite(c: Ctx, o: { packageTitle: string }): string {
    return `${helloLine(c)}\n*${o.packageTitle}* paketinizdeki bütün seansları tamamladınız. Umarız sonuçtan memnunsunuzdur.\n\n`
        + 'Devam etmek isterseniz bu mesaja yazmanız yeterli; size uygun bir plan hazırlayalım.';
}

/** Sırasız bekleme: sıraya eklendi. `position` 1 = sıradaki. */
export function queueJoined(c: Ctx, o: { position: number; etaMin: number }): string {
    const pos = o.position <= 1
        ? 'Sıradaki sizsiniz, birazdan çağıracağız.'
        : `*Sıranız:* ${o.position}\n*Tahmini bekleme:* ~${o.etaMin} dk`;
    return `${helloLine(c)}\n*${c.businessName}* sırasına eklendiniz.\n\n${pos}\n\nSıranız gelince size haber vereceğiz.`;
}

/**
 * Uzman geride kaldı: henüz yola çıkmamış olabilecek sıradaki müşteriye haber.
 * `minutes` yoksa süre kestirilemiyordur; sayı uydurulmaz.
 */
export function runningLate(c: Ctx, o: { time: string; minutes?: number | null }): string {
    const much = o.minutes ? `yaklaşık *${o.minutes} dakika*` : 'biraz';
    return `${helloLine(c)}\n*${c.businessName}* olarak yazıyoruz: bugünkü *${o.time}* randevunuz ${much} gecikebilir.\n\n`
        + 'Beklettiğimiz için özür dileriz. Bu saat size uymazsa bu mesaja yazmanız yeterli.';
}

/** Sırasız bekleme: sıra geldi. */
export function queueReady(c: Ctx): string {
    return `${helloLine(c)}\nSıranız geldi, sizi bekliyoruz.`;
}

/**
 * Zamanlayıcısız işletmede iptalle boşalan yer: bekleme listesindekilere
 * bağlantı (notify-waitlist). Zamanlayıcı açıksa yer sırayla teklif edilir
 * (slotOffer) ve bu mesaj gitmez.
 */
export function waitlistOpening(c: Ctx, o: { bookingUrl: string }): string {
    return `${helloLine(c)}\n*${c.businessName}* olarak yazıyoruz: beklediğiniz randevu için yer açıldı.\n\n`
        + `Size uygun saati buradan seçebilirsiniz:\n${o.bookingUrl}\n\nYer sınırlı, ilk seçen alır.`;
}
