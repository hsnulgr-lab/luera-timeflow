import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Tek kişilik salon sadeleştirmesi (2026-12-29). Ekipli panel aynı kalır:
// kaldırılan her parça `solo` koşuluna bağlıdır.
const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const panel = read('components/dashboard/GuzellikDashboard.tsx');

test('tek ünite tek kişide gizlenir, ekipte ve birden çok ünitede durur', () => {
    assert.match(panel, /if \(solo && n === 1\) \{/);
});

test('"Bekleme odası boş" tek kişide yazılmaz ama Randevusuz müşteri düğmesi kalır', () => {
    assert.match(panel, /\(!solo \|\| waiting\.length > 0\) && <div className="gz-wait-txt">/);
    const wait = panel.slice(panel.indexOf('<div className="gz-wait">'));
    assert.match(wait.slice(0, 2600), /<\/div>\}\s*<button type="button" className=\{cn\('gz-btn line'/);
});

test('sıradaki müşteri yan kutuda tekrar etmez, kutu yalnız içeride biri varken çıkar', () => {
    const from = panel.indexOf('<aside className="gz-side"');
    const side = panel.slice(from, panel.indexOf('Boş aralıklar ·', from));
    assert.ok(from > 0 && side.length > 200);
    assert.match(side, /\{current && <div className="gz-side-now">/);
    assert.doesNotMatch(side, /<span>Sıradaki<\/span>|<b>.*Boştasınız/);
});

test('kurulum balonu kalan işi söyler, "3 / 3" demez', () => {
    const s = read('components/layout/SetupBanner.tsx');
    assert.match(s, /Kurulumda \{left\} adım kaldı/);
    assert.match(s, /SETUP_SCREENS\.length - progress\.done\.length/);
    assert.doesNotMatch(s, /\} \/ \{SETUP_SCREENS\.length\}/);
});

test('tek kişide takvim süzgeci ve son kişiyi silme düğmesi yok', () => {
    assert.match(read('pages/CalendarPage.tsx'), /staff\.length > 1 && solo !== true && \(/);
    assert.match(read('pages/StaffPage.tsx'), /staff\.length > 1 && <IBtn onClick=\{\(\)=>handleDelete\(member\)\}/);
});

test('Seanslar sayfası "rezervasyon" demez', () => {
    // Kod adları (BeautyReservationsPage vb.) İngilizce; ekrandaki Türkçe sözcük aranır.
    assert.doesNotMatch(read('pages/BeautyReservationsPage.tsx'), /rezervasyon/i);
});

test('tek ünitede salon paneli alçak sıradır', () => {
    const css = read('components/dashboard/beautyOps.css');
    assert.match(css, /\.gz-salon\.low \.gz-next \{[^}]*flex-direction: row/);
});
