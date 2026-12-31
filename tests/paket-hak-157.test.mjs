// 157 · Seans kaydı silinince paket hakkı da döner. Sunucu davranışı
// supabase/tests/157_paket_hak_silme_regression.sql'de (işlem içi).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/157_paket_hak_silme.sql', import.meta.url), 'utf8');

test('157 göçü: yalnız düşmüş hak döner, silinen işletmede susar, istemciye kapalı', () => {
    assert.match(migration, /^BEGIN;$/m);
    assert.match(migration, /^COMMIT;$/m);
    assert.match(migration, /CREATE TRIGGER trg_157_release_deleted_right\s+AFTER DELETE ON public\.reservations/);
    assert.match(migration, /<> 'true'\s+OR COALESCE\(v_old ->> 'paket_hak_yok', 'false'\) = 'true' THEN\s+RETURN NULL;/);
    assert.match(migration, /IF NOT EXISTS \(SELECT 1 FROM public\.organizations WHERE id = OLD\.organization_id\) THEN\s+RETURN NULL;/);
    assert.match(migration, /SECURITY DEFINER\s+SET search_path = public/);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.release_deleted_right\(\) FROM PUBLIC, anon, authenticated, service_role;/);
});
