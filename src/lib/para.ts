// Para okuma ve yazma — tek kaynak (2027-01-02).
//
// Kasa tutarları rakam dışını silerek okuyordu: "150,50" yazan kasiyer 15.050 ₺
// tahsil etmiş oluyordu. Ekranlar da kuruşu yuvarlayıp gösteriyordu; kasada
// 0,50 ₺ fark çıkınca nedeni görünmüyordu.

/** Kuruşa yuvarlar (0,1 + 0,2 = 0,30). */
export const kurus = (n: number): number => Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100;

/**
 * Yazılan tutarı okur: "1.000,50" · "150,5" · "1250.5" · "₺1.000" · "1000".
 * Son ayırıcıdan sonra bir ya da iki rakam varsa kuruştur, yoksa binliktir.
 * Okunamayan yazı 0'dır; eksi tutar yoktur.
 */
export function parseTl(text: string): number {
    const s = text.replace(/[^\d.,]/g, '');
    const m = s.match(/^(.*)[.,](\d{0,2})$/);
    const whole = (m ? m[1] : s).replace(/\D/g, ''), cents = m ? m[2] : '';
    const n = Number(`${whole || '0'}.${cents || '0'}`);
    return Number.isFinite(n) ? kurus(n) : 0;
}

/** Alana yazılabilecekler: rakam ve ayırıcı. Gerisi (harf, ₺, boşluk) düşer. */
export const cleanTl = (text: string): string => text.replace(/[^\d.,]/g, '');

/** "1.250" · kuruş varsa "1.250,50". */
export function fmtTl(n: number): string {
    const v = kurus(n), digits = Number.isInteger(v) ? 0 : 2;
    return (v === 0 ? 0 : v).toLocaleString('tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** "₺1.250" · "₺1.250,50". */
export const tl = (n: number): string => `₺${fmtTl(n)}`;

/** Alanı dolduran yazı: binlik ayırıcısız "1250" · "1250,50". Sıfır ve altı boş. */
export function inputTl(n: number): string {
    const v = kurus(n);
    if (!(v > 0)) return '';
    return Number.isInteger(v) ? String(v) : v.toFixed(2).replace('.', ',');
}

/**
 * Ödeme satırlarının ürün payı. Hesaptaki ürünler indirimle birlikte küçülür ve
 * parçalara (kapora, bölünmüş ödeme) tutarları oranında dağılır. Yuvarlama
 * birikimli yapılır: bütün parçaların payı toplamda ürünün net tutarına eşittir.
 */
export function productShares(
    bill: { gross: number; products: number; net: number },
    paidBefore: number,
    rows: number[],
): number[] {
    const { gross, products, net } = bill;
    if (!(products > 0) || !(gross > 0) || !(net > 0)) return rows.map(() => 0);
    const total = kurus(Math.min(1, products / gross) * net);
    const upTo = (paid: number) => kurus(total * Math.min(1, Math.max(0, paid) / net));
    let paid = paidBefore;
    return rows.map((amount) => {
        const before = upTo(paid);
        paid = kurus(paid + amount);
        return Math.min(amount, kurus(upTo(paid) - before));
    });
}
