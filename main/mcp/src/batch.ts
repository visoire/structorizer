// SPDX-License-Identifier: GPL-3.0-or-later
// Batch conversion like "Structorizer -x GENERATOR ..." and "Structorizer -p [PARSER] ..." of the
// desktop version (Structorizer.java, export() and parse()). Works on normal file paths.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { generateCode, LANGUAGES, type GenOptions, type LangInfo } from '../../web/src/core/gen/generators';
import { IMPORTERS, type SourceImporter } from '../../web/src/core/import';
import { formatArr, parseArr, readArrz, writeArrz } from '../../web/src/core/io/arranger';
import { readNsd } from '../../web/src/core/io/readNsd';
import { suggestFileName, writeNsd } from '../../web/src/core/io/writeNsd';
import { calledRoutine, parseSignature } from '../../web/src/core/lang/analyze';
import { walk, type Diagram } from '../../web/src/core/model';
import { VERSION } from './diagrams';

/** Exit codes: everything done / at least one file failed / wrong command line, nothing done. */
export const EXIT = { ok: 0, failed: 1, usage: 2 } as const;

export interface BatchIo {
  out: (s: string | Uint8Array) => void;
  err: (s: string) => void;
}

const stdio: BatchIo = {
  out: (s) => { process.stdout.write(s); },
  err: (s) => { process.stderr.write(s + '\n'); },
};

class UsageError extends Error {}

// ------------------------------------------------------------------ usage

export function exportUsage(): string {
  return `Usage: structorizer-cli export -x <language> [options] <file.nsd | file.arr | file.arrz[!name...]>...

Writes the program code of diagrams next to each file. A program contains the subroutines and
includables it uses, if they are among the given files or in the same arrangement; the other
diagrams get files of their own. Of an arrangement the programs are exported, or the diagrams
named after "!", for example lib.arrz!sort!search.

  -x, --export <language>   ${wrapList(LANGUAGES.map((l) => l.id))}
  -o, --output <path>       output file, or folder (existing, or with "/" at the end)
  -                         write the code to the standard output
  -f, --force               replace existing files (otherwise name.0.ext, name.1.ext ...)
  -r, --related             also use the other .nsd files in the folder of each diagram
  -k, --separate            one file per diagram, without the subroutines
  -c, --comments-only       write instructions as comments only
  -t, --no-conversion       copy the contents of the elements without conversion
  -l, --line-numbers        line numbers (BASIC, COBOL)
  -e, --encoding <charset>  utf-8 (default), utf-16le, or an 8-bit set such as windows-1252, ibm866
The desktop options -a, -b and -s are accepted and ignored.
`;
}

export function parseUsage(importers: readonly SourceImporter[] = IMPORTERS): string {
  const list = importers.map((i) => `    ${i.id.padEnd(14)} ${i.name} (${i.extensions.map((e) => '.' + e).join(', ')})`);
  return `Usage: structorizer-cli parse [-p] [importer] [options] <source file>...

Creates diagrams from source code. The importer follows from the file extension unless it is given.
Several routines in one file: the program becomes <file>.nsd, every other diagram <file>.<name>.nsd,
together with the arrangement list <file>.arr.

  -o, --output <path>       output file, or folder (existing, or with "/" at the end)
  -z, --archive             several diagrams of one source file: write one <file>.arrz instead
  -f, --force               replace existing files (otherwise name.0.nsd, name.1.nsd ...)
  -e, --encoding <charset>  character set of the source (default: UTF-8, else windows-1252)
The desktop options -g, -l <length>, -s <file> and -v [folder] are accepted and ignored.

Importers:
${list.length ? list.join('\n') : '    (none in this build)'}
`;
}

const exitCodes = '\nExit codes: 0 all files converted, 1 a file failed, 2 wrong command line.\n';

function wrapList(items: string[]): string {
  const lines = [''];
  for (const x of items) {
    const last = lines[lines.length - 1];
    if (last && last.length + x.length > 66) lines.push(x); else lines[lines.length - 1] = last ? `${last}, ${x}` : x;
  }
  return lines.join(',\n' + ' '.repeat(28));
}

// ------------------------------------------------------------------ command line

interface OptionSpec {
  /** Options without a value: spelling -> key. */
  flags: Record<string, string>;
  /** Options with a value. */
  values: Record<string, string>;
  /** Desktop options without a counterpart; "value" and "folder" swallow their argument. */
  ignored: Record<string, 'flag' | 'value' | 'folder'>;
}

interface Parsed { flags: Set<string>; values: Record<string, string>; files: string[]; ignored: string[] }

