// SPDX-License-Identifier: GPL-3.0-or-later
// Geometry of the Arranger board: card sizes, group frames, arrow routes and the picture of the whole
// board. Pure functions, used for the screen and for the exports, so both look alike.
import { esc } from '../render/svg';
import type { DiagramType } from '../model/types';
import type { DependencyEdge, EdgeKind } from './relations';

export interface Rect { x: number; y: number; w: number; h: number }
export interface BoardCard extends Rect { id: string }
export interface GroupStyle { color: string; hidden?: boolean }

/** Frame colours (desktop Group.groupColors, chosen so that white text is readable on them). */
export const GROUP_COLORS = ['#2563eb', '#dc2626', '#15803d', '#b45309', '#7c3aed', '#0e7490', '#be185d', '#57606a'] as const;

/** Height of the title bar of a card: a full touch target. */
export const CARD_HEAD = 44;
export const CARD_PAD = 8;
const CARD_MIN_W = 224;
/** Room a named group needs above its cards for the label. */
export const LABEL_ROOM = 56;

/** Scale and outer size of the card of a diagram. The whole diagram is visible, nothing scrolls inside. */
export function cardSize(scene: { width: number; height: number }): { scale: number; w: number; h: number } {
  const sw = Math.max(1, scene.width), sh = Math.max(1, scene.height);
  const scale = Math.min(0.75, Math.max(0.35, 260 / sw), Math.max(0.3, 420 / sh), 700 / sw);
  return { scale, w: Math.max(CARD_MIN_W, Math.ceil(sw * scale) + 2 * CARD_PAD), h: CARD_HEAD + Math.ceil(sh * scale) + 2 * CARD_PAD };
}

const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;
export const intersects = (a: Rect, b: Rect): boolean => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);
const contains = (a: Rect, b: Rect): boolean => a.x <= b.x && a.y <= b.y && right(a) >= right(b) && bottom(a) >= bottom(b);

export function boundsOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map(right)) - x, h: Math.max(...rects.map(bottom)) - y };
}

// ------------------------------------------------------------------ group frames

export interface GroupFrame extends Rect { name: string; color: string; label: Rect }
const LABEL_H = 26;

/**
 * One frame per visible group around its cards. A frame around another one gets a wider margin and
 * labels move aside, so frames of groups with common diagrams stay distinguishable.
 */
export function groupFrames(
  cards: readonly BoardCard[], groups: Readonly<Record<string, readonly string[]>>, styles: Readonly<Record<string, GroupStyle>>,
): GroupFrame[] {
  const names = [...new Set(cards.flatMap((c) => groups[c.id] ?? []))].filter((n) => !styles[n]?.hidden).sort((a, b) => a.localeCompare(b));
  const boxes = names.map((name) => ({ name, box: boundsOf(cards.filter((c) => groups[c.id]?.includes(name)))! }));
  const frames = boxes.map(({ name, box }, i): GroupFrame => {
    const inner = boxes.filter((o, j) => j !== i && contains(box, o.box) && (j > i || !contains(o.box, box))).length;
    const pad = 12 + 7 * Math.min(4, inner);
    const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad - LABEL_H - 4);
    return {
      name, color: styles[name]?.color ?? GROUP_COLORS[0], x, y, w: right(box) + pad - x, h: bottom(box) + pad - y,
      label: { x: x + 6, y: y + 4, w: Math.min(240, Math.ceil(name.length * 8) + 48), h: LABEL_H },
    };
  });
  // labels move to the right past other labels and, if the frame is wide enough, past foreign cards
  const placed: Rect[] = [];
  for (const f of [...frames].sort((a, b) => a.x - b.x || a.y - b.y)) {
    const free = (obstacles: readonly Rect[]) => {
      const l = { ...f.label };
      for (let hit = obstacles.find((p) => intersects(p, l)); hit; hit = obstacles.find((p) => intersects(p, l))) l.x = right(hit) + 6;
      return l;
    };
    const beside = free([...placed, ...cards]);
    f.label = right(beside) <= right(f) ? beside : free(placed);
    placed.push(f.label);
  }
  // larger frames first: the smaller ones and their labels are drawn on top
  return frames.sort((a, b) => b.w * b.h - a.w * a.h);
}

// ------------------------------------------------------------------ automatic layout

