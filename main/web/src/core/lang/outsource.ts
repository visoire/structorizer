// SPDX-License-Identifier: GPL-3.0-or-later
// "Outsource" (desktop Root.outsourceToSub, Diagram.outsourceNSD, issue #365): moves a range of
// elements into a new subroutine. The parameters and results follow from a data flow analysis:
// parameters are read in the selection before they are surely set there, results are set in the
// selection and read afterwards (also in the next round of an enclosing loop).
import type { Case, Diagram, Element, For, Keywords, SeqRef } from '../model/types';
import { createDiagram, createElement } from '../model/factory';
import { cloneWithNewIds, mapElements, mapSeq } from '../model/ops';
import { findById, sameRef, slotsOf, walk } from '../model/tree';
import { caseInfo, forInfo, parseSignature, resultVariable, sanitizeName, type TypeInfo } from './analyze';
import { visitExpr } from './checks';
import { logicalLines, tokenize } from './lexer';
import { getElementAst, parseExpr, type Expr, type LValue, type StmtNode } from './parser';

export interface OutsourceVar { name: string; /** type as text, '' when it is not declared */ type: string }

export interface OutsourcePlan {
  params: OutsourceVar[];
  results: OutsourceVar[];
  /** Jumps that leave the selection (return, exit, leave of an outer loop). */
  jumps: string[];
  /** Type definitions of this diagram that both parts need: they move into an included diagram. */
  sharedTypes: string[];
  elementCount: number;
}

export interface OutsourceOptions {
  name: string;
  /** Names to keep of the proposed parameters and results (default: all). */
  params?: readonly string[];
  results?: readonly string[];
  /** Name of the included diagram for the shared type definitions. */
  includable?: string;
}

export interface OutsourceResult {
  diagram: Diagram;
  sub: Diagram;
  /** New or extended included diagram with the shared type definitions. */
  includable: Diagram | null;
  callId: string;
}

// ------------------------------------------------------------------ effects of the elements

/** What a statement does with variables. Partial writes (`a[i] <- 1`) need the old value. */
interface Effect { uses: Set<string>; sets: Set<string>; parts: Map<string, 'index' | 'member'> }

const effect = (): Effect => ({ uses: new Set(), sets: new Set(), parts: new Map() });

function write(lv: LValue, into: Effect): void {
  let outer: LValue = lv;
  let step: 'index' | 'member' | null = null;
  while (outer.t !== 'var') {
    if (outer.t === 'index') read(outer.index, into);
    step = outer.t;
    outer = outer.target;
  }
  if (step) { into.uses.add(outer.name); if (!into.parts.has(outer.name)) into.parts.set(outer.name, step); }
  else into.sets.add(outer.name);
}

const rootName = (e: Expr): string | null =>
  e.t === 'id' ? e.name : e.t === 'index' || e.t === 'member' ? rootName(e.target) : null;

function read(e: Expr | undefined, into: Effect): void {
  visitExpr(e, (x) => {
    if (x.t === 'id') into.uses.add(x.name);
    // inc(v) and dec(v) change their argument
    if (x.t === 'call' && /^(inc|dec)$/i.test(x.name) && x.args[0]) {
      const v = rootName(x.args[0]);
      if (v) { if (x.args[0].t === 'id') into.sets.add(v); else into.parts.set(v, x.args[0].t === 'index' ? 'index' : 'member'); }
    }
  });
}

