// 156 · Biten seans geri alınınca hak döner + masaüstünün hak sayımı.
// Sunucu davranışı supabase/tests/156_paket_hak_iadesi_regression.sql'de
// (işlem içi); burada göçün sözleri ve istemcinin kuralları korunuyor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const migration = read('supabase/156_paket_hak_iadesi.sql');

test('156 göçü: iade yalnız bitmiş ve sayılmış seansta, istemciye kapalı', () => {
    assert.match(migration, /^BEGIN;$/m);
    assert.match(migration, /^COMMIT;$/m);
    assert.match(migration, /CREATE TRIGGER trg_156_return_package_right\s+BEFORE UPDATE OF custom_fields, status ON public\.reservations/);
    assert.match(migration, /IF OLD\.status IS DISTINCT FROM 'completed'\s+OR v_plan IS NULL\s+OR COALESCE\(v_old ->> 'paket_sayildi', 'false'\) <> 'true' THEN\s+RETURN NEW;/);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.return_package_right\(\) FROM PUBLIC, anon, authenticated, service_role;/);
    // Paket kimliğe göre okunur (dizin); metne çevrilip taranmaz.
    assert.doesNotMatch(migration, /id::text = v_plan/);
});

test('156 göçü: çekirdek bitmemiş seansta saymaz, düşmeyen hakkı işaretler', () => {
    assert.match(migration, /IF v_res\.status IS DISTINCT FROM 'completed' THEN\s+RETURN jsonb_build_object\('counted', false, 'reason', 'not_completed'/);
    assert.match(migration, /jsonb_build_object\('paket_sayildi', true, 'paket_hak_yok', true\)/);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.consume_plan_session_core\(UUID, UUID, UUID\)\s+FROM PUBLIC, anon, authenticated, service_role;/);
});

test('156: geri alınmış seansa masaüstü sayılmış işareti basmıyor', () => {
    const hook = read('src/hooks/useReservations.ts');
    const at = hook.indexOf("if (result.reason === 'not_completed') return;");
    assert.ok(at > 0);
    assert.ok(at < hook.indexOf('? { ...r, customFields: { ...r.customFields, paket_sayildi: true } } : r));'));
});

test('156: Planla basılan paketi seçili açıyor, yenilenen liste seçimi değiştirmiyor', () => {
    const modal = read('src/components/beauty/BeautySessionModal.tsx');
    assert.match(modal, /const id = prev\?\.id \?\? wantedPlan;\s*return \(id \? allowed\.find\(\(p\) => p\.id === id\) : allowed\[0\]\) \?\? null;/);
    assert.doesNotMatch(modal, /setSelectedPlan\(allowed\[0\] \|\| null\)/);
    // Paketler sayfası: basılan kartın paketi pencereye kimliğiyle gider
    const deck = read('src/pages/BeautyPackages.tsx');
    assert.match(deck, /const planSession = \(p: PackageCard\) => \{ if \(p\.customer\) setSession\(\{ customer: p\.customer, planId: p\.id \}\); \}/);
    assert.match(deck, /job === 'planla'\) planSession\(p\)/);
    assert.match(deck, /label: 'Seans planla', run: \(\) => planSession\(p\)/);
    assert.match(deck, /<BeautySessionModal customer=\{session\.customer\} preset=\{\{ planId: session\.planId \}\}/);
    assert.match(read('src/pages/PackagesPage.tsx'), /setModalPlanId\(r\.pkg\.id\); setModalCustomer\(r\.customer\)/);
    // Müşteriler: paketin satırı o paketi Paketler'de açar, seansı oradan planlanır
    assert.match(read('src/components/musteriler/MusteriKarti.tsx'), /ctx\.go\(`\/packages\?paket=\$\{p\.id\}`\)/);
    assert.match(read('src/components/dashboard/GuzellikDashboard.tsx'), /setModalPreset\(\{ planId: plan\.id \}\); setModalCustomer\(customer\)/);
    assert.match(read('src/pages/PackagesPage.tsx'), /<BeautySessionModal customer=\{modalCustomer\} preset=\{\{ planId: modalPlanId \}\}/);
});

test('156: hak düzeltmesi eski sayının üstüne yazmıyor, iptal paketi açmıyor', () => {
    const hook = read('src/hooks/useOrgPackages.ts');
    assert.match(hook, /\.update\(patch\)\.eq\('id', planId\)\.eq\(column, prev\)\.select\('id'\)/);
    assert.match(hook, /plan\.status === 'cancelled' \? \{\} : \{ status: finished \? 'completed' : 'active' \}/);
});

test('156: paketler ve ödemeleri sayfa sayfa okunuyor', () => {
    const hook = read('src/hooks/useOrgPackages.ts');
    assert.match(hook, /readAllPages/);
    assert.doesNotMatch(hook, /\.limit\(500\)/);
    for (const path of ['src/hooks/usePackageCards.ts', 'src/pages/PackagesPage.tsx', 'src/pages/BeautyCashRegister.tsx']) {
        const src = read(path);
        assert.match(src, /readPlanPayments\(orgId\)/);
        assert.doesNotMatch(src, /\.not\('treatment_plan_id', 'is', null\)/);
    }
});
