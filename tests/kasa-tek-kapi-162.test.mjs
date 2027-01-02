/**
 * Kasa tek kapı (162 · 2027-01-02): ödeme ve kapanış tek işlemde, bir kez.
 *
 * Göçün DAVRANIŞI gerçek Postgres'te (PGlite) sınanıyor: ilgili tabloların
 * taslağı + üretimdeki gerçek kurallar (061'in plan tavanı, 111'in izi ve
 * politikaları, 142) + 162 (iki kez) + regresyon SQL'i. Korumalar tek tek
 * sökülünce regresyon düşmeli. PGLITE_DIR yoksa atlanır.
 *
 * PGlite tek bağlantılıdır: iki bilgisayarın AYNI ANDA basması burada arka
 * arkaya denenir, kilidin kendisi göç metninden doğrulanır.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const PGLITE_DIR = process.env.PGLITE_DIR;
const skip = !PGLITE_DIR && 'PGLITE_DIR yok';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const m162 = read('supabase/162_kasa_tek_kapi.sql');
const regression = read('supabase/tests/162_kasa_tek_kapi_regression.sql');

const STUB = `
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE auth.users (
        instance_id uuid, id uuid PRIMARY KEY, aud text, role text, email text, encrypted_password text,
        email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb, created_at timestamptz,
        updated_at timestamptz, confirmation_token text, email_change text, email_change_token_new text, recovery_token text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
        SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid $f$;
    CREATE TABLE organizations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text,
        owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
    CREATE FUNCTION handle_new_user() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
        BEGIN INSERT INTO organizations (name, owner_id) VALUES (NEW.email, NEW.id); RETURN NEW; END $f$;
    CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user();
    CREATE FUNCTION auth_user_org_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $f$
        SELECT id FROM organizations WHERE owner_id = auth.uid() $f$;
    CREATE FUNCTION has_timeflow_access(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT true $f$;
    CREATE TABLE customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE, name text, phone text);
    CREATE TABLE staff (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE, name text, role text);
    CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE, name text, price numeric(10,2));
    CREATE TABLE reservations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE, customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
        customer_name text, customer_phone text, date date NOT NULL, start_time time, end_time time, service text NOT NULL,
        status text NOT NULL, notes text, is_paid boolean NOT NULL DEFAULT false, group_id uuid, staff_id uuid, updated_at timestamptz,
        custom_fields jsonb NOT NULL DEFAULT '{}', adisyon_items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE treatment_plans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE, title text NOT NULL, total_amount numeric(10,2) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'active', staff_id uuid, reservation_id uuid, created_by uuid);
    CREATE TABLE treatment_installments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, customer_id uuid,
        treatment_plan_id uuid REFERENCES treatment_plans(id) ON DELETE CASCADE, amount numeric(10,2));
    CREATE TABLE payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
        reservation_id uuid REFERENCES reservations(id) ON DELETE SET NULL, product_id uuid REFERENCES products(id) ON DELETE SET NULL,
        staff_id uuid REFERENCES staff(id) ON DELETE SET NULL, treatment_plan_id uuid REFERENCES treatment_plans(id) ON DELETE SET NULL,
        installment_id uuid, created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
        type text NOT NULL DEFAULT 'service' CHECK (type IN ('service','product','other')), description text,
        amount numeric(10,2) NOT NULL CHECK (amount >= 0),
        method text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','card','transfer','other')),
        paid_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE discount_codes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        code text NOT NULL, percent int NOT NULL, redeemed_at timestamptz, redeemed_payment_id uuid REFERENCES payments(id) ON DELETE SET NULL);
    DO $d$ DECLARE t text; BEGIN
        FOREACH t IN ARRAY ARRAY['customers','staff','reservations','products','payments','treatment_plans','discount_codes'] LOOP
            EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
            EXECUTE format('CREATE POLICY p ON %I FOR ALL TO authenticated USING (organization_id IN (SELECT auth_user_org_ids())) WITH CHECK (organization_id IN (SELECT auth_user_org_ids()) AND has_timeflow_access(organization_id))', t);
        END LOOP; END $d$;
`;

/** Bir göçteki fonksiyonun son tanımı, olduğu gibi. */
const fn = (file, name) => {
    const m = read(file).match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`));
    assert.ok(m, `${file} içinde ${name} yok`);
    return m[0];
};
const m111 = read('supabase/111_kasa_duzeltme_izi.sql');

const fresh = async () => {
    const { PGlite } = await import(pathToFileURL(join(PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href);
    const db = new PGlite();
    await db.exec(STUB);
    // 111'in kolonları, kısıtları ve politikaları: ilk fonksiyonuna kadarı
    await db.exec(`${m111.slice(m111.indexOf('\nBEGIN;'), m111.indexOf('CREATE OR REPLACE FUNCTION'))}\nCOMMIT;`);
    await db.exec(fn('supabase/111_kasa_duzeltme_izi.sql', 'enforce_treatment_payment_integrity'));
    await db.exec(`CREATE TRIGGER trg_pay BEFORE INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION enforce_treatment_payment_integrity();`);
    await db.exec(fn('supabase/111_kasa_duzeltme_izi.sql', 'correct_payment'));
    await db.exec(fn('supabase/142_sunucu_yetki_butunluk.sql', 'staff_collect_payment'));
    return db;
};

test('162 PGlite: iki kez göç + regresyon geçiyor, geride iz kalmıyor', { skip }, async () => {
    const db = await fresh();
    await db.exec(m162);
    await db.exec(m162);
    const out = await db.exec(regression);
    assert.match(JSON.stringify(out.map((r) => r.rows)), /kasa tek kapı \(162\) regression: ok/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM payments')).rows[0].n, 0);
});

test('162 PGlite: göç yokken regresyon düşüyor', { skip }, async () => {
    await assert.rejects((await fresh()).exec(regression), /0: kapı yok/);
});

test('162 PGlite: aboneliği biten işletme tahsilat yazamaz', { skip }, async () => {
    const db = await fresh();
    await db.exec(m162);
    const u = '16200000-0000-4000-8000-000000000009';
    await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${u}', 'x');
        SELECT set_config('request.jwt.claims', '{"sub":"${u}"}', false);
        CREATE OR REPLACE FUNCTION has_timeflow_access(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT false $f$;`);
    await assert.rejects(db.query(`SELECT kasa_collect((SELECT id FROM organizations), gen_random_uuid(), ARRAY[gen_random_uuid()], NULL, '[]', true, '{}')`), /subscription_inactive/);
});

