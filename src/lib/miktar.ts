// ── Elle yazılan sayı ───────────────────────────────────────────────────────
// Stok ekranı "1.000"i 1, "1.250,50"yi 0 okuyordu: bin gramlık giriş bir gram
// kaydediliyordu (2027-01-01). Türkçe yazımda nokta binlik, virgül ondalıktır;
// "12.5" gibi noktalı ondalık da yazılabildiği için üçer üçer gruplanmayan tek
// nokta ondalık sayılır. Okunamayan yazı 0 DEĞİL null'dır: ekran uyarır,
// yanlış sayıyı sessizce kaydetmez.

/** Hareket sütunu NUMERIC(12,2); bundan büyüğü yazım hatasıdır. */
export const AZAMI_MIKTAR = 9_999_999;

/** "1.000" → 1000 · "1.250,50" → 1250.5 · "0,5" → 0.5 · boş/bozuk → null */
export function miktarOku(text: string): number | null {
    const s = text.replace(/\s/g, '');
    let plain: string | null = null;
    if (/^\d+([.,]\d+)?$/.test(s) && !/^[1-9]\d{0,2}\.\d{3}$/.test(s)) plain = s.replace(',', '.');
    else if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(s)) plain = s.replace(/\./g, '').replace(',', '.');
    else if (/^[1-9]\d{0,2}(,\d{3})+\.\d+$/.test(s)) plain = s.replace(/,/g, '');
    if (plain === null) return null;
    const n = Math.round(Number(plain) * 100) / 100;
    return n <= AZAMI_MIKTAR ? n : null;
}

/** Kayıtlı sayıyı düzenleme kutusuna Türkçe yazar; `miktarOku` geri okur. */
export const miktarYaz = (n: number | undefined): string => (n ? String(n).replace('.', ',') : '');
