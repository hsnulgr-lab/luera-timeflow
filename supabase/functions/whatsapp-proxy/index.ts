import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
    featureOn, getOrgWa, getSecret, instanceFor, markDisconnected, sendWA,
    type OrgWa, type WaKind,
} from '../_shared/wa.ts';
import { resolveOrg } from '../_shared/org.ts';
import { sanitizeKnowledge } from '../_shared/agent/knowledge.ts';
import { ANSWER_MODES, answerMode } from '../_shared/agent/audience.ts';
import { DEFAULT_MONTHLY_BUDGET_USD } from '../_shared/agent/guard.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { refusesCampaigns } from '../_shared/kampanyaIzni.ts';
import { offerOf, openOffer, retireOffers } from '../_shared/musteriIndirimi.ts';
import { CLIENT_KINDS, sendToClient, type ClientMessage } from '../_shared/panelMesaji.ts';
import { inboundBroken, lastFailure, linkState, pairingCodeOf, qrCountOf, qrImageOf } from '../_shared/waLink.ts';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/**
 * WhatsApp (Evolution API) proxy — tarayıcının tek yolu.
 *
 * Neden var: Evolution global admin anahtarı ASLA tarayıcıya gömülmemeli.
 * Tüm instance işlemleri buradan, server-side anahtarla yapılır.
 *
 * Güvenlik modeli:
 *   - Kullanıcı kimliği request body'den DEĞİL, session JWT'sinden doğrulanır.
 *   - Org, kullanıcının organization_members kaydından server-side çözülür.
 *   - Evolution instance adı org ID'den TÜRETİLİR (tf_<org>). Böylece bir
 *     tenant başka bir tenant'ın instance'ına yapısal olarak erişemez.
 *   - Bağlantı durumu org_whatsapp'ta (org başına tek satır, 070). Eskiden
 *     settings'teydi ama settings kullanıcı başına tek satır.
 *
 * Action'lar: connect | state | disconnect | send | discount | health | features | knowledge | agent
 */
type Action = 'connect' | 'state' | 'disconnect' | 'send' | 'discount' | 'health' | 'features' | 'knowledge' | 'agent';

