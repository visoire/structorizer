// Batch conversion: the real command line for the export, runParse() and import-code with a made-up
// importer (independent of the importers of this build).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(pkg, 'dist', 'cli.js');
const root = mkdtempSync(path.join(tmpdir(), 'structorizer-batch-'));
// in dist/, so that the external packages are found
const bundle = path.join(pkg, 'dist', `batch-test-${process.pid}.mjs`);
let passed = 0;
const step = async (label, fn) => { await fn(); passed++; console.log(`ok  ${label}`); };

try {
  await build({
    stdin: {
      contents: `export * from './src/batch'; export { createStructorizerMcpServer } from './src/server';
        export { buildDiagram, Workspace } from './src/diagrams'; export { writeNsd } from '../web/src/core/io/writeNsd';
        export { readArrz, writeArrz } from '../web/src/core/io/arranger';`,
      resolveDir: pkg, loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', target: 'node20', packages: 'external', outfile: bundle, logLevel: 'error',
  });
  const m = await import(pathToFileURL(bundle).href);

  const say = (t) => [{ kind: 'instruction', text: t }];
  const main = m.buildDiagram('program', 'Main', undefined, [{ kind: 'instruction', text: 'x <- "Größe €"' }, { kind: 'call', text: 'y <- twice(4)' }]);
  const twice = m.buildDiagram('sub', 'twice(n: int): int', undefined, say('return 2 * n'));
  const lone = m.buildDiagram('sub', 'lone()', undefined, say('OUTPUT 1'));
  const dir = (name, files = {}) => {
    const d = path.join(root, name);
    mkdirSync(d, { recursive: true });
    for (const [f, data] of Object.entries(files)) writeFileSync(path.join(d, f), data);
    return d;
  };
  const run = (cwd, ...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const names = (d) => readdirSync(d).sort();

  await step('exports several diagrams, called subroutines go into the program', () => {
    const d = dir('a', { 'main.nsd': m.writeNsd(main), 'twice.nsd': m.writeNsd(twice), 'lone.nsd': m.writeNsd(lone) });
    const r = run(d, 'export', '-x', 'python', 'main.nsd', 'twice.nsd', 'lone.nsd');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.trim().split('\n').sort(), ['lone.py', 'main.py']);
    assert.match(readFileSync(path.join(d, 'main.py'), 'utf8'), /def twice\(/);
    // desktop spelling, existing files are kept unless -f is given
    assert.equal(run(d, '-x', 'Python', 'lone.nsd').out.trim(), 'lone.0.py');
    assert.equal(run(d, '-x', 'Python', '-f', 'lone.nsd').out.trim(), 'lone.py');
  });

  await step('knows -r, -k, folders and the standard output', () => {
    const d = path.join(root, 'a');
    assert.doesNotMatch(run(d, '-x', 'c', '-', 'main.nsd').out, /int twice\(int n\)/);
    assert.match(run(d, '-x', 'c', '-', '-r', 'main.nsd').out, /int twice\(int n\)/);
    const r = run(d, '-x', 'java', '-k', '-o', 'out/', 'main.nsd', 'twice.nsd');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(names(path.join(d, 'out')), ['Main.java', 'Twice.java']);
    assert.doesNotMatch(readFileSync(path.join(d, 'out', 'Main.java'), 'utf8'), /int twice\(/);
    const all = run(d, '-x', 'c', '-', 'main.nsd', 'lone.nsd').out;
    assert.equal(all.match(/8</g).length, 2);
  });

  await step('exports arrangements, all programs or the named diagrams', () => {
    const items = [main, twice, lone].map((diagram, i) => ({ diagram, fileName: ['main', 'twice', 'lone'][i] + '.nsd' }));
    const d = dir('b', { 'all.arrz': m.writeArrz(items, 'all') });
    assert.equal(run(d, '-x', 'c', 'all.arrz').code, 0);
    assert.deepEqual(names(d), ['all.arrz', 'main.c']);
    assert.match(readFileSync(path.join(d, 'main.c'), 'utf8'), /int twice\(int n\)/);
    assert.equal(run(d, '-x', 'c', '-o', 'x.c', 'all.arrz!twice(1)').code, 0);
    assert.match(readFileSync(path.join(d, 'x.c'), 'utf8'), /twice/);
    const miss = run(d, '-x', 'c', '-f', 'all.arrz!nothing!lone');
    assert.equal(miss.code, 1);
    assert.match(miss.err, /no diagram nothing/);
    assert.ok(existsSync(path.join(d, 'lone.c')));
    // .arr: the diagrams lie next to the list
    const e = dir('c', { 'main.nsd': m.writeNsd(main), 'twice.nsd': m.writeNsd(twice), 'l.arr': '0,0,"main.nsd"\n9,9,"twice.nsd"\n' });
    assert.equal(run(e, '-x', 'pascal', 'l.arr').out.trim(), 'main.pas');
  });

  await step('writes other character sets', () => {
    const d = path.join(root, 'a');
    run(d, '-x', 'python', '-e', 'windows-1252', '-o', 'w.py', 'main.nsd');
    assert.ok(readFileSync(path.join(d, 'w.py')).includes(Buffer.from([0x47, 0x72, 0xf6, 0xdf, 0x65, 0x20, 0x80])));
    const r = run(d, '-x', 'python', '-e', 'iso-8859-2', '-o', 'l2.py', 'main.nsd');
    assert.equal(r.code, 0);
    assert.match(r.err, /1 character\(s\) do not exist/);
    assert.equal(m.decodeText(Uint8Array.of(0x67, 0xf6)), 'gö');
    assert.equal(m.decodeText(new TextEncoder().encode('gö')), 'gö');
  });

  await step('reports wrong command lines with code 2 and failed files with code 1', () => {
    const d = path.join(root, 'a');
    for (const [args, msg] of [
      [['-x', 'klingon', 'main.nsd'], /Unknown language/], [['-x', 'c'], /No diagram files/], [['-x'], /needs a value/],
      [['-x', 'c', '--wrong', 'main.nsd'], /Unknown option/], [['export', '-x', 'c', '-e', 'utf-99', 'main.nsd'], /Unknown character set/],
      [['-x', 'c', '-o', 'one.c', 'main.nsd', 'lone.nsd'], /Use a folder/], [['parse'], /No source files/],
    ]) {
      const r = run(d, ...args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, msg);
    }
    assert.equal(existsSync(path.join(d, 'one.c')), false);
    const r = run(d, '-x', 'php', 'missing.nsd', 'lone.nsd');
    assert.equal(r.code, 1);
    assert.match(r.err, /missing\.nsd: file not found/);
    assert.equal(r.out.trim(), 'lone.php');
    assert.equal(run(d, 'parse', 'x.unknown').code, 1);
    assert.equal(run(d, 'export', '--help').code, 0);
    assert.match(run(d, 'export', 'main.nsd').out, /Wrote main\.svg/); // the picture export is unchanged
  });

  // ---------------------------------------------------------------- import with a made-up importer
  const fake = {
    id: 'fake', name: 'Fake / Pretend', extensions: ['fk', 'fake'],
    parse(text, { fileName } = {}) {
      if (text.startsWith('bad')) throw new Error('line 1: syntax error');
      const heads = text.trim().split('\n');
      return {
        diagrams: heads.map((h) => m.buildDiagram(h.includes('(') ? 'sub' : 'program', h, fileName, [])),
        warnings: heads.length > 2 ? ['line 3: goto skipped'] : [],
      };
    },
  };
  const parse = async (...args) => {
    const io = { o: '', e: '', out: (s) => { io.o += s; }, err: (s) => { io.e += s + '\n'; } };
    const code = await m.runParse(args, io, [fake]);
    return { code, out: io.o, err: io.e };
  };

  await step('parses source files into diagrams and an arrangement', async () => {
    const d = dir('p', { 'one.fk': 'Solo', 'three.fk': 'Main\nf(a)\nf(a, b)', 'bad.fk': 'bad' });
    const f = (n) => path.join(d, n);
    assert.equal((await parse(f('one.fk'))).code, 0);
    const r = await parse('-p', 'pretend', f('three.fk'));
    assert.equal(r.code, 0);
    assert.match(r.err, /goto skipped/);
    assert.deepEqual(names(d), ['bad.fk', 'one.fk', 'one.nsd', 'three.arr', 'three.f.0.nsd', 'three.f.nsd', 'three.fk', 'three.nsd']);
    assert.match(readFileSync(f('three.arr'), 'utf8'), /"three\.f\.0\.nsd","f",2,2/);
    const bad = await parse(f('bad.fk'), f('one.fk'));
    assert.equal(bad.code, 1);
    assert.match(bad.err, /syntax error/);
    assert.match(bad.out, /one\.0\.nsd/);
  });

  await step('parses into archives, folders and named files', async () => {
    const d = path.join(root, 'p');
    const f = (n) => path.join(d, n);
    assert.equal((await parse('-z', '-o', f('z/'), f('three.fk'), f('one.fk'))).code, 0);
    assert.deepEqual(names(f('z')), ['one.nsd', 'three.arrz']);
    const { entries } = m.readArrz(new Uint8Array(readFileSync(f('z/three.arrz'))));
    assert.deepEqual(entries.map((e) => e.diagram.text[0]), ['Main', 'f(a)', 'f(a, b)']);
    assert.equal((await parse('-f', '-o', f('named.nsd'), f('one.fk'), f('one.fk'))).out.trim(), `${f('named.nsd')}\n${f('named.0.nsd')}`);
    const word = await parse('nonsense', '-f', '-l', '80', '-v', '.', f('one.fk'));
    assert.equal(word.code, 0);
    assert.match(word.err, /No importer "nonsense"[^]*Ignored: -l -v/);
    assert.match((await parse('--help')).out, /fake +Fake \/ Pretend \(\.fk, \.fake\)/);
  });

  await step('import-code saves the diagrams into the workspace', async () => {
    const server = m.createStructorizerMcpServer(new m.Workspace(dir('ws')), [fake]);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'batch-test', version: '1.0.0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (args) => client.callTool({ name: 'import-code', arguments: args });
    const ok = await call({ language: '.fk', source: 'Main\nf(a)\nf(a, b)', dir: 'in' });
    assert.ok(!ok.isError, ok.content[0].text);
    assert.match(ok.content[0].text, /goto skipped/);
    assert.deepEqual(names(path.join(root, 'ws', 'in')), ['Main.nsd', 'f.nsd', 'f_2.nsd']);
    assert.equal((await call({ language: 'fake', source: 'Main', dir: 'in' })).isError, true);
    assert.ok(!(await call({ language: 'fake', source: 'Main', dir: 'in', overwrite: true })).isError);
    assert.equal((await call({ language: 'fake', source: 'Main', dir: '../out' })).isError, true);
    await client.close();
  });
} finally {
  rmSync(bundle, { force: true });
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${passed} batch checks passed`);
