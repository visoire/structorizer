// SPDX-License-Identifier: GPL-3.0-or-later
// Window of the controller "Karel the Robot": shows the running world, or edits the start world.
import { useRef, useState } from 'react';
import { DEFAULT_KAREL_WORLD, formatKarelWorld, KAREL_ROUTINES, parseKarelWorld } from '../core/exec/karel';
import { useTranslator } from '../i18n';
import { useExecStore } from '../store/execStore';
import { usePrefs } from '../store/prefsStore';

const CELL = 30;
const KAREL_ANGLE = [90, 0, 270, 180]; // east, north, west, south; the arrow points up

export function KarelPanel() {
  const ex = useExecStore();
  const p = usePrefs();
  const t = useTranslator(p.lang);
  const [pos, setPos] = useState({ x: 24, y: Math.max(70, window.innerHeight - 430) });
  const [text, setText] = useState<string | null>(null);
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  if (!ex.karelOpen) return null;

  const running = ex.status !== 'idle' && ex.execState.karel.used;
  const world = running ? ex.execState.karel : parseKarelWorld(text ?? p.karelWorld);
  const W = world.cols * CELL;
  const H = world.rows * CELL;
  const top = (y: number) => (world.rows - y) * CELL;

  /** Tap a cell of the start world: free, wall, one beeper, free again. */
  const cycle = (x: number, y: number) => {
    if (running || (x === world.x && y === world.y)) return;
    const next = { ...world, walls: new Set(world.walls), beepers: new Map(world.beepers) };
    const key = `${x},${y}`;
    if (next.walls.delete(key)) next.beepers.set(key, 1);
    else if (!next.beepers.delete(key)) next.walls.add(key);
    const s = formatKarelWorld(next);
    if (text !== null) setText(s); else p.set({ karelWorld: s });
  };

  return (
    <div className="turtle-float karel" role="dialog" aria-label={t('karel')} style={{ left: pos.x, top: pos.y, width: 340 }}>
      <div className="turtle-head"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          e.preventDefault();
          drag.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y };
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          setPos({
            x: Math.max(8, Math.min(window.innerWidth - 160, d.ox + e.clientX - d.sx)),
            y: Math.max(8, Math.min(window.innerHeight - 100, d.oy + e.clientY - d.sy)),
          });
        }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <strong>{t('karel')}</strong>
        <span className="turtle-telemetry">({world.x}, {world.y}) · {Number.isFinite(world.bag) ? world.bag : '∞'} ◆</span>
        <div className="turtle-tools">
          <button type="button" className={'btn small' + (text !== null ? ' on' : '')} aria-pressed={text !== null} disabled={running}
            onClick={() => setText(text === null ? p.karelWorld : null)}>{t('karelEdit')}</button>
          <button type="button" className="icon-btn close" aria-label={t('close')} onClick={() => ex.setKarelOpen(false)}>
            <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>
      </div>
      <div className="karel-world">
        <svg viewBox={`-1 -1 ${W + 2} ${H + 2}`} role="img" aria-label={t('karel')}>
          {Array.from({ length: world.cols * world.rows }, (_, i) => {
            const x = (i % world.cols) + 1;
            const y = world.rows - Math.floor(i / world.cols);
            const n = world.beepers.get(`${x},${y}`);
            return (
              <g key={i} onClick={() => cycle(x, y)}>
                <rect x={(x - 1) * CELL} y={top(y)} width={CELL} height={CELL} className={world.walls.has(`${x},${y}`) ? 'k-wall' : 'k-cell'} />
                {n && <>
                  <circle cx={(x - 0.5) * CELL} cy={top(y) + CELL / 2} r={9} className="k-beeper" />
                  <text x={(x - 0.5) * CELL} y={top(y) + CELL / 2 + 4} textAnchor="middle" fontSize="11">{n}</text>
                </>}
              </g>
            );
          })}
          <polygon points="0,-11 8,9 0,4 -8,9" className="k-robot"
            transform={`translate(${(world.x - 0.5) * CELL}, ${top(world.y) + CELL / 2}) rotate(${KAREL_ANGLE[world.dir]})`} />
        </svg>
      </div>
      {text !== null && !running && (
        <div className="karel-edit">
          <textarea value={text} rows={7} spellCheck={false} aria-label={t('karelEdit')} onChange={(e) => setText(e.target.value)} />
          <p className="hint small">{t('karelHint')}</p>
          <div className="row-actions">
            <button type="button" className="btn small" onClick={() => setText(DEFAULT_KAREL_WORLD)}>{t('coverageReset')}</button>
            <button type="button" className="btn small primary" onClick={() => { p.set({ karelWorld: formatKarelWorld(parseKarelWorld(text)) }); setText(null); }}>{t('apply')}</button>
          </div>
        </div>
      )}
      <p className="hint small karel-cmds"><code>{Object.keys(KAREL_ROUTINES).map((n) => `${n}()`).join(' ')}</code></p>
    </div>
  );
}
