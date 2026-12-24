// SPDX-License-Identifier: GPL-3.0-or-later
// Base of all code generators (decision D-15: fresh generators, not a port of the Java ones).
// Every output line remembers which elements produced it, so the Code preview can
// highlight the code of the selected element (like the desktop).
import type { Case, Diagram, Element, Keywords } from '../model/types';
import { walk } from '../model/tree';
import {
  caseInfo, calledRoutine, classifyJump, classifyLine, conditionOf, forInfo, parseSignature,
  resultVariable, type BaseType, type CaseInfo, type ForInfo, type Signature, type Stmt,
} from '../lang/analyze';
import { joinContinuedLines } from '../lang/lexer';
import { parseComponentList } from '../lang/parser';
import { literalType, translateExpr, type CoreLangId, type ExprCtx, type LangId } from './expr';

export type { LangId } from './expr';

export interface LangInfo { id: LangId; name: string; ext: string }
export interface CodeLine { s: string; ids: string[] }
export interface GenResult { code: string; lines: CodeLine[]; fileName: string; lang: LangInfo }
export interface GenOptions {
  /** Other open diagrams: called subroutines and includables are taken from here. */
  pool?: Diagram[];
  involveSubroutines?: boolean;
  /** Write instructions as comments only (desktop export option). */
  instructionsAsComments?: boolean;
  /** Copy expressions and instructions without translating them (desktop "no conversion"). */
  noConversion?: boolean;
  /** BASIC: numbered lines (classic dialects). */
  lineNumbers?: boolean;
  version?: string;
}

const VERSION = '3.32-35';

// ------------------------------------------------------------------ helpers

/** `name`: a record type (`Date`) when base is unknown */
export type VarType = { base: BaseType; array: boolean; name?: string };

export function plainIdent(s: string): string | null {
  const t = s.trim();
  return /^[\p{L}_][\p{L}\p{N}_]*$/u.test(t) ? t : null;
}

// honour line continuation (trailing backslash) and multi-line type definitions, like the executor
export const joinLines = joinContinuedLines;

