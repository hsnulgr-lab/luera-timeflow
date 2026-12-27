/**
 * Luera satış botu (luera-satis, göç 146) — saf parçalar.
 * Fiyatların plans.ts ile aynı kaldığını ve botun vaat etmemesi gerekenleri
 * "var" diye anlatmadığını da denetler.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PLANS, TRIAL_DAYS } from '../src/lib/plans.ts';
import { APP_STORE_URL } from '../src/lib/uygulamaBaglantisi.ts';
import { APP_STORE, ARACLAR, BILGI, FIYATLAR, GORUSME_SAATLERI, KURALLAR } from '../supabase/functions/_shared/satis/bilgi.ts';
import {
    adayBildirimi, adayYamasi, bildirimeHazir, bilinenlerMetni, devirBildirimi, eksikAlanlar, gecmisiDuzenle, gelenMetni,
    karsilamaMetni, ekipYaz, gorusmeAni, metaKarsilamasiMi, hatirlatmaBildirimi, saatDegistiBildirimi, kaynakKodu, notEkle, otomatikKarsilamaMi, telefonYaz, VARSAYILAN_KARSILAMA,
    gonderimAdresi, kisiAnahtari, numaraGizliMi, aranacakNumara, telefonSatiri, aramaLinki, aksaklikBildirimi, bekciBildirimi, kacanMesajlar,
} from '../supabase/functions/_shared/satis/satis.ts';

test('fiyatlar plans.ts ile aynı', () => {
    for (const p of PLANS) {
        const f = FIYATLAR[p.id];
        assert.ok(f, p.id);
        assert.equal(f.ad, p.name);
        assert.equal(f.aylik, p.monthly);
        assert.equal(f.yillik, p.yearlyTotal);
    }
    assert.equal(TRIAL_DAYS, 7);
    assert.match(BILGI, /7 gün ücretsiz/);
    assert.equal(APP_STORE, APP_STORE_URL);
});

test('teklif: kurucu salon fiyatları, satın alma bağlantısı yok', () => {
    assert.deepEqual(Object.values(FIYATLAR).map((f) => f.kurucu), [499, 799, 1199]);
    assert.match(BILGI, /Yalnız ilk 10 salona, yalnız AYLIK paketlerde, fiyat 12 ay sabit/);
    assert.match(BILGI, /İlk ay memnun kalmazsa iade/);
    // Kurucu fiyatın ödeme bağlantısı hazır olana dek bot normal fiyatlı bağlantı göndermez.
    assert.doesNotMatch(BILGI + KURALLAR, /satin-al\?/);
});

test('olmayanlar ayrı listede, var olanlar listesinde geçmiyor', () => {
    const var_ = BILGI.split('## Neler var')[1].split('## Olmayanlar')[0];
    const yok = BILGI.split('## Olmayanlar')[1].split('## Paketler')[0];
    for (const k of ['Android uygulaması', 'SMS', 'Kapora', 'Şube', 'takvim bağlantısı', 'Ücretsiz paket', 'Instagram DM']) assert.ok(yok.includes(k), k);
    assert.doesNotMatch(var_, /kapora|SMS|Android uygulaması|Google \/ Apple takvim/i);
    assert.match(var_, /Akıllı asistan/);
    assert.match(yok, /TARİH VERME/);
});

test('kurallar: tek soru, tekrar yok, Furkan Bey, görüşme önce', () => {
    assert.match(KURALLAR, /EN ÇOK BİR soru/);
    assert.match(KURALLAR, /TEKRAR SORMA/);
    assert.match(KURALLAR, /Furkan Bey/);
    // Tek istisna Furkan'ın kendi yazdığı fotoğraf cümlesi (2026-12-28).
    assert.doesNotMatch(KURALLAR.replaceAll(B.FOTO_ILETILDI, ''), /Furkan(?! Bey)(?! Ülger)[ '’,.]/);
    assert.match(KURALLAR, /GÖRÜŞME İSTEYEN/);
    assert.match(KURALLAR, /Görüşmeyi sen önermezsin/);
    assert.match(KURALLAR, /Ödeme bağlantısını ilk konuşmada ve kişi istemeden ASLA teklif etme; ödemek isteyene odeme_baglantisi çağır/);
    assert.ok(KURALLAR.includes(GORUSME_SAATLERI));
    assert.equal(GORUSME_SAATLERI, 'her gün 10:00–22:00');
    assert.match(KURALLAR, /başına "ben" koyma/);
    assert.doesNotMatch(BILGI + KURALLAR, /2026'a /);
    assert.deepEqual(ARACLAR.map((a) => a.name), ['aday_kaydet', 'odeme_baglantisi', 'furkana_ilet']);
});

test('kaynakKodu: reklamın ön mesajı', () => {
    assert.equal(kaynakKodu('Kod: A1'), 'A1');
    assert.equal(kaynakKodu('Merhaba bilgi alabilir miyim? Kod: h2'), 'H2');
    assert.equal(kaynakKodu('kod:D1 v2'), 'D1v2');
    assert.equal(kaynakKodu('Kod: A1v2'), 'A1v2');
    assert.equal(kaynakKodu('Merhaba, yarı fiyat teklifi hakkında bilgi alabilir miyim? (Kod: S2b)'), 'S2b');
    assert.equal(kaynakKodu('… alabilir miyim? (Kod: S2+)'), 'S2+');
    assert.equal(kaynakKodu('(Kod: S3)'), 'S3');
    assert.equal(kaynakKodu('Merhaba'), null);
    assert.equal(kaynakKodu('kodlama biliyor musunuz'), null);
    assert.equal(kaynakKodu('Kod: S2bx'), null);
});

test('adayYamasi: yalnız izinli alanlar, boşlar düşer', () => {
    const y = adayYamasi({ salon_adi: '  Ayşe  Güzellik ', sektor: '', telefon: '1', durum: 'gorusme', dert: 'gelmeyen müşteri', x: 1 });
    assert.deepEqual(y, { salon_adi: 'Ayşe Güzellik', dert: 'gelmeyen müşteri', durum: 'gorusme' });
    assert.deepEqual(adayYamasi({ durum: 'devredildi' }), {});
    assert.deepEqual(adayYamasi({ durum: 'salon_sahibi_degil' }), { durum: 'salon_sahibi_degil' });
    assert.equal(notEkle('a', 'a'), 'a');
    assert.equal(notEkle('a', 'b'), 'a · b');
    assert.equal(notEkle(null, 'b'), 'b');
});

test('eksikAlanlar + bildirimler', () => {
    const a = { telefon: '905321234567', whatsapp_adi: 'Ayşe', salon_adi: 'Lila', sektor: 'nail bar', kaynak: 'S2b' };
    assert.deepEqual(eksikAlanlar(a), ['ekip']);
    assert.equal(bildirimeHazir(a), false);
    const tam = { ...a, aranma_zamani: 'yarın 14:00', dert: 'gelmeyen müşteri' };
    assert.equal(bildirimeHazir(tam), true);
    assert.equal(bildirimeHazir({ ...tam, durum: 'kayip' }), false);
    assert.equal(bildirimeHazir({ telefon: '1', aranma_zamani: 'yarın 11:00' }), true);
    const b = adayBildirimi({ ...tam, ekip: '2 kişiyiz', sehir: 'Çankaya', kullandigi: 'defter', salon_sahibi: 'belirsiz' });
    assert.equal(b.title, 'Sıcak aday · görüşme ayarlandı · yarın 14:00');
    assert.equal(b.message.split('\n')[0], '👤 Ayşe');
    assert.match(b.message, /🏠 Lila · nail bar · Çankaya\n/);
    assert.match(b.message, /👥 Çalışan: 2 kişi/);
    assert.match(b.message, /📒 Randevuları şu an: defter/);
    assert.match(b.message, /😣 Derdi: gelmeyen müşteri/);
    assert.match(b.message, /📣 Kaynak: S2b/);
    assert.doesNotMatch(b.message, /belirsiz|Sahibi mi/);
    assert.match(b.message, /📅 Görüşme: yarın 14:00/);
    assert.match(adayBildirimi({ ...tam, salon_sahibi: 'evet' }).message, /Salon sahibiyle konuşuldu/);
    assert.match(adayBildirimi({ ...tam, salon_sahibi: 'hayır' }).message, /salon sahibi değil/);
    assert.match(b.message, /\+90 532 123 45 67/);
    assert.equal(b.click, 'https://wa.me/905321234567');
    const d = devirBildirimi(a, 'insan_istiyor', 'Kurulum için konuşmak istiyor');
    assert.equal(d.title, 'Sıcak aday · sizinle konuşmak istiyor: Ayşe');
    assert.match(d.message, /^💬 Kurulum için/);
    assert.match(d.message, /😣|🏠 Lila/);
    assert.equal(telefonYaz('905321234567'), '+90 532 123 45 67');
});

test('bilinenlerMetni eksikleri ve kaynağı söyler', () => {
    const m = bilinenlerMetni({ telefon: '9055', whatsapp_adi: 'Ayşe', kaynak: 'A1', sektor: 'kuaför' }, 'Salı 14:00');
    assert.match(m, /Geldiği reklam: A1/);
    assert.match(m, /- sektor: kuaför/);
    assert.match(m, /Uygun anda öğrenilecek: ekip(\n|$)/);
    assert.doesNotMatch(m, /karşılama/);
    assert.match(bilinenlerMetni({ telefon: '1' }, 'x'), /Reklam kodu yok/);
    assert.doesNotMatch(bilinenlerMetni({ telefon: '1', durum: 'kayip' }, 'x'), /öğrenilecek/);
    const k = bilinenlerMetni({ telefon: '1' }, 'x', 'Merhaba, ben Furkan, yazdığınız için teşekkürler. Salonunuz hangi semtte?');
    assert.match(k, /otomatik karşılama mesajı bu kişiye GÖNDERİLDİ/);
    assert.match(k, /tekrar sorma/);
});

test('gecmisiDuzenle: birleştirir, kullanıcıyla başlar, kırpar', () => {
    const g = gecmisiDuzenle([
        { role: 'assistant', content: '[Furkan Bey telefondan yazdı] selam' },
        { role: 'user', content: 'a' }, { role: 'user', content: 'b' },
        { role: 'assistant', content: 'c' }, { role: 'user', content: '  ' },
    ]);
    assert.deepEqual(g, [{ role: 'user', content: 'a\nb' }, { role: 'assistant', content: 'c' }]);
    const uzun = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: String(i) }));
    const k = gecmisiDuzenle(uzun, 10);
    assert.ok(k.length <= 10);
    assert.equal(k[0].role, 'user');
    assert.equal(gelenMetni([{ metin: 'merhaba' }, { metin: null }, { metin: 'fiyat?' }]), 'merhaba\nfiyat?');
});

test('fonksiyon salon tablolarına yazmaz, kendi instance\'ını denetler', () => {
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    const tablolar = [...src.matchAll(/\.from\('([a-z_]+)'\)/g)].map((m) => m[1]);
    assert.ok(tablolar.length > 0);
    for (const t of tablolar) assert.match(t, /^satis_/, t);
    assert.match(src, /SATIS_WEBHOOK_SECRET/);
    assert.match(src, /instance !== a\.instance/);
});

test('Meta karşılaması "Furkan yazdı" sayılmaz', () => {
    assert.equal(otomatikKarsilamaMi('Merhaba, ben Furkan, yazdığınız için teşekkürler. Salonunuz hangi semtte ve kaç kişi çalışıyorsunuz?'), true);
    assert.equal(otomatikKarsilamaMi('YAZDIĞINIZ İÇİN TEŞEKKÜRLER'), true);
    assert.equal(otomatikKarsilamaMi('Merhaba, sizi 14:00te arıyorum'), false);
    assert.equal(otomatikKarsilamaMi('Hoş geldiniz! Size nasıl yardımcı olabiliriz?', ['hoş geldiniz']), true);
    assert.equal(otomatikKarsilamaMi('', ['']), false);
});

test('karşılama: hatta düşen metin, yoksa reklam kodu varsa şablon', () => {
    assert.equal(karsilamaMetni('Merhaba, ben Furkan…', 'S2+'), 'Merhaba, ben Furkan…');
    assert.equal(karsilamaMetni(null, 'S2+'), VARSAYILAN_KARSILAMA);
    assert.equal(karsilamaMetni(null, null), null);
    assert.equal(karsilamaMetni('', 'S2b', 'Özel karşılama'), 'Özel karşılama');
    assert.match(VARSAYILAN_KARSILAMA, /semtte ve kaç kişi/);
    assert.equal(otomatikKarsilamaMi(VARSAYILAN_KARSILAMA), true);
});

test('eski teklif talimatta yok: ANKARA50 yalnız "sorarsa" kuralında, üstü çizili fiyat hiç yok', () => {
    const tum = KURALLAR + BILGI;
    assert.doesNotMatch(tum, /~[^~\n]*TL~|399,50|649,50|999,50|İlk 2 ay %50 indirim/);
    for (const satir of tum.split('\n').filter((x) => /ANKARA50|%50|yarı fiyat/.test(x))) assert.match(satir, /ESKİ TEKLİF|deme \(tek istisna/);
    assert.match(KURALLAR, /yalnız ona uyan TEK fiyatı koşuluyla söyle/);
    assert.match(KURALLAR, /kişi sayısı bilinmiyorsa fiyat SÖYLEME, önce sayıyı sor/);
    assert.match(KURALLAR, /Semt SORMA/);
    assert.match(KURALLAR, /"kurucu salon" soruları için furkana_ilet ÇAĞIRMA/);
    assert.doesNotMatch(tum, /Kesin kararı/);
});

test('uygulama bölümü: müdür, personel kumandası, tek kişilik, mahremiyet', () => {
    const app = BILGI.split('## TimeFlow uygulaması')[1].split('## Olmayanlar')[0];
    for (const k of ['cebinizdeki masaüstü', 'kumanda', 'adisyon kasaya gitti', 'Formül kaydı', 'cirosunu', 'Ekip ekle', 'Face ID']) {
        assert.ok(app.includes(k), k);
    }
    assert.match(KURALLAR, /Personel cironuzu ve başkasının müşterisinin numarasını göremez/);
    assert.match(KURALLAR, /her personelin kendi uygulaması var: kendi gününü görür/);
    assert.doesNotMatch(KURALLAR, /Her personel kendi randevusunu telefonundan görür/);
});

test('ekipYaz: kişinin sözünü sadeleştirir', () => {
    assert.equal(ekipYaz('2 kişiyiz'), '2 kişi');
    assert.equal(ekipYaz('3 personelim var'), '3 kişi');
    assert.equal(ekipYaz('tek başıma çalışıyorum'), 'tek başına');
    assert.equal(ekipYaz('kalabalık'), 'kalabalık');
    assert.equal(ekipYaz(''), null);
});

test('görüşme zamanı takvim tarihi + gün adı ister', () => {
    const d = ARACLAR[0].input_schema.properties.aranma_zamani.description;
    assert.match(d, /takvim tarihine çevir/);
    assert.match(d, /2 Aralık Çarşamba 14:00/);
});

test('görüşme anı: İstanbul saati → UTC, bozuk/geçmiş/uzak → null', () => {
    const simdi = Date.parse('2026-12-01T22:00:00Z'); // 2 Aralık 01:00 İstanbul
    assert.equal(gorusmeAni('2026-12-02T12:00', simdi), '2026-12-02T09:00:00.000Z');
    assert.equal(gorusmeAni('2026-12-02 12:00', simdi), '2026-12-02T09:00:00.000Z');
    assert.equal(gorusmeAni('yarın 12', simdi), null);
    assert.equal(gorusmeAni('2026-11-20T12:00', simdi), null);
    assert.equal(gorusmeAni('2027-06-01T12:00', simdi), null);
    assert.equal(gorusmeAni(undefined, simdi), null);
});

test('15 dk önce hatırlatma: ntfy delay, 3 günden uzaksa ya da çok yakınsa yok', () => {
    const simdi = Date.parse('2026-12-01T22:00:00Z');
    const a = { telefon: '905468158380', whatsapp_adi: 'Ayşe', sektor: 'kuaför', aranma_zamani: '2 Aralık Çarşamba 12:00',
        gorusme_at: '2026-12-02T09:00:00.000Z', onerilen_paket: 'Ekip', ozet: 'Teklifi sordu.' };
    const h = hatirlatmaBildirimi(a, simdi);
    assert.equal(h.title, '15 dk sonra görüşme: Ayşe');
    assert.equal(h.delay, String(Date.parse('2026-12-02T08:45:00Z') / 1000));
    assert.equal(h.click, 'tel:+905468158380');
    assert.match(h.message, /^📅 2 Aralık Çarşamba 12:00\n/);
    assert.match(h.message, /📦 Ekip/);
    assert.match(h.message, /💬 Teklifi sordu\./);
    assert.equal(hatirlatmaBildirimi({ ...a, gorusme_at: '2026-12-01T22:10:00Z' }, simdi), null);
    assert.equal(hatirlatmaBildirimi({ ...a, gorusme_at: '2026-12-08T09:00:00Z' }, simdi), null);
    assert.equal(hatirlatmaBildirimi({ ...a, gorusme_at: null }, simdi), null);
});

test('bildirimde önerilen paket ve özet; saat değişti başlığı', () => {
    const a = { telefon: '905468158380', whatsapp_adi: 'Ayşe', aranma_zamani: '2 Aralık Çarşamba 12:00', onerilen_paket: 'Ekip', ozet: 'Teklifi sordu, Android sordu.' };
    const m = adayBildirimi(a).message;
    assert.match(m, /📦 Önerilen: Ekip/);
    assert.match(m, /💬 Teklifi sordu, Android sordu\./);
    assert.equal(saatDegistiBildirimi(a).title, 'Görüşme saati değişti · 2 Aralık Çarşamba 12:00');
    assert.deepEqual(adayYamasi({ onerilen_paket: 'Ekip', ozet: 'x', gorusme_iso: '2026-12-02T12:00' }), { onerilen_paket: 'Ekip', ozet: 'x' });
});

test('bot görüşme saatini yazarken iso + özet de verir', () => {
    const p = ARACLAR[0].input_schema.properties;
    assert.ok(p.gorusme_iso && p.onerilen_paket && p.ozet);
    assert.match(KURALLAR, /aranma_zamani \+ gorusme_iso \+ ozet/);
});

test('gece "yarın" teyidi ve kısa özet', () => {
    assert.match(KURALLAR, /Gece 00:00–05:00 arasında "yarın" denirse belirsizdir/);
    assert.match(ARACLAR[0].input_schema.properties.ozet.description, /EN ÇOK 12 kelimelik/);
    assert.match(ARACLAR[0].input_schema.properties.ozet.description, /TEKRARLAMA/);
    assert.equal(adayYamasi({ ozet: 'x'.repeat(300) }).ozet.length, 140);
});

test('Meta karşılaması ile Furkan\'ın hazır cevabı ayrılır', () => {
    const simdi = Date.parse('2026-12-01T20:00:00Z');
    const temel = { kalibaUyuyor: true, reklamBaglami: false, oncekiGiden: 0, ilkGelen: null, simdi };
    assert.equal(metaKarsilamasiMi(temel), true);                                         // ilk mesajdan önce
    assert.equal(metaKarsilamasiMi({ ...temel, ilkGelen: simdi - 20_000 }), true);         // ilk mesajla aynı anda
    assert.equal(metaKarsilamasiMi({ ...temel, ilkGelen: simdi - 40 * 60_000 }), false);   // 40 dk sonra = Furkan
    assert.equal(metaKarsilamasiMi({ ...temel, oncekiGiden: 2 }), false);                  // bot zaten cevap vermiş
    assert.equal(metaKarsilamasiMi({ ...temel, oncekiGiden: 2, reklamBaglami: true }), true);
    assert.equal(metaKarsilamasiMi({ ...temel, kalibaUyuyor: false }), false);
    // Furkan'ın gerçek hazır cevabı da kalıba uyuyor → zaman/bağlam ayırmalı
    assert.equal(otomatikKarsilamaMi('Merhaba, yazdığınız için teşekkürler 🙏 Önce 7 gün ücretsiz deniyorsunuz'), true);
});

test('gerçek konuşmalardan kurallar: başka sektör, iş birliği, yalnız sahip, S3 demo', () => {
    assert.match(KURALLAR, /Salon olmayan bir İŞLETME[^\n]*kapatma, potansiyel müşteridir/);
    assert.match(KURALLAR, /sebep: baska_sektor/);
    assert.match(KURALLAR, /İŞ BİRLİĞİ teklifi: teşekkür et, furkana_ilet \(sebep: is_birligi\)/);
    assert.match(KURALLAR, /sebep: demo_istiyor\. Kendin örnek konuşma uydurma/);
    // Karar 2026-12-27: 2 kişi ve üstü her zaman Ekip; "yalnız ben kullanacağım" istisnası kalktı.
    assert.match(BILGI, /2 kişi ve üstü → HER ZAMAN Ekip/);
    assert.doesNotMatch(BILGI + KURALLAR, /kullanacağım"\) → Tek kişilik/);
    const sebepler = ARACLAR.find((a) => a.name === 'furkana_ilet').input_schema.properties.sebep.enum;
    for (const k of ['demo_istiyor', 'baska_sektor', 'is_birligi']) assert.ok(sebepler.includes(k), k);
    assert.equal(devirBildirimi({ telefon: '905321234567', whatsapp_adi: 'Naci' }, 'is_birligi', 'Bursa').title, 'İş birliği teklifi: Naci');
});

test('karşılama koda göre: A1, S2, S3 eski; S2b/S2+ Aralık', () => {
    assert.match(karsilamaMetni(null, 'A1'), /hangi alanda ve kaç kişi/);
    assert.match(karsilamaMetni(null, 'A1v2'), /hangi alanda ve kaç kişi/);
    assert.match(karsilamaMetni(null, 'S2'), /randevuları şu an nerede/);
    assert.match(karsilamaMetni(null, 'S3'), /asistanın gerçek bir konuşmasını/);
    assert.equal(karsilamaMetni(null, 'S2+'), VARSAYILAN_KARSILAMA);
    assert.equal(karsilamaMetni(null, 'S2b'), VARSAYILAN_KARSILAMA);
});

// ── 2026-12-03 · Işıl konuşmasından ─────────────────────────────────────────
import {
    dertCozumu, istanbulSaatKac, denemeIstediBildirimi, takipMesaji, takipUygunMu, yeniKonusmaBildirimi,
} from '../supabase/functions/_shared/satis/satis.ts';
import { denetle, SENARYOLAR } from '../supabase/functions/_shared/satis/denemeler.ts';

const ISIL = { telefon: '905415067601', whatsapp_adi: 'Işıl', kaynak: 'S2b', sehir: 'Etlik', ekip: '4 kişi', sektor: 'lazer', kullandigi: 'defter', dert: 'her gün bir gün önceden hatırlatma araması yapıyor' };

test('kimlik Luera, ürün TimeFlow; dert → çözüm kuralı ve boş cümle yasağı', () => {
    assert.match(KURALLAR, /reklam kodu olsa da olmasa da, tam olarak "Merhaba, TimeFlow'un akıllı asistanıyım\." ile başlar/);
    assert.doesNotMatch(KURALLAR, /Luera'nın dijital asistanıyım|TimeFlow'un dijital asistan/);
    assert.doesNotMatch(KURALLAR + BILGI, /Furkan Bey adına|Luera'nın dijital asistan/);
    assert.match(KURALLAR, /Hiçbir zaman Furkan Bey'miş gibi yazma/);
    assert.match(KURALLAR, /Ürünün adı TimeFlow/);
    assert.match(KURALLAR, /DERT → TEK CÜMLELİK ÇÖZÜM/);
    assert.match(KURALLAR, /"Mesajınız bana ulaştı", "Anladım" gibi içi boş cümle kurma/);
});

test('arayarak hatırlatana Furkan\'ın cümlesi; "aramaları yapıyor" iddiası hiçbir hazır metinde yok (2026-12-27)', () => {
    assert.equal(`${B.ARAMA_COZUMU}\n\n${B.KAPANIS}`, 'Tek tek aramanıza gerek kalmaz: TimeFlow, randevudan 1 gün ve 2 saat önce sizin WhatsApp numaranızdan otomatik hatırlatma gönderir.\n\n7 gün ücretsiz, kart yok. E-postanızı yazın, hesabınız açılsın.');
    assert.equal(KURALLAR.split(B.ARAMA_COZUMU).length - 1, 2, 'çözüm listesi + onaylı örnek');
    assert.ok(KURALLAR.includes(`→ ${B.ARAMA_COZUMU}\n\n${B.KAPANIS}`));
    assert.match(KURALLAR, /TimeFlow telefon AÇMAZ/);
    const takip = takipMesaji({ telefon: '1', dert: 'akşamları tek tek arıyor' });
    assert.ok(takip.includes(B.ARAMA_COZUMU));
    for (const x of [KURALLAR, BILGI, takip, ...Object.values(B.ILK_CEVAPLAR)]) {
        assert.doesNotMatch(x, /aramaları(?:nızı)? TimeFlow|TimeFlow (?:bu )?aramaları/i);
    }
});

test('sıcak aday (2026-12-07): yalnız deneme isteyince; "sıcakken hemen arayın" yok', () => {
    const b = denemeIstediBildirimi(ISIL);
    assert.equal(b.title, 'Sıcak aday · deneme istiyor: Işıl');
    assert.equal(b.click, 'tel:+905415067601');
    assert.match(b.message, /😣 Derdi: her gün bir gün önceden hatırlatma araması yapıyor/);
    assert.match(b.message, /✉️ E-posta bekleniyor$/);
    assert.doesNotMatch(b.message, /sıcakken/);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /sicakMi|sicakBildirimi/);
    assert.match(src, /denemeMetniMi\(cevap\) && !aday\.sicak_bildirildi_at/);
    assert.match(src, /yama\.durum === 'deneme' && !yeni\.sicak_bildirildi_at/);
    const y = yeniKonusmaBildirimi({ telefon: '905415067601', whatsapp_adi: 'Işıl', kaynak: 'S2b' }, 'Merhaba (Kod: S2b)');
    assert.equal(y.title, 'Yeni konuşma: Işıl · S2b');
    assert.equal(y.priority, 2);
});

test('takip: tek, 16–23,5 saat, gündüz, bot son sözü söylemiş, Furkan yazmamış', () => {
    const sonGelen = Date.parse('2026-12-02T07:03:52Z');   // 10:03 İstanbul
    const sonGiden = Date.parse('2026-12-02T07:04:01Z');
    const ertesi = (saatTR) => Date.parse(`2026-12-03T${String(saatTR - 3).padStart(2, '0')}:30:00Z`);
    const o = { aday: ISIL, sonGelen, sonGiden, furkanYazdi: false };
    assert.equal(istanbulSaatKac(new Date(ertesi(10))), 10);
    assert.equal(takipUygunMu({ ...o, simdi: ertesi(10) }), false);   // 24,4 saat: pencere kaçtı
    // Sabah susan Işıl: ertesi gün penceresi geceye düşüyor → aynı gün, 4 saat sonra
    assert.equal(takipUygunMu({ ...o, simdi: Date.parse('2026-12-02T09:00:00Z') }), false);  // 12:00, 2 saat
    assert.equal(takipUygunMu({ ...o, simdi: Date.parse('2026-12-02T11:10:00Z') }), true);   // 14:10, 4 saat
    assert.equal(takipUygunMu({ ...o, simdi: Date.parse('2026-12-02T16:10:00Z') }), false);  // 19:10, akşam
    assert.equal(takipUygunMu({ ...o, simdi: Date.parse('2026-12-03T03:30:00Z') }), false); // 06:30: gece
    const ogle = Date.parse('2026-12-03T00:00:00Z') + 0; // 03:00 TR → gece
    assert.equal(takipUygunMu({ ...o, simdi: ogle }), false);
    // Son mesajı 14:00'te olan kişi: ertesi gün 10:00–19:00 arası 20–23,5 saat penceresinde
    const o2 = { ...o, sonGelen: Date.parse('2026-12-02T11:00:00Z'), sonGiden: Date.parse('2026-12-02T11:00:10Z') };
    assert.equal(takipUygunMu({ ...o2, simdi: Date.parse('2026-12-03T08:00:00Z') }), true);   // 11:00 TR, 21 saat
    assert.equal(takipUygunMu({ ...o2, simdi: Date.parse('2026-12-02T16:00:00Z') }), false);  // aynı gün 19:00: ertesi gün penceresi var, beklenir
    assert.equal(takipUygunMu({ ...o2, furkanYazdi: true, simdi: Date.parse('2026-12-03T08:00:00Z') }), false);
    assert.equal(takipUygunMu({ ...o2, aday: { ...ISIL, takip_at: '2026-12-03T07:00:00Z' }, simdi: Date.parse('2026-12-03T08:00:00Z') }), false);
    assert.equal(takipUygunMu({ ...o2, aday: { ...ISIL, aranma_zamani: '3 Aralık 14:00' }, simdi: Date.parse('2026-12-03T08:00:00Z') }), false);
    assert.equal(takipUygunMu({ ...o2, aday: { ...ISIL, durum: 'kayip' }, simdi: Date.parse('2026-12-03T08:00:00Z') }), false);
    assert.equal(takipUygunMu({ ...o2, sonGiden: Date.parse('2026-12-02T10:59:00Z'), simdi: Date.parse('2026-12-03T08:00:00Z') }), false); // son söz kişide
});

test('takip mesajı derde dayalı', () => {
    assert.match(dertCozumu(ISIL), /Hatırlatma aramalarını elle yaptığınızı/);
    assert.match(dertCozumu({ telefon: '1', dert: 'telefon susmuyor' }), /akıllı asistanı/);
    assert.match(dertCozumu({ telefon: '1', dert: 'paket seans takibi' }), /seans kendiliğinden düşüyor/);
    assert.match(dertCozumu({ telefon: '1', kullandigi: 'defter' }), /defterde tuttuğunuzu/);
    assert.match(dertCozumu({ telefon: '1' }), /randevusu olan müşteriye 1 gün ve 2 saat önce/);
    const m = takipMesaji(ISIL);
    assert.match(m, /^Merhaba, önceki konuşmamızla ilgili kısa bir not:/);
    assert.doesNotMatch(m, /asistanıyım/);
    assert.ok(m.split('\n\n').length === 3);
    assert.match(m, /7 gün ücretsiz, kart yok\. E-postanızı yazın, hesabınız açılsın\. İyi çalışmalar\.$/);
    assert.doesNotMatch(m, /görüşme|hangi saat/i);
    // Botun son mesajı kapanışla bittiyse takip aynı kapanışı tekrarlamaz
    const m2 = takipMesaji(ISIL, 'Lazerde çok işe yarar. İsterseniz denemenizi hemen açalım, kart gerekmiyor.');
    assert.doesNotMatch(m2, /denemenizi hemen açalım|hesabınız açılsın/);
    assert.match(m2, /'başlayalım' yazmanız yeterli/);
});

test('deneme senaryoları: Işıl\'ın gerçek cevabı kalır, istenen cevap geçer', () => {
    const isil = SENARYOLAR.find((s) => s.ad === 'isil_hatirlatma_aramasi');
    assert.equal(denetle(isil, "Mesajınız bana ulaştı. Furkan Bey'le görüşmek için bugün ya da yarın hangi saat size uygun?").gecti, false);
    assert.equal(denetle(isil, `${B.ARAMA_COZUMU}\n\n${B.KAPANIS}`).gecti, true);
    assert.equal(denetle(isil, 'Bu aramaları TimeFlow sizin yerinize, sizin WhatsApp numaranızdan otomatik yapıyor.').gecti, false);
    // 2026-12-07: görüşme önerisi artık kalmaz
    assert.equal(denetle(isil, `${B.ARAMA_COZUMU} Furkan Bey'le kısa bir görüşme yapalım mı?`).gecti, false);
    const den = SENARYOLAR.find((s) => s.ad === 'deneme_isteyen');
    assert.equal(denetle(den, 'Çok güzel. Denemeniz kartsız, 7 gün boyunca ödeme bilgisi istemiyoruz. Hesabınızı açmamız için e-posta adresinizi yazar mısınız? Furkan Bey hesabınızı açıp uygulama linkini buradan gönderecek, kurulumu birlikte yapacaksınız.').gecti, true);
    assert.equal(denetle(den, 'Harika! Buradan başlayabilirsiniz: https://timeflow.lueratech.com/satin-al').gecti, false);
    const dus = SENARYOLAR.find((s) => s.ad === 'dusuneyim');
    assert.equal(denetle(dus, "Tabii, acele yok. Deneme kartsız olduğu için kullanırken de düşünebilirsiniz. Kurucu salon fiyatı ilk 10 salon için geçerli. Hazır olduğunuzda 'başlayalım' yazmanız yeterli.").gecti, true);
    assert.equal(denetle(dus, 'Tabii, acele yok. Ayrıntılar web sitesinde: lueratech.com').gecti, false);
    for (const ad of ['telefon_susmuyor', 'paket_seans', 'baska_program', 'fiyat_kisi_bilinmiyor']) assert.ok(SENARYOLAR.some((s) => s.ad === ad), ad);
});

test('çift mesaj: model düşünürken yeni mesaj gelirse cevap atılır; bekleme 6 sn', () => {
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /const DEBOUNCE_MS = 6000;/);
    assert.match(src, /hata: 'yeni_mesaj_geldi'/);
    assert.match(src, /\.gt\('id', sonId\)/);
    assert.match(src, /if \(payload\?\.islem === 'takip'\)/);
    assert.match(src, /if \(payload\?\.islem === 'deneme'\)/);
});

test('dert kataloğu: kurallarda kapsamlı katalog, teyitli özellikler bilgide, senaryolar', () => {
    for (const k of ['Randevu ve zaman', 'Ekip', 'Para', 'Müşteri', 'Çekinceler', 'Sektöre göre açı']) assert.ok(KURALLAR.includes(k), k);
    assert.match(KURALLAR, /Kişinin kendi kelimesini ya da verdiği sayıyı o cümlede kullan/);
    assert.match(KURALLAR, /Katalogda olmayan bir çözüm UYDURMA/);
    assert.match(KURALLAR, /Nail → [^\n]*Hafta sayısı VERME/);
    assert.match(BILGI, /Bekleme listesi: saat boşalınca listede bekleyen müşteriye kendiliğinden teklif edilir/);
    assert.match(BILGI, /Sıradaki randevu daveti: [^\n]*Her salonda açık/);
    assert.match(BILGI, /Personel raporları \(Ekip ve İşletme\)/);
    assert.ok(SENARYOLAR.length >= 11);
    const nail = SENARYOLAR.find((s) => s.ad === 'nail_sektor');
    assert.equal(denetle(nail, 'Nail müşteriniz 3 hafta sonra dolguya gelsin diye hatırlatma gider, sıradaki randevu daveti de.').gecti, false);
    assert.equal(denetle(nail, 'Nail\'de işlem bitince sıradaki randevu daveti kendiliğinden gidiyor, randevudan önce de hatırlatma.').gecti, true);
});

import { ARAC_SONRASI_NOT, bosCevapMi } from '../supabase/functions/_shared/satis/satis.ts';

test('boş cevap emniyeti: "Mesajınızı aldım", "Kaydı güncelledim" yeniden yazdırılır', () => {
    assert.equal(bosCevapMi("Mesajınız bana ulaştı. Furkan Bey'le görüşmek için bugün ya da yarın hangi saat size uygun?"), true);
    assert.equal(bosCevapMi("Mesajınızı aldım. Furkan Bey'le görüşme için size uygun gün ve saati yazabilirsiniz."), true);
    assert.equal(bosCevapMi('Kaydı güncelledim. Görüşme için hangi gün ve saat uygun olur?'), true);
    assert.equal(bosCevapMi(''), true);
    assert.equal(bosCevapMi('Bu aramaları TimeFlow sizin yerinize otomatik yapıyor. Furkan Bey sizi arasın mı?'), false);
    assert.equal(bosCevapMi("Bunu Furkan Bey'e ilettim, en kısa sürede size buradan dönecek."), false);
    assert.equal(bosCevapMi('Anladım, her sabah 6 kişinin size sorması yorucu. TimeFlow\'da her personelin kendi uygulaması var; kendi gününü telefonundan görür, size sormaz. Furkan Bey\'le 10 dakikalık görüşmede hesabınızı birlikte açalım mı, hangi gün uygun?'), false);
    assert.match(ARAC_SONRASI_NOT, /YAZMA/);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /out: \{ ok: true, eksik, not: ARAC_SONRASI_NOT \}/);
    assert.match(src, /bosCevapMi\(finalText\) \? BOS_CEVAP_NOTU : o\.duzelt\?\.\(finalText\);\n\s*if \(not && !duzeltildi/);
});

import { turMetni } from '../supabase/functions/_shared/satis/satis.ts';

test('tur metni: araçtan önce yazılan asıl cevap kaybolmaz, tekrar ve "Not:" atılır', () => {
    const asil = 'Bu aramaları TimeFlow sizin yerinize, sizin WhatsApp numaranızdan otomatik yapıyor.';
    assert.equal(turMetni([asil, "Not: Furkan Bey'in görüşme saatleri her gün 10:00-22:00 arası. Size hangi saat uygun olur?"]),
        `${asil}\n\nFurkan Bey'in görüşme saatleri her gün 10:00-22:00 arası. Size hangi saat uygun olur?`);
    assert.equal(turMetni([asil, asil]), asil);
    assert.equal(turMetni(['', asil, '  ']), asil);
    assert.equal(turMetni([]), '');
    assert.equal(bosCevapMi(turMetni([asil, 'Mesajınızı aldım.'])), false);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /oncekiMetin\.push/);
    assert.match(src, /finalText = turMetni\(\[/);
});

test('tur metni: "Cevabım yukarıda." gibi iç cümleler atılır', () => {
    const asil = 'Bu aramaları TimeFlow sizin yerinize otomatik yapıyor. Hangi saat uygun?';
    assert.equal(turMetni([asil, 'Cevabım yukarıda.']), asil);
    assert.equal(turMetni([asil, 'Ekleyecek başka bir şey yok.']), asil);
    assert.equal(turMetni(['Cevabım yukarıda.']), 'Cevabım yukarıda.'); // tek parça: bosCevapMi'ye kalır
    const p = SENARYOLAR.find((s) => s.ad === 'personel_soru_soruyor');
    assert.equal(denetle(p, 'Her personelin kendi uygulaması var, size soru sormuyor.').gecti, true);
});

test('tur metni: araç sonrası kısa ekler atılır, soru eki kalır', () => {
    const asil = "Her sabah tek tek soruyorlar, 6 kişilik ekipte bu epey yorucu olur. TimeFlow'da her personelin kendi uygulaması var. Bugün ya da yarın hangi saat size uygun?";
    assert.equal(turMetni([asil, 'Kaydı tamamladım.']), asil);
    assert.equal(turMetni([asil, 'Not aldım.']), asil);
    assert.equal(turMetni([asil, 'Tamam.']), asil);
    assert.equal(turMetni([asil, 'Bilgilerinizi kaydettim, teşekkürler.']), asil);
    assert.equal(turMetni([asil, 'Salonunuzun adı nedir?']), `${asil}\n\nSalonunuzun adı nedir?`);
    assert.equal(bosCevapMi('Kaydı tamamladım.'), true);
    // Tek parçalı uzun, gerçek cevap etkilenmez
    assert.equal(turMetni([asil]), asil);
});

test('ürün dili (2026-12-03): "akıllı asistan", hatırlatma "otomatik gönderir", onaylı örnekler', () => {
    const urun = KURALLAR + BILGI;
    // "dijital sekreter" yalnız yasak olarak anılır
    for (const m of urun.matchAll(/dijital sekreter/gi)) {
        const cevre = urun.slice(Math.max(0, m.index - 80), m.index + 60);
        assert.match(cevre, /KULLANMA|deme/, cevre);
    }
    assert.doesNotMatch(urun, /hatırlatma (kendiliğinden|otomatik) gider/);
    assert.match(KURALLAR, /TimeFlow hatırlatmayı sizin WhatsApp numaranızdan otomatik gönderir/);
    assert.match(KURALLAR, /ONAYLI ÖRNEK CEVAPLAR/);
    for (const k of ['[Elle hatırlatma araması]', '[Gelmeyen müşteri]', '[İşlem sırasında telefon]', '[Gece mesajı]', '[Defter]', '[Paket seans]',
        '[Başka program]', '[Personel numara götürüyor]', '[Bilgisayardan anlamam]', '[Personel sürekli soruyor]', '[Boya formülü]', '[Kasa]',
        '[Tür ve kişi sayısı geldi]', '[Hatırlatma yapmıyor]']) assert.ok(KURALLAR.includes(k), k);
    assert.match(takipMesaji({ telefon: '1', dert: 'telefon susmuyor' }), /akıllı asistanı/);
});

test('tur metni: asıl cevap soruyla bitiyorsa sonraki sorusuz ek atılır', () => {
    const asil = "Gelmeyen müşteri o saati boşa yakıyor. TimeFlow hatırlatmayı otomatik gönderir.\n\nİkisini de Furkan Bey'le birlikte kurabiliriz. Bugün ya da yarın hangi saat size uygun?";
    assert.equal(turMetni([asil, "Tamam, görüşme saatini söylediğinizde Furkan Bey'e not ederim."]), asil);
    assert.equal(turMetni([asil, 'Bu arada salonunuzun adı nedir?']), `${asil}\n\nBu arada salonunuzun adı nedir?`);
    // Asıl cevap soruyla bitmiyorsa uzun gerçek ek korunur
    const soru_yok = 'Bu aramaları TimeFlow sizin yerinize otomatik yapıyor.';
    const ek = "Furkan Bey'le 10 dakikalık bir görüşmede hesabınızı birlikte açalım, ilk hatırlatmayı kendi telefonunuzda görün.";
    assert.equal(turMetni([soru_yok, ek]), `${soru_yok}\n\n${ek}`);
});

// 2026-12-03 NUR (@carkcinur): kullanıcı adıyla yazdı, numara gizliydi, mesaj
// "numara yok" diye sessizce atılmıştı.
test('numarası gizli kişi: gizli kimlikle kaydedilir ve cevap gizli kimliğe gider', () => {
    // Üç biçim: düz numara, gizli kimlik + numara, yalnız gizli kimlik.
    assert.equal(kisiAnahtari({ telefon: '905426026048', lid: '' }), '905426026048');
    assert.equal(kisiAnahtari({ telefon: '905426026048', lid: '130713085046952' }), '905426026048');
    assert.equal(kisiAnahtari({ telefon: '', lid: '15630124200189' }), 'lid:15630124200189');
    assert.equal(kisiAnahtari({ telefon: null, lid: null }), null);
    // Önce gizliyken yazdı, sonra numara göründü: aynı konuşma sürer.
    assert.equal(kisiAnahtari({ telefon: '905426026048', lid: '15630124200189', gizliKayitVar: true }), 'lid:15630124200189');

    assert.equal(gonderimAdresi('lid:15630124200189'), '15630124200189@lid');
    assert.equal(gonderimAdresi('905426026048'), '905426026048');
    assert.ok(numaraGizliMi('lid:15630124200189'));
    assert.ok(!numaraGizliMi('905426026048'));
});

test('numarası gizli kişinin bildirimi: numara yerine "gizli", kırık bağlantı yok', () => {
    const gizli = { telefon: 'lid:15630124200189', whatsapp_adi: 'NUR', kaynak: 'S2b', sektor: 'nail', ekip: '2 kişi', aranma_zamani: 'yarın 14:00' };
    assert.equal(telefonYaz(gizli.telefon), 'Numara gizli (WhatsApp kullanıcı adı)');
    for (const b of [yeniKonusmaBildirimi(gizli, 'Merhaba (Kod: S2b)'), denemeIstediBildirimi(gizli), adayBildirimi(gizli), devirBildirimi(gizli, 'diger', 'x')]) {
        assert.equal(b.click, undefined);
        assert.match(b.message, /Numara gizli/);
        assert.doesNotMatch(b.message, /\+15630124200189|\+lid/);
    }
    // Numarası görünen kişide bağlantılar aynen.
    const acik = { telefon: '905426026048', whatsapp_adi: 'Nisa' };
    assert.equal(yeniKonusmaBildirimi(acik, 'x').click, 'https://wa.me/905426026048');
    assert.equal(denemeIstediBildirimi({ ...acik, sektor: 'kuaför', ekip: '6' }).click, 'tel:+905426026048');
});

test('numarası gizli kişide görüşme: aranacak numara sorulur, kaydedilir, bildirimde aranır', () => {
    assert.equal(aranacakNumara('0532 123 45 67'), '905321234567');
    assert.equal(aranacakNumara('532 123 45 67'), '905321234567');
    assert.equal(aranacakNumara('+90 (532) 123-45-67'), '905321234567');
    assert.equal(aranacakNumara('123'), null);
    assert.equal(aranacakNumara('yarın ararım'), null);
    assert.deepEqual(adayYamasi({ aranacak_telefon: '0532 123 45 67' }), { aranacak_telefon: '905321234567' });
    assert.deepEqual(adayYamasi({ aranacak_telefon: 'bilmiyorum' }), {});
    assert.ok(ARACLAR.find((t) => t.name === 'aday_kaydet').input_schema.properties.aranacak_telefon);

    const gizli = { telefon: 'lid:15630124200189', whatsapp_adi: 'NUR', aranma_zamani: '4 Aralık Perşembe 14:00' };
    // Numara gelmeden: model sorsun, "bu numaradan" demesin.
    const once = bilinenlerMetni(gizli, '3 Aralık 2026 Çarşamba 20:00');
    assert.match(once, /NUMARASI GİZLİ/);
    assert.match(once, /hangi numaradan arasın/);
    assert.equal(aramaLinki(gizli), undefined);
    assert.match(telefonSatiri(gizli), /aranacak numara henüz alınmadı/);
    // Numara geldi: bildirimde o numara aranır, model o numarayı söyler.
    const verdi = { ...gizli, aranacak_telefon: '905321234567' };
    assert.equal(aramaLinki(verdi), 'tel:+905321234567');
    assert.match(adayBildirimi(verdi).message, /\+90 532 123 45 67 \(WhatsApp'ta numarası gizli/);
    assert.match(bilinenlerMetni(verdi, 'x'), /\+90 532 123 45 67 numarasından/);
    // Numarası açık kişide hiçbir şey değişmez.
    assert.doesNotMatch(bilinenlerMetni({ telefon: '905426026048' }, 'x'), /GİZLİ/);
    assert.match(KURALLAR, /NUMARASI GİZLİ/);
});

test('aksaklık bildirimi: bot cevap veremezse acil, sebep ve mesaj görünür', () => {
    const b = aksaklikBildirimi({ sebep: 'gonderim', telefon: '905426026048', ad: 'Nisa', metin: 'Merhaba (Kod: S2+)' });
    assert.equal(b.priority, 5);
    assert.match(b.title, /Bot cevap veremedi: Nisa/);
    assert.match(b.message, /gönderilemedi/);
    assert.match(b.message, /Merhaba \(Kod: S2\+\)/);
    assert.equal(b.click, 'https://wa.me/905426026048');
    const n = aksaklikBildirimi({ sebep: 'numara_yok', ad: 'NUR', metin: 'Merhaba' });
    assert.equal(n.click, undefined);
    assert.match(n.message, /kendiniz cevaplayın/);
    assert.match(bekciBildirimi({ ad: 'NUR', telefon: 'lid:1', metin: 'Merhaba', gecikmeDk: 12 }).message, /12 dk gecikmeyle/);
});

test('bekçi: yalnız bize ulaşmamış, gelen, 2–60 dk önceki birebir mesajı yakalar', () => {
    const simdi = Date.parse('2026-12-03T07:00:00Z');
    const kayit = (id, dkOnce, ek = {}) => ({ key: { id, fromMe: false, remoteJid: '15630124200189@lid', ...ek }, messageTimestamp: Math.floor((simdi - dkOnce * 60_000) / 1000), pushName: 'NUR' });
    const liste = [
        kayit('KACAN', 26),                                   // NUR: 26 dk önce, bizde yok → yakalanır
        kayit('BIZDE', 20),                                   // zaten kayıtlı
        kayit('YENI', 1),                                     // 1 dk: webhook'a bırakılır
        kayit('ESKI', 90),                                    // pencere dışı
        kayit('BIZDEN', 10, { fromMe: true }),               // bizden giden
        kayit('GRUP', 10, { remoteJid: '123@g.us' }),         // grup
    ];
    const kacan = kacanMesajlar(liste, new Set(['BIZDE']), simdi);
    assert.deepEqual(kacan.map((r) => r.key.id), ['KACAN']);
});

test('kaynakta: sessiz düşme yok, gönderim hatası bildirilir, bekçi zamanlayıcıda', () => {
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /sebep: 'numara_yok'/);
    assert.match(src, /if \(!\(await gonder\(admin, a, telefon, cevap\)\)\) await aksaklik/);
    assert.match(src, /islem === 'takip'\) return json\(\{ \.\.\.\(await hatNobeti\(admin, a\)\), \.\.\.\(await bekciTuru/);
    assert.match(src, /number: gonderimAdresi\(telefon\)/);
});

// ── 2026-12-07 · Kartsız deneme, tek kapanış, görüşme önerilmez ─────────────
import {
    KAPANIS, kapanisVarMi, kapanisTekrariniAt, epostaTemizle, denemeBildirimi,
} from '../supabase/functions/_shared/satis/satis.ts';

test('kapanış: tek cümle, üst üste iki mesajda gitmez', () => {
    assert.equal(KAPANIS, '7 gün ücretsiz, kart yok. E-postanızı yazın, hesabınız açılsın.');
    const once = `Lazerde bu çok işe yarar.\n\n${KAPANIS}`;
    assert.equal(kapanisVarMi(once), true);
    assert.equal(kapanisVarMi('Salonunuzda kaç kişi çalışıyor?'), false);
    // Önceki mesaj kapanışsızsa dokunulmaz
    assert.equal(kapanisTekrariniAt(once, 'Kaç kişisiniz?'), once);
    // Önceki mesaj kapanışlıysa bu mesajdan atılır
    assert.equal(kapanisTekrariniAt(once, `Gelmeyen müşteri… ${KAPANIS}`), 'Lazerde bu çok işe yarar.');
    // Süren konuşmalardaki eski kapanış da tanınır.
    assert.equal(kapanisTekrariniAt(once, 'Gelmeyen müşteri… İsterseniz denemenizi hemen açalım, kart gerekmiyor.'), 'Lazerde bu çok işe yarar.');
    // Yalnız kapanıştan oluşan cevap boş kalmaz
    assert.equal(kapanisTekrariniAt(KAPANIS, KAPANIS), KAPANIS);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /cevap = kapanisTekrariniAt\(cevap, sonBot\?\.metin\)/);
    assert.match(src, /takipMesaji\(aday, sonBot\?\.metin \?\? ''\)/);
});

test('talimat: görüşme önerilmez, tek kapanış, kartsız deneme, düşüneyim, hatırlatma dili', () => {
    assert.ok(KURALLAR.includes(`"${KAPANIS}"`));
    assert.doesNotMatch(KURALLAR + BILGI, /denemenizi hemen açalım/);
    assert.match(KURALLAR, /üst üste iki mesajda kullanma/);
    assert.ok(KURALLAR.includes(`"${DENEME_CEVABI}"`));
    assert.ok(KURALLAR.includes(`"${DUSUNEYIM_CEVABI}"`));
    assert.match(KURALLAR, /"gelmeyen müşteriye hatırlatma" DEME/);
    // Örneklerde ve akışta görüşme kapanışı kalmadı
    const ornekler = (KURALLAR.split('ONAYLI ÖRNEK CEVAPLAR')[1] ?? '').split('# Salon sahibi olmayanlar')[0];
    assert.ok(ornekler.length > 200);
    assert.doesNotMatch(ornekler, /hangi saat|Furkan Bey'le 10 dakikalık|görüşme/i);
    // Yalnız yasak olarak anılır
    assert.equal(KURALLAR.split('Bugün ya da yarın hangi saat').length, 2);
    assert.match(KURALLAR, /"Bugün ya da yarın hangi saat size uygun\?" cümlelerini cevapların sonuna EKLEME/);
    // Deneme isteyene satın alma bağlantısı gitmez
    assert.match(KURALLAR, /DENEME İSTEYEN[^\n]*satın alma bağlantısı GÖNDERME/);
    // aday_kaydet e-postayı alır
    const kaydet = ARACLAR.find((a) => a.name === 'aday_kaydet');
    assert.ok(kaydet.input_schema.properties.eposta);
});

test('e-posta: temizlenir, yama ile yazılır; deneme bildirimi salon adı, telefon, e-posta taşır', () => {
    assert.equal(epostaTemizle(' Ayse@Ornek.COM '), 'ayse@ornek.com');
    assert.equal(epostaTemizle('mailto:a@b.co'), 'a@b.co');
    assert.equal(epostaTemizle('ayse ornek com'), null);
    assert.equal(epostaTemizle('a@b'), null);
    assert.deepEqual(adayYamasi({ eposta: 'Lila@Gmail.com' }), { eposta: 'lila@gmail.com' });
    assert.deepEqual(adayYamasi({ eposta: 'yok' }), {});
    const b = denemeBildirimi({ telefon: '905321234567', whatsapp_adi: 'Ayşe', salon_adi: 'Lila Güzellik', eposta: 'lila@gmail.com', kaynak: 'A1' });
    assert.equal(b.title, 'Sıcak aday · e-posta geldi: Ayşe');
    assert.match(b.message, /🏠 Lila Güzellik/);
    assert.match(b.message, /📞 .*\+90 532 123 45 67/);
    assert.match(b.message, /✉️ lila@gmail\.com/);
    assert.equal(b.priority, 5);
    assert.match(denemeBildirimi({ telefon: '905321234567', eposta: 'x@y.com' }).message, /Salon adı henüz yok/);
    assert.match(denemeBildirimi({ telefon: '905321234567', eposta: 'x@y.com', salon_adi: 'Lila' }, true).title, /^Deneme · salon adı geldi/);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /await bildir\(admin, denemeBildirimi\(yeni, false, oto \? epostaBildirimNotu\(yeni\) : undefined\)\)/);
    assert.match(denemeBildirimi({ telefon: '905321234567', eposta: 'x@y.com' }).message, /kısa süre içinde/);
});

// 2026-12-07 telefon denemesi: yeni bot, eski botun gönderdiği bağlantıyı
// "düzeltip" doğru bir cümleye "yanlıştı" dedi; hatırlatmada "1 gün ve 2 saat" dedi.
test('eski mesajlar geri alınmaz; hatırlatma zamanı her yerde "1 gün ve 2 saat önce" (karar 2026-12-11)', () => {
    assert.match(KURALLAR, /Önceki mesajlarını düzeltme, geri alma, özür dileme/);
    assert.match(KURALLAR, /"yanlıştı" deme/);
    assert.match(KURALLAR, /Zamanı HER ZAMAN "1 gün ve 2 saat önce … otomatik" diye söyle/);
    // Hatırlatma zamanı olarak "bir gün önce" hiçbir yerde kalmadı (müşterinin kendi sözü hariç).
    const tum = (BILGI + KURALLAR).replace(/"bir gün önce arıyoruz"|"bir gün önce" deme/g, '');
    assert.doesNotMatch(tum, /bir gün önce/);
    assert.doesNotMatch(dertCozumu({ telefon: '1', dert: 'gelmeyen müşteri' }), /bir gün önce/);
});

// ── 2026-12-07 (2) · Soru tekrarı, kimlik, K1/K2, e-posta cevabı ────────────
import {
    soruKonulari, soruTekrariniAt, sorulanlariBirlestir, reklamKoduAt, epostaCevabiniTamamla, denemeMetniMi, kaynakKodu as kodBul,
} from '../supabase/functions/_shared/satis/satis.ts';
import { APP_STORE_TR, DENEME_CEVABI, DUSUNEYIM_CEVABI, EPOSTA_CEVABI, GORUSME_TEYIDI, IPHONE_CEVABI } from '../supabase/functions/_shared/satis/bilgi.ts';

test('sorulan sorular: konu çıkarılır, tekrar eden soru atılır, e-posta + salon adından sonra soru yok', () => {
    assert.deepEqual(soruKonulari('Gelmeyen müşteri can sıkar. Salonunuzun adı ve hangi semtte olduğunuz nedir?').sort(), ['salon_adi', 'sehir']);
    assert.deepEqual(soruKonulari('Salonunuzda en çok hangi hizmetler var: lazer, nail, cilt bakımı, kuaför gibi?'), ['sektor']);
    assert.deepEqual(soruKonulari('TimeFlow hatırlatma gönderir.'), []);
    const birlesik = sorulanlariBirlestir(['ekip'], ['Salonunuzda en çok hangi hizmetler var?', 'Teşekkürler.']);
    assert.deepEqual(birlesik.sort(), ['ekip', 'sektor']);
    // Gerçek konuşma (7 Aralık): hizmet sorusu ikinci kez soruldu
    const cevap = "Teşekkürler, Lili'yi not ettim. Salonunuzda en çok hangi hizmetler var: lazer, nail, cilt bakımı, kuaför gibi?";
    assert.equal(soruTekrariniAt(cevap, ['sektor']), "Teşekkürler, Lili'yi not ettim.");
    assert.equal(soruTekrariniAt(cevap, []), cevap);
    // E-posta + salon adı alındı: bilgi sorusu yok
    assert.equal(soruTekrariniAt('Not ettim. Kaç kişi çalışıyorsunuz?', [], true), 'Not ettim.');
    // Onaylı deneme metnindeki e-posta sorusu korunur
    const deneme = 'Çok güzel. Denemeniz kartsız, 7 gün boyunca ödeme bilgisi istemiyoruz. Hesabınızı açmamız için e-posta adresinizi yazar mısınız? Furkan Bey hesabınızı açıp uygulama linkini buradan gönderecek, kurulumu birlikte yapacaksınız.';
    assert.equal(soruTekrariniAt(deneme, ['eposta'], true), deneme);
    assert.equal(denemeMetniMi(deneme), true);
    // Yalnız tekrar eden sorudan oluşan cevap boş kalmaz
    assert.equal(soruTekrariniAt('Salonunuzun adı nedir?', ['salon_adi']), 'Salonunuzun adı nedir?');
    // "Bu kişi" bloğu
    const m = bilinenlerMetni({ telefon: '1', sorulanlar: ['sektor', 'salon_adi'] }, 'x');
    assert.match(m, /SORDUĞUN sorular \(cevap gelmese de bir daha SORMA\): hizmetler, salon adı/);
    assert.match(m, /Uygun anda öğrenilecek: ekip$|Uygun anda öğrenilecek: ekip\n/);
    const t = bilinenlerMetni({ telefon: '1', eposta: 'a@b.co', salon_adi: 'Lili' }, 'x');
    assert.match(t, /E-posta ve salon adı alındı: YENİ SORU SORMA/);
    assert.doesNotMatch(t, /Uygun anda öğrenilecek/);
    assert.match(KURALLAR, /aynı soruyu İKİ KEZ SORMA/);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /cevap = soruTekrariniAt\(cevap, aday\.sorulanlar, Boolean\(aday\.eposta && aday\.salon_adi\), yenidenSorulabilir\(aday, gelen, botMesajlari\)\)/);
    assert.match(src, /sorulanlariBirlestir\(aday\.sorulanlar, \[cevap\]\)/);
});

test('K1 / K2 reklam kodları: kod okunur, ilk cevapta Merhaba ve kod yok', () => {
    assert.equal(kodBul('Merhaba, bilgi almak istiyorum (K1)'), 'K1');
    assert.equal(kodBul('Denemek istiyorum (K2)'), 'K2');
    assert.equal(kodBul('Merhaba (Kod: S2b)'), 'S2b');
    assert.equal(karsilamaMetni(null, 'K1'), null);
    assert.equal(reklamKoduAt('Merhaba 👋 7 gün kartsız deneme var (K1). Kart istenmez.'), '7 gün kartsız deneme var. Kart istenmez.');
    assert.match(bilinenlerMetni({ telefon: '1', kaynak: 'K1' }, 'x', null, true), /İLK CEVAP · K1 reklamı/);
    assert.match(bilinenlerMetni({ telefon: '1', kaynak: 'K2' }, 'x', null, true), /İLK CEVAP · K2 reklamı/);
    assert.doesNotMatch(bilinenlerMetni({ telefon: '1', kaynak: 'K1' }, 'x', null, false), /İLK CEVAP/);
    assert.match(KURALLAR, /# Reklam kodları \(V2, V1a, V1c, K1, K2, K3A, K3B, K3C, K4/);
});

test('e-posta gelince: saat sözü yok (2026-12-11) + App Store bağlantısı', () => {
    assert.equal(EPOSTA_CEVABI, '*Hesabınızı açıp giriş bilgilerinizi kısa süre içinde buradan gönderiyoruz.*');
    assert.equal(IPHONE_CEVABI, 'iPhone kullanıyorsanız uygulamayı şimdiden indirebilirsiniz:\nhttps://apps.apple.com/tr/app/luera-timeflow/id6816258771?l=tr');
    assert.ok(KURALLAR.includes(`"Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}"`) && KURALLAR.includes(IPHONE_CEVABI));
    assert.match(KURALLAR, /Hesabın ne zaman açılacağına dair saat ya da dakika SÖYLEME/);
    assert.doesNotMatch(KURALLAR + BILGI, /10:00–20:00|15 dakika içinde/);
    assert.equal(epostaCevabiniTamamla('Teşekkürler, aldım.'), `Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\n${IPHONE_CEVABI}`);
    const tam = `Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\n${IPHONE_CEVABI}`;
    assert.equal(epostaCevabiniTamamla(tam), tam);
    // 2026-12-11 telefon testi: model salon adını sordu, bağlantı sona eklenince soru ortada kalmıştı.
    assert.equal(epostaCevabiniTamamla(`Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\nSalonunuzun adı nedir?`),
        `Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\n${IPHONE_CEVABI}\n\nSalonunuzun adı nedir?`);
    assert.equal(epostaCevabiniTamamla('Teşekkürler, aldım.\n\nSalonunuzun adı nedir?'),
        `Teşekkürler, aldım.\n\n${EPOSTA_CEVABI}\n\n${IPHONE_CEVABI}\n\nSalonunuzun adı nedir?`);
    assert.equal(APP_STORE_TR, `${APP_STORE_URL}?l=tr`);
});

// ── 2026-12-08 · Kimlik: ilk cevap tanıtımla, bir kez ─────────────────────────
import { KIMLIK, kimlikDuzelt, kimlikSorusuMu } from '../supabase/functions/_shared/satis/satis.ts';

test('kimlik: her ilk cevap "Merhaba, TimeFlow\'un akıllı asistanıyım." ile başlar (2026-12-11), sonra tekrar etmez', () => {
    assert.equal(KIMLIK, "TimeFlow'un akıllı asistanıyım.");
    const M = "Merhaba, TimeFlow'un akıllı asistanıyım.";
    // Reklamdan da gelse kodsuz da gelse: Merhaba ile, tek tanıtım.
    for (const reklamdan of [true, false]) {
        assert.equal(kimlikDuzelt('Çok güzel. Denemeniz kartsız.', { ilk: true, reklamdan }), `${M} Çok güzel. Denemeniz kartsız.`);
        assert.equal(kimlikDuzelt('Merhaba 👋 TimeFlow\'un akıllı asistanıyım. Çok güzel.', { ilk: true, reklamdan }), `${M} Çok güzel.`);
        assert.equal(kimlikDuzelt("Teşekkürler, TimeFlow'un akıllı asistanıyım. Salonunuzda kaç kişi çalışıyorsunuz?", { ilk: true, reklamdan }),
            `${M} Salonunuzda kaç kişi çalışıyorsunuz?`);
        assert.equal(kimlikDuzelt("Merhaba 👋 TimeFlow'un akıllı asistanıyım.\n\nSize nasıl yardımcı olabilirim?", { ilk: true, reklamdan }),
            `${M} Size nasıl yardımcı olabilirim?`);
    }
    // Reklam kodu ayıklandıktan sonra da (reklamKoduAt baştaki Merhaba'yı atar) selam geri gelir.
    assert.equal(kimlikDuzelt(reklamKoduAt("Merhaba! TimeFlow'un akıllı asistanıyım. Videodaki ekran gerçek (V2)."), { ilk: true, reklamdan: true }),
        `${M} Videodaki ekran gerçek.`);
    // Sonraki mesaj: tanıtım tekrarı atılır, kimlik sorulduysa kalır
    assert.equal(kimlikDuzelt("TimeFlow'un akıllı asistanıyım. Paket seans kendiliğinden düşer.", { ilk: false, reklamdan: true }), 'Paket seans kendiliğinden düşer.');
    const bot = "TimeFlow'un akıllı asistanıyım. Hesabınızı ve kurulumu Furkan Bey bizzat yapıyor.";
    assert.equal(kimlikDuzelt(bot, { ilk: false, reklamdan: true, kimlikSoruldu: kimlikSorusuMu('Bot musunuz?') }), bot);
    assert.equal(kimlikSorusuMu('Gerçek bir insan mısınız'), true);
    assert.equal(kimlikSorusuMu('Paket seanslar karışıyor'), false);
    // Eski kimlik hiç gitmez
    assert.equal(kimlikDuzelt("Teşekkürler, Luera'nın dijital asistanıyım, Furkan Bey adına yazıyorum. Kaç kişisiniz?", { ilk: false, reklamdan: true }), 'Teşekkürler. Kaç kişisiniz?');
    // "Furkan Bey hesabınızı açacak" kalır
    assert.equal(kimlikDuzelt('Furkan Bey hesabınızı açıp giriş bilgilerini buradan gönderecek.', { ilk: false, reklamdan: true }), 'Furkan Bey hesabınızı açıp giriş bilgilerini buradan gönderecek.');
    // "Bu kişi" bloğu
    assert.match(bilinenlerMetni({ telefon: '1', kaynak: 'S2b' }, 'x', null, true), /İLK CEVAP: "Merhaba, TimeFlow'un akıllı asistanıyım\." ile başla/);
    assert.match(bilinenlerMetni({ telefon: '1' }, 'x', null, true), /İLK CEVAP: "Merhaba, TimeFlow'un akıllı asistanıyım\." ile başla/);
    assert.match(bilinenlerMetni({ telefon: '1' }, 'x', null, false), /tanıtım cümlesini TEKRARLAMA/);
    assert.match(bilinenlerMetni({ telefon: '1', kaynak: 'K1' }, 'x', null, true), /İLK CEVAP · K1 reklamı: [^\n]*AYNEN yaz/);
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.equal((src.match(/cevap = kimlikDuzelt\(cevap, \{ ilk: ilkCevap/g) ?? []).length, 2);
});

test('Android (karar 2026-12-11): web paneli tarayıcıdan + ana ekrana; bilgisayar sorusu ve bekleme listesi kalktı', async () => {
    const { ANDROID_CEVABI } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const { SENARYOLAR } = await import('../supabase/functions/_shared/satis/denemeler.ts');
    assert.equal(ANDROID_CEVABI, "Uygulamamız şu an iPhone'da; Android'de ise iki adımda kullanabilirsiniz:\n\n1. Paneli telefonunuzun tarayıcısından açın\n2. \"Ana ekrana ekle\" deyin, uygulama gibi açılsın\n\nHatırlatmalar yine sizin WhatsApp numaranızdan otomatik gider.\n\n7 gün ücretsiz, kart yok. E-postanızı yazın, hesabınız açılsın.");
    const akis = KURALLAR.split('ANDROID KULLANAN')[1].split('"Düşüneyim"')[0];
    assert.ok(akis.includes(`Aynen şunu yaz: "${ANDROID_CEVABI}"`));
    const tum = BILGI + KURALLAR;
    assert.doesNotMatch(tum, /Salonda bilgisayarınız var mı|Android paneli hazır olduğunda|android_bekliyor|Android telefona özel panel/);
    assert.match(BILGI, /Ayrı Android uygulaması \(Google Play\) yok/);
    const ilet = ARACLAR.find((a) => a.name === 'furkana_ilet');
    assert.ok(!ilet.input_schema.properties.sebep.enum.includes('android_bekliyor'));
    // Madde 23: bilgisayardan anlamam
    assert.match(KURALLAR, /bilgisayar gerekmiyor, her şey telefondan; iPhone'da uygulamadan, Android'de tarayıcıdan\. Kurulumu Furkan Bey sizinle birlikte yapar/);
    // Eski kayıtlar için bildirim etiketi duruyor.
    assert.match(devirBildirimi({ telefon: '905551112233', whatsapp_adi: 'Ayşe' }, 'android_bekliyor', 'x').title, /^Android bekliyor: /);
    assert.ok(SENARYOLAR.some((s) => s.ad === 'android'));
    assert.ok(!SENARYOLAR.some((s) => s.ad === 'android_bilgisayar_yok'));
});

test('Fiyat kartı: "KDV dahil" yok (2026-12-11)', () => {
    assert.doesNotMatch(BILGI + KURALLAR, /KDV/);
    assert.match(BILGI, /## Paketler \(aylık; hepsinde randevu sınırı yok\)/);
});

test('Salon olmayanlar (2026-12-11): randevu isteyen müşteriye sabit metin, salonu olmayana tek cümle, belirsizse tek soru', async () => {
    const { MUSTERI_CEVABI } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const { soruKonulari } = await import('../supabase/functions/_shared/satis/satis.ts');
    assert.equal(MUSTERI_CEVABI, "Merhaba, burası salonlar için randevu programı TimeFlow'un hattı. Randevu için lütfen gitmek istediğiniz salonla görüşün. İyi günler dileriz.");
    assert.ok(KURALLAR.includes(`"${MUSTERI_CEVABI}"`));
    assert.match(KURALLAR, /Bir salon sahibi tanıyorsanız bu numarayı iletebilirsiniz\./);
    assert.match(KURALLAR, /"Kendi salonunuz için mi bakıyorsunuz\?"/);
    // İlk cevapta tanıtım eklenmez; reklam kodu ayıklansa da metin aynen gider.
    assert.equal(kimlikDuzelt(MUSTERI_CEVABI, { ilk: true, reklamdan: false }), MUSTERI_CEVABI);
    assert.equal(kimlikDuzelt(reklamKoduAt(MUSTERI_CEVABI), { ilk: true, reklamdan: true }), MUSTERI_CEVABI);
    assert.deepEqual(soruKonulari('Kendi salonunuz için mi bakıyorsunuz?'), ['salon_sahibi']);
});

test('Güvenlik ağı (2026-12-11): 2 dk cevapsız mesaja acil bildirim, mesaj başına bir', async () => {
    const { cevapDurumu, cevapsizBildirimi, CEVAPSIZ_ESIK_MS } = await import('../supabase/functions/_shared/satis/satis.ts');
    assert.equal(CEVAPSIZ_ESIK_MS, 2 * 60_000);
    assert.equal(cevapDurumu([]), 'hic');
    assert.equal(cevapDurumu([{ yon: 'out', metin: '[gitmedi] Merhaba' }]), 'gitmedi');
    assert.equal(cevapDurumu([{ yon: 'out', metin: '[gitmedi] x' }, { yon: 'out', metin: 'Merhaba' }]), 'cevaplandi');
    assert.equal(cevapDurumu([{ yon: 'furkan', metin: 'Ben yazdım' }]), 'cevaplandi');
    const b = cevapsizBildirimi({ ad: 'Örnek Kişi', telefon: '905550000001', kaynak: 'K2', metin: 'Merhaba, bilgi almak istiyorum. (K2)', zaman: '2026-12-11T14:12:00Z', durum: 'hic' });
    assert.equal(b.title, '🔴 Cevapsız mesaj: K2 · 17:12');
    assert.equal(b.priority, 5);
    assert.match(b.message, /❗ Kişiye hiçbir şey gitmedi\./);
    assert.equal(b.click, 'https://wa.me/905550000001');
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /islem === 'cevapsiz'\) return json\(await cevapsizTuru\(admin\)\)/);
    assert.match(src, /\.\.\.\(await cevapsizTuru\(admin\)\)/);
    assert.match(src, /\.in\('tur', \['cevapsiz', 'isle', 'gonderim', 'kayit'\]\)/);
});

test('reklam kodları V2 / V1a / V1c (2026-12-10): okunur, ilk cevap reklama bağlanır, bildirimde Kaynak', async () => {
    const { kodKoku, K_KODLARI, reklamKoduAt, soruKonulari } = await import('../supabase/functions/_shared/satis/satis.ts');
    const { SENARYOLAR } = await import('../supabase/functions/_shared/satis/denemeler.ts');
    assert.equal(kaynakKodu('Merhaba, kartsız deneme hakkında bilgi almak istiyorum. (V2)'), 'V2');
    assert.equal(kaynakKodu('Bilgi alabilir miyim? (V1a)'), 'V1a');
    assert.equal(kaynakKodu('Bilgi (v1C)'), 'V1c');
    assert.equal(kaynakKodu('Merhaba (K1)'), 'K1');
    assert.equal(kaynakKodu('Saat (10:00) uygun'), null);
    // Kök: sürüm eki atılır, V2 kendisi kalır.
    assert.equal(kodKoku('V2'), 'V2');
    assert.equal(kodKoku('A1v2'), 'A1');
    assert.equal(kodKoku('V1a'), 'V1a');
    for (const k of ['V2', 'V1a', 'V1c', 'K1', 'K2']) {
        assert.ok(K_KODLARI.has(k), k);
        assert.equal(karsilamaMetni(null, k), null, k);
        assert.match(bilinenlerMetni({ telefon: '1', kaynak: k }, 'x', null, true), new RegExp(`İLK CEVAP · ${k} reklamı: [^\\n]*AYNEN yaz`));
    }
    // Tanınmayan kod: genel karşılama.
    assert.match(bilinenlerMetni({ telefon: '1', kaynak: 'X9' }, 'x', null, true), /İLK CEVAP: "Merhaba, TimeFlow'un akıllı asistanıyım\."/);
    // Kod cevapta görünmez.
    assert.equal(reklamKoduAt('Merhaba! V2 reklamından gelmişsiniz (V2). Videodaki ekran gerçek.'), 'gelmişsiniz. Videodaki ekran gerçek.');
    assert.doesNotMatch(reklamKoduAt('Videodaki ekran gerçek (V1c).'), /V1c/);
    // Talimat: her kodun sabit metni, bağlantı yok, ortak teklif, reklam konusu dert değil.
    const r = KURALLAR.split('# Reklam kodları (V2, V1a, V1c, K1, K2')[1].split('# Biçim')[0];
    assert.match(r, /- V1c [\s\S]*?\(Bağlantı YOK/);
    assert.doesNotMatch(r, /linkini/);
    assert.match(r, /İlk mesajda fiyat verme/);
    assert.match(r, /Kodu kişiye SÖYLEME, sorma/);
    assert.match(r, /aşağıdaki metni AYNEN yaz/);
    assert.match(r, /Ortak teklif[^\n]*1 gün ve 2 saat önce salonun kendi WhatsApp numarasından otomatik/);
    assert.match(r, /Reklamın konusu kişinin derdi DEĞİLDİR/);
    assert.match(BILGI, /- V2 — 18 sn video/);
    assert.deepEqual(soruKonulari('Şu an hatırlatmaları kim yapıyor?'), ['kullandigi', 'hatirlatma']);
    // Bildirim: "Kaynak: V2"
    const b = devirBildirimi({ telefon: '905551112233', whatsapp_adi: 'Ayşe', kaynak: 'V2' }, 'diger', 'x');
    assert.match(b.message, /📣 Kaynak: V2/);
    for (const ad of ['v2_reklam', 'v1a_reklam', 'v1c_reklam']) assert.ok(SENARYOLAR.some((s) => s.ad === ad), ad);
});

test('Telegram bildirimi (2026-12-11): başlık kalın, HTML kaçışlı, düşük öncelik sessiz, sohbet düğmesi', async () => {
    const { telegramGovdesi } = await import('../supabase/functions/_shared/satis/satis.ts');
    const g = telegramGovdesi({ title: 'Yeni konuşma: A&B <x>', message: '💬 Merhaba\n📞 +90 555', click: 'https://wa.me/905550000001', priority: 2, tags: [] });
    assert.equal(g.parse_mode, 'HTML');
    assert.equal(g.text, '<b>Yeni konuşma: A&amp;B &lt;x&gt;</b>\n💬 Merhaba\n📞 +90 555');
    assert.equal(g.disable_notification, true);
    assert.deepEqual(g.reply_markup, { inline_keyboard: [[{ text: 'Sohbeti aç', url: 'https://wa.me/905550000001' }]] });
    const acil = telegramGovdesi({ title: 'Android bekliyor: Ayşe', message: '', priority: 5, tags: [] });
    assert.equal(acil.disable_notification, false);
    assert.equal(acil.reply_markup, undefined);
    assert.equal(acil.text, '<b>Android bekliyor: Ayşe</b>');
    // Kaynakta: bildirim iki kanala gider, Telegram eksikse sessizce atlanır, zamanlı bildirim yalnız ntfy.
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /Promise\.all\(\[ntfyGonder\(admin, b\), telegramGonder\(admin, b\)\]\)/);
    assert.match(src, /SATIS_TELEGRAM_TOKEN/);
    assert.match(src, /if \(b\.delay\) return false;/);
    assert.match(src, /islem === 'bildirim-deneme'/);
});

test('Hat nöbeti (2026-12-11): kopuk hat yenilenir, 4 saat sessizlikte önlem yenilemesi, konuşma sürerken dokunulmaz', async () => {
    const { hatKarari, hatBildirimi } = await import('../supabase/functions/_shared/satis/satis.ts');
    const S = Date.parse('2026-12-11T18:00:00Z'), dk = 60_000, sa = 60 * dk;
    // Kopuk: hemen yenile; 15 dk içinde ikinci kez değil.
    assert.deepEqual(hatKarari({ durum: 'close', simdi: S, sonGelen: S - dk, sonHareket: S - dk, sonYenileme: null }), { yenile: true, sebep: 'kopuk' });
    assert.deepEqual(hatKarari({ durum: '', simdi: S, sonGelen: null, sonHareket: null, sonYenileme: S - 20 * dk }), { yenile: true, sebep: 'kopuk' });
    assert.equal(hatKarari({ durum: 'connecting', simdi: S, sonGelen: null, sonHareket: null, sonYenileme: S - 5 * dk }).yenile, false);
    // Bağlı ve mesaj akıyor: dokunma.
    assert.equal(hatKarari({ durum: 'open', simdi: S, sonGelen: S - 3 * sa, sonHareket: S - 3 * sa, sonYenileme: null }).yenile, false);
    // 9–11 Aralık olayı: "open" ama iki gündür gelen yok → yenile.
    assert.deepEqual(hatKarari({ durum: 'open', simdi: S, sonGelen: S - 48 * sa, sonHareket: S - 47 * sa, sonYenileme: null }), { yenile: true, sebep: 'sessizlik' });
    // Sessiz ama 4 saat içinde zaten yenilendi → bekle.
    assert.equal(hatKarari({ durum: 'open', simdi: S, sonGelen: S - 9 * sa, sonHareket: S - 9 * sa, sonYenileme: S - 2 * sa }).yenile, false);
    // Sessiz ama bot az önce yazdı (konuşma sürüyor) → bekle.
    assert.equal(hatKarari({ durum: 'open', simdi: S, sonGelen: S - 5 * sa, sonHareket: S - 5 * dk, sonYenileme: null }).yenile, false);
    const b = hatBildirimi('close');
    assert.equal(b.priority, 5);
    assert.match(b.message, /Bağlı cihazlar/);
    // Kaynakta: nöbet zamanlayıcıda bekçiden önce koşar; uyarı saatte en fazla bir.
    const src = readFileSync(new URL('../supabase/functions/luera-satis/index.ts', import.meta.url), 'utf8');
    assert.match(src, /\.\.\.\(await hatNobeti\(admin, a\)\), \.\.\.\(await bekciTuru\(admin, a\)\)/);
    assert.match(src, /instance\/restart\/\$\{a\.instance\}/);
    assert.match(src, /HAT_UYARI_ARASI_MS/);
});

test('Reklam kodlarının ilk cevapları (Furkan\'la birlikte yazıldı, 2026-12-11): sabit, aynen gider', async () => {
    const { ILK_CEVAPLAR } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const { bilinenlerMetni, kimlikDuzelt, reklamKoduAt } = await import('../supabase/functions/_shared/satis/satis.ts');
    const BEK = {
        V2: "Merhaba, TimeFlow'un akıllı asistanıyım. Videoda gördüğünüz ekran gerçek TimeFlow: randevuyu yazıyorsunuz, hatırlatmayı 1 gün ve 2 saat önce sizin WhatsApp numaranızdan otomatik gönderiyor. Gelemeyecek müşteri \"Hayır\" yazınca o saat önceden boşalıyor.\n\n7 gün ücretsiz deneyebilirsiniz; kart istemiyoruz, hesabınızı açıp kurulumu biz yapıyoruz. Denerken keşfedeceğiniz 15'ten fazla özellik daha var 🎁\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        V1a: "Merhaba, TimeFlow'un akıllı asistanıyım. Her akşam tek tek aramanıza gerek yok, hatırlatmayı TimeFlow gönderiyor.\n\n• 1 gün ve 2 saat önce WhatsApp'tan, otomatik\n• Gelmeyecek müşterinin saati önceden boşalır\n• Asistan mesajlara gece gündüz cevap verir\n• İşlem bitince sıradaki randevu daveti gider\n• Ve denerken keşfedeceğiniz 15'ten fazla özellik daha 🎁\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        V1c: "Merhaba, TimeFlow'un akıllı asistanıyım. Çok basit: 7 gün ücretsiz, kart bilgisi istemiyoruz. Hesabınızı açıyor, kurulumu yapıyoruz.\n\n• Hatırlatmalar 1 gün ve 2 saat önce WhatsApp'tan otomatik gider\n• Asistan gece gündüz mesajlara cevap verir, randevuyu takviminize yazar\n• 7 gün sonunda otomatik ödeme yok\n• Ve denerken keşfedeceğiniz 15'ten fazla özellik daha 🎁\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        K1: "Merhaba, TimeFlow'un akıllı asistanıyım. Hemen başlayalım: 7 gün ücretsiz, kart bilgisi istemiyoruz. Hesabınızı açıyor, kurulumu yapıyoruz.\n\n• Görseldeki Akış ekranı: kim geldi, kim işlemde, kim bekliyor, tek bakışta\n• Hatırlatmalar 1 gün ve 2 saat önce WhatsApp'tan otomatik gider\n• Ve denerken keşfedeceğiniz 15'ten fazla özellik daha 🎁\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        K2: "Merhaba, TimeFlow'un akıllı asistanıyım. Hatırlatmayı TimeFlow, randevudan 1 gün ve 2 saat önce salonunuzun kendi WhatsApp numarasından otomatik gönderiyor.\n\n• Müşteri \"Evet\" ya da \"Hayır\" yazar; gelmeyecekse saat önceden boşalır\n• Cevap vermeyen müşteriye kısa bir \"gelebilecek misiniz?\" mesajı gider\n• Ve denerken keşfedeceğiniz 15'ten fazla özellik daha 🎁\n\n7 gün ücretsiz, kart istemiyoruz.\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        K3A: "Merhaba, TimeFlow'un akıllı asistanıyım. Siz randevuyu yazıyorsunuz, TimeFlow hatırlatmayı 1 gün ve 2 saat önce kendi WhatsApp numaranızdan gönderiyor.\n\n7 gün ücretsiz deniyorsunuz, kart istemiyoruz.\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        K3B: "Merhaba, TimeFlow'un akıllı asistanıyım. Siz randevuyu yazıyorsunuz, TimeFlow hatırlatmayı 1 gün ve 2 saat önce kendi WhatsApp numaranızdan gönderiyor.\n\n7 gün ücretsiz deniyorsunuz, kart istemiyoruz.\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        K3C: "Merhaba, TimeFlow'un akıllı asistanıyım. Siz randevuyu yazıyorsunuz, TimeFlow hatırlatmayı 1 gün ve 2 saat önce kendi WhatsApp numaranızdan gönderiyor.\n\n7 gün ücretsiz deniyorsunuz, kart istemiyoruz.\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
        K4: "Merhaba, TimeFlow'un akıllı asistanıyım. Kurucu salon fiyatımız kişi sayısına göre değişiyor, size uyanı hemen söyleyeyim.\n\nSalonunuz hangi alanda, kaç kişi çalışıyorsunuz?",
    };
    BEK.SITE = BEK.K4; // web sitesindeki WhatsApp bağlantısı (2026-12-28)
    assert.deepEqual({ ...ILK_CEVAPLAR }, BEK);
    for (const [kod, metin] of Object.entries(BEK)) {
        assert.ok(KURALLAR.includes(`"${metin}"`), kod);
        assert.ok(bilinenlerMetni({ telefon: '1', kaynak: kod }, 'x', null, true).includes(metin), kod);
        // Cevap süzgeçlerinden (kod ayıklama + kimlik) metin olduğu gibi çıkar.
        assert.equal(kimlikDuzelt(reklamKoduAt(metin), { ilk: true, reklamdan: true }), metin, kod);
        assert.doesNotMatch(metin, /10 dakika|bir gün önce|KDV|satin-al/, kod);
    }
    // 2026-12-25: ek özellik kuralı kalktı (kısa cevap), "neler var" en çok 4 madde.
    assert.doesNotMatch(KURALLAR, /EK ÖZELLİK/);
    assert.match(KURALLAR, /"NELER VAR\?"[^\n]*en çok 4/);
});

test('Sabit cevaplar (2026-12-11): biçimli, emojisiz, deneme tanınır, görüşme kartı', async () => {
    const { ANDROID_CEVABI } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    const { denemeMetniMi } = await import('../supabase/functions/_shared/satis/satis.ts');
    assert.equal(DENEME_CEVABI, 'Çok güzel, denemenizi hazırlıyoruz.\n\n✓ 7 gün ücretsiz, kart bilgisi yok\n✓ Hesabınızı Furkan Bey açar, giriş bilgileri buraya gelir\n✓ Kurulumu birlikte yapıyorsunuz\n\nBaşlamak için e-posta adresinizi yazar mısınız?');
    assert.equal(DUSUNEYIM_CEVABI, 'Tabii, acele yok.\n\nDeneme kartsız olduğu için *kullanırken de düşünebilirsiniz*. Kurucu salon fiyatı ilk 10 salon için geçerli.\n\nHazır olduğunuzda "başlayalım" yazmanız yeterli.');
    assert.equal(GORUSME_TEYIDI, 'Harika, görüşmenizi ayarladım.\n\n*[tarih ay gün-adı] · [saat]*\nFurkan Bey sizi bu numaradan arayacak. Sorularınızı cevaplayacak, isterseniz hesabınızı da telefonda birlikte açacaksınız.\n\nSaat değişirse buraya yazmanız yeterli.');
    // Deneme bildirimi: yeni metin de, eski metin de (geçmiş konuşmalar) tanınır.
    assert.equal(denemeMetniMi(DENEME_CEVABI), true);
    assert.equal(denemeMetniMi(`Merhaba, TimeFlow'un akıllı asistanıyım. ${DENEME_CEVABI}`), true);
    assert.equal(denemeMetniMi('Çok güzel. Denemeniz kartsız, 7 gün boyunca ödeme bilgisi istemiyoruz.'), true);
    assert.equal(denemeMetniMi('İsterseniz denemenizi hemen açalım, kart gerekmiyor.'), false);
    // Görüşme yalnız kişi isterse; kalıp kurallarda, gizli numarada "bu numaradan" yerine numara.
    assert.ok(KURALLAR.includes(`"${GORUSME_TEYIDI}"`));
    assert.match(KURALLAR, /GÖRÜŞME İSTEYEN \(yalnız kişi KENDİSİ görüşmek ya da aranmak isterse\)/);
    assert.match(KURALLAR, /Kişi sonradan saati değiştirirse/);
    assert.match(KURALLAR, /"\[numara\] numarasından"/);
    assert.doesNotMatch(KURALLAR, /Görüşmek üzere/);
    // Emoji yok (onaylı ilk cevaplardaki 🎁 hariç).
    assert.match(KURALLAR, /Emoji KULLANMA/);
    for (const m of [ANDROID_CEVABI, DENEME_CEVABI, DUSUNEYIM_CEVABI, GORUSME_TEYIDI, EPOSTA_CEVABI, IPHONE_CEVABI]) {
        assert.doesNotMatch(m, /\p{Extended_Pictographic}/u, m);
    }
    // Dert cevapları (2026-12-25): tek cümle + kapanış, başka bir şey yok.
    const ornek = KURALLAR.split('# ONAYLI ÖRNEK CEVAPLAR')[1].split('# Salon sahibi olmayanlar')[0].split(/\n\[/).slice(2);
    assert.equal(ornek.length, 13);
    for (const o of ornek) {
        const [cumle, kapanis] = o.split('\n→ ')[1].trim().split('\n\n');
        assert.equal(kapanis, KAPANIS);
        assert.equal((cumle.match(/[.!?](?:\s|$)/g) ?? []).length, 1, cumle);
        assert.ok(cumle.length < 170, cumle);
    }
});

// ── 2026-12-23 · telefon denemesinden düzeltmeler ───────────────────────────
test('turMetni: baştan yazılan aynı cevap ikinci kez gitmez (gerçek deneme, defter)', () => {
    const bir = "Defterinizi atmanız gerekmiyor. Müşteri listenizin aktarımı bizden, kurulumda Furkan Bey de defterdeki müşterileri ve randevuları nasıl gireceğinizi sizinle birlikte yapar.\n\nİsterseniz bir hafta defterle TimeFlow'u yan yana kullanır, geçişi rahat yaparsınız. Aktarım için size buradan yazacağız.\n\nİsterseniz denemenizi hemen açalım, kart gerekmiyor.";
    const iki = "Defterinizi atmanız gerekmiyor. Müşteri listenizin aktarımı bizden. Kurulumda Furkan Bey, defterdeki müşterileri ve randevuları nasıl gireceğinizi sizinle birlikte yapar.\n\nİsterseniz bir hafta defterle TimeFlow'u yan yana kullanırsınız. Aktarım için size buradan yazacağız.\n\nİsterseniz denemenizi hemen açalım, kart gerekmiyor.";
    assert.equal(turMetni([bir, iki]), bir);
    assert.equal(turMetni([bir, `${iki}\n\nSalonunuzda kaç kişi çalışıyor?`]), `${bir}\n\nSalonunuzda kaç kişi çalışıyor?`);
    // Farklı içerik korunur.
    const fark = 'Personel cirosunu göremez; her çalışanın kendi uygulaması ve kendi şifresi olur.';
    assert.equal(turMetni([bir, fark]), `${bir}\n\n${fark}`);
});

test('K4 / K3A / K3B / K3C: kod tanınır, kaynak alanına yazılacak biçim', () => {
    assert.equal(kaynakKodu('Merhaba, kurucu salon fiyatı için yazıyorum. (Kod K4)'), 'K4');
    assert.equal(kaynakKodu('Merhaba, kurucu salon fiyatı için yazıyorum. (Kod: K4)'), 'K4');
    for (const k of ['K3A', 'K3B', 'K3C']) {
        assert.equal(kaynakKodu(`Merhaba, hatırlatma için yazıyorum. (Kod: ${k})`), k);
        assert.equal(kaynakKodu(`merhaba (${k.toLowerCase()})`), k);
        assert.equal(karsilamaMetni(null, k), null, k);
    }
    assert.equal(reklamKoduAt('Fiyatımız 499 TL (Kod: K4). Hatırlatma (K3A) gider.'), 'Fiyatımız 499 TL. Hatırlatma gider.');
});

test('sabit ilk cevap: yalnız reklamın hazır mesajı ya da yalın fiyat sorusu', async () => {
    const { hazirIlkCevap } = await import('../supabase/functions/_shared/satis/satis.ts');
    const { FIYAT_CEVABI, ILK_CEVAPLAR } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    for (const [m, k] of [['Merhaba, kurucu salon fiyatı için yazıyorum. (Kod: K4)', 'K4'], ['Merhaba (K4)', 'K4'], ['Fiyat nedir?', null], ['Merhaba, aylık ne kadar?', null], ['İyi günler, fiyat bilgisi alabilir miyim', null], ['Ücreti ne kadar', null]]) assert.equal(hazirIlkCevap(m, k), FIYAT_CEVABI, m);
    assert.equal(hazirIlkCevap('Merhaba, hatırlatma için yazıyorum. (Kod: K3B)', 'K3B'), ILK_CEVAPLAR.K3B);
    for (const [m, k] of [['Merhaba', null], ['Ücretsiz mi', null], ['Lazer fiyatları ne kadar', null], ['Cilt bakımı fiyatı nedir', null], ['3 kişiyiz fiyat nedir (Kod: K4)', 'K4'], ['Android var mı? (Kod: K4)', 'K4'], ['Fiyat nedir? (V2)', 'V2'], ['[görsel]', null], ['Merhaba yarın için fiyat', null]]) assert.equal(hazirIlkCevap(m, k), null, m);
});

test('eski teklif cevaba sızarsa yakalanır; daha önce alan sorarsa serbest', async () => {
    const { eskiTeklifMi, eskiTeklifiAt } = await import('../supabase/functions/_shared/satis/satis.ts');
    const { FIYAT_CEVABI, ILK_CEVAPLAR, DEFTER_CEVABI, DUSUNEYIM_CEVABI: D } = await import('../supabase/functions/_shared/satis/bilgi.ts');
    assert.equal(eskiTeklifMi('*Ekip paketi*\n~1.299 TL~ → *649,50 TL*/ay (ilk 2 ay, ANKARA50)'), true);
    assert.equal(eskiTeklifMi('Ayda ~1.299 TL~ 799 TL', 'indirim var mı'), true);
    assert.equal(eskiTeklifMi("ANKARA50 31 Aralık 2026'ya kadar geçerli.", 'ankara50 almıştım'), false);
    for (const m of [...Object.values(ILK_CEVAPLAR), DEFTER_CEVABI, D]) assert.equal(eskiTeklifMi(m), false, m.slice(0, 60));
    assert.equal(eskiTeklifiAt('Ekip paketi size uygun.\n~1.299 TL~ → *649,50 TL*/ay'), 'Ekip paketi size uygun.');
    assert.equal(eskiTeklifiAt('İlk 2 ay %50 indirim'), FIYAT_CEVABI);
});

