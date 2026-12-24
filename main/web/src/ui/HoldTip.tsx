// SPDX-License-Identifier: GPL-3.0-or-later
// Names of the icon buttons for touch: iPadOS shows no title tooltips, so holding a button with a
// finger or the Pencil shows its name. The button is then not triggered when the finger is lifted.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

const HOLD_MS = 400;
const SLOP = 10;

export function HoldTip() {
  const [tip, setTip] = useState<{ text: string; box: DOMRect } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let start: { id: number; x: number; y: number } | null = null;
    let shown = false;
    const end = () => { clearTimeout(timer); start = null; setTip(null); };
    const down = (e: PointerEvent) => {
      end();
      shown = false;
      if (e.pointerType === 'mouse') return;
      const button = (e.target as Element | null)?.closest?.<HTMLElement>('.topbar button[title], .toolbar button[title]');
      if (!button) return;
      start = { id: e.pointerId, x: e.clientX, y: e.clientY };
      timer = window.setTimeout(() => { shown = true; setTip({ text: button.title, box: button.getBoundingClientRect() }); }, HOLD_MS);
    };
    const move = (e: PointerEvent) => {
      if (start?.id === e.pointerId && Math.hypot(e.clientX - start.x, e.clientY - start.y) > SLOP) end();
    };
    const up = (e: PointerEvent) => { if (start?.id === e.pointerId) end(); };
    const click = (e: MouseEvent) => {
      if (!shown) return;
      shown = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const menu = (e: Event) => { if (start) e.preventDefault(); };
    window.addEventListener('contextmenu', menu, true);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('click', click, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('contextmenu', menu, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('click', click, true);
    };
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const mid = tip.box.left + tip.box.width / 2 - el.offsetWidth / 2;
    el.style.left = `${Math.max(8, Math.min(mid, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${tip.box.bottom + 8}px`;
  }, [tip]);

  return tip && <div className="hold-tip" ref={ref} aria-hidden="true">{tip.text}</div>;
}