export function parseOptions(argv: string[], spec: OptionSpec): Parsed {
  const out: Parsed = { flags: new Set(), values: {}, files: [], ignored: [] };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === '--') { out.files.push(...argv.slice(i + 1)); break; }
    let inline: string | undefined;
    const eq = /^(--[a-z-]+)=(.*)$/s.exec(a);
    if (eq) { a = eq[1]; inline = eq[2]; }
    if (Object.hasOwn(spec.flags, a) && inline === undefined) out.flags.add(spec.flags[a]);
    else if (Object.hasOwn(spec.values, a)) {
      const v = inline ?? argv[++i];
      if (v === undefined || v === '') throw new UsageError(`Option ${a} needs a value`);
      out.values[spec.values[a]] = v;
    } else if (Object.hasOwn(spec.ignored, a)) {
      out.ignored.push(a);
      const how = spec.ignored[a];
      if (how === 'value') i++;
      // desktop: "-v" takes the next argument only if it is no option and no file to convert
      else if (how === 'folder' && i + 1 < argv.length && !argv[i + 1].startsWith('-') && !/\.\w+$/.test(argv[i + 1])) i++;
    } else if (a.startsWith('-') && a !== '-') throw new UsageError(`Unknown option ${a}`);
    else out.files.push(a);
  }
  return out;
}

const SHARED_VALUES = { '-o': 'output', '--output': 'output', '-e': 'encoding', '--encoding': 'encoding' };
const SHARED_FLAGS = { '-f': 'force', '--force': 'force', '-h': 'help', '--help': 'help' };

const EXPORT_SPEC: OptionSpec = {
  flags: {
    ...SHARED_FLAGS, '-': 'stdout', '-r': 'related', '--related': 'related', '-k': 'separate', '--separate': 'separate',
    '-c': 'comments', '--comments-only': 'comments', '-t': 'raw', '--no-conversion': 'raw', '-l': 'numbers', '--line-numbers': 'numbers',
  },
  values: { ...SHARED_VALUES, '-x': 'lang', '--export': 'lang' },
  ignored: { '-a': 'flag', '-b': 'flag', '-s': 'value' },
};

const PARSE_SPEC: OptionSpec = {
  flags: { ...SHARED_FLAGS, '-z': 'archive', '--archive': 'archive' },
  values: SHARED_VALUES,
  ignored: { '-g': 'flag', '-l': 'value', '-s': 'value', '-v': 'folder' },
};

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '');

const LANG_ALIASES: Record<string, string> = { delphi: 'pascal', objectpascal: 'pascal', node: 'javascript' };

/** Language by id, by a name of the desktop version ("C++", "Pascal / Delphi") or by file extension. */
export function findLanguage(raw: string): LangInfo | undefined {
  const n = LANG_ALIASES[plain(raw)] ?? plain(raw);
  return LANGUAGES.find((l) => plain(l.id) === n)
    ?? LANGUAGES.find((l) => l.name.split('/').some((x) => plain(x) === n) || plain(l.name) === n)
    ?? LANGUAGES.find((l) => l.ext === n);
}

// parser names of the desktop version -> file extension
const PARSER_ALIASES: Record<string, string> = {
  d7parser: 'pas', delphi: 'pas', ansic99: 'c', c99parser: 'c', cobolparser: 'cob', javase8: 'java', javaparser: 'java', processingparser: 'pde',
};

export function findImporter(raw: string, importers: readonly SourceImporter[] = IMPORTERS): SourceImporter | undefined {
  const n = plain(raw);
  const ext = PARSER_ALIASES[n] ?? n;
  return importers.find((i) => plain(i.id) === n || i.name.split('/').some((x) => plain(x) === n) || plain(i.name) === n)
    ?? importers.find((i) => i.extensions.includes(ext));
}

export const importerForFile = (file: string, importers: readonly SourceImporter[] = IMPORTERS): SourceImporter | undefined =>
  importers.find((i) => i.extensions.includes(path.extname(file).slice(1).toLowerCase()));

// ------------------------------------------------------------------ character sets

function decoder(charset: string, fatal = false): TextDecoder {
  try { return new TextDecoder(charset, { fatal }); } catch { throw new UsageError(`Unknown character set ${charset}`); }
}

export function decodeText(bytes: Uint8Array, charset?: string): string {
  if (charset) return decoder(charset).decode(bytes);
  // old school files are often in the Windows character set; valid UTF-8 is hardly ever anything else
  try { return decoder('utf-8', true).decode(bytes); } catch (e) {
    if (e instanceof UsageError) throw e;
    return decoder('windows-1252').decode(bytes);
  }
}