// Panelin ve telefon uygulamasının gerçekten gönderdiği türler (139). Liste
// dışı tür reddedilir: kota dışı bir türle sınırsız gönderim ya da sahte bir
// "reminder_24h" ile müşterinin sonraki "Hayır"ının randevuyu iptal ettirmesi
// eskiden mümkündü. Telefon: confirmation, manual, cancellation, reschedule
// (mobile/src/lib/managerWrite.ts). Özledik/indirim (winback), puan sorusu
// (satisfaction) ve Google daveti (review) Müşteriler sayfasından: hepsi kotaya
// girer ve otomatik gönderimin baktığı yere yazılır (_shared/panelMesaji.ts).
const PANEL_KINDS: ReadonlySet<string> = new Set([
    'confirmation', 'queue_join', 'queue_ready', 'rebook', 'ai_draft', 'manual', 'cancellation', 'reschedule',
    'winback', 'satisfaction', 'review',
]);
const MAX_TEXT = 4000;
// Elle mesaj kota dışı; işletme başına saatte bundan fazlası gitmez.
const MANUAL_PER_HOUR = 60;
const MAX_TEST_NUMBERS = 10;

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') {
        return new Response(null, { headers: corsHeaders });
    }

    try {
        // 1) Kullanıcıyı JWT'den doğrula
        const authHeader = req.headers.get('Authorization') || '';
        const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
        if (!jwt) return json({ error: 'unauthorized' }, 401);

        const admin = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        );

        const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
        if (userErr || !userData?.user) return json({ error: 'unauthorized' }, 401);
        const userId = userData.user.id;

        const body = await req.json().catch(() => ({}));
        const action = body.action as Action;

        // 2) Kullanıcının org'unu server-side çöz (client'a güvenme). Çoklu
        //    üyelikte body.orgId zorunlu ve üyelik doğrulanır (_shared/org.ts).
        const resolved = await resolveOrg(admin, userId, body.orgId ?? null);
        if ('error' in resolved) return json({ error: resolved.error }, resolved.status);
        const { orgId, role } = resolved;

        // Bağlantıyı kurmak/koparmak ve otomatik mesaj anahtarları org sahibinin
        // kararı — "member" rolündeki bir personel hesabı bunları değiştiremez.
        if ((action === 'connect' || action === 'disconnect' || action === 'features' || action === 'knowledge' || action === 'agent') && role === 'member') {
            return json({ error: 'owner_required' }, 403);
        }

        // 3) Instance adı org'dan türetilir — cross-tenant erişim imkânsız
        const instance = instanceFor(orgId);
        const org = await ensureRow(admin, orgId);

        // send ve health Evolution ayarları olmadan da anlamlı cevap verebilmeli.
        // live: telefonun WhatsApp sayfası açılınca hattın GERÇEK durumu sorulur
        // (veritabanındaki "bağlı" bir sonraki gönderime kadar bayat kalabilir).
        if (action === 'health') {
            if (body.live === true) {
                const evo = await evolution(admin);
                if (evo) await syncState(admin, orgId, org, evo, instance);
            }
            // canManage: personel (member) sayfayı salt okur (Müdür 37 · H2).
            return json({ ...(await health(admin, orgId)), canManage: role !== 'member' }, 200);
        }

        // org_whatsapp'ta yazma RLS policy'si yok (yalnız service_role); işletmenin
        // otomatik mesajları açıp kapatması bu action'dan geçer.
        if (action === 'features') {
            const patch = (body.features ?? {}) as Record<string, unknown>;
            const allowed = ['confirmation', 'review', 'winback', 'renewal', 'recall', 'assistant'];
            const next = { ...org.features };
            for (const k of allowed) {
                if (typeof patch[k] === 'boolean') next[k] = patch[k] as boolean;
            }
            await admin.from('org_whatsapp')
                .update({ features: next, updated_at: new Date().toISOString() })
                .eq('organization_id', orgId);
            return json({ ok: true, features: next }, 200);
        }

        // Asistanın bilgi bankası (137): sınırlar sunucuda uygulanır, istemciye
        // güvenilmez; kaydedilen temiz hâl geri döner.
        if (action === 'knowledge') {
            const knowledge = sanitizeKnowledge(body.knowledge);
            const { error } = await admin.from('org_whatsapp')
                .update({ knowledge, updated_at: new Date().toISOString() })
                .eq('organization_id', orgId);
            if (error) return json({ ok: false, error: 'save_failed' }, 500);
            return json({ ok: true, knowledge }, 200);
        }

        // Asistan ve zamanlayıcı ayarları (139). Gövdede `agent` yoksa yalnız
        // okur. Bütçe, model ve efor istemciden DEĞİŞTİRİLEMEZ (operatörde).
        if (action === 'agent') {
            const { data: row } = await admin.from('org_whatsapp')
                .select('features, agent_config').eq('organization_id', orgId).maybeSingle();
            const features: Record<string, unknown> = { ...(row?.features ?? {}) };
            const cfg: Record<string, unknown> = { ...(row?.agent_config ?? {}) };
            const patch = (body.agent && typeof body.agent === 'object') ? body.agent as Record<string, unknown> : null;
            let backfilled: number | null = null;
            if (patch) {
                const schedulerWasOn = features.scheduler_v2 === true;
                if (typeof patch.enabled === 'boolean') features.agent_v2 = patch.enabled;
                if (typeof patch.scheduler === 'boolean') features.scheduler_v2 = patch.scheduler;
                if (patch.answer_mode !== undefined) {
                    if (!(ANSWER_MODES as readonly string[]).includes(String(patch.answer_mode))) return json({ error: 'invalid_answer_mode' }, 400);
                    cfg.answer_mode = patch.answer_mode;
                }
                if (patch.others !== undefined) {
                    if (patch.others !== 'old' && patch.others !== 'silent') return json({ error: 'invalid_others' }, 400);
                    cfg.others = patch.others;
                }
                if (patch.test_numbers !== undefined) {
                    if (!Array.isArray(patch.test_numbers)) return json({ error: 'invalid_test_number' }, 400);
                    const list: string[] = [];
                    for (const raw of patch.test_numbers) {
                        const p = normalizePhone(String(raw ?? ''));
                        if (!p) return json({ error: 'invalid_test_number' }, 400);
                        if (!list.includes(p)) list.push(p);
                    }
                    if (list.length > MAX_TEST_NUMBERS) return json({ error: 'too_many_test_numbers' }, 400);
                    cfg.test_numbers = list;
                }
                const { error: upErr } = await admin.from('org_whatsapp')
                    .update({ features, agent_config: cfg, updated_at: new Date().toISOString() })
                    .eq('organization_id', orgId);
                if (upErr) return json({ ok: false, error: 'save_failed' }, 500);
                // Zamanlayıcı yeni açıldı: ileri tarihli randevuların işleri
                // planlanır (131'in tetikleyicisi yalnız yeni/değişen randevuya bakar).
                if (!schedulerWasOn && features.scheduler_v2 === true) {
                    const { data: n, error: bfErr } = await admin.rpc('wa_backfill_jobs', { p_org: orgId });
                    if (bfErr) console.error('wa_backfill_jobs', bfErr);
                    backfilled = bfErr ? null : Number(n) || 0;
                }
            }
            const { data: spent } = await admin.rpc('wa_agent_spend', { p_org: orgId });
            const budget = Number(cfg.monthly_budget_usd ?? DEFAULT_MONTHLY_BUDGET_USD);
            return json({
                ok: true,
                enabled: features.agent_v2 === true,
                scheduler: features.scheduler_v2 === true,
                answer_mode: answerMode(cfg.answer_mode),
                others: cfg.others === 'silent' ? 'silent' : 'old',
                test_numbers: Array.isArray(cfg.test_numbers) ? cfg.test_numbers : [],
                spent_usd: Number(spent) || 0,
                budget_usd: Number.isFinite(budget) ? budget : DEFAULT_MONTHLY_BUDGET_USD,
                backfilled,
            }, 200);
        }

        // Müşteri kimliği bu işletmenin değilse yok sayılır.
        const ownCustomer = async (): Promise<{ id: string; custom_fields: unknown } | null> => {
            if (!body.customerId) return null;
            const { data } = await admin.from('customers').select('id, custom_fields')
                .eq('id', String(body.customerId)).eq('organization_id', orgId).maybeSingle();
            return data ?? null;
        };

        // İndirim kodunu mesajdan önce açar: hat bağlı değilken yazı kullanıcının
        // kendi WhatsApp'ında açılır, gönderim buradan geçmez. Satırı yalnız
        // service_role açabilir (071).
        if (action === 'discount') {
            const offer = offerOf(body.offer), customer = await ownCustomer();
            if (!offer || !customer) return json({ error: 'invalid_discount' }, 400);
            const id = await openOffer(admin, orgId, customer.id, offer);
            if (!id) return json({ error: 'save_failed' }, 500);
            return json({ ok: true, id, retired: await retireOffers(admin, orgId, customer.id, id) }, 200);
        }

        if (action === 'send') {
            const phone = String(body.phone || '').trim();
            const text = String(body.text || '');
            if (!phone || !text) return json({ error: 'phone ve text gerekli' }, 400);
            const kind = String(body.kind || 'manual');
            if (!PANEL_KINDS.has(kind)) return json({ error: 'invalid_kind' }, 400);
            if (text.length > MAX_TEXT) return json({ error: 'text_too_long' }, 400);
            // Randevu onayı işletme tarafından kapatılabilir; kapalıysa panelden
            // gelen istek de sessizce atlanır (tek anahtar, üç kaynak).
            if (kind === 'confirmation' && !featureOn(org, 'confirmation')) {
                return json({ ok: false, reason: 'failed' }, 200);
            }
            // Kimlik tanınmazsa DUR kontrolü numaradan yapılır, log'a başka
            // işletmenin müşterisi yazılmaz.
            const customer = await ownCustomer();
            const customerId = customer?.id ?? null;
            // Kartında "kampanya istemiyor" yazana tanıtım gitmez.
            if ((kind === 'winback' || kind === 'rebook') && refusesCampaigns(customer?.custom_fields)) {
                return json({ ok: false, reason: 'opt_out' }, 200);
            }
            if (kind === 'manual') {
                const { count } = await admin.from('wa_message_log')
                    .select('id', { count: 'exact', head: true })
                    .eq('organization_id', orgId).eq('direction', 'out').eq('kind', 'manual')
                    .gte('created_at', new Date(Date.now() - 3600_000).toISOString());
                if ((count ?? 0) >= MANUAL_PER_HOUR) return json({ ok: false, reason: 'quota' }, 200);
            }
            const deliver = () => sendWA(admin, {
                org, phone, text, kind: kind as WaKind,
                customerId,
            });
            if (CLIENT_KINDS.has(kind)) {
                if (!customerId) return json({ error: 'customer_required' }, 400);
                const offer = body.offer == null ? null : offerOf(body.offer);
                if (body.offer != null && (!offer || kind !== 'winback' || !text.includes(offer.code))) return json({ error: 'invalid_discount' }, 400);
                if (kind !== 'winback' && !body.reservationId) return json({ error: 'reservation_required' }, 400);
                // Puan cevabını yalnız zamanlayıcı okur (131); kapalıyken sorulmaz.
                if (kind === 'satisfaction' && !featureOn(org, 'scheduler_v2', false)) return json({ error: 'scheduler_off' }, 400);
                return json(await sendToClient(admin, {
                    orgId, customerId, phone, kind: kind as ClientMessage['kind'], offer, reservationId: body.reservationId ? String(body.reservationId) : null,
                }, deliver), 200);
            }
            const res = await deliver();
            return json(res, res.ok ? 200 : 200); // reason'ı okuyabilsin diye 200
        }

        const evo = await evolution(admin);
        if (!evo) return json({ error: 'evolution_not_configured' }, 500);
        const { url: EVOLUTION_URL, headers: evoHeaders } = evo;

        switch (action) {
            // ── Bağlan: instance oluştur + webhook kaydet + QR döndür ─────────
            case 'connect': {
                // number varsa bağlama kodu istenir (telefonun "Bu telefonda"
                // yolu: aynı telefon kendi ekranındaki QR'ı okuyamaz).
                const pairNumber = body.number == null ? null : normalizePhone(String(body.number));
                if (body.number != null && !pairNumber) return json({ error: 'invalid_number' }, 400);

                const existing = await fetchState(EVOLUTION_URL, evoHeaders, instance);
                if (existing === 'open') {
                    await setConnected(admin, orgId, instance);
                    const wh = await registerWebhook(admin, EVOLUTION_URL, evoHeaders, instance, org.webhook_secret);
                    return json({ qr: null, code: null, connected: true, instance, webhook: wh }, 200);
                }
                if (pairNumber) {
                    return json(await pairWithCode(admin, orgId, org, evo, instance, pairNumber), 200);
                }
                await fetch(`${EVOLUTION_URL}/instance/create`, {
                    method: 'POST',
                    headers: evoHeaders,
                    body: JSON.stringify({ instanceName: instance, qrcode: true, integration: 'WHATSAPP-BAILEYS' }),
                }).catch(() => {});
                await admin.from('org_whatsapp').update({
                    instance, status: 'connecting', last_error: null, updated_at: new Date().toISOString(),
                }).eq('organization_id', orgId);

                // Webhook'u burada kaydediyoruz ki kullanıcı Evolution Manager'a
                // hiç girmesin — gelen mesaj botunun tek elle kurulum adımıydı.
                const wh = await registerWebhook(admin, EVOLUTION_URL, evoHeaders, instance, org.webhook_secret);

                await new Promise((r) => setTimeout(r, 1200));
                const qr = qrImageOf(await fetchConnect(EVOLUTION_URL, evoHeaders, instance));
                return json({ qr, code: null, connected: false, instance, webhook: wh }, 200);
            }

            // ── Durum ─────────────────────────────────────────────────────────
            case 'state': {
                const { state, wh } = await syncState(admin, orgId, org, evo, instance);
                await cleanupInboundSeen(admin);
                // withCode: bağlama ekranı açıkken güncel kodu/QR'ı da ister.
                // Evolution her yeni QR turunda kodu yeniler; ekrandaki kod
                // bayatlamasın diye yoklama kodu da taşır. Yalnız 'connecting'
                // iken: 'close'da bu çağrı numarasız yeni bir oturum başlatırdı.
                if (body.withCode === true && state === 'connecting') {
                    const data = await fetchConnect(EVOLUTION_URL, evoHeaders, instance);
                    return json({
                        state, connected: false, instance, webhook: wh,
                        code: pairingCodeOf(data), qr: qrImageOf(data), count: qrCountOf(data),
                    }, 200);
                }
                return json({ state, connected: state === 'open', instance, webhook: wh }, 200);
            }

            // ── Bağlantıyı kes ────────────────────────────────────────────────
            case 'disconnect': {
                await fetch(`${EVOLUTION_URL}/instance/delete/${instance}`, {
                    method: 'DELETE',
                    headers: evoHeaders,
                }).catch(() => {});
                await admin.from('org_whatsapp').update({
                    instance: null, status: 'disconnected', connected_at: null,
                    last_error: null, updated_at: new Date().toISOString(),
                }).eq('organization_id', orgId);
                return json({ ok: true }, 200);
            }

            default:
                return json({ error: 'gecersiz action' }, 400);
        }
    } catch (e) {
        // Detay yalnız loga — iç hata metni istemciye sızdırılmaz.
        console.error('whatsapp-proxy error:', e);
        return json({ error: 'server_error' }, 500);
    }
});

