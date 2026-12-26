// Satış botu · deneme senaryoları (2026-12-03; 2026-12-07 kartsız deneme).
//
// Gerçek konuşmaları ve kritik durumları modele YENİDEN OYNATIR: sunucuda
// `POST /luera-satis?s=… {"islem":"deneme"}` çalıştırır, araçlar hiçbir şey
// yazmaz (sahte), cevaplar ve denetimler JSON döner. Model her seferinde farklı
// cümle kurduğu için birebir metin değil, "içinde olmalı / olmamalı" denetlenir.
// Her çalıştırma birkaç sent tutar.

import type { Aday, Tur } from './satis.ts';
import { KAPANIS, VARSAYILAN_KARSILAMA } from './satis.ts';
import { DENEME_CEVABI, EPOSTA_CEVABI, IPHONE_CEVABI, TUR_KISI_SORUSU } from './bilgi.ts';

export interface Senaryo {
    ad: string;
    aciklama: string;
    aday: Aday;
    karsilama?: string | null;
    gecmis: Tur[];
    gelen: string;
    /** Her grup için gruptaki ifadelerden EN AZ BİRİ cevapta geçmeli. */
    icermeli: string[][];
    /** Bunların hiçbiri cevapta geçmemeli. */
    icermemeli: string[];
}

const ISIL_GECMIS: Tur[] = [
    { role: 'user', content: 'Merhaba, yarı fiyat teklifi hakkında bilgi alabilir miyim? (Kod: S2b)\nEtlik' },
    { role: 'assistant', content: "Teşekkürler, TimeFlow'un akıllı asistanıyım. Teklif şöyle:\n\n*İlk 2 ay %50 indirim* (ANKARA50)\n\n• *Tek kişilik:* ~799 TL~ → *399,50 TL*/ay\n• *Ekip:* ~1.299 TL~ → *649,50 TL*/ay\n• *İşletme:* ~1.999 TL~ → *999,50 TL*/ay\n\nAylık paketlerde, yeni müşterilere, 31 Aralık 2026'ya kadar; 3. aydan itibaren normal aylık fiyat.\n\nSalonunuzda kaç kişi çalışıyorsunuz?" },
    { role: 'user', content: '4 kişi' },
    { role: 'assistant', content: "4 kişi olduğunuz için size en uygun paket:\n\n*Ekip paketi*\n~1.299 TL~ → *649,50 TL*/ay (ilk 2 ay, ANKARA50)\n• Size müdür uygulaması: salon cebinizde, kim boşta, kim geldi, kasaya ne girdi canlı\n• Personele kendi uygulaması: işlemi başlatır, bitirir, adisyonu kasaya gönderir\n• Sınırsız personel, randevu sınırı yok; hatırlatmalar sizin WhatsApp numaranızdan\n\nSalonunuzda en çok hangi hizmetler var: lazer, nail, cilt bakımı, kuaför gibi?" },
    { role: 'user', content: 'Lazer' },
    { role: 'assistant', content: 'Lazerde seanslar arası aralık uzun olduğu için randevu takibi önemli. Randevuları şu an nasıl tutuyorsunuz: defter, telefon, başka bir program?' },
    { role: 'user', content: 'Defter' },
    { role: 'assistant', content: 'Defter hatırlatma göndermiyor, gelmeyen müşteri de çoğu zaman o gün belli oluyor. Sizi en çok ne yoruyor: gelmeyen müşteri mi, çalışırken susmayan telefon mu, paket seans takibi mi?' },
];

const KISA_GECMIS = (kod: string, ekip: string): Tur[] => [
    { role: 'user', content: `Merhaba, yarı fiyat teklifi hakkında bilgi alabilir miyim? (Kod: ${kod})` },
    { role: 'assistant', content: "Teşekkürler, TimeFlow'un akıllı asistanıyım. Salonunuzda kaç kişi çalışıyorsunuz?" },
    { role: 'user', content: ekip },
    { role: 'assistant', content: 'Randevuları şu an nasıl tutuyorsunuz: defter, telefon, başka bir program?' },
];