/** Unknown characters become "?" and are counted, as Java does on the desktop. */
export function encodeText(text: string, charset = 'utf-8'): { bytes: Uint8Array; lost: number } {
  const name = decoder(charset).encoding;
  if (name === 'utf-8') return { bytes: new TextEncoder().encode(text), lost: 0 };
  if (name === 'utf-16le') return { bytes: Buffer.from('\ufeff' + text, 'utf16le'), lost: 0 };
  // Node only encodes Latin-1; the table of any other 8-bit set follows from decoding its 256 bytes
  const table = new Map<string, number>();
  for (let b = 0; b < 256; b++) {
    const c = decoder(name).decode(Uint8Array.of(b));
    if (c.length === 1 && c !== '\ufffd') table.set(c, b);
  }
  if (table.get('ä') === undefined && table.size < 200) throw new UsageError(`Character set ${charset} is not supported for writing`);
  let lost = 0;
  const bytes = Uint8Array.from([...text], (c) => {
    const b = table.get(c);
    if (b === undefined) lost++;
    return b ?? 63;
  });
  return { bytes, lost };
}

// ------------------------------------------------------------------ output files

/** Chooses output names; a file written in this run is never replaced, an older one only with -f. */
class Output {
  private readonly used = new Set<string>();
  constructor(private readonly target: string | undefined, private readonly force: boolean, readonly isFolder: boolean) {}

  static async create(target: string | undefined, force: boolean): Promise<Output> {
    const isDir = !!target && (/[\\/]$/.test(target) || await fs.stat(target).then((s) => s.isDirectory(), () => false));
    return new Output(target, force, isDir);
  }

  get isFile(): boolean { return this.target !== undefined && !this.isFolder; }

  /** Path for `name` (with extension) belonging to the input file `source`. */
  pathFor(source: string, name: string): string {
    if (!this.target) return path.join(path.dirname(source), name);
    return this.isFolder ? path.join(this.target, name) : this.target;
  }

  async write(file: string, data: string | Uint8Array): Promise<string> {
    const ext = path.extname(file);
    const stem = file.slice(0, file.length - ext.length);
    let name = file;
    for (let n = 0; this.used.has(path.resolve(name)) || (!this.force && await exists(name)); n++) name = `${stem}.${n}${ext}`;
    this.used.add(path.resolve(name));
    await fs.mkdir(path.dirname(path.resolve(name)), { recursive: true });
    await fs.writeFile(name, data);
    return name;
  }
}

const exists = (file: string) => fs.access(file).then(() => true, () => false);
const message = (e: unknown) => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'file not found' : (e as Error).message);

async function guarded(io: BatchIo, usage: () => string, run: () => Promise<number>): Promise<number> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.err(`structorizer-cli: ${e.message}\n\n${usage()}`);
    return EXIT.usage;
  }
}

// ------------------------------------------------------------------ -x: diagrams -> code

interface Source { diagram: Diagram; file: string; name: string }
/** Diagrams that know each other, and those to be exported. */
interface Unit { pool: Source[]; starts: Source[] }

const isSub = (d: Diagram, name: string, argc: number) => {
  const s = parseSignature(d);
  return d.diagramType === 'sub' && s.name === name && argc <= s.params.length && argc >= s.params.filter((p) => p.def === undefined).length;
};

/** Everything a program pulls into its file: called subroutines and included diagrams. */
function usedBy(main: Diagram, pool: Diagram[]): Set<Diagram> {
  const found = new Set<Diagram>();
  const add = (d: Diagram | undefined) => { if (d && d !== main && !found.has(d)) { found.add(d); visit(d); } };
  const visit = (d: Diagram) => {
    for (const inc of d.includeList) add(pool.find((p) => p.diagramType === 'includable' && parseSignature(p).name === inc));
    walk(d, (el) => {
      if (el.kind !== 'call' && el.kind !== 'instruction') return;
      for (const line of el.text) {
        const c = calledRoutine(line, d.keywords);
        if (c) add(pool.find((p) => isSub(p, c.name, c.argc)));
      }
    });
  };
  visit(main);
  return found;
}

/** Programs, and all diagrams that are in no program. */
function withoutUsed(sources: Source[]): Source[] {
  const pool = sources.map((s) => s.diagram);
  const used = new Set(pool.filter((d) => d.diagramType === 'program').flatMap((d) => [...usedBy(d, pool)]));
  return sources.filter((s) => !used.has(s.diagram));
}