// ── 2026-12-25 · Furkan'ın listesi: sıra, tek fiyat, ödeme bağlantısı ────────
import * as S from '../supabase/functions/_shared/satis/satis.ts';
import * as B from '../supabase/functions/_shared/satis/bilgi.ts';
import { eskiDefterKoku } from './yardimci/eski-defter-akisi.mjs';
// 27 Aralık'taki defter akışı (bot fotoğraf ister) RAFTA: silme düzeni kurulunca dönecek, o yüzden sınanmaya devam eder.
const EB = await import(`${eskiDefterKoku}satis/bilgi.ts`), ES = await import(`${eskiDefterKoku}satis/satis.ts`);

test('sıra: tür + kişi → hatırlatma → tek cümle → kapanış', () => {
    const akis = KURALLAR.split("# Akış (Furkan Bey'in sırası")[1].split('KATALOG')[0];
    const yer = [B.TUR_KISI_SORUSU, B.HATIRLATMA_SORUSU, 'TEK CÜMLELİK ÇÖZÜM', B.KAPANIS].map((x) => akis.indexOf(x));
    assert.ok(yer.every((x, i) => x > 0 && (i === 0 || x > yer[i - 1])), String(yer));
    assert.equal(B.HATIRLATMA_SORUSU, 'Hatırlatmayı şu an nasıl yapıyorsunuz?');
    // Araçtan sonra yazılan kapanış ve hatırlatma sorusu kaybolmaz.
    assert.equal(turMetni(['TimeFlow bunu sizin yerinize yapar.', B.KAPANIS]), `TimeFlow bunu sizin yerinize yapar.\n\n${B.KAPANIS}`);
    assert.equal(turMetni(['', B.HATIRLATMA_SORUSU]), B.HATIRLATMA_SORUSU);
    // Kapanış e-posta ister: gelen adres kaydedilsin diye "soruldu" sayılır.
    assert.ok(sorulanlariBirlestir([], [B.KAPANIS]).includes('eposta'));
});

