// SPDX-License-Identifier: GPL-3.0-or-later
// Relations between open diagrams: who calls or includes whom, which references are missing and which
// signatures are ambiguous (desktop arranger/Surface: findRoutinesBySignature, expandRootSet).
import { isControllerRoutine } from '../exec/controllers';
import { BUILTIN_FUNCS } from '../lang/analyser';
import { calledRoutine, parseSignature } from '../lang/analyze';
import { joinContinuedLines } from '../lang/lexer';
import type { Diagram, Element } from '../model/types';
import { slotsOf } from '../model/tree';

/** An open diagram with the names of its groups. */
export interface DocRef { id: string; diagram: Diagram; groups?: readonly string[] }

export type EdgeKind = 'call' | 'include';
/** `from` calls or includes `to`. */
export interface DependencyEdge { from: string; to: string; kind: EdgeKind }
/** A called subroutine or an includable that is not open. */
export interface MissingRef { signature: string; kind: EdgeKind; from: string[] }
export interface Dependencies { edges: DependencyEdge[]; missing: MissingRef[] }

interface Head { name: string; min: number; max: number }
const heads = new WeakMap<Diagram, Head>();
/** Name and accepted argument counts (diagrams are immutable, so the result can be kept). */
function headOf(d: Diagram): Head {
  let h = heads.get(d);
  if (!h) {
    const sig = parseSignature(d);
    h = { name: sig.name, min: sig.params.filter((p) => p.def === undefined).length, max: sig.params.length };
    heads.set(d, h);
  }
  return h;
}

/** `name(2)`, `name(1-2)` with default values, or only the name of a program or includable (desktop getSignatureString). */
export function signatureText(d: Diagram): string {
  const h = headOf(d);
  if (d.diagramType !== 'sub') return h.name;
  return `${h.name}(${h.min === h.max ? h.max : `${h.min}-${h.max}`})`;
}

interface Reference { kind: EdgeKind; name: string; argc: number; strict: boolean }
const references = new WeakMap<Diagram, Reference[]>();

/** Everything a diagram refers to. Disabled elements are not executed, so they do not count (like the desktop). */
function referencesOf(d: Diagram): Reference[] {
  const known = references.get(d);
  if (known) return known;
  const out: Reference[] = d.includeList.filter((n) => n.trim()).map((n) => ({ kind: 'include', name: n.trim(), argc: -1, strict: true }));
  const visit = (seq: Element[]) => {
    for (const el of seq) {
      if (el.disabled) continue;
      if (el.kind === 'instruction' || (el.kind === 'call' && !el.isMethodDeclaration)) {
        for (const line of joinContinuedLines(el.text)) {
          const c = calledRoutine(line, d.keywords);
          // an instruction may be a call of a built-in or controller routine: it is never reported as missing
          if (c) out.push({ kind: 'call', name: c.name, argc: c.argc, strict: el.kind === 'call' && !BUILTIN_FUNCS.has(c.name.toLowerCase()) && !isControllerRoutine(c.name, c.argc) });
        }
      }
      for (const s of slotsOf(el)) visit(s.seq);
    }
  };
  visit(d.children);
  references.set(d, out);
  return out;
}

/**
 * Open diagrams a reference may mean. With several matches those of the same group win, as on the
 * desktop; the rest is really ambiguous.
 */
function candidates(ref: Reference, from: DocRef, docs: readonly DocRef[]): DocRef[] {
  const all = docs.filter((x) => {
    const h = headOf(x.diagram);
    if (h.name !== ref.name) return false;
    return ref.kind === 'include' ? x.diagram.diagramType === 'includable'
      : x.diagram.diagramType === 'sub' && ref.argc >= h.min && ref.argc <= h.max;
  });
  if (all.includes(from)) return [from]; // a recursive call means the diagram itself, not a twin
  if (all.length < 2 || !from.groups?.length) return all;
  const near = all.filter((x) => x.groups?.some((g) => from.groups!.includes(g)));
  return near.length > 0 ? near : all;
}