// 070 tüm org'lara satır açıyor ama sonradan silinmiş/eksik bir satıra karşı
// dayanıklı olalım.
async function ensureRow(admin: ReturnType<typeof createClient>, orgId: string): Promise<OrgWa> {
    const existing = await getOrgWa(admin, orgId);
    if (existing) return existing;
    await admin.from('org_whatsapp').insert({ organization_id: orgId, status: 'disconnected' });
    const created = await getOrgWa(admin, orgId);
    if (created) return created;
    return {
        organization_id: orgId, instance: null, status: 'disconnected',
        webhook_secret: '', features: {},
    };
}

async function setConnected(
    admin: ReturnType<typeof createClient>, orgId: string, instance: string,
): Promise<void> {
    const now = new Date().toISOString();
    await admin.from('org_whatsapp').update({
        instance, status: 'connected', connected_at: now, last_seen_at: now,
        last_error: null, updated_at: now,
    }).eq('organization_id', orgId);
}

/**
 * Evolution'a "gelen mesajları şu adrese POST et" der. Adreste org'a özel bir
 * sır taşınır; whatsapp-booking bunu doğrular (aksi hâlde URL'i bilen herkes
 * botu sürebiliyordu).
 */
async function registerWebhook(
    admin: ReturnType<typeof createClient>,
    baseUrl: string,
    headers: Record<string, string>,
    instance: string,
    secret: string,
): Promise<{ ok: boolean; reason?: string }> {
    const fnBase = await getSecret(admin, 'FUNCTIONS_BASE_URL');
    if (!fnBase) return { ok: false, reason: 'FUNCTIONS_BASE_URL tanımlı değil' };
    if (!secret) return { ok: false, reason: 'webhook_secret yok (migration 070?)' };
    const url = `${fnBase.replace(/\/$/, '')}/whatsapp-booking?s=${secret}`;
    // MESSAGES_UPDATE = teslim/okundu bildirimi (084). Bunu istemezsek
    // wa_message_log'daki 'sent' yalnız "Evolution kabul etti" demek olur ve
    // "müşteri mesaj gelmedi diyor" sorusunun cevabı hiç olmaz.
    const payload = {
        enabled: true, url, webhookByEvents: false,
        events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE'],
    };
    try {
        // Evolution v2 gövdeyi { webhook: {...} } içinde bekler, v1 düz alır.
        const res = await fetch(`${baseUrl}/webhook/set/${instance}`, {
            method: 'POST', headers, body: JSON.stringify({ webhook: payload, ...payload }),
        });
        if (res.ok) return { ok: true };
        return { ok: false, reason: `Evolution webhook/set → HTTP ${res.status}` };
    } catch (e) {
        return { ok: false, reason: String(e).slice(0, 200) };
    }
}