test('kişi sayısı: fiyat sorulduysa ya da yarım cevaplandıysa yeniden sorulur, başka zaman sorulmaz', () => {
    const bot = [`Merhaba. ${B.TUR_KISI_SORUSU}`];
    const y = (a, gelen, m = bot) => S.yenidenSorulabilir({ telefon: '1', ...a }, gelen, m);
    assert.deepEqual(y({}, 'fiyat nedir'), ['ekip']);
    assert.deepEqual(y({ sektor: 'nail' }, 'nail yapıyorum'), ['ekip']);
    assert.deepEqual(y({ sektor: 'nail' }, 'nail', [...bot, 'Kaç kişi çalışıyorsunuz?']), []);
    assert.deepEqual(y({ ekip: '3 kişi' }, '3 kişiyiz'), ['sektor']);
    assert.deepEqual(y({ ekip: '3 kişi', sektor: 'nail' }, 'fiyat nedir'), []);
    assert.deepEqual(y({}, 'merhaba'), []);
    assert.equal(soruTekrariniAt(B.FIYAT_CEVABI, ['ekip', 'sektor'], false, ['ekip']), B.FIYAT_CEVABI);
    assert.doesNotMatch(soruTekrariniAt(B.FIYAT_CEVABI, ['ekip', 'sektor']), /kaç kişi/);
});

