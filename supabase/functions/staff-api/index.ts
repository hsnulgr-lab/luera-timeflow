import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { resolveOrg } from '../_shared/org.ts';
import { accessWhen, checkAccess, type EntitlementRow } from '../_shared/entitlement.ts';
import { can, canTouchReservation } from '../_shared/staffPerms.ts';
import {
    hashPin, mintRingToken, mintStaffToken, safeEqual, verifyStaffToken,
    DEVICE_TOKEN_TTL_SEC, PIN_LOCK_MINUTES, PIN_MAX_ATTEMPTS, RING_TOKEN_TTL_SEC,
} from '../_shared/staffToken.ts';
import { pinProblem } from '../_shared/pinRules.ts';
import { clientIp } from './clientIp.ts';
import { cachedSecret, loadGate } from './gate.ts';
import { parseLaRegister, registerLiveActivity, unregisterLiveActivity } from './liveActivity.ts';
import {
    UUID_RE, freeMaterialName, hasPackageLink, kasaOnlyReason, packageCovered, packagesEnabledFor,
    planVisitItems, resolveVisitItems,
    type CatalogProductRow, type CatalogServiceRow,
} from './visitItems.ts';

/**
 * Dar personel API'si — personel cihazının veriye TEK yolu.
 *
 * ── Neden var ────────────────────────────────────────────────────────────────
 * Bugün personel telefonu org SAHİBİNİN Supabase oturumuyla bağlanıyor. Arayüz
 * "kendi randevuların" gösteriyor ama sunucu hiçbir şey daraltmıyor: cihaz
 * teknik olarak tüm müşterileri, tüm tahsilatları ve aylık ciroyu okuyabilir.
 * Üstüne PIN hash'i cihaza iniyor ve karşılaştırma tarayıcıda yapılıyor
 * (StaffLogin: `h === selected.pin`) — 4 haneli PIN çevrimdışı anında kırılır.
 * İşten çıkan personelin erişimi de kesilemiyor.
 *
 * ── Çözüm: cihaz eşleme ──────────────────────────────────────────────────────
 * Kurulumda org sahibi bir kez "bu cihazı personel moduna al" der (device.pair,
 * org oturumu ister). Cihaz uzun ömürlü bir CİHAZ token'ı alır ve org oturumu
 * kapatılır. O andan sonra cihazda Supabase kimliği YOKTUR; elindeki tek şey
 * bu org'un personel listesini görmeye ve PIN denemeye yarayan bir belgedir.
 *
 * Personel PIN girer (session.start) → kısa ömürlü PERSONEL token'ı. Her istek
 * bu token'la gelir; kim olduğu sunucuda çözülür, yetki her seferinde DB'den
 * TAZELENİR (eski token yeni yetkiyi taşımasın).
 *
 * ── Neden gerçek Supabase Auth kullanıcısı değil ─────────────────────────────
 * Her personele Auth kullanıcısı + tüm tabloların RLS'inin yeniden yazımı
 * haftalar sürer ve yedi sektörün tamamını riske atar. Bu yol dar ve geri
 * dönülebilir: ileride gerçek kullanıcıya geçilirse uç sözleşmesi değişmez.
 *
 * Edge runtime'da VERIFY_JWT=false — kimlik kontrolü tamamen burada.
 */

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-staff-token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type Action =
    | 'device.pair' | 'device.code.create' | 'device.code.redeem'
    | 'roster' | 'session.start' | 'session.refresh' | 'me'
    // ── Canlı zil (100) ─────────────────────────────────────────────────────
    | 'realtime.token'   // personel: "salonda bir şey değişti" kanalının jetonu
    // ── Bildirim (103) ──────────────────────────────────────────────────────
    | 'push.register'    // personel: bu cihazın Expo jetonunu bağla
    | 'push.unregister'  // bu cihazın aboneliğini kopar (CİHAZ token'ı da geçer)
    // ── "Müşteri bekliyor" Live Activity (144) ──────────────────────────────
    | 'la.register'      // personel: Apple başlatma / etkinlik jetonunu bağla
    | 'la.unregister'    // bu cihazın etkinlik jetonlarını sil (CİHAZ token'ı da geçer)
    // ── Personelin kendi şifresi (099) ──────────────────────────────────────
    | 'pin.setup'        // cihaz: şifresi olmayan personel İLK şifresini belirler
    | 'pin.change'       // personel: kendi şifresini değiştirir
    // ── Sahip uçları (Supabase oturumu) ─────────────────────────────────────
    | 'team.status'      // ekibin giriş durumu: şifre var mı, son giriş
    | 'staff.pin.reset'  // şifreyi sıfırla → personel yenisini kendisi belirler
    | 'staff.devices.cut' // kayıp telefon: kişinin telefonlarının bağını kopar (117)
    | 'solo.session'     // tek kişilik sahibi KENDİ kumandasını açar (108)
    // ── Kumanda (mobil personel modu) ────────────────────────────────────────
    | 'agenda'         // bugünün kendi randevuları
    | 'visit.start'    // işleme başla
    | 'visit.items'    // adisyon kalemleri (hizmet / malzeme / ekstra)
    | 'visit.formula'  // ziyaretin renk formülü
    | 'visit.note'     // randevunun serbest notu (müşteri görmez)
    | 'visit.finish'   // işlemi bitir → adisyon kasaya düşer
    | 'visit.collect'  // adisyonu TAHSİL ET → kasaya para kaydı (108 · v4 K3)
    | 'visit.charge'   // randevu hizmetinin ücreti, satır satır — OKUMA (Personel 15)
    | 'visit.wait'     // bekleme kur / kaldır → Gün'ün BEKLEMEDE kartı (112 · v4 G3)
    | 'calendar'       // salonun günü — okuma amaçlı
    | 'catalog'        // hizmet + ürün listesi (tek turda)
    | 'customers'      // müşteri defterinin listesi
    | 'customer'       // müşteri kartı
    | 'shift'          // kendi vardiyası ve izinleri
    | 'performance';   // kendi cirosu

interface StaffRow {
    id: string;
    organization_id: string;
    name: string;
    color: string | null;
    role: string | null;
    is_active: boolean;
    pin: string | null;
    session_epoch: number | null;
    pin_attempts: number | null;
    pin_locked_until: string | null;
    /** 117 — sahip bağlantıyı kopardığı an; bundan önceki cihaz belgeleri geçmez. */
    devices_cut_at?: string | null;
}

/**
 * Cihaz belgesi kişinin telefonları koparılmadan ÖNCE mi basıldı? (117)
 *
 * Kimliksiz eski belgeleri (117'den önce bağlanan telefonlar) ve ortak
 * tableti de kapsayan kural bu: kişi o andan önce bağlanmış hiçbir telefondan
 * giremez, şifre belirleyemez. `iat` saniye, damga milisaniye.
 */
function cutBefore(member: Pick<StaffRow, 'devices_cut_at'>, claims: { iat?: number }): boolean {
    if (!member.devices_cut_at) return false;
    const cutAt = Date.parse(member.devices_cut_at);
    if (!Number.isFinite(cutAt)) return false;
    return (Number(claims.iat) || 0) * 1000 <= cutAt;
}

/** Altı hane: telefonda okunup yazılabilecek en uzun makul dizi. */
const PAIR_CODE_LENGTH = 6;
/** On dakika: sahip kodu söyleyip personel yazana kadar yeter, fazlası pencere açar. */
const PAIR_CODE_TTL_MINUTES = 10;
/**
 * Ekip kodu (099) on beş dakika: bütün ekip aynı kodu yazıyor, kimi kahvesini
 * bitiriyor. Uzun tutulmadı — kod süresince bir personel kimliği değil,
 * "bu işletmenin telefonu olabilirsin" iznidir; asıl kapı şifre.
 */
const TEAM_CODE_TTL_MINUTES = 15;
/**
 * Bir milyon kombinasyona karşı IP başına deneme sınırı.
 *
 * 20 (099, önce 10): ekip kodunu bütün salon AYNI Wi‑Fi'dan yazıyor ve sayaç
 * IP'ye bağlı — beş kişinin ikişer yazım hatası salonun tamamını 15 dakika
 * kilitliyordu. 20 deneme / 15 dk ile bir milyonluk uzayda doğru kodu bulmak ortalama ~6000 saat.
 * Kapanmış (kullanılmış/süresi dolmuş) kodu yazmak sayaca hiç girmiyor.
 */
const PAIR_MAX_ATTEMPTS = 20;
const PAIR_LOCK_MINUTES = 15;

type Admin = ReturnType<typeof createClient>;

/**
 * Eşleştirme kodu üretir. Kod açık DÖNER ama açık SAKLANMAZ — veritabanında
 * yalnız SHA-256'sı var.
 *
 * `crypto.getRandomValues` ile üretiliyor: `Math.random` tahmin edilebilir ve
 * altı hanelik bir uzayda bu tek başına kırılma sebebidir. Modulo sapmasından
 * kaçınmak için 32 bit değer aralık dışına düşerse yeniden çekilir.
 */
async function issuePairCode(
    admin: Admin,
    orgId: string,
    staffId: string | null,
    createdBy: string,
    team = false,
): Promise<{ code: string; expiresAt: string } | null> {
    const span = 10 ** PAIR_CODE_LENGTH;
    const limit = Math.floor(0xffffffff / span) * span;
    const ttl = team ? TEAM_CODE_TTL_MINUTES : PAIR_CODE_TTL_MINUTES;
    const now = new Date().toISOString();

    // Süresi dolmuş ama hiç kullanılmamış kodlar tekil indeksin İÇİNDE kalıyor
    // (091: `where used_at is null`). Kapatılmazlarsa bir gün aynı altı hane
    // yeniden çekildiğinde ekleme boş yere reddedilir.
    await admin.from('staff_device_codes')
        .update({ used_at: now })
        .is('used_at', null)
        .lte('expires_at', now);

    // Yeni ekip kodu eskisini KAPATIR: ekranda tek geçerli kod dursun. Müdür
    // "yeni kod" dediyse eskisinin nerede kaldığını bilmiyor demektir.
    if (team) {
        await admin.from('staff_device_codes')
            .update({ used_at: now })
            .eq('organization_id', orgId)
            .eq('multi_use', true)
            .is('used_at', null);
    }

    // Aynı anda açık duran bir kodla çakışma olasılığı düşük ama sıfır değil;
    // benzersiz kısmi indeks çakışmayı yazmaya bırakmadan reddeder.
    for (let attempt = 0; attempt < 5; attempt++) {
        const buf = new Uint32Array(1);
        do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
        const code = String(buf[0] % span).padStart(PAIR_CODE_LENGTH, '0');
        const expiresAt = new Date(Date.now() + ttl * 60_000).toISOString();

        const { error } = await admin.from('staff_device_codes').insert({
            organization_id: orgId,
            staff_id: staffId,
            code_hash: await hashPin(code),
            expires_at: expiresAt,
            created_by: createdBy,
            multi_use: team,
        });
        if (!error) return { code, expiresAt };
    }
    return null;
}

/**
 * Bütün sunucu için dakikalık BAŞARISIZ/genel eşleştirme denemesi tavanı (142).
 * IP başına sayaç tek başına yetmiyor: IP'yi değiştiren bir saldırgan her IP
 * için 20 hak alırdı. 60/dk meşru kullanımın çok üstünde (bir salonun bütün
 * ekibi aynı dakikada yazsa bile), kaba kuvveti saatlerden haftalara itiyor.
 */
const PAIR_GLOBAL_MAX_PER_MINUTE = 60;

/** RPC henüz yüklenmemiş mi (göç 142 yok)? Öyleyse eski yola düşülür. */
function missingRpc(error: { code?: string; message?: string } | null): boolean {
    if (!error) return false;
    return error.code === 'PGRST202' || error.code === '42883'
        || /could not find the function|does not exist/i.test(error.message ?? '');
}

/**
 * Deneme hakkını kod aranmadan ÖNCE ayırır (142 · `staff_pair_reserve`).
 * Kilitliyse kalan dakikayı döner; değilse null.
 *
 * Eskiden sayaç yalnız yanlış koddan SONRA okunup geri yazılıyordu: paralel
 * istekler aynı değeri okuyup tek artış yazıyordu ve IP yoksa sınır hiç
 * yoktu. Şimdi IP yoksa bütün istekler TEK ortak kovayı paylaşıyor.
 */
async function reservePairAttempt(admin: Admin, ip: string | null): Promise<number | null> {
    const { data, error } = await admin.rpc('staff_pair_reserve', {
        p_ip: ip ?? '',
        p_max: PAIR_MAX_ATTEMPTS,
        p_lock_minutes: PAIR_LOCK_MINUTES,
        p_global_max: PAIR_GLOBAL_MAX_PER_MINUTE,
    });
    if (error) {
        if (!missingRpc(error)) console.error('staff_pair_reserve', error);
        return await legacyPairLock(admin, ip);
    }
    const row = (Array.isArray(data) ? data[0] : data) as { locked?: boolean; minutes?: number } | null;
    return row?.locked ? (Number(row.minutes) || PAIR_LOCK_MINUTES) : null;
}

/** Var olan (açık, kapanmış ya da süresi dolmuş) kod tahmin değildir: hak geri. */
async function refundPairAttempt(admin: Admin, ip: string | null): Promise<void> {
    const { error } = await admin.rpc('staff_pair_refund', { p_ip: ip ?? '' });
    if (error && !missingRpc(error)) console.error('staff_pair_refund', error);
}

/**
 * Göç 142 yoksa eski davranış: kilide bak, ayırmayı yanlış kod gibi say.
 * Yalnız yükleme sırası ters giderse çalışır.
 */
async function legacyPairLock(admin: Admin, ip: string | null): Promise<number | null> {
    const key = ip ?? '__no_ip__';
    const { data } = await admin
        .from('staff_pair_attempts')
        .select('failures, locked_until')
        .eq('ip', key)
        .maybeSingle();
    if (data?.locked_until && new Date(data.locked_until) > new Date()) return PAIR_LOCK_MINUTES;
    const failures = (Number(data?.failures) || 0) + 1;
    const locked = failures >= PAIR_MAX_ATTEMPTS;
    await admin.from('staff_pair_attempts').upsert({
        ip: key,
        failures: locked ? 0 : failures,
        locked_until: locked
            ? new Date(Date.now() + PAIR_LOCK_MINUTES * 60_000).toISOString()
            : null,
        updated_at: new Date().toISOString(),
    });
    return null;
}

/**
 * PIN deneme hakkını karşılaştırmadan ÖNCE ayırır (142 · `staff_pin_reserve`).
 *
 * Eskiden sayaç yanlış PIN'den SONRA okunup koşulsuz geri yazılıyordu: 50
 * eşzamanlı tahmin tek deneme sayılıyordu ve kilit basılırken uçuştaki
 * tahminler zaten karşılaştırılmış oluyordu. Şimdi her tahmin önce hak
 * ayırıyor; eşiğe ulaşan ayırma kilidi aynı güncellemede basıyor. Kilit
 * süresi başına en çok PIN_MAX_ATTEMPTS tahmin değerlendirilir.
 *
 *   reserved=false → kilitli (eşzamanlı başka istek kilidi bastı)
 *   lockedUntil    → bu deneme son hakkı kullandı; yanlışsa cevap `locked`
 *
 * Doğru PIN'de çağıran sayacı sıfırlıyor (eski davranış).
 */
type PinSlot = { reserved: boolean; attempts: number; lockedUntil: string | null };

async function reservePinAttempt(
    admin: Admin,
    member: Pick<StaffRow, 'id' | 'pin_attempts'>,
): Promise<PinSlot> {
    const { data, error } = await admin.rpc('staff_pin_reserve', {
        p_staff: member.id,
        p_max: PIN_MAX_ATTEMPTS,
        p_lock_minutes: PIN_LOCK_MINUTES,
    });
    if (!error) {
        const row = (Array.isArray(data) ? data[0] : data) as
            { reserved?: boolean; attempts?: number | null; locked_until?: string | null } | null;
        return {
            reserved: Boolean(row?.reserved),
            attempts: Number(row?.attempts) || 0,
            lockedUntil: row?.locked_until ?? null,
        };
    }
    if (!missingRpc(error)) console.error('staff_pin_reserve', error);
    // Göç 142 yoksa eski (yarışa açık) yol — yalnız yükleme sırası ters giderse.
    const attempts = (member.pin_attempts || 0) + 1;
    const lockedUntil = attempts >= PIN_MAX_ATTEMPTS
        ? new Date(Date.now() + PIN_LOCK_MINUTES * 60_000).toISOString()
        : null;
    await admin.from('staff').update({
        pin_attempts: lockedUntil ? 0 : attempts,
        pin_locked_until: lockedUntil,
    }).eq('id', member.id);
    return { reserved: true, attempts, lockedUntil };
}

async function clearPairAttempts(admin: Admin, ip: string | null): Promise<void> {
    // Ortak kova (IP yok) bir başarıyla SIFIRLANMAZ: aynı kovadaki başka
    // biri o başarıdan pay almasın.
    if (!ip) return;
    await admin.from('staff_pair_attempts').delete().eq('ip', ip);
}

const WRITE_ACTIONS = new Set<string>([
    'visit.start', 'visit.items', 'visit.formula', 'visit.note', 'visit.finish',
    // Tahsilat kuyruğa GİRMİYOR (istemci `call` ile gönderiyor) ama
    // idempotens kapısı yine de şart: kötü sinyalde kullanıcı iki kez
    // dokunabilir ve ikinci dokunuş ikinci bir para kaydı yazardı.
    'visit.collect',
    // Bekleme de kuyruğa girmiyor (bkz. `visit.wait`); kapı aynı
    // isteğin iki kez gelip bitişi kaydırmaması için.
    'visit.wait',
]);

// `customer_arrived_at` (043) ile `arrived_at` AYNI ŞEY DEĞİL: ilki
// müşterinin salona geldiği an (resepsiyon basar), ikincisi hizmetin
// başladığı an (personel basar). İkisi ayrılmadan personel kartı
// "kapıda bekliyor" ile "işlem sürüyor"u ayıramaz.
// `wait_ends_at` / `wait_minutes` 112 ile geldi: göç uygulanmadan bu
// sürüm deploy edilirse HER ajanda okuması düşer. Sıra: önce göç.
const RES_COLS = 'id, customer_id, customer_name, customer_phone, date, start_time, end_time, '
    + 'service, service_color, status, staff_id, notes, customer_arrived_at, arrived_at, '
    + 'service_ended_at, adisyon_items, is_paid, formula, updated_at, wait_ends_at, wait_minutes';

/** İstemcinin günü — biçim doğrulanır (serbest metin sorguya girmesin); yoksa İstanbul'un bugünü. */
function dayOf(raw: unknown): string {
    return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? raw
        : new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
}

/**
 * Ajandanın sorgusu. "Kendi randevusu" kuralı SORGUDA uygulanır; filtreyi
 * arayüze bırakmak, isteği elle atan birine tüm salonu açardı.
 */
