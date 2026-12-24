// SPDX-License-Identifier: GPL-3.0-or-later
// Arranger board: all open diagrams as cards on a free surface, with group frames and dependency
// arrows. One pointer code for mouse, pen and touch: tap selects, drag moves the selection, long
// press or right click opens the card menu.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  arrowHead, boundsOf, cardSize, dependencies, groupFrames, groupReport, INCLUDE_DASH, intersects, routeEdges, routePath,
  signatureConflicts, signatureText, type BoardCard, type Rect, type Route,
} from '../core/arrange';
import type { createLayoutEngine } from '../core/layout';
import type { Diagram, DiagramType } from '../core/model';
import { sceneToSvg } from '../core/render/svg';
import { useTranslator } from '../i18n';
import { useStore } from '../store/diagramStore';
import { usePrefs } from '../store/prefsStore';
import { actions } from './actions';
import { boardActions } from './boardActions';
import { useFitPopup } from './Dialogs';
import { bare } from './ToolDialogs';

const LONG_PRESS_MS = 480;
const DOUBLE_TAP_MS = 350;
/** A finger trembles more than a mouse. */
const THRESHOLD = { mouse: 4, pen: 6, touch: 9 } as Record<string, number>;
const EDGE = 36;

interface Gesture {
  pointer: number;
  /** what the pointer went down on: a card, the label of a group or the empty board */
  card?: string;
  group?: string;
  x: number; y: number;
  scrollX: number; scrollY: number;
  lastX: number; lastY: number;
  add: boolean;
  band: boolean;
  /** selection before a rectangle was drawn */
  base: string[];
  moving: BoardCard[] | null;
  active: boolean;
  timer: number | null;
  frame: number | null;
}

interface CardProps {
  id: string; x: number; y: number; w: number; h: number; svg: string; title: string; type: DiagramType;
  active: boolean; selected: boolean; pinned: boolean; dirty: boolean; dragged: boolean; warning: string;
  labels: { edit: string; more: string; pinned: string; unsaved: string };
}

/** Memoised: while cards are dragged only these are drawn again. */
const Card = memo(function Card(c: CardProps) {
  return (
    <div data-card={c.id} tabIndex={0} role="group" aria-label={c.title}
      className={'arr-card' + (c.active ? ' active' : '') + (c.selected ? ' selected' : '') + (c.pinned ? ' pinned' : '') + (c.dragged ? ' dragged' : '')}
      style={{ transform: `translate(${c.x}px, ${c.y}px)`, width: c.w, height: c.h }}>
      <div className="arr-card-head">
        <span className={'arr-icon ' + c.type} aria-hidden="true" />
        <span className="arr-card-title" title={c.title}>{c.title}{c.dirty && <span aria-label={c.labels.unsaved}> •</span>}</span>
        {c.warning && (
          <button type="button" className="icon-btn warn" data-act="warn" title={c.warning} aria-label={c.warning}><WarnIcon /></button>
        )}
        {c.pinned && (
          <button type="button" className="icon-btn" data-act="pin" title={c.labels.pinned} aria-label={c.labels.pinned}>
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 1.5h4l-.5 4 2.2 2.2H3.3l2.2-2.2zM7 7.7v5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" /></svg>
          </button>
        )}
        <button type="button" className="icon-btn" data-act="edit" title={c.labels.edit} aria-label={`${c.labels.edit}: ${c.title}`}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 12l1-3 6.5-6.5 2 2L5 11z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>
        </button>
        <button type="button" className="icon-btn" data-act="more" title={c.labels.more} aria-label={`${c.labels.more}: ${c.title}`} aria-haspopup="menu">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><g fill="currentColor"><circle cx="2.5" cy="7" r="1.3" /><circle cx="7" cy="7" r="1.3" /><circle cx="11.5" cy="7" r="1.3" /></g></svg>
        </button>
      </div>
      <div className="arr-card-body" dangerouslySetInnerHTML={{ __html: c.svg }} />
    </div>
  );
});