test('fiyat: Furkan\'a bırakılmaz, tek fiyat söylenir', () => {
    assert.ok(S.fiyatSorusuMu('Aylık ne kadar?') && S.fiyatSorusuMu('Ücreti nedir') && !S.fiyatSorusuMu('Ücretsiz mi'));
    assert.match(S.fiyatNotu('Fiyat için Furkan Bey size buradan dönecek.', 'fiyat nedir'), /Furkan Bey'e bırakma/);
    assert.match(S.fiyatNotu('Tek kişi 499 TL, ekip 799 TL.', 'fiyat nedir'), /birden çok/);
    assert.equal(S.fiyatNotu('Size *Ekip* paketi uygun: ayda *799 TL*. İlk 10 salona, aylık pakette, 12 ay sabit.', 'fiyat nedir'), null);
    assert.equal(S.fiyatNotu('İşletme 1.199 TL, Ekip 799 TL.', 'işletme paketi ne kadar'), null);
    assert.equal(S.fiyatNotu('Bunu Furkan Bey\'e ilettim, size buradan dönecek.', 'şube desteği var mı'), null);
});

test('ödeme bağlantısı: Furkan\'ın verdiği üç adres, plans.ts kodları; talimatta hiç yok', () => {
    const t = 'https://timeflow.lueratech.com/satin-al?plan=';
    assert.deepEqual(B.ODEME, {
        baslangic: { kod: 'KURUCU499', baglanti: `${t}baslangic&cycle=monthly&kod=KURUCU499` },
        pro: { kod: 'KURUCU799', baglanti: `${t}pro&cycle=monthly&kod=KURUCU799` },
        isletme: { kod: 'KURUCU1199', baglanti: `${t}isletme&cycle=monthly&kod=KURUCU1199` },
    });
    assert.doesNotMatch(KURALLAR + BILGI + JSON.stringify(ARACLAR), /satin-al\?|KURUCU\d/);
    for (const p of ['baslangic', 'pro', 'isletme']) {
        const m = B.odemeMetni(p);
        assert.equal(m.match(/satin-al\?/g).length, 1);
        assert.ok(m.indexOf('/login') < m.indexOf('satin-al?'), 'önce giriş');
        assert.ok(m.includes(`*${B.ODEME[p].kod}*`));
        assert.ok(!S.odemeGizle(m).includes('satin-al') && S.odemeGizle(m).includes(S.ODEME_YERI));
    }
    // Modelin kendi yazdığı bağlantı ve kod gönderilmez.
    assert.equal(S.odemeyiAt('Tabii.\nhttps://timeflow.lueratech.com/satin-al?plan=pro\nKodunuz KURUCU799'), 'Tabii.');
    assert.equal(S.odemeyiAt(`Tabii.\n${S.ODEME_YERI}`), 'Tabii.');
});

test('uyan paket: önerilen ya da kişi sayısı; belli değilse sorulur', () => {
    const p = (ekip, onerilen_paket) => S.uyanPaket({ telefon: '1', ekip, onerilen_paket });
    for (const e of ['tek başıma', 'tek başına', 'sadece ben', '1 kişi', 'yalnız çalışıyorum']) assert.equal(p(e), 'baslangic', e);
    for (const e of ['2 kişi', '3 kişiyiz', 'üç kişiyiz', 'iki kişi', 'ben ve 1 personelim', 'tek çalışanım var', '10 kişi']) assert.equal(p(e), 'pro', e);
    for (const e of [null, '', 'kalabalık']) assert.equal(p(e), null, String(e));
    assert.equal(p('4 kişi', 'Tek kişilik'), 'baslangic');
    assert.equal(p(null, 'İşletme'), 'isletme');
});

test('deneme bitişi: bugün / yarın, tek bağlantı ya da kişi sayısı sorusu', () => {
    const simdi = Date.parse('2026-12-28T08:00:00Z');
    const a = S.denemeBitisMetni({ telefon: '1', ekip: '3 kişi' }, Date.parse('2026-12-28T15:00:00Z'), simdi);
    assert.match(a, /bugün bitiyor/);
    assert.match(a, /plan=pro&cycle=monthly&kod=KURUCU799/);
    const b = S.denemeBitisMetni({ telefon: '1' }, Date.parse('2026-12-29T07:00:00Z'), simdi);
    assert.match(b, /yarın bitiyor/);
    assert.match(b, /kaç kişi çalışıyorsunuz\?$/);
    assert.doesNotMatch(b, /satin-al/);
});

// ── 2026-12-27 · Şablon gibi konuşmasın: önce sorulan cevaplanır ─────────────
test('bütün fiyatlar: açıkça istenirse üç paket, "fiyatlar hakkında bilgi" diyene yine tek fiyat', () => {
    for (const g of ['Tüm fiyat listesini merak ediyorum', 'fiyat listesi atar mısınız', 'bütün fiyatları yazın', 'paketler neler', 'paketleriniz nelerdir', 'diğer paketler ne kadar', 'başka paket var mı', 'hangi paketler var']) {
        assert.equal(S.tumFiyatlarMi(g), true, g);
        assert.equal(S.fiyatNotu(B.FIYAT_LISTESI, g), null, g);
    }
    for (const g of ['Fiyatlar hakkında bilgi alabilir miyim', 'fiyat ne kadar', 'aylık ücret nedir', 'paketli müşterilerin seansı karışıyor', 'bütün paketli müşteriler']) {
        assert.equal(S.tumFiyatlarMi(g), false, g);
    }
    assert.match(S.fiyatNotu(B.FIYAT_LISTESI, 'Fiyatlar hakkında bilgi alabilir miyim'), /birden çok/);
    assert.equal(S.fiyatNotu('Stüdyonuz 499 TL, kuaför 799 TL.', 'benim stüdyom var eşimin de kuaförü var ne öderiz'), null);
    assert.equal(B.FIYAT_LISTESI, '• Tek kişilik: *499 TL*\n• Ekip: *799 TL*\n• İşletme: *1.199 TL*\n\nAylık fiyatlar, ilk 10 salona 12 ay sabit.');
    assert.ok(KURALLAR.includes(`Liste: "${B.FIYAT_LISTESI}"`));
});

test('önce sorulan cevaplanır: düşünme sırası, akış dışı örnekler, deneme bitince', () => {
    assert.match(KURALLAR, /Kişi TAM OLARAK ne sordu ya da ne istedi\? İlk cümlen onun cevabı olsun/);
    assert.match(KURALLAR, /Aynı cümleyi, aynı açılışı ve aynı özelliği ikinci kez yazma/);
    assert.match(KURALLAR, /"aynen yaz" denen metinler kelimesi kelimesine yazılır/);
    assert.match(KURALLAR, /bilgi sorusunun altına kapanışı yapıştırma/);
    for (const k of ['[Bütün fiyatlar]', '[Deneme bitince]', '[Mesaja bakmayan müşteri]', '[Aynı şeyi söylüyorsun]']) assert.ok(KURALLAR.includes(k), k);
    assert.match(BILGI, /Deneme bitince: otomatik ödeme yok, para çekilmez\. Girilen hiçbir şey SİLİNMEZ/);
    assert.match(BILGI, /Bana yeni müşteri getirir mi\? Hayır/);
    assert.match(BILGI, /WhatsApp numaram kapanır mı\? Garanti VERME/);
});

test('Furkan\'ın düzeltmeleri (2026-12-27): paket, mesaj türleri, davet, sonuç sözü, deneme bitince', () => {
    const hepsi = BILGI + KURALLAR;
    // Örnek cevaplar: "→" ile başlayan paragraflar; yasak sözler yalnız kural olarak anılabilir.
    const ornekler = KURALLAR.split('# AKIŞIN DIŞINDAKİ SORULAR')[1].split('# Salon sahibi olmayanlar')[0];
    for (const y of [/çıkarır/, /kavga/, /üzülür/i, /artırır/, /yalnız siz kullanacak/, /yalnızca iki mesaj/i, /toplu/i]) assert.doesNotMatch(ornekler, y);
    assert.doesNotMatch(hepsi, /önlemesi bile kendini çıkarır|randevudan önce iki mesaj;/);
    assert.ok(ornekler.includes('Haklısınız, küçük salonda rakam önemli. Boş geçen bir randevunun size kaça mal olduğunu en iyi siz bilirsiniz.'));
    assert.ok(ornekler.includes('Önce 7 gün ücretsiz deneyin, kart yok; işinize yaramazsa almazsınız.'));
    assert.ok(ornekler.includes('Haklı bir endişe. Hattın hiç kapanmayacağına garanti veremem.'));
    assert.match(ornekler, /geri gelmesini kolaylaştırır/);
    // İlgi gösterene davet; kısa davet, önceki mesaj kapanışlı olsa da silinmez
    assert.match(KURALLAR, /çözümü söyledikten sonra BİR KEZ, bir de kişi ilgi gösterdiğinde MUTLAKA/);
    const ilgi = 'İlk hatırlatmanın gittiğini kendiniz görün. E-postanızı yazın, hesabınız açılsın.';
    assert.ok(ornekler.includes('E-postanızı yazın, hesabınız açılsın.'));
    assert.equal(kapanisTekrariniAt(ilgi, `Çözüm.\n\n${KAPANIS}`), ilgi);
    // Tek cihaz: online sayfa ve asistan cihazı bilene kadar sınır söylenir
    assert.ok(ornekler.includes('Online randevu sayfasından, telefon uygulamasından ve akıllı asistandan gelen randevularda cihazı şimdilik sizin kontrol etmeniz gerekir.'));
    assert.ok(!ornekler.includes('baştan bilin'));
    // Deneme bitince duran her şey
    const bitince = BILGI.split('- Deneme bitince:')[1].split('\n')[0];
    for (const k of ['yeni kayıt ve değişiklik', 'hatırlatmaları', 'akıllı asistan', 'online randevu sayfası', 'personel uygulaması']) assert.ok(bitince.includes(k), k);
});

test('RAFTAKİ akış: defter fotoğrafı hesaptan sonra istenir; silme sözü verilmez (Furkan, 2026-12-27)', () => {
    assert.equal(EB.DEFTER_CEVABI, 'Hesabınız açılınca defterinizin fotoğrafını gönderin, ilk 300 müşterinizi biz girelim. Yalnız isim ve telefonu alırız.');
    assert.equal(EB.DEFTER_HATIRLATMA, 'Defterinizin fotoğrafını buradan gönderebilirsiniz.');
    // Silme çalışınca açılacak cümle hazır, ama anahtar kapalı.
    assert.equal(EB.FOTO_SILME_CALISIYOR, false);
    assert.equal(EB.defterSiniri(true), 'Yalnız isim ve telefonu alırız, işimiz bitince fotoğrafı sileriz.');
    const hepsi = EB.KURALLAR + EB.BILGI;
    assert.ok(!/fotoğrafı sileriz/i.test(hepsi));
    assert.ok(hepsi.includes(`"${EB.DEFTER_CEVABI}" ve ayrı paragrafta "${EB.EPOSTA_ISTEGI}"`));
    assert.match(hepsi, /Hesap açılmadan fotoğraf İSTEME/);
    assert.match(hepsi, /SİLİNECEĞİNE dair söz VERME/);
    for (const m of [EB.DEFTER_CEVABI, EB.DEFTER_HESAPLI, EB.DEFTER_ALINDI, EB.HESAPSIZ_FOTO, EB.FOTO_BELIRSIZ, EB.DEFTER_HATIRLATMA]) assert.equal(ES.silmeSozuMu(m), false, m);
});

test('silmeSozunuAt: "fotoğrafı sileriz" sözü kişiye gitmez, başka silme cümleleri kalır', () => {
    for (const m of ['İşimiz bitince fotoğrafı sileriz.', 'Fotoğraflar 7 gün içinde silinir.', 'Defterinizin sayfalarını sonra siliyoruz.', 'Görselleri saklamıyoruz.', 'Fotoğrafları imha ediyoruz.']) {
        assert.equal(S.silmeSozuMu(m), true, m);
        assert.equal(S.silmeSozunuAt(`Yalnız isim ve telefonu alırız. ${m}\n\nE-postanızı yazın.`), 'Yalnız isim ve telefonu alırız.\n\nE-postanızı yazın.', m);
        assert.match(S.silmeSozunuAt(m), /Furkan Bey size buradan dönecek/);
        assert.equal(S.silmeSozunuAt(m, true), m, 'anahtar açılınca serbest');
    }
    for (const m of ['Deneme bitince kayıtlarınız silinmez.', 'Hesabınızı silerseniz veriler de silinir.', 'Fotoğrafı buradan gönderin.']) assert.equal(S.silmeSozunuAt(m), m);
});

test('RAFTAKİ akış: defterFotografi: konuşmadan anlar; ekran görüntüsünü defter saymaz', () => {
    const bot = (content) => ({ role: 'assistant', content });
    const kisi = (content) => ({ role: 'user', content });
    const f = ES.defterFotografi;
    assert.equal(f('[görsel]', [bot(EB.DEFTER_CEVABI)]), 'kesin');
    assert.equal(f('[görsel]\n[görsel]', [bot(EB.DEFTER_HESAPLI)]), 'kesin');
    assert.equal(f('[görsel]', [bot(EB.DEFTER_ALINDI)]), 'kesin', 'ikinci sayfa');
    assert.equal(f('[görsel]', [kisi('defterimin resmini atıyorum'), bot('Tamam.')]), 'kesin');
    assert.equal(f('defterim bu\n[görsel]', []), 'kesin');
    // Yalnız hesap açılışındaki hatırlatmanın ardından: ne olduğu belirsiz.
    assert.equal(f('[görsel]', [bot(`Hesabınız hazır.\n\n${EB.DEFTER_HATIRLATMA}`)]), 'belki');
    assert.equal(f('[görsel]', [bot(EB.FOTO_BELIRSIZ)]), 'belki');
    // Araya başka konu girdiyse ya da yazıyla geldiyse modele gider.
    assert.equal(f('[görsel]', [bot(EB.DEFTER_HATIRLATMA), kisi('giriş yapamıyorum'), bot('Ne yazıyor?')]), 'yok');
    assert.equal(f('bu ekran çıkıyor\n[görsel]', [bot(EB.DEFTER_HATIRLATMA)]), 'yok');
    assert.equal(f('defterim bu, kaç günde biter?\n[görsel]', []), 'yok');
    assert.equal(f('[görsel]', [kisi('Randevuları defterde tutuyoruz'), bot('Anladım.')]), 'yok');
    for (const g of ['[çıkartma]', '[sesli mesaj]', 'defter']) assert.equal(f(g, [bot(EB.DEFTER_CEVABI)]), 'yok', g);
});

test('musteriBilgisiMi: fotoğraf altındaki telefon, borç, sağlık yazısı tanınır; olağan soru kalır', () => {
    for (const m of ['Ayşe 0500 000 00 00', 'Ayşe borcu 300', 'Zeynep alerjisi var', 'hamile, lazer yok', 'Elif alacağı 500 TL']) assert.equal(S.musteriBilgisiMi(m), true, m);
    for (const m of ['', 'bu ekran çıkıyor', 'defterim bu', 'fiyat 799 mu?', 'Merhaba (Kod: K1)']) assert.equal(S.musteriBilgisiMi(m), false, m);
});

// ── 2026-12-28 · reklam açılıyor, silme düzeni yok: bot fotoğraf istemez ─────
test('defter: bot kimseden fotoğraf istemez, "Furkan size buradan yazacak" der', () => {
    assert.equal(B.DEFTER_FOTOGRAFI_ISTE, false);
    assert.equal(B.DEFTER_CEVABI, 'Hesabınız açılınca ilk 300 müşterinizi sisteme biz girelim. Bunun için Furkan size buradan yazacak.');
    assert.equal(B.DEFTER_HESAPLI, 'İlk 300 müşterinizi sisteme biz girelim. Bunun için Furkan size buradan yazacak.');
    assert.equal(B.FOTO_ILETILDI, "Teşekkürler, Furkan'a iletiyorum, size buradan yazacak.");
    const hepsi = KURALLAR + B.BILGI;
    assert.ok(hepsi.includes(`"${B.DEFTER_CEVABI}" ve ayrı paragrafta "${B.EPOSTA_ISTEGI}"`));
    assert.match(hepsi, /fotoğrafını kimseden İSTEME/);
    assert.match(hepsi, /defterinin fotoğrafını da isteme/);
    assert.match(hepsi, /SİLİNECEĞİNE dair söz VERME/);
    for (const x of [B.DEFTER_HATIRLATMA, B.HESAPSIZ_FOTO, B.DEFTER_ALINDI, B.FOTO_BELIRSIZ, EB.DEFTER_CEVABI, EB.DEFTER_HESAPLI]) assert.ok(!hepsi.includes(x), x);
    for (const m of [B.DEFTER_CEVABI, B.DEFTER_HESAPLI, B.FOTO_ILETILDI]) assert.equal(S.silmeSozuMu(m), false, m);
});

test('gelenFotograf: sade fotoğraf sabit cevaba, yazılı olan modele; içine bakılmaz', () => {
    for (const g of ['[görsel]', '[görsel]\n[görsel]', 'defterim bu\n[görsel]']) assert.equal(S.gelenFotograf(g), 'sade', g);
    for (const g of ['bu ekran çıkıyor\n[görsel]', '[görsel]\nfiyat nedir?', 'defterim bu, kaç günde biter?\n[görsel]']) assert.equal(S.gelenFotograf(g), 'yazili', g);
    for (const g of ['', 'defter', '[çıkartma]', '[sesli mesaj]']) assert.equal(S.gelenFotograf(g), 'yok', g);
});

test('fotografCevabi: fotoğraf cümlesi bir kez söylenir, yazının cevabı durur', () => {
    const f = B.FOTO_ILETILDI;
    assert.equal(S.fotografCevabi('Bağlantıyı tarayıcıda açın.', f), `Bağlantıyı tarayıcıda açın.\n\n${f}`);
    assert.equal(S.fotografCevabi(`Fotoğraf göndermenize gerek yok, bunun için Furkan size buradan yazacak. İlk 300 müşterinizi biz girelim.\n\n${B.EPOSTA_ISTEGI}`, f), `İlk 300 müşterinizi biz girelim.\n\n${B.EPOSTA_ISTEGI}\n\n${f}`);
    for (const c of ['', f, 'Görseli göremiyorum.']) assert.equal(S.fotografCevabi(c, f), f);
});

test('defterSorduMu: aktarım sorusu tanınır, "defterde tutuyoruz" sayılmaz', () => {
    const kisi = (content) => [{ role: 'user', content }], bot = (content) => [{ role: 'assistant', content }];
    for (const m of ['Defterdeki müşteriler ne olacak?', 'defterimdeki müşterileri nasıl aktaracağız', 'müşteri listemi taşıyabilir miyiz', 'müşterilerim ne olacak', 'listemi siz girer misiniz']) assert.equal(S.defterSorduMu(kisi(m)), true, m);
    for (const m of ['Randevuları defterde tutuyoruz', 'müşterilerimi tek tek arıyorum', 'fiyat nedir', 'girdiğim müşteriler silinir mi']) assert.equal(S.defterSorduMu(kisi(m)), false, m);
    for (const m of [B.DEFTER_CEVABI, EB.DEFTER_CEVABI]) assert.equal(S.defterSorduMu(bot(m)), true, m);
    for (const m of ['Kurulum ve ilk 300 müşterinizin aktarımı bizden', B.FOTO_ILETILDI]) assert.equal(S.defterSorduMu(bot(m)), false, m);
});

test('reklam kodu kısaltılmaz: K4-IG ve SITE bildirimde aynen; ilk cevap tür ve kişi sayısını sorar', () => {
    const y = (k) => `Merhaba, kurucu salon fiyatı için yazıyorum. (Kod: ${k})`;
    for (const k of ['K4', 'K4-IG', 'SITE']) {
        assert.equal(kaynakKodu(y(k)), k);
        assert.equal(kaynakKodu(y(k.toLowerCase())), k);
        assert.equal(S.hazirIlkCevap(y(k), k), B.FIYAT_CEVABI, k);
        assert.equal(karsilamaMetni(null, k), null, k);
        const a = { telefon: '905550000001', whatsapp_adi: 'Nisa', kaynak: k };
        assert.equal(S.yeniKonusmaBildirimi(a, y(k)).title, `Yeni konuşma: Nisa · ${k}`);
        assert.match(S.devirBildirimi(a, 'diger', 'x').message, new RegExp(`Kaynak: ${k}(\\n|$)`));
        assert.equal(S.reklamKoduAt(`Fiyat 499 TL (Kod: ${k}).`), 'Fiyat 499 TL.');
    }
    assert.equal(kaynakKodu('(K4-IG)'), 'K4-IG');
    for (const m of ['Kod K4 - iyi günler', 'Kod: K4']) assert.equal(kaynakKodu(m), 'K4', m);
    for (const m of ['web siteden yazıyorum', 'site kodu nedir', '(site)']) assert.equal(kaynakKodu(m), null, m);
    for (const [k, r] of [['A1v2', 'A1'], ['K4-IG', 'K4'], ['V2', 'V2'], ['S2+', 'S2+'], ['SITE', 'SITE']]) assert.equal(S.kodKoku(k), r);
});
