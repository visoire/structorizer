// SPDX-License-Identifier: GPL-3.0-or-later
// Diagram controllers (desktop interface lu.fisch.diagrcontrol.DiagramController): a controller
// offers routines a diagram can call to drive some device or picture. To add one, implement this
// interface, add it to CONTROLLERS and give its state a field in ExecState.
import { execKarel, KAREL_ROUTINES } from './karel';
import { execTurtleRoutine, isTurtleRoutine } from './turtle';
import type { ExecState } from './executor';

export interface DiagramController {
  id: string;
  title: string;
  /**
   * `first`: the routines win over subroutines of the same name (Turtleizer, as on the desktop).
   * `last`: a subroutine of the open diagrams wins, so common names like `move` stay free.
   */
  precedence: 'first' | 'last';
  provides(name: string, argc: number): boolean;
  /** Runs the routine; an Error becomes a runtime error of the calling element. */
  execute(state: ExecState, name: string, args: unknown[]): number | boolean | string | null;
}

const bare = (name: string) => name.trim().toLowerCase().replace(/^\w+\./, '');
const karelByName = new Map(Object.entries(KAREL_ROUTINES).map(([n, r]) => [n.toLowerCase(), r]));

export const turtleizer: DiagramController = {
  id: 'turtleizer',
  title: 'Turtleizer',
  precedence: 'first',
  provides: (name) => isTurtleRoutine(name),
  execute: (state, name, args) => execTurtleRoutine(state.turtle, name, args).result,
};

export const karel: DiagramController = {
  id: 'karel',
  title: 'Karel the Robot',
  precedence: 'last',
  provides: (name, argc) => karelByName.get(bare(name))?.args === argc,
  execute: (state, name) => execKarel(state.karel, bare(name)),
};

export const CONTROLLERS: readonly DiagramController[] = [turtleizer, karel];

export function findController(name: string, argc: number, precedence: DiagramController['precedence']): DiagramController | undefined {
  return CONTROLLERS.find((c) => c.precedence === precedence && c.provides(name, argc));
}

/** Is `name` a routine of any controller (Analyser, code export)? */
export const isControllerRoutine = (name: string, argc: number): boolean => CONTROLLERS.some((c) => c.provides(name, argc));
