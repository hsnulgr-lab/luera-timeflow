# Satış botu · Dert → çözüm kataloğu (2026-12-03, Furkan teyitli)

Bot bir salon sahibinin derdini duyunca buradan **tek cümlelik, o derde özel** çözümü seçer.
Kaynak: `docs/luera-satis-bilgi-kurallar.md` (ürün bilgisi) + `docs/luera-satis-uygulama.md`
(uygulama). **Yalnız gerçekten olan özellik.** ⚠️ = Furkan teyit etmeli.

## Nasıl cevap verir (kural)
1. Derdi **kendi kelimeleriyle** geri yansıt ("Her gün tek tek arıyorsunuz…").
2. **Tek** çözüm cümlesi; mümkünse kişinin verdiği sayıyla somutlaştır ("4 kişilik ekipte…").
3. Derdi anlamadıysa önce **bir açıcı soru** ("En çok hangi saatlerde zorlanıyorsunuz?").
4. Sonra tek adım: görüşme.

---

## A · Randevu ve zaman
| # | Salon sahibinin söylediği | Çözüm (öz) |
|---|---|---|
| A1 | Gelmeyen müşteri, son dakika iptal | 1 gün + 2 saat önce **kendi numaranızdan** hatırlatma; "Hayır" derse saat önceden boşalır |
| A2 | Bir gün önce tek tek arıyoruz / teyit ediyoruz | Bu aramaları TimeFlow sizin yerinize otomatik yapar; siz yalnız gelmeyecekleri görürsünüz |
| A3 | İşlem yaparken telefona bakamıyorum | Akıllı asistan WhatsApp'a cevap verir, boş saati bulup randevuyu yazar |
| A4 | Gece mesaj geliyor, sabah cevaplıyorum, müşteri kaçıyor | Akıllı asistan gece de cevaplar; sabah randevu takvimde hazır olur |
| A5 | Müşteri sürekli "boş saatiniz var mı" diye soruyor | Online randevu sayfası: müşteri boş saati kendisi görür ve seçer, uygulama indirmez |
| A6 | Instagram'dan randevu soruyorlar | Randevu sayfasının bağlantısını profile koyarsınız; akıllı asistan yalnız WhatsApp'ta çalışır |
| A7 | Aynı saate iki müşteri yazılıyor | Çakışan randevuyu sistem engeller |
| A8 | Defter kayboluyor / okunmuyor / evde kaldı | Randevular takvimde; telefondan ve bilgisayardan her yerden bakılır |
| A9 | Randevu kaydırmak, değiştirmek zor | Takvimde parmakla sürükleyip başka saate/uzmana taşırsınız |
| A10 | Boşalan saati dolduramıyoruz | Bekleme listesi: saat boşalınca listede bekleyene kendiliğinden teklif edilir |

## B · Ekip
| # | Söylenen | Çözüm (öz) |
|---|---|---|
| B1 | Personel "bugün kim var" diye bana soruyor | Her personelin kendi uygulaması: kendi gününü görür, size soru sormaz |
| B2 | Kim boşta kim dolu bilemiyorum | Takvimde her uzman bir sütun; müdür ekranında kim boşta kim işlemde canlı |
| B3 | Salonda değilken ne olduğunu bilmiyorum | Salon cebinizde: kim geldi, kim işlemde, kasaya ne girdi, canlı |
| B4 | Personel cirom/kasamı görmesin | Personel ciroyu ve ödemeleri göremez |
| B5 | Personel müşteri numaralarını alıp gidiyor | Personel meslektaşının müşterisinin numarasını ve notlarını göremez (sunucuda engelli) |
| B6 | Kim ne kadar iş yaptı, takip edemiyorum | Personel raporları (Ekip): kim ne kadar iş yaptı; kasada hangi personelin ne aldığı görünür |
| B7 | Personel işlemi bitirince ödeme karışıyor | Personel işlemi bitirince adisyonu kasaya kendisi gönderir |
| B8 | Vardiya / izin karışıyor | Haftalık çalışma saati ve izinleri siz belirlersiniz, personel kendi telefonunda görür |

