import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { readLoyaltyCard } from './oku.ts';

// ============================================================
// loyalty-card — Müşterinin sadakat kartı (/kart/<kod>)
// ------------------------------------------------------------
// Login GEREKTİRMEZ (--no-verify-jwt). Güvenlik, tahmin edilemez
// customers.loyalty_token (160) ile sağlanır. Yalnız okur.
//
// Body: { token } → 200 { card } · 404 kart yok · 500 okunamadı
// ============================================================

const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers });
    try {
        const body = await req.json().catch(() => null);
        const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
        const card = await readLoyaltyCard(admin, body?.token);
        return card ? json({ card }) : json({ error: 'card_not_found' }, 404);
    } catch (error) {
        console.error('loyalty-card', error);
        return json({ error: 'read_failed' }, 500);
    }
});
