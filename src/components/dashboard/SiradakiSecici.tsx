import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { PICK_SPRING, PICK_STEP, rubberBand, settleTarget, stackPose } from '@/lib/siradakiSecici';

// ── Sıradaki kartının seçicisi ──────────────────────────────────────────────
// Telefondaki Gün kartının (G5 · mobile/src/components/SoloPicker.tsx) masaüstü
// karşılığı: sıradaki randevular kartın arkasında dizilir; sürükleyerek,
// tekerlekle, ↑ ↓ tuşlarıyla, kenardan görünen karta ya da oklara tıklayarak
// geçilir. "Geldi" hangi kart öndeyse ona işler. Tek randevuda seçici izi yok.

export interface SeciciKart { id: string; spoken: string; content: ReactNode; action: ReactNode }

export function SiradakiSecici({ items, index, onPick }: {
    items: SeciciKart[];
    index: number;
    onPick: (index: number) => void;
}) {
    const count = items.length;
    const box = useRef<HTMLDivElement>(null);
    const cards = useRef<(HTMLDivElement | null)[]>([]);
    const m = useRef({ pos: index, target: index, v: 0, raf: 0, moved: false, wheelAt: 0, wheelTimer: 0 });

    // Kartların yeri React'ten değil buradan yazılır: hareket her karede render istemez.
    const paint = useCallback(() => {
        const last = count - 1;
        const { pos } = m.current;
        const at = Math.max(0, Math.min(last, pos));
        const pull = (at - pos) * PICK_STEP * 0.6;
        const height = box.current?.offsetHeight || 118;
        const front = Math.round(at);
        cards.current.forEach((el, i) => {
            if (!el) return;
            const d = i - at;
            const p = stackPose(d, height);
            el.style.transform = `translateY(${Math.sign(d) * p.shift + pull}px) scale(${p.scale})`;
            el.style.opacity = String(p.opacity);
            el.style.visibility = p.opacity <= 0.001 ? 'hidden' : 'visible';
            el.style.zIndex = String(100 - Math.abs(i - front) * 10);
            el.style.setProperty('--ic', String(p.content));
        });
    }, [count]);

    const stop = useCallback(() => { cancelAnimationFrame(m.current.raf); m.current.raf = 0; }, []);

    const springTo = useCallback((target: number, velocity = 0) => {
        stop();
        const s = m.current;
        s.target = target;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { s.pos = target; paint(); return; }
        s.v = velocity;
        let prev = performance.now();
        const tick = (now: number) => {
            // Arka planda kalan sekme uzun kare getirir; yay patlamasın
            let dt = Math.min(0.064, (now - prev) / 1000);
            prev = now;
            while (dt > 0) {
                const h = Math.min(dt, 1 / 240);
                s.v += ((-PICK_SPRING.stiffness * (s.pos - target) - PICK_SPRING.damping * s.v) / PICK_SPRING.mass) * h;
                s.pos += s.v * h;
                dt -= h;
            }
            if (Math.abs(s.pos - target) < 0.002 && Math.abs(s.v) < 0.02) { s.pos = target; s.raf = 0; paint(); return; }
            paint();
            s.raf = requestAnimationFrame(tick);
        };
        s.raf = requestAnimationFrame(tick);
    }, [paint, stop]);

    const go = useCallback((target: number, velocity = 0) => {
        const t = Math.max(0, Math.min(count - 1, target));
        springTo(t, velocity);
        onPick(t);
    }, [count, onPick, springTo]);

    // Seçim dışarıda değişti (müşteri geldi, randevu eklendi): kart yerine anında geçer.
    useLayoutEffect(() => {
        if (m.current.target !== index) { stop(); m.current.target = index; m.current.pos = index; }
        paint();
    }, [index, items, paint, stop]);

    useEffect(() => {
        const state = m.current;
        return () => { cancelAnimationFrame(state.raf); window.clearTimeout(state.wheelTimer); };
    }, []);

    // Tekerlek: kartın üstünde seçiciyi, uçlarda yine sayfayı kaydırır.
    // React'in onWheel'i pasif olduğundan preventDefault için elle bağlanır.
    useEffect(() => {
        const el = box.current;
        if (!el || count < 2) return;
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
            const s = m.current;
            const now = performance.now();
            const atEnd = e.deltaY > 0 ? s.target >= count - 1 : s.target <= 0;
            const scrolling = now - s.wheelAt < 250;
            if (atEnd && !s.wheelTimer) {
                // Savrulan tekerleğin kuyruğu sayfayı fırlatmasın
                if (scrolling) { e.preventDefault(); s.wheelAt = now; }
                return;
            }
            e.preventDefault();
            s.wheelAt = now;
            stop();
            const px = Math.max(-PICK_STEP, Math.min(PICK_STEP, e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY));
            s.pos = Math.max(0, Math.min(count - 1, s.pos + px / PICK_STEP));
            paint();
            window.clearTimeout(s.wheelTimer);
            s.wheelTimer = window.setTimeout(() => { s.wheelTimer = 0; go(Math.round(s.pos)); }, 110);
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [count, go, paint, stop]);

    const drag = useRef<{ id: number; y: number; from: number; lastY: number; lastT: number; v: number } | null>(null);
    const endDrag = () => {
        const d = drag.current;
        drag.current = null;
        if (!d || !m.current.moved) return;
        // Tık gelmezse (kartın dışında bırakıldı) sonraki basış yutulmasın
        window.setTimeout(() => { m.current.moved = false; }, 0);
        const v = performance.now() - d.lastT > 80 ? 0 : d.v;
        go(settleTarget(m.current.pos, v, count), v);
    };

    if (count === 0) return null;
    const many = count > 1;

    return (
        <div className="gz-pick" ref={box}
            role="group" aria-label={many ? 'Sıradaki randevular, ok tuşlarıyla değişir' : 'Sıradaki'}
            tabIndex={many ? 0 : undefined}
            onKeyDown={many ? (e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                e.preventDefault();
                go(m.current.target + (e.key === 'ArrowDown' ? 1 : -1));
            } : undefined}
            onPointerDown={many ? (e) => {
                if (e.button !== 0) return;
                m.current.moved = false;
                drag.current = { id: e.pointerId, y: e.clientY, from: m.current.pos, lastY: e.clientY, lastT: performance.now(), v: 0 };
            } : undefined}
            onPointerMove={many ? (e) => {
                const d = drag.current;
                if (!d || d.id !== e.pointerId) return;
                if (!m.current.moved) {
                    if (Math.abs(e.clientY - d.y) <= 5) return;
                    m.current.moved = true;
                    stop();
                    e.currentTarget.setPointerCapture(e.pointerId);
                }
                const now = performance.now();
                if (now > d.lastT) d.v = -((e.clientY - d.lastY) / PICK_STEP) / ((now - d.lastT) / 1000);
                d.lastY = e.clientY; d.lastT = now;
                m.current.pos = rubberBand(d.from - (e.clientY - d.y) / PICK_STEP, count);
                paint();
            } : undefined}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            // Sürükleme "Geldi"nin üstünde bittiyse düğmeye basılmış sayılmaz
            onClickCapture={(e) => { if (m.current.moved) { e.preventDefault(); e.stopPropagation(); m.current.moved = false; } }}
        >
            {items.map((item, i) => (
                <div key={item.id} className="gz-pick-card" ref={(el) => { cards.current[i] = el; }}
                    onClick={i === index ? undefined : () => go(i)}>
                    {/* Arkadaki kartın içi basılamaz; tıklamak onu yalnız öne getirir */}
                    <aside className="gz-next" inert={i !== index}>
                        {item.content}
                        {many && (
                            <div className="gz-pick-step">
                                <button type="button" aria-label="Önceki randevu" disabled={i === 0} onClick={() => go(i - 1)}><ChevronUp /></button>
                                <button type="button" aria-label="Sonraki randevu" disabled={i === count - 1} onClick={() => go(i + 1)}><ChevronDown /></button>
                            </div>
                        )}
                        {item.action}
                    </aside>
                </div>
            ))}
            {many && <span className="sr-only" aria-live="polite">{items[index]?.spoken}</span>}
        </div>
    );
}
