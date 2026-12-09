// 153 · Paket hak kuralı — sunucu kuralı + masaüstü yüzeyleri.
// Sunucu davranışı supabase/tests/153_paket_hak_regression.sql'de (işlem içi);
// burada göçün sözleri ve istemcinin aynı formülü kullanması korunuyor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const migration = read('supabase/153_paket_hak_kurali.sql');

test('153 göçü: tetikleyici yalnız yeni bağa bakar, istemciye kapalı', () => {
    assert.match(migration, /^BEGIN;$/m);
    assert.match(migration, /^COMMIT;$/m);
    assert.match(migration, /CREATE TRIGGER trg_153_guard_package_link\s+BEFORE INSERT OR UPDATE OF custom_fields, status ON public\.reservations/);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.guard_package_link\(\) FROM PUBLIC, anon, authenticated;/);
    // Bağı aynı kalan güncelleme (iptalden dönüş hariç) serbest.
    assert.match(migration, /IF v_old_plan IS NOT DISTINCT FROM v_new_plan\s+AND OLD\.status IS DISTINCT FROM 'cancelled' THEN\s+RETURN NEW;/);
    // Bekleyen tanımı packageRights ile aynı: iptal değil, sayılmamış, bugün ya da ileri.
    assert.match(migration, /r\.status IS DISTINCT FROM 'cancelled'/);
    assert.match(migration, /COALESCE\(r\.custom_fields ->> 'paket_sayildi', 'false'\) <> 'true'/);
    assert.match(migration, /r\.date >= v_today/);
    assert.match(migration, /v_today\s+DATE := \(now\(\) AT TIME ZONE 'Europe\/Istanbul'\)::date;/);
});

test('153 göçü: Paketten karşıla — anon kapalı, yetki ve abonelik gövdede', () => {
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.cover_reservation_from_plan\(UUID, UUID\) FROM PUBLIC, anon;/);
    assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.cover_reservation_from_plan\(UUID, UUID\) TO authenticated;/);
    assert.match(migration, /v_res\.organization_id NOT IN \(SELECT public\.auth_user_org_ids\(\)\)/);
    assert.match(migration, /public\.has_timeflow_access\(v_res\.organization_id\) IS NOT TRUE/);
    // Hak düşümü 094'ün çekirdeğiyle (defter + bayrak aynı işlemde).
    assert.match(migration, /public\.consume_plan_session_core\(p_plan_id, p_reservation_id, v_res\.organization_id\)/);
});

test('153: masaüstü sunucunun reddini Türkçe ve sayılarla söylüyor', async () => {
    const { getReservationConflictError } = await import('../src/lib/reservationErrors.ts');
    const full = getReservationConflictError({
        code: '23514', message: 'package_rights_full', details: '{"total": 6, "used": 2, "reserved": 4}',
    });
    assert.equal(full?.kind, 'package');
    assert.match(full.message, /toplam 6 · kullanılan 2 · ileri randevuya bağlı 4/);
    const closed = getReservationConflictError({ code: '23514', message: 'package_plan_unavailable', details: '{"reason": "cancelled"}' });
    assert.equal(closed?.kind, 'package');
    assert.match(closed.message, /paket artık kullanılamıyor/);
});

test('153: Yeni seans penceresi paketi boş hakka göre listeliyor', () => {
    const modal = read('src/components/beauty/BeautySessionModal.tsx');
    assert.match(modal, /m\.set\(p\.id, packageRights\(p, reservations, today\)\.available\)/);
    assert.match(modal, /plans\.filter\(\(p\) => p\.status === 'active' && \(freeByPlan\.get\(p\.id\) \?\? 0\) > 0\)/);
    assert.match(modal, /kalan \{freeByPlan\.get\(p\.id\) \?\? 0\}/);
    assert.doesNotMatch(modal, /p\.sessionsDone < p\.sessionCount/);
});

test('153: Kasa boş hakkı olan paketi, hizmete uyanı önce seçiyor', () => {
    const kasa = read('src/pages/BeautyCashRegister.tsx');
    assert.match(kasa, /const rights = packageRights\(p, reservations, today\);/);
    assert.match(kasa, /return \[\.\.\.rows\.filter\(\(r\) => r\.matches\), \.\.\.rows\.filter\(\(r\) => !r\.matches\)\];/);
    assert.match(kasa, /const coverable = useMemo\(\(\) => pkgCandidates\.filter\(\(c\) => c\.free > 0\), \[pkgCandidates\]\);/);
    // Hakkı ileri randevulara bağlı paket karşılanmıyor, nedeni yazıyor.
    assert.match(kasa, /boş hak yok — kalan \$\{heldPkg\?\.reserved \?\? 0\} hak ileri randevulara bağlı/);
    // Eski "ilk aktif paket" seçimi yok.
    assert.doesNotMatch(kasa, /packages\.find\(\(p\) => p\.customerId === record\.customerId && p\.status === 'active' && p\.sessionsDone < p\.sessionCount\)/);
});

test('153: hak düşümü sessiz kalmıyor; Paketler sayfası kaçanı onarıyor', () => {
    const hook = read('src/hooks/useReservations.ts');
    assert.match(hook, /toast\.error\('Paket hakkı düşülemedi'/);
    assert.match(hook, /if \(result\.reason === 'plan_exhausted'\) \{\s*toast\.warning\('Paketin hakkı bitmiş'/);
    const page = read('src/pages/BeautyPackages.tsx');
    assert.match(page, /r\.status === 'completed'\s*&& !r\.customFields\?\.paket_sayildi\s*&& activeIds\.has\(/);
    assert.match(page, /!HEAL_TRIED\.has\(r\.id\)\)\.slice\(0, HEAL_BATCH\)/);
    assert.match(page, /supabase\.rpc\('consume_plan_session', \{\s*p_plan_id: String\(r\.customFields\?\.paket_plan_id\),\s*p_reservation_id: r\.id,/);
});
