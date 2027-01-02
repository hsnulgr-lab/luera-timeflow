/**
 * Kasa para hataları (2027-01-02): kuruş, çift tahsilat, kopan bağlantı,
 * kapora, ürün payı, 1000+ satır. Sunucu tarafı `kasa-tek-kapi-162`de.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

// `@/…` yolları ve sahte supabase: modüller gerçekten çalıştırılıyor.
registerHooks({
    resolve(spec, context, next) {
        if (spec === '@/lib/supabase') return { url: 'data:text/javascript,export const supabase = { rpc: (...a) => globalThis.db.rpc(...a), from: (...a) => globalThis.db.from(...a) };', shortCircuit: true };
        if (spec.startsWith('@/')) return next(new URL(`src/${spec.slice(2)}.ts`, root).href, context);
        return next(spec, context);
    },
});
const para = await import('../src/lib/para.ts');
const hesap = await import('../src/lib/hesap.ts');
const kapi = await import('../src/lib/kasaKapisi.ts');
const okuma = await import('../src/lib/odemeOkuma.ts');
const defter = await import('../src/lib/kasaDefteri.ts');
const { commissionFor } = await import('../src/lib/staffCommission.ts');
const { serviceProfitability, staffProductivity } = await import('../src/lib/profitability.ts');

const SERVICES = [
    { id: 's1', name: 'Cilt bakımı', price: 1000, duration: 60, color: '#000' },
    { id: 's2', name: 'Kaş', price: 250.5, duration: 15, color: '#000' },
];
const res = (over = {}) => ({
    id: 'r1', customerId: 'c1', customerName: 'Örnek Müşteri', customerPhone: '', date: '2026-12-30',
    startTime: '10:00', endTime: '11:00', service: 'Cilt bakımı', status: 'completed', staffId: 'u1', createdAt: '', ...over,
});
const pay = (over = {}) => ({
    id: 'p1', organizationId: 'o1', reservationId: 'r1', type: 'service', amount: 1000, method: 'cash',
    paidAt: '2026-12-30T09:00:00.000Z', createdAt: '2026-12-30T09:00:00.000Z', ...over,
});
const KREM = { id: 'i1', name: 'Krem', price: 400, qty: 1, kind: 'product', productId: 'x1' };

// ── Kuruş ───────────────────────────────────────────────────────────────────

test('yazılan tutar: virgül kuruştur, nokta binliktir, hiçbir yazı yüz katına çıkmaz', () => {
    for (const [text, want] of [
        ['150,50', 150.5], ['150,5', 150.5], ['150.50', 150.5], ['1.000', 1000], ['1.000,50', 1000.5],
        ['1,000.50', 1000.5], ['12.500', 12500], ['1000', 1000], ['₺1.250', 1250], ['', 0], ['abc', 0], [',5', 0.5], ['150,', 150], ['-50', 50],
    ]) assert.equal(para.parseTl(text), want, text);
});

test('alan doldurulup geri okununca aynı tutar çıkar; ekran kuruşu saklamaz', () => {
    for (const n of [1, 999.99, 1000, 1250.5, 12345.67, 0.01]) {
        assert.equal(para.parseTl(para.inputTl(n)), n);
        assert.equal(para.parseTl(para.tl(n)), n);
    }
    assert.equal(para.tl(1250.5), '₺1.250,50');
    assert.equal(para.tl(1250), '₺1.250');
    assert.equal(para.kurus(0.1 + 0.2), 0.3);
    assert.equal(para.kurus(1.005), 1.01);
});

test('ürün payı parçalara dağılınca kuruş kaybolmaz', () => {
    const bill = { gross: 1400, products: 400, net: 1400 };
    assert.deepEqual(para.productShares(bill, 0, [1400]), [400]);
    for (const rows of [[700, 700], [466.67, 466.67, 466.66], [0.01, 1399.99], [1000, 400]]) {
        const shares = para.productShares(bill, 0, rows);
        assert.equal(para.kurus(shares.reduce((a, b) => a + b, 0)), 400, String(rows));
        shares.forEach((s, i) => assert.ok(s >= 0 && s <= rows[i]));
    }
    // Kapora önce alındı, kalan sonra: ikisinin toplamı yine ürünün neti.
    const first = para.productShares(bill, 0, [300])[0], rest = para.productShares(bill, 300, [1100])[0];
    assert.equal(para.kurus(first + rest), 400);
    // İndirim ürünü de küçültür.
    assert.deepEqual(para.productShares({ gross: 1400, products: 400, net: 700 }, 0, [700]), [200]);
    assert.deepEqual(para.productShares({ gross: 1000, products: 0, net: 1000 }, 0, [500, 500]), [0, 0]);
});

// ── Hesap ───────────────────────────────────────────────────────────────────

test('hesap: hizmet + kalemler − indirim; kuruşlu fiyat yuvarlanmaz', () => {
    const bill = hesap.billOf([res({ service: 'Kaş', adisyonItems: [{ ...KREM, qty: 2 }] })], SERVICES, true);
    assert.deepEqual(bill, { gross: 1050.5, products: 800, discount: 0, net: 1050.5 });
});

test('% kodu sonradan eklenen kaleme de işler, elle indirim sabit kalır', () => {
    const fields = { cash_discount_code: 'ORNEK10', cash_discount_percent: 10, cash_discount_amount: 100 };
    assert.equal(hesap.billOf([res({ customFields: fields })], SERVICES, true).discount, 100);
    assert.equal(hesap.billOf([res({ customFields: fields, adisyonItems: [KREM] })], SERVICES, true).discount, 140);
    assert.equal(hesap.billOf([res({ customFields: { cash_discount_amount: 100 }, adisyonItems: [KREM] })], SERVICES, true).discount, 100);
    // İndirim hesaptan büyük olamaz.
    assert.equal(hesap.billOf([res({ customFields: { cash_discount_amount: 5000 } })], SERVICES, true).net, 0);
});

test('paketten karşılanan seans ücretsiz, yanında satılan ürün ücretli', () => {
    const r = res({ customFields: { paket_plan_id: 'plan-1' }, adisyonItems: [KREM] });
    assert.equal(hesap.billOf([r], SERVICES, true).net, 400);
    assert.equal(hesap.billOf([r], SERVICES, false).net, 1400, 'paket motoru olmayan sektörde seans ücretli');
});

test('hesaba bugüne kadar alınan: grubun bütün üyeleri, kuruşu kuruşuna', () => {
    const members = [{ id: 'r1' }, { id: 'r2' }];
    assert.equal(hesap.paidOn([pay({ amount: 0.1 }), pay({ id: 'p2', reservationId: 'r2', amount: 0.2 }), pay({ id: 'p3', reservationId: 'r9' }), pay({ id: 'p4', reservationId: undefined })], members), 0.3);
});

test('ödemeyle birlikte son indirim ve kullanılan kod yazılır, kullanılmış kod yeniden yazılmaz', () => {
    const r = res({ customFields: { cash_discount_code_id: 'k1', cash_discount_amount: 100 } });
    assert.deepEqual(hesap.discountAtPayment(r, 140), { codeId: 'k1', fields: { cash_discount_amount: 140, cash_discount_redeemed: true } });
    const used = res({ customFields: { cash_discount_code_id: 'k1', cash_discount_amount: 140, cash_discount_redeemed: true } });
    assert.deepEqual(hesap.discountAtPayment(used, 140), { codeId: undefined, fields: undefined });
});

// ── Kapı: istek numarası ────────────────────────────────────────────────────

const answerOk = (args) => ({ data: { status: 'ok', payments: args.p_rows.map((r, i) => ({ id: `db-${i}`, organization_id: args.p_org, amount: r.amount, method: r.method, type: r.type, product_amount: r.product_amount, paid_at: '2026-12-30T09:00:00Z', created_at: '2026-12-30T09:00:00Z' })), reservations: [] }, error: null });
/** Her çağrıda sıradaki cevabı verir; gidenleri kaydeder. */
function gateWith(...answers) {
    const sent = [];
    globalThis.db = {
        rpc(name, args) {
            assert.equal(name, 'kasa_collect');
            sent.push(args);
            const answer = answers[Math.min(sent.length, answers.length) - 1];
            return { abortSignal: () => Promise.resolve(typeof answer === 'function' ? answer(args) : answer) };
        },
    };
    return sent;
}
const DROPPED = { data: null, error: { message: 'Failed to fetch', code: '', details: '' } };
const bill = (over = {}) => ({ orgId: 'o1', members: [res()], close: true, total: 1000, paid: 0, rows: [{ amount: 1000, method: 'card' }], ...over });