## C · Para
| # | Söylenen | Çözüm (öz) |
|---|---|---|
| C1 | Gün sonu kasa tutmuyor | Gün sonu kendiliğinden toplanır; nakit/kart ayrı görünür |
| C2 | Borçları / ödenmeyenleri unutuyoruz | Ödenmemiş borç müşterinin yanında görünür; tahsil edilmemiş adisyonlar listelenir |
| C3 | Paket seansları karışıyor | Paketli işlemde seans kendiliğinden düşer; kalan seans randevuda görünür |
| C4 | Paket satmak/takibi zor | Telefondan iki adımda paket satışı |
| C5 | Malzeme bitince fark etmiyoruz | Stok: işlemde kullanılan malzeme stoktan kendiliğinden düşer |

## D · Müşteri
| # | Söylenen | Çözüm (öz) |
|---|---|---|
| D1 | "Geçen sefer ne yapmıştık" bilmiyoruz | Müşteri kartında geçmiş ziyaretler ve notlar |
| D2 | Renk/boya formülünü unutuyoruz (kuaför) | Formül kaydı: her ziyarette kaydedilir, sonraki gelişte hazır |
| D3 | Alerjisi, hassasiyeti olan müşteri | Risk notu (alerji gibi) müşteri sayfasında görünür |
| D4 | Müşteri bir daha gelmiyor | İşlem bitince sıradaki randevu daveti kendiliğinden gider; sadakat kartı (her salonda açık) |
| D5 | Google yorumumuz az | Google yorum isteği mesajı |
| D6 | Hangi reklam müşteri getiriyor bilmiyorum | Müşterinin nereden geldiği raporu |

## E · Çekince / itiraz (dert gibi gelenler)
| # | Söylenen | Cevap (öz) |
|---|---|---|
| E1 | Bilgisayardan anlamam | Kurulumu Furkan Bey telefonda yapar; her şey telefondan |
| E2 | Kurmaya vaktim yok | 10 dakika, Furkan Bey birlikte kurar |
| E3 | Müşterilerim mesajdan rahatsız olur | Yalnız randevusu olana, randevudan önce iki mesaj; salonun kendi numarasından |
| E4 | Defterimi bırakamam | Bir hafta yan yana kullanın |
| E5 | Telefon kapanırsa? | Oturum düşerse hatırlatma durur; nasıl takip edileceğini kurulumda Furkan Bey gösterir (dürüst) |
| E6 | Pahalı | Ayda bir gelmeyen müşteriyi önlemesi bile karşılar; ilk 2 ay 399,50 TL'den |

## F · Sektöre göre açılış cümlesi (kişi türünü söyleyince)
| Tür | Açı |
|---|---|
| Lazer / epilasyon | Seans aralığı uzun → bir sonraki seansı hatırlatmak + paket seans takibi |
| Nail | Müşteri düzenli dolguya geliyor → işlem bitince sıradaki randevu daveti + randevudan önce hatırlatma (hafta sayısı VERME) |
| Kuaför / renk | Formül kaydı + kalabalık ekipte personel uygulaması |
| Cilt bakımı | Paket seans + risk/alerji notu |
| Berber | Yoğun gün, çok müşteri → online randevu sayfası, işlem sırasında akıllı asistan |
| Kirpik / kaş | Düzenli dolgu → sıradaki randevu daveti + hatırlatma (hafta sayısı VERME) |
| Salon dışı işletme | Kısa bilgi + fiyat sorulursa teklif + Furkan Bey'e devret (mevcut kural) |

## Teyitler (Furkan, 2026-12-03)
- Bekleme listesi: boşalan saat kendiliğinden teklif edilir ✅
- Personel raporları Ekip paketinde ✅
- Sadakat kartı ve sıradaki randevu daveti herkese açık ✅
- Nail / kirpik-kaş: süre verilmez, var olan özellikle (davet + hatırlatma) anlatılır
