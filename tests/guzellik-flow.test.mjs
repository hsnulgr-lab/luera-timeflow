import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { labelsForSector, profileForSector } from '../src/lib/sectorProfiles.ts';
import { serviceSeedFor } from '../src/lib/serviceSeeds.ts';
import { eligibilityTagsFor, evaluateEligibility } from '../src/lib/serviceEligibility.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const dashboard = read('../src/components/dashboard/GuzellikDashboard.tsx');
const sessionModal = read('../src/components/beauty/BeautySessionModal.tsx');
const cash = read('../src/pages/BeautyCashRegister.tsx');
// Tek müşteri ekranı (2026-10-23): ayrı kart sayfası kalktı, işlevleri Müşteriler'e taşındı
const customerPage = read('../src/pages/BeautyCustomersPage.tsx');
const customerCard = read('../src/components/musteriler/MusteriKarti.tsx');
const reservationsHook = read('../src/hooks/useReservations.ts');

// Güzellik satış akışının uçtan uca garantileri. Her biri bu modülde gerçekten
// yaşanmış bir hatanın kilididir; hepsi 2026-08-05'te yerelde elle de doğrulandı
// (paket sat → seans → tamamla → kasa).

// ── Paket motoru ────────────────────────────────────────────────────────────

test('pakete bağlı seans plana customFields ile bağlanır ve ücret alınmaz', () => {
    assert.match(sessionModal, /paket_plan_id: selectedPlan\.id/);
    // 153: sıra = kullanılan + ileri randevulara bağlı + 1 (dördüncü randevu "2/6" yazmasın).
    assert.match(sessionModal, /paket_seans: `\$\{Math\.min\(selectedPlan\.sessionCount, selectedPlan\.sessionCount - \(freeByPlan\.get\(selectedPlan\.id\) \?\? 0\) \+ 1\)\}\/\$\{selectedPlan\.sessionCount\}`/);
});

test('hak düşümü tek yerde ve tek kez olur', () => {
    // Sayaç YALNIZ useReservations'ta ilerler. İkinci bir yer hakkı düşürürse
    // aynı seans iki hak yakar; bileşenlerde plan güncellemesi olmamalı.
    for (const [name, src] of [['dashboard', dashboard], ['kasa', cash], ['modal', sessionModal]]) {
        assert.doesNotMatch(src, /sessions_done:/, `${name} sayacı doğrudan yazmamalı`);
    }
    assert.match(reservationsHook, /consume_plan_session/);
    // Çifte sayım bayrağı hem koşulda hem yazımda olmalı
    assert.match(reservationsHook, /!updated\.customFields\?\.paket_sayildi/);
});

test('paket kuyruğu klinik planları almaz', () => {
    const orgPackages = read('../src/hooks/useOrgPackages.ts');
    assert.match(orgPackages, /\.eq\('plan_kind', 'paket'\)/);
});

test('rezerve hak sayımı, sayılmış randevuları dışarıda bırakır', () => {
    // "0 kullanıldı + 1 rezerve + 3 kullanılabilir = 4" denklemi buna dayanır:
    // tamamlanıp sayılmış randevu hâlâ rezerve görünürse toplam şişer.
    assert.match(read('../src/lib/packageRights.ts'), /r\.status !== 'cancelled' && !r\.customFields\?\.paket_sayildi && r\.date >= today/);
});

test('fırsat destesi boşken gizlenmez, sakin bir hâle geçer', () => {
    // Önce boş listede `return null` yapıyordu: yeni kurulan salonda modül hiç
    // görünmüyor, kullanıcı böyle bir yer olduğunu öğrenemiyordu.
    const deck = read('../src/components/dashboard/OpportunityDeck.tsx');
    assert.doesNotMatch(deck, /return null/);
    assert.match(deck, /opp-mod is-empty/);
    assert.match(deck, /Bugün takip işi yok/);
});

// ── Tahsilat ────────────────────────────────────────────────────────────────

