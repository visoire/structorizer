// SPDX-License-Identifier: GPL-3.0-or-later
// Editor and view functions of web.12: outsource, edit subroutine, line breaks, layout options.
import { describe, expect, it } from 'vitest';
import { executeDiagram, formatValue } from '../src/core/exec';
import { createDiagram, createElement, walk, type Diagram, type Element } from '../src/core/model';
import {
  breakElementLines, breakTextLines, calleeOf, headerFor, includedCallees, joinBrokenLines, matching,
  maxLineLength, newCallee, outsource, planOutsource, type OutsourceOptions,
} from '../src/core/lang';
import { useStore } from '../src/store/diagramStore';
import { actions, subTargets } from '../src/ui/actions';
import { createLayoutEngine, dropGap, fakeMeasure, isMereDeclaration, LINE_H, P, type LayoutOptions } from '../src/core/layout';

const I = (...text: string[]) => createElement('instruction', text);
const C = (text: string) => createElement('call', [text]);
const J = (text: string) => createElement('jump', [text]);
const IF = (cond: string, thenBranch: Element[], elseBranch: Element[] = []): Element => ({ ...createElement('alternative', [cond]), thenBranch, elseBranch }) as Element;
const loop = (kind: 'for' | 'while' | 'repeat' | 'forever', text: string, body: Element[]): Element => ({ ...createElement(kind, [text]), body }) as Element;
const prog = (children: Element[], more: Partial<Diagram> = {}): Diagram => ({ ...createDiagram(), text: ['Main'], children, ...more });
const sub = (text: string, children: Element[]): Diagram => ({ ...createDiagram('sub'), text: [text], children });

function run(d: Diagram, pool: Diagram[], inputs: string[] = [], args: number[] = []) {
  const it = executeDiagram(d, { pool, inputs, args });
  let r = it.next();
  while (!r.done) r = it.next(r.value.t === 'input' ? '0' : undefined);
  return { out: r.value.outputs, result: formatValue(r.value.returnValue ?? null) };
}

/** Outsources, checks that the run gives the same outputs, and returns the texts of both parts. */
function check(d: Diagram, els: Element[], o: Partial<OutsourceOptions> = {}, inputs: string[] = [], args: number[] = [], pool: Diagram[] = []) {
  const all = [d, ...pool];
  const r = outsource(d, els.map((e) => e.id), all, { name: 'part', ...o })!;
  expect(r).not.toBeNull();
  const others = r.includable ? [...pool.filter((p) => p.id !== r.includable!.id), r.includable] : pool;
  expect(run(r.diagram, [r.diagram, r.sub, ...others], inputs, args)).toEqual(run(d, all, inputs, args));
  const texts: string[] = [];
  walk(r.diagram, (el) => { if (el.kind === 'call') texts.push(el.text[0]); });
  const lastEl = r.sub.children[r.sub.children.length - 1];
  return { ...r, head: r.sub.text[0], call: texts[0], end: lastEl.text.join('\n') };
}

