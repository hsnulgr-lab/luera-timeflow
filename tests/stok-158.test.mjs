/**
 * Stok kendiliğinden düşer, geri alınınca döner (158 · 2027-01-01).
 *
 * Göçün DAVRANIŞI gerçek Postgres'te (PGlite) sınanıyor: ilgili tabloların
 * taslağı + üretimdeki gerçek stok göçleri (074, 090'ın indeksi, 111'in iz
 * alanları) + 158 (iki kez) + supabase/tests/158_stok_otomatik_regression.sql.
 * Korumalar tek tek sökülünce regresyon düşmeli. PGLITE_DIR yoksa atlanır.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const PGLITE_DIR = process.env.PGLITE_DIR;
const skip = !PGLITE_DIR && 'PGLITE_DIR yok';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const m158 = read('supabase/158_stok_otomatik.sql');
const m161 = read('supabase/161_stok_hesap_silme.sql');
const regression = read('supabase/tests/158_stok_otomatik_regression.sql');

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
    CREATE TABLE services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE, name text, price numeric,
        recipe jsonb NOT NULL DEFAULT '[]', created_at timestamptz DEFAULT now());
    CREATE TABLE reservations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        organization_id uuid REFERENCES organizations(id) ON DELETE CASCADE, customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
        customer_name text, customer_phone text, date date NOT NULL, start_time time, end_time time, service text NOT NULL,
        status text NOT NULL, notes text, is_paid boolean NOT NULL DEFAULT false, group_id uuid,
        custom_fields jsonb NOT NULL DEFAULT '{}', adisyon_items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, name text, price numeric(10,2) NOT NULL DEFAULT 0,
        category text, is_active boolean NOT NULL DEFAULT true, created_at timestamptz DEFAULT now());
    CREATE TABLE payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        reservation_id uuid REFERENCES reservations(id) ON DELETE SET NULL, product_id uuid REFERENCES products(id) ON DELETE SET NULL,
        type text NOT NULL DEFAULT 'service', description text, amount numeric(10,2) NOT NULL,
        voided_at timestamptz, void_reason text, corrected_from uuid REFERENCES payments(id) ON DELETE SET NULL);
    DO $d$ DECLARE t text; BEGIN
        FOREACH t IN ARRAY ARRAY['customers','services','reservations','products','payments'] LOOP
            EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
            EXECUTE format('CREATE POLICY p ON %I FOR ALL TO authenticated USING (organization_id IN (SELECT auth_user_org_ids())) WITH CHECK (organization_id IN (SELECT auth_user_org_ids()))', t);
        END LOOP; END $d$;
    CREATE PUBLICATION supabase_realtime;
`;

const fresh = async () => {
    const { PGlite } = await import(pathToFileURL(join(PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href);
    const db = new PGlite();
    await db.exec(STUB);
    await db.exec(read('supabase/074_stock.sql'));
    await db.exec(`CREATE UNIQUE INDEX uq_stock_usage_reservation_product ON public.stock_movements (reservation_id, product_id) WHERE type = 'usage';`);
    return db;
};

test('158 PGlite: iki kez göç + regresyon geçiyor, geride iz kalmıyor', { skip }, async () => {
    const db = await fresh();
    await db.exec(m158);
    await db.exec(m158);
    const pub = await db.query("SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime'");
    assert.deepEqual(pub.rows, [{ tablename: 'stock_movements' }], 'telefonda biten seans açık sayfaya haber vermeli');
    const out = await db.exec(regression);
    assert.match(JSON.stringify(out.map((r) => r.rows)), /stok otomatik \(158\) regression: ok/);
    const left = await db.query('SELECT count(*)::int AS n FROM stock_movements');
    assert.equal(left.rows[0].n, 0);
});

test('158 PGlite: göç yokken regresyon düşüyor', { skip }, async () => {
    const db = await fresh();
    await assert.rejects(db.exec(regression), /0: /);
});

/** Göçten bir koruma sökülünce regresyon düşmeli. */
const sabotage = [
    ['seans geri alınınca dönmüyor', (s) => s.replace("CASE WHEN v_done THEN v_new -> 'usage' ELSE '{}'::jsonb END", "v_new -> 'usage'"), /1d: /],
    ['biten seans baştan hesaplanıyor', (s) => s.replace("CASE WHEN v_done AND v_was_done THEN v_old -> 'usage' END", 'NULL'), /5b: /],
    ['×1 bir ml sayılıyor', (s) => s.replace("IN ('adet', 'tane', 'çift')", "IS NOT NULL"), /4a: /],
    ['malzeme reçetenin üstüne düşüyor', (s) => s.replace('WHEN l.used IS NULL THEN l.recipe_qty', 'WHEN true THEN l.recipe_qty + COALESCE(l.used, 0)'), /4a: /],
    ['artılı ad hiç bütün aranmıyor', (s) => s.replace('AND btrim(name) = v_name)', 'AND false)'), /2c: /],
    ['hesap açılınca satış dönmüyor', (s) => s.replace("CASE WHEN v_paid THEN v_new -> 'sale' ELSE '{}'::jsonb END", "v_new -> 'sale'"), /6c: /],
    ['eski Kasa iki kez düşüyor', (s) => s.replace("IF current_user = 'authenticated' THEN", 'IF false THEN'), /6b: /],
    ['eski satış satırı yerinde kalıyor', (s) => s.replace('WHERE id IN (SELECT id FROM public.stock_legacy_sales(p_res) WHERE product_id = r.product_id)', 'WHERE false'), /6f: /],
    ['düzeltme ürünü iade ediyor', (s) => s.replace("AND NEW.void_reason = 'revert')", ')'), /7b: /],
    ['düzeltilen satış yeni kayda geçmiyor', (s) => s.replace('SET payment_id = NEW.id WHERE payment_id = NEW.corrected_from', 'SET payment_id = payment_id WHERE false'), /7c: /],
    ['sayım farkı üstlenmiyor', (s) => s.replace('SET delta = c.delta - r.diff', 'SET delta = c.delta'), /8c: /],
    ['geçmiş gün bugün sayılıyor', (s) => s.replace('IF p_res.date < v_today THEN', 'IF false THEN'), /8c: /],
    ['sayımdan sonra yeniden biten iki kez düşüyor', (s) => s.replace('SELECT max(c.created_at) > m.created_at AND max(c.created_at) < m.voided_at', 'SELECT bool_or(false)'), /8j: /],
    ['geri alınan seans eski saatinde kalıyor', (s) => s.replace('SELECT max(c.created_at) > m.created_at AND max(c.created_at) < m.voided_at', 'SELECT bool_or(true)'), /8k: /],
    ['stoku tutulmayan gün', (s) => s.replace('ELSIF v_past IS NULL OR EXISTS (', 'ELSIF true OR EXISTS ('), /8i: /],
    ['silinen seans dönmüyor', (s) => s.replace("WHERE reservation_id = OLD.id AND type = 'usage'", "WHERE false AND type = 'usage'"), /9b: /],
    ['silinen seans satışı da döndürüyor', (s) => s.replace("WHERE reservation_id = OLD.id AND type = 'usage'", 'WHERE reservation_id = OLD.id'), /9b: /],
    ['bağlı hareket elle geri alınıyor', (s) => s.replace('IF v_row.reservation_id IS NOT NULL OR v_row.payment_id IS NOT NULL THEN', 'IF false THEN'), /10: seansa bağlı/],
    ['damgalı satır görünüyor', (s) => s.replace('AS RESTRICTIVE FOR SELECT TO authenticated USING (voided_at IS NULL)', 'AS RESTRICTIVE FOR SELECT TO authenticated USING (true)'), /10: geri alınan/],
    ['hareket elle siliniyor', (s) => s.replace('AS RESTRICTIVE FOR DELETE TO authenticated USING (false)', 'AS RESTRICTIVE FOR DELETE TO authenticated USING (true)'), /10: hareket silindi/],
    ['takibi kapalı ürün düşüyor', (s) => s.replaceAll('AND p.tracks_stock IS NOT FALSE', ''), /11: /],
    ['başka salonun ürünü düşüyor', (s) => s.replace('WHERE p.organization_id = p_org\n', 'WHERE true\n'), /11: /],
    ['hata sessizce yutuluyor', (s) => s.replace("VALUES (NEW.id, NEW.organization_id, SQLSTATE || ' ' || SQLERRM)", "SELECT NEW.id, NEW.organization_id, '' WHERE false"), /14: hata sessiz/],
    ['hata seansı durduruyor', (s) => s.replace(/WHEN OTHERS THEN\n        RAISE WARNING[^\n]+/, 'WHEN OTHERS THEN RAISE;'), /t158_engel/],
    ['düşülemeyenin yalnız farkı yazılıyor', (s) => s.replace('IF NOT v_failed THEN', 'IF true THEN'), /14b: /],
    ['başka salonun uyarısı görünüyor', (s) => s.replace('FOR SELECT TO authenticated USING (organization_id IN (SELECT public.auth_user_org_ids()))', 'FOR SELECT TO authenticated USING (true)'), /12: başka salonun uyarısı/],
    ['başka salonun hareketi geri alınıyor', (s) => s.replace('AND organization_id IN (SELECT public.auth_user_org_ids())\n       FOR UPDATE', 'FOR UPDATE'), /12: /],
    ['aynı mal iki kez giriyor', (s) => s.replace("VALUES ((v ->> 'id')::uuid, p_org, v_pid, 'in'", "VALUES (gen_random_uuid(), p_org, v_pid, 'in'"), /15a: /],
    ['gelen malın stoğu tutulmaya başlamıyor', (s) => s.replace('is_active = true, tracks_stock = true', 'is_active = true'), /15: gelen malın/],
    ['kaldırılan ürün düşüyor', (s) => s.replaceAll('AND p.is_active IS NOT FALSE', ''), /15k: /],
    ['kaldırılan ürün malı gelince dönmüyor', (s) => s.replace('is_active = true, tracks_stock = true', 'tracks_stock = true'), /15: kaldırılan/],
    ['şişe fiyatı kuruş kayıyor', (s) => s.replace('ALTER COLUMN cost TYPE NUMERIC(14,6),', ''), /15: fiyat/],
    ['düzeltilen mal eksiye dönüyor', (s) => s.replace("WHEN type = 'in' THEN v_qty ELSE -v_qty END", 'ELSE -v_qty END'), /16d: /],
    ['reçete değişince düzeltme kayboluyor', (s) => s.replace(/    PERFORM public\.stock_session_sync\(v_res, 'usage', jsonb_build_object\(v_row\.product_id, -1\),\n[^\n]+\n/, ''), /16f: /],
    ['bitmemiş seansa malzeme yazılıyor', (s) => s.replace("IF v_res.status IS DISTINCT FROM 'completed' THEN\n        RAISE EXCEPTION 'session_not_done'", "IF false THEN\n        RAISE EXCEPTION 'session_not_done'"), /16: bitmemiş/],
    ['satış buradan düzeliyor', (s) => s.replace("IF v_row.type IN ('sale', 'count') OR v_row.payment_id IS NOT NULL THEN", 'IF false THEN'), /16: /],
    ['geçmiş günün seansı ertesi güne yazılıyor', (s) => s.replace("m.happened_at - interval '1 second'", 'm.happened_at'), /17: /],
    ['başka salonun hareketi düzeliyor', (s) => s.replace('WHERE id = p_movement AND organization_id IN (SELECT public.auth_user_org_ids());', 'WHERE id = p_movement;'), /12: /],
];
for (const [name, edit, expected] of sabotage) {
    test(`158 PGlite söküm: ${name} → regresyon düşer`, { skip }, async () => {
        const broken = edit(m158);
        assert.notEqual(broken, m158, 'söküm uygulanamadı');
        const db = await fresh();
        await db.exec(broken);
        await assert.rejects(db.exec(regression), expected);
    });
}

// ── 161 · hesap silme ───────────────────────────────────────────────────────
// Silme zinciri anahtarların KURULUŞ sırasıyla yürür; üretimde seans, işletmeden
// önce siliniyor. Taslağın kendi sırası bunu gizlemişti. Üretimin sırası 'stok en
// sonda' (001 seans, 003 işletme, 074 stok). Regresyon yalnız ilk iki sırada koşar:
// her şeyi tek işlemde yazdığı için ötekilerde, 158 hiç yokken de takılıyor.
const FK = (t, c, ref, on) => `ALTER TABLE ${t} DROP CONSTRAINT ${t}_${c}_fkey; ALTER TABLE ${t} ADD CONSTRAINT ${t}_${c}_fkey FOREIGN KEY (${c}) REFERENCES ${ref}(id) ON DELETE ${on};`;
const ORG_LAST = FK('organizations', 'owner_id', 'auth.users', 'CASCADE');
const ORDERS = {
    taslak: '',
    'işletme seanstan sonra': ORG_LAST,
    'stok en sonda': ORG_LAST + FK('stock_movements', 'organization_id', 'organizations', 'CASCADE') + FK('stock_movements', 'created_by', 'auth.users', 'SET NULL'),
    'işletme en sonda': FK('stock_movements', 'created_by', 'auth.users', 'SET NULL') + ORG_LAST,
};
const OWNER = '16100000-0000-4000-8000-000000000001';
const WORKER = '16100000-0000-4000-8000-000000000002';
const USED = '16100000-0000-4000-8000-000000000003';
const SOLD = '16100000-0000-4000-8000-000000000004';

/** Biten seansı ve ürün satışı olan, KAYDEDİLMİŞ bir işletme. */
const salon = async (order, writer, migrations = [m158, m161]) => {
    const db = await fresh();
    await db.exec(order);
    for (const m of migrations) await db.exec(m);
    await db.exec(`INSERT INTO auth.users (id, email) VALUES ('${OWNER}', 'a'), ('${WORKER}', 'b')`);
    const org = (await db.query(`SELECT id FROM organizations WHERE owner_id = '${OWNER}'`)).rows[0].id;
    await db.exec(`SELECT set_config('request.jwt.claims', '{"sub":"${writer}"}', false)`);
    await db.exec(`INSERT INTO products (id, organization_id, name, tracks_stock) VALUES ('${USED}', '${org}', 'Serum', true), ('${SOLD}', '${org}', 'Krem', true);
        INSERT INTO services (user_id, organization_id, name, price, recipe) VALUES ('${OWNER}', '${org}', 'Cilt', 10, '[{"productId":"${USED}","quantity":2}]');
        INSERT INTO reservations (user_id, organization_id, date, service, status) VALUES ('${writer}', '${org}', (now() AT TIME ZONE 'Europe/Istanbul')::date, 'Cilt', 'confirmed')`);
    await db.exec(`UPDATE reservations SET status = 'completed'`);
    await db.exec(`INSERT INTO payments (organization_id, product_id, type, amount) VALUES ('${org}', '${SOLD}', 'product', 5)`);
    return { db, org };
};
const moves = async (db) => (await db.query('SELECT type, voided_at IS NOT NULL AS back, created_by FROM stock_movements ORDER BY type')).rows;

for (const [name, order] of Object.entries(ORDERS)) {
    test(`161 PGlite: ${name} · regresyon ve hesap silme geçiyor`, { skip }, async () => {
        if (name === 'taslak' || name === 'stok en sonda') {
            const db = await fresh();
            await db.exec(order);
            await db.exec(m158);
            if (order) await assert.rejects(db.exec(regression), /stock_movements_created_by_fkey/, 'canlıda görülen hata');
            await db.exec('ROLLBACK');
            await db.exec(m161);
            await db.exec(m161);
            assert.match(JSON.stringify((await db.exec(regression)).map((r) => r.rows)), /regression: ok/);
        }

        for (const sql of [(org) => `DELETE FROM organizations WHERE id = '${org}'; DELETE FROM auth.users WHERE id = '${OWNER}'`, () => `DELETE FROM auth.users WHERE id = '${OWNER}'`]) {
            const s = await salon(order, OWNER);
            assert.equal((await moves(s.db)).length, 2);
            await s.db.exec(sql(s.org));
            assert.deepEqual(await moves(s.db), []);
        }
    });

    test(`161 PGlite: ${name} · yalnız seansı yazan kişi silinince malzeme döner, satış kalır`, { skip }, async () => {
        const { db } = await salon(order, WORKER);
        await db.exec(`DELETE FROM auth.users WHERE id = '${WORKER}'`);
        assert.deepEqual(await moves(db), [{ type: 'sale', back: false, created_by: null }, { type: 'usage', back: true, created_by: null }]);
    });
}

test('161 PGlite söküm: düzeltme yokken sahibi doğrudan silmek takılıyor', { skip }, async () => {
    const { db } = await salon(ORG_LAST, OWNER, [m158]);
    await assert.rejects(db.exec(`DELETE FROM auth.users WHERE id = '${OWNER}'`), /stock_movements_\w+_fkey/);
});

test('161 PGlite: silinen satış ve seans stoğa dönmeye devam ediyor', { skip }, async () => {
    const { db } = await salon(ORG_LAST, OWNER);
    await db.exec('DELETE FROM payments; DELETE FROM reservations');
    assert.deepEqual((await moves(db)).map((r) => [r.type, r.back]), [['sale', true], ['usage', true]]);
});
