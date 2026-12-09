# Paket hakkı düzeltmesi · 2026-12-09

Kaynak: Paketler sayfası denetimi (aynı gün). Çekirdek sağlam — hak düşümü
tek işlemde, kilitli, çifte sayım yok (078/094), defter var. Gerçek hayatta
para kaçıran dört açık bulundu; bu belge onların planı.

**İlke: yapı bozulmaz.** Var olan akışlar (Yeni seans, Kasa'nın "Paketten
karşıla"sı, telefonun "Paketten" seçeneği, `visit.finish`, WhatsApp botu)
aynı kalır; yalnız eksik kural eklenir. Sunucu fonksiyonu (edge function)
değişmiyor → yükleme gerekmez. Paket seçiminin kendiliğinden yapılmaması
kararı (telefon, 2026-10-16) korunur.

## 1 · Pakete hakkından fazla randevu bağlanabiliyor

**Kusur.** Masaüstü "Yeni seans", telefonda müdürün randevusu ve Kasa paketi
"kullanılan < toplam" ise uygun sayıyor; ileri tarihe bağlanmış randevuları
saymıyor. 6 seanslık pakette 2 kullanılmışken 10 bağlı randevu açılabiliyor;
hepsi Kasa'da ₺0, hak bitince sunucu sessizce "plan_exhausted" diyor →
bedava seans.

**Düzeltme.**
- Göç 153 · `trg_153_guard_package_link`: randevu bir pakete YENİ bağlanırken
  (ekleme, bağın değişmesi ya da iptalden geri dönüş) `kullanılan + bağlı
  bekleyen + 1 > toplam` ise reddeder (`package_rights_full`). İptal edilmiş
  paket ve başka müşterinin paketi de reddedilir (`package_plan_unavailable`).
  Paket satırı kilitlenir: iki cihaz aynı anda son hakkı alamaz. "Bağlı
  bekleyen" = Paketler sayfasının `packageRights` formülü (bugün/ileri,
  iptal değil, sayılmamış).
- Masaüstü "Yeni seans": paket listesi boş hakka göre (`packageRights`).
- Telefon: `fetchOpenPlans` bağlı bekleyen randevuları da okur;
  `openPlansOf` boş hakkı olmayanı seçenek yapmaz, "kalan" boş hakkı söyler.
- Ret cümlesi iki yüzeyde de Türkçe (`reservationErrors`, `createOutcomeOf`).

## 2 · Bağlanmayan randevunun hakkı düşmüyor (telefon)

Botun, online randevunun, kuaför takviminin açtığı randevu pakete bağlı
değil. Masaüstü Kasa'da "Paketten karşıla" var. Telefonda para yalnız TEK
KİŞİLİK kumandada alınıyor ve orada bu yol yoktu → paketli müşteriden tam
ücret alınıyor ya da hak hiç düşmüyor.

**Düzeltme.**
- Göç 153 · `cover_reservation_from_plan(plan, randevu)`: bağı kurar ve iş
  bitmişse hakkı AYNI işlemde düşer (094 çekirdeği). Ödenmiş, iptal edilmiş
  ya da başka pakete bağlı randevuda reddeder; aynı pakete ikinci çağrı
  zararsız.
- Telefon (yalnız tek kişilik kumanda, tahsilat adımı): müşterinin boş hakkı
  olan paketi varsa ve seans bağlı değilse "Paketten karşıla" satırı. Seçmek
  kullanıcıda; onaydan sonra hizmet ₺0 olur, var olan "Hesabı kapat · pakete
  dahil" yolu devam eder.

## 3 · Kasa yanlış paketten düşebilir

Kasa müşterinin İLK aktif paketini öneriyordu (hizmete göre değil) ve bağlı
randevuları saymıyordu.

**Düzeltme.** Aday = boş hakkı olan aktif paketler; hizmete uyan önce. Birden
çok aday varsa onay penceresinde seçilir. Hakların hepsi ileri randevulara
ayrılmışsa "Aktif paket bulunamadı" yerine bunu söyler.

## 4 · Hatalar sessiz

**Düzeltme.**
- Masaüstünde hak düşürülemezse ekranda uyarı; "paket bitmişti" durumu da
  söylenir.
