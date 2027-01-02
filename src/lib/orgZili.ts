import { supabase } from '@/lib/supabase';

/*
 * Salon zili (göç 100/101): bir satır değişince sunucu `org:<id>` özel konusuna
 * yalnız TABLO ADINI yollar. Telefon bunu dinliyor; masaüstü de burada dinler.
 *
 * Masaüstü satırların kendisini `postgres_changes` ile alıyor, ama geri alınan
 * ödeme (111) damgalanınca okuma kuralının dışına düşüyor ve haberi HİÇ
 * gelmiyor: telefondan "Geri al"a basılınca Kasa'da para duruyordu. Zil o
 * değişikliği de söylüyor.
 *
 * İşletme başına tek kanal açılır; aynı konuya ikinci abonelik sessizce düşer.
 */
type Listener = (table: string) => void;
interface Bell { orgId: string; listeners: Set<Listener>; close: () => void; closing?: number }
let bell: Bell | null = null;

function ring(orgId: string): Bell {
    const listeners = new Set<Listener>();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let closed = false, joined = false;
    const close = () => {
        if (closed) return;
        closed = true;
        if (channel) void supabase.removeChannel(channel);
    };
    // Özel kanal kimlik ister: jeton abonelikten ÖNCE uygulanmalı (telefondaki ders).
    void supabase.realtime.setAuth().catch(() => undefined).then(() => {
        if (closed) return;
        channel = supabase.channel(`org:${orgId}`, { config: { private: true } })
            .on('broadcast', { event: 'changed' }, (message) => {
                const table = (message.payload as { t?: unknown } | undefined)?.t;
                if (typeof table === 'string') for (const fn of [...listeners]) fn(table);
            })
            .subscribe((status, error) => {
                if (status === 'SUBSCRIBED') joined = true;
                // Hiç kabul edilmediyse (kural tutmadı) yeniden deneyip durmasın; bir kez
                // bağlandıysa kopmayı istemci kendisi onarır.
                else if (status === 'CHANNEL_ERROR' && !joined && !closed) { console.warn('Salon zili açılamadı', error?.message ?? ''); close(); }
            });
    });
    return { orgId, listeners, close };
}

/** Zil çalınca haber alır. Dönen fonksiyon aboneliği bırakır. */
export function onOrgRing(orgId: string, fn: Listener): () => void {
    if (bell && bell.orgId !== orgId) { window.clearTimeout(bell.closing); bell.close(); bell = null; }
    const mine = bell ?? ring(orgId);
    bell = mine;
    window.clearTimeout(mine.closing);
    mine.listeners.add(fn);
    return () => {
        mine.listeners.delete(fn);
        // Sayfa değişiminde kanal kapanıp açılmasın diye biraz beklenir.
        if (mine.listeners.size === 0) mine.closing = window.setTimeout(() => {
            if (mine.listeners.size > 0) return;
            mine.close();
            if (bell === mine) bell = null;
        }, 5000);
    };
}