export function WarnIcon() {
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5l6 11H1zM7 5.5v3.4M7 10.6v.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

/** Arrows of one layer. The wide line below in board colour keeps crossing arrows apart. */
function Arrows({ routes, className, w, h }: { routes: Route[]; className: string; w: number; h: number }) {
  if (routes.length === 0) return null;
  return (
    <svg className={'arr-arrows ' + className} width={w} height={h} aria-hidden="true">
      {routes.map((r) => {
        const d = routePath(r.points, r.kind);
        return (
          <g key={`${r.kind}|${r.from}|${r.to}`} className={r.kind}>
            <path className="halo" d={d} />
            <path d={d} strokeDasharray={r.kind === 'include' ? INCLUDE_DASH : undefined} />
            <path className="head" d={arrowHead(r.points, r.kind)} />
          </g>
        );
      })}
    </svg>
  );
}

interface CardMenu { x: number; y: number; id: string }

function BoardMenu({ menu, close }: { menu: CardMenu; close: () => void }) {
  const s = useStore();
  const t = useTranslator(usePrefs((p) => p.lang));
  const popup = useFitPopup(menu);
  // lifting the finger of the long press may click the entry that just opened below it
  const armed = useRef(false);
  const doc = s.allDocs().find((d) => d.id === menu.id);
  useEffect(() => {
    popup.ref.current?.querySelector('button')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [menu]);
  if (!doc) return null;
  const several = s.boardSel.length > 1 && s.boardSel.includes(doc.id);
  const item = (label: string, fn: () => void, checked?: boolean) => (
    <button type="button" role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={checked} className="menu-item" onClick={() => { close(); fn(); }}>
      <span className="mi-check" aria-hidden="true">{checked ? '✓' : ''}</span><span className="mi-label">{label}</span>
    </button>
  );
  return (
    <div className="ctx-backdrop" onPointerDown={close} onContextMenu={(e) => { e.preventDefault(); close(); }} onWheel={close}>
      <div className="ctx-menu menu-list" role="menu" ref={popup.ref} style={popup.style}
        onPointerDown={(e) => { armed.current = true; e.stopPropagation(); }} onClickCapture={(e) => { if (!armed.current && e.detail > 0) e.stopPropagation(); }} onWheel={(e) => e.stopPropagation()}>
        {item(bare(t('edit')), () => boardActions.edit(doc.id))}
        {item(t('pin'), () => (several ? s.boardSel : [doc.id]).forEach((id) => { if (!!s.allDocs().find((d) => d.id === id)?.pinned === !!doc.pinned) s.togglePinDoc(id); }), !!doc.pinned)}
        {item(t('groupAssign'), () => actions.moveToGroup(doc.id))}
        {several && item(t('groupSelection'), boardActions.groupSelection)}
        {item(t('duplicate'), () => s.duplicateDoc(doc.id))}
        <hr />
        {item(t('closeDiagram'), () => actions.closeDiagram(doc.id))}
      </div>
    </div>
  );
}

const byId = (a: { id: string }, b: { id: string }) => a.id.length - b.id.length || (a.id < b.id ? -1 : 1);
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function ArrangerBoard({ engine, dark }: { engine: ReturnType<typeof createLayoutEngine>; dark: boolean }) {
  const s = useStore();
  const p = usePrefs();
  const t = useTranslator(p.lang);
  const canvasRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ id: string; time: number } | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [drag, setDrag] = useState<{ ids: string[]; dx: number; dy: number } | null>(null);
  const [band, setBand] = useState<Rect | null>(null);
  const [menu, setMenu] = useState<CardMenu | null>(null);

  // a fixed order in the page: switching the active diagram must not move the element under the finger
  const docs = useMemo(() => s.allDocs().sort(byId),
    [s.diagram, s.savedDiagram, s.docs, s.activeId, s.activeX, s.activeY, s.activePinned, s.past]);
  const pictures = useMemo(() => new WeakMap<Diagram, { svg: string; w: number; h: number }>(), [engine, dark]);
  const picture = (d: Diagram) => {
    let c = pictures.get(d);
    if (!c) {
      const scene = engine.layout(d);
      const { scale, w, h } = cardSize(scene);
      c = { svg: sceneToSvg(scene, { scale, theme: dark ? 'dark' : 'light' }), w, h };
      pictures.set(d, c);
    }
    return c;
  };
  const cards = useMemo(() => docs.map((d): BoardCard => {
    const { w, h } = picture(d.diagram);
    return { id: d.id, x: d.x ?? 32, y: d.y ?? 32, w, h };
  }), [docs, pictures]);
  const refs = useMemo(() => docs.map((d) => ({ id: d.id, diagram: d.diagram, groups: s.groups[d.id] })), [docs, s.groups]);
  const edges = useMemo(() => dependencies(refs).edges, [refs]);
  const routes = useMemo(() => (p.boardArrows ? routeEdges(cards, edges) : []), [cards, edges, p.boardArrows]);
  const warnings = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of signatureConflicts(refs)) for (const id of c.ids) m.set(id, c.signature);
    return m;
  }, [refs]);
  const troubled = useMemo(() => new Set(Object.keys(s.groupStyles).filter((g) => {
    const r = groupReport(g, refs);
    return r.missing.length > 0 || r.conflicts.length > 0;
  })), [refs, s.groupStyles]);

  // positions while dragging: moved cards, their arrows and the frames follow at once
  const moved = drag ? cards.map((c) => (drag.ids.includes(c.id) ? { ...c, x: c.x + drag.dx, y: c.y + drag.dy } : c)) : cards;
  const touches = (r: Route) => !!drag && (drag.ids.includes(r.from) || drag.ids.includes(r.to));
  const shown = drag && p.boardArrows ? [...routes.filter((r) => !touches(r)), ...routeEdges(moved, edges.filter((e) => drag.ids.includes(e.from) || drag.ids.includes(e.to)))] : routes;
  const frames = groupFrames(moved, s.groups, s.groupStyles);
  const extent = boundsOf([...moved, ...frames]) ?? { x: 0, y: 0, w: 0, h: 0 };
  const width = Math.ceil(extent.x + extent.w + 160), height = Math.ceil(extent.y + extent.h + 160);
  const lit = shown.filter((r) => s.boardSel.includes(r.from) || s.boardSel.includes(r.to));
  const plain = shown.filter((r) => !lit.includes(r));

  // ---------------------------------------------------------------- pointer handling
  const stop = () => {
    const g = gesture.current;
    if (!g) return;
    if (g.timer !== null) clearTimeout(g.timer);
    if (g.frame !== null) cancelAnimationFrame(g.frame);
    gesture.current = null;
    setDrag(null);
    setBand(null);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && gesture.current?.active) { e.stopPropagation(); stop(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); stop(); };
  }, []);

  const membersOf = (group: string) => cards.filter((c) => s.groups[c.id]?.includes(group)).map((c) => c.id);
  const isPinned = (id: string) => !!docs.find((d) => d.id === id)?.pinned;
  const openMenu = (id: string, x: number, y: number) => {
    if (!useStore.getState().boardSel.includes(id)) s.setBoardSel([id]);
    setMenu({ id, x, y });
  };

  /** Offset of the pointer on the board since the start, including what the board scrolled meanwhile. */
  const offset = (g: Gesture) => {
    const c = canvasRef.current!;
    let dx = g.lastX - g.x + c.scrollLeft - g.scrollX, dy = g.lastY - g.y + c.scrollTop - g.scrollY;
    if (g.moving?.length) {
      // the whole selection stops at the edge of the board and keeps its arrangement
      dx = Math.max(dx, 8 - Math.min(...g.moving.map((m) => m.x)));
      dy = Math.max(dy, 8 - Math.min(...g.moving.map((m) => m.y)));
    }
    return { dx: Math.round(dx), dy: Math.round(dy) };
  };
  const bandRect = (g: Gesture): Rect => {
    const box = canvasRef.current!.getBoundingClientRect();
    const x0 = g.x - box.left + g.scrollX, y0 = g.y - box.top + g.scrollY;
    const { dx, dy } = offset(g);
    return { x: Math.min(x0, x0 + dx), y: Math.min(y0, y0 + dy), w: Math.abs(dx), h: Math.abs(dy) };
  };

  const onFrame = () => {
    const g = gesture.current;
    const c = canvasRef.current;
    if (!g?.active || !c) return;
    g.frame = null;
    // near the edge the board scrolls along
    const box = c.getBoundingClientRect();
    const pull = (pos: number, lo: number, hi: number) => (pos < lo + EDGE ? pos - lo - EDGE : pos > hi - EDGE ? pos - hi + EDGE : 0) / 3;
    const [sl, st] = [c.scrollLeft, c.scrollTop];
    c.scrollLeft += pull(g.lastX, box.left, box.right);
    c.scrollTop += pull(g.lastY, box.top, box.bottom);
    if (g.band) {
      const rect = bandRect(g);
      setBand(rect);
      const hit = cards.filter((k) => intersects(k, rect)).map((k) => k.id);
      const next = [...new Set([...g.base, ...hit])];
      if (!sameIds(next, useStore.getState().boardSel)) s.setBoardSel(next);
    } else if (g.moving) {
      const { dx, dy } = offset(g);
      const ids = g.moving.map((m) => m.id);
      setDrag((old) => (old && old.dx === dx && old.dy === dy ? old : { ids, dx, dy }));
    }
    if (c.scrollLeft !== sl || c.scrollTop !== st) schedule();
  };
  const frameFn = useRef(onFrame);
  frameFn.current = onFrame;
  const schedule = () => { const g = gesture.current; if (g && g.frame === null) g.frame = requestAnimationFrame(() => frameFn.current()); };

  const onPointerDown = (e: React.PointerEvent) => {
    stop(); // a second finger ends the gesture without a change, a new first one replaces a stale gesture
    if (!e.isPrimary) return;
    const el = e.target as HTMLElement;
    if ((e.pointerType === 'mouse' && e.button !== 0) || el.closest('[data-act]')) return;
    const c = canvasRef.current!;
    // a press on the scroll bars is not one on the board
    const box = c.getBoundingClientRect();
    if (e.clientX - box.left > c.clientWidth || e.clientY - box.top > c.clientHeight) return;
    const card = el.closest<HTMLElement>('[data-card]')?.dataset.card;
    const group = el.closest<HTMLElement>('[data-group]')?.dataset.group;
    const add = selectMode || e.ctrlKey || e.metaKey || e.shiftKey;
    const g: Gesture = {
      pointer: e.pointerId, card, group, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY,
      scrollX: c.scrollLeft, scrollY: c.scrollTop, add, band: !card && !group && (e.pointerType !== 'touch' || selectMode),
      base: add ? s.boardSel : [], moving: null, active: false, timer: null, frame: null,
    };
    if (e.pointerType !== 'mouse' && (card || group)) {
      g.timer = window.setTimeout(() => {
        if (gesture.current !== g || g.active) return;
        stop();
        if (card) openMenu(card, g.lastX, g.lastY); else if (group) s.openGroupDialog({ mode: 'info', group });
      }, LONG_PRESS_MS);
    }
    gesture.current = g;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    g.lastX = e.clientX;
    g.lastY = e.clientY;
    if (!g.active) {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < (THRESHOLD[e.pointerType] ?? 6)) return;
      if (g.timer !== null) { clearTimeout(g.timer); g.timer = null; }
      if (g.card || g.group) {
        let ids = g.group ? membersOf(g.group) : s.boardSel.includes(g.card!) ? s.boardSel : g.add ? [...s.boardSel, g.card!] : [g.card!];
        if (!sameIds(ids, s.boardSel)) s.setBoardSel(ids);
        ids = ids.filter((id) => !isPinned(id));
        g.moving = cards.filter((k) => ids.includes(k.id));
      } else if (!g.band) return;
      g.active = true;
      // the board keeps the pointer: moving fast or over other cards does not lose the drag
      try { canvasRef.current!.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    }
    schedule();
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    if (g.active) {
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      const { dx, dy } = offset(g);
      if (g.moving && (dx || dy)) s.moveDocCards(Object.fromEntries(g.moving.map((m) => [m.id, { x: m.x + dx, y: m.y + dy }])));
      stop();
      return;
    }
    stop();
    const sel = s.boardSel;
    if (g.group) {
      const ids = membersOf(g.group);
      s.setBoardSel(!g.add ? ids : ids.every((id) => sel.includes(id)) ? sel.filter((id) => !ids.includes(id)) : [...new Set([...sel, ...ids])]);
    } else if (g.card) {
      const now = performance.now();
      const double = !g.add && lastTap.current?.id === g.card && now - lastTap.current.time < DOUBLE_TAP_MS;
      lastTap.current = { id: g.card, time: now };
      if (double) { boardActions.edit(g.card); return; }
      if (g.add) { s.setBoardSel(sel.includes(g.card) ? sel.filter((id) => id !== g.card) : [...sel, g.card]); return; }
      s.setBoardSel([g.card]);
      s.switchDoc(g.card);
    } else if (!g.add) s.setBoardSel([]);
  };

  const onClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    const act = el.closest<HTMLElement>('[data-act]')?.dataset.act;
    const id = el.closest<HTMLElement>('[data-card]')?.dataset.card;
    const group = el.closest<HTMLElement>('[data-group]')?.dataset.group;
    if (act === 'info' && group) s.openGroupDialog({ mode: 'info', group });
    else if (!act && group && e.detail === 0) s.setBoardSel(membersOf(group)); // Enter on the label
    if (!act || !id) return;
    if (act === 'edit') boardActions.edit(id);
    else if (act === 'pin') s.togglePinDoc(id);
    else if (act === 'warn') s.notify(`${t('sigConflict')}: ${warnings.get(id)}`, 'error');
    else if (act === 'more') { const r = el.closest('[data-act]')!.getBoundingClientRect(); openMenu(id, r.left, r.bottom + 2); }
  };

  const labels = useMemo(() => ({ edit: bare(t('edit')), more: bare(t('moreActions')), pinned: t('pinned'), unsaved: t('unsaved') }), [p.lang, t]);
  const tool = (label: string, fn: () => void, opts: { on?: boolean; disabled?: boolean; primary?: boolean } = {}) => (
    <button type="button" className={'btn small' + (opts.on ? ' on' : '') + (opts.primary ? ' primary' : '')} aria-pressed={opts.on} disabled={opts.disabled} onClick={fn}>{label}</button>
  );

  return (
    <div className="arranger-board-wrap">
      <div className="arranger-board-toolbar" role="toolbar" aria-label={t('arrangerBoard')}>
        <strong>{t('arrangerBoard')} ({s.boardSel.length > 0 ? `${s.boardSel.length}/` : ''}{docs.length})</strong>
        {tool(`+ ${t('newDiagram')}`, actions.newDiagram)}
        {tool(bare(t('open')), () => void actions.open())}
        {tool(t('boardSelect'), () => setSelectMode(!selectMode), { on: selectMode })}
        {tool(bare(t('groupSelection')), boardActions.groupSelection, { disabled: s.boardSel.length === 0 })}
        {tool(t('autoLayout'), boardActions.autoLayout)}
        {tool(t('boardArrows'), () => p.toggle('boardArrows'), { on: p.boardArrows })}
        <span className="arr-tool-sep" aria-hidden="true" />
        {tool('PNG', () => void boardActions.exportBoard('png'))}
        {tool('SVG', () => void boardActions.exportBoard('svg'))}
        {tool(bare(t('print')), boardActions.print)}
        {tool('.arrz', actions.exportArrz)}
        {tool('.arr', actions.exportArr)}
        {tool(t('backToEditor'), () => s.setViewMode('editor'), { primary: true })}
      </div>
      <div className={'arranger-board-canvas' + (selectMode ? ' selecting' : '') + (drag ? ' dragging' : '')} ref={canvasRef}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={stop} onClick={onClick}
        onContextMenu={(e) => {
          e.preventDefault();
          const el = e.target as HTMLElement;
          const id = el.closest<HTMLElement>('[data-card]')?.dataset.card;
          const group = el.closest<HTMLElement>('[data-group]')?.dataset.group;
          stop();
          if (id) openMenu(id, e.clientX, e.clientY); else if (group) s.openGroupDialog({ mode: 'info', group });
        }}
        onKeyDown={(e) => {
          const id = (e.target as HTMLElement).dataset.card;
          if (!id || (e.key !== ' ' && e.key !== 'Enter')) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Enter') boardActions.edit(id);
          else s.setBoardSel(s.boardSel.includes(id) ? s.boardSel.filter((x) => x !== id) : [...s.boardSel, id]);
        }}>
        <div className="arr-extent" style={{ width, height }} />
        {frames.map((f) => (
          <div key={f.name} className="arr-group-frame" style={{ transform: `translate(${f.x}px, ${f.y}px)`, width: f.w, height: f.h, ['--g' as string]: f.color }} aria-hidden="true" />
        ))}
        <Arrows routes={plain} className={lit.length > 0 ? 'faded' : ''} w={width} h={height} />
        {docs.map((d) => {
          const c = moved.find((k) => k.id === d.id)!;
          return (
            <Card key={d.id} id={d.id} x={c.x} y={c.y} w={c.w} h={c.h} svg={picture(d.diagram).svg} title={signatureText(d.diagram)}
              type={d.diagram.diagramType} active={d.active} selected={s.boardSel.includes(d.id)} pinned={!!d.pinned} dirty={d.dirty}
              dragged={!!drag?.ids.includes(d.id)} warning={warnings.has(d.id) ? `${t('sigConflict')}: ${warnings.get(d.id)}` : ''} labels={labels} />
          );
        })}
        <Arrows routes={lit} className="lit" w={width} h={height} />
        {frames.map((f) => (
          <div key={f.name} className="arr-group-label" data-group={f.name} style={{ transform: `translate(${f.label.x}px, ${f.label.y}px)`, width: f.label.w, height: f.label.h, ['--g' as string]: f.color }}>
            <button type="button" className="name" title={f.name}>{f.name}</button>
            <button type="button" className="info" data-act="info" title={bare(t('groupInfo'))} aria-label={`${bare(t('groupInfo'))}: ${f.name}`}>
              {troubled.has(f.name) ? <WarnIcon />
                : <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M7 6.4v3.4M7 4.1v.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>}
            </button>
          </div>
        ))}
        {band && <div className="arr-band" style={{ left: band.x, top: band.y, width: band.w, height: band.h }} />}
      </div>
      {menu && <BoardMenu menu={menu} close={() => setMenu(null)} />}
    </div>
  );
}
