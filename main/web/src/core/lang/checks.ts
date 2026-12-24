// SPDX-License-Identifier: GPL-3.0-or-later
// Analyser checks A10 to A34: names, syntax, structure, types, imports, conventions and guided tours.
// The data flow checks A01 to A09 are in analyser.ts. `desktop` is the number of the same check in
// Structorizer Desktop (Root.java, AnalyserPreferences.java).
import { CONTROLLERS } from '../exec/controllers';
import type { Case, Diagram, Element, For, Keywords, Parallel } from '../model/types';
import { slotsOf, walk } from '../model/tree';
import { calledRoutine, caseInfo, conditionOf, forInfo, parseSignature, resultVariable, startsWithKw, type TypeInfo } from './analyze';
import type { AnalyserFinding, FindingSeverity } from './analyser';
import { indexTop, joinContinuedLines, nonWs, splitTop, tokenize } from './lexer';
import { getElementAst, type Expr, type LValue, type StmtNode } from './parser';
import { reservedIn, STRUCTORIZER_WORDS } from './reserved';

export type CheckGroup = 'algorithmic' | 'syntax' | 'naming' | 'tutoring';
export interface CheckInfo { code: string; desktop: number | null; group: CheckGroup; on: boolean }

const c = (code: string, desktop: number | null, group: CheckGroup, on = true): CheckInfo => ({ code, desktop, group, on });

/** All checks in the order of the preferences dialog, with the default state of the desktop version. */
export const CHECKS: readonly CheckInfo[] = [
  c('A01', null, 'algorithmic'), c('A02', 3, 'algorithmic'), c('A17', 11, 'algorithmic'), c('A05', 22, 'algorithmic'), c('A23', 24, 'algorithmic'),
  c('A15', 8, 'algorithmic'), c('A07', 4, 'algorithmic'), c('A26', 29, 'algorithmic'), c('A24', 27, 'algorithmic'), c('A25', 28, 'algorithmic'),
  c('A03', 1, 'algorithmic'), c('A06', 14, 'algorithmic'), c('A04', 2, 'algorithmic'),
  c('A22', 20, 'algorithmic'), c('A08', 13, 'algorithmic'), c('A09', 15, 'algorithmic'), c('A29', 23, 'algorithmic'), c('A28', 33, 'algorithmic', false),
  c('A20', 16, 'algorithmic'), c('A21', 17, 'algorithmic'),
  c('A19', 30, 'syntax'), c('A18', 31, 'syntax'),
  c('A10', 7, 'naming'), c('A14', 9, 'naming'), c('A11', 18, 'naming'), c('A12', 19, 'naming'), c('A13', 21, 'naming'), c('A27', 32, 'naming', false),
  c('A30', 5, 'naming', false), c('A31', 6, 'naming', false), c('A32', 12, 'naming', false), c('A16', 10, 'naming'),
  c('A34', 26, 'tutoring', false), c('A33', 25, 'tutoring', false),
];

/** State of the hello-world tour: 1 run, 2 save, 3 export code, 4 export picture, 5 finished. */
export interface CheckOptions {
  /** Checks that differ from their default state: code -> on/off. */
  checks?: Record<string, boolean>;
  tourStep?: number;
}

export const isCheckOn = (code: string, o: CheckOptions = {}): boolean =>
  o.checks?.[code] ?? CHECKS.find((x) => x.code === code)?.on ?? true;

const IDENT = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const ASCII_IDENT = /^[A-Za-z_]\w*$/;

const rootOf = (lv: LValue): string => (lv.t === 'var' ? lv.name : rootOf(lv.target));

export function visitExpr(e: Expr | undefined, fn: (x: Expr) => void): void {
  if (!e) return;
  fn(e);
  switch (e.t) {
    case 'unary': visitExpr(e.arg, fn); break;
    case 'binary': visitExpr(e.left, fn); visitExpr(e.right, fn); break;
    case 'call': e.args.forEach((a) => visitExpr(a, fn)); break;
    case 'index': visitExpr(e.target, fn); visitExpr(e.index, fn); break;
    case 'member': visitExpr(e.target, fn); break;
    case 'array': e.items.forEach((a) => visitExpr(a, fn)); break;
    case 'record': e.fields.forEach((f) => visitExpr(f.value, fn)); break;
  }
}

