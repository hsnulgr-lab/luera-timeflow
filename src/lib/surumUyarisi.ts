import { useEffect } from 'react';
import { toast } from 'sonner';

// ── "Yeni sürüm hazır" ──────────────────────────────────────────────────────
// Service worker yeni sürümü arkada indirip devreye giriyor (sw.ts · skipWaiting
// + clientsClaim) ama AÇIK sayfa eski kodla çalışmaya devam ediyordu; gün boyu
// açık duran sekme düzeltmeyi hiç almıyordu (2026-12-29). Sayfa kendiliğinden
// YENİLENMEZ: yarım kalmış bir form silinirdi. Karar kullanıcının.

const CHECK_MS = 30 * 60_000;

/** Yalnız uygulama kabuğunda çağrılır; müşterinin randevu sayfasında görünmez. */
export function useSurumUyarisi() {
    useEffect(() => {
        const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
        if (!sw) return;
        // Denetleyen yoksa bu ilk ziyaret: gelen İLK "değişim" güncelleme değil, kurulumdur.
        let installed = Boolean(sw.controller);

        const announce = () => {
            if (!installed) { installed = true; return; }
            toast('Yeni sürüm hazır', {
                id: 'yeni-surum',
                duration: Infinity,
                action: { label: 'Yenile', onClick: () => window.location.reload() },
                cancel: { label: 'Sonra', onClick: () => { /* hap kapanır; sonraki sürümde yine sorar */ } },
            });
        };
        // Tarayıcı güncellemeye yalnız sayfa açılırken bakar; açık sekme sorsun.
        const check = () => {
            if (document.visibilityState !== 'visible') return;
            void sw.getRegistration().then((r) => r?.update()).catch(() => { /* çevrimdışı */ });
        };
        sw.addEventListener('controllerchange', announce);
        document.addEventListener('visibilitychange', check);
        const timer = window.setInterval(check, CHECK_MS);
        return () => {
            sw.removeEventListener('controllerchange', announce);
            document.removeEventListener('visibilitychange', check);
            window.clearInterval(timer);
        };
    }, []);
}
