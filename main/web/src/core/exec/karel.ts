// SPDX-License-Identifier: GPL-3.0-or-later
// "Karel the Robot" (desktop proposal #1000): a robot in a small grid world with walls and beepers.
// Second controller besides the Turtleizer; also the example for the interface in controllers.ts.

export type KarelDir = 0 | 1 | 2 | 3; // east, north, west, south

export interface KarelWorld {
  cols: number;
  rows: number;
  /** Blocked cells and beeper counts by "x,y"; x from 1 (left), y from 1 (bottom). */
  walls: Set<string>;
  beepers: Map<string, number>;
  x: number;
  y: number;
  dir: KarelDir;
  /** Beepers in the bag, Infinity for an endless supply. */
  bag: number;
}

export interface KarelState extends KarelWorld {
  used: boolean;
  off: boolean;
  moves: number;
}

const ARROWS = '>^<v';
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

export const DEFAULT_KAREL_WORLD = [
  '. . . . . . . .',
  '. . . . . . . .',
  '. . # # # . . .',
  '. . # . . . 3 .',
  '. . . . 1 . . .',
  '> . 1 . . . . .',
].join('\n');

/**
 * World as text, one line per row (top row first): `.` free, `#` wall, `1`..`9` beepers,
 * `> ^ < v` Karel. An optional line `bag: 5` limits the beepers in the bag.
 */
export function parseKarelWorld(text: string): KarelWorld {
  const w: KarelWorld = { cols: 1, rows: 1, walls: new Set(), beepers: new Map(), x: 1, y: 1, dir: 0, bag: Infinity };
  const grid: string[][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const bag = /^bag\s*[:=]\s*(\d+)$/i.exec(line);
    if (bag) { w.bag = parseInt(bag[1], 10); continue; }
    grid.push([...line.replace(/\s+/g, '')]);
  }
  w.rows = Math.min(40, Math.max(1, grid.length));
  w.cols = Math.min(60, Math.max(1, ...grid.map((r) => r.length)));
  for (let r = 0; r < w.rows; r++) {
    const y = w.rows - r;
    for (let c = 0; c < w.cols; c++) {
      const ch = grid[r]?.[c] ?? '.';
      const key = `${c + 1},${y}`;
      if (ch === '#') w.walls.add(key);
      else if (/[1-9]/.test(ch)) w.beepers.set(key, Number(ch));
      else if (ARROWS.includes(ch)) { w.x = c + 1; w.y = y; w.dir = ARROWS.indexOf(ch) as KarelDir; }
    }
  }
  return w;
}

export function formatKarelWorld(w: KarelWorld): string {
  const lines: string[] = [];
  for (let y = w.rows; y >= 1; y--) {
    const row: string[] = [];
    for (let x = 1; x <= w.cols; x++) {
      const key = `${x},${y}`;
      if (x === w.x && y === w.y) row.push(ARROWS[w.dir]);
      else if (w.walls.has(key)) row.push('#');
      else row.push(String(Math.min(9, w.beepers.get(key) ?? 0) || '.'));
    }
    lines.push(row.join(' '));
  }
  if (Number.isFinite(w.bag)) lines.push(`bag: ${w.bag}`);
  return lines.join('\n');
}

export function createKarelState(world: string | KarelWorld = DEFAULT_KAREL_WORLD): KarelState {
  const w = typeof world === 'string' ? parseKarelWorld(world) : world;
  return { ...w, walls: new Set(w.walls), beepers: new Map(w.beepers), used: false, off: false, moves: 0 };
}

const PROCEDURES = ['move', 'turnLeft', 'turnRight', 'pickBeeper', 'putBeeper', 'turnOff'];
const FUNCTIONS = [
  'frontIsClear', 'leftIsClear', 'rightIsClear', 'nextToABeeper', 'anyBeepersInBag',
  'facingNorth', 'facingSouth', 'facingEast', 'facingWest',
];
export const KAREL_ROUTINES: Record<string, { args: number; result: boolean }> = Object.fromEntries([
  ...PROCEDURES.map((n) => [n, { args: 0, result: false }]),
  ...FUNCTIONS.map((n) => [n, { args: 0, result: true }]),
]);

export function execKarel(s: KarelState, name: string): boolean | null {
  const clear = (turn: number) => {
    const d = (s.dir + turn) % 4;
    const x = s.x + DX[d];
    const y = s.y + DY[d];
    return x >= 1 && x <= s.cols && y >= 1 && y <= s.rows && !s.walls.has(`${x},${y}`);
  };
  s.used = true;
  const here = `${s.x},${s.y}`;
  const n = name.toLowerCase();
  if (s.off && !FUNCTIONS.some((f) => f.toLowerCase() === n)) throw new Error('Karel is switched off');
  switch (n) {
    case 'move':
      if (!clear(0)) throw new Error('Karel hit a wall');
      s.x += DX[s.dir];
      s.y += DY[s.dir];
      s.moves++;
      return null;
    case 'turnleft': s.dir = ((s.dir + 1) % 4) as KarelDir; return null;
    case 'turnright': s.dir = ((s.dir + 3) % 4) as KarelDir; return null;
    case 'pickbeeper': {
      const c = s.beepers.get(here) ?? 0;
      if (c === 0) throw new Error('There is no beeper to pick up');
      if (c === 1) s.beepers.delete(here); else s.beepers.set(here, c - 1);
      s.bag++;
      return null;
    }
    case 'putbeeper':
      if (s.bag <= 0) throw new Error("Karel's beeper bag is empty");
      s.bag--;
      s.beepers.set(here, (s.beepers.get(here) ?? 0) + 1);
      return null;
    case 'turnoff': s.off = true; return null;
    case 'frontisclear': return clear(0);
    case 'leftisclear': return clear(1);
    case 'rightisclear': return clear(3);
    case 'nexttoabeeper': return (s.beepers.get(here) ?? 0) > 0;
    case 'anybeepersinbag': return s.bag > 0;
    case 'facingeast': return s.dir === 0;
    case 'facingnorth': return s.dir === 1;
    case 'facingwest': return s.dir === 2;
    case 'facingsouth': return s.dir === 3;
    default: return null;
  }
}
