// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { analyseDiagram, CHECKS } from '../src/core/lang';
import { createDiagram, createElement } from '../src/core/model/factory';
import type { Diagram, Element, ElementKind } from '../src/core/model';
import { EXAMPLES } from '../src/examples';
import { readNsd } from '../src/core/io';

const el = (kind: ElementKind, ...text: string[]) => createElement(kind, text);
const prog = (...children: Element[]): Diagram => ({ ...createDiagram('program'), text: ['Test'], children });
const all = { checks: Object.fromEntries(CHECKS.map((c) => [c.code, c.group !== 'tutoring'])) };
const codes = (d: Diagram, pool: Diagram[] = [], o = all) => analyseDiagram(d, pool, o).map((f) => f.code);
const loop = (kind: 'forever' | 'while', body: Element[], ...text: string[]) => ({ ...el(kind, ...text), body }) as Element;

describe('Analyser checks of the desktop version (A10 to A34)', () => {
  it.each([
    ['A10', prog(el('instruction', 'größe <- 1'))],
    ['A11', prog(el('instruction', 'sum <- 1', 'Sum <- 2'))],
    ['A12', prog(el('instruction', 'class <- 1'))],
    ['A13', prog(el('instruction', 'l <- 1'))],
    ['A14', prog(el('instruction', 'Test <- 1'))],
    ['A15', prog(el('while', 'x <- 1'))],
    ['A16', prog(el('instruction', 'INPUT x', 'OUTPUT x'))],
    ['A17', prog(el('instruction', 'x == 5'))],
    ['A18', prog(el('instruction', 'var x'))],
    ['A19', prog(el('instruction', 'x <- (1 + 2'))],
    ['A19', prog(el('instruction', 'x <- a[1)'))],
    ['A20', prog(el('jump', 'leave'))],
    ['A20', prog(el('jump', 'exit 1'), el('instruction', 'x <- 1'))],
    ['A23', prog(el('instruction', 'type P = record{x, y: int}'), el('instruction', 'p <- P{1, 2}'), el('instruction', 'OUTPUT p.z'))],
    ['A23', prog(el('instruction', 'p <- Nope{1}'))],
    ['A27', prog(el('instruction', 'forward <- 1'))],
    ['A28', prog(el('instruction', 'fd(10)'))],
    ['A30', prog(el('instruction', 'x <- 1'))],
    ['A31', prog()],
  ] as [string, Diagram][])('%s is reported', (code, d) => expect(codes(d)).toContain(code));

  it('checks CASE selectors, parallel threads and headers', () => {
    expect(codes(prog(el('case', 'x', '1, 2', '2, "a"', 'default')))).toEqual(expect.arrayContaining(['A24', 'A25']));
    const par = { ...el('parallel'), branches: [[el('instruction', 'x <- 1')], [el('instruction', 'OUTPUT x')]] } as Element;
    expect(codes(prog(par))).toContain('A21');
    expect(codes({ ...createDiagram('sub'), text: ['noParams'] })).toContain('A22');
    expect(codes({ ...createDiagram('sub'), text: ['f(a)'] })).toContain('A32');
  });

  it('finds cyclic includes and unreachable elements behind an endless loop', () => {
    const a: Diagram = { ...createDiagram('includable'), text: ['A'], includeList: ['B'] };
    const b: Diagram = { ...createDiagram('includable'), text: ['B'], includeList: ['A'] };
    expect(codes(a, [a, b])).toContain('A29');
    expect(codes(prog(loop('forever', [el('instruction', 'x <- 1')]), el('instruction', 'y <- 1')))).toContain('A20');
    expect(codes(prog(loop('forever', [el('jump', 'leave')]), el('instruction', 'y <- 1')))).not.toContain('A20');
  });

  it('knows enum constants, switches checks off and runs the tours', () => {
    const d = prog(el('instruction', 'type C = enum{red, green}'), el('instruction', 'x <- red'), el('instruction', 'OUTPUT x'));
    expect(codes(d)).not.toContain('A02');
    expect(analyseDiagram(prog(el('instruction', '')), [], { checks: { A01: false } })).toEqual([]);
    expect(codes(prog(), [], { checks: { A34: true } })).toEqual(['A34']);
    expect(codes(prog(), [], { checks: { A33: true } })).toEqual(['A33']);
  });

  it('stays quiet about the bundled examples except hints', () => {
    const pool = EXAMPLES.map((e) => readNsd(e.xml).diagram);
    const loud = pool.flatMap((d) => analyseDiagram(d, pool).filter((f) => f.severity !== 'hint' && f.code >= 'A10').map((f) => `${d.text[0]}: ${f.code} ${f.message}`));
    expect(loud).toEqual([]);
  });
});
