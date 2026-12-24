// @vitest-environment jsdom
// SPDX-License-Identifier: GPL-3.0-or-later
// Arranger board: groups, dependencies, ambiguous signatures, frames, arrow routes and board picture.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  arrangeBlocks, arrowHead, boardToSvg, cardSize, congruentGroups, dependencies, GROUP_COLORS, groupFrames, groupReport, intersects,
  LABEL_ROOM, routeEdges, routePath, signatureConflicts, signatureText, type BoardCard, type DocRef, type Rect, type Route,
} from '../src/core/arrange';
import { createLayoutEngine, fakeMeasure } from '../src/core/layout';
import { createDiagram, createElement, insertAt, updateElement, type Diagram, type DiagramType, type Element } from '../src/core/model';
import { sceneToSvg } from '../src/core/render/svg';
import { useStore } from '../src/store/diagramStore';
import { actions } from '../src/ui/actions';
import { loadSession, saveSession } from '../src/ui/exporters';

const make = (type: DiagramType, head: string, calls: string[] = [], includes: string[] = []): Diagram =>
  ({ ...createDiagram(type), text: [head], includeList: includes, children: calls.map((c) => createElement('call', [c])) });
const ref = (id: string, diagram: Diagram, ...groups: string[]): DocRef => ({ id, diagram, groups });
const st = () => useStore.getState();

describe('dependencies', () => {
  const main = make('program', 'main', ['x <- f(1)', 'g()', 'f(2)'], ['Consts']);
  const f = make('sub', 'f(a; b = 2)', ['f(1)']);
  const consts = make('includable', 'Consts');

  it('finds callers, includes and missing diagrams, each pair once', () => {
    const r = dependencies([ref('m', main), ref('f', f), ref('c', consts)]);
    expect(r.edges).toEqual([{ from: 'm', to: 'c', kind: 'include' }, { from: 'm', to: 'f', kind: 'call' }]);
    expect(r.missing).toEqual([{ signature: 'g(0)', kind: 'call', from: ['m'] }]);
  });

  it('looks into nested elements and skips disabled ones and controller routines', () => {
    const loop = createElement('while', ['true']) as Extract<Element, { kind: 'while' }>;
    let d = insertAt(createDiagram(), { seq: { owner: 'root' }, index: 0 }, { ...loop, body: [createElement('call', ['f(1)']), createElement('call', ['h()']), createElement('call', ['fd(10)'])] });
    expect(dependencies([ref('m', d), ref('f', f)])).toMatchObject({ edges: [{ from: 'm', to: 'f' }], missing: [{ signature: 'h(0)' }] });
    d = updateElement(d, loop.id, { disabled: true });
    expect(dependencies([ref('m', d), ref('f', f)])).toEqual({ edges: [], missing: [] });
  });

  it('prefers a diagram of the same group when several match', () => {
    const docs = [ref('m', main, 'A'), ref('f1', f, 'B'), ref('f2', f, 'A', 'B')];
    expect(dependencies(docs).edges.map((e) => e.to)).toEqual(['f2']);
    expect(dependencies(docs.map((d) => ({ ...d, groups: [] }))).edges.map((e) => e.to)).toEqual(['f1', 'f2']);
  });

  it('reports what a group needs, also indirectly', () => {
    const g = make('sub', 'g()', ['k(1, 2)']);
    const docs = [ref('m', main, 'A'), ref('f', f, 'A', 'B'), ref('g', g), ref('c', consts)];
    expect(groupReport('A', docs)).toMatchObject({ members: ['m', 'f'], outside: ['c', 'g'], missing: [{ signature: 'k(2)', from: ['g'] }], conflicts: [] });
    expect(groupReport('B', docs)).toMatchObject({ members: ['f'], outside: [], missing: [] });
  });
});