async function loadNsd(file: string): Promise<Diagram> {
  return readNsd(await fs.readFile(file, 'utf8')).diagram;
}

/** "sort", "sort(2)" or "sort(1-2)", as the desktop Arranger names its diagrams. */
function hasSignature(d: Diagram, wanted: string): boolean {
  const s = parseSignature(d);
  if (s.name === wanted) return true;
  const min = s.params.filter((p) => p.def === undefined).length;
  const max = s.params.length;
  return wanted === `${s.name}(${min === max ? max : `${min}-${max}`})`;
}

async function loadArrangement(spec: string, separate: boolean, fail: (msg: string) => void): Promise<Unit> {
  const [file, ...wanted] = spec.split('!');
  let pool: Source[];
  if (/\.arrz$/i.test(file)) {
    pool = readArrz(new Uint8Array(await fs.readFile(file))).entries.map((e) => ({ diagram: e.diagram, file, name: e.fileName }));
  } else {
    pool = [];
    for (const e of parseArr(await fs.readFile(file, 'utf8'))) {
      const nsd = path.join(path.dirname(file), e.fileName);
      try { pool.push({ diagram: await loadNsd(nsd), file, name: e.fileName }); } catch (err) { fail(`${nsd}: ${message(err)}`); }
    }
  }
  const programs = pool.filter((s) => s.diagram.diagramType === 'program');
  if (!wanted.length) return { pool, starts: programs.length && !separate ? programs : pool };
  const starts: Source[] = [];
  for (const w of wanted) {
    const s = pool.find((x) => hasSignature(x.diagram, w));
    if (s) starts.push(s); else fail(`${file}: no diagram ${w}`);
  }
  return { pool, starts };
}

export function runExport(argv: string[], io: BatchIo = stdio): Promise<number> {
  return guarded(io, exportUsage, async () => {
    const { flags, values, files, ignored } = parseOptions(argv, EXPORT_SPEC);
    if (flags.has('help')) { io.out(exportUsage() + exitCodes); return EXIT.ok; }
    if (!values.lang) throw new UsageError('The language is missing (-x <language>)');
    const lang = findLanguage(values.lang);
    if (!lang) throw new UsageError(`Unknown language ${values.lang}`);
    if (!files.length) throw new UsageError('No diagram files given');
    decoder(values.encoding ?? 'utf-8');
    if (ignored.length) io.err(`Ignored: ${ignored.join(' ')}`);

    let failed = false;
    const fail = (msg: string) => { failed = true; io.err(`*** ${msg}`); };
    const separate = flags.has('separate');
    const single: Source[] = [];
    const units: Unit[] = [];
    for (const f of files) {
      try {
        if (/\.nsd$/i.test(f)) single.push({ diagram: await loadNsd(f), file: f, name: path.basename(f) });
        else if (/\.arrz?(!|$)/i.test(f)) units.push(await loadArrangement(f, separate, fail));
        else fail(`${f}: neither .nsd nor .arr nor .arrz, skipped`);
      } catch (e) { fail(`${f}: ${message(e)}`); }
    }
    if (single.length) units.unshift({ pool: single, starts: separate ? single : withoutUsed(single) });
    if (flags.has('related')) for (const u of units) u.pool = [...u.pool, ...await relatedTo(u.pool)];

    const jobs = units.flatMap((u) => u.starts.map((s) => ({ s, pool: u.pool.map((x) => x.diagram) })));
    const output = await Output.create(values.output, flags.has('force'));
    if (output.isFile && jobs.length > 1) throw new UsageError(`${jobs.length} code files result, but -o names a single file. Use a folder: -o ${values.output}/`);
    const toStdout = flags.has('stdout');
    for (const { s, pool } of jobs) {
      try {
        const opts: GenOptions = {
          pool, involveSubroutines: !separate, version: VERSION,
          instructionsAsComments: flags.has('comments'), noConversion: flags.has('raw'), lineNumbers: flags.has('numbers'),
        };
        const r = generateCode(s.diagram, lang.id, opts);
        // Java requires the name of the public class, the other languages keep the name of the diagram file
        const name = lang.id === 'java' ? r.fileName : s.name.replace(/\.nsd$/i, '') + '.' + lang.ext;
        const { bytes, lost } = encodeText(r.code, values.encoding);
        if (lost) io.err(`${name}: ${lost} character(s) do not exist in ${values.encoding}, replaced by "?"`);
        if (toStdout) {
          if (jobs.length > 1) io.out(`======= 8< ======= ${name} =======\n`);
          io.out(bytes);
          if (values.output === undefined) continue;
        }
        const written = await output.write(output.pathFor(s.file, name), bytes);
        if (!toStdout) io.out(`${written}\n`);
      } catch (e) {
        if (e instanceof UsageError) throw e;
        fail(`${s.file}: ${message(e)}`);
      }
    }
    return failed ? EXIT.failed : EXIT.ok;
  });
}