function agendaQuery(admin: Admin, org: string, staffId: string, role: string | null | undefined, day: string) {
    let q = admin.from('reservations').select(RES_COLS)
        .eq('organization_id', org)
        .eq('date', day)
        .neq('status', 'cancelled')
        .order('start_time');
    if (!can(role, 'appointments:view-all')) q = q.eq('staff_id', staffId);
    return q;
}

/** `staff_customer_book` (143) satırı — müşteri başına tek satır. */
interface BookLine {
    id: string;
    name: string | null;
    phone_tail: string | null;
    last_date: string | null;
    last_service: string | null;
    last_staff_id: string | null;
    has_formula: boolean | null;
}

/** Fonksiyon henüz yok mu (göç uygulanmadan yükleme)? PostgREST PGRST202 / Postgres 42883. */
function missingFunction(error: { code?: string } | null | undefined): boolean {
    return error?.code === 'PGRST202' || error?.code === '42883';
}

/**
 * 143'ten ÖNCEKİ yol — yalnız fonksiyon yoksa (göç sırası şaşarsa). Davranışı
 * eskisinin aynısı: org'un 24 aylık rezervasyonları, en yenisi önde, ilk
 * görülen "son geliş"; formül herhangi bir ziyarette varsa `has_formula`.
 */
async function legacyCustomerBook(admin: Admin, org: string, from: string): Promise<{ rows: BookLine[]; error: unknown }> {
    const [{ data: people, error }, { data: visits }] = await Promise.all([
        admin.from('customers').select('id, name, phone')
            .eq('organization_id', org).order('name'),
        admin.from('reservations')
            .select('customer_id, date, service, staff_id, formula, status')
            .eq('organization_id', org)
            .neq('status', 'cancelled')
            .gte('date', from)
            .order('date', { ascending: false }),
    ]);
    if (error) return { rows: [], error };
    const latest = new Map<string, Record<string, unknown>>();
    const hasFormula = new Set<string>();
    for (const row of (visits ?? []) as Record<string, unknown>[]) {
        const cid = row.customer_id as string | null;
        if (!cid) continue;
        if (!latest.has(cid)) latest.set(cid, row);
        if (row.formula) hasFormula.add(cid);
    }
    return {
        error: null,
        rows: ((people ?? []) as Record<string, unknown>[]).map((person) => {
            const last = latest.get(person.id as string);
            return {
                id: person.id as string,
                name: (person.name as string | null) ?? null,
                phone_tail: String(person.phone ?? '').replace(/\D/g, '').slice(-4),
                last_date: (last?.date as string | undefined) ?? null,
                last_service: (last?.service as string | undefined) ?? null,
                last_staff_id: (last?.staff_id as string | undefined) ?? null,
                has_formula: hasFormula.has(person.id as string),
            };
        }),
    };
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}

Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

    try {
        const admin = createClient(
            Deno.env.get('SUPABASE_URL')!,
            Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        );

        // İzolat belleğinde en çok 60 sn (gate.ts · SECRET_TTL_MS). İmza
        // tutmazsa aşağıda bir kez TAZE okunuyor: döndürülen sır bellekteki
        // eskisi yüzünden yeni token'ları reddettirmesin.
        let secret = await cachedSecret(admin, 'STAFF_TOKEN_SECRET');
        // Sır yoksa zayıf bir varsayılana DÜŞMEYİZ: imzasız kimlik, kimliksizden
        // beterdir — güveniliyormuş gibi görünür.
        if (!secret) {
            console.error('staff-api: STAFF_TOKEN_SECRET tanımsız (082 uygulandı mı?)');
            return json({ error: 'not_configured' }, 503);
        }

        const body = await req.json().catch(() => ({}));
        const action = body.action as Action;
        const ip = clientIp(req.headers.get('x-forwarded-for'));
        const userAgent = req.headers.get('user-agent')?.slice(0, 200) || null;

        const audit = (organizationId: string, staffId: string | null, event: string, detail: string | null = null) =>
            admin.from('staff_auth_log').insert({
                organization_id: organizationId, staff_id: staffId, event, ip, user_agent: userAgent, detail,
            });

        /**
         * Sahip uçlarının kapısı — Supabase oturumu + üye olmayan rol.
         *
         * Kod üretmek ve şifre sıfırlamak cihaz yetkilendirmenin uzaktan
         * hâlidir: personel rolündeki bir üye kendine kod üretemesin, başkasının
         * şifresini sıfırlayamasın.
         */
        const ownerOf = async (): Promise<{ orgId: string; userId: string } | Response> => {
            const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
            if (!jwt) return json({ error: 'unauthorized' }, 401);
            const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
            if (userErr || !userData?.user) return json({ error: 'unauthorized' }, 401);
            const resolved = await resolveOrg(admin, userData.user.id, body.orgId ?? null);
            if ('error' in resolved) return json({ error: resolved.error }, resolved.status);
            if (resolved.role === 'member') return json({ error: 'owner_required' }, 403);
            return { orgId: resolved.orgId, userId: userData.user.id };
        };

        /**
         * Başarılı giriş — `session.start` ve `pin.setup` aynı cevabı döner.
         *
         * `did` (117): giriş bir telefondan yapıldıysa personel belgesi o
         * telefonun kimliğini taşıyor — telefonun bağı koparılınca açık oturum
         * da ölsün. Sahibin kendi kumandasında (`solo.session`) telefon yok.
         */
        const loginResponse = async (member: StaffRow, did?: string) => {
            const token = await mintStaffToken({
                sub: member.id,
                org: member.organization_id,
                role: member.role || 'staff',
                epoch: member.session_epoch ?? 1,
                ...(did ? { did } : {}),
            }, secret);
            return json({
                ok: true,
                token,
                staff: { id: member.id, name: member.name, color: member.color, role: member.role || 'staff' },
            });
        };

        /**
         * Bağlanan telefonun satırı (117) — belge basılmadan ÖNCE yazılıyor.
         *
         * Yazılamazsa belge VERİLMİYOR: kimliği kayıtlı olmayan bir telefon
         * her istekte reddedilirdi. Satır kodu tüketmeden önce açılıyor;
         * sonrasında kod tutmazsa geride kullanılmayan bir satır kalır,
         * zararsız.
         */
        const registerDevice = async (organizationId: string, via: 'team' | 'single' | 'owner') => {
            const did = crypto.randomUUID();
            const { error } = await admin.from('staff_devices').insert({
                id: did, organization_id: organizationId, paired_via: via,
            });
            if (error) {
                console.error('staff-api device register', error);
                return null;
            }
            return did;
        };

        // ── device.pair — kurulumda BİR kez, org sahibi ──────────────────────
        if (action === 'device.pair') {
            const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
            if (!jwt) return json({ error: 'unauthorized' }, 401);
            const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
            if (userErr || !userData?.user) return json({ error: 'unauthorized' }, 401);

            const resolved = await resolveOrg(admin, userData.user.id, body.orgId ?? null);
            if ('error' in resolved) return json({ error: resolved.error }, resolved.status);
            // Cihaz eşleme yıkıcı bir yetkidir: o cihaz bundan sonra PIN
            // deneyebilir. Personel rolündeki bir üye kendi cihazını
            // yetkilendiremesin.
            if (resolved.role === 'member') return json({ error: 'owner_required' }, 403);

            const did = await registerDevice(resolved.orgId, 'owner');
            if (!did) return json({ error: 'device_unavailable' }, 503);
            const token = await mintStaffToken(
                { sub: 'device', org: resolved.orgId, role: 'device', epoch: 0, did },
                secret,
                undefined,
                DEVICE_TOKEN_TTL_SEC,
            );
            return json({ ok: true, deviceToken: token, orgId: resolved.orgId });
        }

        // ── device.code.create — sahip, personele özel eşleştirme kodu üretir ─
        // device.pair ortak tablet içindir: sahibi cihazın başına geçer. Kişisel
        // telefonda bu işlemez — sahibin beş personelin telefonunda tek tek
        // oturum açması, şifresini beş kişinin yanında girmesi demek. Kod bu
        // boşluğu kapatıyor: sahip kendi bilgisayarında üretir, personel yazar.
        if (action === 'device.code.create') {
            const owner = await ownerOf();
            if (owner instanceof Response) return owner;

            // staffId YOKSA EKİP KODU (099, müdür kararı): tek kod, 15 dakika,
            // bütün ekip aynı kodu yazar ve listeden kendini seçer.
            // staffId varsa eski tek kişilik, tek kullanımlık kod (geriye uyum).
            const staffId = body.staffId ? String(body.staffId) : null;
            if (staffId && !UUID_RE.test(staffId)) return json({ error: 'invalid_staff' }, 400);
            if (staffId) {
                const { data: member } = await admin
                    .from('staff')
                    .select('id, is_active')
                    .eq('id', staffId)
                    .eq('organization_id', owner.orgId)
                    .maybeSingle();
                if (!member || !member.is_active) return json({ error: 'invalid_staff' }, 400);
            }

            const team = !staffId;
            const code = await issuePairCode(admin, owner.orgId, staffId, owner.userId, team);
            if (!code) return json({ error: 'code_unavailable' }, 503);

            await audit(owner.orgId, staffId, 'pair_code_created', team ? 'team' : 'single');
            // Kod TEK BU CEVAPTA açık geçer; veritabanında yalnız hash'i var.
            // Sahip okuyamazsa yeniden üretir — saklamaktan iyidir.
            return json({
                ok: true,
                code: code.code,
                expiresAt: code.expiresAt,
                expiresInMinutes: team ? TEAM_CODE_TTL_MINUTES : PAIR_CODE_TTL_MINUTES,
                team,
            });
        }

        // ── team.status — müdürün Personel ekranı: kim girebilir, kim girdi ──
        // Şifre hash'i istemciye İNMİYOR: yalnız "var mı". Son giriş ve şifrenin
        // ne zaman belirlendiği, müdürün "Fatma kendi şifresini belirledi mi"
        // sorusunun cevabı — ve yanlış kişi belirlediyse fark etmesinin yolu.
        if (action === 'team.status') {
            const owner = await ownerOf();
            if (owner instanceof Response) return owner;
            const { data: members, error: membersErr } = await admin
                .from('staff')
                .select('id, name, role, color, pin, last_login_at, pin_locked_until')
                .eq('organization_id', owner.orgId)
                .eq('is_active', true)
                .order('name');
            if (membersErr) {
                console.error('staff-api team.status', membersErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            const { data: pinEvents } = await admin
                .from('staff_auth_log')
                .select('staff_id, event, created_at')
                .eq('organization_id', owner.orgId)
                .in('event', ['pin_set', 'pin_reset'])
                .order('created_at', { ascending: false })
                .limit(500);
            const lastPinEvent = new Map<string, { event: string; at: string }>();
            for (const row of pinEvents ?? []) {
                if (row.staff_id && !lastPinEvent.has(row.staff_id)) {
                    lastPinEvent.set(row.staff_id, { event: row.event, at: row.created_at });
                }
            }
            return json({
                ok: true,
                staff: (members ?? []).map((m: StaffRow & { last_login_at: string | null }) => {
                    const pinEvent = lastPinEvent.get(m.id);
                    return {
                        id: m.id,
                        name: m.name,
                        role: m.role,
                        color: m.color,
                        hasPin: Boolean(m.pin),
                        lastLoginAt: m.last_login_at,
                        pinSetAt: pinEvent?.event === 'pin_set' ? pinEvent.at : null,
                        lockedUntil: m.pin_locked_until && new Date(m.pin_locked_until) > new Date()
                            ? m.pin_locked_until : null,
                    };
                }),
            });
        }

        // ── staff.pin.reset — müdür şifreyi siler; personel yenisini belirler ─
        // Şifre SIFIRLANIR, müdür yeni şifre YAZMAZ (müdür kararı: şifreyi
        // personel kendisi belirler). `pin` değişince 082 tetikleyicisi
        // session_epoch'u artırır → o personelin açık oturumları anında düşer.
        if (action === 'staff.pin.reset') {
            const owner = await ownerOf();
            if (owner instanceof Response) return owner;
            const staffId = String(body.staffId ?? '');
            if (!UUID_RE.test(staffId)) return json({ error: 'invalid_staff' }, 400);
            const { data: reset, error: resetErr } = await admin
                .from('staff')
                .update({ pin: null })
                .eq('id', staffId)
                .eq('organization_id', owner.orgId)
                .select('id')
                .maybeSingle();
            if (resetErr) {
                console.error('staff-api staff.pin.reset', resetErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (!reset) return json({ error: 'invalid_staff' }, 400);
            await audit(owner.orgId, staffId, 'pin_reset');
            return json({ ok: true });
        }

        /*
         * ── staff.devices.cut — KAYIP TELEFON: bağlantıyı kopar (117) ────────
         *
         * Kullanıcı kararı: koparma yetkisi işletme sahibinde (`ownerOf`).
         * Şifre sıfırlamak bu işi görmüyordu — oturum düşüyor ama telefon
         * bağlı kalıyor ve bulan kişi yeni şifre belirleyebiliyordu.
         *
         * Dört şey, bu sırayla:
         *   1. `devices_cut_at = şimdi` — bu andan önce basılmış hiçbir cihaz
         *      belgesiyle kişi giremez, şifre belirleyemez. ASIL KAPI bu:
         *      kimliksiz eski belgeleri ve ortak tableti de kapsıyor.
         *   2. `session_epoch + 1` — açık oturum hemen düşer.
         *   3. Kişinin en son girdiği telefonlar İPTAL — belgeleri her istekte
         *      reddediliyor; o telefonda başka biri de giremez.
         *   4. Telefon bildirim aboneliği SİLİNİR — kayıp telefonun kilit
         *      ekranında müşteri adı çıkmasın.
         *
         * Şifre DEĞİŞMİYOR: kişi yeni telefonunu Telefon bağla ile bağlayıp
         * aynı şifreyle girer. 3 ve 4 düşerse iş YARIDA kalmıyor — 1 ve 2
         * yazıldıysa kişi eski telefondan giremiyor; hata günlüğe yazılıyor.
         */
        if (action === 'staff.devices.cut') {
            const owner = await ownerOf();
            if (owner instanceof Response) return owner;
            const staffId = String(body.staffId ?? '');
            if (!UUID_RE.test(staffId)) return json({ error: 'invalid_staff' }, 400);
            const { data: member, error: memberErr } = await admin
                .from('staff')
                .select('id, session_epoch')
                .eq('id', staffId)
                .eq('organization_id', owner.orgId)
                .maybeSingle();
            if (memberErr) {
                console.error('staff-api staff.devices.cut lookup', memberErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (!member) return json({ error: 'invalid_staff' }, 400);

            const now = new Date().toISOString();
            const { data: cut, error: cutErr } = await admin
                .from('staff')
                .update({ devices_cut_at: now, session_epoch: (member.session_epoch ?? 1) + 1 })
                .eq('id', staffId)
                .eq('organization_id', owner.orgId)
                .select('id')
                .maybeSingle();
            if (cutErr || !cut) {
                if (cutErr) console.error('staff-api staff.devices.cut', cutErr);
                return json({ error: 'lookup_failed' }, 500);
            }

            const { data: phones, error: phonesErr } = await admin
                .from('staff_devices')
                .update({ revoked_at: now, revoked_by: owner.userId })
                .eq('organization_id', owner.orgId)
                .eq('last_staff_id', staffId)
                .is('revoked_at', null)
                .select('id');
            if (phonesErr) console.error('staff-api staff.devices.cut phones', phonesErr);

            const { error: pushErr } = await admin
                .from('push_subscriptions')
                .delete()
                .eq('organization_id', owner.orgId)
                .eq('staff_id', staffId)
                .eq('kind', 'expo');
            if (pushErr) console.error('staff-api staff.devices.cut push', pushErr);
            // 144 · "Müşteri bekliyor" jetonları da: kayıp telefonun kilit
            // ekranında müşteri adı açılmasın.
            const { error: laErr } = await admin
                .from('live_activity_tokens')
                .delete()
                .eq('organization_id', owner.orgId)
                .eq('staff_id', staffId);
            if (laErr) console.error('staff-api staff.devices.cut la', laErr);

            const devices = phones?.length ?? 0;
            await audit(owner.orgId, staffId, 'devices_cut', String(devices));
            return json({ ok: true, devices });
        }

        /*
         * ── solo.session — TEK KİŞİLİK sahibi kendi kumandasını açar (108) ───
         *
         * ── Çözdüğü duvar ────────────────────────────────────────────────────
         * Kumanda (`app/(staff-flow)/kumanda.tsx`) baştan sona bu API'nin
         * personel token'ıyla çalışıyor ve o token cihaz eşleme + PIN ile
         * alınıyor. Tek kişilik işletmenin sahibinin elinde Supabase MÜDÜR
         * oturumu var, personel token'ı yok — `call()` ilk istekte
         * `no_session` atıyordu ve işi başlatma/bitirme/adisyon yolu tek
         * kişilik kabukta hiç açılamıyordu.
         *
         * Öteki yol, sahibin kendi telefonunu kendi personel satırına
         * eşlemesiydi (kod üret, kodu yaz, PIN belirle). Çalışırdı ama tek
         * kişilik modun bütün amacı adımı azaltmak; kendi telefonuna kendine
         * kod yazdırmak o amacın tam tersi.
         *
         * ── Neden yetki GENİŞLEMİYOR ─────────────────────────────────────────
         * Org sahibi bu salonun her satırını Supabase oturumuyla zaten
         * okuyup yazabiliyor (RLS org bazlı). Burada verilen jeton onun
         * yapabileceklerinin ALT KÜMESİ: dar personel API'si, tek org, tek
         * personel satırı, 12 saat. Yani bu uç yeni bir kapı açmıyor, var
         * olan kapıya dar bir koridor veriyor.
         *
         * ── Üç kapı ──────────────────────────────────────────────────────────
         *   1. `ownerOf()` — geçerli Supabase oturumu, `member` rolü DEĞİL
         *   2. org gerçekten `solo` olmalı — ekibi olan salonun sahibi bir
         *      personelin kimliğine bürünemesin
         *   3. TEK aktif personel olmalı — birden fazlaysa "hangisi" sorusunun
         *      cevabı yok ve sunucu tahmin etmez
         *
         * Abonelik de burada bakılıyor. Jeton verip her isteği 403'e düşürmek
         * teknik olarak aynı kapı, ama kullanıcıya "çalıştı sandım" dedirtir.
         */
        if (action === 'solo.session') {
            const owner = await ownerOf();
            if (owner instanceof Response) return owner;

            const { data: org, error: orgErr } = await admin
                .from('organizations')
                .select('id, solo')
                .eq('id', owner.orgId)
                .maybeSingle();
            if (orgErr) {
                console.error('staff-api solo.session org', orgErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (!org?.solo) return json({ error: 'not_solo' }, 403);

            const access = await checkAccess(admin, owner.orgId);
            if (!access.ok) return json({ error: 'subscription_inactive' }, 403);

            // `limit(2)`: "tek mi" sorusunun cevabı için iki satır yeter,
            // kadronun tamamını çekmeye gerek yok.
            const { data: crew, error: crewErr } = await admin
                .from('staff')
                .select('id, organization_id, name, color, role, is_active, session_epoch')
                .eq('organization_id', owner.orgId)
                .eq('is_active', true)
                .order('created_at')
                .limit(2);
            if (crewErr) {
                console.error('staff-api solo.session staff', crewErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (!crew || crew.length === 0) return json({ error: 'no_staff' }, 409);
            if (crew.length > 1) return json({ error: 'not_solo' }, 409);

            // Olay adı `login`, çünkü OLAN BU: sahip kendi kumandasına
            // giriyor. Ayrımı `detail` taşıyor. Yeni bir ad uydurmak
            // `staff_auth_log_event_check`e takılırdı ve supabase-js
            // `insert()` fırlatmadığı için kayıt SESSİZCE düşerdi.
            await audit(owner.orgId, crew[0].id, 'login', 'solo');
            return loginResponse(crew[0] as StaffRow);
        }

        // ── device.code.redeem — personel kodu cihaz token'ına çevirir ────────
        if (action === 'device.code.redeem') {
            // Hak kod aranmadan ÖNCE ayrılıyor (142): paralel tahminlerin her
            // biri sayılır. Var olan kod çıkarsa hak aşağıda geri veriliyor.
            const lockMinutes = await reservePairAttempt(admin, ip);
            if (lockMinutes !== null) return json({ error: 'pair_locked', minutes: lockMinutes }, 429);

            const digits = String(body.code ?? '').replace(/\D/g, '');
            if (digits.length !== PAIR_CODE_LENGTH) {
                return json({ error: 'invalid_pair_code' }, 401);
            }
            const codeHash = await hashPin(digits);

            const { data: row } = await admin
                .from('staff_device_codes')
                .select('id, organization_id, staff_id, expires_at, used_at, multi_use, use_count')
                .eq('code_hash', codeHash)
                .is('used_at', null)
                .maybeSingle();

            if (!row) {
                /*
                 * KULLANILMIŞ KOD YANLIŞ KOD DEĞİLDİR (099). Eskiden ikisi aynı
                 * cevabı veriyordu: telefon kodu kullanıp cevabı alamadıysa
                 * (zaman aşımı, uygulama yeniden yüklendi) personel DOĞRU kodu
                 * tekrar yazıyor ve "eşleşmedi" okuyordu. Kapanmış bir kodun
                 * varlığını söylemek bir şey sızdırmıyor: o kod artık hiçbir
                 * işe yaramıyor. Deneme sayacı da artmıyor — tahmin değil.
                 */
                const { data: closed } = await admin
                    .from('staff_device_codes')
                    .select('organization_id, expires_at')
                    .eq('code_hash', codeHash)
                    .not('used_at', 'is', null)
                    .gt('created_at', new Date(Date.now() - 24 * 60 * 60_000).toISOString())
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                if (closed) {
                    await refundPairAttempt(admin, ip);
                    const expired = new Date(closed.expires_at) <= new Date();
                    await audit(closed.organization_id, null, 'failed_pair', expired ? 'expired' : 'used');
                    return json({ error: expired ? 'expired_pair_code' : 'used_pair_code' }, 401);
                }
                return json({ error: 'invalid_pair_code' }, 401);
            }
            // Kod VAR: tahmin değil, hak geri (süresi dolmuş da olsa — 099).
            await refundPairAttempt(admin, ip);

            // Süresi dolmuş kod YANLIŞ kod değildir: kullanıcı doğru yazdı, kod
            // eskidi. Çözümü de başka — yenisini işletme sahibi üretecek. Aynı
            // hatayı vermek onu aynı kodu tekrar yazmaya iterdi.
            if (new Date(row.expires_at) <= new Date()) {
                await audit(row.organization_id, row.staff_id, 'failed_pair', 'expired');
                return json({ error: 'expired_pair_code' }, 401);
            }

            const access = await checkAccess(admin, row.organization_id);
            if (!access.ok) {
                await audit(row.organization_id, row.staff_id, 'failed_pair', 'subscription');
                return json({ error: 'subscription_inactive' }, 403);
            }

            // Telefonun satırı KODDAN ÖNCE (117): yazılamazsa tek kullanımlık
            // kod boşa tüketilmesin.
            const did = await registerDevice(row.organization_id, row.multi_use ? 'team' : 'single');
            if (!did) return json({ error: 'device_unavailable' }, 503);

            if (row.multi_use) {
                // EKİP KODU: süresince her telefon bağlanır; kod kapanmaz.
                // Sayaç bilgi amaçlı — yarışta bir artış kaybolabilir, kapı değil.
                await admin
                    .from('staff_device_codes')
                    .update({
                        use_count: (Number(row.use_count) || 0) + 1,
                        last_used_at: new Date().toISOString(),
                        used_ip: ip,
                    })
                    .eq('id', row.id);
            } else {
                // Tek kullanımlık: koşullu güncelleme yarışı da çözüyor. İki telefon
                // aynı kodu aynı anda yazarsa yalnız biri satırı işaretleyebilir.
                const { data: claimed } = await admin
                    .from('staff_device_codes')
                    .update({ used_at: new Date().toISOString(), used_ip: ip })
                    .eq('id', row.id)
                    .is('used_at', null)
                    .select('id')
                    .maybeSingle();
                if (!claimed) {
                    await audit(row.organization_id, row.staff_id, 'failed_pair', 'used');
                    return json({ error: 'used_pair_code' }, 401);
                }
            }

            await clearPairAttempts(admin, ip);
            const token = await mintStaffToken(
                { sub: 'device', org: row.organization_id, role: 'device', epoch: 0, did },
                secret,
                undefined,
                DEVICE_TOKEN_TTL_SEC,
            );
            await audit(row.organization_id, row.staff_id, 'paired', row.multi_use ? 'team' : 'single');

            // staffId dönüyorsa arayüz "kendini seç" adımını atlar. Ekip
            // kodunda boş: personel listeden kendini seçer.
            return json({
                ok: true,
                deviceToken: token,
                orgId: row.organization_id,
                staffId: row.staff_id,
            });
        }

        // Bundan sonraki tüm uçlar token ister (cihaz ya da personel).
        const raw = req.headers.get('x-staff-token') || body.token || '';
        let verified = await verifyStaffToken(String(raw), secret);
        if (!verified.ok && verified.reason === 'bad_signature') {
            // Sır döndürülmüş olabilir: bellekteki eski sır yeni token'ı
            // reddetmesin. Taze sırla BİR kez daha; o da tutmazsa token sahte.
            const fresh = await cachedSecret(admin, 'STAFF_TOKEN_SECRET', { fresh: true });
            if (fresh && fresh !== secret) {
                secret = fresh;
                verified = await verifyStaffToken(String(raw), secret);
            }
        }
        if (!verified.ok) return json({ error: 'invalid_token', reason: verified.reason }, 401);
        const claims = verified.claims;
        const isDevice = claims.sub === 'device';

        /*
         * ── KAPI TEK TURDA (Hız 3) ───────────────────────────────────────────
         *
         * Telefon satırı, ENFORCE bayrağı, abonelik satırı, personel satırı ve
         * (yazmada) idempotens kütüğü + vana AYNI ANDA okunuyor (`gate.ts`).
         * Hiçbiri bir öncekinin sonucuna bakmıyor; hepsi token'daki org /
         * kişi / telefonla soruluyor. KARARLAR eskisiyle aynı sırada aşağıda
         * tartılıyor — paralel olan yalnız okuma.
         */
        const writeAction = WRITE_ACTIONS.has(action);
        const rawKey = body.idempotencyKey;
        const idemKey: string | null = writeAction && typeof rawKey === 'string' && rawKey.trim()
            ? rawKey.trim().slice(0, 200)
            : null;
        // Ajanda en sık çağrılan uç (her telefonda 25 sn'de bir + her zilde):
        // sorgusu da kapıyla aynı turda gidiyor. Kapıdan geçemeyen isteğin
        // satırları HİÇBİR cevaba girmiyor; rol token'dan tahmin ediliyor ve
        // aşağıda DB'deki rolle doğrulanıyor, uymazsa yeniden soruluyor.
        const agendaDay = action === 'agenda' ? dayOf(body.date) : null;
        // `.then` sorguyu ŞİMDİ başlatıyor (supabase-js sorgusu beklenene kadar
        // gitmez); ret yakalanıyor ki kapıda dönülürse sahipsiz hata kalmasın.
        const agendaEarly = agendaDay && !isDevice
            ? agendaQuery(admin, claims.org, claims.sub, claims.role, agendaDay)
                .then((r: { data: unknown[] | null; error: unknown }) => r, (error: unknown) => ({ data: null, error }))
            : null;
        const gate = await loadGate(admin, {
            org: claims.org,
            sub: claims.sub,
            did: claims.did ?? null,
            isDevice,
            write: writeAction,
            idemKey,
        });

        /*
         * ── KOPARILAN TELEFON (117) ──────────────────────────────────────────
         *
         * Belge telefonun kimliğini taşıyorsa satırına bakılıyor; sahip bağı
         * kopardıysa (ya da satır hiç yoksa) belge ölü. HER uçtan önce —
         * `access` dahil: kayıp telefon salonun adını da öğrenmesin.
         *
         * Cihaz belgesi `invalid_token` alıyor: telefon bunu "bağlı değil"
         * okuyup eşleştirme ekranına düşüyor (`auth.ts · mapError`). Personel
         * belgesi `revoked` alıyor — epoch eşleşmeyen oturumla AYNI cevap:
         * önce şifre ekranı, oradan cihaz belgesiyle eşleştirme ekranı.
         */
        if (claims.did) {
            const { data: device, error: deviceErr } = gate.device!;
            if (deviceErr) {
                console.error('staff-api device lookup', deviceErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (!device || device.revoked_at) {
                return isDevice
                    ? json({ error: 'invalid_token', reason: 'device_revoked' }, 401)
                    : json({ error: 'revoked' }, 401);
            }
        }

        // Abonelik kapısı. Personel kumandası ürünün bir parçası; işletmenin
        // aboneliği bittiyse personel tableti de çalışmamalı — aksi hâlde
        // salon panelsiz ama tabletli çalışmaya devam ederdi.
        const staffAccess = accessWhen(gate.enforce, gate.entitlement as EntitlementRow | null);

        // ── access — kapalı kapı ekranının bilgisi (Apple Eşiği · C) ───────
        // KAPIDAN ÖNCE, çünkü bu ucu tam da kapı kapalıyken soran telefon
        // çağırıyor. Döndürdüğü şey salonun adı ve erişimin bittiği an —
        // plan, tutar, ödeme YOK (App Store 3.1.3(f): telefon satış ekranı
        // değil). "Durumu yenile" de bu uçla soruyor: açıldıysa `ok: true`.
        if (action === 'access') {
            const { data: org } = await admin
                .from('organizations')
                .select('name, owner_id')
                .eq('id', claims.org)
                .maybeSingle();
            const { data: ownerSettings } = org?.owner_id
                ? await admin.from('settings').select('business_name')
                    .eq('organization_id', claims.org).eq('user_id', org.owner_id).maybeSingle()
                : { data: null };
            return json({
                ok: staffAccess.ok,
                businessName: String(ownerSettings?.business_name ?? '').trim() || String(org?.name ?? ''),
                // Süresiz ya da hiç satırı olmayan org'da tarih YOK — uydurulmaz.
                until: staffAccess.ok ? null : staffAccess.until,
            });
        }

        if (!staffAccess.ok) return json({ error: 'subscription_inactive' }, 403);

        /**
         * Telefondan kim girdi (117) — "Elif'in telefonu" sorusunun cevabı;
         * bağlantıyı kopar telefonu bununla buluyor. Kimliksiz eski belgede
         * yazılacak satır yok. Hata girişi DÜŞÜRMÜYOR: giriş oldu, iz eksik
         * kalır (kişinin eski telefonlarını `devices_cut_at` yine kapsıyor).
         */
        const noteDeviceLogin = async (staffId: string) => {
            if (!claims.did) return;
            const { error } = await admin.from('staff_devices')
                .update({ last_staff_id: staffId, last_login_at: new Date().toISOString() })
                .eq('id', claims.did)
                .eq('organization_id', claims.org);
            if (error) console.error('staff-api device login', error);
        };

        // ── roster — giriş ekranının listesi. PIN ASLA dönmez ────────────────
        if (action === 'roster') {
            if (!isDevice) return json({ error: 'device_token_required' }, 403);
            const { data, error } = await admin
                .from('staff')
                .select('id, name, color, role, pin')
                .eq('organization_id', claims.org)
                .eq('is_active', true)
                .order('name');
            if (error) {
                console.error('staff-api roster error', error);
                return json({ error: 'lookup_failed' }, 500);
            }
            // İşletmenin adı "Siz kimsiniz?" başlığının altında (099): personel
            // doğru salona bağlandığını görsün. Okunamazsa boş — liste yine gelir.
            const { data: org } = await admin
                .from('organizations')
                .select('name, owner_id')
                .eq('id', claims.org)
                .maybeSingle();
            // Sektör (099): rol ANAHTARI ("doctor") yerine sektörün adı
            // ("Kuaför", "Hekim") gösterilsin. Sahibin ayar satırından.
            const { data: ownerSettings } = org?.owner_id
                ? await admin.from('settings').select('sector, business_name')
                    .eq('organization_id', claims.org).eq('user_id', org.owner_id).maybeSingle()
                : { data: null };
            /*
             * SALONUN ADI ayar satırından. `organizations.name`'i yalnız kayıt
             * tetikleyicisi yazıyor ve oraya E-POSTAYI koyuyor (migration 006);
             * masaüstünde ad değiştirilince ayar satırı güncelleniyor, org
             * satırına dokunulmuyor. Personel bu yüzden "siz kimsiniz?"
             * ekranında salonun adı yerine müdürün e-postasını görüyordu.
             */
            const businessName = String(ownerSettings?.business_name ?? '').trim()
                || String(org?.name ?? '');
            // `hasPin` gönderiyoruz, hash'i DEĞİL. Şifresi olmayan personel
            // listede KALIR (099) ve seçince şifresini kendisi belirler.
            return json({
                ok: true,
                business: { name: businessName, sector: ownerSettings?.sector ?? null },
                staff: (data || []).map((s: StaffRow) => ({
                    id: s.id, name: s.name, color: s.color, role: s.role, hasPin: Boolean(s.pin),
                })),
            });
        }

        // ── session.start — PIN doğrulama SUNUCUDA ───────────────────────────
        if (action === 'session.start') {
            if (!isDevice) return json({ error: 'device_token_required' }, 403);
            const staffId = String(body.staffId || '');
            const pin = String(body.pin || '');
            if (!staffId || !pin) return json({ error: 'missing_credentials' }, 400);

            const { data, error } = await admin
                .from('staff')
                .select('id, organization_id, name, color, role, is_active, pin, session_epoch, pin_attempts, pin_locked_until, devices_cut_at')
                .eq('id', staffId)
                .eq('organization_id', claims.org)
                .maybeSingle();
            if (error) {
                console.error('staff-api session.start lookup error', error);
                return json({ error: 'lookup_failed' }, 500);
            }
            const member = data as StaffRow | null;
            // Var olmayan personel ile yanlış PIN AYNI cevabı verir: aksi hâlde
            // uç, kimlerin çalıştığını sızdıran bir sorgu hâline gelir.
            if (!member || !member.is_active) {
                return json({ error: 'invalid_credentials' }, 401);
            }
            // KOPARILAN TELEFON (117): bu belge kişinin bağı koparılmadan önce
            // basıldı. Şifre denemesi SAYILMIYOR — tahmin değil, eski telefon.
            if (cutBefore(member, claims)) {
                await audit(claims.org, member.id, 'failed_pin', 'device_cut');
                return json({ error: 'invalid_token', reason: 'device_revoked' }, 401);
            }
            /*
             * ŞİFRESİ YOK (099) — personel henüz belirlemedi ya da müdür
             * sıfırladı. Bu bir "yanlış şifre" DEĞİL: telefon şifre belirleme
             * ekranına geçer. Sızıntı yok — `roster` aynı bilgiyi (`hasPin`)
             * cihaz token'ı taşıyana zaten veriyor.
             */
            if (!member.pin) return json({ error: 'pin_not_set' }, 409);

            const lockedUntil = member.pin_locked_until ? new Date(member.pin_locked_until) : null;
            if (lockedUntil && lockedUntil > new Date()) {
                return json({ error: 'locked', until: member.pin_locked_until }, 429);
            }

            // Hak karşılaştırmadan ÖNCE (142).
            const slot = await reservePinAttempt(admin, member);
            if (!slot.reserved) {
                return slot.lockedUntil
                    ? json({ error: 'locked', until: slot.lockedUntil }, 429)
                    : json({ error: 'locked', minutes: PIN_LOCK_MINUTES }, 429);
            }

            if (!safeEqual(await hashPin(pin), member.pin)) {
                const lock = slot.lockedUntil !== null;
                await audit(claims.org, member.id, lock ? 'locked' : 'failed_pin');
                return lock
                    ? json({ error: 'locked', minutes: PIN_LOCK_MINUTES }, 429)
                    : json({ error: 'invalid_credentials', remaining: PIN_MAX_ATTEMPTS - slot.attempts }, 401);
            }

            // Doğru PIN — sayacı sıfırla. `session_epoch` tetikleyicisi yalnız
            // is_active/pin/role değişiminde artar, bu update onu tetiklemez.
            await admin.from('staff').update({
                pin_attempts: 0, pin_locked_until: null, last_login_at: new Date().toISOString(),
            }).eq('id', member.id);
            await audit(claims.org, member.id, 'login');
            await noteDeviceLogin(member.id);
            return loginResponse(member, claims.did);
        }

        // ── pin.setup — personel İLK şifresini kendisi belirler (099) ──────────
        //
        // Müdür kararı: şifreyi personel belirler, değiştirmek isterse
        // ayarlardan değiştirir. Yalnız şifresi BOŞ olan personel için çalışır:
        // koşullu güncelleme (`pin is null`) iki telefonun aynı anda aynı
        // kişiyi sahiplenmesini de çözüyor — ikincisi `pin_already_set` alır.
        //
        // Tahmin saldırısı yok: şifre yoksa denenecek bir şey yok, şifre
        // varsa bu uç hiçbir şey yapmıyor. Kapı cihaz token'ı (ekip kodu).
        // Yanlış kişinin sahiplenmesine karşı: müdürün Personel ekranı "şifresini
        // belirledi · saat" gösteriyor ve tek dokunuşla sıfırlanıyor.
        if (action === 'pin.setup') {
            if (!isDevice) return json({ error: 'device_token_required' }, 403);
            const staffId = String(body.staffId || '');
            const pin = String(body.pin || '');
            if (!UUID_RE.test(staffId)) return json({ error: 'invalid_staff' }, 400);
            const problem = pinProblem(pin);
            if (problem) return json({ error: problem === 'weak' ? 'weak_pin' : 'invalid_pin_format' }, 400);

            // KOPARILAN TELEFON (117) — açığın ta kendisi: sahip şifreyi
            // sıfırlayınca kayıp telefonu bulan kişi burada yeni şifre
            // belirleyip giriyordu. Bağı koparılan kişiye eski telefondan
            // şifre belirlenemez.
            const { data: target, error: targetErr } = await admin
                .from('staff')
                .select('devices_cut_at')
                .eq('id', staffId)
                .eq('organization_id', claims.org)
                .maybeSingle();
            if (targetErr) {
                console.error('staff-api pin.setup cut', targetErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (target && cutBefore(target, claims)) {
                await audit(claims.org, staffId, 'failed_pin', 'device_cut');
                return json({ error: 'invalid_token', reason: 'device_revoked' }, 401);
            }

            // `pin` değişince 082 tetikleyicisi session_epoch'u artırıyor —
            // token dönen satırın YENİ kuşağıyla basılmalı.
            const { data: claimed, error: claimErr } = await admin
                .from('staff')
                .update({
                    pin: await hashPin(pin),
                    pin_attempts: 0,
                    pin_locked_until: null,
                    last_login_at: new Date().toISOString(),
                })
                .eq('id', staffId)
                .eq('organization_id', claims.org)
                .eq('is_active', true)
                .is('pin', null)
                .select('id, organization_id, name, color, role, is_active, pin, session_epoch, pin_attempts, pin_locked_until')
                .maybeSingle();
            if (claimErr) {
                console.error('staff-api pin.setup', claimErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (!claimed) {
                const { data: existing } = await admin
                    .from('staff')
                    .select('id, is_active, pin')
                    .eq('id', staffId)
                    .eq('organization_id', claims.org)
                    .maybeSingle();
                if (!existing || !existing.is_active) return json({ error: 'invalid_credentials' }, 401);
                return json({ error: 'pin_already_set' }, 409);
            }
            await audit(claims.org, staffId, 'pin_set');
            await audit(claims.org, staffId, 'login', 'pin_set');
            await noteDeviceLogin(staffId);
            return loginResponse(claimed as StaffRow, claims.did);
        }

        /*
         * BİLDİRİM ABONELİĞİNİ KOPAR (103) — personel kapısının ÖNÜNDE.
         *
         * Çıkışta `push.unregister` çağrılıyor ama ağ yoksa düşüyor ve iş
         * bekleyen olarak saklanıyor. O tekrar denendiğinde personel token'ı
         * ARTIK YOK (çıkışta silindi); elde yalnız cihaz token'ı var. Bu uç
         * cihaz token'ını da kabul etmezse silme hiç tamamlanamaz ve ORTAK
         * TELEFONDA ayrılan personelin bildirimleri yeni personelin elinde
         * çalmaya devam eder.
         *
         * `staff_id`'ye BAKILMIYOR, bilerek: çıkışın anlamı "bu telefon artık
         * kimsenin değil". Kapsam org ile sınırlı ve `deviceId` cihazın kendi
         * sırrı (SecureStore) — kötüye kullanım yüzeyi yok.
         */
        if (action === 'push.unregister') {
            const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
            if (!deviceId) return json({ error: 'invalid_device_id' }, 400);
            const { error } = await admin.from('push_subscriptions').delete()
                .eq('organization_id', claims.org)
                .eq('kind', 'expo')
                .eq('device_id', deviceId);
            if (error) {
                console.error('push.unregister', error);
                return json({ error: 'delete_failed' }, 500);
            }
            return json({ ok: true });
        }

        /*
         * "MÜŞTERİ BEKLİYOR" JETONLARINI SİL (144) — `push.unregister` ile
         * aynı gerekçeyle personel kapısının ÖNÜNDE: çıkışta personel
         * token'ı silinmiş olabilir; kalan jeton ayrılan personelin
         * müşterilerini yeni personelin kilit ekranına taşırdı.
         */
        if (action === 'la.unregister') {
            const out = await unregisterLiveActivity(admin, claims.org, body);
            return 'ok' in out ? json({ ok: true }) : json({ error: out.error }, out.status);
        }

        // ── Buradan sonrası PERSONEL token'ı ister ───────────────────────────
        if (isDevice) return json({ error: 'staff_token_required' }, 403);

        // Kapıda okundu (`gate.ts · STAFF_GATE_COLS`, aynı kolonlar, aynı süzgeç).
        const { data: current, error: currentErr } = gate.staff!;
        if (currentErr) {
            console.error('staff-api staff lookup error', currentErr);
            return json({ error: 'lookup_failed' }, 500);
        }
        const me = current as StaffRow | null;
        // Pasifleştirme ve rol değişimi epoch'u artırır (082 tetikleyicisi) →
        // dağıtılmış token anında ölür. Token listesi tutmaya gerek yok.
        if (!me || !me.is_active) return json({ error: 'revoked' }, 401);
        if ((me.session_epoch ?? 1) !== claims.epoch) return json({ error: 'revoked' }, 401);

        // ── İdempotens kapısı (092) ─────────────────────────────────────────
        //
        // Telefon her yazma isteğine bir anahtar koyuyor ve çevrimdışı kuyruk
        // AYNI anahtarla tekrar gönderiyor (mobile/src/api/staff.ts). Bu kapı
        // olmadan kuyruğu devreye almak, aynı işi iki kez uygulamak demekti.
        //
        // YALNIZ BAŞARILI yazmalar kütüğe giriyor. Hata dönen bir istek satırı
        // değiştirmedi; tekrar denenmesi zararsız, hatta doğru — kalıcı bir
        // 500'ü kütüğe yazsaydık o iş sonsuza kadar başarısız donardı.
        // Kütük kapıyla aynı turda okundu (`gate.prior`); anahtar da orada
        // kırpıldı (`idemKey`, yukarıda). Karar burada, eskisiyle aynı yerde.
        if (writeAction && idemKey) {
            const { data: prior, error: priorErr } = gate.prior!;
            if (priorErr) {
                console.error('staff-api write log read', priorErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            if (prior) {
                // Aynı anahtar başka personelden ya da başka eylemden
                // gelemez. Gelirse bu bir tekrar değil, çakışmadır — ve
                // kayıtlı yanıtı dönmek başkasının verisini sızdırırdı.
                if (prior.staff_id !== me.id || prior.action !== action) {
                    return json({ error: 'idempotency_key_reused' }, 409);
                }
                return json(prior.response, prior.status as number);
            }
        }

        // ── Acil durum vanası (093) ─────────────────────────────────────
        //
        // `MOBILE_WRITES_ENABLED='off'` bütün yazma uçlarını kapatır. Mobil
        // ilk kez gerçek veriye yazarken elimizdeki tek geri dönüş yolu bu:
        // deploy beklemeden, tek bir UPDATE ile.
        //
        // KAPININ ARDINDA: idempotens kapısı ÖNCE çalıştı. Zaten uygulanmış
        // bir işin yanıtını dönmek yazma değil, geçmişi tekrar okumaktır ve
        // vana kapalıyken de doğru cevaptır.
        //
        // 503 SEÇİLDİ, 403 değil: istemcinin kader ayrımı 5xx'i GEÇİCİ
        // sayıyor, iş telefonun kuyruğunda bekliyor ve vana açılınca
        // kendiliğinden gidiyor. 403 olsaydı iş kalıcı sayılıp ATILIRDI.
        // Vana TAZE okunuyor (bellekte değil) — kapıyla aynı turda (`gate.writesFlag`).
        if (writeAction) {
            const flag = gate.writesFlag;
            // Satır yoksa AÇIK: unutulmuş bir satır bütün salonu durdurmasın.
            // Yalnız açık 'off' kapatıyor.
            if (String(flag ?? 'on').trim().toLowerCase() === 'off') {
                return json({ error: 'writes_disabled' }, 503);
            }
        }

        /**
         * Başarılı bir yazmanın yanıtı — kütüğe işlenir ve döner.
         *
         * Yarışta ikinci istek 23505 alır: iş iki kez uygulanmış olabilir ama
         * bu, kapının değil eşzamanlılığın işi (visit.items iyimser kilidi o
         * durumu ayrıca yakalıyor). Kütük hatası isteği DÜŞÜRMEZ — yazma
         * zaten gerçekleşti, geri alınamaz.
         */
        // `trail`: asıl yazmadan SONRA başlatılmış denetim izi (staff_auth_log).
        // Kütük ile iz birbirine bakmıyor — aynı turda bekleniyor (Hız 3).
        // "Önce yaz, sonra iz" sırası korunuyor: ikisi de yazma bittikten sonra
        // başlıyor.
        const done = async (payload: Record<string, unknown>, status = 200, trail?: PromiseLike<unknown>) => {
            const log = idemKey
                ? admin.from('staff_write_log').insert({
                    organization_id: me.organization_id,
                    idempotency_key: idemKey,
                    staff_id: me.id,
                    action,
                    status,
                    response: payload,
                }).then(({ error }: { error: { code?: string } | null }) => {
                    if (error && error.code !== '23505') console.error('staff-api write log', error);
                })
                : null;
            await Promise.all([log, trail]);
            return json(payload, status);
        };

        // ── pin.change — personel kendi şifresini değiştirir (099) ────────────
        //
        // Eski şifre SORULUYOR: açık bırakılmış bir telefonu eline alan başkası
        // şifreyi değiştirip personeli dışarıda bırakamasın. Yanlış eski şifre
        // girişteki aynı sayaca yazılıyor — bu uç ikinci bir tahmin kapısı
        // açmıyor.
        //
        // Şifre değişince 082 tetikleyicisi session_epoch'u artırır: BU telefonun
        // token'ı da ölür. Cevap yeni kuşakla basılmış token taşıyor; diğer
        // cihazlardaki oturumlar düşer — doğrusu bu.
        if (action === 'pin.change') {
            const currentPin = String(body.currentPin || '');
            const nextPin = String(body.pin || '');
            const problem = pinProblem(nextPin);
            if (problem) return json({ error: problem === 'weak' ? 'weak_pin' : 'invalid_pin_format' }, 400);
            if (currentPin === nextPin) return json({ error: 'same_pin' }, 400);

            const { data: row, error: rowErr } = await admin
                .from('staff')
                .select('id, organization_id, name, color, role, is_active, pin, session_epoch, pin_attempts, pin_locked_until')
                .eq('id', me.id)
                .eq('organization_id', me.organization_id)
                .maybeSingle();
            if (rowErr || !row) {
                if (rowErr) console.error('staff-api pin.change lookup', rowErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            const member = row as StaffRow;
            const lockedUntil = member.pin_locked_until ? new Date(member.pin_locked_until) : null;
            if (lockedUntil && lockedUntil > new Date()) {
                return json({ error: 'locked', until: member.pin_locked_until }, 429);
            }
            // Hak karşılaştırmadan ÖNCE (142).
            const slot = await reservePinAttempt(admin, member);
            if (!slot.reserved) {
                return slot.lockedUntil
                    ? json({ error: 'locked', until: slot.lockedUntil }, 429)
                    : json({ error: 'locked', minutes: PIN_LOCK_MINUTES }, 429);
            }
            if (!member.pin || !safeEqual(await hashPin(currentPin), member.pin)) {
                const lock = slot.lockedUntil !== null;
                await audit(me.organization_id, member.id, lock ? 'locked' : 'failed_pin', 'pin.change');
                return lock
                    ? json({ error: 'locked', minutes: PIN_LOCK_MINUTES }, 429)
                    : json({ error: 'invalid_credentials', remaining: PIN_MAX_ATTEMPTS - slot.attempts }, 401);
            }

            const { data: changed, error: changeErr } = await admin
                .from('staff')
                .update({ pin: await hashPin(nextPin), pin_attempts: 0, pin_locked_until: null })
                .eq('id', member.id)
                .eq('pin', member.pin)
                .select('id, organization_id, name, color, role, is_active, pin, session_epoch, pin_attempts, pin_locked_until')
                .maybeSingle();
            if (changeErr) {
                console.error('staff-api pin.change', changeErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            // Arada müdür sıfırladıysa ya da başka cihaz değiştirdiyse yazma
            // tutmaz — eski şifreyle yeni şifre yazılmıyor.
            if (!changed) return json({ error: 'revoked' }, 401);
            await audit(me.organization_id, member.id, 'pin_changed');
            // Yeni belge telefonun kimliğini koruyor (117).
            return loginResponse(changed as StaffRow, claims.did);
        }

        /*
         * ZİL JETONU (100) — telefon "salonda bir şey değişti" kanalını
         * dinleyebilsin diye.
         *
         * Jeton VERİYE AÇILMIYOR: rolü `staff_rt` ve o rolün hiçbir tabloda
         * yetkisi yok. Zili duyan telefon veriyi yine buradan, kendi personel
         * token'ıyla çekiyor — izin kontrolü hiç yer değiştirmiyor.
         *
         * `org` talebini SUNUCU yazıyor: telefon hangi salonun zilini
         * dinleyeceğini seçemiyor.
         */
        /*
         * BİLDİRİM JETONUNU BAĞLA (103).
         *
         * Personelin Supabase oturumu yok, o yüzden `push-subscribe` (JWT ister)
         * bu telefondan çağrılamıyor. Kayıt buradan geçiyor ve kimlik GÖVDEDEN
         * OKUNMUYOR: `me.id` ve `me.organization_id` sunucunun kendi
         * doğruladığı satırdan geliyor. Telefon kimin adına kaydolacağını
         * seçemiyor.
         *
         * Cihaz token'ıyla gelen istek yukarıdaki kapıda zaten 403 alıyor:
         * `staff_id`'ye 'device' yazılmaya çalışılsaydı uuid hatası olurdu ve
         * istemcideki `.catch()` onu yutup hiçbir şey olmamış gibi gösterirdi.
         */
        if (action === 'push.register') {
            const token = typeof body.token === 'string' ? body.token.trim() : '';
            const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
            const platform = body.platform === 'ios' || body.platform === 'android' ? body.platform : null;
            // Biçim burada denetleniyor ki cevap açık bir 400 olsun; DB kısıtı
            // ikinci savunma hattı, hata mesajı olarak okunamaz.
            if (!/^Expo(nent)?PushToken\[[^\]]+\]$/.test(token)) {
                return json({ error: 'invalid_push_token' }, 400);
            }
            if (!deviceId) return json({ error: 'invalid_device_id' }, 400);

            /*
             * ÖNCE bu FİZİKSEL cihazın eski jetonu siliniyor. Jeton döndüğünde
             * (yeniden kurulum, yedekten dönüş) iki satır kalırdı ve ölü olan
             * ancak ilk başarısız gönderimde budanırdı — arada "abone var" gibi
             * görünürdü.
             *
             * Tek `upsert`e sıkıştırılamaz: tabloda İKİ ayrı tekillik kısıtı var
             * (`endpoint` ve kısmi `(org, device_id)`) ve `on conflict` yalnız
             * birini hedefleyebiliyor.
             */
            await admin.from('push_subscriptions').delete()
                .eq('organization_id', me.organization_id)
                .eq('kind', 'expo')
                .eq('device_id', deviceId)
                .neq('endpoint', token);

            const { error } = await admin.from('push_subscriptions').upsert({
                organization_id: me.organization_id,
                staff_id: me.id,
                role: 'staff',
                kind: 'expo',
                endpoint: token,
                p256dh: null,
                auth: null,
                platform,
                device_id: deviceId,
                user_agent: `expo/${platform ?? 'bilinmiyor'}`,
                last_seen_at: new Date().toISOString(),
            }, { onConflict: 'endpoint' });
            if (error) {
                console.error('push.register', error);
                return json({ error: 'save_failed' }, 500);
            }
            return json({ ok: true });
        }

        /*
         * "MÜŞTERİ BEKLİYOR" JETONUNU BAĞLA (144) — `push.register`ın deseni:
         * kişi ve işletme `me`den, gövdeden değil. Etkinlik jetonunun
         * randevusu bu kişinin randevusu olmak zorunda (`liveActivity.ts`).
         */
        if (action === 'la.register') {
            const input = parseLaRegister(body);
            if ('error' in input) return json({ error: input.error }, 400);
            const out = await registerLiveActivity(admin, me, input);
            return 'ok' in out ? json({ ok: true }) : json({ error: out.error }, out.status);
        }

        if (action === 'realtime.token') {
            // İmza sırrı: izolat belleğinde en çok 60 sn (gate.ts).
            const jwtSecret = await cachedSecret(admin, 'JWT_SECRET')
                ?? await cachedSecret(admin, 'SUPABASE_JWT_SECRET');
            if (!jwtSecret) {
                // Sır yoksa ZİL YOK — ama uygulama çalışmaya devam ediyor:
                // telefon yoklamaya düşüyor, kimse bir şey kaybetmiyor.
                console.error('staff-api: JWT_SECRET yok — zil kapalı (100)');
                return json({ error: 'realtime_unavailable' }, 503);
            }
            return json({
                ok: true,
                token: await mintRingToken(me.id, me.organization_id, jwtSecret),
                topic: `org:${me.organization_id}`,
                expiresIn: RING_TOKEN_TTL_SEC,
            });
        }

        if (action === 'me' || action === 'session.refresh') {
            const fresh = action === 'session.refresh'
                ? await mintStaffToken({
                    sub: me.id, org: me.organization_id, role: me.role || 'staff',
                    epoch: me.session_epoch ?? 1,
                    // Tazelenen belge telefonun kimliğini KORUYOR (117).
                    ...(claims.did ? { did: claims.did } : {}),
                }, secret)
                : undefined;
            return json({
                ok: true,
                ...(fresh ? { token: fresh } : {}),
                // Yetki listesi DEĞİL rol dönüyor: izin haritası tek kaynakta
                // (lib/staffPermissions) yaşıyor ve token onu taşımıyor.
                staff: { id: me.id, name: me.name, color: me.color, role: me.role || 'staff' },
            });
        }

        // ════════════════════════════════════════════════════════════════════
        // KUMANDA UÇLARI
        // ────────────────────────────────────────────────────────────────────
        // Tasarım: "Luera Mobil - Kumanda.html". Hepsi token'daki staff_id ve
        // org ile sınırlıdır; gövdeden gelen kimliğe ASLA güvenilmez.
        //
        // Yeni tablo AÇILMADI. Ziyaret zaten reservations'ta modellenmiş:
        //   arrived_at        → işleme başlama anı (sayaç bunu okur)
        //   adisyon_items     → sırasında eklenen kalemler (jsonb)
        //   service_ended_at  → personelin bitirdiği an
        //   status=completed & is_paid=false → kasada bekleyen adisyon
        // Masaüstü aynı alanları kullanıyor; ayrı bir "visit" tablosu açmak
        // aynı gerçeğin iki kaydı olurdu ve ikisi bir gün ayrışırdı.
        // ════════════════════════════════════════════════════════════════════


        /**
         * Organizasyonun ayar satırı.
         *
         * `settings.user_id` TEKİL, `organization_id` değil: çok üyeli bir
         * org'da birden çok satır olur. Buradaki eski `.limit(1)` hangisinin
         * geleceğini SÖYLEMİYORDU — `staff_can_see_revenue` ve `risk_rules`
         * rastgele bir üyenin satırından okunuyordu.
         *
         * Doğru satır org SAHİBİNİNKİ. Sahibin satırı yoksa (elle taşınmış
         * veri) en eskiye düşüyoruz: yanlış olabilir ama en azından KARARLI.
         */
        // TEK TUR (Hız 3): sahip kimliği ile org'un ayar satırları AYNI ANDA
        // okunuyor, seçim burada yapılıyor. Önceden 2-3 ardışık turdu (sahip →
        // sahibin satırı → yoksa en eski). Seçim kuralı aynı: sahibin satırı,
        // yoksa en eski. Org başına satır sayısı üye sayısı kadar (birkaç).
        const orgSettings = async (cols: string) => {
            const [{ data: org }, { data: rows, error }] = await Promise.all([
                admin.from('organizations')
                    .select('owner_id').eq('id', me.organization_id).maybeSingle(),
                admin.from('settings').select(`${cols}, user_id, created_at`)
                    .eq('organization_id', me.organization_id)
                    .order('created_at', { ascending: true }),
            ]);
            if (error) return { data: null, error };
            const list = (rows ?? []) as Record<string, unknown>[];
            const owned = org?.owner_id ? list.find((row) => row.user_id === org.owner_id) : undefined;
            return { data: owned ?? list[0] ?? null, error: null };
        };

        /** Randevuyu getirir ve bu personelin ona dokunabildiğini doğrular. */
        const loadOwnReservation = async (id: unknown) => {
            if (typeof id !== 'string' || !id) return { err: json({ error: 'reservation_required' }, 400) };
            const { data, error } = await admin.from('reservations').select(RES_COLS)
                .eq('id', id).eq('organization_id', me.organization_id).maybeSingle();
            if (error) {
                console.error('visit reservation lookup', error);
                return { err: json({ error: 'lookup_failed' }, 500) };
            }
            if (!data) return { err: json({ error: 'not_found' }, 404) };
            if (!canTouchReservation(me.role, me.id, data.staff_id)) {
                await audit(me.organization_id, me.id, 'visit.forbidden');
                return { err: json({ error: 'forbidden' }, 403) };
            }
            if (data.status === 'cancelled') {
                return { err: json({ error: 'reservation_cancelled' }, 409) };
            }
            return { res: data };
        };

        /**
         * Salonda paket motoru var mı (güzellik/kuaför)? Sektör sahibin ayar
         * satırında (`settings` org başına değil, kullanıcı başına — doğru
         * satır sahibinki; `roster` aynı yoldan okuyor).
         *
         * Yalnız pakete bağlı randevuda soruluyor: her tahsilata iki sorgu
         * eklemenin sebebi yok. Okunamazsa `false` — paketli seans eskisi
         * gibi Kasa'ya düşer; yanlışlıkla ₺0 saymaktan güvenli taraf bu.
         */
        // Tek tur (Hız 3): sahip ve org'un ayar satırları aynı anda; seçim
        // burada. Kural aynı: YALNIZ sahibin satırı, yedeğe düşülmez.
        const orgPackagesEnabled = async (): Promise<boolean> => {
            const [{ data: org, error: orgErr }, { data: rows, error: setErr }] = await Promise.all([
                admin.from('organizations')
                    .select('owner_id').eq('id', me.organization_id).maybeSingle(),
                admin.from('settings')
                    .select('sector, user_id').eq('organization_id', me.organization_id),
            ]);
            if (orgErr || !org?.owner_id) {
                if (orgErr) console.error('package sector org', orgErr);
                return false;
            }
            if (setErr) {
                console.error('package sector settings', setErr);
                return false;
            }
            const settings = ((rows ?? []) as Record<string, unknown>[]).find((row) => row.user_id === org.owner_id);
            return packagesEnabledFor(settings?.sector as string | null | undefined);
        };

        /**
         * YALNIZ 158 uygulanmadan önceki eski yol (bkz. `sessionStock`).
         * İşlemde tüketilen malzemeleri stok defteriyle uzlaştırır.
         *
         * Adisyon bitmiş olsa bile bu yardımcı tekrar çalışır: durum update'i
         * başarılı olup stok yazımı kesildiyse, sonraki idempotent finish çağrısı
         * eksik hareketi tamamlar. `material` ile `product` bilinçli olarak ayrı:
         * material hizmette tüketilir (usage), product kasada satılır (sale).
         */
        const reconcileUsageStock = async (reservation: Record<string, unknown>) => {
            const stored = Array.isArray(reservation.adisyon_items) ? reservation.adisyon_items : [];
            const candidates = new Map<string, { qty: number; requestedKind: string }>();

            for (const line of stored as Record<string, unknown>[]) {
                // `product` burada yalnız geriye uyumluluk içindir. Katalog
                // consumable diyorsa material'a yükseltilir; retail ürünler
                // kasada sale olarak düşeceği için usage'a girmez.
                if (line?.kind !== 'material' && line?.kind !== 'product') continue;
                // Katalog dışı malzeme (D2): katalogda yok, düşülecek stok da yok.
                // Kimlik kapısına düşerse BÜTÜN uzlaştırma uyarıyla dururdu.
                if (freeMaterialName(line)) continue;
                const productId = typeof line.productId === 'string' ? line.productId : '';
                const qty = Number(line.qty ?? 1);
                if (!UUID_RE.test(productId) || !Number.isInteger(qty) || qty < 1 || qty > 99) {
                    // Eski masaüstü/mobil adisyonları satış ürününü productId
                    // olmadan saklayabiliyordu. Bunun sarf olduğunu güvenle
                    // söyleyemeyiz; usage üretmeden atlamak eski davranıştır.
                    // Canonical material ise kimliksiz bırakılamaz.
                    if (line.kind === 'product') continue;
                    console.error('visit.finish stok: geçersiz ürün/malzeme satırı', { reservationId: reservation.id });
                    return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
                }
                const current = candidates.get(productId);
                candidates.set(productId, {
                    qty: (current?.qty || 0) + qty,
                    requestedKind: line.kind === 'material' || current?.requestedKind === 'material'
                        ? 'material'
                        : 'product',
                });
            }

            const productIds = [...candidates.keys()];
            if (productIds.length === 0) return { ok: true as const, appliedCount: 0 };

            const reservationId = String(reservation.id || '');
            // Katalog ve mevcut hareketler AYNI turda (Hız 3). Hareketler
            // aday kimliklerin tamamı için soruluyor (usage kümesi kataloğa
            // bakmadan bilinmiyor); aşağıda yalnız usage'a girenler sayılıyor.
            const [{ data: products, error: productErr }, { data: existingAll, error: existingErr }] = await Promise.all([
                admin.from('products')
                    .select('id, kind, tracks_stock')
                    .eq('organization_id', me.organization_id)
                    .in('id', productIds),
                admin.from('stock_movements')
                    .select('product_id, delta')
                    .eq('organization_id', me.organization_id)
                    .eq('reservation_id', reservationId)
                    .eq('type', 'usage')
                    .in('product_id', productIds),
            ]);
            if (productErr) {
                console.error('visit.finish stok katalog', productErr);
                return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
            }
            const productById = new Map((products || []).map((p: CatalogProductRow) => [p.id, p]));
            const usage = new Map<string, number>();
            for (const [productId, candidate] of candidates) {
                const product = productById.get(productId);
                if (!product) {
                    // Silinmiş/eski kimlikli bir legacy satış ürünü usage
                    // üretmez. Material kaybıysa stok uyarısı görünür olmalı.
                    if (candidate.requestedKind === 'product') continue;
                    console.error('visit.finish stok: organizasyon kataloğunda ürün yok', { reservationId: reservation.id });
                    return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
                }
                if (product.kind === 'consumable' && product.tracks_stock !== false) {
                    usage.set(productId, candidate.qty);
                    continue;
                }
                // Stok İZLEMEYEN sarf (D2): malzeme olarak kabul ediliyor ama
                // düşülecek stoğu yok — uyarı değil, beklenen.
                if (product.kind === 'consumable' && product.tracks_stock === false) continue;
                if (candidate.requestedKind === 'material') {
                    console.error('visit.finish stok: material satırı sarf kataloğuyla eşleşmiyor', {
                        reservationId: reservation.id, productId,
                    });
                    return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
                }
            }
            if (usage.size === 0) return { ok: true as const, appliedCount: 0 };

            const existing = ((existingAll || []) as { product_id: string; delta: number }[])
                .filter((movement) => usage.has(movement.product_id));
            if (existingErr) {
                console.error('visit.finish stok mevcut hareket', existingErr);
                return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
            }

            const existingByProduct = new Map<string, number>();
            for (const movement of existing || []) {
                if (existingByProduct.has(movement.product_id)) {
                    console.error('visit.finish stok: aynı rezervasyon/ürün için birden çok usage');
                    return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
                }
                existingByProduct.set(movement.product_id, Number(movement.delta));
            }

            let appliedCount = 0;
            for (const [productId, qty] of usage) {
                const expectedDelta = -qty;
                if (existingByProduct.has(productId)) {
                    if (existingByProduct.get(productId) !== expectedDelta) {
                        console.error('visit.finish stok: mevcut kullanım miktarı adisyonla uyuşmuyor', {
                            reservationId, productId,
                        });
                        return { ok: false as const, warning: 'stock_write_failed', appliedCount };
                    }
                    continue;
                }

                const { error: stockErr } = await admin.from('stock_movements').insert({
                    organization_id: me.organization_id,
                    product_id: productId,
                    type: 'usage',
                    delta: expectedDelta,
                    reservation_id: reservationId,
                    note: `${me.name} · ${String(reservation.service || 'Hizmet')}`,
                });
                if (!stockErr) {
                    appliedCount += 1;
                    continue;
                }

                // Eşzamanlı ikinci finish aynı kısmi tekil indekse çarpar. Bu
                // yalnız beklenen satır gerçekten yazıldıysa başarı sayılır.
                if (stockErr.code === '23505') {
                    const { data: raced, error: racedErr } = await admin.from('stock_movements')
                        .select('delta')
                        .eq('organization_id', me.organization_id)
                        .eq('reservation_id', reservationId)
                        .eq('product_id', productId)
                        .eq('type', 'usage')
                        .maybeSingle();
                    if (!racedErr && raced && Number(raced.delta) === expectedDelta) continue;
                }

                console.error('visit.finish stok', stockErr);
                return { ok: false as const, warning: 'stock_write_failed', appliedCount };
            }

            return { ok: true as const, appliedCount };
        };

        /**
         * Bu seansta stoktan kaç ürün düştü? 158'den beri düşümü veritabanı,
         * seans tamamlanırken AYNI işlemde yapıyor; burada yalnız okunuyor.
         * Göç henüz uygulanmadıysa eski yol çalışır.
         */
        const sessionStock = async (reservation: Record<string, unknown>) => {
            const { data, error } = await admin.rpc('session_stock', {
                p_org: me.organization_id, p_reservation: reservation.id,
            });
            const count = Number(data) || 0;
            if (!error && count >= 0) return { ok: true as const, appliedCount: count };
            if (missingRpc(error)) return await reconcileUsageStock(reservation);
            // −1: düşülemedi; masaüstündeki Stok sayfası uyarıp yeniden dener.
            console.error('session_stock', error ?? 'stock_failures');
            return { ok: false as const, warning: 'stock_write_failed', appliedCount: 0 };
        };

        if (action === 'agenda') {
            const date = agendaDay ?? dayOf(body.date);
            // Kapıyla aynı turda giden sorgu, rolü TOKEN'dan tahmin etti. Yetki
            // DB'deki rolden (`me.role`) — ikisi "salonun tamamı mı, kendi mi"
            // sorusunda ayrışıyorsa erken satırlar atılıp yeniden soruluyor.
            const sameScope = can(me.role, 'appointments:view-all') === can(claims.role, 'appointments:view-all');
            const { data, error } = agendaEarly && sameScope
                ? await agendaEarly
                : await agendaQuery(admin, me.organization_id, me.id, me.role, date);
            if (error) { console.error('agenda', error); return json({ error: 'lookup_failed' }, 500); }
            return json({ ok: true, date, appointments: data ?? [] });
        }

        if (action === 'calendar') {
            // Personel SALONUN TAMAMINI görür ama yalnız BAKAR.
            //
            // `agenda`dan ayrı bir uç olmasının sebebi bu: agenda personelin
            // kendi günü, üstünde işlem yapılan veri. Bu ise salonun günü —
            // okuma amaçlı, dar kolonlu, ve yazma uçlarına girdi olamaz.
            // Aynı ucu iki işe koşmak, "kendi randevusu" kuralının bir gün
            // yanlışlıkla gevşetilmesi demekti.
            //
            // KOLONLAR DAR. Ad ve hizmet dönüyor (işletmenin kararı: salon
            // şeffaf), ama TELEFON, NOT, ADİSYON ve TAHSİLAT DÖNMÜYOR. Bunlar
            // takvim verisi değil; telefon listesi ise ayrılan personelin
            // cebinde götürebileceği en değerli şey.
            const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
                ? body.date
                : new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

            const CAL_COLS = 'id, customer_name, date, start_time, end_time, '
                + 'service, service_color, status, staff_id, arrived_at, service_ended_at';

            const [{ data: rows, error }, { data: crew }] = await Promise.all([
                admin.from('reservations').select(CAL_COLS)
                    .eq('organization_id', me.organization_id)
                    .eq('date', date)
                    .neq('status', 'cancelled')
                    .order('start_time'),
                admin.from('staff').select('id, name, color')
                    .eq('organization_id', me.organization_id)
                    .eq('is_active', true)
                    .order('name'),
            ]);
            if (error) { console.error('calendar', error); return json({ error: 'lookup_failed' }, 500); }

            // `mine` istemcinin işini kolaylaştırmak için değil, İKİ DÜNYAYI
            // AYIRMAK için: kendi randevusuna dokunmak kumandayı açar,
            // meslektaşınınki yalnız görüntülenir.
            return json({
                ok: true,
                date,
                staff: crew ?? [],
                appointments: (rows ?? []).map((r: Record<string, unknown>) => ({
                    ...r, mine: r.staff_id === me.id,
                })),
                readOnly: true,
            });
        }

        if (action === 'visit.start') {
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;
            if (res!.status === 'completed') return json({ error: 'already_finished' }, 409);
            // İkinci kez başlatmak sayacı sıfırlar — bu bir hata değil, veri
            // kaybı. Zaten başlamışsa mevcut damgayı KORU.
            const patch: Record<string, unknown> = {};
            if (!res!.arrived_at) {
                patch.arrived_at = new Date().toISOString();
                // Başlayan iş "gelmedi" değildir (142): yanlışlıkla basılmış
                // damga kalırsa Gün ve rapor müşteriyi hem gelmiş hem
                // gelmemiş sayar.
                patch.no_show_at = null;
            }
            if (res!.status === 'pending') patch.status = 'confirmed';
            if (Object.keys(patch).length > 0) {
                let update = admin.from('reservations').update(patch)
                    .eq('id', res!.id)
                    .eq('organization_id', me.organization_id)
                    .neq('status', 'cancelled')
                    .neq('status', 'completed');
                // İki telefon/çift dokunuş aynı anda başlatırsa yalnız ilk damga
                // yazılır; ikinci istek aşağıda güncel satırı yeniden okur.
                if (!res!.arrived_at) update = update.is('arrived_at', null);
                const { data: updated, error } = await update.select(RES_COLS).maybeSingle();
                if (error) { console.error('visit.start', error); return json({ error: 'write_failed' }, 500); }
                if (!updated) {
                    const latest = await loadOwnReservation(res!.id);
                    if (latest.err) return latest.err;
                    if (latest.res!.status === 'completed') return json({ error: 'already_finished' }, 409);
                    return await done({ ok: true, reservation: latest.res }, 200,
                        audit(me.organization_id, me.id, 'visit.start'));
                }
                return await done({ ok: true, reservation: updated }, 200,
                    audit(me.organization_id, me.id, 'visit.start'));
            }
            return await done({ ok: true, reservation: { ...res, ...patch } }, 200,
                audit(me.organization_id, me.id, 'visit.start'));
        }

        /*
         * ── visit.wait — BEKLEME KUR / KALDIR (112 · v4 G3) ──────────────────
         *
         * Kumandanın "Bekleme kur"u bugüne kadar yalnız telefonda yaşıyordu;
         * Gün ekranı onu göremiyordu ve kumandaya dönen kişi beklemeyi
         * kaybolmuş buluyordu.
         *
         * BİTİŞİ SUNUCU YAZAR (`şimdi + dakika`), telefonun saati değil: yanlış
         * ayarlı bir telefon beklemeyi kırk dakika kaydırmasın. Telefon cevabı
         * alınca bu bitişi benimsiyor.
         *
         * `minutes: null` beklemeyi kaldırır ve her durumda kabul edilir —
         * kaldırmak zararsız. Kurmak YALNIZ süren işte: başlamamış ya da
         * bitmiş işin beklemesi olmaz.
         *
         * Kuyruğa girmiyor (istemci `call` kullanıyor): saatler sonra boşalan
         * bir kuyruk, çoktan bitmiş bir beklemeyi "şimdi + 35 dk" diye yeniden
         * kurardı.
         */
        if (action === 'visit.wait') {
            const raw = body.minutes;
            const minutes = raw === null || raw === undefined ? null : Number(raw);
            if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 240)) {
                return json({ error: 'invalid_minutes' }, 400);
            }
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;
            if (minutes !== null && (
                !res!.arrived_at || res!.service_ended_at
                || res!.status === 'completed' || res!.status === 'cancelled'
            )) {
                return json({ error: 'not_running' }, 409);
            }
            const patch = minutes === null
                ? { wait_ends_at: null, wait_minutes: null }
                : { wait_ends_at: new Date(Date.now() + minutes * 60_000).toISOString(), wait_minutes: minutes };
            const { data: updated, error } = await admin.from('reservations').update(patch)
                .eq('id', res!.id)
                .eq('organization_id', me.organization_id)
                // Biten işin beklemesi yazılmaz (142): okuma ile yazma
                // arasında iş kapandıysa koşul satırı dışarıda bırakır.
                .neq('status', 'completed')
                .select(RES_COLS)
                .maybeSingle();
            if (error) { console.error('visit.wait', error); return json({ error: 'write_failed' }, 500); }
            if (!updated) {
                // Kaldırmak her durumda kabul ediliyordu: bitmiş işte de
                // "tamam" de, satıra dokunmadan.
                if (minutes === null && res!.status === 'completed') {
                    return await done({ ok: true, reservation: res });
                }
                return json({ error: minutes === null ? 'not_found' : 'not_running' }, minutes === null ? 404 : 409);
            }
            return await done({ ok: true, reservation: updated });
        }

        if (action === 'visit.note') {
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;
            if (res!.status === 'completed') return json({ error: 'already_finished' }, 409);
            // Aynı sütunu masaüstü ve müdür telefonu da yazıyor
            // (`usePayments`'ın komşusu değil — `reservations.notes`,
            // `BeautyCashRegister.submitNote` / `managerWriteMap.writablePatch`).
            // Üçü de TAM DEĞİŞTİRİYOR, ekleme yapmıyor — personel de aynı
            // kurala uyuyor: ikinci bir "kumanda notu" sütunu açmak aynı
            // gerçeğin iki kaydı olurdu.
            const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : '';
            const { data: updated, error } = await admin.from('reservations')
                .update({ notes: note || null })
                .eq('id', res!.id)
                .eq('organization_id', me.organization_id)
                .neq('status', 'cancelled')
                .neq('status', 'completed')
                .select(RES_COLS).maybeSingle();
            if (error) { console.error('visit.note', error); return json({ error: 'write_failed' }, 500); }
            if (!updated) {
                const latest = await loadOwnReservation(res!.id);
                if (latest.err) return latest.err;
                return json({ error: 'already_finished' }, 409);
            }
            // `visit.items`/`visit.formula` gibi bir İÇERİK yazması —
            // `staff_auth_log`a girmiyor: o kütük oturum/güvenlik olayları
            // için (099'un kısıtı `visit.note`yu tanımıyor, eklerse 23514
            // patlar). İz zaten `updated_at` ve idempotens kütüğünde var.
            return await done({ ok: true, reservation: updated });
        }

        if (action === 'visit.items') {
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;
            if (res!.status === 'completed') return json({ error: 'already_finished' }, 409);
            // Telefon yalnız KATALOG KİMLİĞİ ve miktar söyler. Adı/fiyatı
            // sunucu organizasyon kataloğundan çözer; aksi hâlde elle atılan
            // bir istek kasadaki toplamı değiştirebilirdi.
            const raw = Array.isArray(body.items) ? body.items : null;
            if (!raw) return json({ error: 'items_required' }, 400);
            if (raw.length > 40) return json({ error: 'too_many_items' }, 400);

            const requested = raw as Record<string, unknown>[];
            // Biçim, tür, kimlik ve tekrar — saf kural `visitItems.ts`te (D2).
            const plan = planVisitItems(requested);
            if ('error' in plan) return json({ error: plan.error }, 400);
            const { productIds, serviceIds } = plan;

            // Ürün ve hizmet kataloğu birbirine bakmıyor — aynı turda (Hız 3).
            const empty = Promise.resolve({ data: [], error: null });
            const [productsRes, servicesRes] = await Promise.all([
                productIds.length > 0
                    ? admin.from('products')
                        .select('id, name, price, kind, tracks_stock')
                        .eq('organization_id', me.organization_id)
                        .eq('is_active', true)
                        .in('id', productIds)
                    : empty,
                serviceIds.length > 0
                    ? admin.from('services')
                        .select('id, name, price')
                        .eq('organization_id', me.organization_id)
                        .in('id', serviceIds)
                    : empty,
            ]);
            if (productsRes.error) { console.error('visit.items products', productsRes.error); return json({ error: 'lookup_failed' }, 500); }
            if (servicesRes.error) { console.error('visit.items services', servicesRes.error); return json({ error: 'lookup_failed' }, 500); }
            const productRows = (productsRes.data || []) as CatalogProductRow[];
            const serviceRows = (servicesRes.data || []) as CatalogServiceRow[];

            const productById = new Map(productRows.map((row) => [row.id, row]));
            const serviceById = new Map(serviceRows.map((row) => [row.id, row]));
            // Ad ve fiyat KATALOGDAN; adet sınırları ve katalog dışı malzeme
            // aynı saf kuralda (`resolveVisitItems`, D2).
            const items = resolveVisitItems(requested, productById, serviceById);
            if (!items) return json({ error: 'invalid_catalog_item' }, 400);

            // ── İYİMSER KİLİT (092) ─────────────────────────────────────
            //
            // Adisyon EZEREK yazılıyor — liste komple değiştiriliyor. Kasiyer
            // masaüstünden, personel telefondan aynı randevuda çalışırsa biri
            // ötekinin kalemini yok eder ve KİMSE GÖRMEZ. Çare, istemcinin
            // gördüğü sürümü söylemesi: damga uymuyorsa yazma reddedilir ve
            // güncel liste geri döner.
            //
            // İSTEĞE BAĞLI: damga göndermeyen istemci eskisi gibi çalışır.
            // Zorunlu kılmak, bugün sahada olan sürümü kırardı.
            const expected = typeof body.expectedUpdatedAt === 'string' && body.expectedUpdatedAt
                ? body.expectedUpdatedAt
                : null;

            let write = admin.from('reservations')
                .update({ adisyon_items: items })
                .eq('id', res!.id)
                .eq('organization_id', me.organization_id)
                .neq('status', 'cancelled')
                .neq('status', 'completed');
            if (expected) write = write.eq('updated_at', expected);

            const { data: updated, error } = await write
                .select('id, status, updated_at')
                .maybeSingle();
            if (error) { console.error('visit.items', error); return json({ error: 'write_failed' }, 500); }
            if (!updated) {
                const latest = await loadOwnReservation(res!.id);
                if (latest.err) return latest.err;
                if (latest.res!.status === 'completed') return json({ error: 'already_finished' }, 409);
                // Satır duruyor ve tamamlanmamış ama yazma tutmadı → aradaki
                // fark damga. İstemciye SUÇLAMA değil GÜNCEL LİSTE dönüyor:
                // kullanıcı kendi kalemini yeniden ekleyebilsin diye.
                if (expected && latest.res!.updated_at !== expected) {
                    return json({
                        error: 'items_stale',
                        items: Array.isArray(latest.res!.adisyon_items) ? latest.res!.adisyon_items : [],
                        updatedAt: latest.res!.updated_at ?? null,
                    }, 409);
                }
                return json({ error: 'state_conflict' }, 409);
            }
            return await done({ ok: true, items, updatedAt: updated.updated_at ?? null });
        }

        if (action === 'visit.formula') {
            // Ziyaretin renk formülü — Personel 08.
            //
            // KİLİT VERİDEN: adisyon kasaya gittiyse (is_paid ya da
            // completed) formül artık okunur. Ayrı bir "kilitli" bayrağı
            // saklamıyoruz; saklanan bayrak bir gün gerçekle ayrışır.
            //
            // ZORUNLU DEĞİL: boş alanlarla da kaydediliyor. Uydurulmuş
            // formül formülsüzlükten kötüdür; eksiklik kartta GÖRÜNEN bir
            // gap olarak duruyor, engelleyen bir uyarı olarak değil.
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;
            if (res!.is_paid === true || res!.status === 'completed') {
                return json({ error: 'formula_locked' }, 409);
            }

            const body_ = body as Record<string, unknown>;
            const RATIOS = ['1:1', '1:1,5', '1:2'];
            const RESULTS = ['tuttu', 'açık kaldı', 'koyu çıktı'];
            const str = (v: unknown, max: number) =>
                typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

            const ratio = str(body_.ratio, 12);
            const result = str(body_.result, 24);
            // Serbest oran ± adımından gelebilir; listedekiler dışındakiler de
            // meşru ama biçim doğrulanıyor — serbest metin kayda girmemeli.
            if (ratio && !RATIOS.includes(ratio) && !/^\d{1,2}:\d{1,2}([.,]\d)?$/.test(ratio)) {
                return json({ error: 'bad_ratio' }, 400);
            }
            if (result && !RESULTS.includes(result.toLocaleLowerCase('tr-TR'))) {
                return json({ error: 'bad_result' }, 400);
            }

            // Sonucun İKİNCİ ekseni (FormulaBody · ToneRow). Telefon bunu
            // gönderiyordu, sunucu okumuyordu — kayda hiç girmedi.
            //
            // Bilinmeyen etiket REDDEDİLMİYOR, ELENİYOR: bu alan isteğe bağlı
            // ikincil bir nitelik. Katı doğrulama, listeye bir kelime ekleyen
            // yeni bir sürümde FORMÜLÜN TAMAMINI kaydedilemez yapardı — oysa
            // kaybedilecek olan tek bir yan etiket. Birincil eksen (`result`)
            // katı doğrulanmaya devam ediyor.
            const TONES = ['turuncu', 'eşitsiz'];
            const tags = Array.isArray(body_.tags)
                ? [...new Set((body_.tags as unknown[])
                    .filter((t): t is string => typeof t === 'string' && TONES.includes(t)))]
                : [];

            const waitRaw = body_.waitMinutes;
            const waitMinutes = typeof waitRaw === 'number' && Number.isFinite(waitRaw)
                ? Math.max(0, Math.min(600, Math.round(waitRaw)))
                : null;

            // Malzeme YARISI adisyondan türüyor, istemciden değil: istemcinin
            // gönderdiği listeye güvenmek, adisyonla formülün ayrışması demek.
            const items = Array.isArray(res!.adisyon_items) ? res!.adisyon_items : [];
            const materials = (items as Record<string, unknown>[])
                .filter((item) => item?.kind === 'material')
                .map((item) => ({
                    id: item.productId ?? item.id ?? null,
                    name: item.name ?? '',
                    qty: typeof item.qty === 'number' ? item.qty : 1,
                }));

            const formula = {
                materials,
                ratio,
                waitMinutes,
                waitSource: body_.waitSource === 'timer' ? 'timer' : 'manual',
                result: result ? result.toLocaleLowerCase('tr-TR') : null,
                tags,
                note: str(body_.note, 600),
                staffId: me.id,
                writtenAt: new Date().toISOString(),
            };

            const { data: updated, error } = await admin.from('reservations')
                .update({ formula })
                .eq('id', res!.id)
                .eq('organization_id', me.organization_id)
                // Okuma ile yazma arasında kasaya giden adisyonun formülü
                // kilitli (142).
                .neq('status', 'completed')
                .select(RES_COLS)
                .maybeSingle();
            if (error) { console.error('visit.formula', error); return json({ error: 'write_failed' }, 500); }
            if (!updated) return json({ error: 'formula_locked' }, 409);
            return await done({ ok: true, reservation: updated });
        }

        if (action === 'visit.finish') {
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;
            // Aynı isteğin iki kez gelmesi (kötü sinyalde kuyruk tekrarı)
            // HATA DEĞİL. Ancak stok ilk denemede kesilmiş olabilir; bu yüzden
            // tamamlanmış satır da aşağıdaki stok uzlaştırmasına girer.
            let alreadyFinished = res!.status === 'completed';
            let finalized = res!;
            const now = new Date().toISOString();
            if (alreadyFinished && !res!.service_ended_at) {
                const { data: backfilled, error: backfillErr } = await admin.from('reservations')
                    .update({ service_ended_at: now, ...(res!.arrived_at ? {} : { arrived_at: now }) })
                    .eq('id', res!.id)
                    .eq('organization_id', me.organization_id)
                    .eq('status', 'completed')
                    .is('service_ended_at', null)
                    .select(RES_COLS)
                    .maybeSingle();
                if (backfillErr) {
                    console.error('visit.finish legacy timestamp', backfillErr);
                    return json({ error: 'write_failed' }, 500);
                }
                if (backfilled) {
                    finalized = backfilled;
                } else {
                    const latest = await loadOwnReservation(res!.id);
                    if (latest.err) return latest.err;
                    finalized = latest.res!;
                }
            }
            if (!alreadyFinished) {
                const { data: updated, error } = await admin.from('reservations')
                    // Bitmiş iş beklemede olamaz (112): bekleme kapanışla düşer.
                    .update({
                        status: 'completed', service_ended_at: now, wait_ends_at: null, wait_minutes: null,
                        ...(res!.arrived_at ? {} : { arrived_at: now }),
                    })
                    .eq('id', res!.id)
                    .eq('organization_id', me.organization_id)
                    .neq('status', 'cancelled')
                    .neq('status', 'completed')
                    .select(RES_COLS)
                    .maybeSingle();
                if (error) { console.error('visit.finish', error); return json({ error: 'write_failed' }, 500); }
                if (updated) {
                    finalized = updated;
                } else {
                    const latest = await loadOwnReservation(res!.id);
                    if (latest.err) return latest.err;
                    if (latest.res!.status !== 'completed') return json({ error: 'state_conflict' }, 409);
                    finalized = latest.res!;
                    alreadyFinished = true;
                }
            }

            // Stok kalem eklenirken değil, seans tamamlanınca düşer (158). Hata
            // hizmetin gerçek tamamlanmasını geri almaz; yanıt uyarıyı taşır.
            //
            // Stok ve paket hakkı birbirine bakmıyor (ayrı tablolar, ikisi de
            // yalnız tamamlanmış satıra bakıyor) — aynı anda (Hız 3).
            const stockRun = sessionStock(finalized as Record<string, unknown>);

            /*
             * PAKET HAKKI — telefondan bitirilende de düşüyor.
             *
             * Masaüstü bunu 078'den beri yapıyordu; mobil `visit.finish` HİÇ
             * yapmıyordu. Yani personel işlemi telefondan bitirdiğinde randevu
             * kapanıyor, stok düşüyor, adisyon kasaya gidiyor — ama müşterinin
             * 10 seanslık paketi hiç azalmıyordu.
             *
             * Plan bağı randevunun `custom_fields.paket_plan_id` alanında
             * (masaüstündeki `BeautySessionModal` kuruyor). `RES_COLS`a
             * EKLENMEDİ: telefonun çizdiği hiçbir şeyde yok, yalnız burada
             * okunuyor — ve o kolonu sözleşmeye sokmak, istemci tipini de
             * taşımaya zorlardı.
             *
             * Stokla aynı kural: başarısızlık hizmetin tamamlanmasını GERİ
             * ALMAZ, ama yanıt uyarıyı açıkça taşır. Sessizce yutmak, hakkı
             * düşmemiş bir paketi düşmüş sanmak demek.
             */
            const planRun = (async (): Promise<string | undefined> => {
                let planWarning: string | undefined;
                const { data: cf, error: cfErr } = await admin.from('reservations')
                    .select('custom_fields')
                    .eq('id', finalized.id)
                    .eq('organization_id', me.organization_id)
                    .maybeSingle();
                if (cfErr) {
                    console.error('visit.finish plan lookup', cfErr);
                    planWarning = 'Paket hakkı kontrol edilemedi';
                } else {
                    const fields = (cf?.custom_fields ?? {}) as Record<string, unknown>;
                    const planId = typeof fields.paket_plan_id === 'string' ? fields.paket_plan_id : null;
                    // Bayrak zaten basılıysa RPC'ye hiç gitmiyoruz: fonksiyon
                    // no-op dönerdi ama her bitirişte bir tur daha atmanın
                    // kazancı yok.
                    const counted = String(fields.paket_sayildi ?? '') === 'true';
                    if (planId && !counted) {
                        const { error: planErr } = await admin.rpc('consume_plan_session_for_staff', {
                            p_plan_id: planId,
                            p_reservation_id: finalized.id,
                            p_org_id: me.organization_id,
                        });
                        if (planErr) {
                            console.error('visit.finish plan session', planErr);
                            planWarning = 'Paket hakkı düşülemedi';
                        }
                    }
                }
                return planWarning;
            })();
            const [stock, planWarning] = await Promise.all([stockRun, planRun]);
            const items = Array.isArray(finalized.adisyon_items) ? finalized.adisyon_items : [];
            const total = items.reduce((s: number, i: Record<string, unknown>) =>
                s + (Number(i?.price) || 0) * (Number(i?.qty) || 1), 0);
            const stockWarning = stock.ok ? undefined : stock.warning;
            return await done({
                ok: true,
                ...(alreadyFinished ? { alreadyFinished: true } : {}),
                reservation: finalized,
                total,
                itemCount: items.length,
                endedAt: finalized.service_ended_at || now,
                stock: { ok: stock.ok, appliedCount: stock.appliedCount },
                // Uyarılar TEK listede toplanıyor: ikisi birden olabilir ve
                // istemcinin iki ayrı alan bilmesi için sebep yok.
                ...(stockWarning ? { stockWarning } : {}),
                ...(stockWarning || planWarning
                    ? { warnings: [stockWarning, planWarning].filter(Boolean) }
                    : {}),
            }, 200, alreadyFinished ? undefined : audit(me.organization_id, me.id, 'visit.finish'));
        }

        /*
         * ── visit.charge — RANDEVU HİZMETİNİN ÜCRETİ, SATIR SATIR (OKUMA) ──────
         *
         * Personel 15 (2026-10-15): kumandanın sade adisyonu "Toplam"ı müşterinin
         * ödeyeceği TAMAMI olarak yazıyor — randevu hizmeti + kalemler. Tek
         * kişilikte ücret müdür oturumundan okunuyor (`fetchServiceCharge`);
         * ekip personelinin telefonunda o oturum yok ve `RES_COLS`
         * `custom_fields`i taşımıyor. Kullanıcı kararı: ekipte de aynı Toplam.
         *
         * YALNIZ OKUMA. Para yazmıyor, tutarı istemciden almıyor; tahsil
         * edilecek rakamı yine `visit.collect` KENDİSİ hesaplıyor (aşağıda,
         * dokunulmadı). Zincir onunla ve `cashBuild.serviceLines`le AYNI:
         * kaydın fiyatı → katalogda kimlik → katalogda ad → 0. Satır adı
         * `serviceLines`in adıyla aynı (`Hizmet n` yedeği dahil).
         */
        if (action === 'visit.charge') {
            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;

            const [
                { data: catalog, error: catErr },
                { data: cfRow, error: cfErr },
                { data: paidRows, error: paidErr },
            ] = await Promise.all([
                admin.from('services').select('id, name, price')
                    .eq('organization_id', me.organization_id),
                admin.from('reservations').select('custom_fields, group_id')
                    .eq('id', res!.id).eq('organization_id', me.organization_id).maybeSingle(),
                // Randevuya bağlı CANLI tahsilat (kapora, kısmi) — D6.
                admin.from('payments').select('amount')
                    .eq('organization_id', me.organization_id)
                    .eq('reservation_id', res!.id)
                    .is('voided_at', null),
            ]);
            if (catErr || cfErr || paidErr) {
                console.error('visit.charge lookup', catErr ?? cfErr ?? paidErr);
                return json({ error: 'lookup_failed' }, 500);
            }

            const services = (catalog ?? []) as { id: string; name: string; price: number | null }[];
            const priceOfName = (name: string) =>
                Number(services.find((row) => row.name === name)?.price ?? 0) || 0;
            // Paketli seans (1.0.1): hizmet ₺0 — Kasa'nın `ticketsOf` kuralı.
            const packagesEnabled = hasPackageLink(cfRow ?? {}) ? await orgPackagesEnabled() : false;
            const covered = packageCovered(cfRow ?? {}, packagesEnabled);

            const lines: { name: string; amount: number }[] = [];
            const fields = (cfRow?.custom_fields ?? {}) as Record<string, unknown>;
            const rawLines = fields.hizmetler;
            let parsedLines: unknown = null;
            if (typeof rawLines === 'string' && rawLines.trim()) {
                try { parsedLines = JSON.parse(rawLines); } catch { parsedLines = null; }
            }
            if (Array.isArray(parsedLines) && parsedLines.length > 0) {
                parsedLines.forEach((raw, index) => {
                    const line = (raw ?? {}) as Record<string, unknown>;
                    const name = typeof line.name === 'string' ? line.name : `Hizmet ${index + 1}`;
                    if (typeof line.price === 'number') {
                        lines.push({ name, amount: line.price });
                        return;
                    }
                    const byId = typeof line.id === 'string'
                        ? services.find((row) => row.id === line.id)
                        : undefined;
                    if (byId) {
                        lines.push({ name, amount: Number(byId.price ?? 0) || 0 });
                        return;
                    }
                    lines.push({ name, amount: priceOfName(name) });
                });
            } else {
                // Birleşik ad: "Kaş + Cilt bakımı" → iki ayrı katalog kaydı.
                for (const part of String(res!.service ?? '').split(' + ')) {
                    const name = part.trim();
                    if (name) lines.push({ name, amount: priceOfName(name) });
                }
            }

            if (covered) for (const line of lines) line.amount = 0;
            const amount = Math.round(lines.reduce((sum, line) => sum + line.amount, 0) * 100) / 100;
            // İndirim / kısmi / grup (ve paket motorsuz sektörde paket): tutar
            // Kasa'nın — kumanda yazmıyor (D6).
            const paid = (paidRows ?? []).reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
            const kasaOnly = res!.is_paid === true ? null : kasaOnlyReason(cfRow ?? {}, paid, packagesEnabled);
            return json({ lines, amount, count: lines.length, kasaOnly, ...(covered ? { covered: true } : {}) });
        }

        /*
         * ── visit.collect — ADİSYONU TAHSİL ET (108 · v4 K3) ─────────────────
         *
         * `visit.finish` işi KAPATIYOR ama para yazmıyor: adisyon Kasa'da
         * "tahsil edilmedi" şeridinde bekliyor. Tek kişilik işletmede o
         * şeridi boşaltacak kimse yok — sahip aynı kişi ve bilgisayarı yok.
         * Bu uç o son adımı telefona getiriyor.
         *
         * ── TUTARI SUNUCU HESAPLIYOR ─────────────────────────────────────────
         * İstemci rakam GÖNDERMİYOR, yalnız yöntemi söylüyor. Tutarı gövdeden
         * almak, telefona "bu işin kaç lira olduğuna sen karar ver" demekti;
         * ele geçmiş bir jetonla kasaya istenen rakam yazılabilirdi.
         *
         * Hesap iki parçadan: randevunun hizmet ücreti + adisyonun ücretli
         * kalemleri. İkincisi `fiyat × adet` (kullanıcı kararı 2026-10-10):
         * kumanda satırı ekranda `price * qty` gösteriyor ve gösterilen neyse
         * o tahsil edilmeli. Masaüstünün Kasa hareket satırı bugün çarpmıyor
         * (`cashBuild.adisyonLines`) — o ayrışma masaüstünün kendi borcu ve
         * ayrıca düzeltilecek; buradaki kural EKRANLA uyumlu olan.
         *
         * Hizmet ücreti `cashBuild.serviceLines`in aynısı: çoklu hizmetli
         * seansta `service` birleşik bir ad ("Kaş + Cilt bakımı") ve katalogda
         * öyle bir kayıt yok; ücret `custom_fields.hizmetler`den okunuyor.
         * Doğrudan adla aramak o seansları ₺0 gösterirdi.
         *
         * ── İKİ KEZ TAHSİL ETMEME ────────────────────────────────────────────
         * İki kapı var ve ikisi de gerekli. İdempotens kütüğü AYNI isteğin
         * tekrarını yakalıyor (aynı anahtar). Ama kullanıcı ekranı kapatıp
         * yeniden açar ve bir daha dokunursa anahtar YENİ olur — o yüzden
         * randevunun var olan tahsilatı ayrıca sorgulanıyor ve varsa yeni
         * kayıt YAZILMIYOR, mevcut olan dönüyor.
         *
         * ── SIFIR GEÇERSİZ ───────────────────────────────────────────────────
         * Bir tahsilat sıfır lira olamaz (`cash.ts` · `parseAmount` aynı
         * kuralı koyuyor). Hesap sıfır çıkıyorsa ya hizmetin fiyatı
         * yazılmamış ya adisyon boş; ikisi de kullanıcının düzeltmesi gereken
         * bir eksik, sessizce ₺0 kaydı açmak değil.
         */
        if (action === 'visit.collect') {
            const method = String(body.method ?? '');
            // `package` para yöntemi DEĞİL: "pakete dahil, kapat" (1.0.1).
            // Yalnız hizmeti paketten ve başka tutarı olmayan adisyonda geçer
            // (aşağıda); para kaydı yazmaz.
            if (method !== 'cash' && method !== 'card' && method !== 'transfer' && method !== 'package') {
                return json({ error: 'invalid_method' }, 400);
            }

            /*
             * YETKİ (142). `payments:collect` düz `staff` rolünde YOK; sunucu
             * bakmıyordu ve ekip personeli kendi biten işini "kartla tahsil
             * edildi" yazabiliyordu. TEK KİŞİLİK işletmede tek personel
             * sahibin kendisi (`solo.session`) — kasası da onun; orada rol
             * sorulmuyor. 1.0.1'de bu ucu yalnız tek kişilik kabuk çağırıyor.
             */
            if (!can(me.role, 'payments:collect')) {
                const { data: org, error: orgErr } = await admin.from('organizations')
                    .select('solo').eq('id', me.organization_id).maybeSingle();
                if (orgErr) {
                    console.error('visit.collect org', orgErr);
                    return json({ error: 'lookup_failed' }, 500);
                }
                if (!org?.solo) {
                    await audit(me.organization_id, me.id, 'visit.forbidden', 'collect');
                    return json({ error: 'forbidden' }, 403);
                }
            }

            const { res, err } = await loadOwnReservation(body.reservationId);
            if (err) return err;

            // İŞ BİTMEDEN PARA ALINMAZ. Süren bir işin tutarı henüz belli
            // değil: adisyona kalem eklenebilir, bekleme kurulabilir.
            if (res!.status !== 'completed') return json({ error: 'not_finished' }, 409);

            const { data: paidRows, error: exErr } = await admin.from('payments')
                .select('id, amount, method, paid_at')
                .eq('organization_id', me.organization_id)
                .eq('reservation_id', res!.id)
                // GERİ ALINMIŞ tahsilat "zaten alındı" DEĞİL (111 ·
                // revert_payment). Süzgeçsiz bu sorgu damgalı kaydı bulup
                // `alreadyCollected` derdi: yeniden açılan adisyonda "Tahsil
                // et" kasaya hiçbir şey yazmadan başarılı görünürdü.
                // service_role RLS'ten geçmiyor; süzgeç o yüzden burada.
                .is('voided_at', null)
                .order('paid_at', { ascending: true });
            if (exErr) {
                console.error('visit.collect existing payment', exErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            const existing = (paidRows ?? [])[0] ?? null;
            const paid = (paidRows ?? []).reduce((sum, row) => sum + (Number(row.amount) || 0), 0);

            // Kasa kapattıysa (paketle ₺0 dahil) ikinci kayıt YOK.
            if (res!.is_paid === true) {
                return await done({ ok: true, alreadyCollected: true, payment: existing });
            }

            // Hizmet ücreti için katalog ve `custom_fields` — ikisi tek turda.
            const [
                { data: catalog, error: catErr },
                { data: cfRow, error: cfErr },
            ] = await Promise.all([
                admin.from('services').select('id, name, price')
                    .eq('organization_id', me.organization_id),
                admin.from('reservations').select('custom_fields, group_id')
                    .eq('id', res!.id).eq('organization_id', me.organization_id).maybeSingle(),
            ]);
            if (catErr || cfErr) {
                console.error('visit.collect amount lookup', catErr ?? cfErr);
                return json({ error: 'lookup_failed' }, 500);
            }

            /*
             * İNDİRİM / GRUP (ve paket motorsuz sektörde paket) — Kasa'nın
             * işi (D6). Önceki tahsilat aşağıda tutarla karşılaştırılıyor:
             * tamamıysa "zaten alındı", eksikse kısmi ödeme ve yine Kasa'nın
             * işi.
             *
             * PAKETLİ SEANS (1.0.1): hizmet ₺0, yalnız adisyonun ücretli
             * kalemleri tahsil ediliyor — Kasa'nın `ticketsOf` kuralı.
             */
            const packagesEnabled = hasPackageLink(cfRow ?? {}) ? await orgPackagesEnabled() : false;
            const covered = packageCovered(cfRow ?? {}, packagesEnabled);
            const kasaReason = kasaOnlyReason(cfRow ?? {}, 0, packagesEnabled);
            if (kasaReason) return json({ error: 'collect_in_kasa', reason: kasaReason }, 409);

            const services = (catalog ?? []) as { id: string; name: string; price: number | null }[];
            const priceOfName = (name: string) =>
                Number(services.find((row) => row.name === name)?.price ?? 0) || 0;

            let serviceAmount = 0;
            const fields = (cfRow?.custom_fields ?? {}) as Record<string, unknown>;
            const rawLines = fields.hizmetler;
            let parsedLines: unknown = null;
            if (typeof rawLines === 'string' && rawLines.trim()) {
                try { parsedLines = JSON.parse(rawLines); } catch { parsedLines = null; }
            }
            if (covered) {
                // Hizmet paketin içinde: satış bedeli paketin kendi tahsilatı.
            } else if (Array.isArray(parsedLines) && parsedLines.length > 0) {
                for (const raw of parsedLines) {
                    const line = (raw ?? {}) as Record<string, unknown>;
                    // Sıra `cashBuild.serviceLines`in aynısı: kaydın kendi
                    // fiyatı → katalogda kimliğiyle → katalogda adıyla → 0.
                    // Para kodunda zincir TEK ANLAMA gelmeli; `||` yığını
                    // burada okunmuyordu.
                    if (typeof line.price === 'number') {
                        serviceAmount += line.price;
                        continue;
                    }
                    const byId = typeof line.id === 'string'
                        ? services.find((row) => row.id === line.id)
                        : undefined;
                    if (byId) {
                        serviceAmount += Number(byId.price ?? 0) || 0;
                        continue;
                    }
                    serviceAmount += priceOfName(typeof line.name === 'string' ? line.name : '');
                }
            } else {
                // Birleşik ad: "Kaş + Cilt bakımı" → iki ayrı katalog kaydı.
                for (const name of String(res!.service ?? '').split(' + ')) {
                    const trimmed = name.trim();
                    if (trimmed) serviceAmount += priceOfName(trimmed);
                }
            }

            const items = Array.isArray(res!.adisyon_items) ? res!.adisyon_items : [];
            const itemsAmount = (items as Record<string, unknown>[]).reduce(
                (sum, item) => sum + (Number(item?.price) || 0) * (Number(item?.qty) || 1),
                0,
            );

            const amount = Math.round((serviceAmount + itemsAmount) * 100) / 100;

            /*
             * "PAKETE DAHİL, KAPAT" yalnız tutarı OLMAYAN paketli adisyonda.
             * Ekran ₺0 görürken araya kalem girdiyse (başka cihaz, kuyruk)
             * kapatmak parayı almadan kapatmak olurdu: istemci tazeleyip
             * yöntemi sordurur.
             */
            if (method === 'package' && !(covered && amount <= 0)) {
                return json({ error: 'collect_amount_changed', amount }, 409);
            }

            /*
             * VAR OLAN TAHSİLAT — ikinci kapı.
             *
             * Tamamı alınmışsa yeni kayıt YOK; bayrak da burada basılıyor (D7):
             * para kaydından sonraki bayrak yazımı bir kez düştüyse Gün satırı
             * sonsuza dek "adisyon açık" diyordu. Eksikse (kapora, kısmi)
             * kalanı Kasa hesaplıyor (D6) — eskiden burada da "zaten alındı"
             * dönüyor ve kalan borç hiç yazılmıyordu.
             */
            if (existing) {
                if (paid + 0.005 < amount) {
                    return json({ error: 'collect_in_kasa', reason: 'partial' }, 409);
                }
                const { error: flagErr } = await admin.from('reservations')
                    .update({ is_paid: true })
                    .eq('id', res!.id)
                    .eq('organization_id', me.organization_id);
                if (flagErr) console.error('visit.collect is_paid (existing)', flagErr);
                return await done({ ok: true, alreadyCollected: true, payment: existing });
            }

            /*
             * PAKETE DAHİL — para kaydı YOK, adisyon kapanıyor (masaüstünün
             * "Hesabı kapat (pakete dahil)"ı: `isPaid` + bağ). Seans hakkı
             * `visit.finish`te zaten düştü; burada yalnız adisyon kapanıyor.
             * Sıfır liralık bir tahsilat satırı yazmak gün sonunu bozardı.
             */
            if (covered && !(amount > 0)) {
                const { error: flagErr } = await admin.from('reservations')
                    .update({ is_paid: true })
                    .eq('id', res!.id)
                    .eq('organization_id', me.organization_id);
                if (flagErr) {
                    console.error('visit.collect is_paid (package)', flagErr);
                    return json({ error: 'write_failed' }, 500);
                }
                await audit(me.organization_id, me.id, 'visit.collect', 'paket');
                return await done({ ok: true, payment: null, amount: 0, covered: true });
            }

            if (!(amount > 0)) return json({ error: 'zero_amount' }, 409);

            /*
             * ÇİFT TAHSİLAT (142). Yukarıdaki "var olan tahsilat" sorgusu ile
             * bu yazma arasında ikinci bir istek (farklı idempotens anahtarı:
             * iki telefon, ekranı kapatıp açma) aynı boşluğu görüp ikinci
             * kaydı yazabiliyordu. `staff_collect_payment` rezervasyon satırını
             * FOR UPDATE kilitleyip geri alınmamış tahsilatı YENİDEN soruyor;
             * varsa onu dönüyor. Masaüstünün kısmi ödemesi ve 111 geri alma
             * bu fonksiyona uğramıyor. Komisyon için `staff_id` işin
             * personeli (073 payments.staff_id'den okuyor).
             */
            let payment: { id: string; amount: number; method: string; paid_at: string } | null = null;
            const { data: rpcOut, error: rpcErr } = await admin.rpc('staff_collect_payment', {
                p_org: me.organization_id,
                p_reservation: res!.id,
                p_customer: res!.customer_id ?? null,
                p_description: res!.service ?? null,
                p_amount: amount,
                p_method: method,
                p_staff: res!.staff_id ?? null,
            });
            if (!rpcErr) {
                const out = (rpcOut ?? {}) as { status?: string; payment?: typeof payment; paid?: number };
                if (out.status === 'not_found') return json({ error: 'not_found' }, 404);
                if (out.status === 'exists') {
                    // Arada yazılan kayıt kısmiyse kalanı Kasa hesaplar (D6) —
                    // yukarıdaki "var olan tahsilat" kapısıyla aynı kural.
                    if ((Number(out.paid) || 0) + 0.005 < amount) {
                        return json({ error: 'collect_in_kasa', reason: 'partial' }, 409);
                    }
                    const { error: flagErr } = await admin.from('reservations')
                        .update({ is_paid: true })
                        .eq('id', res!.id)
                        .eq('organization_id', me.organization_id);
                    if (flagErr) console.error('visit.collect is_paid (race)', flagErr);
                    return await done({ ok: true, alreadyCollected: true, payment: out.payment ?? null });
                }
                payment = out.payment ?? null;
            } else if (missingRpc(rpcErr)) {
                // Göç 142 yoksa eski yol (kilitsiz) — yalnız yükleme sırası ters giderse.
                const { data, error: payErr } = await admin.from('payments').insert({
                    organization_id: me.organization_id,
                    customer_id: res!.customer_id,
                    reservation_id: res!.id,
                    type: 'service',
                    description: res!.service,
                    amount,
                    method,
                    staff_id: res!.staff_id ?? null,
                }).select('id, amount, method, paid_at').maybeSingle();
                if (payErr) console.error('visit.collect payment', payErr);
                payment = data ?? null;
            } else {
                console.error('visit.collect staff_collect_payment', rpcErr);
            }
            if (!payment) return json({ error: 'write_failed' }, 500);

            /*
             * `is_paid` PARA KAYDINDAN SONRA ve hatası isteği DÜŞÜRMÜYOR.
             *
             * Sıra bilerek böyle: para kaydı asıl gerçek, `is_paid` onun
             * türevi. Tersi olsaydı bayrak basılıp kayıt düşebilir ve Kasa
             * tahsil edilmiş görünen ama parası olmayan bir randevu
             * gösterirdi. Bu sırada en kötü ihtimal, bayrağı basılmamış bir
             * ödenmiş randevu — bir sonraki çağrı `existing` görüp düzeltir.
             */
            const { error: flagErr } = await admin.from('reservations')
                .update({ is_paid: true })
                .eq('id', res!.id)
                .eq('organization_id', me.organization_id);
            if (flagErr) console.error('visit.collect is_paid', flagErr);

            // Olay adı GERÇEĞİ söylüyor. `visit.finish` yazıp detaya
            // "collect" koymak denetim kaydını okunmaz yapardı: iş bitirme
            // ile para alma ayrı iki olay ve biri ötekinin yerine geçemez.
            // Kısıt 110 ile genişletildi.
            await audit(me.organization_id, me.id, 'visit.collect', method);
            return await done({ ok: true, payment, amount });
        }

        if (action === 'catalog') {
            // Hizmet ve ürün TEK turda: kötü sinyalde iki ayrı istek, ikisinden
            // birinin düşmesi demek. Kumanda sık sık bodrum katında açılıyor.
            // Kumandanın "sık kullanılan altı kutu" ızgarası GEÇMİŞTEN
            // besleniyor (adisyon.ts · frequentFor). O geçmiş bugüne kadar
            // yalnız demo sabitindeydi; uç onu hiç dönmüyordu.
            const usageFrom = new Date(Date.now() + 3 * 3600_000 - 60 * 86_400_000)
                .toISOString().slice(0, 10);

            const [
                { data: services, error: svcErr },
                { data: products, error: prodErr },
                { data: history, error: histErr },
            ] = await Promise.all([
                admin.from('services').select('id, name, duration, price, color, tags')
                    .eq('organization_id', me.organization_id).order('name'),
                admin.from('products').select('id, name, price, unit, kind, tracks_stock')
                    .eq('organization_id', me.organization_id).eq('is_active', true).order('name'),
                admin.from('reservations')
                    .select('date, service, staff_id, adisyon_items')
                    .eq('organization_id', me.organization_id)
                    .eq('status', 'completed')
                    .gte('date', usageFrom)
                    .not('adisyon_items', 'is', null),
            ]);
            // Sorgu hatası BOŞ KATALOG gibi görünüyordu: personel altı boş kutu
            // ve hizmetsiz bir liste görüp "salonda hiçbir şey yok" sanıyordu.
            if (svcErr || prodErr) {
                console.error('catalog', svcErr ?? prodErr);
                return json({ error: 'lookup_failed' }, 500);
            }
            // Geçmiş İKİNCİL: düşerse katalog yine de dönmeli, yalnız ızgara
            // çizilmez. Onun için bu hata isteği düşürmüyor.
            if (histErr) console.error('catalog usage', histErr);

            // (ad · hizmet · personel · gün) başına toplanıyor — ham satırlar
            // kötü sinyalde gereksiz büyük bir gövde olurdu.
            const tally = new Map<string, Record<string, unknown>>();
            for (const row of history ?? []) {
                const lines = Array.isArray(row.adisyon_items) ? row.adisyon_items : [];
                for (const item of lines as Record<string, unknown>[]) {
                    if (item?.kind !== 'material' && item?.kind !== 'product') continue;
                    const name = String(item.name ?? '').trim();
                    if (!name) continue;
                    const service = String(row.service ?? '');
                    const staffId = (row.staff_id as string | null) ?? null;
                    const dateISO = String(row.date ?? '');
                    const key = `${name}\u0000${service}\u0000${staffId ?? ''}\u0000${dateISO}`;
                    const qty = Number(item.qty);
                    const add = Number.isFinite(qty) && qty > 0 ? qty : 1;
                    const prior = tally.get(key);
                    if (prior) prior.count = (prior.count as number) + add;
                    else tally.set(key, { name, service, staffId, dateISO, count: add });
                }
            }

            return json({
                ok: true,
                services: services ?? [],
                products: products ?? [],
                usage: [...tally.values()],
            });
        }

        if (action === 'customers') {
            // Personel 09 — müşteri defterinin listesi.
            //
            // Kapsam: SALONUN TAMAMI (işletme kararı, takvimle aynı).
            // Ama kolonlar dar ve TELEFON DÖNMÜYOR: ekran müşterinin gözü
            // önünde, ve numara listesi ayrılan personelin götürebileceği en
            // değerli şey. Arama telefonun son dört hanesiyle çalışsın diye
            // yalnız `phoneTail` dönüyor — numaranın kendisi kartta.
            if (!can(me.role, 'patients:view')) return json({ error: 'forbidden' }, 403);

            const bookFrom = new Date(Date.now() + 3 * 3600_000 - 730 * 86_400_000)
                .toISOString().slice(0, 10);

            // SAYFA İSTEĞE BAĞLI (Hız 3). 1.0.1 sayfa istemiyor → eskisi gibi
            // TAM liste. İsteyen istemci `limit` (1-500) ve `offset` gönderir;
            // cevapta `nextOffset` (son sayfada null) döner.
            const pageLimit = Number.isInteger(body.limit) && body.limit >= 1 && body.limit <= 500
                ? body.limit as number
                : null;
            const pageOffset = pageLimit !== null && Number.isInteger(body.offset) && body.offset >= 0
                ? body.offset as number
                : 0;

            /*
             * "Son geliş" VERİTABANINDA (143 · staff_customer_book). Önceden
             * org'un 24 aylık bütün rezervasyonları — her birinin `formula`
             * JSON'u dahil — fonksiyona taşınıp burada tek tek eleniyordu.
             * Şimdi müşteri başına tek satır geliyor: son ziyaret + formül var
             * mı + telefonun son dört hanesi (numaranın kendisi DB'den çıkmıyor).
             */
            const [book, { data: crew }] = await Promise.all([
                admin.rpc('staff_customer_book', {
                    p_org: me.organization_id,
                    p_from: bookFrom,
                    p_limit: pageLimit,
                    p_offset: pageOffset,
                }),
                admin.from('staff').select('id, name')
                    .eq('organization_id', me.organization_id),
            ]);

            const initials = new Map<string, string>();
            for (const person of crew ?? []) {
                const parts = String(person.name ?? '').trim().split(/\s+/).filter(Boolean);
                const two = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] ?? '?').slice(0, 2);
                initials.set(person.id as string, two.toLocaleUpperCase('tr-TR'));
            }

            let rows: BookLine[];
            if (!book.error) {
                rows = (book.data ?? []) as BookLine[];
            } else if (missingFunction(book.error)) {
                // Fonksiyon 143'ten önce yüklendiyse: eski yol (kırılmasın).
                const legacy = await legacyCustomerBook(admin, me.organization_id, bookFrom);
                if (legacy.error) { console.error('customers', legacy.error); return json({ error: 'lookup_failed' }, 500); }
                rows = pageLimit === null ? legacy.rows : legacy.rows.slice(pageOffset, pageOffset + pageLimit);
            } else {
                console.error('customers', book.error);
                return json({ error: 'lookup_failed' }, 500);
            }

            return json({
                ok: true,
                // 1.0.1'in okuduğu alanlar AYNI adlarla (BookRow).
                customers: rows.map((row) => ({
                    id: row.id,
                    name: row.name,
                    lastVisitDate: row.last_date ?? null,
                    lastService: row.last_service ?? null,
                    hasFormula: row.has_formula === true,
                    // Disk işareti: son işi BU personel mi yaptı?
                    mine: row.last_staff_id === me.id,
                    lastStaffInitials: row.last_staff_id ? (initials.get(row.last_staff_id) ?? '?') : '',
                    phoneTail: String(row.phone_tail ?? ''),
                })),
                ...(pageLimit !== null
                    ? { nextOffset: rows.length === pageLimit ? pageOffset + pageLimit : null }
                    : {}),
            });
        }

        if (action === 'customer') {
            if (!can(me.role, 'patients:view')) return json({ error: 'forbidden' }, 403);
            const cid = typeof body.customerId === 'string' ? body.customerId : '';
            if (!cid) return json({ error: 'customer_required' }, 400);
            const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
            const [{ data: c }, { data: past }, { data: legacyPacks }, { data: rules }, plansRes, { data: crew }] = await Promise.all([
                // Risk bayrakları AYRI bir kolonda değil, custom_fields
                // içinde yaşıyor (076); kuralların kendisi settings.risk_rules'ta.
                // İkisini de dönüyoruz, eşlemeyi istemci yapıyor — kural
                // motorunu iki yerde çalıştırmak ikisinin ayrışması demekti.
                admin.from('customers').select('id, name, phone, notes, custom_fields')
                    .eq('organization_id', me.organization_id).eq('id', cid).maybeSingle(),
                // Geçmiş satırı DOKUNULABİLİR (08 · 4b): formülü olan onu
                // açıyor, olmayan yazmayı başlatıyor. O yüzden satır formülü
                // ve kilit durumunu da taşıyor — ikinci bir istek atmamak için.
                admin.from('reservations')
                    .select('id, date, service, status, staff_id, formula, is_paid, adisyon_items')
                    .eq('organization_id', me.organization_id).eq('customer_id', cid)
                    .lte('date', today).order('date', { ascending: false }).limit(10),
                admin.from('customer_packages').select('id, name, total_sessions, used_sessions')
                    .eq('organization_id', me.organization_id).eq('customer_id', cid),
                orgSettings('risk_rules'),
                // Güzellik/kuaför paketi treatment_plans'ta (077, tür paket);
                // eski tablo yalnız fizyoterapinin ticari hakkını taşıyor.
                // Yalnız eski tablo okunuyordu ve masaüstünde satılan paket
                // personelin kartında hiç görünmüyordu. Para dönmüyor.
                admin.from('treatment_plans').select('id, title, session_count, sessions_done')
                    .eq('organization_id', me.organization_id).eq('customer_id', cid)
                    .eq('plan_kind', 'paket').neq('status', 'cancelled').order('created_at'),
                // Geçmiş satırının "kim yaptı" adı. Önceden ayrı bir turdu
                // (Hız 3: aynı tura alındı).
                admin.from('staff').select('id, name')
                    .eq('organization_id', me.organization_id),
            ]);
            const packs = [
                ...((plansRes.error ? [] : plansRes.data) ?? []).map((row: Record<string, unknown>) => ({
                    id: row.id,
                    name: row.title,
                    total_sessions: Number(row.session_count ?? 1) || 1,
                    used_sessions: Number(row.sessions_done ?? 0) || 0,
                })),
                ...(legacyPacks ?? []),
            ];
            if (!c) return json({ error: 'not_found' }, 404);
            // Tahsilat ve borç BİLİNÇLİ olarak dönmüyor: kumandanın işi hizmet,
            // finans değil. Kasa yetkisi olan personel masaüstünü kullanır.
            const crewNames = new Map<string, string>();
            for (const person of crew ?? []) crewNames.set(person.id as string, String(person.name ?? ''));

            return json({
                ok: true,
                customer: c,
                history: (past ?? []).map((row: Record<string, unknown>) => ({
                    id: row.id,
                    date: row.date,
                    service: row.service,
                    status: row.status,
                    // Boya işi geçmemiş ziyarette formül BEKLENMİYOR: kesimde
                    // eksik olan bir şey yok, o satır "formül yok" demiyor.
                    hadMaterial: Array.isArray(row.adisyon_items)
                        && (row.adisyon_items as Record<string, unknown>[])
                            .some((item) => item?.kind === 'material'),
                    // Geçen sefer NE KULLANILDI. Kumandadaki `usedHere`
                    // işaretinin kaynağı bu: kutudaki kalem bu müşteride daha
                    // önce kullanıldıysa işaretleniyor. Bugüne kadar yalnız
                    // "malzeme geçti mi" bilgisi dönüyordu, hangisi değil.
                    itemsUsed: Array.isArray(row.adisyon_items)
                        ? [...new Set((row.adisyon_items as Record<string, unknown>[])
                            .filter((item) => item?.kind === 'material' || item?.kind === 'product')
                            .map((item) => String(item.name ?? '').trim())
                            .filter(Boolean))]
                        : [],
                    // Ziyaretin MALZEMESİ — adı ve miktarıyla.
                    //
                    // `itemsUsed`ten ayrı ve ondan türetilemez: orası ürünü de
                    // sayıyor, tekilleştiriyor ve miktarı atıyor. Formül
                    // sayfası "bu ziyarette ne kullanıldı" diye soruyor ve
                    // cevabı ×2 ile ×1 arasındaki fark taşıyor.
                    //
                    // Formülü OLMAYAN ziyaretin tek malzeme kaynağı bu:
                    // `formula.materials` yalnız kayıt yazıldığında doluyor,
                    // oysa malzeme alanı formül YAZILIRKEN okunmak zorunda.
                    materials: Array.isArray(row.adisyon_items)
                        ? (row.adisyon_items as Record<string, unknown>[])
                            .filter((item) => item?.kind === 'material')
                            .map((item) => ({
                                name: String(item.name ?? '').trim(),
                                qty: typeof item.qty === 'number' ? item.qty : 1,
                            }))
                            .filter((item) => item.name)
                        : [],
                    formula: row.formula ?? null,
                    // Kilit veriden geliyor: adisyon kasaya gittiyse formül
                    // artık okunur. Ayrı bir "kilitli" bayrağı saklamıyoruz.
                    locked: row.is_paid === true || row.status === 'completed',
                    staffName: row.staff_id ? (crewNames.get(row.staff_id as string) ?? null) : null,
                    mine: row.staff_id === me.id,
                })),
                packages: packs,
                riskRules: rules?.risk_rules ?? [],
            });
        }

        if (action === 'performance') {
            // Personelin kendi cirosunu görmesi AYARLANABİLİR: bazı işletme
            // sahipleri personeller arası kıyas istemiyor. Kapalıysa uç 403
            // döner ve arayüz sekmeyi hiç göstermez.
            const { data: st, error: stErr } = await orgSettings('staff_can_see_revenue');
            // Ayar OKUNAMADIYSA "kapalı" demiyoruz: kapalı bir yetki ile
            // okunamayan bir ayar aynı şey değil, ve ikincisi arayüzde sekmeyi
            // sessizce yok ederdi.
            if (stErr) { console.error('performance settings', stErr); return json({ error: 'lookup_failed' }, 500); }
            if ((st as Record<string, unknown> | null)?.staff_can_see_revenue !== true) {
                return json({ error: 'disabled' }, 403);
            }

            const now = new Date(Date.now() + 3 * 3600_000);
            const today = now.toISOString().slice(0, 10);
            const weekAgo = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
            const { data: finished, error: perfErr } = await admin.from('reservations')
                .select('date, service, adisyon_items, arrived_at, service_ended_at')
                .eq('organization_id', me.organization_id).eq('staff_id', me.id)
                .eq('status', 'completed').gte('date', weekAgo).lte('date', today);
            // Sorgu hatası SIFIR CİRO gibi görünüyordu — personel emeğinin
            // karşılığını sıfır sanıyordu. Sıfır ile okunamadı ayrı şeyler.
            if (perfErr) { console.error('performance', perfErr); return json({ error: 'lookup_failed' }, 500); }

            const rows = finished ?? [];
            const sumOf = (r: Record<string, unknown>) => {
                const items = Array.isArray(r.adisyon_items) ? r.adisyon_items : [];
                return items.reduce((s: number, i: Record<string, unknown>) =>
                    s + (Number(i?.price) || 0) * (Number(i?.qty) || 1), 0);
            };
            const todayRows = rows.filter((r) => r.date === today);

            // Haftanın YEDİ GÜNÜ, boş günler dâhil. Yalnız iş görülen günleri
            // dönmek, çizilen şeridi yanıltıcı yapardı: izinli salı ile ciro
            // yapılmamış salı aynı görünürdü.
            const byDay = new Map<string, { count: number; total: number }>();
            for (let back = 6; back >= 0; back--) {
                const iso = new Date(now.getTime() - back * 86_400_000).toISOString().slice(0, 10);
                byDay.set(iso, { count: 0, total: 0 });
            }
            for (const r of rows) {
                const slot = byDay.get(String(r.date));
                if (!slot) continue;
                slot.count += 1;
                slot.total += sumOf(r);
            }

            // Ortalama süre YALNIZ iki damgası da olan ziyaretlerden. Eksik
            // damgayı sıfır saymak ortalamayı aşağı çeker ve personelin işini
            // olduğundan hızlı gösterirdi.
            const spans: number[] = [];
            for (const r of rows) {
                if (!r.arrived_at || !r.service_ended_at) continue;
                const minutes = (new Date(r.service_ended_at as string).getTime()
                    - new Date(r.arrived_at as string).getTime()) / 60_000;
                if (Number.isFinite(minutes) && minutes > 0 && minutes < 12 * 60) spans.push(minutes);
            }
            const avgMinutes = spans.length > 0
                ? Math.round(spans.reduce((a, b) => a + b, 0) / spans.length)
                : null;

            return json({
                ok: true,
                today: { count: todayRows.length, total: todayRows.reduce((s, r) => s + sumOf(r), 0) },
                week: { count: rows.length, total: rows.reduce((s, r) => s + sumOf(r), 0) },
                days: [...byDay.entries()].map(([date, v]) => ({ date, ...v })),
                avgMinutes,
                avgSampleCount: spans.length,
            });
        }

        if (action === 'shift') {
            // Personel 10 — KENDİ vardiyası ve izinleri.
            //
            // Yalnız `me.id`: personel kendi saatini görüyor, kadronunkini
            // değil. Başkasının izin takvimi bu uçtan okunamaz.
            //
            // İki ayrı kavram, iki ayrı tablo ve BİRBİRİNE KARIŞTIRILMAZ:
            //
            //   staff.working_hours  (008)  haftanın günü · şablon · tekrar eder
            //   staff_time_off       (012)  TARİH · o güne özel · gün gün
            //
            // Bir gün ikisine birden girebiliyor: "normalde perşembeleri
            // çalışırım ama bu perşembe izinliyim". İzin şablonu EZMİYOR,
            // ÜSTÜNE biniyor; o yüzden ikisi ayrı alanda dönüyor.
            const now = new Date(Date.now() + 3 * 3600_000);
            const today = now.toISOString().slice(0, 10);
            const iso = (days: number) =>
                new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
            // Pencere SINIRLI ve bu bilinçli: izin listesi sınırsız taranmaz.
            // Geriye bir hafta (bu haftanın pazartesisi her hâlde içeride),
            // ileriye dört ay. İstemcinin "dönüş günü" hesabı zaten yalnız
            // BİLİNEN son izne kadar konuşuyor (`returnDateISO` · horizon):
            // pencerenin ötesine taşan bir izinde tarih uydurmuyor, susuyor.
            const from = iso(-7);
            const to = iso(120);

            const [{ data: mine, error: mineErr }, { data: st, error: stErr }, { data: off, error: offErr }] =
                await Promise.all([
                    admin.from('staff').select('working_hours')
                        .eq('organization_id', me.organization_id).eq('id', me.id).maybeSingle(),
                    orgSettings('working_hours'),
                    admin.from('staff_time_off').select('date, reason')
                        .eq('organization_id', me.organization_id).eq('staff_id', me.id)
                        .gte('date', from).lte('date', to).order('date', { ascending: true }),
                ]);

            // ÜÇÜ DE okunabilmek zorunda ve hiçbiri sessizce boş geçilemez.
            //
            // `staffHours: null` "ayrı saati yok, salonunkini kullanıyor"
            // DEMEK — okunamadı demek değil. Hata yutulursa ekran, ayrı
            // saati olan personele salonun saatlerini yazardı.
            //
            // İzin listesi boş dönerse personel izinli gününü çalışma günü
            // sanır ve işe gelir. Sıfır izin ile okunamayan izin listesi
            // aynı şey değil.
            if (mineErr || stErr || offErr) {
                console.error('shift', mineErr ?? stErr ?? offErr);
                return json({ error: 'lookup_failed' }, 500);
            }

            return json({
                ok: true,
                today,
                // Ham şekil DB'nin şekli: `{ day, start, end, isOff }` ve
                // `day` PAZARdan sayıyor (0 = Pazar). Mobilin şeması
                // PAZARTESİden sayıyor. Çevirme İSTEMCİDE ve saf bir
                // katmanda (`shiftMap.ts`), çünkü bir gün kayması bütün
                // haftayı yanlış gösterir ve bu kararın gerçekten
                // ÇALIŞTIRILARAK sınanması gerekiyor — Deno fonksiyonunu
                // Node testleri çağıramıyor. `riskList` ile aynı gerekçe.
                staffHours: (mine as Record<string, unknown> | null)?.working_hours ?? null,
                salonHours: (st as Record<string, unknown> | null)?.working_hours ?? null,
                timeOff: (off ?? []).map((row: Record<string, unknown>) => ({
                    date: String(row.date),
                    reason: row.reason ? String(row.reason) : null,
                })),
                // Pencere DÖNÜYOR: istemci listenin nerede bittiğini bilmeli.
                // Bilmezse, pencerenin son gününde biten bir izni gerçekten
                // biten bir izin sanar.
                window: { from, to },
            });
        }

        return json({ error: 'unknown_action' }, 400);
    } catch (err) {
        console.error('staff-api error:', err);
        return json({ error: 'server_error' }, 500);
    }
});