describe('ambiguous signatures', () => {
  it('compares name and argument counts, includables by name, programs not at all', () => {
    const docs = [
      ref('1', make('sub', 'f(a)')), ref('2', make('sub', 'f(a, b)')), ref('3', make('sub', 'f(x; y = 1)')), ref('4', make('sub', 'g()')),
      ref('5', make('includable', 'f')), ref('6', make('includable', 'f')), ref('7', make('program', 'f')), ref('8', make('program', 'f')),
    ];
    const hits = signatureConflicts(docs).map((c) => c.ids.sort());
    expect(hits).toEqual([['1', '2', '3'], ['5', '6']]);
    expect(signatureConflicts([docs[0], docs[1]])).toEqual([]);
    expect(docs.slice(0, 5).map((d) => signatureText(d.diagram))).toEqual(['f(1)', 'f(2)', 'f(1-2)', 'g(0)', 'f']);
  });

  it('finds groups with exactly the selected diagrams', () => {
    const groups = { a: ['X', 'Y'], b: ['X'], c: ['Y'] };
    expect(congruentGroups(['a', 'b'], groups)).toEqual(['X']);
    expect(congruentGroups(['a'], groups)).toEqual([]);
  });
});

describe('board geometry', () => {
  const card = (id: string, x: number, y: number, w = 200, h = 120): BoardCard => ({ id, x, y, w, h });
  const inside = (a: Rect, b: Rect) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;

  it('frames contain their cards, nested and congruent frames and their labels differ', () => {
    const cards = [card('a', 40, 80), card('b', 300, 80), card('c', 600, 80)];
    const groups = { a: ['Outer', 'Inner', 'Twin'], b: ['Outer', 'Inner', 'Twin'], c: ['Outer'] };
    const styles = { Outer: { color: '#111111' }, Inner: { color: '#222222' }, Twin: { color: '#333333' } };
    const frames = groupFrames(cards, groups, styles);
    const [outer, inner, twin] = ['Outer', 'Inner', 'Twin'].map((n) => frames.find((f) => f.name === n)!);
    expect(inside(outer, cards[2])).toBe(true);
    expect(inside(outer, inner) && inside(outer, twin)).toBe(true);
    expect([inner.x, inner.y, inner.w]).not.toEqual([twin.x, twin.y, twin.w]);
    for (const a of frames) for (const b of frames) if (a !== b) expect(intersects(a.label, b.label)).toBe(false);
    expect(groupFrames(cards, groups, { ...styles, Inner: { color: '#222222', hidden: true } }).map((f) => f.name).sort()).toEqual(['Outer', 'Twin']);
  });

  it('automatic layout keeps cards of real size apart', () => {
    const sizes = [{ w: 300, h: 500 }, { w: 700, h: 100 }, { w: 250, h: 80 }, { w: 400, h: 90 }];
    const placed = arrangeBlocks([sizes, sizes]).flatMap((b) => b.map((p, i) => ({ ...p, ...sizes[i] })));
    placed.forEach((a, i) => placed.forEach((b, j) => { if (i < j) expect(intersects(a, b)).toBe(false); }));
    expect(placed[0].y).toBe(LABEL_ROOM);
  });

  it('shows the whole diagram on a card', () => {
    const big = cardSize({ width: 1200, height: 900 });
    expect(big.w).toBeGreaterThanOrEqual(1200 * big.scale);
    expect(cardSize({ width: 50, height: 40 }).scale).toBe(0.75);
  });

  /** cards a route runs through (its own cards included), a shared border does not count */
  const crossed = (r: Route, cards: BoardCard[]) => cards.filter((c) => r.points.slice(1).some(([x, y], i) => {
    const [px, py] = r.points[i];
    return intersects({ x: Math.min(x, px), y: Math.min(y, py), w: Math.abs(x - px) + 0.01, h: Math.abs(y - py) + 0.01 }, { x: c.x + 1, y: c.y + 1, w: c.w - 2, h: c.h - 2 });
  })).map((c) => c.id);

  it('routes go around the cards, start and end at their borders and are right-angled', () => {
    const cards = [card('a', 40, 60), card('b', 300, 60), card('c', 560, 60), card('d', 40, 260), card('e', 300, 260), card('f', 560, 260)];
    const pairs: [string, string][] = [['a', 'c'], ['c', 'a'], ['a', 'f'], ['d', 'c'], ['b', 'e'], ['a', 'e'], ['f', 'd']];
    const routes = routeEdges(cards, pairs.map(([from, to]) => ({ from, to, kind: 'call' as const })));
    expect(routes).toHaveLength(pairs.length);
    for (const r of routes) {
      expect(crossed(r, cards)).toEqual([]);
      r.points.slice(1).forEach(([x, y], i) => expect(Math.min(Math.abs(x - r.points[i][0]), Math.abs(y - r.points[i][1]))).toBeLessThan(0.01));
      const [x, y] = r.points[r.points.length - 1];
      const to = cards.find((c) => c.id === r.to)!;
      expect(Math.min(Math.abs(x - to.x), Math.abs(x - to.x - to.w), Math.abs(y - to.y), Math.abs(y - to.y - to.h))).toBeLessThan(0.01);
    }
    // two arrows between the same cards do not lie on each other
    expect(routes[0].points[0]).not.toEqual(routes[1].points[routes[1].points.length - 1]);
  });

  it('copes with overlapping cards, cards at the edge and unknown ids', () => {
    const cards = [card('a', 0, 0), card('b', 50, 30), card('c', 60, 40)];
    const routes = routeEdges(cards, [{ from: 'a', to: 'c', kind: 'include' }, { from: 'a', to: 'x', kind: 'call' }, { from: 'a', to: 'a', kind: 'call' }]);
    expect(routes).toHaveLength(1);
    expect(routes[0].points.flat().every(Number.isFinite)).toBe(true);
    expect(routePath(routes[0].points, 'include')).toMatch(/^M[\d. LQ-]+$/);
    expect(arrowHead([[0, 0], [100, 0]])).toBe('M90 5L100 0L90 -5Z');
    expect(arrowHead([[0, 0], [100, 0]], 'include')).toBe('M90 5L100 0L90 -5');
  });

  it('is quick enough to follow a drag with many cards', () => {
    const cards = Array.from({ length: 30 }, (_, i) => card(`k${i}`, (i % 6) * 260, Math.floor(i / 6) * 200));
    const edges = cards.slice(1).map((c) => ({ from: 'k0', to: c.id, kind: 'call' as const }));
    const t0 = performance.now();
    routeEdges(cards, edges);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('picture of the board', () => {
  it('contains frames, arrows and the real diagrams, is well-formed and escapes names', () => {
    const engine = createLayoutEngine(fakeMeasure);
    const docs = [ref('m', make('program', 'main', ['f(1)'], ['C<1>']), 'A & B'), ref('f', make('sub', 'f(a)'), 'A & B')];
    const cards = docs.map((d, i) => {
      const scene = engine.layout(d.diagram);
      const { scale, w, h } = cardSize(scene);
      return { id: d.id, x: 40 + i * 400, y: 80, w, h, title: signatureText(d.diagram), type: d.diagram.diagramType, svg: sceneToSvg(scene, { scale }) };
    });
    const frames = groupFrames(cards, { m: ['A & B'], f: ['A & B'] }, { 'A & B': { color: GROUP_COLORS[1] } });
    const { svg, width, height } = boardToSvg(cards, frames, routeEdges(cards, dependencies(docs).edges), { scale: 2, standalone: true, title: 'Board' });
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.getAttribute('width')).toBe(String(width * 2));
    expect(doc.querySelectorAll('svg svg')).toHaveLength(2);
    expect(doc.documentElement.textContent).toContain('A & B');
    const ids = [...doc.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(width).toBeGreaterThan(cards[1].x + cards[1].w - cards[0].x);
    expect(height).toBeGreaterThan(cards[0].h);
  });
});

describe('groups in the store', () => {
  beforeEach(() => {
    localStorage.clear();
    st().restoreSession([
      { diagram: make('program', 'main', ['f(1)']), fileName: 'main.nsd' }, { diagram: make('sub', 'f(a)'), fileName: 'f.nsd' }, { diagram: make('sub', 'g()'), fileName: 'g.nsd' },
    ], 0);
  });
  const id = (file: string) => st().allDocs().find((d) => d.fileName === file)!.id;
  const groupsOf = (file: string) => st().groups[id(file)] ?? [];

  it('a diagram belongs to several groups; leaving one keeps the others', () => {
    st().addToGroup([id('main.nsd'), id('f.nsd')], 'A');
    st().addToGroup([id('f.nsd'), id('g.nsd')], ' B ');
    expect(groupsOf('f.nsd')).toEqual(['A', 'B']);
    expect(st().groupStyles.A.color).not.toBe(st().groupStyles.B.color);
    st().removeFromGroup(id('f.nsd'), 'A');
    expect(groupsOf('f.nsd')).toEqual(['B']);
    st().addToGroup([id('f.nsd')], 'A');
    st().renameGroup('A', 'B'); // merges both, no double entry
    expect(groupsOf('f.nsd')).toEqual(['B']);
    expect(Object.keys(st().groupStyles)).toEqual(['B']);
    st().setBoardSel([id('g.nsd')]);
    st().closeDoc(id('g.nsd'));
    expect(Object.keys(st().groups)).toHaveLength(2);
    expect(st().boardSel).toEqual([]);
    st().dissolveGroup('B');
    expect([st().groups, st().groupStyles]).toEqual([{}, {}]);
  });

  it('a rename keeps colour and frame', () => {
    st().addToGroup([id('f.nsd')], 'A');
    st().setGroupStyle('A', { color: GROUP_COLORS[4], hidden: true });
    st().renameGroup('A', 'Z');
    expect(st().groupStyles).toEqual({ Z: { color: GROUP_COLORS[4], hidden: true } });
  });

  it('the session keeps groups, colours and positions, and still reads the format before web.12', () => {
    st().addToGroup([id('main.nsd'), id('f.nsd')], 'A');
    st().addToGroup([id('f.nsd')], 'B');
    st().setGroupStyle('B', { hidden: true });
    const styles = st().groupStyles;
    expect(saveSession(st().allDocs().map((d) => ({ ...d, groups: st().groups[d.id] })), 0, styles)).toBe(true);
    const s = loadSession()!;
    st().restoreSession(s.docs, s.active, s.groupStyles);
    expect(groupsOf('f.nsd')).toEqual(['A', 'B']);
    expect(groupsOf('g.nsd')).toEqual([]);
    expect(st().groupStyles).toEqual(styles);

    const raw = JSON.parse(localStorage.getItem('structorizer-web:session')!) as { docs: Record<string, unknown>[]; groupStyles?: unknown };
    delete raw.groupStyles;
    raw.docs = raw.docs.map(({ groups, ...d }) => ({ ...d, ...(groups ? { group: (groups as string[])[0] } : {}) }));
    localStorage.setItem('structorizer-web:session', JSON.stringify(raw));
    const old = loadSession()!;
    st().restoreSession(old.docs, old.active, old.groupStyles);
    expect(groupsOf('f.nsd')).toEqual(['A']);
    expect(st().groupStyles.A.color).toMatch(/^#/);
  });

  it('moves several cards at once, pinned ones stay', () => {
    st().togglePinDoc(id('g.nsd'));
    const before = st().allDocs().find((d) => d.fileName === 'g.nsd')!;
    st().moveDocCards({ [id('main.nsd')]: { x: 500, y: 60 }, [id('f.nsd')]: { x: 700.4, y: 0 }, [id('g.nsd')]: { x: 1, y: 1 } });
    const at = (f: string) => { const d = st().allDocs().find((x) => x.fileName === f)!; return [d.x, d.y]; };
    expect([at('main.nsd'), at('f.nsd'), at('g.nsd')]).toEqual([[500, 60], [700, 8], [before.x, before.y]]);
  });

  it('a duplicate gets a free name, the groups of the original and counts as unsaved', () => {
    st().addToGroup([id('f.nsd')], 'A');
    st().duplicateDoc(id('f.nsd'));
    expect(st().diagram.text).toEqual(['f2(a)']);
    expect(st().groups[st().activeId]).toEqual(['A']);
    expect(st().allDocs()[0].dirty).toBe(true);
    expect(signatureConflicts(st().allDocs())).toEqual([]);
  });

  it('asks before an arrangement with ambiguous signatures is saved', () => {
    st().openDoc(make('sub', 'f(b)'), 'other.nsd');
    st().addToGroup([id('f.nsd'), id('other.nsd')], 'A');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    st().notify('');
    actions.exportGroupArrz('A');
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0][0]).toContain('f(1)');
    expect(st().message?.text).toBe('');
    ask.mockRestore();
  });
});
