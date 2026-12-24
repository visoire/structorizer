// SPDX-License-Identifier: GPL-3.0-or-later
// Text file API of the Executor (user guide "File API", desktop Executor.builtInFunctions) on a
// virtual file system: a browser page may not touch the disk, so the files live in the browser.

export interface VirtualFs {
  /** Content of a file, or null if it does not exist. */
  read(name: string): string | null;
  /** Store a file; false if the storage is full or blocked. */
  write(name: string, content: string): boolean;
  remove(name: string): void;
  list(): { name: string; size: number }[];
}

/** "./data/list.txt" and "C:\\temp\\list.txt" name files without a real folder tree: normalise only. */
export function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^(\.?\/)+/, '').replace(/\/{2,}/g, '/');
}

export class MemoryFs implements VirtualFs {
  readonly files = new Map<string, string>();
  constructor(init: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(init)) this.files.set(normalizePath(k), v);
  }
  read(name: string): string | null { return this.files.get(normalizePath(name)) ?? null; }
  write(name: string, content: string): boolean { this.files.set(normalizePath(name), content); return true; }
  remove(name: string): void { this.files.delete(normalizePath(name)); }
  list(): { name: string; size: number }[] {
    return [...this.files].map(([name, c]) => ({ name, size: c.length })).sort((a, b) => a.name.localeCompare(b.name));
  }
}

type Handle =
  | { mode: 'r'; name: string; text: string; pos: number }
  | { mode: 'w'; name: string; chunks: string[]; dirty: boolean };

export type FileValue = number | boolean | string | null | FileValue[];

const FILE_ARITY: Record<string, number> = {
  fileopen: 1, filecreate: 1, fileappend: 1, fileclose: 1, fileeof: 1,
  fileread: 1, filereadchar: 1, filereadint: 1, filereaddouble: 1, filereadline: 1,
  filewrite: 2, filewriteline: 2,
};

/** Names of the file routines in lower case. */
export const FILE_ROUTINES: readonly string[] = Object.keys(FILE_ARITY);

export const isFileRoutine = (name: string): boolean => name.trim().toLowerCase() in FILE_ARITY;

/** Open files of one execution. Handles count from 1 and are never reused, as on the desktop. */
export class FileTable {
  private handles: (Handle | null)[] = [];
  constructor(private readonly fs: VirtualFs) {}

  call(rawName: string, args: unknown[], format: (v: unknown) => string): FileValue {
    const name = rawName.trim().toLowerCase();
    if (args.length < FILE_ARITY[name]) throw new Error(`${rawName}() needs ${FILE_ARITY[name]} argument(s)`);
    switch (name) {
      case 'fileopen': {
        const text = this.fs.read(String(args[0]));
        if (text === null) return -2; // file not found
        return this.handles.push({ mode: 'r', name: String(args[0]), text: text.replace(/\r\n?/g, '\n'), pos: 0 });
      }
      case 'filecreate':
      case 'fileappend': {
        const path = String(args[0]);
        if (normalizePath(path) === '') return -2;
        const old = name === 'fileappend' ? this.fs.read(path) ?? '' : '';
        if (!this.fs.write(path, old)) return -3; // storage full or blocked
        return this.handles.push({ mode: 'w', name: path, chunks: old ? [old] : [], dirty: false });
      }
      case 'fileclose': {
        const i = Math.trunc(Number(args[0])) - 1;
        const h = this.handles[i];
        if (h) { this.flush(h); this.handles[i] = null; }
        return null;
      }
      case 'fileeof': return !/\S/.test(this.rest(this.reader(args[0])));
      case 'filereadline': {
        const h = this.reader(args[0]);
        if (h.pos >= h.text.length) throw new Error(`End of file "${h.name}" reached`);
        const nl = h.text.indexOf('\n', h.pos);
        const line = h.text.slice(h.pos, nl < 0 ? undefined : nl);
        h.pos = nl < 0 ? h.text.length : nl + 1;
        return line;
      }
      case 'filereadchar': {
        const h = this.reader(args[0]);
        if (h.pos >= h.text.length) throw new Error(`End of file "${h.name}" reached`);
        return h.text[h.pos++];
      }
      case 'filereadint': {
        const h = this.reader(args[0]);
        const tok = this.peekToken(h);
        if (!/^[+-]?\d+$/.test(tok)) throw new Error(`"${tok}" in file "${h.name}" is no integer`);
        this.takeToken(h);
        return parseInt(tok, 10);
      }
      case 'filereaddouble': {
        const h = this.reader(args[0]);
        const tok = this.peekToken(h);
        if (!isNumeral(tok)) throw new Error(`"${tok}" in file "${h.name}" is no number`);
        this.takeToken(h);
        return parseFloat(tok);
      }
      case 'fileread': return this.scanValue(this.reader(args[0]));
      default: { // filewrite, filewriteline
        const h = this.handles[Math.trunc(Number(args[0])) - 1];
        if (!h || h.mode !== 'w') throw new Error('Invalid file number, or file not open for writing');
        h.chunks.push(format(args[1]) + (name === 'filewriteline' ? '\n' : ''));
        h.dirty = true;
        return null;
      }
    }
  }

  /** Write everything back and forget the handles (end or abort of the execution). */
  closeAll(): void {
    for (const h of this.handles) if (h) this.flush(h);
    this.handles = [];
  }

  private flush(h: Handle): void {
    if (h.mode !== 'w' || !h.dirty) return;
    h.dirty = false;
    if (!this.fs.write(h.name, h.chunks.join(''))) throw new Error(`File "${h.name}" could not be stored (browser storage full)`);
  }

  private reader(no: unknown): Handle & { mode: 'r' } {
    const h = this.handles[Math.trunc(Number(no)) - 1];
    if (!h || h.mode !== 'r') throw new Error('Invalid file number, or file not open for reading');
    return h;
  }

  private rest(h: Handle & { mode: 'r' }): string { return h.text.slice(h.pos); }

  private peekToken(h: Handle & { mode: 'r' }): string {
    const m = /^\s*(\S+)/.exec(this.rest(h));
    if (!m) throw new Error(`End of file "${h.name}" reached`);
    return m[1];
  }

  private takeToken(h: Handle & { mode: 'r' }): void { h.pos += /^\s*\S+/.exec(this.rest(h))![0].length; }

  /** fileRead: the next number, quoted string, {list} or plain word (structorizerGetScannedObject). */
  private scanValue(h: Handle & { mode: 'r' }): FileValue {
    const tok = this.peekToken(h);
    h.pos += /^\s*/.exec(this.rest(h))![0].length;
    const quoted = /^"[^"]*"|^'[^']*'/.exec(this.rest(h));
    if (quoted) { h.pos += quoted[0].length; return quoted[0].slice(1, -1); }
    const list = /^\{([^}]*)\}/.exec(this.rest(h));
    if (list) {
      h.pos += list[0].length;
      return list[1].trim() === '' ? [] : list[1].split(',').map((x) => literal(x.trim()));
    }
    h.pos += tok.length;
    return literal(tok);
  }
}

const isNumeral = (s: string) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s);

function literal(s: string): FileValue {
  if (isNumeral(s)) return Number(s);
  const q = /^(["'])(.*)\1$/s.exec(s);
  return q ? q[2] : s;
}
