// SPDX-License-Identifier: GPL-3.0-or-later
// The files of the Executor's file API. They live in this browser (localStorage) and can be
// imported from and exported to the device; nothing is uploaded.
import { create } from 'zustand';
import { MemoryFs, normalizePath, type VirtualFs } from '../core/exec/files';

const KEY = 'structorizer-web:files';

function load(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

const mem = new MemoryFs(load());

/** Number of changes: components subscribe to it and read the list from `browserFs`. */
export const useFiles = create<{ rev: number }>(() => ({ rev: 0 }));

function persist(): boolean {
  useFiles.setState((s) => ({ rev: s.rev + 1 }));
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(mem.files)));
    return true;
  } catch {
    return false;
  }
}

export const browserFs: VirtualFs = {
  read: (name) => mem.read(name),
  write: (name, content) => {
    const old = mem.read(name);
    mem.write(name, content);
    if (persist()) return true;
    // storage full: keep the last content that is really stored
    if (old === null) mem.remove(name); else mem.write(name, old);
    return false;
  },
  remove: (name) => { mem.remove(normalizePath(name)); persist(); },
  list: () => mem.list(),
};
