# Luera satış botu · kurulum (2026-12-01)

Reklamdan Luera'nın WhatsApp hattına yazan salon sahiplerine cevap veren bot.
Kod: `supabase/functions/luera-satis/`, bilgi bankası `supabase/functions/_shared/satis/bilgi.ts`,
göç `supabase/146_luera_satis.sql`, test `tests/luera-satis.test.mjs`.

**Salon asistanına dokunmaz:** Evolution'da ayrı instance (`luera_satis`), ayrı fonksiyon,
ayrı tablolar (`satis_*`). `whatsapp-booking` / `wa-agent` / org_whatsapp değişmedi; kilit testi yeşil.
Evolution'a **Restart basılmaz**; yeni instance açmak sunucuyu yeniden başlatmaz.

Sırlar Mac'te hazır (yalnız sende, izin 600):
`~/.luera-satis-sirlar.sql` · `~/.luera-satis-webhook` · `~/.luera-satis-ntfy-konu`

---

## 0 · Önce: bilgi bankasını oku
`supabase/functions/_shared/satis/bilgi.ts` → bot salon sahiplerine **yalnız bunu** anlatır.
Yanlış/eksik bir cümle varsa söyle, düzeltelim. (Özellikle: "kart istenir, 7 gün dolmadan ücret
çekilmez" cümlesi reklam belgesinden alındı.)

## 1 · Kodu main'e gönder
Yükleme betiği yalnız main'den, temiz ve GitHub'la eşit dalda çalışır. Commit + push.

## 2 · Göç 146 (yalnız yeni tablolar açar) — proje klasöründen çalıştır (`cd ~/Projects/luera-timeflow`)
```bash
ssh -i ~/.ssh/luera_vps root@76.13.4.164 "docker exec -i -u postgres supabase-db-t6yi63jbebvj6c7oo7yjofnt psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f -" < supabase/146_luera_satis.sql
```
**Görmen gereken:** `BEGIN`, birkaç `CREATE TABLE` / `CREATE INDEX` / `GRANT`, sonda `COMMIT`.

## 3 · Sırlar
```bash
ssh -i ~/.ssh/luera_vps root@76.13.4.164 "docker exec -i -u postgres supabase-db-t6yi63jbebvj6c7oo7yjofnt psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f -" < ~/.luera-satis-sirlar.sql
```
**Görmen gereken:** `INSERT 0 3`.

## 4 · Fonksiyonu yükle
```bash
scripts/deploy-functions.sh luera-satis
```
Yalnız `luera-satis` klasörü + main'deki `_shared` gider (sunucudakiyle aynı + yeni `satis/`).

## 5 · Telefonda bildirim kanalı (ntfy)
Konu adı: `cat ~/.luera-satis-ntfy-konu` (yalnız küçük harf, rakam yok → O/0 karışmaz).
Telefondaki ntfy → **+** → konu adını yaz → abone ol. Deneme:
```bash
curl -d "Satış kanalı deneme" "ntfy.sh/$(cat ~/.luera-satis-ntfy-konu)"
```
**Görmen gereken:** telefona "Satış kanalı deneme" bildirimi.

## 6 · Luera hattını bağla
```bash
open "https://supabase.timeflow.lueratech.com/functions/v1/luera-satis?s=$(cat ~/.luera-satis-webhook)"
```
Tarayıcıda **QR** açılır (fonksiyon `luera_satis` instance'ını açtı ve webhook'u yazdı).
Luera telefonunda **WhatsApp Business → Ayarlar → Bağlı cihazlar → Cihaz bağla** → QR'ı okut.
QR'ın süresi geçtiyse sayfayı yenile. Bağlanınca sayfayı bir kez daha yenile:
**Görmen gereken:** `Bağlı ✅ (instance: luera_satis · webhook kayıtlı)`.

Telefondaki WhatsApp Business çalışmaya devam eder; mesajları orada da görürsün.

## 7 · WhatsApp Business'ın kendi otomatik mesajlarını kapat
İşletme araçları → **Karşılama mesajı** ve **Uzakta mesajı** → kapalı. Yoksa iki cevap gider.

## 8 · Deneme
Başka bir telefondan Luera hattına yaz: `Merhaba Kod: A1`, sonra birkaç soru
(fiyat, Android, "kurulumu siz mi yapıyorsunuz", salon adı/sektör/arama saati).
Bana söyle: cevaplar nasıl, bildirim geldi mi. Konuşmayı birlikte okuyup üslubu ayarlarız.

---

## Nasıl çalışır (kısaca)
- Bot **asla ilk mesajı atmaz**; yalnız yazana cevap verir.
- Art arda yazılan mesajları ~3 sn bekleyip tek seferde cevaplar.
- Salon adı + sektör + aranma zamanı tamamlanınca → ntfy "Yeni aday".
- Bilmediği soru / insan isteği / şikâyet → "Furkan Bey dönecek" + ntfy (kişi başı 6 saatte bir).
- Sen o hattan **elle yazarsan** bot o kişi için 12 saat susar.
- Model: Sonnet 5.5, efor düşük. Anahtar: `SATIS_ANTHROPIC_API_KEY` (yoksa ortak `ANTHROPIC_API_KEY`). Günlük tavan 3 $ (`SATIS_GUNLUK_USD` ile değişir);
  tavan dolarsa bot "Furkan Bey dönecek" der ve sana bildirir.

## Sonradan eklenenler (göç 147–149)
Göçler sırayla: `147_luera_satis_alanlar.sql`, `148_luera_satis_gorusme.sql`, `149_luera_satis_takip.sql`
(her biri yukarıdaki göç komutuyla, dosya adı değiştirilerek).

**Bildirimler (ntfy):** Yeni konuşma (sessiz) · Sıcak aday (2+ bilgi, bir kez, dokununca arar) ·
Görüşme ayarlandı (+ 15 dk önce hatırlatma) · Sizinle konuşmak istiyor / devirler.

**Takip zamanlayıcısı (VPS 1, 10 dk'da bir):** `/root/luera-satis-takip.sh` → `POST luera-satis {"islem":"takip"}`,
log `/var/log/luera-satis-takip.log`. Cevapsız kalana tek, derde dayalı mesaj: son mesajından 16–23,5 saat
sonra, 10:00–19:00; sabah susana aynı gün ≥4 saat. Kurulum 2026-12-03'te yapıldı (betik root'ta, 700;
webhook anahtarı Mac'teki `~/.luera-satis-webhook` dosyasından yazıldı; crontab yedeği `/root/crontab.yedek.*`).
Takibi durdurmak: crontab'dan `luera-satis-takip` satırını sil.

**Deneme (model cevaplarını görmek, ~25 sent, hiçbir şey göndermez/yazmaz):**
```bash
curl -s -X POST "https://supabase.timeflow.lueratech.com/functions/v1/luera-satis?s=$(cat ~/.luera-satis-webhook)" -H 'Content-Type: application/json' -d '{"islem":"deneme"}'
```
Senaryolar: `supabase/functions/_shared/satis/denemeler.ts` (Işıl'ın gerçek konuşması + 4 durum).

**Numarası gizli kişi + bekçi (göç 150, 2026-12-03 NUR olayı):** WhatsApp kullanıcı adıyla yazan kişinin
numarası gelmeyebilir. Böyle kişi `lid:<kimlik>` anahtarıyla kaydedilir, cevap gizli kimliğe gider; bot görüşme
için "hangi numaradan arasın?" diye sorar (`aranacak_telefon`). Bot bir mesaja cevap veremezse
"⚠️ Bot cevap veremedi" acil bildirimi gelir. Takip zamanlayıcısı her turda bekçiyi de koşturur: Evolution'da
olup bota ulaşmamış ya da yarıda kalmış mesajı (son 60 dk) işler ve "Kaçan mesaj yakalandı" bildirir.
Olaylar: `select * from satis_olaylar order by id desc limit 50;`

**Kartsız deneme (göç 151, karar 2026-12-07):** Bot görüşme önermez; cevabın sonunda çağrı gerekiyorsa tek
kapanış: "İsterseniz denemenizi hemen açalım, kart gerekmiyor." (üst üste iki mesajda gitmez; kod da atar).
Denemek isteyene satın alma bağlantısı GİTMEZ, e-posta istenir. E-posta gelince `satis_adaylari.eposta`
yazılır, aşama `deneme` olur ve "🔥 Sıcak aday · deneme istiyor" bildirimi gelir (salon adı, telefon,
e-posta). Furkan hesabı açıp uygulama linkini WhatsApp'tan gönderir. Satın alma bağlantısı yalnız kişi
ödemek isterse. Kişi kendisi görüşmek isterse saat yine alınır (eski görüşme bildirimi).

**Soru tekrarı, kimlik, K1/K2 (göç 152, 2026-12-07):** Bot kendini "TimeFlow'un akıllı asistanıyım" diye
tanıtır. Sorduğu soruların konusu `satis_adaylari.sorulanlar`'da tutulur; aynı soru ikinci kez sorulmaz (kod da
atar), e-posta + salon adı alındıktan sonra yeni soru yok. İlk mesajda "(K1)" / "(K2)" varsa selam ve kod yok:
K1 kartsız deneme + e-posta, K2 hatırlatma (1 gün 2 saat önce) + deneme teklifi. E-posta gelince hesap açılış
saati (10:00–20:00 arası 15 dk, dışında sabah 10:00) + App Store bağlantısı gider. "Sıcak aday" bildirimi artık
yalnız deneme isteyince, e-posta gelince, görüşme isteyince (ve bot cevap veremeyince uyarı) gelir.

**Video reklam kodları (2026-12-10):** ilk mesajın sonundaki "(V2)", "(V1a)", "(V1c)" okunur (K1/K2 gibi).
İlk cevap "TimeFlow'un akıllı asistanıyım." + o reklama bağlı 2–3 cümle + tek soru; kod kişiye söylenmez,
fiyat listesi ilk mesajda yok. V1c bağlantı göndermez, "Denemenizi hemen açalım mı?" der. Bildirimde "📣 Kaynak: V2".
Tanınmayan kod → genel karşılama. Reklamın konusu kişinin derdi diye kaydedilmez.

**Deneme hesabını kendiliğinden açma (göç 154, 2026-12-23):** Anahtar `app_secrets.SATIS_HESAP_OTOMATIK`:
yok = kapalı (bot eskisi gibi, hesabı Furkan açar), `acik` = herkese, virgüllü numara listesi = yalnız onlara
(deneme için). Açıkken: e-posta → "Adres doğru mu?" → "evet" → hesap açılır (kartsız 7 gün, göç 124), giriş
bağlantısı aynı konuşmaya gider (önizlemesiz; iPhone bilgisi ayrı ikinci mesaj), "Deneme açıldı" bildirimi gelir. Kurallar `_shared/satis/hesap.ts`:
- Kayıtlı e-postaya bağlantı ASLA gitmez, ikinci deneme açılmaz → kişiye kibar metin + giriş adresi, Furkan'a sessiz bilgi (2026-12-27).
- Aynı numara başka e-posta verirse ikinci deneme açılmaz → kibar metin, adres değişikliği Furkan'a bildirilir.
- Hesap açılamazsa kişiye "Hesabınızı birazdan açıp bağlantıyı buradan göndereceğiz.", Furkan'a "Hesabı siz açın" acil bildirimi.
- "Deneme açıldı" bildiriminde salon, kişi sayısı, reklam kodu. Salon adı kurulumda yazılırsa ayrıca bir kez bildirilir.
- Test hesapları `satis_test_hesaplari` tablosunda (göç 155); bildirimlerinin başında "TEST" yazar, başka hiçbir şey değişmez.
- Numara başına tek hesap; 24 saatte en çok 10 (`SATIS_HESAP_GUNLUK` ile değişir); kişi başına 5 bağlantı.
- Hesaba bir kez girildiyse yeni bağlantı verilmez, giriş ekranına ("Şifremi unuttum") yönlendirilir.
- Bağlantı hiçbir tabloya / bildirime yazılmaz; yerinde "[giriş bağlantısı]" durur.
- Yalın "evet / hayır" Claude'a gitmez. Olaylar: `satis_olaylar.tur = 'hesap'`.
Bakmak / açmak / kapatmak / test işaretlemek: `bash ops/satis-hesap.sh durum | ac | kapat | isaretle` (anında, yükleme gerekmez).

## Adaylara bakmak
Studio → SQL:
```sql
select telefon, whatsapp_adi, salon_adi, eposta, sektor, aranma_zamani, kaynak, durum, son_mesaj_at
from satis_adaylari order by son_mesaj_at desc nulls last;
```

## Kapatmak / geri almak
- Botu durdurmak: `app_secrets`'tan `SATIS_WEBHOOK_SECRET`'i sil → gelen mesaj 401 alır, cevap gitmez.
- Hattı ayırmak: WhatsApp Business → Bağlı cihazlar → cihazı çıkar.
- Tabloları silmek: göç dosyasının sonundaki not.

## Bildirim ve hat nöbeti (2026-12-11)

- **Bildirim:** Her bildirim iki kanala gider: **Telegram** (asıl, @luera_bildirim_bot) ve **ntfy** (yedek). Telegram için app_secrets'ta `SATIS_TELEGRAM_TOKEN` + `SATIS_TELEGRAM_CHAT_ID` gerekir; yoksa yalnız ntfy. Sınamak için `{"islem":"bildirim-deneme"}` iki kanala birer deneme gönderir ve hangisinin ilettiğini döner. Telegram Web açıkken Telegram telefona bildirim göndermez.
- **Hat nöbeti:** 9–11 Aralık'ta hat "open" göründüğü halde iki gün hiç mesaj almadı; bekçi yakalayamadı, hat yenilemesi düzeltti. Artık 10 dakikalık zamanlayıcı her turda önce hattı denetler:
  - hat bağlı değilse yeniler (15 dk'da en fazla bir) ve yine bağlanmazsa Telegram'a 🔴 uyarı atar (saatte en fazla bir);
  - bağlı görünüp 4 saattir gelen mesaj yoksa, son 20 dk'da konuşma yoksa, önlem olarak sessizce yeniler (4 saatte en fazla bir).
  - Her yenileme `satis_olaylar`'a `hat_yenile`, her uyarı `hat_uyari` olarak yazılır.
- Hepsi sunucuda (VPS 1 cron + edge function) çalışır; Mac'in açık olması gerekmez.
