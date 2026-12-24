// SPDX-License-Identifier: GPL-3.0-or-later
// Commands of the Arranger board: selection, grouping, automatic layout, picture and print of the board.
import {
  boardToSvg, cardSize, dependencies, groupFrames, routeEdges, signatureConflicts, signatureText, type DocRef, type PictureCard,
} from '../core/arrange';
import type { Diagram } from '../core/model';
import { sceneToSvg } from '../core/render/svg';
import { translator } from '../i18n';
import { useStore } from '../store/diagramStore';
import { usePrefs } from '../store/prefsStore';
import { downloadBlob, exportScene, svgToCanvas, toBlob } from './exporters';

const st = () => useStore.getState();
const t = () => translator(usePrefs.getState().lang);

/** All open diagrams with their groups, in the form the functions of core/arrange take. */
export const docRefs = (): DocRef[] => st().allDocs().map((d) => ({ id: d.id, diagram: d.diagram, groups: st().groups[d.id] }));

/** Warns when diagrams just opened collide with other open ones (desktop "Diagram conflict"). */
export function warnConflicts(before: ReadonlySet<Diagram>): void {
  const docs = docRefs();
  const fresh = new Set(docs.filter((d) => !before.has(d.diagram)).map((d) => d.id));
  const hits = signatureConflicts(docs).filter((c) => c.ids.some((id) => fresh.has(id)));
  if (hits.length > 0) st().notify(`${t()('sigConflict')}: ${hits.map((c) => c.signature).join(', ')}`, 'error');
}

/** Asks before an arrangement with ambiguous signatures is saved. */
export function confirmSignatures(ids: readonly string[]): boolean {
  const hits = signatureConflicts(docRefs().filter((d) => ids.includes(d.id)));
  return hits.length === 0 || window.confirm(`${t()('sigConflictSave')}\n${hits.map((c) => c.signature).join(', ')}`);
}

/** Vector picture of the whole board. It needs no open board: everything comes from the diagrams. */
export function boardPicture(opts: { standalone?: boolean; transparent?: boolean } = {}) {
  const s = st();
  let minScale = 1;
  const cards = s.allDocs().map((d): PictureCard => {
    const scene = exportScene(d.diagram);
    const { scale, w, h } = cardSize(scene);
    minScale = Math.min(minScale, scale);
    return {
      id: d.id, x: d.x ?? 32, y: d.y ?? 32, w, h, title: signatureText(d.diagram), type: d.diagram.diagramType,
      svg: sceneToSvg(scene, { scale }),
    };
  });
  const frames = groupFrames(cards, s.groups, s.groupStyles);
  const routes = usePrefs.getState().boardArrows ? routeEdges(cards, dependencies(docRefs()).edges) : [];
  return { minScale, at: (scale: number) => boardToSvg(cards, frames, routes, { ...opts, scale, title: t()('arrangerBoard') }) };
}

/** Set while the board is printed from the menu although the editor is on screen. */
let printing = false;

/** Fills the print area with the board, if the board is what gets printed. */
export function prepareBoardPrint(): boolean {
  if (!printing && st().viewMode !== 'arranger') return false;
  const host = document.getElementById('print-area');
  if (!host) return false;
  const { svg, width, height } = boardPicture().at(1);
  host.innerHTML = (width > height ? '<style>@page { size: landscape; }</style>' : '') + svg;
  return true;
}

export const boardActions = {
  /** Ctrl+G: new group from the selected cards, without a selection from the current diagram. */
  groupSelection: () => {
    const s = st();
    const sel = s.viewMode === 'arranger' && s.boardSel.length > 0 ? s.boardSel : [s.activeId];
    s.openGroupDialog({ mode: 'new', docIds: sel });
  },

  selectAll: () => st().setBoardSel(st().allDocs().map((d) => d.id)),

  autoLayout: () => st().autoLayoutDocs((d) => cardSize(exportScene(d))),

  edit: (id: string) => { st().switchDoc(id); st().setViewMode('editor'); },

  exportBoard: async (kind: 'png' | 'svg') => {
    try {
      const pic = boardPicture({ standalone: kind === 'svg', transparent: kind === 'png' && usePrefs.getState().exportTransparent });
      if (kind === 'svg') {
        downloadBlob(new Blob([pic.at(1).svg], { type: 'image/svg+xml' }), 'arrangement.svg');
      } else {
        const { width, height } = pic.at(1);
        // sharp enough for the smallest card, but within the canvas limit of iPads (16 megapixels)
        const scale = Math.min(Math.max(2, Math.min(3, 1 / pic.minScale)), Math.sqrt(16e6 / (width * height)), 8000 / Math.max(width, height));
        const canvas = await svgToCanvas(pic.at(scale).svg, Math.floor(width * scale), Math.floor(height * scale), usePrefs.getState().exportTransparent);
        downloadBlob(await toBlob(canvas), 'arrangement.png');
      }
      st().notify(`${t()('exported')}: ${kind.toUpperCase()}`, 'success');
    } catch (e) {
      st().notify((e as Error).message, 'error');
    }
  },

  print: () => {
    printing = true;
    window.addEventListener('afterprint', () => { printing = false; }, { once: true });
    st().notify(t()('printHint'));
    if (prepareBoardPrint()) window.print();
  },
};

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] };

/**
 * Keys while the board is on screen. Returns true for keys that are done here; that includes the
 * editing keys, which would otherwise change elements of a diagram that is not visible.
 */
export function boardKey(e: KeyboardEvent): boolean {
  const s = st();
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (ctrl && !e.shiftKey && k === 'a') { boardActions.selectAll(); return true; }
  if (ctrl && k === 'd' && !e.shiftKey) { if (s.boardSel.length === 1) s.duplicateDoc(s.boardSel[0]); return true; }
  if (ctrl && (k === 'x' || k === 'v')) return true;
  if (!ctrl && !e.altKey && NUDGE[k]) {
    const [dx, dy] = NUDGE[k];
    s.moveDocCards(Object.fromEntries(s.allDocs().filter((d) => s.boardSel.includes(d.id)).map((d) => [d.id, { x: d.x! + dx, y: d.y! + dy }])));
    return true;
  }
  if (k === 'Escape') { s.setBoardSel([]); return true; }
  if (k === 'Enter' && !e.altKey) { boardActions.edit(s.boardSel.length === 1 ? s.boardSel[0] : s.activeId); return true; }
  return k === 'Delete' || k === 'Backspace';
}