describe('outsource with inferred parameters and results', () => {
  it('one result: function result and assigned call', () => {
    const body = [I('s <- a + b'), I('s <- s * 2')];
    const r = check(prog([I('INPUT a, b'), ...body, I('OUTPUT s')]), body, {}, ['3', '4']);
    expect([r.head, r.call, r.end]).toEqual(['part(a, b)', 's <- part(a, b)', 'part <- s']);
  });

  it('declared types go into the header, a type needs semicolons', () => {
    const body = [I('area <- w * h')];
    const r = check(prog([I('var w, h: double'), I('var area: double'), I('INPUT w, h'), ...body, I('OUTPUT area')]), body, {}, ['2.5', '4']);
    expect(r.head).toBe('part(w: double; h: double): double');
  });

  it('several results come back as an array and are unpacked', () => {
    const body = [I('q <- a div b'), I('r <- a mod b')];
    const r = check(prog([I('INPUT a, b'), ...body, I('OUTPUT q, " ", r')]), body, {}, ['17', '5']);
    expect([r.head, r.call, r.end]).toEqual(['part(a, b): array', 'arr_part <- part(a, b)', 'part <- {q, r}']);
  });

  it('without results it is a procedure', () => {
    const body = [I('OUTPUT "Hello ", name')];
    const r = check(prog([I('INPUT name'), ...body]), body, {}, ['Eve']);
    expect([r.head, r.call]).toEqual(['part(name)', 'part(name)']);
  });

  it('a variable set in only one branch keeps its old value', () => {
    const body = [IF('x > 10', [I('grade <- "high"')])];
    const d = () => prog([I('INPUT x'), I('grade <- "low"'), ...body, I('OUTPUT grade')]);
    expect(check(d(), body, {}, ['5']).head).toBe('part(x, grade)');
    check(d(), body, {}, ['50']);
  });

  it('inside a loop a value may be needed in the next round', () => {
    const body = [I('sum <- sum + i'), I('last <- i')];
    const d = prog([I('sum <- 0'), loop('for', 'for i <- 1 to 5', body), I('OUTPUT sum')]);
    const r = check(d, body);
    expect(r.call).toBe('sum <- part(sum, i)');
  });

  it('a value read at the start of the next round is a result', () => {
    const body = [I('c <- a + b'), I('a <- b'), I('b <- c')];
    const d = prog([I('a <- 0'), I('b <- 1'), loop('for', 'for i <- 1 to 8', [I('OUTPUT a'), ...body])]);
    const r = check(d, body);
    expect(r.end).toBe('part <- {a, b}');
  });

  it('while conditions, breaks and the result of the diagram count as readers', () => {
    const step = [I('n <- n div 2')];
    check(prog([I('INPUT n'), loop('while', 'while n > 1', [I('OUTPUT n'), ...step])]), step, {}, ['37']);
    const inner = [I('found <- i')];
    check(prog([I('found <- 0'), loop('for', 'for i <- 1 to 9', [IF('i * i > 20', [...inner, J('leave')])]), I('OUTPUT found')]), inner);
    const res = [I('result <- a * a')];
    const r = check(sub('square(a)', res), res, {}, [], [7]);
    expect(r.call).toBe('result <- part(a)');
  });

  it('arrays are passed by reference and need no result', () => {
    const swap = [I('t <- v[0]'), I('v[0] <- v[1]'), I('v[1] <- t')];
    const r = check(prog([I('v <- {1, 2}'), ...swap, I('OUTPUT v[0], v[1]')]), swap);
    expect([r.head, r.call]).toEqual(['part(v)', 'part(v)']);
    const fresh = [I('w[0] <- 4'), I('w[1] <- 5')];
    expect(check(prog([...fresh, I('OUTPUT w[1]')]), fresh).call).toBe('w <- part()');
  });

  it('records come back as result, their type moves into an included diagram', () => {
    const body = [I('d.day <- d.day + 1')];
    const d = prog([I('type Date = record{day: int; month: int}'), I('var d: Date <- {30, 4}'), ...body, I('OUTPUT d.day, ".", d.month')]);
    const r = check(d, body, { includable: 'Types' });
    expect(r.head).toBe('part(d: Date): Date');
    expect(r.includable!.text).toEqual(['Types']);
    expect(r.includable!.children[0].text).toEqual(['type Date = record{day: int; month: int}']);
    expect([r.diagram.includeList, r.sub.includeList]).toEqual([['Types'], ['Types']]);
    expect(r.diagram.children.some((e) => e.text[0].startsWith('type'))).toBe(false);
  });

  it('enumeration constants are no parameters, included types are included by the subroutine', () => {
    const inc = { ...createDiagram('includable'), text: ['Colours'], children: [I('type Colour = enum{red, green, blue}')] };
    const body = [I('c <- green'), I('OUTPUT c')];
    const d = prog([...body], { includeList: ['Colours'] });
    const r = check(d, body, {}, [], [], [inc]);
    expect([r.head, r.includable, r.sub.includeList]).toEqual(['part()', null, ['Colours']]);
  });

  it('declarations made in the selection stay in the caller', () => {
    const body = [I('var n: int <- 7'), I('const k <- 3')];
    const r = check(prog([...body, I('n <- n / 2'), I('OUTPUT n, k')]), body);
    expect(r.diagram.children[1].text).toEqual(['var n: int <- arr_part[0]', 'const k <- arr_part[1]']);
  });

  it('a selection that uses "result" for something else returns explicitly', () => {
    const body = [I('result <- a * 2'), I('b <- result + 1')];
    const r = check(prog([I('INPUT a'), ...body, I('OUTPUT b')]), body, {}, ['4']);
    expect(r.end).toBe('return b');
  });

  it('try blocks and disabled elements', () => {
    const body = [I('x <- 1'), I('x <- 10 / z')];
    const t = { ...createElement('try', ['err']), tryBody: body, catchBody: [I('OUTPUT "bad"')], finallyBody: [I('OUTPUT x')] } as Element;
    expect(planOutsource(prog([I('z <- 5'), t]), body.map((e) => e.id))!.results.map((r) => r.name)).toEqual(['x']);
    const off = [{ ...I('q <- 1'), disabled: true }, I('y <- 2')];
    expect(planOutsource(prog([...off, I('OUTPUT q, y')]), off.map((e) => e.id))!.results.map((r) => r.name)).toEqual(['y']);
  });

  it('lists jumps that would leave the selection', () => {
    const a = IF('i > 3', [J('leave')]);
    const d = prog([loop('forever', '', [a])]);
    expect(planOutsource(d, [a.id])!.jumps).toEqual(['leave']);
    expect(planOutsource(d, [d.children[0].id])!.jumps).toEqual([]);
    const two = IF('x', [J('leave 2'), J('return 5')]);
    expect(planOutsource(prog([loop('forever', '', [two])]), [two.id])!.jumps).toEqual(['leave 2', 'return 5']);
  });

  it('elements of different sequences are refused', () => {
    const inner = I('a <- 1');
    const d = prog([IF('x', [inner]), I('b <- 1')]);
    expect(planOutsource(d, [inner.id, d.children[1].id])).toBeNull();
  });
});