test('kapı, kasiyerin ekranda gördüğünü gönderir', async () => {
    const sent = gateWith(answerOk);
    const out = await kapi.collectThroughGate(bill({ total: 1400, paid: 200, rows: [{ amount: 1200, method: 'card', productAmount: 342.86, staffId: 'u1' }], members: [res({ adisyonItems: [KREM] })] }));
    assert.equal(out.status, 'ok');
    assert.equal(out.payments[0].productAmount, 342.86);
    const { p_seen, p_rows, p_close, p_reservations } = sent[0];
    assert.deepEqual([p_seen.total, p_seen.paid, p_seen.group, p_close], [1400, 200, true, true]);
    assert.deepEqual(p_reservations, ['r1']);
    assert.deepEqual(p_seen.members[0].adisyon_items, [KREM]);
    assert.equal(p_rows[0].staff_id, 'u1');
});

test('çift tık: ikinci istek yola çıkmaz, iki tık aynı cevabı alır', async () => {
    const sent = gateWith((a) => new Promise((r) => setTimeout(() => r(answerOk(a)), 20)));
    const [a, b] = await Promise.all([kapi.collectThroughGate(bill()), kapi.collectThroughGate(bill())]);
    assert.equal(sent.length, 1);
    assert.deepEqual([a.status, b.status], ['ok', 'ok']);
});