const lvalueExpr = (lv: LValue): Expr =>
  lv.t === 'var' ? { t: 'id', name: lv.name }
    : lv.t === 'index' ? { t: 'index', target: lvalueExpr(lv.target), index: lv.index }
      : { t: 'member', target: lvalueExpr(lv.target), field: lv.field };

function stmtExprs(s: StmtNode): Expr[] {
  switch (s.t) {
    case 'assign': return [lvalueExpr(s.target), s.expr];
    case 'input': return s.targets.map(lvalueExpr);
    case 'output': return s.exprs;
    case 'call': return [s.expr];
    case 'return': case 'exit': case 'throw': return s.expr ? [s.expr] : [];
    default: return [];
  }
}

/** All expressions of one element (not of its children). */
function elementExprs(el: Element, k: Keywords): Expr[] {
  const ast = getElementAst(el, k);
  return [...ast.stmts.flatMap(stmtExprs), ...(ast.condition ? [ast.condition] : [])];
}

/** Variables an element itself sets or declares. */
function definedBy(el: Element, k: Keywords): string[] {
  if (el.kind === 'for') { const v = forInfo(el as For, k).var; return v ? [v] : []; }
  if (el.kind === 'try') { const v = el.text[0]?.trim(); return v ? [v] : []; }
  if (el.kind !== 'instruction' && el.kind !== 'call') return [];
  const out: string[] = [];
  for (const s of getElementAst(el, k).stmts) {
    if (s.t === 'assign') out.push(rootOf(s.target));
    else if (s.t === 'decl') out.push(...s.names.map((n) => n.replace(/\[.*$/, '').trim()));
    else if (s.t === 'input') out.push(...s.targets.map(rootOf));
  }
  return [...new Set(out)];
}

/** Does the flow never go past this element? */
function endsFlow(el: Element, k: Keywords): boolean {
  if (el.disabled) return false;
  if (el.kind === 'jump') return true;
  if (el.kind === 'alternative') return seqEnds(el.thenBranch, k) && seqEnds(el.elseBranch, k);
  if (el.kind === 'forever') return !leavesLoop(el.body, k, 1);
  return false;
}
const seqEnds = (seq: Element[], k: Keywords) => seq.some((e) => endsFlow(e, k));

/** Is there a leave in `seq` that ends the loop `depth` levels up? */
function leavesLoop(seq: Element[], k: Keywords, depth: number): boolean {
  return seq.some((el) => {
    if (el.disabled) return false;
    const st = el.kind === 'jump' || el.kind === 'instruction' ? getElementAst(el, k).stmts.find((s) => s.t === 'leave') : undefined;
    if (st?.t === 'leave' && st.levels >= depth) return true;
    const loop = el.kind === 'for' || el.kind === 'while' || el.kind === 'repeat' || el.kind === 'forever';
    return slotsOf(el).some((s) => leavesLoop(s.seq, k, depth + (loop ? 1 : 0)));
  });
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

function bracketProblem(line: string): string | null {
  const open: string[] = [];
  for (const tok of tokenize(line)) {
    if (tok.k === 'str') continue;
    for (const ch of tok.v) {
      if (PAIRS[ch]) open.push(PAIRS[ch]);
      else if (ch === ')' || ch === ']' || ch === '}') {
        const want = open.pop();
        if (!want) return `There is a closing "${ch}" without an opening bracket`;
        if (want !== ch) return `There is a closing "${ch}" where "${want}" is expected`;
      }
    }
  }
  return open.length ? `"${open[open.length - 1]}" is missing` : null;
}

interface TypeTable { records: Map<string, { name: string; type: TypeInfo }[]>; names: Set<string>; vars: Map<string, string> }

function collectTypes(d: Diagram, into: TypeTable): void {
  walk(d, (el) => {
    if (el.kind !== 'instruction') return;
    for (const s of getElementAst(el, d.keywords).stmts) {
      if (s.t === 'typedef') { into.records.set(s.name, s.fields); into.names.add(s.name); }
      else if (s.t === 'enumdef') into.names.add(s.name);
    }
  });
}

/** Runs the checks A10 to A34. */
export function structuralChecks(d: Diagram, pool: Diagram[], o: CheckOptions): AnalyserFinding[] {
  const out: AnalyserFinding[] = [];
  const add = (code: string, severity: FindingSeverity, elementId: string, message: string) => out.push({ code, severity, elementId, message });
  const on = (code: string) => isCheckOn(code, o);
  const k = d.keywords;
  const same = (a: string, b: string) => (k.ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b);
  const sig = parseSignature(d);
  const head = d.text.join(' ').trim();
  const isSub = d.diagramType === 'sub';

  // ---------------------------------------------------------------- header: A10, A14, A22, A31, A32
  const rawName = head.split('(')[0].trim();
  if (head !== '' && head !== '???') {
    if (/\s/.test(rawName) && !head.includes('(')) {
      add('A10', 'warning', d.id, `Diagram names should not contain blanks, better put underscores between the words: "${rawName}".`);
    } else {
      const words = rawName.split(/\s+/);
      const name = words[words.length - 1];
      if (!IDENT.test(name)) add('A10', 'warning', d.id, `"${name}" is not a valid name for a program or routine.`);
      else if (!ASCII_IDENT.test(name)) add('A10', 'hint', d.id, `Identifier "${name}" contains non-ASCII letters; this should better be avoided.`);
      if (name !== name.toUpperCase()) add('A31', 'hint', d.id, `The program name "${name}" must be written in uppercase.`);
    }
  }
  if (isSub && !/\(.*\)/.test(head)) add('A22', 'warning', d.id, 'A subroutine header must have a (possibly empty) parameter list within parentheses.');
  if (!isSub && head.includes('(')) add('A22', 'warning', d.id, `A diagram of type ${d.diagramType} should not have a parameter list. Change its type to subroutine?`);
  if (isSub) {
    const firstDef = sig.params.findIndex((p) => p.def !== undefined);
    if (firstDef >= 0 && sig.params.slice(firstDef).some((p) => p.def === undefined)) {
      add('A22', 'warning', d.id, 'Parameters with default must be placed contiguously at the parameter list end.');
    }
    for (const p of sig.params) {
      if (!IDENT.test(p.name)) add('A10', 'warning', d.id, `"${p.name}" is not a valid name for a parameter.`);
      if (!/^p[A-Z0-9_]+$/.test(p.name)) add('A32', 'hint', d.id, `The parameter "${p.name}" must start with the letter "p" followed by only uppercase letters.`);
    }
  }

  // ---------------------------------------------------------------- names: A10 to A14, A27, A30
  const known = new Map<string, Set<string>>(); // lower case -> spellings so far
  const reported = new Set<string>();
  const checkName = (name: string, id: string) => {
    if (!IDENT.test(name)) {
      if (name && !name.includes('.')) add('A10', 'warning', id, `"${name}" is not a valid name for a variable or constant.`);
      return;
    }
    const low = name.toLowerCase();
    const spellings = known.get(low) ?? new Set<string>();
    const others = [...spellings].filter((x) => x !== name);
    spellings.add(name);
    known.set(low, spellings);
    if (reported.has(name)) return;
    reported.add(name);
    if (others.length) add('A11', 'warning', id, `Variable "${name}" may be confused with variable(s) "${others.join('", "')}" in case-indifferent languages.`);
    if (!ASCII_IDENT.test(name)) add('A10', 'hint', id, `Identifier "${name}" contains non-ASCII letters; this should better be avoided.`);
    if (STRUCTORIZER_WORDS.has(name)) add('A12', 'warning', id, `Variable name "${name}" is reserved in Structorizer and is likely to cause trouble on execution.`);
    else {
      const langs = reservedIn(name);
      if (langs.length) add('A12', 'hint', id, `Variable name "${name}" may collide with reserved names in languages like ${langs.join(', ')}.`);
    }
    if (name === 'I' || name === 'l' || name === 'O') {
      add('A13', 'hint', id, 'Variable names I (upper-case i), l (lower-case L), and O (upper-case o) are hard to distinguish from each other, 1, or 0.');
    }
    const ctrl = CONTROLLERS.filter((x) => [0, 1, 2, 3].some((n) => x.provides(name, n)));
    if (ctrl.length) add('A27', 'hint', id, `Variable name "${name}" may collide with a routine name in controller(s) ${ctrl.map((x) => x.title).join(', ')} on code generation.`);
    if (name !== name.toUpperCase() && !/^p[A-Z0-9_]+$/.test(name)) add('A30', 'hint', id, `The variable "${name}" must be written in uppercase.`);
    // a function may assign its result to its own name
    if (same(name, sig.name) && !(isSub && resultVariable(d, sig.name) === name)) {
      add('A14', 'warning', id, `Your program ("${sig.name}") may not share its name with a variable or parameter.`);
    }
  };
  if (isSub) for (const p of sig.params) checkName(p.name, d.id);

  // ---------------------------------------------------------------- types: A23 (with included diagrams)
  const types: TypeTable = { records: new Map(), names: new Set(), vars: new Map() };
  const included = (names: string[], seen: Set<string>): Diagram[] => names.flatMap((n) => {
    const inc = pool.find((p) => p.diagramType === 'includable' && same(parseSignature(p).name, n));
    if (!inc || seen.has(n)) return [];
    seen.add(n);
    return [inc, ...included(inc.includeList, seen)];
  });
  const incs = included(d.includeList, new Set());
  for (const inc of incs) collectTypes(inc, types);
  const importedTypes = new Set(types.names);
  const knownType = (ty: TypeInfo) => !ty.name || types.names.has(ty.name);
  const declareVar = (name: string, ty: TypeInfo | undefined, id: string) => {
    if (!ty) return;
    if (!knownType(ty)) add('A23', 'warning', id, `Underlying type "${ty.name}" is undefined or unknown.`);
    else if (ty.name && types.records.has(ty.name) && !ty.array) types.vars.set(name, ty.name);
  };
  if (isSub) { /* parameter types may come from the caller's includes: only remember them */
    for (const p of sig.params) if (p.type.name && types.records.has(p.type.name) && !p.type.array) types.vars.set(p.name, p.type.name);
  }
  /** Record type of an expression, as far as it is declared. */
  const recordOf = (e: Expr): string | undefined => {
    if (e.t === 'id') return types.vars.get(e.name);
    if (e.t === 'member') {
      const r = recordOf(e.target);
      const f = r ? types.records.get(r)?.find((x) => x.name === e.field) : undefined;
      return f?.type.name && !f.type.array && types.records.has(f.type.name) ? f.type.name : undefined;
    }
    return undefined;
  };
  const checkTypes = (e: Expr, id: string) => visitExpr(e, (x) => {
    if (x.t === 'member') {
      const r = recordOf(x.target);
      const fields = r ? types.records.get(r) : undefined;
      if (fields && !fields.some((f) => same(f.name, x.field))) add('A23', 'error', id, `Record type "${r}" has no component "${x.field}".`);
    } else if (x.t === 'record' && x.typeName) {
      const fields = types.records.get(x.typeName);
      if (!fields) add('A23', 'error', id, `There is no defined record type "${x.typeName}".`);
      else {
        for (const f of x.fields) if (f.name && !/^\d+$/.test(f.name) && !fields.some((y) => same(y.name, f.name))) add('A23', 'error', id, `Record type "${x.typeName}" has no component "${f.name}".`);
        const given = new Set(x.fields.map((f) => f.name));
        const positional = x.fields.every((f) => !fields.some((y) => y.name === f.name));
        const missing = positional ? fields.slice(x.fields.length) : fields.filter((f) => !given.has(f.name));
        for (const f of missing) add('A23', 'hint', id, `Record component "${f.name}" will not be initialized.`);
      }
    }
  });
  const checkTypedef = (line: string, s: StmtNode, id: string) => {
    if (s.t !== 'typedef' && s.t !== 'enumdef') return;
    const m = /^type\s+(\S+?)\s*=\s*(.*)$/is.exec(line.trim());
    const body = m?.[2] ?? '';
    const alias = !/^(record|struct|enum)\b/i.test(body);
    if (!m || (!alias && !/^\w+\s*\{[^]*\}\s*;?$/.test(body))) { add('A23', 'error', id, `Type definition "${line.trim().slice(0, 40)}" is malformed.`); return; }
    if (!IDENT.test(m[1]) || types.names.has(m[1]) || known.has(m[1].toLowerCase())) add('A23', 'error', id, `Type name "${m[1]}" is illegal or colliding with another identifier.`);
    const comps = s.t === 'typedef' ? s.fields.map((f) => f.name) : s.items.map((i) => i.name);
    const seen = new Set<string>();
    for (const n of comps) {
      if (!IDENT.test(n) || seen.has(n)) add('A23', 'error', id, `Component name "${n}" is illegal or duplicate.`);
      seen.add(n);
    }
    types.names.add(m[1]);
    if (s.t === 'typedef') {
      for (const f of s.fields) if (!knownType(f.type)) add('A23', 'warning', id, `Underlying type "${f.type.name}" is undefined or unknown.`);
      if (!alias) types.records.set(m[1], s.fields);
    }
  };

  // ---------------------------------------------------------------- lines of instructions: A15 to A19, A28
  const declared = new Set<string>();
  const checkLines = (el: Element) => {
    const seen = { input: false, output: false, assign: false, konst: false, type: false };
    const ast = getElementAst(el, k).stmts;
    const lines = joinContinuedLines(el.text).filter((l) => l.trim() !== '');
    lines.forEach((line, i) => {
      const s = ast[i];
      if (!s) return;
      const toks = nonWs(tokenize(line));
      const isReturn = s.t === 'return';
      const isCall = toks[0]?.k === 'id' && toks[1]?.v === '(';
      if (s.t === 'input') seen.input = true;
      else if (s.t === 'output') seen.output = true;
      else if (s.t === 'assign') { if (s.isConst) seen.konst = true; else seen.assign = true; }
      else if (s.t === 'typedef' || s.t === 'enumdef') { seen.type = true; checkTypedef(line, s, el.id); return; }

      // A17: "==" (or a lonely "=") where an assignment is meant, or an assignment behind return
      const compares = toks.some((x) => x.v === '==') || (s.t === 'call' && indexTop(tokenize(line), '=') > 0);
      if ((s.t === 'call' && compares && !isCall) || (isReturn && toks.some((x) => x.v === '<-' || x.v === ':='))) {
        add('A17', 'warning', el.id, `You probably made an assignment error. Please check this instruction: "${line.trim()}"`);
      }

      // A18: declarations
      const word = toks[0]?.v.toLowerCase();
      if ((word === 'var' || word === 'dim') && toks[0].k === 'id') {
        const sep = word === 'var' ? ':' : 'as';
        if (!toks.some((x) => x.v.toLowerCase() === sep)) {
          add('A18', 'error', el.id, `A declaration starting with "${toks[0].v}" must contain "${sep}", followed by a type specification.`);
        }
        const assign = toks.findIndex((x) => x.v === '<-' || x.v === ':=');
        const names = splitTop(toks.slice(1, toks.findIndex((x) => x.v.toLowerCase() === sep) < 0 ? undefined : toks.findIndex((x) => x.v.toLowerCase() === sep)), ',');
        if (assign >= 0 && names.length !== 1) add('A18', 'error', el.id, `For an initialization, the declaration list must contain exactly ONE variable, not ${names.length}.`);
      }
      if (s.t === 'decl' || (s.t === 'assign' && s.decl)) {
        const names = s.t === 'decl' ? s.names : [rootOf(s.target)];
        for (const raw of names) {
          const n = raw.replace(/\[.*$/, '').trim();
          if (!IDENT.test(n)) add('A18', 'error', el.id, `This declaration item is no identifier: "${raw}".`);
          else if (declared.has(n)) add('A18', 'warning', el.id, `Attempt to re-declare the existing variable "${n}".`);
          declared.add(n);
          const size = /\[([^\]]*)\]/.exec(raw)?.[1].trim();
          if (size && /^-?[\d.]+$/.test(size) && !/^[1-9]\d*$/.test(size)) add('A18', 'warning', el.id, `The array dimension "${size}" is not an integer constant > 0.`);
          declareVar(n, s.t === 'decl' ? s.type : s.decl, el.id);
        }
      } else if (s.t === 'assign' && s.expr.t === 'record' && s.expr.typeName && s.target.t === 'var') types.vars.set(s.target.name, s.expr.typeName);

      // A28: the integer procedures of the Turtleizer
      if (s.t === 'call' && /^(fd|bk)$/i.test(s.name)) {
        const better = s.name.toLowerCase() === 'fd' ? 'forward' : 'backward';
        add('A28', 'hint', el.id, `Turtleizer routine "${s.name}" uses a simplified coordinate model, drawings may degrade. Consider "${better}" instead.`);
      }
    });
    const mix = seen.type && (seen.konst || seen.input || seen.output || seen.assign) ? 'mix type definitions with other instructions'
      : seen.konst && (seen.input || seen.output || seen.assign) ? 'mix constant definitions with other instructions'
        : seen.input && seen.output && seen.assign ? 'contain input/output instructions and assignments'
          : seen.input && seen.output ? 'contain input and output instructions'
            : seen.input && seen.assign ? 'contain input instructions and assignments'
              : seen.output && seen.assign ? 'contain output instructions and assignments' : null;
    if (mix) add('A16', 'hint', el.id, `A single instruction element should not ${mix}.`);
  };

  // ---------------------------------------------------------------- CASE: A24 to A26
  const checkCase = (el: Case) => {
    const ci = caseInfo(el.text, k);
    const enumItems = new Set<string>();
    for (const x of [d, ...incs]) walk(x, (e) => {
      if (e.kind !== 'instruction') return;
      for (const s of getElementAst(e, x.keywords).stmts) {
        if (s.t === 'enumdef') s.items.forEach((i) => enumItems.add(i.name));
        else if (s.t === 'assign' && s.isConst) enumItems.add(rootOf(s.target));
      }
    });
    const all = new Set<string>();
    const doubles = new Set<string>();
    let bad: string | null = null;
    for (const b of ci.branches) for (const v of b.values ?? []) {
      if (all.has(v)) doubles.add(v);
      all.add(v);
      if (!/^[+-]?(\d+|0x[\da-f]+)$/i.test(v) && !/^'(\\?.)'$/.test(v) && !enumItems.has(v)) bad ??= v;
    }
    if (bad !== null) add('A24', 'hint', el.id, `Some CASE selector items (e.g. "${bad}") don't seem to be integer constants.`);
    if (doubles.size) add('A25', 'error', el.id, `There are multiple (conflicting) selector items (${[...doubles].join(', ')}) in the CASE element.`);
    if (types.vars.has(ci.discriminator.trim())) add('A26', 'error', el.id, `The choice value "${ci.discriminator}" is of a structured type and hence unsuited for CASE.`);
  };

  // ---------------------------------------------------------------- jumps: A20
  const jumpWords = [k.preLeave, k.preReturn, k.preExit, k.preThrow];
  const checkJump = (el: Element, loops: number, inParallel: boolean) => {
    const lines = el.text.filter((l) => l.trim() !== '');
    const line = lines[0]?.trim() ?? '';
    const s = getElementAst(el, k).stmts[0];
    if (lines.length > 1 || (line !== '' && !jumpWords.some((w) => startsWithKw(line, w, k)) && !/^(exit|break)\b/i.test(line))) {
      add('A20', 'error', el.id, `A jump element may be empty or start with one of ${jumpWords.map((w) => `"${w.trim()}"`).join(', ')}, possibly followed by an argument.`);
      return;
    }
    if (s?.t === 'leave') {
      const arg = startsWithKw(line, k.preLeave, k) ? line.slice(k.preLeave.trim().length).trim() : '';
      if (arg !== '' && !/^\d+$/.test(arg)) add('A20', 'error', el.id, `Illegal argument for a "${k.preLeave.trim()}" jump (must be an integer constant).`);
      else if (s.levels > loops) {
        if (inParallel) add('A20', 'error', el.id, `You must not directly jump (${k.preReturn.trim()}, ${k.preLeave.trim()}) out of a parallel thread.`);
        else add('A20', 'error', el.id, `Cannot leave or break more loop levels than being nested in (${loops}).`);
      }
    } else if (s?.t === 'return' && inParallel) {
      add('A20', 'error', el.id, `You must not directly jump (${k.preReturn.trim()}, ${k.preLeave.trim()}) out of a parallel thread.`);
    } else if (s?.t === 'exit' && s.expr && s.expr.t !== 'id' && !(s.expr.t === 'num' && s.expr.isInt)) {
      add('A20', 'hint', el.id, `The argument for this "${k.preExit.trim()}" jump might be unsuited (should be an integer value).`);
    }
  };

  // ---------------------------------------------------------------- parallel threads: A21
  const checkParallel = (el: Parallel) => {
    const set = new Map<string, Set<number>>();
    const used = new Map<string, Set<number>>();
    el.branches.forEach((b, i) => {
      const visit = (e: Element) => {
        if (e.disabled) return;
        for (const v of definedBy(e, k)) set.set(v, (set.get(v) ?? new Set()).add(i));
        for (const x of elementExprs(e, k)) visitExpr(x, (y) => { if (y.t === 'id') used.set(y.name, (used.get(y.name) ?? new Set()).add(i)); });
        for (const slot of slotsOf(e)) slot.seq.forEach(visit);
      };
      b.forEach(visit);
    });
    for (const [name, writers] of set) {
      if (new Set([...writers, ...(used.get(name) ?? [])]).size > 1) {
        add('A21', 'warning', el.id, `Consistency risk due to concurrent access to variable "${name}" by several parallel threads.`);
      }
    }
  };

  // ---------------------------------------------------------------- walk
  const visitSeq = (seq: Element[], loops: number, inParallel: boolean, top: boolean) => {
    let dead = false;
    seq.forEach((el, i) => {
      if (el.disabled) return;
      if (dead) { add('A20', 'warning', el.id, 'Element not reachable (because of jumps or endless loops).'); dead = false; }
      joinContinuedLines(el.text).forEach((l, n) => {
        const p = bracketProblem(l);
        if (p) add('A19', 'error', el.id, `${p} in line ${n + 1}.`);
      });
      if (el.kind === 'instruction' || el.kind === 'call') {
        checkLines(el);
        for (const s of getElementAst(el, k).stmts) {
          const last = top && i === seq.length - 1 && s === getElementAst(el, k).stmts.at(-1);
          if (s.t === 'return' && !last) add('A20', 'warning', el.id, `A "${k.preReturn.trim()}" instruction, unless at final position, must form a jump element.`);
          else if (s.t === 'leave' || s.t === 'exit') add('A20', 'warning', el.id, `A "${k.preLeave.trim()}" or "${k.preExit.trim()}" instruction is only allowed as jump element.`);
        }
        if (el.kind === 'call') {
          for (const l of joinContinuedLines(el.text)) {
            if (l.trim() && !calledRoutine(l, k)) add('A09', 'warning', el.id, 'The CALL has not the form "[ <var> <- ] <routine_name>(<arg_list>)".');
          }
        }
      } else if (el.kind === 'jump') checkJump(el, loops, inParallel);
      else if (el.kind === 'case') checkCase(el);
      else if (el.kind === 'parallel') checkParallel(el);
      if (el.kind === 'alternative' || el.kind === 'while' || el.kind === 'repeat') {
        const [pre, post] = el.kind === 'alternative' ? [k.preAlt, k.postAlt] : el.kind === 'while' ? [k.preWhile, k.postWhile] : [k.preRepeat, k.postRepeat];
        const cond = nonWs(tokenize(conditionOf(el.text, pre, post, k)));
        if (cond.some((x) => x.v === '<-' || x.v === ':=')) add('A15', 'error', el.id, 'It is not allowed to make an assignment inside a condition.');
        if (el.kind === 'alternative' && el.thenBranch.length === 0 && el.elseBranch.length > 0) {
          add('A07', 'warning', el.id, 'You are not allowed to use an IF statement with an empty TRUE block.');
        }
      }
      for (const n of definedBy(el, k)) checkName(n, el.id);
      for (const e of elementExprs(el, k)) checkTypes(e, el.id);
      const loop = el.kind === 'for' || el.kind === 'while' || el.kind === 'repeat' || el.kind === 'forever';
      for (const slot of slotsOf(el)) visitSeq(slot.seq, el.kind === 'parallel' ? 0 : loops + (loop ? 1 : 0), inParallel || el.kind === 'parallel', false);
      if (endsFlow(el, k)) dead = true;
    });
  };
  visitSeq(d.children, 0, false, true);

  // ---------------------------------------------------------------- imports: A29
  const localNames = new Set(reported);
  const chain = (x: Diagram, path: string[]): string | null => {
    for (const n of x.includeList) {
      if (path.some((p) => same(p, n))) return n;
      const inc = pool.find((p) => p.diagramType === 'includable' && same(parseSignature(p).name, n));
      const hit = inc && chain(inc, [...path, n]);
      if (hit) return hit;
    }
    return null;
  };
  const cyclic = d.includeList.length ? chain(d, d.diagramType === 'includable' ? [sig.name] : []) : null;
  if (cyclic) add('A29', 'error', d.id, `Import of diagram "${cyclic}" is recursive.`);
  const doneIncludes = new Set<string>();
  for (const n of d.includeList) {
    const found = pool.filter((p) => p.diagramType === 'includable' && same(parseSignature(p).name, n));
    if (found.length > 1) add('A29', 'warning', d.id, `More than one includable diagram with the name "${n}" found.`);
    if (doneIncludes.has(n)) add('A29', 'hint', d.id, `The import of "${n}" will be ignored here because the diagram had already been imported.`);
    doneIncludes.add(n);
    const inc = found[0];
    if (!inc) continue;
    let returns = false;
    walk(inc, (el) => {
      if (getElementAst(el, inc.keywords).stmts.some((s) => s.t === 'return')) returns = true;
      for (const v of definedBy(el, inc.keywords)) {
        const declaredHere = [...declared].includes(v);
        if (declaredHere && localNames.has(v)) { add('A29', 'warning', d.id, `Name conflict between the local and the imported variable or constant "${v}".`); localNames.delete(v); }
      }
    });
    if (returns) add('A29', 'warning', d.id, `Diagram "${n}" is rather unsuited for an import as it makes use of return.`);
  }
  walk(d, (el) => {
    if (el.kind !== 'instruction') return;
    for (const s of getElementAst(el, k).stmts) {
      if ((s.t === 'typedef' || s.t === 'enumdef') && importedTypes.has(s.name)) add('A29', 'warning', el.id, `There is a name conflict between the local and the imported type definition "${s.name}".`);
    }
  });

  // ---------------------------------------------------------------- guided tours: A33, A34
  if (on('A34')) helloTour(d, o.tourStep ?? 1, add);
  else if (on('A33')) firstSteps(d, add);
  return out;
}

type Add = (code: string, severity: FindingSeverity, elementId: string, message: string) => void;

function ioFlags(d: Diagram) {
  const has = { input: false, output: false, assign: false };
  walk(d, (el) => {
    if (el.kind !== 'instruction' && el.kind !== 'call') return;
    for (const s of getElementAst(el, d.keywords).stmts) {
      if (s.t === 'input') has.input = true;
      else if (s.t === 'output') has.output = true;
      else if (s.t === 'assign') has.assign = true;
    }
  });
  return has;
}

/** Input, processing, output: hints for the first program (desktop check 25). */
function firstSteps(d: Diagram, add: Add): void {
  const k = d.keywords;
  if (d.children.length === 0) {
    add('A33', 'hint', d.id, d.diagramType === 'program'
      ? `Select the diagram centre and place a first element, e.g. an input instruction like "${k.input.trim()} x".`
      : d.diagramType === 'sub' ? 'Select the diagram centre and place a first element, e.g. an instruction.'
        : 'Select the diagram centre and place e.g. an instruction with a type or constant definition.');
    return;
  }
  if (d.diagramType !== 'program') return;
  const has = ioFlags(d);
  const first = d.children[0].id;
  if (!has.input) add('A33', 'hint', first, `You might want to input data, e.g. with an instruction like "${k.input.trim()} x" before this element.`);
  else if (!has.output) add('A33', 'hint', d.children[d.children.length - 1].id, `You might want to print results, e.g. with an instruction like "${k.output.trim()} y" after this element.`);
  else if (!has.assign) add('A33', 'hint', first, 'You might want to place some processing instruction like "y <- 15.5 * x + 7.9" between input and output.');
}

/** The "hello world" tour (desktop check 26); the UI raises `step` when the user did what a hint asks for. */
function helloTour(d: Diagram, step: number, add: Add): void {
  if (!ioFlags(d).output) {
    add('A34', 'hint', d.id, `Select the diagram centre, double-click, press Enter or F5, and put in the instruction text: ${d.keywords.output.trim()} "Hello world!"`);
    return;
  }
  const hint = [
    'Now you may test your diagram: Debug > Executor.',
    'Now you may save your diagram: File > Save.',
    'Now you may export your diagram to some programming language: File > Export > Code.',
    'Now you may export your diagram as graphics file: File > Export > Picture.',
  ][Math.max(1, step) - 1];
  if (hint) add('A34', 'hint', d.id, hint);
}
