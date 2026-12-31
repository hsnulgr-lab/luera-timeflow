// ── Operasyon kontrolünün çizim araçları: yazı ölçüsü, yay, yer ─────────────
// OperasyonCizelgesi.tsx (ekipli) bunların kendi kopyasını taşıyor: tek kişilik
// yazılırken ekipli panele dokunulmadı (kullanıcı kararı, 2026-12-31). Çizelge
// bir sonraki değişiminde buraya bağlanmalı.

export interface Rect { x: number; y: number; w: number; h: number }

// Kartta hiçbir yazı kesilmesin diye genişlik önceden bilinir
const FONT = "'Hanken Grotesk', system-ui, sans-serif";
const widths = new Map<string, number>();
let pen: CanvasRenderingContext2D | null = null;
export const ruler = (px: number, weight: number) => (text: string): number => {
    const key = `${weight} ${px} ${text}`;
    let w = widths.get(key);
    if (w === undefined) {
        pen ??= document.createElement('canvas').getContext('2d');
        if (!pen) return text.length * px * 0.55;
        pen.font = `${weight} ${px}px ${FONT}`;
        w = pen.measureText(text).width + 1.5;
        if (widths.size > 4000) widths.clear();
        widths.set(key, w);
    }
    return w;
};
/** Yazı tipi inmeden alınan ölçüler yanlıştır; inince unutulur. */
export const forgetWidths = () => widths.clear();

export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Yay eğrisi CSS'teki değişkenden okunur; eski tarayıcı linear() bilmiyorsa sade biter. */
export function spring(el: Element, frames: Keyframe[], duration: number, curve: '--ys' | '--yh' = '--yh'): Animation | null {
    if (calm() || !el.animate) return null;
    const easing = getComputedStyle(el).getPropertyValue(curve).trim() || 'ease-out';
    try {
        return el.animate(frames, { duration, easing, fill: 'backwards' });
    } catch {
        return el.animate(frames, { duration, easing: 'ease-out', fill: 'backwards' });
    }
}

export const place = (b: { x: number; y: number }) => `translate(${b.x.toFixed(1)}px, ${b.y.toFixed(1)}px)`;
export const fmtTL = (n: number) => `₺${Math.round(n).toLocaleString('tr-TR')}`;
