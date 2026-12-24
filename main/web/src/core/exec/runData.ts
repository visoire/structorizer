// SPDX-License-Identifier: GPL-3.0-or-later
// Runtime analysis (desktop "Collect run data", RuntimeDataPresentMode): test coverage, execution
// counts and operation counts per element, with the colour scale of the desktop.
import { calledRoutine, parseSignature } from '../lang/analyze';
import { slotsOf, walk } from '../model/tree';
import type { Diagram, Element } from '../model/types';
import type { ExecState } from './executor';

export const RUN_DATA_MODES = [
  'shallowCoverage', 'deepCoverage', 'execCounts', 'stepsLin', 'stepsLog', 'totalLin', 'totalLog',
] as const;
export type RunDataMode = (typeof RUN_DATA_MODES)[number];

type RunCounts = Pick<ExecState, 'execCounts' | 'covered' | 'ownSteps' | 'totalSteps' | 'branches'>;

/**
 * Ids of the elements whose test coverage is complete. An element without branches is covered when
 * it was executed. A structured element needs every branch: all enabled elements of the branch
 * covered, or, for an empty branch, the branch entered. `deep` also demands that the called
 * subroutines of the pool are completely covered and that the hidden default branch of a CASE was
 * taken (desktop Element.isTestCovered).
 */
export function testCoverage(diagrams: Diagram[], run: RunCounts, deep: boolean): Set<string> {
  const covered = new Set<string>();
  const done = new Map<string, boolean>();
  const seqOk = (seq: Element[], owner: string, index: number, d: Diagram): boolean => {
    const live = seq.filter((e) => !e.disabled);
    // evaluate all of them: every element decides about its own mark
    if (live.length > 0) return live.map((e) => visit(e, d)).every(Boolean);
    return run.branches.has(`${owner}/${index}`);
  };
  const visit = (el: Element, d: Diagram): boolean => {
    let ok = run.covered.has(el.id);
    const branches = slotsOf(el).map((x) => x.seq); // same order as the executor's branch numbers
    branches.forEach((seq, i) => {
      const good = seqOk(seq, el.id, i, d);
      const hiddenDefault = el.kind === 'case' && i === branches.length - 1 && el.text[el.text.length - 1]?.trim() === '%';
      if (!good && (deep || !hiddenDefault)) ok = false;
    });
    if (ok && deep && el.kind === 'call') ok = el.text.every((line) => calleeOk(line, d));
    if (ok) covered.add(el.id);
    return ok;
  };
  const diagramOk = (d: Diagram): boolean => {
    const known = done.get(d.id);
    if (known !== undefined) return known;
    done.set(d.id, true); // a recursive call depends on itself: assume the best
    const ok = d.children.filter((e) => !e.disabled).map((e) => visit(e, d)).every(Boolean);
    done.set(d.id, ok);
    return ok;
  };
  const calleeOk = (line: string, d: Diagram): boolean => {
    const call = calledRoutine(line, d.keywords);
    if (!call) return true;
    const sub = diagrams.find((x) => {
      if (x.diagramType !== 'sub') return false;
      const sig = parseSignature(x);
      return sig.name === call.name && call.argc <= sig.params.length && call.argc >= sig.params.filter((p) => p.def === undefined).length;
    });
    return !sub || diagramOk(sub);
  };
  for (const d of diagrams) diagramOk(d);
  return covered;
}

const mapFor = (run: RunCounts, mode: RunDataMode): Map<string, number> =>
  mode === 'stepsLin' || mode === 'stepsLog' ? run.ownSteps
    : mode === 'totalLin' || mode === 'totalLog' ? run.totalSteps
      : run.execCounts;

/** Spectral colour from deep blue (0) over green to hot red (max), as desktop Element.getScaleColor. */
export function scaleColor(value: number, max: number): string {
  const offset = Math.trunc(max / 12);
  const v = value + offset;
  const m = max + offset;
  if (m <= 0) return '#ffffff';
  const q = (4 * v) / m; // 0..4
  const up = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 255);
  const [r, g, b] = q < 1 ? [0, up(q), 255] : q < 2 ? [0, 255, up(2 - q)] : q < 3 ? [up(q - 2), 255, 0] : [255, up(4 - q), 0];
  return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
}

export interface RunMark { id: string; label: string; color: string; covered: boolean }

/** What the run data overlay shows for the elements of `diagram` in a presentation mode. */
export function runMarks(diagram: Diagram, pool: Diagram[], run: RunCounts, mode: RunDataMode): RunMark[] {
  const coverage = mode === 'shallowCoverage' || mode === 'deepCoverage';
  const covered = coverage ? testCoverage(pool.some((d) => d.id === diagram.id) ? pool : [diagram, ...pool], run, mode === 'deepCoverage') : null;
  const values = mapFor(run, mode);
  const log = mode === 'stepsLog' || mode === 'totalLog';
  const scaled = (n: number) => (log ? (n > 0 ? Math.round(25 * Math.log(n)) : 0) : n);
  let max = 0;
  for (const n of values.values()) max = Math.max(max, n);
  const marks: RunMark[] = [];
  walk(diagram, (el) => {
    const execs = run.execCounts.get(el.id) ?? 0;
    const own = run.ownSteps.get(el.id) ?? 0;
    const total = run.totalSteps.get(el.id) ?? 0;
    // desktop notation "executions / operations"; parentheses: operations of nested parts included
    const label = `${execs} / ${total > own ? `(${total})` : own}`;
    const isCovered = covered ? covered.has(el.id) : execs > 0;
    const color = covered ? (isCovered ? '#00d000' : '') : scaleColor(scaled(values.get(el.id) ?? 0), scaled(max));
    marks.push({ id: el.id, label, color, covered: isCovered });
  });
  return marks;
}
