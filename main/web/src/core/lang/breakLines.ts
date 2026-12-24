// SPDX-License-Identifier: GPL-3.0-or-later
// "(Re-)break text lines" (desktop Element.breakTextLines, issue #419): long element texts are wrapped
// at token boundaries with a trailing backslash, which every reader of the text joins again.
import type { Diagram, Element, ElementKind } from '../model/types';
import { walk } from '../model/tree';
import { mapElements } from '../model/ops';
import { tokenize } from './lexer';

/** The lines of these kinds have a fixed meaning (selectors, number of threads, catch variable). */
const FIXED: ReadonlySet<ElementKind> = new Set<ElementKind>(['case', 'parallel', 'try', 'forever']);

const CONT = /\\\s*$/;

function breakLine(line: string, max: number): string[] {
  const more = CONT.test(line);
  const text = more ? line.replace(CONT, '').trimEnd() : line;
  if (max <= 0 || line.length <= max) return [line];
  const out: string[] = [];
  let buf = '';
  for (const tok of tokenize(text)) {
    // one column stays free for the backslash; a single long token is never cut
    if (buf.trim() !== '' && buf.length + tok.v.length >= max) {
      out.push(`${buf.trimEnd()}\\`);
      buf = '';
      if (tok.k === 'ws') continue;
    }
    buf += tok.v;
  }
  if (buf.trim() !== '' || out.length === 0) out.push(buf);
  if (more) out[out.length - 1] += '\\';
  // the last piece must not end with a backslash that belonged to nothing
  else out[out.length - 1] = out[out.length - 1].replace(CONT, '');
  return out;
}

/** Undo the line breaks: joins every line that ends with a backslash with the next one. */
export function joinBrokenLines(text: string[]): string[] {
  const out: string[] = [];
  let buf: string | null = null;
  for (const l of text) {
    const line: string = buf === null ? l : `${buf} ${l.trimStart()}`;
    if (CONT.test(line)) buf = line.replace(CONT, '').trimEnd();
    else { out.push(line); buf = null; }
  }
  if (buf !== null) out.push(buf);
  return out;
}

/** Wraps the lines at `max` characters (0 = no limit). `preserve` keeps the existing breaks. */
export function breakTextLines(text: string[], max: number, preserve: boolean): string[] {
  const lines = preserve ? text : joinBrokenLines(text);
  return lines.flatMap((l) => breakLine(l, max));
}

/** Wraps the texts of the elements in `ids` (with `deep` also the nested ones) or of all elements. */
export function breakElementLines(d: Diagram, ids: ReadonlySet<string> | undefined, max: number, preserve: boolean, deep = true): Diagram {
  return mapElements(d, (el, inside) => {
    if (!inside || FIXED.has(el.kind) || (ids && !deep && !ids.has(el.id))) return el;
    const text = breakTextLines(el.text, max, preserve);
    return text.length === el.text.length && text.every((l, i) => l === el.text[i]) ? el : { ...el, text };
  }, ids);
}

/** Length of the longest text line of the elements (nested ones included with `deep`). */
export function maxLineLength(els: Element[], deep = true): number {
  let n = 0;
  walk(els, (el, depth) => {
    if (FIXED.has(el.kind) || (!deep && depth > 0)) return;
    for (const l of el.text) n = Math.max(n, l.length);
  });
  return n;
}