test('dashboard tahsilat yapmaz, kasaya yönlendirir', () => {
    // Eskiden dashboard method:'cash' sabitiyle ödeme yazıyordu: kartlı tahsilat
    // kasada nakit görünüyor, insert başarısız olsa bile seans "ödendi" oluyordu.
    assert.match(dashboard, /Kasayı aç/);
    assert.doesNotMatch(dashboard, /method: 'cash'/);
    assert.doesNotMatch(dashboard, /addPayment\(/);
});

test('Kasa damga saymaz, hediyeyi gerçek sayıdan söyler', () => {
    assert.match(cash, /await giftNews\(supabase, customerIds, settings\.loyaltyThreshold \?\? 10\)/);
    assert.equal(cash.match(/announceGifts\(\)/g).length, 1);
    assert.doesNotMatch(cash, /loyaltyStamps/);
    // Damga yalnız birikmemeli, kullanılabilmeli de: müşteri kartında ödül aksiyonu
    assert.match(customerCard, /k\.stamps >= b\.stamps\.need && <button type="button" onClick=\{\(\) => ctx\.gift\(k\)\}>Hediyesini verdim/);
    assert.match(customerPage, /if \(stamps\) gift\(k, stamps\.need\)/);
    // Eşik kadar düşer, fazlası müşteride kalır
    assert.match(read('../src/hooks/useCustomerWrites.ts'), /if \(have\(\) >= need && await put\(have\(\) - need\)\)/);
});

// ── Uygunluk (kontrendikasyon) ──────────────────────────────────────────────

test('randevu oluşturan her yüzey uygunluk kaynağını okur', () => {
    // Kural eskiden yalnız seans modalindeydi; takvim, mobil ve düzenleme
    // aynı müşteriye aynı işlemi serbestçe seçtiriyordu.
    for (const path of [
        '../src/components/beauty/BeautySessionModal.tsx',
        '../src/pages/CalendarPage.tsx',
        '../src/mobile/pages/MobileNewReservation.tsx',
        '../src/components/paketler/PaketPencereleri.tsx',
        '../src/pages/BeautyCustomersPage.tsx',
    ]) {
        assert.match(read(path), /from '@\/lib\/serviceEligibility'/, path);
    }
});

test('hamile müşteriye lazer paketi seans planlatmaz', () => {
    const pregnant = { customFields: { hamilelik: true } };
    const verdict = evaluateEligibility(pregnant, { name: 'Lazer Epilasyon Paketi' }, 'guzellik');
    assert.equal(verdict.blocked, true);
    assert.match(verdict.message, /Hamilelik/);
});

// ── Sektör profili ──────────────────────────────────────────────────────────

test('terminoloji seans dili konuşur — tekil ve çoğul birlikte', () => {
    const l = labelsForSector('guzellik');
    assert.equal(l.reservation, 'Seans');
    assert.equal(l.reservations, 'Seanslar');   // sidebar "Rezervasyonlar" diyordu
    assert.equal(l.staff, 'Uzman');
    assert.equal(l.staffPlural, 'Uzmanlar');
});

test('hizmet seed listesi etiketli ve dönüş periyotlu gelir', () => {
    const seeds = serviceSeedFor('guzellik')?.services ?? [];
    assert.ok(seeds.length >= 8, `seed sayısı: ${seeds.length}`);
    const tags = eligibilityTagsFor('guzellik');
    // En az bir hizmet kapatılabilir etiket taşımalı, yoksa koruma yalnız ada kalır
    assert.ok(seeds.some((s) => (s.tags || []).some((t) => tags.includes(t))));
    // Recall olmadan "bakım yenileme" hatırlatması hiç tetiklenmez
    assert.ok(seeds.some((s) => typeof s.recallDays === 'number' && s.recallDays > 0));
});

test('güzellik sektörünün recall periyodu ve kabin kaynağı tanımlı', () => {
    const p = profileForSector('guzellik');
    assert.equal(p.comms.recall?.afterDays, 30);
    assert.deepEqual(p.resourceTypes, ['Kabin']);
    assert.ok(p.riskFlags?.some((f) => f.key === 'hamilelik'));
});

// ── Randevu iptali · güzellikte kapısı yoktu ────────────────────────────────
//
// 2026-09-24: güzellik salonunda masaüstünden bir randevuyu İPTAL ETMEK
// mümkün değildi. Sebep tek bir satırdı — takvimde tık AdisyonModal yerine
// müşteri kartına gidiyor ("hızlı-bakış popup'ı kaldırıldı") ve iptal
// düğmesi o modalın içindeydi. Popup gidince Düzenle ve İptal de gitmiş,
// kimse fark etmemişti. Ekranda "İptal" filtresi duruyordu — hiçbir zaman
// ulaşılamayacak bir durumu süzen bir filtre.

const agendaGrid = read('../src/components/reservations/DayAgendaGrid.tsx');
const calendarPage = read('../src/pages/CalendarPage.tsx');
const adisyonModal = read('../src/components/reservations/AdisyonModal.tsx');

test('takvimde tık randevu penceresini açar; müşteri kartı ↗ düğmesinde (2026-11-08)', () => {
    assert.match(calendarPage, /const openReservation = useCallback\(\(r: Reservation\) => setAdisyonRes\(r\), \[\]\);/);
    assert.match(calendarPage, /const openCustomerCard = useCallback\(\(r: Reservation\) => \{\s*routerNavigate\(r\.customerId \? `\/customers\?open=/);
    assert.match(calendarPage, /onCustomer=\{openCustomerCard\}/);
    assert.match(agendaGrid, /\(onCustomer \?\? onOpen\)\(r\)/);
});

test('kartta tek kapı: tık pencereyi açar, ⋯ düğmesi yok (2026-11-08)', () => {
    // Eskiden güzellikte tık müşteri kartına gidiyordu ve iptale yalnız ⋯ ile
    // ulaşılıyordu. Artık tık her sektörde randevu penceresini açtığı için ⋯
    // aynı işi ikinci kez yapıyordu; kaldırıldı.
    assert.doesNotMatch(agendaGrid, /onDetail/);
    assert.doesNotMatch(calendarPage, /openReservationDetail/);
    assert.match(agendaGrid, /onClick=\{\(\) => \{ setHover\(null\); onOpen\(r\); \}\}/);
});

test('detay modalı SEKTÖRE GÖRE kapatılmamış', () => {
    // Modal zaten her sektöre çiziliyordu; eksik olan yalnızca onu açan
    // kapıydı. Buraya bir sektör koşulu girerse iptal yine kaybolur.
    assert.match(calendarPage, /\{adisyonRes && \(\s*<AdisyonModal/);
});

test('modalın içinde iptal GERİ ALINABİLİR', () => {
    /*
     * İptal edilen randevu bütün görünümlerden düşüyor (hepsi
     * `status !== 'cancelled'` süzüyor). Geri alma şeridi olmadan yanlışlıkla
     * basılan bir iptal, randevunun sessizce yok olması demek olurdu.
     */
    assert.match(adisyonModal, /status: 'cancelled'/);
    assert.match(adisyonModal, /toast\('Randevu iptal edildi', \{[\s\S]{0,250}action: \{ label: 'Geri Al'/);
});

test('ızgaradaki iki köşe düğmesi de KLAVYEYLE görünür oluyor', () => {
    // opacity-0 odağı engellemiyor; focus-within olmadan klavyeyle gezen
    // biri görünmeyen bir düğmeye odaklanırdı.
    assert.match(agendaGrid, /group-hover\/appt:opacity-100 group-focus-within\/appt:opacity-100/);
});

// ── Tek müşteri ekranı (2026-10-23) ─────────────────────────────────────────
// Aynı müşteri, nereden tıklandığına göre iki ayrı ekranda açılıyordu (eski kart
// + Müşteriler profili). Kart kalktı; adresi yer imleri için yönlendirir.

test('eski müşteri kartı adresi Müşteriler\'e yönlendirir', () => {
    const app = read('../src/App.tsx');
    assert.match(app, /path="beauty-customer\/:customerId" element=\{<OldCustomerCardRedirect \/>\}/);
    assert.match(app, /\/customers\?open=\$\{encodeURIComponent\(customerId\)\}/);
});

test('uygulamada eski karta giden bağlantı kalmadı', () => {
    for (const path of [
        '../src/components/dashboard/GuzellikDashboard.tsx',
        '../src/lib/cashSectorProfiles.ts',
        '../src/pages/CalendarPage.tsx',
        '../src/pages/PackagesPage.tsx',
        '../src/pages/CustomersPage.tsx',
        '../src/pages/BeautyCustomersPage.tsx',
    ]) {
        assert.doesNotMatch(read(path), /navigate\(`\/beauty-customer|=> `\/beauty-customer/, path);
    }
});

test('karttan taşınan işlevler müşterinin açık kartında', () => {
    assert.match(customerPage, /window\.location\.href = `tel:\$\{k\.c\.phone\}`/);               // telefonla ara
    assert.match(customerPage, /label: 'Paket sat', run: \(\) => navigate\(`\/packages\?sat=\$\{k\.id\}`\)/); // paket sat
    assert.match(customerPage, /draft: statementText\(helloLine\(k\.name, ctx\.comms\), k\.account!\)/); // hesap özeti
    assert.match(customerCard, /ctx\.go\(`\/packages\?paket=\$\{p\.id\}`\)/);                        // paketi, yenilemesi Paketler'de
    assert.match(customerCard, /\{tl\(d\.amount\)\} ödenmedi/);                                     // borcu, ödemesi Kasa'da
    assert.match(customerCard, /<Warning k=\{k\} hidden=\{hidden\} \/>/);                           // alerji ve hamilelik
    assert.match(read('../src/components/musteriler/sozler.ts'), /!hidden && k\.skin && `\$\{k\.skin\} cilt`/); // cilt tipi
});