async function health(
    admin: ReturnType<typeof createClient>, orgId: string,
): Promise<Record<string, unknown>> {
    // Taze okuma: canlı kontrol (syncState) durumu az önce değiştirmiş olabilir.
    const { data: org } = await admin
        .from('org_whatsapp')
        .select('instance, status, features, connected_at, last_error')
        .eq('organization_id', orgId)
        .maybeSingle();
    const o = (org ?? { status: 'disconnected' }) as {
        instance?: string | null; status?: string; features?: Record<string, boolean>;
        connected_at?: string | null; last_error?: string | null;
    };
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data } = await admin
        .from('wa_message_log')
        .select('status, direction, kind, error, created_at')
        .eq('organization_id', orgId)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(500);
    const rows = data ?? [];
    const out = rows.filter((r: { direction: string }) => r.direction === 'out');
    return {
        status: o.status ?? 'disconnected',
        instance: o.instance ?? null,
        features: o.features ?? {},
        // Müdür 37: telefonun WhatsApp sayfası bunlarla çizilir.
        link: linkState(o),
        inboundBroken: inboundBroken(o),
        connectedAt: o.connected_at ?? null,
        lastFailure: lastFailure(rows),
        last24h: {
            sent:     out.filter((r: { status: string }) => r.status === 'sent').length,
            failed:   out.filter((r: { status: string }) => r.status === 'failed').length,
            skipped:  out.filter((r: { status: string }) => r.status === 'skipped').length,
            inbound:  rows.length - out.length,
        },
        lastError: out.find((r: { error?: string }) => r.error)?.error ?? null,
    };
}

