import { describe, expect, it } from 'vitest';
import {
  createExecState, createKarelState, displayValue, executeDiagram, formatKarelWorld, isControllerRoutine, MemoryFs,
  parseKarelWorld, runMarks, scaleColor, testCoverage, type ExecOptions, type RuntimeVal,
} from '../src/core/exec';
import { convertTurtleMoves, createDiagram, createElement, type Diagram, type Element, type ElementKind } from '../src/core/model';

const el = (kind: ElementKind, text: string | string[], extra: Record<string, unknown> = {}): Element =>
  ({ ...createElement(kind), text: Array.isArray(text) ? text : [text], ...extra }) as Element;
const prog = (...children: Element[]): Diagram => ({ ...createDiagram('program'), text: ['p'], children });
const sub = (head: string, ...children: Element[]): Diagram => ({ ...createDiagram('sub'), text: [head], children });

function run(d: Diagram, opts: ExecOptions = {}) {
  const state = opts.state ?? createExecState();
  const g = executeDiagram(d, { ...opts, state });
  let r = g.next();
  while (!r.done) r = g.next();
  return { ...r.value, state, vars: Object.fromEntries(state.frames[0].vars) as Record<string, RuntimeVal> };
}

describe('file API', () => {
  it('writes, appends and reads text files', () => {
    const fs = new MemoryFs();
    run(prog(el('instruction', [
      'f <- fileCreate("data/x.txt")', 'fileWriteLine(f, "12 3.5 \\"two words\\" {1, 2}")', 'fileWrite(f, "end")', 'fileClose(f)',
      'f <- fileAppend("data/x.txt")', 'fileWriteLine(f, "!")',
    ])), { fs });
    // the second handle was never closed: the end of the run stores it
    expect(fs.read('data/x.txt')).toBe('12 3.5 "two words" {1, 2}\nend!\n');
    const { vars } = run(prog(el('instruction', [
      'f <- fileOpen("./data/x.txt")', 'a <- fileReadInt(f)', 'b <- fileReadDouble(f)', 'c <- fileRead(f)', 'd <- fileRead(f)',
      'nl <- fileReadChar(f)', 'e0 <- fileEOF(f)', 'line <- fileReadLine(f)', 'e1 <- fileEOF(f)', 'miss <- fileOpen("nope.txt")',
    ])), { fs });
    expect(vars).toMatchObject({ a: 12, b: 3.5, c: 'two words', d: [1, 2], nl: '\n', e0: false, line: 'end!', e1: true, miss: -2 });
  });

  it('reports wrong handles and the end of a file at the element', () => {
    const fs = new MemoryFs({ 'a.txt': 'x' });
    expect(() => run(prog(el('instruction', 'x <- fileReadLine(7)')), { fs })).toThrow(/Invalid file number/);
    expect(() => run(prog(el('instruction', ['f <- fileOpen("a.txt")', 'fileWrite(f, 1)'])), { fs })).toThrow(/not open for writing/);
    expect(() => run(prog(el('instruction', ['f <- fileOpen("a.txt")', 'x <- fileReadInt(f)'])), { fs })).toThrow(/no integer/);
    const { vars } = run(prog(el('try', 'ex', {
      tryBody: [el('instruction', ['f <- fileOpen("a.txt")', 'a <- fileReadLine(f)', 'b <- fileReadLine(f)'])],
    })), { fs });
    expect(vars.ex).toMatch(/End of file/);
  });
});

describe('built-in routines added in web.12', () => {
  it('split, signum, insert, delete, strcmp, copyArray', () => {
    const { vars } = run(prog(el('instruction', [
      'a <- split("a;b;;c", ";")', 's <- signum(-2.5)', 'i <- insert("XY", "abc", 2)', 'd <- delete("abcdef", 2, 3)',
      'c <- strcmp("a", "b")', 'b <- copyArray(a)', 'b[0] <- "z"',
    ])));
    expect(vars).toMatchObject({ a: ['a', 'b', '', 'c'], s: -1, i: 'aXYbc', d: 'aef', c: -1, b: ['z', 'b', '', 'c'] });
  });
});

describe('enumeration types (#739)', () => {
  const def = el('instruction', ['type Colour = enum{red, green = 5,', 'blue}', 'var c: Colour', 'c <- blue']);
  it('numbers the constants and shows their names', () => {
    const r = run(prog(def, el('case', ['c', 'red, green', 'blue', 'default'], {
      branches: [[el('instruction', 'x <- 1')], [el('instruction', 'x <- 2')], []],
    })));
    expect(r.vars).toMatchObject({ c: 6, x: 2 });
    expect(displayValue(6, r.state.frames[0].types.get('c'), r.state)).toBe('blue');
    expect(displayValue(4, r.state.frames[0].types.get('c'), r.state)).toBe('4');
  });
  it('accepts the names as input and protects the constants', () => {
    expect(run(prog(def, el('instruction', 'INPUT c')), { inputs: ['green'] }).vars.c).toBe(5);
    expect(() => run(prog(def, el('instruction', 'red <- 3')))).toThrow(/enumeration constant/);
  });
  it('gives components of record type their own components', () => {
    const { vars } = run(prog(el('instruction', [
      'type P = record{x, y: int}', 'type L = record{a, b: P; n: string}', 'var l: L', 'l.b.y <- 4', 'm <- L{P{1, 2}, P{3, 4}, "n"}',
    ])));
    expect(vars.l).toEqual({ a: { x: 0, y: 0 }, b: { x: 0, y: 4 }, n: '' });
    expect(vars.m).toEqual({ a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, n: 'n' });
  });
});