test('162: hesap ve plan okunmadan önce kilitleniyor, istek numarası da', () => {
    const body = fn('supabase/162_kasa_tek_kapi.sql', 'kasa_collect');
    const at = (re) => { const i = body.search(re); assert.ok(i > 0, String(re)); return i; };
    assert.ok(at(/pg_advisory_xact_lock/) < at(/v_repeated := EXISTS/));
    assert.ok(at(/ORDER BY r\.id FOR UPDATE/) < at(/INTO v_paid\s+FROM public\.payments\s+WHERE organization_id = p_org AND reservation_id/));
    assert.ok(at(/FROM public\.treatment_plans\s+WHERE id = p_plan AND organization_id = p_org\s+FOR UPDATE/) < at(/INTO v_paid\s+FROM public\.payments\s+WHERE treatment_plan_id/));
    assert.match(body, /SECURITY INVOKER/);
});

/** Göçten bir koruma sökülünce regresyon düşmeli. */
const sabotage = [
    ['aynı istek iki kez yazıyor', (s) => s.replace(/v_repeated := EXISTS \([^;]+;/, 'v_repeated := false;'), /2a /],
    ['ödenmiş hesaba yeniden yazıyor', (s) => s.replace('AND is_paid IS NOT TRUE) THEN\n                RETURN', 'AND false) AND false THEN\n                RETURN'), /3a /],
    ['telefonun ödemesi görülmüyor', (s) => s.replace("IF v_paid IS DISTINCT FROM round((p_seen ->> 'paid')::numeric, 2) THEN", 'IF false THEN'), /3c |kasa_total_mismatch/],
    ['değişen hesap fark edilmiyor', (s) => s.replace('AND (seen IS NULL OR', 'AND false AND (seen IS NULL OR'), /4a /],
    ['seansın geri açıldığı fark edilmiyor', (s) => s.replace("        p_status,\n        btrim", "        'x',\n        btrim"), /4b /],
    ['fiyatsız malzeme alarm veriyor', (s) => s.replace('public.kasa_items_total(p_items),\n', 'p_items,\n'), /4d /],
    ['eksik grup kapanıyor', (s) => s.replace("IF v_group IS NOT NULL AND", 'IF false AND'), /5a /],
    ['iptal edilen hizmet sayılıyor', (s) => s.replace("AND status <> 'cancelled' AND id <> ALL", 'AND id <> ALL'), /5b /],
    ['tutar denetlenmiyor', (s) => s.replace('IF v_due IS NULL OR (p_close', 'IF false AND (p_close'), /6a: /],
    ['kısmi ödeme hesabı kapatıyor', (s) => s.replace('IF p_close AND cardinality(v_ids) > 0 THEN', 'IF cardinality(v_ids) > 0 THEN'), /6c /],
    ['kapanış yazılmıyor', (s) => s.replace('IF p_close AND cardinality(v_ids) > 0 THEN', 'IF false THEN'), /1b hâl/],
    ['son indirim öteki alanları siliyor', (s) => s.replace("COALESCE(custom_fields, '{}'::jsonb) || p_fields", 'p_fields'), /8b /],
    ['yanan kod yeniden geçiyor', (s) => s.replace('AND organization_id = p_org AND redeemed_at IS NULL', 'AND organization_id = p_org'), /8d /],
    ['ürün payı yazılmıyor', (s) => s.replace('v_product, p_request)', 'NULL, p_request)'), /1c /],
    ['telefon ürün payını yazmıyor', (s) => s.replace('least(p_amount, greatest(0, round(v_product, 2)))', 'NULL'), /11a /],
    ['düzeltme ürün payını oranlamıyor', (s) => s.replace('round(v_old.product_amount * v_amount / v_old.amount, 2)', 'v_old.product_amount'), /11c /],
    ['başka işletmeye açık', (s) => s.replace('IF p_org IS NULL OR p_org NOT IN (SELECT public.auth_user_org_ids()) THEN', 'IF p_org IS NULL THEN'), /10a: /],
    ['kapı herkese açık', (s) => s.replace(/REVOKE ALL ON FUNCTION public\.kasa_collect[^;]+;/, ''), /0: kapının/],
];
for (const [name, edit, expected] of sabotage) {
    test(`162 PGlite söküm: ${name} → regresyon düşer`, { skip }, async () => {
        const broken = edit(m162);
        assert.notEqual(broken, m162, 'söküm uygulanamadı');
        const db = await fresh();
        await db.exec(broken);
        await assert.rejects(db.exec(regression), expected);
    });
}