/** Places blocks of cards below each other, three cards per row; returns the positions in input order. */
export function arrangeBlocks(blocks: readonly (readonly { w: number; h: number }[])[], perRow = 3): { x: number; y: number }[][] {
  const GAP_X = 56, GAP_Y = 56;
  let top = LABEL_ROOM;
  return blocks.map((block) => {
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i < block.length; i += perRow) {
      const row = block.slice(i, i + perRow);
      let x = 32;
      for (const c of row) { out.push({ x, y: top }); x += c.w + GAP_X; }
      top += Math.max(...row.map((c) => c.h)) + GAP_Y;
    }
    top += LABEL_ROOM - 8;
    return out;
  });
}

// ------------------------------------------------------------------ dependency arrows

export type Point = [number, number];
export interface Route extends DependencyEdge { points: Point[] }

const LANE = 18;
const BEND = 45;
const CROSS = 900;
const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0]; // up, right, down, left

interface Port { x: number; y: number; ix: number; iy: number; dir: number }

/** Lanes run beside the cards, in the middle of a gap that is too narrow for two of them. */
function lanesOf(c: Rect, cards: readonly Rect[]): [number, number, number, number] {
  const near = (gapOf: (o: Rect) => number, side: (o: Rect) => boolean) =>
    Math.min(LANE, ...cards.filter((o) => o !== c && side(o)).map(gapOf).filter((g) => g > 0).map((g) => g / 2));
  const inRow = (o: Rect) => o.y < bottom(c) && bottom(o) > c.y;
  const inCol = (o: Rect) => o.x < right(c) && right(o) > c.x;
  return [
    Math.max(3, c.y - near((o) => c.y - bottom(o), inCol)), right(c) + near((o) => o.x - right(c), inRow),
    bottom(c) + near((o) => o.y - bottom(c), inCol), Math.max(3, c.x - near((o) => c.x - right(o), inRow)),
  ];
}

const uniq = (v: number[]) => [...new Set(v)].sort((a, b) => a - b);

/**
 * Right-angled routes from caller to callee that go around the cards. The shortest way with few
 * bends is searched on the lanes beside the cards; a card is only crossed when there is no way round.
 * Arrows at the same side of a card or in the same lane are spread, so they stay distinguishable.
 */
