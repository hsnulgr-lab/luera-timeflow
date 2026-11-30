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
import { APP_STORE, ARACLAR, BILGI, FIYATLAR, KUPON, KURALLAR, satinAlLinki } from '../supabase/functions/_shared/satis/bilgi.ts';
import {
    adayBildirimi, adayYamasi, bilinenlerMetni, devirBildirimi, eksikAlanlar, gecmisiDuzenle, gelenMetni,
    kaynakKodu, notEkle, telefonYaz,
} from '../supabase/functions/_shared/satis/satis.ts';

test('fiyatlar plans.ts ile aynı', () => {
    for (const p of PLANS) {
        const f = FIYATLAR[p.id];
        assert.ok(f, p.id);
        assert.equal(f.ad, p.name);
        assert.equal(f.aylik, p.monthly);
        assert.equal(f.yillik, p.yearlyTotal);
        assert.equal(f.indirimli, (p.monthly / 2).toFixed(2).replace('.', ','));
    }
    assert.equal(TRIAL_DAYS, 7);
    assert.match(BILGI, /7 gün ücretsiz/);
    assert.equal(APP_STORE, APP_STORE_URL);
});

test('bağlantılar: aylıkta kupon var, yıllıkta yok', () => {
    assert.equal(satinAlLinki('pro'), `https://timeflow.lueratech.com/satin-al?plan=pro&cycle=monthly&kod=${KUPON}`);
    assert.equal(satinAlLinki('pro', true), 'https://timeflow.lueratech.com/satin-al?plan=pro&cycle=yearly');
    for (const id of ['baslangic', 'pro', 'isletme']) assert.ok(BILGI.includes(satinAlLinki(id)), id);
});

test('vaat edilmeyecekler bilgi bankasında devir listesinde', () => {
    const yasak = BILGI.split('## BİLMEDİĞİN')[1];
    for (const k of ['SMS', 'kapora', 'şube', 'otomatik cevap veren asistan']) assert.ok(yasak.includes(k), k);
    // Özellik bölümünde bunlar "var" diye geçmesin; SMS yalnız "YOK" diye geçer.
    const ozellik = BILGI.split('## Paketler')[0];
    assert.doesNotMatch(ozellik, /kapora|şube|otomatik cevap/i);
    assert.match(ozellik, /SMS YOK/);
    assert.match(KURALLAR, /EN ÇOK BİR soru/);
    assert.match(KURALLAR, /TEKRAR SORMA/);
    assert.match(KURALLAR, /furkana_ilet/);
    assert.deepEqual(ARACLAR.map((a) => a.name), ['aday_kaydet', 'furkana_ilet']);
});

test('kaynakKodu: reklamın ön mesajı', () => {
    assert.equal(kaynakKodu('Kod: A1'), 'A1');
    assert.equal(kaynakKodu('Merhaba bilgi alabilir miyim? Kod: h2'), 'H2');
    assert.equal(kaynakKodu('kod:D1 v2'), 'D1V2');
    assert.equal(kaynakKodu('Merhaba'), null);
    assert.equal(kaynakKodu('kodlama biliyor musunuz'), null);
});

test('adayYamasi: yalnız izinli alanlar, boşlar düşer', () => {
    const y = adayYamasi({ salon_adi: '  Ayşe  Güzellik ', sektor: '', telefon: '1', durum: 'musteri', x: 1 });
    assert.deepEqual(y, { salon_adi: 'Ayşe Güzellik', durum: 'musteri' });
    assert.deepEqual(adayYamasi({ durum: 'devredildi' }), {});
    assert.equal(notEkle('a', 'a'), 'a');
    assert.equal(notEkle('a', 'b'), 'a · b');
    assert.equal(notEkle(null, 'b'), 'b');
});

test('eksikAlanlar + bildirimler', () => {
    const a = { telefon: '905321234567', whatsapp_adi: 'Ayşe', salon_adi: 'Lila', sektor: 'nail bar', kaynak: 'A1' };
    assert.deepEqual(eksikAlanlar(a), ['aranma_zamani']);
    const tam = { ...a, aranma_zamani: 'yarın 14:00' };
    assert.deepEqual(eksikAlanlar(tam), []);
    const b = adayBildirimi(tam);
    assert.equal(b.title, 'Yeni aday: Ayşe · Lila');
    assert.match(b.message, /Aranma: yarın 14:00/);
    assert.match(b.message, /\+90 532 123 45 67/);
    assert.equal(b.click, 'https://wa.me/905321234567');
    const d = devirBildirimi(a, 'insan_istiyor', 'Kurulum için konuşmak istiyor');
    assert.equal(d.title, 'Sizinle konuşmak istiyor: Ayşe');
    assert.match(d.message, /^Kurulum için/);
    assert.equal(telefonYaz('905321234567'), '+90 532 123 45 67');
});

test('bilinenlerMetni eksikleri ve kaynağı söyler', () => {
    const m = bilinenlerMetni({ telefon: '9055', whatsapp_adi: 'Ayşe', kaynak: 'A1', sektor: 'kuaför' }, 'Salı 14:00');
    assert.match(m, /Geldiği reklam: A1/);
    assert.match(m, /- sektor: kuaför/);
    assert.match(m, /Uygun anda öğrenilecek: salon_adi, aranma_zamani/);
    assert.doesNotMatch(bilinenlerMetni({ telefon: '1', durum: 'ilgisiz' }, 'x'), /öğrenilecek/);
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