test('bağlantı koparsa istek AYNI numarayla yinelenir; kasiyer yeniden basınca da numara değişmez', async () => {
    const sent = gateWith(DROPPED, DROPPED, answerOk, answerOk);
    const input = bill({ rows: [{ amount: 1000, method: 'transfer' }] });
    const first = await kapi.collectThroughGate(input);
    assert.equal(first.status, 'error');
    assert.match(first.message, /Bağlantı koptu.*ikinci kez yazılmaz/);
    assert.equal(sent.length, 2, 'bir kez kendiliğinden denedi');
    assert.equal((await kapi.collectThroughGate(input)).status, 'ok');
    assert.equal(new Set(sent.map((s) => s.p_request)).size, 1, 'üç istek de aynı numara');
    // Kesin cevap geldi: sonraki tahsilat yeni numara alır.
    await kapi.collectThroughGate(input);
    assert.equal(new Set(sent.map((s) => s.p_request)).size, 2);
});

test('kesin ret numarayı bırakır; veritabanı bağlantısı koptuysa numara durur', async () => {
    let sent = gateWith({ data: null, error: { code: '22023', message: 'kasa_total_mismatch' } }, answerOk);
    const input = bill({ rows: [{ amount: 1000, method: 'cash' }] });
    const refused = await kapi.collectThroughGate(input);
    assert.match(refused.message, /hiçbir şey yazılmadı/);
    assert.equal(sent.length, 1, 'ret yinelenmez');
    await kapi.collectThroughGate(input);
    assert.notEqual(sent[0].p_request, sent[1].p_request);

    sent = gateWith({ data: null, error: { code: '57P01', message: 'terminating connection' } }, answerOk);
    assert.equal((await kapi.collectThroughGate(input)).status, 'ok');
    assert.equal(sent[0].p_request, sent[1].p_request);
});