describe('runtime analysis', () => {
  it('counts own and total operations once per recursion', () => {
    const inner = el('instruction', ['s <- s + i', 't <- 1']);
    const loop = el('for', 'for i <- 1 to 3', { style: 'COUNTER', counterVar: 'i', startValue: '1', endValue: '3', body: [inner] });
    const fac = sub('fac(n: int): int', el('alternative', 'n < 2', {
      thenBranch: [el('jump', 'return 1')], elseBranch: [el('jump', 'return n * fac(n - 1)')],
    }));
    const call = el('call', 'f <- fac(3)');
    const main = prog(el('instruction', 's <- 0'), loop, call);
    const { state } = run(main, { pool: [main, fac] });
    expect(state.ownSteps.get(inner.id)).toBe(6);
    expect(state.ownSteps.get(loop.id)).toBe(4);
    expect(state.totalSteps.get(loop.id)).toBe(10);
    expect(state.ownSteps.get(call.id)).toBe(1);
    expect(state.totalSteps.get(call.id)).toBe(7); // call + 3 x (IF + return)
    expect(state.totalSteps.get(fac.children[0].id)).toBe(6);
    const marks = runMarks(main, [main, fac], state, 'totalLin');
    expect(marks.find((m) => m.id === loop.id)).toMatchObject({ label: '4 / (10)', covered: true });
  });

  it('shallow coverage ignores called subroutines and the hidden default branch', () => {
    const s = sub('s(a)', el('alternative', 'a > 0', { thenBranch: [el('instruction', 'b <- 1')], elseBranch: [] }));
    const call = el('call', 's(1)');
    const sel = el('case', ['x', '1', '%'], { branches: [[el('instruction', 'y <- 1')], []] });
    const main = prog(el('instruction', 'x <- 1'), call, sel);
    const pool = [main, s];
    const { state } = run(main, { pool });
    const shallow = testCoverage(pool, state, false);
    const deep = testCoverage(pool, state, true);
    expect(shallow.has(call.id)).toBe(true);
    expect(deep.has(call.id)).toBe(false);
    expect(shallow.has(sel.id)).toBe(true);
    expect(deep.has(sel.id)).toBe(false);
    expect(shallow.has(s.children[0].id)).toBe(false); // the ELSE branch was never taken
    const again = createExecState();
    run(prog(el('call', 's(1)'), el('call', 's(0)')), { pool: [s], state: again });
    expect(testCoverage([s], again, false).has(s.children[0].id)).toBe(true);
  });

  it('scales colours from blue to red like the desktop', () => {
    expect(scaleColor(0, 0)).toBe('#ffffff');
    expect(scaleColor(100, 100)).toBe('#ff0000');
    expect(scaleColor(0, 1200)).toMatch(/^#00..ff$/);
  });
});

describe('controllers', () => {
  it('Karel walks, picks beepers and respects walls', () => {
    const state = createExecState();
    state.karel = createKarelState('. . #\n> 2 .');
    run(prog(el('call', ['move()', 'pickBeeper()', 'turnLeft()']), el('instruction', 'c <- frontIsClear()')), { state });
    expect(state.karel).toMatchObject({ x: 2, y: 1, dir: 1, used: true });
    expect(state.karel.beepers.get('2,1')).toBe(1);
    expect(state.frames[0].vars.get('c')).toBe(true);
    state.karel = createKarelState('> #');
    expect(() => run(prog(el('call', 'move()')), { state })).toThrow(/wall/);
  });
  it('lets a subroutine called move() win over Karel, but not over the Turtleizer', () => {
    const move = sub('move()', el('jump', 'return 42'));
    const main = prog(el('call', 'r <- move()'));
    const { vars, state } = run(main, { pool: [main, move] });
    expect(vars.r).toBe(42);
    expect(state.karel.used).toBe(false);
    expect(isControllerRoutine('forward', 1) && isControllerRoutine('frontIsClear', 0)).toBe(true);
  });
  it('world text survives a round trip', () => {
    const text = '. # 3\n^ . .\nbag: 4';
    expect(formatKarelWorld(parseKarelWorld(text))).toBe(text);
  });
});

describe('Turtleizer conversion', () => {
  it('switches moves in the selection only and reports the number', () => {
    const a = el('instruction', ['fd(10)', '  bk(5, red)', 'fdx(1)']);
    const loop = el('while', 'true', { body: [el('instruction', 'FD(1)')] });
    const d = prog(a, loop);
    const fine = convertTurtleMoves(d, true);
    expect(fine.count).toBe(3);
    expect(fine.diagram.children[0].text).toEqual(['forward(10)', '  backward(5, red)', 'fdx(1)']);
    const only = convertTurtleMoves(d, true, new Set([loop.id]));
    expect(only.count).toBe(1);
    expect(only.diagram.children[0]).toBe(a);
    expect(convertTurtleMoves(fine.diagram, false).diagram.children[0].text[0]).toBe('fd(10)');
    expect(convertTurtleMoves(d, false).diagram).toBe(d);
  });
});