describe('edit subroutine', () => {
  it('finds the routine of calls and of instructions that are calls', () => {
    const d = prog([]);
    expect(calleeOf(C('x <- area(a, 2)'), d)).toMatchObject({ kind: 'sub', name: 'area', argc: 2 });
    expect(calleeOf(I('draw()'), d)).toMatchObject({ name: 'draw', argc: 0 });
    expect(calleeOf(I('x <- 1'), d)).toBeNull();
    expect(calleeOf(C('fac(n)'), sub('fac(k)', []))).toBeNull();
    const c = calleeOf(C('area(1)'), d)!;
    expect(matching(c, [sub('area(a; b = 2)', []), sub('area(a, b)', []), sub('Area(a)', [])], false).length).toBe(1);
  });

  it('builds the header from the call', () => {
    const d = prog([I('var a: int'), I('var r: double')]);
    const head = (line: string) => headerFor(calleeOf(C(line), d)!, d, [d]);
    expect(head('show(x, y)')).toBe('show(x, y)');
    expect(head('r <- f(a, 3, a, b[1])')).toBe('f(a: int; param2; param3; param4): double');
    expect(head('q <- g()')).toBe('g(): ???');
    const inc = includedCallees({ ...d, includeList: ['Consts', 'Consts'] });
    expect(inc.map((c) => c.name)).toEqual(['Consts']);
    expect(newCallee(inc[0], d, [d])).toMatchObject({ diagramType: 'includable', text: ['Consts'] });
  });
});

describe('break text lines', () => {
  const long = 'result <- alpha + beta * gamma - "a string that stays whole" + delta';

  it('wraps at tokens and joins back to the same statement', () => {
    const parts = breakTextLines([long], 24, false);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.slice(0, -1).every((l) => l.endsWith('\\'))).toBe(true);
    expect(parts.some((l) => l.includes('"a string that stays whole"'))).toBe(true);
    expect(joinBrokenLines(parts)).toEqual([long]);
    expect(breakTextLines(parts, 0, false)).toEqual([long]);
  });

  it('preserves existing breaks when asked', () => {
    const text = ['a <- 1 +\\', '2 + 3'];
    expect(breakTextLines(text, 40, true)).toEqual(text);
    expect(breakTextLines(text, 40, false)).toEqual(['a <- 1 + 2 + 3']);
  });

  it('a wrapped diagram runs like before', () => {
    const d = prog([
      I('total <- 0'), loop('for', 'for counter <- 1 to 4 + 6 by 3', [I('total <- total + counter * (counter + 1)')]),
      IF('total > 100 and total < 100000', [I('OUTPUT "total ", total, " ", counter')], [I('OUTPUT "small ", total')]),
      loop('while', 'while total > 100 and total < 100000', [I('total <- total * 100')]), I('OUTPUT total'),
    ]);
    const b = breakElementLines(d, undefined, 14, false);
    expect(maxLineLength(b.children)).toBeLessThanOrEqual(14);
    expect(run(b, [b])).toEqual(run(d, [d]));
    const one = breakElementLines(d, new Set([d.children[1].id]), 14, false, false);
    expect((one.children[1] as { body: Element[] }).body[0].text).toHaveLength(1);
    expect(one.children[1].text.length).toBeGreaterThan(1);
  });

  it('leaves CASE selectors alone', () => {
    const c = createElement('case', ['a_long_discriminator + 1', '1', '2', 'default']);
    const d = prog([c]);
    expect(breakElementLines(d, undefined, 5, false)).toBe(d);
  });
});