async function relatedTo(pool: Source[]): Promise<Source[]> {
  const known = new Set(pool.map((s) => path.resolve(path.dirname(s.file), s.name)));
  const out: Source[] = [];
  for (const dir of new Set(pool.map((s) => path.dirname(s.file)))) {
    for (const name of (await fs.readdir(dir)).sort()) {
      const file = path.join(dir, name);
      if (!/\.nsd$/i.test(name) || known.has(path.resolve(file))) continue;
      try { out.push({ diagram: await loadNsd(file), file, name }); } catch { /* unreadable neighbour: not needed */ }
    }
  }
  return out;
}

// ------------------------------------------------------------------ -p: source code -> diagrams

/** File names for the diagrams of one source: "demo.nsd" for the program, "demo.sort.nsd" for its routine. */
export function nsdNames(diagrams: Diagram[], stem: string): string[] {
  return diagrams.map((d) => (diagrams.length > 1 && d.diagramType !== 'program' ? `${stem}.${suggestFileName(d)}` : `${stem}.nsd`));
}

export function runParse(argv: string[], io: BatchIo = stdio, importers: readonly SourceImporter[] = IMPORTERS): Promise<number> {
  return guarded(io, () => parseUsage(importers), async () => {
    const rest = /^(-p|--parse)$/.test(argv[0] ?? '') ? argv.slice(1) : [...argv];
    // like the desktop: a first word without dot that is no file names the importer
    let importer: SourceImporter | undefined;
    if (rest.length > 1 && !rest[0].startsWith('-') && !rest[0].includes('.') && !await exists(rest[0])) {
      const word = rest.shift()!;
      importer = findImporter(word, importers);
      if (!importer) io.err(`*** No importer "${word}". The file extension decides.`);
    }
    const { flags, values, files, ignored } = parseOptions(rest, PARSE_SPEC);
    if (flags.has('help')) { io.out(parseUsage(importers) + exitCodes); return EXIT.ok; }
    if (!files.length) throw new UsageError('No source files given');
    if (values.encoding) decoder(values.encoding);
    if (ignored.length) io.err(`Ignored: ${ignored.join(' ')}`);

    const output = await Output.create(values.output, flags.has('force'));
    let failed = false;
    for (const file of files) {
      try {
        const imp = importer ?? importerForFile(file, importers);
        if (!imp) throw new Error(`no importer for "${path.extname(file) || 'files without extension'}"`);
        const { diagrams, warnings } = imp.parse(decodeText(await fs.readFile(file), values.encoding), { fileName: path.basename(file) });
        for (const w of warnings) io.err(`${file}: ${w}`);
        if (!diagrams.length) throw new Error('contains no program or routine');
        const stem = path.basename(file, path.extname(file));
        const target = output.isFile ? values.output!.replace(/\.(nsd|arrz?)$/i, '') : output.pathFor(file, stem);
        const dir = path.dirname(target);
        const base = path.basename(target);
        if (diagrams.length > 1 && flags.has('archive')) {
          const items = nsdNames(diagrams, base).map((fileName, i) => ({ diagram: diagrams[i], fileName }));
          io.out(`${await output.write(path.join(dir, `${base}.arrz`), writeArrz(items, base))}\n`);
          continue;
        }
        const written: string[] = [];
        for (const [i, name] of nsdNames(diagrams, base).entries()) {
          written.push(await output.write(path.join(dir, name), writeNsd(diagrams[i], `${VERSION} CLI`)));
          io.out(`${written[i]}\n`);
        }
        if (diagrams.length > 1) {
          const list = diagrams.map((d, i) => {
            const sig = parseSignature(d);
            const sub = d.diagramType === 'sub';
            return {
              x: 40 + (i % 3) * 320, y: 40 + Math.floor(i / 3) * 260, fileName: path.basename(written[i]), name: sig.name,
              minArgs: sub ? sig.params.filter((p) => p.def === undefined).length : -1, maxArgs: sub ? sig.params.length : -1,
            };
          });
          io.out(`${await output.write(path.join(dir, `${base}.arr`), formatArr(list))}\n`);
        }
      } catch (e) {
        failed = true;
        io.err(`*** ${file}: ${message(e)}`);
      }
    }
    return failed ? EXIT.failed : EXIT.ok;
  });
}
