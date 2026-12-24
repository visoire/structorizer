// SPDX-License-Identifier: GPL-3.0-or-later
// Edit > "To fine graphics" / "To integer graphics" (desktop Diagram.replaceTurtleizerAPI):
// swaps the Turtleizer moves with exact and with integer coordinates.
import type { Diagram, Element } from './types';
import { mapElements } from './ops';

const TO_FINE: Record<string, string> = { fd: 'forward', bk: 'backward' };
const TO_INT: Record<string, string> = { forward: 'fd', backward: 'bk' };

/** `ids`: only these elements with their content; undefined: the whole diagram. */
export function convertTurtleMoves(d: Diagram, fine: boolean, ids?: ReadonlySet<string>): { diagram: Diagram; count: number } {
  const table = fine ? TO_FINE : TO_INT;
  let count = 0;
  const diagram = mapElements(d, (el: Element, inside) => {
    if (el.kind !== 'instruction' || !inside) return el;
    let changed = false;
    const text = el.text.map((line) => {
      const m = /^(\s*)(\w+)(\s*\(.*\)\s*)$/.exec(line);
      const to = m && table[m[2].toLowerCase()];
      if (!m || !to) return line;
      changed = true;
      count++;
      return m[1] + to + m[3];
    });
    return changed ? { ...el, text } : el;
  }, ids);
  return { diagram: count > 0 ? diagram : d, count };
}