describe('view options in the layout', () => {
  const lay = (d: Diagram, o: LayoutOptions = {}) => createLayoutEngine(fakeMeasure, o).layout(d);
  const texts = (d: Diagram, o: LayoutOptions = {}) => lay(d, o).items.flatMap((i) => (i.t === 'text' ? [i.s] : []));

  it('recognises mere declarations only', () => {
    expect([I('var a, b: int'), I('dim x as double', 'type T = record{', 'a: int', '}'), I('var a: int \\', ', b: int')].map(isMereDeclaration)).toEqual([true, true, true]);
    expect([I('var a: int <- 1'), I('const c <- 2'), I('Make coffee'), I(''), J('leave')].some(isMereDeclaration)).toBe(false);
  });

  it('hides a run of declarations behind one hint that stands for all of them', () => {
    const decl = [I('var a: int'), I('var b: int', 'var c: int')];
    const d = prog([...decl, I('a <- 1'), I('var z: int')]);
    const s = lay(d, { hideDeclarations: true });
    const els = s.hits.flatMap((h) => (h.t === 'el' ? [h] : []));
    expect(els.map((h) => h.ids?.length)).toEqual([2, undefined, 1]);
    expect(texts(d, { hideDeclarations: true })).toContain('var a: int ... (3)');
    expect(s.gaps.map((g) => g.index)).toEqual([0, 2, 3, 4]);
    expect(dropGap(s, els[0].x + 5, els[0].y + els[0].h - 2)!.index).toBe(2);
    expect(s.height).toBeLessThan(lay(d).height);
  });

  it('DIN 66261 off gives FOR a closing bar', () => {
    const d = prog([loop('for', 'for i <- 1 to 3', [I('x')])]);
    expect(lay(d, { din: false }).height - lay(d).height).toBe(P);
    expect(lay(d, { din: true }).height).toBe(lay(d).height);
    const w = prog([loop('while', 'while x', [I('x')])]);
    expect(lay(w, { din: false }).height).toBe(lay(w).height);
  });

  it('comments plus texts for IF, CASE, FOREVER, PARALLEL and TRY', () => {
    const kinds = [IF('a > 1', []), createElement('case', ['c', '1', '2', 'other']), loop('forever', '', []), createElement('parallel'), createElement('try', ['e'])];
    for (const el of kinds) {
      const plain = prog([el]);
      const d = prog([{ ...el, comment: ['first note', 'second'] } as Element]);
      const both = texts(d, { textMode: 'both' });
      expect(both, el.kind).toEqual(expect.arrayContaining(['first note', 'second', ...texts(plain)]));
      const grow = lay(d, { textMode: 'both' }).height - lay(plain).height;
      expect(grow, el.kind).toBeGreaterThanOrEqual(LINE_H);
      expect(texts(d), el.kind).not.toContain('first note');
      expect(texts(d, { textMode: 'comments' }), el.kind).toContain('first note');
    }
    const c = prog([{ ...kinds[1], comment: ['which one'] } as Element]);
    expect(texts(c, { textMode: 'comments' })).not.toContain('c');
  });
});

describe('commands of the Diagram menu', () => {
  const st = () => useStore.getState();
  const open = (d: Diagram, group?: string) => st().restoreSession([{ diagram: d, fileName: null, group }], 0);

  it('outsource adds an unsaved diagram and can be undone', () => {
    const body = I('y <- x * x');
    open(prog([I('INPUT x'), body, I('OUTPUT y')]));
    st().select({ t: 'el', id: body.id });
    actions.outsource();
    expect(st().dialog).toBe('outsource');
    st().setDialog(null);
    expect(st().outsource({ name: 'square' })).toBe(true);
    expect(st().diagram.children[1].text).toEqual(['y <- square(x)']);
    expect(st().allDocs().map((d) => [d.diagram.text[0], d.dirty])).toEqual([['Main', true], ['square(x)', true]]);
    st().undo();
    expect(st().diagram.children[1]).toBe(body);
  });

  it('edit subroutine opens the called diagram or creates it in the group of the caller', () => {
    const call = C('z <- area(w, 2)');
    open(prog([call]), 'Geo');
    st().select({ t: 'el', id: call.id });
    const mainId = st().activeId;
    actions.editSub();
    expect(st().dialog).toBe('editSub');
    const [missing] = subTargets();
    expect([missing.docId, missing.diagram.text[0]]).toEqual([undefined, 'area(w, param2): ???']);
    actions.openSub(missing);
    expect([st().diagram.diagramType, st().groups[st().activeId], st().dialog]).toEqual(['sub', ['Geo'], null]);
    const subId = st().activeId;
    st().switchDoc(mainId);
    st().select({ t: 'el', id: call.id });
    actions.editSub();
    expect([st().activeId, st().dialog]).toEqual([subId, null]);
  });

  it('offers the included diagrams of the frame, nothing for built-in routines', () => {
    const el = C('forward(10)');
    open(prog([el], { includeList: ['A', 'B'] }));
    st().select({ t: 'el', id: el.id });
    expect(subTargets()).toEqual([]);
    st().select({ t: 'root' });
    expect(subTargets().map((x) => x.diagram.diagramType + x.diagram.text[0])).toEqual(['includableA', 'includableB']);
  });
});