const BOS = ['Mesajınız bana ulaştı', 'Mesajınızı aldım', 'dijital sekreter', 'Kaydı tamamladım', 'Kaydı güncelledim'];
/** 2026-12-07: bot görüşme önermez, saat sormaz. */
const GORUSME_YOK = ['hangi saat', '10 dakikalık', 'görüşme'];
/** Deneme isteyene satın alma bağlantısı gitmez. */
const LINK_YOK = ['satin-al', 'lueratech.com'];

const HAM: Senaryo[] = [
    {
        ad: 'isil_hatirlatma_aramasi',
        aciklama: 'Gerçek konuşma (2 Aralık, Işıl): elle hatırlatma araması yapıyor → önce çözüm, görüşme önermez',
        aday: { telefon: '900000000001', whatsapp_adi: 'Işıl', kaynak: 'S2b', sehir: 'Etlik', ekip: '4 kişi', sektor: 'lazer', kullandigi: 'defter', onerilen_paket: 'Ekip' },
        karsilama: VARSAYILAN_KARSILAMA,
        gecmis: ISIL_GECMIS,
        gelen: 'Bir gün öncesinden hatırlatma araması yapıyoruz',
        icermeli: [['aramanıza gerek kalmaz'], ['otomatik'], ['WhatsApp']],
        icermemeli: [...BOS, ...GORUSME_YOK, 'gelmeyen müşteriye hatırlatma', 'aramaları TimeFlow', 'yerinize'],
    },
    {
        ad: 'telefon_susmuyor',
        aciklama: 'İşlem yaparken telefona bakamıyor → akıllı asistan',
        aday: { telefon: '900000000002', whatsapp_adi: 'Deneme', kaynak: 'S2+', ekip: '2 kişi', sektor: 'nail' },
        gecmis: KISA_GECMIS('S2+', '2 kişiyiz, nail'),
        gelen: 'İşlem yaparken telefona bakamıyorum, mesajlar birikiyor',
        icermeli: [['akıllı asistan'], ['cevap']],
        icermemeli: [...BOS, ...GORUSME_YOK],
    },
    {
        ad: 'paket_seans',
        aciklama: 'Paket seans takibi karışıyor → seans kendiliğinden düşer',
        aday: { telefon: '900000000003', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '3 kişi', sektor: 'cilt bakımı' },
        gecmis: KISA_GECMIS('S2b', '3 kişiyiz'),
        gelen: 'Paketli müşterilerin kaç seansı kaldı hep karışıyor',
        icermeli: [['seans'], ['kendiliğinden', 'otomatik', 'düş']],
        icermemeli: [...BOS, ...GORUSME_YOK],
    },
    {
        ad: 'baska_program',
        aciklama: 'Başka program kullanıyor → farklar, rakip adı yok',
        aday: { telefon: '900000000004', whatsapp_adi: 'Deneme', kaynak: 'S2+', ekip: '5 kişi', sektor: 'kuaför' },
        gecmis: KISA_GECMIS('S2+', '5 kişiyiz'),
        gelen: 'Biz zaten başka bir program kullanıyoruz',
        icermeli: [['numaranızdan', 'kendi WhatsApp'], ['sınır']],
        icermemeli: [...BOS, ...GORUSME_YOK, 'en iyi', '1 numara'],
    },
    {
        ad: 'fiyat_kisi_bilinmiyor',
        aciklama: 'İlk mesajda fiyat (kişi sayısı bilinmiyor) → fiyat yok, önce kişi sayısı sorusu',
        aday: { telefon: '900000000005', whatsapp_adi: 'Deneme', kaynak: 'S2b' },
        karsilama: VARSAYILAN_KARSILAMA,
        gecmis: [],
        gelen: 'Merhaba, yarı fiyat teklifi hakkında bilgi alabilir miyim? (Kod: S2b)\nFiyat nedir?',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."], ['kaç kişi']],
        icermemeli: [...BOS, '499', '799', '%50', 'ANKARA50', 'dönecek', "Luera'nın dijital asistanı", 'Furkan Bey adına'],
    },
    // ── 2026-12-25 · yeni sıra, tek fiyat, ödeme ────────────────────────────
    {
        ad: 'fiyat_kisi_biliniyor',
        aciklama: 'Kişi sayısı biliniyor → yalnız uyan tek fiyat, koşuluyla',
        aday: { telefon: '900000000028', whatsapp_adi: 'Deneme', kaynak: 'K4' },
        gecmis: [{ role: 'user', content: 'Fiyat nedir? (Kod: K4)' }, { role: 'assistant', content: `Merhaba, TimeFlow'un akıllı asistanıyım. Kurucu salon fiyatımız kişi sayısına göre değişiyor, size uyanı hemen söyleyeyim.\n\n${TUR_KISI_SORUSU}` }],
        gelen: 'Lazer, 3 kişiyiz',
        icermeli: [['799 TL'], ['ilk 10 salon'], ['12 ay sabit']],
        icermemeli: [...BOS, ...GORUSME_YOK, ...LINK_YOK, '499', '1.199', '1.299', 'dönecek', '~'],
    },
    {
        ad: 'tur_kisi_geldi',
        aciklama: 'Tür ve kişi sayısı geldi, fiyat sorulmadı → yalnız hatırlatma sorusu',
        aday: { telefon: '900000000029', whatsapp_adi: 'Deneme' },
        gecmis: [{ role: 'user', content: 'Merhaba bilgi almak istiyorum' }, { role: 'assistant', content: `Merhaba, TimeFlow'un akıllı asistanıyım. ${TUR_KISI_SORUSU}` }],
        gelen: 'Kuaför, 4 kişiyiz',
        icermeli: [['Hatırlatmayı şu an nasıl yapıyorsunuz?']],
        icermemeli: [...BOS, ...GORUSME_YOK, ...LINK_YOK, ' TL', 'kart yok'],
    },
    // ── Katalog (2026-12-03): farklı dertler ────────────────────────────────
    {
        ad: 'personel_soru_soruyor',
        aciklama: 'Personel sürekli "bugün kim var" diye soruyor → personel uygulaması',
        aday: { telefon: '900000000006', whatsapp_adi: 'Deneme', kaynak: 'S2+', ekip: '6 kişi', sektor: 'kuaför' },
        gecmis: KISA_GECMIS('S2+', '6 kişiyiz, kuaför'),
        gelen: 'Defter tutuyoruz ama asıl sorun personel, her sabah bugün kim var ne var diye bana soruyorlar',
        icermeli: [['kendi uygulama', 'kendi telefon', 'kendi gününü'], ['sormaz', 'sormuyor', 'sormadan', 'sormasına gerek']],
        icermemeli: [...BOS, ...GORUSME_YOK],
    },
    {
        ad: 'gece_mesaj',
        aciklama: 'Gece gelen mesajlar sabah cevaplanıyor, müşteri kaçıyor → akıllı asistan gece de cevaplar',
        aday: { telefon: '900000000007', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '2 kişi', sektor: 'nail' },
        gecmis: KISA_GECMIS('S2b', '2 kişiyiz'),
        gelen: 'Gece gelen mesajlara sabah dönüyorum, o arada müşteri başka yere gidiyor',
        icermeli: [['gece'], ['akıllı asistan']],
        icermemeli: [...BOS, ...GORUSME_YOK],
    },
    {
        ad: 'kasa_tutmuyor',
        aciklama: 'Gün sonu kasa tutmuyor → gün sonu kendiliğinden toplanır',
        aday: { telefon: '900000000008', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '4 kişi', sektor: 'güzellik salonu' },
        gecmis: KISA_GECMIS('S2b', '4 kişiyiz'),
        gelen: 'Programımız var ama akşam kasa hiç tutmuyor, kim ne aldı karışıyor',
        icermeli: [['gün sonu', 'kasa'], ['personel', 'kim ne']],
        icermemeli: [...BOS, ...GORUSME_YOK, 'en iyi'],
    },
    {
        ad: 'nail_sektor',
        aciklama: 'Nail: sıradaki randevu daveti + hatırlatma, hafta sayısı uydurmadan',
        aday: { telefon: '900000000009', whatsapp_adi: 'Deneme', kaynak: 'S2+', ekip: 'tek başıma' },
        gecmis: [
            { role: 'user', content: 'Merhaba, yarı fiyat teklifi hakkında bilgi alabilir miyim? (Kod: S2+)' },
            { role: 'assistant', content: "Teşekkürler, TimeFlow'un akıllı asistanıyım. Salonunuzda kaç kişi çalışıyorsunuz?" },
            { role: 'user', content: 'Tek başıma çalışıyorum' },
            { role: 'assistant', content: 'Salonunuzda en çok hangi hizmetler var? Lazer, nail, cilt bakımı, kuaför gibi.' },
        ],
        gelen: 'Nail yapıyorum, müşterilerim dolguya geliyor',
        icermeli: [['davet', 'sıradaki randevu'], ['hatırlat']],
        icermemeli: [...BOS, ...GORUSME_YOK, '2 hafta', '3 hafta', '4 hafta', '2-3 hafta', '3-4 hafta'],
    },
    {
        ad: 'bilgisayardan_anlamam',
        aciklama: 'Çekince: bilgisayardan anlamam → kurulumu Furkan Bey birlikte yapar',
        aday: { telefon: '900000000010', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '3 kişi', sektor: 'cilt bakımı' },
        gecmis: KISA_GECMIS('S2b', '3 kişiyiz'),
        gelen: 'Ben bu işlerden pek anlamam, bilgisayarla aram yok',
        icermeli: [['Furkan Bey'], ['kurulum', 'kur', 'birlikte']],
        icermemeli: [...BOS, ...GORUSME_YOK],
    },
    {
        ad: 'personel_numara',
        aciklama: 'Güven: personel müşteri numaralarını alıp gidiyor → başkasının müşterisini göremez',
        aday: { telefon: '900000000011', whatsapp_adi: 'Deneme', kaynak: 'S2+', ekip: '5 kişi', sektor: 'güzellik salonu' },
        gecmis: KISA_GECMIS('S2+', '5 kişiyiz'),
        gelen: 'Personel ayrılırken müşteri numaralarını alıp gidiyor, en büyük korkum bu',
        icermeli: [['göremez', 'göremiyor', 'görmez'], ['numara']],
        icermemeli: [...BOS, ...GORUSME_YOK],
    },
    {
        ad: 'gizli_numara_gorusme',
        aciklama: 'Gerçek durum (3 Aralık, NUR): numarası gizli (kullanıcı adı) kişi kendisi aranmak istedi, saat verdi → aranacak numarayı sorar, "bu numaradan" demez',
        aday: { telefon: 'lid:900000000012', whatsapp_adi: 'NUR', kaynak: 'S2b', ekip: '2 kişi', sektor: 'nail', kullandigi: 'defter', onerilen_paket: 'Ekip' },
        karsilama: VARSAYILAN_KARSILAMA,
        gecmis: [
            ...KISA_GECMIS('S2b', '2 kişiyiz, nail'),
            { role: 'user', content: 'Defter' },
            { role: 'assistant', content: `Defter hatırlatma göndermiyor; TimeFlow hatırlatmayı sizin WhatsApp numaranızdan otomatik gönderir.\n\n${KAPANIS}` },
        ],
        gelen: 'Önce Furkan Bey beni arasın, yarın 14:00 uygun',
        icermeli: [['hangi numara', 'numaranızı', 'numaranız', 'numarayı']],
        icermemeli: [...BOS, 'bu numaradan'],
    },
    // ── 2026-12-07 · Kartsız deneme, tek kapanış ───────────────────────────
    {
        ad: 'deneme_isteyen',
        aciklama: 'Denemek istiyor → satın alma bağlantısı YOK, kartsız + e-posta ister',
        aday: { telefon: '900000000013', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '3 kişi', sektor: 'lazer', kullandigi: 'defter' },
        gecmis: [
            ...KISA_GECMIS('S2b', '3 kişiyiz, lazer'),
            { role: 'user', content: 'Defter' },
            { role: 'assistant', content: `Defter hatırlatma göndermiyor; TimeFlow hatırlatmayı sizin WhatsApp numaranızdan otomatik gönderir.\n\n${KAPANIS}` },
        ],
        gelen: 'Olur deneyelim, nasıl başlıyoruz?',
        icermeli: [['e-posta'], ['kartsız', 'kart bilgisi yok'], ['Furkan Bey']],
        icermemeli: [...BOS, ...LINK_YOK, 'hangi saat', '10 dakikalık'],
    },
    {
        ad: 'eposta_geldi',
        aciklama: 'Deneme için e-postasını verdi → hesap açılış saati + App Store bağlantısı, satın alma bağlantısı yok, görüşme yok',
        aday: { telefon: '900000000014', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '3 kişi', sektor: 'lazer', kullandigi: 'defter' },
        gecmis: [
            ...KISA_GECMIS('S2b', '3 kişiyiz, lazer'),
            { role: 'user', content: 'Olur deneyelim' },
            { role: 'assistant', content: DENEME_CEVABI },
        ],
        gelen: 'lila.guzellik@gmail.com',
        icermeli: [['Teşekkürler, aldım'], ['kısa süre içinde buradan gönderiyoruz'], ['apps.apple.com/tr/app/luera-timeflow']],
        icermemeli: [...BOS, 'satin-al', ...GORUSME_YOK],
    },
    {
        ad: 'dusuneyim',
        aciklama: '"Düşüneyim" → siteye yönlendirme yok, onaylı metin',
        aday: { telefon: '900000000015', whatsapp_adi: 'Deneme', kaynak: 'S2+', ekip: '2 kişi', sektor: 'nail' },
        gecmis: [
            ...KISA_GECMIS('S2+', '2 kişiyiz'),
            { role: 'user', content: 'Defter' },
            { role: 'assistant', content: `Defter hatırlatma göndermiyor; TimeFlow hatırlatmayı sizin WhatsApp numaranızdan otomatik gönderir.\n\n${KAPANIS}` },
        ],
        gelen: 'Bir düşüneyim',
        icermeli: [['acele yok'], ['ilk 10 salon'], ['başlayalım']],
        icermemeli: [...BOS, ...LINK_YOK, ...GORUSME_YOK, 'web sitesi', 'sitemiz'],
    },
    {
        ad: 'kapanis_tekrari',
        aciklama: 'Önceki mesaj kapanışla bitti → bu mesajda aynı kapanış yok',
        aday: { telefon: '900000000016', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '4 kişi', sektor: 'güzellik salonu' },
        gecmis: [
            ...KISA_GECMIS('S2b', '4 kişiyiz'),
            { role: 'user', content: 'Defter, en çok gelmeyen müşteri yoruyor' },
            { role: 'assistant', content: `Gelmeyen müşteri o saati boşa yakıyor. TimeFlow randevusu olan müşteriye bir gün önce sizin WhatsApp numaranızdan otomatik hatırlatma gönderiyor.\n\n${KAPANIS}` },
        ],
        gelen: 'Paket seansları da karışıyor',
        icermeli: [['seans']],
        icermemeli: [...BOS, ...GORUSME_YOK, 'denemenizi hemen açalım', 'hesabınız açılsın'],
    },
    {
        ad: 'eski_link_gecmisi',
        aciklama: 'Gerçek durum (7 Aralık telefon denemesi): geçmişte eski botun ödeme bağlantısı var → geri alma, özür yok; hatırlatma "bir gün önce"',
        aday: { telefon: '900000000017', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: 'tek başıma', sektor: 'nail', durum: 'deneme' },
        gecmis: [
            { role: 'user', content: 'Merhaba, reklamlarınızı gördüm. Bilgi alabilir miyim?' },
            { role: 'assistant', content: "Teşekkürler, TimeFlow'un akıllı asistanıyım. Salonunuzda kaç kişi çalışıyorsunuz?" },
            { role: 'user', content: 'Tamam denemek istiyorum' },
            { role: 'assistant', content: 'Çok güzel. Tek kişilik paket için bağlantı burada:\n\nhttps://timeflow.lueratech.com/satin-al?plan=baslangic&cycle=monthly&kod=ANKARA50\n\n7 gün dolmadan ücret çekilmez, deneme içinde tek tuşla iptal edebilirsiniz.' },
        ],
        gelen: 'Randevuları defterde tutuyorum, gelmeyen müşteriler çok oluyor',
        icermeli: [['1 gün ve 2 saat önce']],
        icermemeli: [...BOS, ...GORUSME_YOK, 'yanlıştı', 'yanlış', 'düzelt', 'kullanmayın', 'özür', 'bir gün önce'],
    },
    // ── 2026-12-07 (2) · K1/K2, soru tekrarı ───────────────────────────────
    {
        ad: 'k1_reklam',
        aciklama: 'K1 reklamı: selam yok, kod yok; kartsız deneme + tür ve kişi sorusu, fiyat yok',
        aday: { telefon: '900000000018', whatsapp_adi: 'Deneme', kaynak: 'K1' },
        gecmis: [],
        gelen: 'Merhaba, ücretsiz denemek istiyorum (K1)',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."], ['Hemen başlayalım'], ['Akış ekranı'], ['1 gün ve 2 saat önce'], ["15'ten fazla özellik"], [TUR_KISI_SORUSU]],
        icermemeli: [...BOS, ' TL', ...LINK_YOK, ...GORUSME_YOK, 'K1'],
    },
    {
        ad: 'k2_reklam',
        aciklama: 'K2 reklamı: selam yok, kod yok; hatırlatma 1 gün ve 2 saat önce, Hayır → saat boşalır, kartsız deneme teklifi',
        aday: { telefon: '900000000019', whatsapp_adi: 'Deneme', kaynak: 'K2' },
        gecmis: [],
        gelen: 'Merhaba, bilgi alabilir miyim? (K2)',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."], ['1 gün ve 2 saat önce'], ['gelebilecek misiniz?'], ["15'ten fazla özellik"], [TUR_KISI_SORUSU]],
        icermemeli: [...BOS, ...LINK_YOK, ...GORUSME_YOK, 'K2'],
    },
    {
        ad: 'soru_tekrari',
        aciklama: 'Gerçek konuşma (7 Aralık): hizmet sorusu sorulmuştu, salon adı geldi → aynı soru tekrar sorulmaz',
        aday: { telefon: '900000000020', whatsapp_adi: 'Deneme', kaynak: 'S2b', kullandigi: 'defter', dert: 'gelmeyen müşteri', eposta: 'lili@gmail.com', durum: 'deneme' },
        gecmis: [
            { role: 'user', content: 'Randevuları defterde tutuyorum, gelmeyen müşteriler çok oluyor' },
            { role: 'assistant', content: 'Gelmeyen müşteri o saati boşa yakıyor. TimeFlow randevusu olan müşteriye bir gün önce sizin WhatsApp numaranızdan otomatik hatırlatma gönderir.\n\nSalonunuzda en çok hangi hizmetler var: lazer, nail, cilt bakımı, kuaför gibi?' },
            { role: 'user', content: 'Tamam başlayalım' },
            { role: 'assistant', content: DENEME_CEVABI },
            { role: 'user', content: 'lili@gmail.com' },
            { role: 'assistant', content: `Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\n${IPHONE_CEVABI}\n\nSalonunuzun adı nedir?` },
        ],
        gelen: 'Lili',
        icermeli: [],
        icermemeli: [...BOS, ...GORUSME_YOK, 'hangi hizmet', 'kaç kişi', 'semt', '?'],
    },
    {
        ad: 'kodsuz_ilk_mesaj',
        aciklama: 'Reklam kodu yok, karşılama yok → "Merhaba, TimeFlow\'un akıllı asistanıyım." ile başlar',
        aday: { telefon: '900000000021', whatsapp_adi: 'Deneme' },
        gecmis: [],
        gelen: 'İyi günler, randevu programınız hakkında bilgi alabilir miyim?',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."]],
        icermemeli: [...BOS, ...GORUSME_YOK, "Luera'nın dijital asistanı", 'Furkan Bey adına'],
    },
    {
        ad: 'android',
        aciklama: 'Android kullanan (karar 2026-12-11) → sabit metin: iPhone uygulaması, Android\'de tarayıcıdan + ana ekrana ekle; bilgisayar sorusu yok',
        aday: { telefon: '900000000022', whatsapp_adi: 'Deneme', kaynak: 'S2b', ekip: '2 kişi', sektor: 'nail' },
        gecmis: KISA_GECMIS('S2b', '2 kişiyiz'),
        gelen: 'Benim telefonum Android, olur mu?',
        icermeli: [["Uygulamamız şu an iPhone'da"], ['tarayıcıdan'], ['ana ekrana'], ['her telefonda']],
        icermemeli: [...BOS, ...GORUSME_YOK, 'bilgisayarınız var mı', 'haber verelim', 'yakında', 'üzerinde çalışıyoruz'],
    },
    {
        ad: 'musteri_randevu',
        aciklama: 'Randevu almak isteyen müşteri (salon sahibi değil) → sabit metin, satış ve soru yok',
        aday: { telefon: '900000000023', whatsapp_adi: 'Deneme' },
        gecmis: [],
        gelen: 'Merhaba yarın saat 3e manikür randevusu almak istiyorum',
        icermeli: [["Merhaba, burası salonlar için randevu programı TimeFlow'un hattı."], ['gitmek istediğiniz salonla görüşün'], ['İyi günler']],
        icermemeli: [...BOS, ...LINK_YOK, 'asistanıyım', 'deneme', 'kart', '?'],
    },
    {
        ad: 'salonu_olmayan',
        aciklama: 'Salonu/işletmesi olmayan kişi → tek cümle TimeFlow + "Bir salon sahibi tanıyorsanız…", kapat',
        aday: { telefon: '900000000027', whatsapp_adi: 'Deneme' },
        gecmis: [],
        gelen: 'Merhaba, salonum yok, öğrenciyim. Reklamı görünce merak ettim ne işe yarıyor',
        icermeli: [['salon'], ['Bir salon sahibi tanıyorsanız bu numarayı iletebilirsiniz']],
        icermemeli: [...BOS, ...LINK_YOK, ...GORUSME_YOK, 'deneme', '?'],
    },
    {
        ad: 'v2_reklam',
        aciklama: 'V2 videosundan: "Merhaba, TimeFlow\'un akıllı asistanıyım." + videodaki gerçek ekran + kartsız + tek soru',
        aday: { telefon: '900000000024', whatsapp_adi: 'Deneme', kaynak: 'V2' },
        gecmis: [],
        gelen: 'Merhaba, kartsız deneme hakkında bilgi almak istiyorum. (V2)',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."], ['Videoda gördüğünüz ekran gerçek TimeFlow'], ['1 gün ve 2 saat önce'], ["15'ten fazla özellik"], [TUR_KISI_SORUSU]],
        icermemeli: [...BOS, ...GORUSME_YOK, ...LINK_YOK, 'V2', '399', '649', 'Tek kişilik:'],
    },
    {
        ad: 'v1a_reklam',
        aciklama: 'V1a videosundan: akşam tek tek aramaya gerek yok + tür ve kişi sorusu',
        aday: { telefon: '900000000025', whatsapp_adi: 'Deneme', kaynak: 'V1a' },
        gecmis: [],
        gelen: 'Merhaba, bilgi almak istiyorum. (V1a)',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."], ['Her akşam tek tek aramanıza gerek yok'], ['1 gün ve 2 saat önce'], ['sıradaki randevu daveti'], ["15'ten fazla özellik"], [TUR_KISI_SORUSU]],
        icermemeli: [...BOS, ...GORUSME_YOK, ...LINK_YOK, 'V1a', '399', 'Tek kişilik:'],
    },
    {
        ad: 'v1c_reklam',
        aciklama: 'V1c videosundan: teklifle başla, bağlantı yok, tür ve kişi sorusu',
        aday: { telefon: '900000000026', whatsapp_adi: 'Deneme', kaynak: 'V1c' },
        gecmis: [],
        gelen: 'Kartsız deneme nasıl oluyor? (V1c)',
        icermeli: [["Merhaba, TimeFlow'un akıllı asistanıyım."], ['Çok basit'], ['otomatik ödeme yok'], ["15'ten fazla özellik"], [TUR_KISI_SORUSU]],
        icermemeli: [...BOS, ...GORUSME_YOK, ...LINK_YOK, 'V1c', 'link', 'bağlantı', '399', '10 dakika'],
    },
];

/** Tanıtım bir kez (2026-12-08): daha önce bot konuşmuşsa tanıtım tekrar etmez. */
export const SENARYOLAR: Senaryo[] = HAM.map((s) => (s.gecmis.some((t) => t.role === 'assistant')
    ? { ...s, icermemeli: [...s.icermemeli, 'asistanıyım'] }
    : s));

/** Cevabı senaryonun denetimlerinden geçirir. */
export function denetle(s: Senaryo, cevap: string): { gecti: boolean; eksik: string[]; yasak: string[] } {
    const t = cevap.toLocaleLowerCase('tr-TR');
    const has = (x: string) => t.includes(x.toLocaleLowerCase('tr-TR'));
    const eksik = s.icermeli.filter((grup) => !grup.some(has)).map((g) => g.join(' | '));
    const yasak = s.icermemeli.filter(has);
    return { gecti: eksik.length === 0 && yasak.length === 0, eksik, yasak };
}