- Paketler sayfası açılınca tamamlanmış ama sayılmamış bağlı seansları
  (yalnız aktif pakette) bir kez işler ve kaç tane olduğunu söyler. İşlem
  sunucuda zaten tekrar güvenli (`paket_sayildi`).

## Doğrulama

- Göç: PGlite'ta regresyon (`supabase/tests/153_paket_hak_regression.sql`),
  her koruma tek tek sökülüp testin düştüğü görülür. Üretimde önce kuru koşu
  (BEGIN … ROLLBACK), sonra göç.
- Kod: `npm test`, masaüstü `tsc`, mobil `tsc`.
- Telefon ekranı Expo Go'da kullanıcıda (simülatör kullanılmaz).

## Yayın sırası

1. Göç 153 kuru koşu → uygulama (kullanıcı).
2. Masaüstü: main → Coolify Deploy (kullanıcı).
3. Telefon: 1.0.2 derlemesiyle gider.

Göç masaüstünden ÖNCE uygulanmalı değil, ama uygulanmadan da kod çalışır:
yalnız sunucu kuralı ve telefonun "Paketten karşıla"sı göçe bağlı (göç yoksa
telefon satırı "henüz açık değil" der, başka hiçbir şey değişmez).

## Durum · 2026-12-09 akşam

Dört düzeltme de kodda, commit yok. **Göç 153 canlıda** (kuru koşu temiz,
uygulama COMMIT, 2026-12-09).

- **Göç 153** (`supabase/153_paket_hak_kurali.sql`): PGlite'ta regresyon
  geçti; 16 koruma tek tek sökülünce her seferinde düştü. Uygulama sırasında
  eklenen: `cover_reservation_from_plan` abonelik kapısını (`has_timeflow_access`)
  elle soruyor — DEFINER, 087'nin RLS kapısını atlıyordu (111'deki gibi).
- **Masaüstü:** Yeni seans penceresi (boş hakka göre liste + sıra etiketi),
  hata cümleleri (`reservationErrors.ts`), Kasa (boş hak + hizmete uyan önce +
  birden çok pakette seçici + "hakları ileri randevulara bağlı" nedeni),
  hak düşümü uyarıları (`useReservations.ts`), Paketler sayfasında onarım.
- **Telefon (1.0.2 ile):** müdürün randevu ekranı boş hakka göre
  (`openPlansOf` + `fetchPlanHolds`), ret ekranında "Paketten yazılamadı",
  tek kişilik kumandada "Paketten karşıla" (`CoverFromPackage.tsx`).
- Testler: `npm test` 3910 geçti / 0 düştü; masaüstü ve telefon `tsc` temiz.
  Yeni: `tests/paket-hak-153.test.mjs` + `tests/paketten-randevu.test.mjs`e 8 test.
- Bilinçli korunan: telefonda paket kendiliğinden seçilmiyor; Kasa'nın sıra
  etiketi "kullanılan + 1" (orada hak hemen düşüyor); edge function'a dokunulmadı.

### Kuru koşu ve uygulama (kullanıcı · Mac Terminali)

Dosyalar Mac'te, veritabanı VPS 1'in kabında: SQL ssh üzerinden kabın
`psql`ine akıtılıyor (öteki göçlerle aynı yol, `docs/devir/05-KOMUTLAR.md`).

Kuru koşu — her şeyi geri sarar; sonda `paket hak kuralı (153) regression: ok`
ve `ROLLBACK` görünmeli:

```bash
cd /Users/furkanulger/Projects/luera-timeflow && { echo 'BEGIN;'; sed -e '/^BEGIN;$/d' -e '/^COMMIT;$/d' supabase/153_paket_hak_kurali.sql; sed -e '/^BEGIN;$/d' supabase/tests/153_paket_hak_regression.sql; } | ssh -i ~/.ssh/luera_vps root@76.13.4.164 'docker exec -i -u postgres supabase-db-t6yi63jbebvj6c7oo7yjofnt psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f -'
```

Temizse göçün kendisi — sonda `COMMIT` görünmeli:

```bash
cd /Users/furkanulger/Projects/luera-timeflow && ssh -i ~/.ssh/luera_vps root@76.13.4.164 'docker exec -i -u postgres supabase-db-t6yi63jbebvj6c7oo7yjofnt psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -f -' < supabase/153_paket_hak_kurali.sql
```
