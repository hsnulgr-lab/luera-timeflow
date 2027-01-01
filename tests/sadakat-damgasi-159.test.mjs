/**
 * Sadakat damgası: gelinen her gün bir damga, geri alınan seansta geri döner (159 · 2027-01-01).
 *
 * Davranış gerçek Postgres'te (PGlite) sınanıyor: tabloların taslağı + üretimdeki
 * 029 + 159 + supabase/tests/159_sadakat_damgasi_regression.sql. Korumalar tek
 * tek sökülünce regresyon düşmeli. PGLITE_DIR yoksa o kısım atlanır.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const PGLITE_DIR = process.env.PGLITE_DIR;
const skip = !PGLITE_DIR && 'PGLITE_DIR yok';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const m159 = read('supabase/159_sadakat_damgasi.sql');
const regression = read('supabase/tests/159_sadakat_damgasi_regression.sql');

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
    CREATE TABLE settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TABLE customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, name text, phone text);
    CREATE TABLE reservations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
        customer_name text, customer_phone text, date date NOT NULL, start_time time, end_time time, service text NOT NULL,
        status text NOT NULL, notes text, is_paid boolean NOT NULL DEFAULT false);
    DO $d$ DECLARE t text; BEGIN
        FOREACH t IN ARRAY ARRAY['customers','reservations'] LOOP
            EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
            EXECUTE format('CREATE POLICY p ON %I FOR ALL TO authenticated USING (organization_id IN (SELECT auth_user_org_ids())) WITH CHECK (organization_id IN (SELECT auth_user_org_ids()))', t);
        END LOOP; END $d$;
`;

const fresh = async () => {
    const { PGlite } = await import(pathToFileURL(join(PGLITE_DIR, 'node_modules/@electric-sql/pglite/dist/index.js')).href);
    const db = new PGlite();
    await db.exec(STUB);
    await db.exec(read('supabase/029_loyalty.sql'));
    return db;
};

test('159 göçü tek işlem; birikmiş damgayı değiştirmez, istemciye kapalı', () => {
    assert.match(m159, /^BEGIN;$/m);
    assert.match(m159, /^COMMIT;$/m);
    const beforeRule = m159.slice(0, m159.indexOf('CREATE OR REPLACE FUNCTION public.sync_loyalty_day'));
    assert.doesNotMatch(beforeRule, /^\s*UPDATE /m, 'göç var olan müşteri satırına yazmamalı');
});

test('159 PGlite: regresyon geçiyor, geride iz kalmıyor', { skip }, async () => {
    const db = await fresh();
    await db.exec(m159);
    await db.exec(m159);
    const out = await db.exec(regression);
    assert.match(JSON.stringify(out.map((r) => r.rows)), /sadakat damgası \(159\) regression: ok/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM loyalty_days')).rows[0].n, 0);
});

test('159 PGlite: göç yokken regresyon düşüyor', { skip }, async () => {
    await assert.rejects((await fresh()).exec(regression), /0: eski damga kuralı duruyor/);
});

test('159 PGlite: eski kayıtlar · damga değişmez, eski gün ikinci kez basılmaz', { skip }, async () => {
    const db = await fresh(), id = (n) => `00000000-0000-4000-8000-0000000000${n}`;
    await db.exec(`
        INSERT INTO auth.users (id, email) VALUES ('${id(10)}', 'a');
        INSERT INTO customers (id, user_id, organization_id, name) SELECT '${id(20)}', '${id(10)}', id, 'Eski' FROM organizations;
        INSERT INTO reservations (id, user_id, organization_id, customer_id, date, service, status)
            SELECT ('00000000-0000-4000-8000-0000000000' || n)::uuid, '${id(10)}', o.id, '${id(20)}', d::date, 'x', 'confirmed'
              FROM organizations o, (VALUES (31, '2030-01-01'), (32, '2030-01-01'), (33, '2030-01-02'), (34, '2030-01-03')) v(n, d);
        UPDATE reservations SET status = 'completed' WHERE id <> '${id(34)}';
        UPDATE reservations SET status = 'confirmed' WHERE id = '${id(33)}';`);
    const stamps = async () => (await db.query('SELECT loyalty_stamps AS n FROM customers')).rows[0].n;
    const set = (n, status) => db.query('UPDATE reservations SET status = $1 WHERE id = $2', [status, id(n)]);
    assert.equal(await stamps(), 3, 'eski kural: aynı gün iki damga, geri alınan duruyor');
    await db.exec(m159);
    assert.equal(await stamps(), 3, 'birikmiş damga değişmez');
    await set(33, 'completed');
    assert.equal(await stamps(), 3, 'damgası kalmış eski seans yeniden bitince ikinci damga basılmaz');
    await set(33, 'cancelled');
    assert.equal(await stamps(), 2, 'artık geri alınır');
    await db.exec(m159);
    await set(33, 'completed');
    assert.equal(await stamps(), 3, 'göç ikinci kez çalışınca geri alınmış gün damgalı sayılmaz');
    await set(34, 'completed');
    assert.equal(await stamps(), 4, 'yeni gün yeni damga');
});

/** Göçten bir koruma sökülünce regresyon düşmeli. */
const sabotage = [
    ['aynı gün ikinci damga basılıyor', (s) => s.replace('ON CONFLICT DO NOTHING;\n            IF FOUND THEN', 'ON CONFLICT DO NOTHING;\n            IF true THEN'), /1d /],
    ['ödeme damga basıyor', (s) => s.replace('OLD.date = NEW.date THEN\n        RETURN NULL;', 'OLD.date = NEW.date AND false THEN\n        RETURN NULL;').replace('ON CONFLICT DO NOTHING;\n            IF FOUND THEN', 'ON CONFLICT DO NOTHING;\n            IF true THEN'), /1c /],
    ['öteki seans sayılmıyor', (s) => s.replace("AND r.date = OLD.date AND r.status = 'completed'", "AND r.date = OLD.date AND r.status = 'yok'"), /2a /],
    ['geri alınan damga kalıyor', (s) => s.replace('SET loyalty_stamps = v_stamps - 1', 'SET loyalty_stamps = v_stamps'), /2b /],
    ['grup iptali satır satır görülüyor', (s) => s.replace('AFTER INSERT OR UPDATE', 'BEFORE INSERT OR UPDATE').replaceAll('RETURN NULL;', 'RETURN COALESCE(NEW, OLD);'), /(1|2|3)[a-e] /],
    ['silinen seans damgayı geri almıyor', (s) => s.replace('OR DELETE ON public.reservations', 'ON public.reservations'), /3c /],
    ['bitmiş açılan damga almıyor', (s) => s.replace('AFTER INSERT OR UPDATE', 'AFTER UPDATE'), /4a /],
    ['sonradan bağlanan damga almıyor', (s) => s.replace('UPDATE OF status, customer_id, date', 'UPDATE OF status, date'), /4c /],
    ['gün düzeltmesi görülmüyor', (s) => s.replace('UPDATE OF status, customer_id, date', 'UPDATE OF status, customer_id'), /5b /],
    ['eksiye düşüyor', (s) => s.replace('FOUND AND v_stamps > 0 AND', 'FOUND AND'), /6a /],
    ['harcanmış damga yeniden doğuyor', (s) => s.replace('FOUND AND v_stamps > 0 AND', 'FOUND AND').replace('v_stamps - 1', 'greatest(v_stamps - 1, 0)'), /6b /],
    ['başka salonun müşterisine basılıyor', (s) => s.replace('WHERE id = NEW.customer_id AND organization_id = NEW.organization_id', 'WHERE id = NEW.customer_id'), /7 /],
    ['oturumlu kullanıcı yazamıyor', (s) => s.replace('SECURITY DEFINER\n', ''), /0: sync_loyalty_day SECURITY/],
    ['gün tablosu istemciye açık', (s) => s.replace('REVOKE ALL ON public.loyalty_days FROM PUBLIC, anon, authenticated;', ''), /0: loyalty_days/],
];
for (const [name, edit, expected] of sabotage) {
    test(`159 PGlite söküm: ${name} → regresyon düşer`, { skip }, async () => {
        const broken = edit(m159);
        assert.notEqual(broken, m159, 'söküm uygulanamadı');
        const db = await fresh();
        await db.exec(broken);
        await assert.rejects(db.exec(regression), expected);
    });
}