// Idempotency kayıtları 24 saatten sonra işe yaramaz; ayrı bir cron kurmamak
// için durum sorgusuna iliştiriyoruz.
async function cleanupInboundSeen(admin: ReturnType<typeof createClient>): Promise<void> {
    const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
    await admin.from('wa_inbound_seen').delete().lt('created_at', cutoff).then(() => {}, () => {});
}

/** GET instance/connect — Evolution'ın güncel QR/kod nesnesi ({ pairingCode, code, base64, count }). */
async function fetchConnect(
    baseUrl: string,
    headers: Record<string, string>,
    instance: string,
    number?: string,
): Promise<unknown> {
    try {
        const q = number ? `?number=${number}` : '';
        const res = await fetch(`${baseUrl}/instance/connect/${instance}${q}`, {
            headers, signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return null;
        return await res.json();
    } catch {
        return null;
    }
}

interface Evo { url: string; headers: Record<string, string> }

async function evolution(admin: ReturnType<typeof createClient>): Promise<Evo | null> {
    const url = await getSecret(admin, 'EVOLUTION_API_URL');
    const key = await getSecret(admin, 'EVOLUTION_API_KEY');
    if (!url || !key) return null;
    return { url, headers: { 'Content-Type': 'application/json', 'apikey': key } };
}

/** Evolution'daki gerçek durumu org_whatsapp'a yazar (state ve canlı health). */
async function syncState(
    admin: ReturnType<typeof createClient>, orgId: string, org: OrgWa, evo: Evo, instance: string,
): Promise<{ state: string; wh?: { ok: boolean; reason?: string } }> {
    const state = await fetchState(evo.url, evo.headers, instance);
    let wh: { ok: boolean; reason?: string } | undefined;
    if (state === 'open') {
        await setConnected(admin, orgId, instance);
        // Her durum sorgusunda tazeleniyor: Evolution'da instance
        // elle silinip yeniden kurulsa da webhook geri geliyor.
        wh = await registerWebhook(admin, evo.url, evo.headers, instance, org.webhook_secret);
        if (!wh.ok) {
            await admin.from('org_whatsapp')
                .update({ last_error: `webhook: ${wh.reason}` })
                .eq('organization_id', orgId);
        }
    } else if (org.status === 'connected') {
        await markDisconnected(admin, orgId, `state:${state}`);
    }
    return { state, wh };
}

/**
 * Bağlama kodu. Evolution numarayı yalnız 'close' durumundaki bir hatta kabul
 * eder; 'connecting'te (yarım kalmış QR ya da eski kod) numarayı yok sayıp eski
 * QR'ı döndürür. Bu yüzden hat silinip numarayla yeniden kurulur — hat zaten
 * açık değil, kaybedilecek oturum yok. Kod QR turunun içinde ~1 sn sonra gelir;
 * birkaç saniye yoklanır. Gelmezse code: null döner, telefon "Kod alınamadı" der.
 */
async function pairWithCode(
    admin: ReturnType<typeof createClient>, orgId: string, org: OrgWa, evo: Evo,
    instance: string, number: string,
): Promise<Record<string, unknown>> {
    await fetch(`${evo.url}/instance/delete/${instance}`, {
        method: 'DELETE', headers: evo.headers, signal: AbortSignal.timeout(10_000),
    }).catch(() => {});
    await new Promise((r) => setTimeout(r, 800));

    let data: unknown = null;
    try {
        const res = await fetch(`${evo.url}/instance/create`, {
            method: 'POST', headers: evo.headers, signal: AbortSignal.timeout(15_000),
            body: JSON.stringify({ instanceName: instance, qrcode: true, integration: 'WHATSAPP-BAILEYS', number }),
        });
        if (res.ok) data = await res.json().catch(() => null);
    } catch { /* aşağıda yoklanır */ }

    await admin.from('org_whatsapp').update({
        instance, status: 'connecting', last_error: null, updated_at: new Date().toISOString(),
    }).eq('organization_id', orgId);
    const wh = await registerWebhook(admin, evo.url, evo.headers, instance, org.webhook_secret);

    let code = pairingCodeOf(data);
    for (let i = 0; !code && i < 8; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const state = await fetchState(evo.url, evo.headers, instance);
        // Silme yetişmediyse hat 'close' kalmış olabilir: numarayla bağlan.
        data = await fetchConnect(evo.url, evo.headers, instance, state === 'close' ? number : undefined);
        code = pairingCodeOf(data);
    }
    return { qr: null, code, count: qrCountOf(data), connected: false, instance, webhook: wh };
}

async function fetchState(
    baseUrl: string,
    headers: Record<string, string>,
    instance: string,
): Promise<string> {
    try {
        const res = await fetch(`${baseUrl}/instance/connectionState/${instance}`, { headers });
        if (!res.ok) return 'close';
        const data = await res.json();
        return data.instance?.state || 'close';
    } catch {
        return 'close';
    }
}

function json(body: unknown, status: number): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}