/**
 * Dependencies between the given diagrams, each pair once per kind. Recursive calls are left out:
 * an arrow from a card to itself tells nothing about the arrangement.
 */
export function dependencies(docs: readonly DocRef[]): Dependencies {
  const edges = new Map<string, DependencyEdge>();
  const missing = new Map<string, MissingRef>();
  for (const from of docs) {
    for (const ref of referencesOf(from.diagram)) {
      const found = candidates(ref, from, docs);
      for (const to of found) {
        if (to.id !== from.id) edges.set(`${ref.kind}|${from.id}|${to.id}`, { from: from.id, to: to.id, kind: ref.kind });
      }
      if (found.length === 0 && ref.strict) {
        const signature = ref.kind === 'call' ? `${ref.name}(${ref.argc})` : ref.name;
        const m = missing.get(ref.kind + signature) ?? { signature, kind: ref.kind, from: [] };
        if (!m.from.includes(from.id)) m.from.push(from.id);
        missing.set(ref.kind + signature, m);
      }
    }
  }
  return { edges: [...edges.values()], missing: [...missing.values()] };
}

/** Diagrams that a call or an include could not tell apart. */
export interface SignatureConflict { signature: string; ids: string[] }

/**
 * Open subroutines with the same name and an argument count in common, and includables with the same
 * name (desktop "Diagram conflict"). Main programs cannot be referred to, so they never collide.
 */
export function signatureConflicts(docs: readonly DocRef[]): SignatureConflict[] {
  const byName = new Map<string, DocRef[]>();
  for (const x of docs) {
    if (x.diagram.diagramType === 'program') continue;
    const key = `${x.diagram.diagramType}|${headOf(x.diagram).name}`;
    byName.set(key, [...(byName.get(key) ?? []), x]);
  }
  const out: SignatureConflict[] = [];
  for (const list of byName.values()) {
    // sorted by the lower bound, overlapping ranges of argument counts are neighbours
    const sorted = [...list].sort((a, b) => headOf(a.diagram).min - headOf(b.diagram).min);
    let run: DocRef[] = [];
    let max = -1;
    const flush = () => { if (run.length > 1) out.push({ signature: signatureText(run[0].diagram), ids: run.map((x) => x.id) }); };
    for (const x of sorted) {
      const h = headOf(x.diagram);
      if (run.length > 0 && h.min <= max) { run.push(x); max = Math.max(max, h.max); continue; }
      flush();
      run = [x];
      max = h.max;
    }
    flush();
  }
  return out;
}

export interface GroupReport {
  members: string[];
  /** open diagrams outside the group that its members need, directly or indirectly */
  outside: string[];
  missing: MissingRef[];
  conflicts: SignatureConflict[];
}

/** Completeness of a group (desktop ArrangerIndex, group info). */
export function groupReport(name: string, docs: readonly DocRef[]): GroupReport {
  const members = docs.filter((d) => d.groups?.includes(name)).map((d) => d.id);
  const { edges, missing } = dependencies(docs);
  const reached = new Set(members);
  const queue = [...members];
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const e of edges) if (e.from === id && !reached.has(e.to)) { reached.add(e.to); queue.push(e.to); }
  }
  return {
    members,
    outside: [...reached].filter((id) => !members.includes(id)),
    missing: missing.filter((m) => m.from.some((id) => reached.has(id))),
    conflicts: signatureConflicts(docs.filter((d) => members.includes(d.id))),
  };
}

/** Groups that have exactly the given members (the desktop calls them congruent). */
export function congruentGroups(ids: readonly string[], groups: Readonly<Record<string, readonly string[]>>): string[] {
  const count = new Map<string, number>();
  const wanted = new Set(ids);
  const spoiled = new Set<string>();
  for (const [id, names] of Object.entries(groups)) {
    for (const n of names) { if (wanted.has(id)) count.set(n, (count.get(n) ?? 0) + 1); else spoiled.add(n); }
  }
  return [...count].filter(([n, c]) => c === wanted.size && !spoiled.has(n)).map(([n]) => n);
}