const bareName = (n: string) => n.replace(/\[.*$/, '').trim();

function stmtEffect(st: StmtNode): Effect {
  const e = effect();
  switch (st.t) {
    case 'assign': read(st.expr, e); write(st.target, e); break;
    case 'input': st.targets.forEach((t) => write(t, e)); break;
    case 'output': st.exprs.forEach((x) => read(x, e)); break;
    case 'decl': st.names.forEach((n) => e.sets.add(bareName(n))); break;
    case 'call': read(st.expr, e); break;
    case 'return': case 'exit': case 'throw': read(st.expr, e); break;
  }
  return e;
}

const simple = (el: Element) => el.kind === 'instruction' || el.kind === 'call' || el.kind === 'jump';
const isLoop = (el: Element) => el.kind === 'for' || el.kind === 'while' || el.kind === 'repeat' || el.kind === 'forever';

function exprEffect(...texts: string[]): Effect {
  const e = effect();
  for (const t of texts) if (t.trim()) read(parseExpr(t), e);
  return e;
}

/** Effects of the element itself, without its branches. */
function ownEffects(el: Element, k: Keywords): Effect[] {
  if (el.disabled) return [];
  if (simple(el)) return getElementAst(el, k).stmts.map(stmtEffect);
  switch (el.kind) {
    case 'alternative': case 'while': case 'repeat': {
      const e = effect();
      read(getElementAst(el, k).condition, e);
      return [e];
    }
    case 'case': return [caseHead(el, k)];
    case 'for': {
      const f = forInfo(el, k);
      const e = f.style === 'TRAVERSAL' ? exprEffect(f.list) : exprEffect(f.start, f.end);
      if (f.var) e.sets.add(f.var);
      return [e];
    }
    case 'try': {
      const e = effect();
      if (el.text[0]?.trim()) e.sets.add(el.text[0].trim());
      return [e];
    }
    default: return [];
  }
}

function caseHead(el: Case, k: Keywords): Effect {
  const info = caseInfo(el.text, k);
  return exprEffect(info.discriminator, ...info.branches.flatMap((b) => b.values ?? []));
}

/** Pre-order visit of the enabled elements (a disabled one switches off its branches as well). */
function visitEnabled(seq: Element[], fn: (el: Element) => void): void {
  for (const el of seq) {
    if (el.disabled) continue;
    fn(el);
    for (const s of slotsOf(el)) visitEnabled(s.seq, fn);
  }
}

// ------------------------------------------------------------------ live variables (backwards)

type Vars = Set<string>;
interface FlowCtx {
  k: Keywords;
  /** Live variables behind the enclosing loops, innermost first. */
  breaks: Vars[];
  /** Live at the end of the diagram. */
  end: Vars;
  caught: Vars;
  probe?: { id: string; live: Vars };
}

const union = (...sets: Iterable<string>[]): Vars => { const o: Vars = new Set(); for (const s of sets) for (const v of s) o.add(v); return o; };
const before = (e: Effect, out: Vars): Vars => { const o = new Set(out); e.sets.forEach((v) => o.delete(v)); e.uses.forEach((v) => o.add(v)); return o; };

function liveSeq(seq: Element[], out: Vars, c: FlowCtx): Vars {
  let live = out;
  for (let i = seq.length - 1; i >= 0; i--) {
    if (c.probe?.id === seq[i].id) live.forEach((v) => c.probe!.live.add(v));
    live = liveEl(seq[i], live, c);
  }
  return live;
}

/** Live variables at the head of a loop: grows until the next round adds nothing new. */
function loopHead(step: (head: Vars) => Vars): Vars {
  let head: Vars = new Set();
  for (;;) {
    const next = union(head, step(head));
    if (next.size === head.size) return head;
    head = next;
  }
}

function liveEl(el: Element, out: Vars, c: FlowCtx): Vars {
  if (el.disabled) return out;
  const inLoop = (): FlowCtx => ({ ...c, breaks: [out, ...c.breaks] });
  switch (el.kind) {
    case 'instruction': case 'call': case 'jump': {
      let live = out;
      for (const st of [...getElementAst(el, c.k).stmts].reverse()) {
        const e = stmtEffect(st);
        if (st.t === 'leave') live = c.breaks[st.levels - 1] ?? c.end;
        else if (st.t === 'return') live = union(e.uses, st.expr ? [] : c.end);
        else if (st.t === 'exit') live = e.uses;
        else if (st.t === 'throw') live = union(e.uses, c.caught);
        else live = before(e, live);
      }
      return live;
    }
    case 'alternative': {
      const [e] = ownEffects(el, c.k);
      return union(e.uses, liveSeq(el.thenBranch, out, c), liveSeq(el.elseBranch, out, c));
    }
    case 'case': {
      const hidden = el.text[el.text.length - 1]?.trim() === '%';
      const visible = hidden ? el.branches.slice(0, -1) : el.branches;
      return union(caseHead(el, c.k).uses, hidden ? out : [], ...visible.map((b) => liveSeq(b, out, c)));
    }
    case 'while': {
      const [e] = ownEffects(el, c.k);
      return loopHead((h) => union(e.uses, out, liveSeq(el.body, h, inLoop())));
    }
    case 'repeat': {
      const [e] = ownEffects(el, c.k);
      return loopHead((h) => liveSeq(el.body, union(e.uses, out, h), inLoop()));
    }
    case 'forever': return loopHead((h) => liveSeq(el.body, h, inLoop()));
    case 'for': return liveFor(el, out, c, inLoop());
    case 'parallel': {
      // the threads may run in any order, so each one may need what another one leaves
      const uses = new Set<string>();
      el.branches.forEach((b) => visitEnabled(b, (x) => ownEffects(x, c.k).forEach((e) => e.uses.forEach((v) => uses.add(v)))));
      const each = union(out, uses);
      return union(...el.branches.map((b) => liveSeq(b, each, c)));
    }
    case 'try': {
      const after = liveSeq(el.finallyBody, out, c);
      const caught = liveSeq(el.catchBody, after, c);
      if (el.text[0]?.trim()) caught.delete(el.text[0].trim());
      // an error may happen in every step of the block, before any of its assignments
      return union(caught, liveSeq(el.tryBody, after, { ...c, caught }));
    }
  }
}

function liveFor(el: For, out: Vars, c: FlowCtx, inner: FlowCtx): Vars {
  const f = forInfo(el, c.k);
  const drop = (s: Vars) => { const o = new Set(s); o.delete(f.var); return o; };
  if (f.style === 'TRAVERSAL') {
    const head = loopHead((h) => union(out, drop(liveSeq(el.body, h, inner))));
    return union(exprEffect(f.list).uses, head);
  }
  const head = loopHead((h) => union(exprEffect(f.end).uses, out, liveSeq(el.body, f.var ? union(h, [f.var]) : h, inner)));
  return union(exprEffect(f.start).uses, drop(head));
}

// ------------------------------------------------------------------ declarations and types

const BASE_NAMES: Record<TypeInfo['base'], string> = { int: 'int', double: 'double', string: 'string', char: 'char', bool: 'boolean', unknown: '' };

export function typeText(t: TypeInfo | undefined): string {
  if (!t) return '';
  const base = BASE_NAMES[t.base] || t.name || '';
  if (!t.array) return base;
  return base ? `array of ${base}` : 'array';
}

/** Declared types of the variables of a diagram and of the diagrams it includes. */
export function declaredTypes(d: Diagram, pool: Diagram[]): Map<string, TypeInfo> {
  const types = new Map<string, TypeInfo>();
  const add = (n: string, t: TypeInfo | undefined) => { if (t && typeText(t) && !types.has(n)) types.set(n, t); };
  if (d.diagramType === 'sub') parseSignature(d).params.forEach((p) => add(p.name, p.type));
  for (const x of [d, ...[...includedDiagrams(d, pool).values()].flat()]) {
    visitEnabled(x.children, (el) => {
      if (el.kind !== 'instruction' && el.kind !== 'call') return;
      for (const st of getElementAst(el, x.keywords).stmts) {
        if (st.t === 'decl') st.names.forEach((n) => add(bareName(n), st.type));
        else if (st.t === 'assign' && st.target.t === 'var') add(st.target.name, st.decl);
      }
    });
  }
  return types;
}

interface TypeDef { name: string; /** enumeration constants */ consts: string[]; uses: Set<string>; elId: string; text: string }

/** Type definitions in a sequence, in the order of definition. */
function typeDefs(seq: Element[], k: Keywords): TypeDef[] {
  const out: TypeDef[] = [];
  walk(seq, (el) => {
    if (el.kind !== 'instruction') return;
    for (const l of logicalLines(el.text)) {
      const m = /^\s*type\s+(\w+)\s*=/i.exec(l.text);
      if (!m) continue;
      const st = getElementAst({ ...el, id: el.id, text: l.raw }, k).stmts[0];
      const consts = st?.t === 'enumdef' ? st.items.map((i) => i.name) : [];
      const uses = new Set(tokenize(l.text.slice(m[0].length)).filter((t) => t.k === 'id').map((t) => t.v));
      out.push({ name: m[1], consts, uses, elId: el.id, text: l.raw.join('\n') });
    }
  });
  return out;
}

const idsIn = (texts: string[]): Set<string> => new Set(tokenize(texts.join('\n')).filter((t) => t.k === 'id').map((t) => t.v));
const textsOf = (seq: Element[]): string[] => { const o: string[] = []; walk(seq, (el) => { if (el.kind !== 'parallel') o.push(...el.text); }); return o; };

/** The definitions that `names` needs, directly or through other definitions. */
function neededTypes(defs: TypeDef[], names: ReadonlySet<string>): Set<TypeDef> {
  const need = new Set<TypeDef>();
  const add = (used: ReadonlySet<string>) => {
    for (const d of defs) {
      if (need.has(d) || !(used.has(d.name) || d.consts.some((x) => used.has(x)))) continue;
      need.add(d);
      add(d.uses);
    }
  };
  add(names);
  return need;
}

/** Included diagrams of `d` by name, with everything they include themselves. */
function includedDiagrams(d: Diagram, pool: Diagram[]): Map<string, Diagram[]> {
  const find = (name: string) => pool.find((p) => p.diagramType === 'includable' && parseSignature(p).name.toLowerCase() === name.toLowerCase());
  const collect = (name: string, seen: Set<string>): Diagram[] => {
    const inc = find(name);
    if (!inc || seen.has(inc.id)) return [];
    seen.add(inc.id);
    return [inc, ...inc.includeList.flatMap((n) => collect(n, seen))];
  };
  return new Map(d.includeList.map((n) => [n, collect(n, new Set())]));
}

// ------------------------------------------------------------------ analysis

interface Range { seq: SeqRef; from: number; to: number; els: Element[]; outer: Element[] }

function rangeOf(d: Diagram, ids: readonly string[]): Range | null {
  const found = ids.map((id) => findById(d, id));
  const first = found[0];
  if (!first || found.some((f) => !f || !sameRef(f.parentSeq, first.parentSeq))) return null;
  const indices = found.map((f) => f!.index);
  const from = Math.min(...indices);
  const to = Math.max(...indices);
  const outer: Element[] = [];
  for (let ref = first.parentSeq; ref.owner !== 'root';) {
    const f = findById(d, ref.owner)!;
    outer.push(f.el);
    ref = f.parentSeq;
  }
  const els = [...found].sort((a, b) => a!.index - b!.index).map((f) => f!.el);
  return els.length === to - from + 1 ? { seq: first.parentSeq, from, to, els, outer } : null;
}

interface Analysis extends OutsourcePlan {
  range: Range;
  declared: Map<string, { inside: boolean; isConst: boolean }>;
  /** Included diagrams the subroutine needs for types. */
  includes: string[];
  shared: TypeDef[];
}

function jumpsOut(els: Element[], k: Keywords): string[] {
  const out: string[] = [];
  const visit = (seq: Element[], depth: number) => {
    for (const el of seq) {
      if (el.disabled) continue;
      if (el.kind === 'jump' || el.kind === 'instruction') {
        for (const st of getElementAst(el, k).stmts) {
          if (st.t === 'return' || st.t === 'exit' || (st.t === 'leave' && st.levels > depth)) {
            out.push(el.kind === 'jump' ? el.text.join(' ').trim() || k.preLeave : st.t === 'leave' ? `${k.preLeave} ${st.levels}` : `${st.t === 'return' ? k.preReturn : k.preExit} ${st.rawExpr ?? ''}`.trim());
          }
        }
      }
      for (const s of slotsOf(el)) visit(s.seq, depth + (isLoop(el) ? 1 : 0));
    }
  };
  visit(els, 0);
  return out;
}

function analyse(d: Diagram, ids: readonly string[], pool: Diagram[]): Analysis | null {
  const range = rangeOf(d, ids);
  if (!range) return null;
  const k = d.keywords;
  const { els } = range;
  const inside = new Set<string>();
  walk(els, (el) => inside.add(el.id));
  const last = els[els.length - 1].id;
  const loop = [...range.outer].reverse().find(isLoop);

  const included = includedDiagrams(d, pool);
  const incDiagrams = [...included.values()].flat();
  const ownTypes = typeDefs(d.children, k);
  const incTypes = incDiagrams.flatMap((x) => typeDefs(x.children, x.keywords));
  const enumConsts = new Set([...ownTypes, ...incTypes].flatMap((t) => t.consts));

  // --- variables that may have a value before the selection, with their declared types
  const known = new Set<string>();
  const arrays = new Set<string>();
  const types = new Map<string, TypeInfo>();
  const declared = new Map<string, { inside: boolean; isConst: boolean }>();
  const record = (el: Element, kk: Keywords, isInside: boolean, define: boolean) => {
    for (const e of ownEffects(el, kk)) {
      if (!define) continue;
      e.sets.forEach((v) => known.add(v));
      e.parts.forEach((step, v) => { known.add(v); if (step === 'index') arrays.add(v); });
    }
    if (el.kind !== 'instruction' && el.kind !== 'call') return;
    for (const st of getElementAst(el, kk).stmts) {
      const names = st.t === 'decl' ? st.names.map(bareName) : st.t === 'assign' && st.target.t === 'var' ? [st.target.name] : [];
      const type = st.t === 'decl' ? st.type : st.t === 'assign' ? st.decl : undefined;
      const isConst = (st.t === 'decl' || st.t === 'assign') && !!st.isConst;
      if (st.t === 'assign' && names[0] && define) arrays.add(names[0]);
      for (const n of names) {
        if ((!typeText(type) && !isConst) || declared.has(n)) continue;
        if (type) types.set(n, type);
        declared.set(n, { inside: isInside, isConst });
      }
    }
  };
  if (d.diagramType === 'sub') for (const p of parseSignature(d).params) {
    known.add(p.name);
    arrays.add(p.name);
    if (typeText(p.type)) { types.set(p.name, p.type); declared.set(p.name, { inside: false, isConst: false }); }
  }
  incDiagrams.forEach((x) => visitEnabled(x.children, (el) => record(el, x.keywords, false, true)));
  const globals = new Set(known);
  let passed = false;
  visitEnabled(d.children, (el) => {
    if (inside.has(el.id)) passed = true;
    const inLoop = !!loop && findIn(loop, el.id);
    if (!passed || inside.has(el.id) || inLoop) record(el, k, inside.has(el.id), !passed || inLoop);
  });

  // --- live variables behind the selection
  const resVar = d.diagramType === 'sub' ? resultVariable(d, parseSignature(d).name) : null;
  const everything = new Set<string>();
  if (d.diagramType === 'includable') visitEnabled(d.children, (el) => ownEffects(el, k).forEach((e) => { e.sets.forEach((v) => everything.add(v)); e.parts.forEach((_, v) => everything.add(v)); }));
  // variables of included diagrams stay visible to other routines, so their values always matter
  const end = d.diagramType === 'includable' ? everything : union(resVar ? [resVar] : [], d.includeList.length ? globals : []);
  const probe = { id: last, live: new Set<string>() };
  liveSeq(d.children, end, { k, breaks: [], end, caught: new Set(), probe });

  const order: string[] = [];
  const sets = new Set<string>();
  const whole = new Set<string>();
  const parts = new Map<string, 'index' | 'member'>();
  visitEnabled(els, (el) => ownEffects(el, k).forEach((e) => {
    for (const v of [...e.uses, ...e.sets, ...e.parts.keys()]) if (!order.includes(v)) order.push(v);
    e.sets.forEach((v) => { sets.add(v); whole.add(v); });
    e.parts.forEach((step, v) => { sets.add(v); if (!parts.has(v)) parts.set(v, step); });
  }));
  let results = order.filter((v) => sets.has(v) && probe.live.has(v) && !enumConsts.has(v));
  const need = liveSeq(els, new Set(results), { k, breaks: [], end: new Set(), caught: new Set() });
  const params = order.filter((v) => need.has(v) && known.has(v) && !enumConsts.has(v));
  // arrays are passed by reference: changed components are visible to the caller anyway
  results = results.filter((v) => !(params.includes(v) && !whole.has(v) && parts.get(v) === 'index' && arrays.has(v)));

  const asVar = (name: string): OutsourceVar => ({ name, type: typeText(types.get(name)) });
  const plan = { params: params.map(asVar), results: results.map(asVar) };

  // --- type definitions
  const typeWords = idsIn([...plan.params, ...plan.results].map((v) => v.type));
  const subWords = union(idsIn(textsOf(els)), typeWords);
  const restWords = new Set<string>();
  const rest: string[] = [];
  walk(d, (el) => { if (!inside.has(el.id) && el.kind !== 'parallel') rest.push(...logicalLines(el.text).filter((l) => !/^\s*type\s/i.test(l.text)).map((l) => l.text)); });
  union(idsIn(rest), typeWords).forEach((v) => restWords.add(v));
  const subNeeds = neededTypes(ownTypes, subWords);
  const restNeeds = neededTypes(ownTypes, restWords);
  const shared = ownTypes.filter((t) => (inside.has(t.elId) ? restNeeds.has(t) : subNeeds.has(t)));
  // a moved definition takes along the definitions it uses
  const withDeps = neededTypes(ownTypes, new Set(shared.flatMap((t) => [t.name, ...t.uses])));
  const sharedAll = shared.length ? ownTypes.filter((t) => withDeps.has(t) || shared.includes(t)) : [];
  const allWords = union(subWords, ...sharedAll.map((t) => t.uses));
  const includes = d.includeList.filter((n) => {
    const defs = (included.get(n) ?? []).flatMap((x) => typeDefs(x.children, x.keywords));
    return neededTypes(defs, allWords).size > 0;
  });

  return {
    ...plan, jumps: jumpsOut(els, k), sharedTypes: sharedAll.map((t) => t.name), elementCount: els.length,
    range, declared, includes, shared: sharedAll,
  };
}

function findIn(el: Element, id: string): boolean {
  if (el.id === id) return true;
  return slotsOf(el).some((s) => s.seq.some((x) => findIn(x, id)));
}

/** Proposal for the dialog, or null when the elements do not form one range. */
export function planOutsource(d: Diagram, ids: readonly string[], pool: Diagram[] = []): OutsourcePlan | null {
  const a = analyse(d, ids, pool);
  return a && { params: a.params, results: a.results, jumps: a.jumps, sharedTypes: a.sharedTypes, elementCount: a.elementCount };
}

/** Header text of the subroutine. */
export function outsourceHeader(name: string, params: OutsourceVar[], results: OutsourceVar[]): string {
  const typed = params.some((p) => p.type);
  const list = params.map((p) => (p.type ? `${p.name}: ${p.type}` : p.name)).join(typed ? '; ' : ', ');
  const result = results.length > 1 ? resultArrayType(results) : results[0]?.type ?? '';
  return `${name}(${list})${result ? `: ${result}` : ''}`;
}

function resultArrayType(results: OutsourceVar[]): string {
  const same = results[0].type && !results[0].type.startsWith('array') && results.every((r) => r.type === results[0].type);
  return same ? `array of ${results[0].type}` : 'array';
}

// ------------------------------------------------------------------ building the two diagrams

export function outsource(d: Diagram, ids: readonly string[], pool: Diagram[], o: OutsourceOptions): OutsourceResult | null {
  const a = analyse(d, ids, pool);
  if (!a) return null;
  const { range, declared } = a;
  const k = d.keywords;
  const name = sanitizeName(o.name.trim());
  const params = a.params.filter((p) => !o.params || o.params.includes(p.name));
  const results = a.results.filter((r) => !o.results || o.results.includes(r.name));

  // --- the subroutine
  const children = range.els.map(cloneWithNewIds);
  if (results.length > 0) {
    // the function result is the variable named like the routine; a selection that already uses
    // such a name for something else needs an explicit return
    const taken = resultVariable({ ...d, children }, name);
    const value = results.length > 1 ? `{${results.map((r) => r.name).join(', ')}}` : results[0].name;
    if (results.length > 1 || results[0].name !== taken) {
      children.push(taken
        ? createElement('jump', [`${k.preReturn.trim() || 'return'} ${value}`], k)
        : createElement('instruction', [`${name} <- ${value}`], k));
    }
  }
  let sub: Diagram = {
    ...createDiagram('sub'),
    text: [outsourceHeader(name, params, results)],
    boxed: d.boxed,
    keywords: { ...k },
    includeList: a.includes.slice(),
    children,
  };

  // --- the call
  const args = `${name}(${params.map((p) => p.name).join(', ')})`;
  // a variable that was declared inside the selection keeps its declaration in the caller
  const target = (r: OutsourceVar) => {
    const decl = declared.get(r.name);
    if (!decl?.inside) return r.name;
    return `${decl.isConst ? 'const' : 'var'} ${r.name}${r.type ? `: ${r.type}` : ''}`;
  };
  const replacement: Element[] = [];
  if (results.length <= 1) replacement.push(createElement('call', [results[0] ? `${target(results[0])} <- ${args}` : args], k));
  else {
    const used = idsIn(textsOf(d.children));
    let list = `arr_${name}`;
    for (let n = 2; used.has(list); n++) list = `arr_${name}${n}`;
    replacement.push(createElement('call', [`${list} <- ${args}`], k));
    replacement.push(createElement('instruction', results.map((r, i) => `${target(r)} <- ${list}[${i}]`), k));
  }
  let diagram = mapSeq(d, range.seq, (seq) => [...seq.slice(0, range.from), ...replacement, ...seq.slice(range.to + 1)]);

  // --- shared type definitions
  let includable: Diagram | null = null;
  if (a.shared.length > 0) {
    const incName = sanitizeName(o.includable?.trim() || defaultIncludableName(d));
    const old = pool.find((p) => p.diagramType === 'includable' && parseSignature(p).name.toLowerCase() === incName.toLowerCase());
    const defs = createElement('instruction', a.shared.flatMap((t) => t.text.split('\n')), k);
    includable = old
      ? { ...old, children: [...old.children, defs] }
      : { ...createDiagram('includable'), text: [incName], boxed: d.boxed, keywords: { ...k }, includeList: a.includes.slice(), children: [defs] };
    const names = new Set(a.shared.map((t) => t.name));
    const include = (x: Diagram): Diagram => ({
      ...removeTypes(x, names),
      includeList: x.includeList.some((n) => n.toLowerCase() === incName.toLowerCase()) ? x.includeList : [...x.includeList, incName],
    });
    diagram = include(diagram);
    sub = include(sub);
  }
  return { diagram, sub, includable, callId: replacement[0].id };
}

export const defaultIncludableName = (d: Diagram) => `${parseSignature(d).name}_types`;

/** Removes type definitions; an instruction that has nothing else disappears. */
function removeTypes(d: Diagram, names: ReadonlySet<string>): Diagram {
  const gone = new Set<string>();
  const cut = mapElements(d, (el) => {
    if (el.kind !== 'instruction') return el;
    const lines = logicalLines(el.text);
    const keep = lines.filter((l) => !names.has(/^\s*type\s+(\w+)\s*=/i.exec(l.text)?.[1] ?? ''));
    if (keep.length === lines.length) return el;
    if (keep.every((l) => l.text.trim() === '')) gone.add(el.id);
    return { ...el, text: keep.flatMap((l) => l.raw) };
  });
  if (gone.size === 0) return cut;
  const strip = (seq: Element[]): Element[] => (seq.some((e) => gone.has(e.id)) ? seq.filter((e) => !gone.has(e.id)) : seq);
  let out: Diagram = { ...cut, children: strip(cut.children) };
  walk(cut, (el) => { for (const s of slotsOf(el)) if (s.seq.some((e) => gone.has(e.id))) out = mapSeq(out, s.ref, strip); });
  return out;
}

