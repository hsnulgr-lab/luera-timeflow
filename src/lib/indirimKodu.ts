// İndirim kodu (kupon) — `/satin-al?kod=ANKARA50` reklam bağlantısı.
// Sunucudaki eşi supabase/functions/_shared/indirimKodu.ts; ikisi aynı
// sonucu verir (tests/indirim-kodu.test.mjs). Geçerliliğe Dodo karar verir.

const INDIRIM_KODU = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

/** Boşlukları atar, büyük harfe çevirir; biçime uymazsa null. */
export function indirimKodu(x: unknown): string | null {
    if (typeof x !== 'string') return null;
    const k = x.trim().toUpperCase();
    return INDIRIM_KODU.test(k) ? k : null;
}

/**
 * Oturumsuz kişinin gideceği giriş adresi. `/abonelik?plan=…&cycle=…&kod=…`
 * bağlantısında seçim taşınır (girişten sonra aynı ödeme açılsın); yalnız
 * bilinen üç alan, süzülerek.
 */
export function girisYolu(pathname: string, search: string): string {
    const p = new URLSearchParams(search);
    const plan = p.get('plan');
    if (pathname !== '/abonelik' || !plan || !/^[a-z]{2,20}$/.test(plan)) return '/login';
    const kod = indirimKodu(p.get('kod'));
    return `/login?plan=${plan}&cycle=${p.get('cycle') === 'yearly' ? 'yearly' : 'monthly'}${kod ? `&kod=${kod}` : ''}`;
}