export function routeEdges(cards: readonly BoardCard[], edges: readonly DependencyEdge[]): Route[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const wanted = edges.filter((e) => e.from !== e.to && byId.has(e.from) && byId.has(e.to));
  if (wanted.length === 0) return [];
  const lanes = new Map(cards.map((c) => [c.id, lanesOf(c, cards)]));
  const xs = uniq(cards.flatMap((c) => [lanes.get(c.id)![3], c.x + c.w / 2, lanes.get(c.id)![1]]));
  const ys = uniq(cards.flatMap((c) => [lanes.get(c.id)![0], c.y + c.h / 2, lanes.get(c.id)![2]]));
  const nx = xs.length, ny = ys.length;
  // cards crossed between neighbouring grid points, horizontally and vertically
  const hor = new Uint8Array(nx * ny), ver = new Uint8Array(nx * ny);
  for (const c of cards) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const inX = xs[i] > c.x && xs[i] < right(c), inY = ys[j] > c.y && ys[j] < bottom(c);
        if (inY && i + 1 < nx && xs[i] < right(c) && xs[i + 1] > c.x) hor[j * nx + i]++;
        if (inX && j + 1 < ny && ys[j] < bottom(c) && ys[j + 1] > c.y) ver[j * nx + i]++;
      }
    }
  }
  const ports = (c: BoardCard): Port[] => {
    const l = lanes.get(c.id)!;
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
    const ix = xs.indexOf(cx), iy = ys.indexOf(cy);
    return [
      { x: cx, y: c.y, ix, iy: ys.indexOf(l[0]), dir: 0 }, { x: right(c), y: cy, ix: xs.indexOf(l[1]), iy, dir: 1 },
      { x: cx, y: bottom(c), ix, iy: ys.indexOf(l[2]), dir: 2 }, { x: c.x, y: cy, ix: xs.indexOf(l[3]), iy, dir: 3 },
    ];
  };

  const search = (from: BoardCard, to: BoardCard): Point[] => {
    const starts = ports(from), ends = ports(to);
    const cost = new Float64Array(nx * ny * 4).fill(Infinity);
    const prev = new Int32Array(nx * ny * 4).fill(-1);
    const h = (ix: number, iy: number) => Math.min(...ends.map((e) => Math.abs(xs[ix] - xs[e.ix]) + Math.abs(ys[iy] - ys[e.iy])));
    const heap: [number, number][] = [];
    const push = (f: number, s: number) => {
      let i = heap.push([f, s]) - 1;
      for (let p = (i - 1) >> 1; i > 0 && heap[p][0] > heap[i][0]; i = p, p = (i - 1) >> 1) [heap[p], heap[i]] = [heap[i], heap[p]];
    };
    const pop = () => {
      const top = heap[0], last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        for (let i = 0; ;) {
          const l = 2 * i + 1;
          if (l >= heap.length) break;
          const m = l + 1 < heap.length && heap[l + 1][0] < heap[l][0] ? l + 1 : l;
          if (heap[i][0] <= heap[m][0]) break;
          [heap[i], heap[m]] = [heap[m], heap[i]];
          i = m;
        }
      }
      return top;
    };
    for (const p of starts) {
      const s = (p.iy * nx + p.ix) * 4 + p.dir;
      cost[s] = 0;
      push(h(p.ix, p.iy), s);
    }
    let best = Infinity, goal = -1, goalPort = ends[0];
    while (heap.length > 0) {
      const [f, s] = pop();
      if (f >= best) break;
      const dir = s & 3, node = s >> 2, ix = node % nx, iy = (node - ix) / nx;
      const c = cost[s];
      for (const e of ends) {
        // the arrow enters against the outward direction of the port
        if (e.ix !== ix || e.iy !== iy || dir === e.dir) continue;
        const total = c + (dir === ((e.dir + 2) & 3) ? 0 : BEND);
        if (total < best) { best = total; goal = s; goalPort = e; }
      }
      for (let d = 0; d < 4; d++) {
        if (d === ((dir + 2) & 3)) continue;
        const jx = ix + DX[d], jy = iy + DY[d];
        if (jx < 0 || jy < 0 || jx >= nx || jy >= ny) continue;
        const crossed = DX[d] !== 0 ? hor[iy * nx + Math.min(ix, jx)] : ver[Math.min(iy, jy) * nx + ix];
        const step = Math.abs(xs[jx] - xs[ix]) + Math.abs(ys[jy] - ys[iy]) + crossed * CROSS + (d === dir ? 0 : BEND);
        const t = (jy * nx + jx) * 4 + d;
        if (c + step < cost[t]) { cost[t] = c + step; prev[t] = s; push(c + step + h(jx, jy), t); }
      }
    }
    if (goal < 0) return [[from.x + from.w / 2, from.y + from.h / 2], [to.x + to.w / 2, to.y + to.h / 2]];
    const pts: Point[] = [[goalPort.x, goalPort.y]];
    let s = goal;
    for (; s >= 0; s = prev[s]) {
      const node = s >> 2;
      pts.push([xs[node % nx], ys[Math.floor(node / nx)]]);
      if (prev[s] < 0) break;
    }
    const start = starts.find((p) => (p.iy * nx + p.ix) * 4 + p.dir === s)!;
    pts.push([start.x, start.y]);
    return straighten(pts.reverse());
  };

  const routes = wanted.map((e): Route => ({ ...e, points: search(byId.get(e.from)!, byId.get(e.to)!) }));
  spreadPorts(routes, byId);
  spreadLanes(routes);
  return routes;
}