test('göç çalışmadıysa açıkça söylenir, hiçbir yedek yol para yazmaz', async () => {
    gateWith({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    const out = await kapi.collectThroughGate(bill());
    assert.match(out.message, /veritabanı güncellemesi \(162\) bekliyor\. Hiçbir şey yazılmadı/);
    assert.doesNotMatch(read('src/lib/kasaKapisi.ts'), /\.insert\(|\.update\(/);
});

test('başka ekran aldıysa neden ve saat söylenir', async () => {
    gateWith({ data: { status: 'already', paid: 1000, last: { amount: 1000, method: 'card', paid_at: '2026-12-30T09:05:00Z' } }, error: null });
    const out = await kapi.collectThroughGate(bill());
    assert.equal(out.status, 'already');
    assert.match(out.message, /zaten ödenmiş \(\d\d:\d\d, kart\)\. İkinci kez yazılmadı/);
    gateWith({ data: { status: 'changed', reason: 'bill' }, error: null });
    assert.match((await kapi.collectThroughGate(bill())).message, /Hesap bu arada değişti/);
});

test('diş: satır planlara en eskiden bölünür, plan borcunu önce hizmet kapatır', () => {
    const parts = kapi.splitOverPlans(
        [{ amount: 1000, method: 'card', productAmount: 300 }, { amount: 500, method: 'cash', productAmount: 0 }],
        [{ id: 'a', title: 'A', remaining: 600 }, { id: 'b', title: 'B', remaining: 200.5 }],
    );
    assert.deepEqual(parts.map((p) => [p.plan?.id, p.row.amount, p.row.productAmount, p.row.method]), [
        ['a', 600, 0, 'card'], ['b', 200.5, 100.5, 'card'], [undefined, 199.5, 199.5, 'card'], [undefined, 500, 0, 'cash'],
    ]);
    assert.equal(para.kurus(parts.reduce((s, p) => s + p.row.amount, 0)), 1500);
});

// ── Okuma ───────────────────────────────────────────────────────────────────

/** Sunucu gibi: bir istekte en çok 1000 satır. */
function tableOf(rows) {
    let requests = 0;
    globalThis.db = {
        from: () => {
            const q = {
                select: () => q, eq: () => q, order: () => q, gte: () => q, lte: () => q, in: () => q,
                range: (a, b) => { requests += 1; return Promise.resolve({ data: rows.slice(a, Math.min(b + 1, a + 1000)), error: null }); },
            };
            return q;
        },
    };
    return () => requests;
}
const dbRow = (i, minutesAgo) => ({ id: `p${i}`, organization_id: 'o1', type: 'service', amount: '10.00', method: 'cash', paid_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), created_at: '', product_amount: null });

test('ayda 1000’den çok tahsilat: hepsi okunur, listenin nereden başladığı bilinir', async () => {
    // 2.600 tahsilat son 20 günde, 1.400'ü daha eski (toplam 4.000).
    const rows = [...Array.from({ length: 2600 }, (_, i) => dbRow(i, i * 11)), ...Array.from({ length: 1400 }, (_, i) => dbRow(2600 + i, 60 * 24 * 40 + i * 60))];
    const requests = tableOf(rows);
    const out = await okuma.readRecentPayments('o1');
    assert.ok(out.payments.filter((p) => Date.parse(p.paidAt) > Date.now() - 31 * 86_400_000).length === 2600);
    assert.ok(out.coveredFrom && Date.parse(out.coveredFrom) < okuma.recentStart().getTime());
    assert.equal(requests(), 3, 'gerekenden fazlası okunmaz');
});

test('küçük salonda ilk sayfa bütün geçmiştir', async () => {
    const requests = tableOf([dbRow(1, 5), dbRow(2, 60 * 24 * 300)]);
    const out = await okuma.readRecentPayments('o1');
    assert.equal(out.payments.length, 2);
    assert.equal(out.coveredFrom, null);
    assert.equal(requests(), 1);
});

test('telefondan düzeltilen tahsilat listede iki kez durmaz', () => {
    const list = okuma.mergePayments([pay()], [pay({ id: 'p2', amount: 800, correctedFrom: 'p1', paidAt: '2026-12-30T09:00:00.000Z' })]);
    assert.deepEqual(list.map((p) => [p.id, p.amount]), [['p2', 800]]);
    // Düzeltmenin haberi önce gelse de sonuç aynı.
    assert.deepEqual(okuma.mergePayments(list, [pay()]).map((p) => p.id), ['p2']);
    // Sunucudan okunan hesapta silinmiş ödeme kalmaz.
    assert.deepEqual(okuma.replaceBills([pay(), pay({ id: 'x', reservationId: 'r2' })], ['r1'], []).map((p) => p.id), ['x']);
});

// ── Gün sonu, prim, kârlılık ────────────────────────────────────────────────

test('gün sonu: hizmetle birlikte alınan ürün "Ürün"e yazılır, toplam değişmez', () => {
    const moves = defter.buildMoves([pay({ amount: 1400, productAmount: 400, paidAt: '2026-12-30T12:00:00' }), pay({ id: 'p2', amount: 250.5, paidAt: '2026-12-30T12:00:00' })], [], [], '2026-12-30', '2026-12-30');
    const s = defter.summarize(moves);
    assert.deepEqual([s.byIncome.service, s.byIncome.product, s.income], [1250.5, 400, 1650.5]);
});

test('gün sonu: düzeltme "silindi" sayılmaz, geri alma sayılır', () => {
    const stamped = (over) => defter.mapStampedRow({ id: 'v', voided_at: '2026-12-30T12:00:00', amount: '300', method: 'cash', ...over });
    const s = defter.summarize(defter.buildMoves([], [stamped({ id: 'a', void_reason: 'correction' }), stamped({ id: 'b', void_reason: 'revert' })], [], '2026-12-30', '2026-12-30'));
    assert.deepEqual([s.voidCount, s.voidTotal], [1, 300]);
});

test('prim: satılan üründen verilmez; 162 öncesi kayıt eskisi gibi', () => {
    const member = { id: 'u1', commissionRate: 10 };
    const of = (...payments) => commissionFor(member, { payments, reservations: [res()], services: SERVICES });
    assert.deepEqual([of(pay({ staffId: 'u1', amount: 1400, productAmount: 400 })).revenue, of(pay({ staffId: 'u1', amount: 1400, productAmount: 400 })).commission], [1000, 100]);
    assert.equal(of(pay({ amount: 1400, productAmount: 400 })).commission, 100, 'personelsiz satırda da randevudan dağılır');
    assert.equal(of(pay({ staffId: 'u1', amount: 1400 })).commission, 140);
    assert.equal(of(pay({ staffId: 'u1', amount: 400, type: 'product' })).commission, 0);
});

test('prim ve kârlılık: paketten karşılanan seans öteki hizmetin parasından pay almaz', () => {
    const group = [res({ groupId: 'g', staffId: 'u1', customFields: { paket_plan_id: 'plan-1' } }), res({ id: 'r2', groupId: 'g', staffId: 'u2', service: 'Kaş', startTime: '11:00' })];
    const ctx = { payments: [pay({ amount: 250.5 })], reservations: group, services: SERVICES };
    assert.equal(commissionFor({ id: 'u1', commissionRate: 10 }, ctx).revenue, 0);
    assert.equal(commissionFor({ id: 'u2', commissionRate: 10 }, ctx).revenue, 251);
    const rows = serviceProfitability({ ...ctx, products: [], staff: [], range: { from: '2026-12-01', to: '2026-12-31' } });
    assert.deepEqual(rows.map((r) => r.name), ['Kaş']);
});

test('kârlılık: ürün hizmetin cirosuna yazılmaz, uzmanın cirosunda kalır', () => {
    const ctx = { payments: [pay({ amount: 1400, productAmount: 400 })], reservations: [res()], services: SERVICES, products: [], staff: [{ id: 'u1', name: 'Uzman' }], range: { from: '2026-12-01', to: '2026-12-31' } };
    assert.equal(serviceProfitability(ctx)[0].revenue, 1000);
    assert.equal(staffProductivity(ctx)[0].revenue, 1400);
});

// ── Başka kapı yok ──────────────────────────────────────────────────────────

test('randevu hesabını kapıdan geçmeden alan pencere kalmadı', () => {
    const files = readdirSync(new URL('src/', root), { recursive: true }).filter((f) => /\.tsx?$/.test(f));
    // `addPayment` yalnız randevusuz işlerde: serbest satış, masa, paket peşinatı, diş planı/viziti.
    const users = files.filter((f) => /\baddPayment\b/.test(read(`src/${f}`))).sort();
    assert.deepEqual(users, [
        'components/dental/TreatmentPlans.tsx', 'hooks/usePayments.ts', 'lib/allocatePayment.ts', 'mobile/MobileAdisyonSheet.tsx',
        'mobile/TahsilatSheet.tsx', 'pages/BeautyPackages.tsx', 'pages/DentalVisitPage.tsx', 'pages/KasaPage.tsx', 'pages/MasaPage.tsx',
    ]);
    for (const f of ['components/reservations/AdisyonModal.tsx', 'components/reservations/EditReservationModal.tsx', 'mobile/pages/MobileKasa.tsx', 'mobile/pages/MobileCalendar.tsx', 'pages/KasaPage.tsx'])
        assert.match(read(`src/${f}`), /useKasaKapisi\(paymentsApi\)/, f);
});

test('para alanları kuruş kabul eder', () => {
    for (const f of ['pages/KasaPage.tsx', 'pages/BeautyCashRegister.tsx', 'mobile/TahsilatSheet.tsx', 'components/kasa/KasaDefteri.tsx', 'components/reservations/AdisyonModal.tsx']) {
        const src = read(`src/${f}`);
        assert.match(src, /cleanTl\(/, f);
        assert.doesNotMatch(src, /\[\^0-9\]/, `${f}: rakam dışını silen alan 150,50'yi 15.050 yapar`);
        assert.doesNotMatch(src, /type="number"/, f);
    }
});

test('kapora alınmış hesap randevu penceresinde "ödendi" görünmez, kalanı istenir', () => {
    const src = read('src/components/reservations/AdisyonModal.tsx');
    assert.match(src, /const due = kurus\(Math\.max\(0, net - paid\)\);/);
    assert.match(src, /const isPaid = billRes\.every\(x => x\.isPaid\) \|\| \(resPayments\.length > 0 && \(due <= 0 \|\| r\.status === 'cancelled'\)\);/);
    assert.match(src, /collectBill\(members, due > 0 \? \[\{ amount: due,/);
});