/** Type of a record initializer `Date{...}`: the record type itself. */
export function recordInitType(expr: string): VarType | null {
  const m = /^\s*([A-Za-z_]\w*)\s*\{/.exec(expr);
  return m ? { base: 'unknown', array: false, name: m[1] } : null;
}

export function litToType(l: ReturnType<typeof literalType>): VarType | null {
  if (!l) return null;
  if (l === 'array') return { base: 'unknown', array: true };
  return { base: l === 'bool' ? 'bool' : l, array: false };
}

/** Variables assigned in a diagram, with their best-known type (for typed languages). */
export function collectVariables(d: Diagram, exclude: Set<string>): Map<string, VarType> {
  const vars = new Map<string, VarType>();
  const note = (name: string | null, t: VarType | null, strong = false) => {
    if (!name || exclude.has(name)) return;
    const cur = vars.get(name);
    if (!cur || strong || (cur.base === 'unknown' && t && t.base !== 'unknown')) vars.set(name, t ?? cur ?? { base: 'unknown', array: false });
  };
  const counters = new Set<string>();
  const intHints = new Set<string>();
  walk(d, (el) => {
    if (el.kind === 'for') {
      const fi = forInfo(el, d.keywords);
      if (fi.var) counters.add(fi.var);
      // bounds of a counting loop are integers
      if (fi.style === 'COUNTER') for (const b of [fi.start, fi.end]) { const id = plainIdent(b); if (id) intHints.add(id); }
    }
    if (el.kind !== 'instruction' && el.kind !== 'call') return;
    for (const line of joinLines(el.text)) {
      const s = classifyLine(line, d.keywords);
      if (s.t === 'assign') {
        const name = plainIdent(s.target);
        if (s.decl) note(name, s.decl.base === 'unknown' && !s.decl.array && !s.decl.name ? recordInitType(s.expr) ?? litToType(literalType(s.expr)) : s.decl, true);
        else note(name, recordInitType(s.expr) ?? litToType(literalType(s.expr)));
      } else if (s.t === 'decl') for (const n of s.names) note(plainIdent(n), s.type, true);
      else if (s.t === 'input') for (const t of s.targets) note(plainIdent(t), null);
    }
  });
  for (const c of counters) if (!vars.has(c)) exclude.add(c);
  for (const h of intHints) {
    const v = vars.get(h);
    if (v && v.base === 'unknown' && !v.array) vars.set(h, { base: 'int', array: false });
  }
  // variables copied from int variables (tmp <- start) are ints as well
  walk(d, (el) => {
    if (el.kind !== 'instruction') return;
    for (const line of el.text) {
      const s = classifyLine(line, d.keywords);
      if (s.t !== 'assign' || s.decl) continue;
      const src = plainIdent(s.expr);
      const dst = plainIdent(s.target);
      const vt = dst ? vars.get(dst) : undefined;
      if (src && vt && vt.base === 'unknown' && vars.get(src)?.base === 'int') vars.set(dst!, { base: 'int', array: false });
    }
  });
  return vars;
}

// ------------------------------------------------------------------ base generator

export abstract class Gen {
  readonly lines: CodeLine[] = [];
  protected level = 0;
  protected ids: string[] = [];
  protected ctx: ExprCtx;
  protected k!: Keywords;
  protected d!: Diagram;
  protected sig!: Signature;
  protected resultVar: string | null = null;
  protected vars = new Map<string, VarType>();
  protected indentUnit = '    ';
  abstract readonly cmt: string;

  constructor(readonly lang: LangInfo, protected opts: GenOptions) {
    this.ctx = { lang: lang.id as CoreLangId, imports: new Set() };
  }

  protected line(s = ''): void {
    this.lines.push({ s: s === '' ? '' : this.indentUnit.repeat(this.level) + s, ids: [...this.ids] });
  }
  protected comment(s: string): void {
    // a multi-line type definition becomes one comment line per source line
    for (const l of s.split('\n')) this.line(l.trim() === '' ? this.cmt.trimEnd() : `${this.cmt}${l}`);
  }
  protected ex(e: string): string { return translateExpr(e, this.ctx); }
  /** Remember the components of 	ype X = record{...} so X{...} initializers can be translated. */
  protected learnRecordType(line: string): void {
    const m = /^\s*type\s+(\w+)\s*=\s*(?:record|struct)\s*\{([^}]*)\}?/i.exec(line);
    if (!m) return;
    (this.ctx.records ??= new Map()).set(m[1].toLowerCase(), { name: m[1], fields: parseComponentList(m[2]).map((f) => f.name) });
  }
  protected cond(lines: string[], pre: string, post: string): string { return this.ex(conditionOf(lines, pre, post, this.k)); }

  protected block(seq: Element[]): void {
    this.level++;
    if (seq.length === 0) this.emptyBlock();
    else for (const el of seq) this.element(el);
    this.level--;
  }
  protected emptyBlock(): void { /* C-like languages need nothing */ }

  protected element(el: Element): void {
    this.ids.push(el.id);
    for (const c of el.comment) if (c.trim()) this.comment(c);
    const start = this.lines.length;
    switch (el.kind) {
      case 'instruction':
      case 'call':
        for (const l of joinLines(el.text)) {
          this.learnRecordType(l);
          this.stmt(classifyLine(l, this.k));
        }
        break;
      case 'jump': this.stmt(classifyJump(el, this.k)); break;
      case 'alternative': this.genIf(this.cond(el.text, this.k.preAlt, this.k.postAlt), el.thenBranch, el.elseBranch); break;
      case 'case': this.genCase(caseInfo(el.text, this.k), el); break;
      case 'for': this.genFor(forInfo(el, this.k), el.body); break;
      case 'while': this.genWhile(this.cond(el.text, this.k.preWhile, this.k.postWhile), el.body); break;
      case 'repeat': this.genRepeat(this.cond(el.text, this.k.preRepeat, this.k.postRepeat), el.body); break;
      case 'forever': this.genForever(el.body); break;
      case 'parallel': this.genParallel(el.branches); break;
      case 'try': this.genTry(el.text[0]?.trim() || 'ex', el.tryBody, el.catchBody, el.finallyBody); break;
    }
    if (el.disabled) {
      for (let i = start; i < this.lines.length; i++) {
        const l = this.lines[i];
        const m = /^(\s*)(.*)$/.exec(l.s)!;
        l.s = `${m[1]}${this.cmt}${m[2]}`;
      }
    }
    this.ids.pop();
  }

  protected abstract stmt(s: Stmt): void;
  protected abstract genIf(c: string, t: Element[], e: Element[]): void;
  protected abstract genCase(info: CaseInfo, el: Case): void;
  protected abstract genFor(fi: ForInfo, body: Element[]): void;
  protected abstract genWhile(c: string, body: Element[]): void;
  protected abstract genRepeat(c: string, body: Element[]): void;
  protected abstract genForever(body: Element[]): void;
  protected abstract genParallel(branches: Element[][]): void;
  protected abstract genTry(v: string, t: Element[], c: Element[], f: Element[]): void;
  /** Emit a whole routine (main program or subroutine). */
  protected abstract routine(d: Diagram, isMain: boolean): void;
  protected abstract fileHeader(main: Diagram): void;
  protected fileFooter(_main: Diagram): void { /* optional */ }

  protected setDiagram(d: Diagram): void {
    this.d = d;
    this.k = d.keywords;
    this.sig = parseSignature(d);
    this.resultVar = d.diagramType === 'sub' ? resultVariable(d, this.sig.name) : null;
    const exclude = new Set(this.sig.params.map((p) => p.name));
    this.vars = collectVariables(d, exclude);
  }

  protected headerComments(main: Diagram): void {
    const sig = parseSignature(main);
    this.comment(sig.name);
    for (const c of main.comment) this.comment(c);
    this.comment(`Generated by Structorizer ${this.opts.version ?? VERSION} (Web)`);
    if (main.meta.author) this.comment(`Author: ${main.meta.author}`);
    if (main.meta.licenseName) this.comment(`License: ${main.meta.licenseName}`);
  }

  protected includedDiagrams(d: Diagram): Diagram[] {
    const pool = this.opts.pool ?? [];
    return d.includeList.map((n) => pool.find((p) => p.diagramType === 'includable' && parseSignature(p).name === n)).filter((x): x is Diagram => !!x);
  }

  /** Subroutines called (directly or indirectly) from `main` that exist in the pool. */
  protected calledSubs(main: Diagram): Diagram[] {
    if (this.opts.involveSubroutines === false) return [];
    const pool = (this.opts.pool ?? []).filter((p) => p !== main && p.diagramType === 'sub');
    const found: Diagram[] = [];
    const visit = (d: Diagram) => {
      walk(d, (el) => {
        if (el.kind !== 'call' && el.kind !== 'instruction') return;
        for (const l of joinLines(el.text)) {
          const c = calledRoutine(l, d.keywords);
          if (!c) continue;
          const sub = pool.find((p) => {
            const s = parseSignature(p);
            const min = s.params.filter((x) => x.def === undefined).length;
            return s.name === c.name && c.argc >= min && c.argc <= s.params.length;
          });
          if (sub && !found.includes(sub)) { found.push(sub); visit(sub); }
        }
      });
    };
    visit(main);
    return found;
  }

  generate(main: Diagram): GenResult {
    const subs = main.diagramType === 'sub' ? [] : this.calledSubs(main).reverse();
    // the body first (imports are only known afterwards), then assemble
    const bodyGen = this.fork();
    for (const s of subs) bodyGen.routine(s, false);
    bodyGen.routine(main, main.diagramType !== 'sub');
    bodyGen.ctx.imports.forEach((i) => this.ctx.imports.add(i));
    this.fileHeader(main);
    this.lines.push(...bodyGen.lines);
    this.fileFooter(main);
    const name = parseSignature(main).name;
    return {
      code: this.lines.map((l) => l.s).join('\n') + '\n',
      lines: this.lines,
      fileName: `${name}.${this.lang.ext}`,
      lang: this.lang,
    };
  }

  protected abstract fork(): Gen;

  /** INPUT/OUTPUT helpers. */
  protected typeOf(name: string): VarType {
    return this.vars.get(name) ?? { base: 'unknown', array: false };
  }

  /** inc(x) / dec(x, n) as statement */
  protected incDec(expr: string): { target: string; delta: string } | null {
    const m = /^\s*(inc|dec)\s*\(\s*([^,()]+?)\s*(?:,\s*(.+?))?\s*\)\s*$/i.exec(expr);
    if (!m) return null;
    const delta = m[3] ? this.ex(m[3]) : '1';
    return { target: m[2], delta: m[1].toLowerCase() === 'inc' ? delta : `-(${delta})` };
  }
}