/** Drops repeated points and points in the middle of a straight line. */
function straighten(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const a = out[out.length - 1], b = out[out.length - 2];
    if (a && a[0] === p[0] && a[1] === p[1]) continue;
    if (a && b && ((b[0] === a[0] && a[0] === p[0]) || (b[1] === a[1] && a[1] === p[1]))) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

function spreadPorts(routes: Route[], byId: Map<string, BoardCard>): void {
  const sides = new Map<string, { r: Route; end: boolean; key: number; room: number }[]>();
  for (const r of routes) {
    for (const end of [false, true]) {
      const pts = end ? [...r.points].reverse() : r.points;
      const vertical = pts[0][0] === pts[1][0];
      const c = byId.get(end ? r.to : r.from)!;
      const side = vertical ? (pts[0][1] <= c.y ? 'top' : 'bottom') : pts[0][0] <= c.x ? 'left' : 'right';
      const far = pts[2] ?? pts[1];
      const k = `${c.id}|${side}`;
      sides.set(k, [...(sides.get(k) ?? []), { r, end, key: vertical ? far[0] : far[1], room: vertical ? c.w : c.h }]);
    }
  }
  const shift = new Map<Route, [number, number]>();
  for (const list of sides.values()) {
    const gap = Math.min(18, (list[0].room - 16) / list.length);
    list.sort((a, b) => a.key - b.key);
    list.forEach((x, i) => {
      const s = shift.get(x.r) ?? [0, 0];
      s[x.end ? 1 : 0] = Math.round((i - (list.length - 1) / 2) * gap);
      shift.set(x.r, s);
    });
  }
  for (const [r, [a, b]] of shift) {
    const n = r.points.length;
    const pts = r.points.map(([x, y]): Point => [x, y]);
    if (n === 2) {
      const axis = pts[0][0] === pts[1][0] ? 0 : 1;
      if (a !== b) {
        // a straight arrow between two shifted ports gets a small step in the middle
        const mid = (pts[0][1 - axis] + pts[1][1 - axis]) / 2;
        const step = (v: number): Point => (axis === 0 ? [v, mid] : [mid, v]);
        const v = pts[0][axis];
        pts.splice(1, 0, step(v + a), step(v + b));
      }
      pts[0][axis] += a;
      pts[pts.length - 1][axis] += b;
    } else {
      const first = pts[0][0] === pts[1][0] ? 0 : 1, last = pts[n - 1][0] === pts[n - 2][0] ? 0 : 1;
      pts[0][first] += a; pts[1][first] += a;
      pts[n - 1][last] += b; pts[n - 2][last] += b;
    }
    r.points = pts;
  }
}

function spreadLanes(routes: Route[]): void {
  const lanes = new Map<string, { r: Route; i: number; axis: 0 | 1; lo: number; hi: number }[]>();
  for (const r of routes) {
    for (let i = 1; i + 2 < r.points.length; i++) {
      const [p, q] = [r.points[i], r.points[i + 1]];
      const axis = p[0] === q[0] ? 0 : 1;
      const k = `${axis}|${Math.round(p[axis])}`;
      lanes.set(k, [...(lanes.get(k) ?? []), { r, i, axis, lo: Math.min(p[1 - axis], q[1 - axis]), hi: Math.max(p[1 - axis], q[1 - axis]) }]);
    }
  }
  for (const list of lanes.values()) {
    list.sort((a, b) => a.lo - b.lo);
    for (let i = 0; i < list.length;) {
      let j = i, hi = list[i].hi;
      while (j + 1 < list.length && list[j + 1].lo < hi + 4) hi = Math.max(hi, list[++j].hi);
      const n = j - i + 1, gap = Math.min(6, 24 / n);
      for (let k = i; k <= j; k++) {
        const off = (k - i - (n - 1) / 2) * gap;
        const { r, i: at, axis } = list[k];
        r.points[at][axis] += off;
        r.points[at + 1][axis] += off;
      }
      i = j + 1;
    }
  }
}

const f1 = (v: number) => (Math.round(v * 10) / 10).toString();
const HEAD_LEN = 10, HEAD_W = 5;

/** SVG path of a route with rounded corners; the line stops at the base of the arrow head. */
export function routePath(points: readonly Point[], kind: EdgeKind = 'call'): string {
  const pts = points.map(([x, y]): Point => [x, y]);
  const n = pts.length;
  if (kind === 'call') {
    const [a, b] = [pts[n - 2], pts[n - 1]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const cut = Math.min(len, HEAD_LEN - 1) / len;
    pts[n - 1] = [b[0] - (b[0] - a[0]) * cut, b[1] - (b[1] - a[1]) * cut];
  }
  let d = `M${f1(pts[0][0])} ${f1(pts[0][1])}`;
  for (let i = 1; i < n - 1; i++) {
    const [p, c, q] = [pts[i - 1], pts[i], pts[i + 1]];
    const l1 = Math.hypot(c[0] - p[0], c[1] - p[1]), l2 = Math.hypot(q[0] - c[0], q[1] - c[1]);
    const r = Math.min(8, l1 / 2, l2 / 2);
    if (r < 0.5) { d += `L${f1(c[0])} ${f1(c[1])}`; continue; }
    d += `L${f1(c[0] - ((c[0] - p[0]) / l1) * r)} ${f1(c[1] - ((c[1] - p[1]) / l1) * r)}Q${f1(c[0])} ${f1(c[1])} ${f1(c[0] + ((q[0] - c[0]) / l2) * r)} ${f1(c[1] + ((q[1] - c[1]) / l2) * r)}`;
  }
  return `${d}L${f1(pts[n - 1][0])} ${f1(pts[n - 1][1])}`;
}

/** Arrow head at the end of a route: a filled triangle for calls, an open one for includes. */
export function arrowHead(points: readonly Point[], kind: EdgeKind = 'call'): string {
  const [a, b] = [points[points.length - 2], points[points.length - 1]];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
  const base: Point = [b[0] - ux * HEAD_LEN, b[1] - uy * HEAD_LEN];
  const p = (s: number) => `${f1(base[0] - uy * HEAD_W * s)} ${f1(base[1] + ux * HEAD_W * s)}`;
  return `M${p(1)}L${f1(b[0])} ${f1(b[1])}L${p(-1)}${kind === 'call' ? 'Z' : ''}`;
}

/** Dash pattern of the lines to includables. */
export const INCLUDE_DASH = '6 4';

// ------------------------------------------------------------------ picture of the board

export interface PictureCard extends BoardCard { title: string; type: DiagramType; /** diagram as SVG markup in card scale */ svg: string }

/** The whole board as one SVG in light colours: frames, arrows, cards. Cut to its content. */
export function boardToSvg(
  cards: readonly PictureCard[], frames: readonly GroupFrame[], routes: readonly Route[],
  opts: { scale?: number; standalone?: boolean; title?: string; transparent?: boolean } = {},
): { svg: string; width: number; height: number } {
  const all = boundsOf([...cards, ...frames, ...frames.map((f) => f.label), ...routes.flatMap((r) => r.points.map(([x, y]) => ({ x, y, w: 0, h: 0 })))]) ?? { x: 0, y: 0, w: 1, h: 1 };
  const M = 16, scale = opts.scale ?? 1;
  const W = Math.ceil(all.w + 2 * M), H = Math.ceil(all.h + 2 * M);
  const font = 'system-ui, -apple-system, &quot;Segoe UI&quot;, Roboto, Arial, sans-serif';
  const out: string[] = [];
  if (opts.standalone) out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W * scale}" height="${H * scale}" viewBox="${f1(all.x - M)} ${f1(all.y - M)} ${W} ${H}" font-family="${font}" font-weight="600">`);
  if (opts.title) out.push(`<title>${esc(opts.title)}</title>`);
  if (!opts.transparent) out.push(`<rect x="${f1(all.x - M)}" y="${f1(all.y - M)}" width="${W}" height="${H}" fill="#ffffff"/>`);
  for (const f of frames) {
    out.push(`<rect x="${f1(f.x)}" y="${f1(f.y)}" width="${f1(f.w)}" height="${f1(f.h)}" rx="10" fill="${f.color}" fill-opacity="0.06" stroke="${f.color}" stroke-width="2"/>`);
  }
  for (const r of routes) out.push(`<g fill="none" stroke="#475569" stroke-width="1.75"><path d="${routePath(r.points, r.kind)}"${r.kind === 'include' ? ` stroke-dasharray="${INCLUDE_DASH}"` : ''}/></g>`);
  cards.forEach((c, i) => {
    // every card has its own hatch pattern: the ids must stay unique in the common document
    const svg = c.svg.replace('id="sw-hatch"', `id="sw-hatch-${i}"`).replace(/fill="url\(#sw-hatch\)"/g, `fill="url(#sw-hatch-${i})"`);
    const icon = c.type === 'sub' ? '<rect x="12" y="16" width="14" height="11" rx="3"/>'
      : c.type === 'includable' ? '<path d="M15 16h11v8l-3 3h-11v-8z"/>' : '<rect x="12" y="16" width="14" height="11"/>';
    out.push(
      `<g transform="translate(${f1(c.x)} ${f1(c.y)})"><rect width="${c.w}" height="${c.h}" rx="8" fill="#ffffff" stroke="#c8c8c8"/>` +
      `<path d="M0 ${CARD_HEAD}H${c.w}" stroke="#e1e1e1"/><g fill="none" stroke="#616161" stroke-width="1.5">${icon}</g>` +
      `<text x="34" y="26.5" font-size="13" fill="#242424">${esc(c.title)}</text>` +
      `<g transform="translate(${CARD_PAD} ${CARD_HEAD + CARD_PAD})" font-weight="400">${svg}</g></g>`,
    );
  });
  // heads and labels last: nothing may hide them
  for (const r of routes) out.push(`<path d="${arrowHead(r.points, r.kind)}" fill="${r.kind === 'call' ? '#475569' : 'none'}" stroke="#475569" stroke-width="1.75" stroke-linejoin="round"/>`);
  for (const f of frames) {
    // without the info button of the screen
    const w = f.label.w - 28;
    const max = Math.floor((w - 12) / 7);
    const name = f.name.length > max ? `${f.name.slice(0, max - 1)}…` : f.name;
    out.push(`<rect x="${f1(f.label.x)}" y="${f1(f.label.y)}" width="${w}" height="${f.label.h}" rx="6" fill="${f.color}"/><text x="${f1(f.label.x + 8)}" y="${f1(f.label.y + 17.5)}" font-size="12" fill="#ffffff">${esc(name)}</text>`);
  }
  out.push('</svg>');
  return { svg: out.join(''), width: W, height: H };
}
