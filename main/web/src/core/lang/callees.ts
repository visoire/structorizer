// SPDX-License-Identifier: GPL-3.0-or-later
// "Edit subroutine" (desktop Diagram.editSubNSD, issues #689 and #770): which diagrams an element
// calls or includes, and the header of a subroutine that does not exist yet.
import type { Diagram, Element } from '../model/types';
import { createDiagram } from '../model/factory';
import { calledRoutine, classifyLine, parseSignature } from './analyze';
import { BUILTIN_FUNCS } from './analyser';
import { join, joinContinuedLines, splitTop, tokenize, trimToks } from './lexer';
import { isControllerRoutine } from '../exec/controllers';
import { declaredTypes, typeText } from './outsource';

/** A diagram the selection refers to; `line` is the calling text line of a subroutine. */
export interface Callee { kind: 'sub' | 'includable'; name: string; argc: number; line: string }

/** Routine called by a CALL or by an instruction that consists of one call; null for the built-in ones. */
export function calleeOf(el: Element, d: Diagram): Callee | null {
  if (el.kind !== 'call' && el.kind !== 'instruction') return null;
  const lines = joinContinuedLines(el.text).filter((l) => l.trim() !== '');
  if (lines.length !== 1) return null;
  const c = calledRoutine(lines[0], d.keywords);
  if (!c) return null;
  const sig = parseSignature(d);
  // a recursive call leads to the diagram itself
  if (d.diagramType === 'sub' && sig.name === c.name && sig.params.length === c.argc) return null;
  return { kind: 'sub', name: c.name, argc: c.argc, line: lines[0] };
}

/** Is the name reserved for a built-in function or a controller, so that no diagram should be created? */
export const isBuiltin = (c: Callee): boolean => BUILTIN_FUNCS.has(c.name.toLowerCase()) || isControllerRoutine(c.name, c.argc);

/** Diagrams included by `d`, without itself (a cyclic inclusion). */
export function includedCallees(d: Diagram): Callee[] {
  const own = d.diagramType === 'includable' ? parseSignature(d).name.toLowerCase() : null;
  return [...new Set(d.includeList)].filter((n) => n.toLowerCase() !== own)
    .map((name) => ({ kind: 'includable', name, argc: 0, line: '' }));
}

/** Open diagrams that match: for a subroutine by name and number of arguments (optional ones count). */
export function matching(c: Callee, pool: Diagram[], ignoreCase: boolean): Diagram[] {
  return pool.filter((p) => {
    if (p.diagramType !== c.kind) return false;
    const sig = parseSignature(p);
    const same = ignoreCase || c.kind === 'includable' ? sig.name.toLowerCase() === c.name.toLowerCase() : sig.name === c.name;
    if (!same || c.kind === 'includable') return same;
    const min = sig.params.filter((q) => q.def === undefined).length;
    return c.argc >= min && c.argc <= sig.params.length;
  });
}

const IDENT = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/**
 * Header of the missing subroutine: arguments that are plain variables give the parameter names
 * and types, other ones become `param1` ...; an assigned call gets a result (`???` if unknown).
 */
export function headerFor(c: Callee, caller: Diagram, pool: Diagram[]): string {
  const types = declaredTypes(caller, pool);
  const typeOf = (name: string) => typeText(types.get(name));
  const stmt = classifyLine(c.line, caller.keywords);
  const expr = stmt.t === 'assign' || stmt.t === 'call' ? stmt.expr : '';
  const toks = trimToks(tokenize(expr));
  const open = toks.findIndex((t) => t.v === '(');
  const inner = open < 0 ? [] : trimToks(toks.slice(open + 1, -1));
  const args = inner.length === 0 ? [] : splitTop(inner, ',').map(join);
  const names: string[] = [];
  const params = args.map((arg, i) => {
    const plain = IDENT.test(arg) && !/^(true|false|null)$/i.test(arg) && !names.includes(arg);
    const name = plain ? arg : `param${i + 1}`;
    names.push(name);
    const type = plain ? typeOf(arg) : '';
    return { name, type };
  });
  const typed = params.some((p) => p.type);
  const list = params.map((p) => (p.type ? `${p.name}: ${p.type}` : p.name)).join(typed ? '; ' : ', ');
  if (stmt.t !== 'assign') return `${c.name}(${list})`;
  const result = typeText(stmt.decl) || (IDENT.test(stmt.target) ? typeOf(stmt.target) : '');
  return `${c.name}(${list}): ${result || '???'}`;
}

/** The missing diagram for a callee, with the settings of the caller. */
export function newCallee(c: Callee, caller: Diagram, pool: Diagram[]): Diagram {
  return {
    ...createDiagram(c.kind === 'sub' ? 'sub' : 'includable'),
    text: [c.kind === 'sub' ? headerFor(c, caller, pool) : c.name],
    boxed: caller.boxed,
    keywords: { ...caller.keywords },
  };
}
