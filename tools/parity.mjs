import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = await realpath(resolve(scriptDir, scriptDir.endsWith(`${sep}target`) ? '../..' : '..'));
const { inventory } = await import(pathToFileURL(join(root, 'tools', 'inventory.mjs')));
const { writeFixtures } = await import(pathToFileURL(join(root, 'tools', 'make-fixtures.mjs')));
const structures = ['bins', 'type', 'flat', 'disk'];
const exe = join(root, 'engine', 'target', 'release', process.platform === 'win32' ? 'TotalCollect.exe' : 'TotalCollect');
const requested = process.argv.slice(2);
const timeoutMs = Number(process.env.TOTALCOLLECT_PARITY_TIMEOUT_MS ?? 300_000);
assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647,
  'TOTALCOLLECT_PARITY_TIMEOUT_MS must be a positive timeout in milliseconds');
const inside = (parent, path) => {
  const rel = relative(parent, path);
  return Boolean(rel) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};
const unix = path => path.split(sep).join('/');

async function* walk(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const entry of entries) {
    const path = join(folder, entry.name);
    yield { path, entry };
    if (entry.isDirectory()) yield* walk(path);
  }
}

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function sourceHashes(projects) {
  const paths = new Set(projects);
  for (const directory of new Set(projects.map(dirname))) {
    for await (const { path, entry } of walk(directory)) {
      if (entry.isFile() && /\.(prproj|aep)$/i.test(path)) paths.add(path);
    }
  }
  for (const project of projects) {
    const input = await inventory(project);
    for (const { path } of input.afterEffects) paths.add(path);
  }
  const snapshot = new Map();
  for (const path of [...paths].sort()) snapshot.set(path, await digest(path));
  return snapshot;
}

function run(program, args) {
  return new Promise((accept, reject) => {
    const start = performance.now();
    const child = spawn(program, args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    child.stdout.on('data', data => stdout.push(data));
    child.stderr.on('data', data => stderr.push(data));
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      accept({
        code, signal, expired, ms: performance.now() - start,
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      });
    });
  });
}

function journal(text) {
  const map = new Map();
  for (const line of text.split('\n').filter(Boolean)) {
    // Timestamps differ per run; whether an AEP was stamped at all must still match.
    const { destMtimeMs, relinkedMtimeMs, ...record } = JSON.parse(line);
    if (relinkedMtimeMs !== undefined) record.relinked = true;
    if (!map.has(record.dest)) map.set(record.dest, []);
    map.get(record.dest).push(record);
  }
  return new Map([...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

async function verifyLog(dest) {
  const directory = join(dest, '.totalcollect', 'logs');
  const files = await readdir(directory);
  assert.equal(files.length, 1, 'Expected one collection log');
  const line = (await readFile(join(directory, files[0]), 'utf8'))
    .split('\n').find(line => line.includes('  [verify] '));
  assert.ok(line, 'Collection log has no verification result');
  const start = line.indexOf('  {', line.indexOf('  [verify] '));
  assert.ok(start >= 0, 'Collection log has no verification JSON');
  const result = JSON.parse(line.slice(start + 2));
  assert.deepEqual(Object.keys(result).sort(), ['checked', 'ok', 'problems']);
  return result;
}

async function snapshot(dest) {
  const tree = new Map(), projectBytes = new Map();
  let records = new Map();
  for await (const { path, entry } of walk(dest)) {
    const key = unix(relative(dest, path));
    if (key === '.totalcollect/logs' || key.startsWith('.totalcollect/logs/')) continue;
    if (entry.isDirectory()) {
      tree.set(key, { directory: true });
      continue;
    }
    assert.ok(entry.isFile(), 'Unexpected output entry: ' + key);
    let bytes;
    if (key === '.totalcollect/journal.jsonl') {
      records = journal(await readFile(path, 'utf8'));
      bytes = Buffer.from(JSON.stringify([...records]));
    } else if (/\.(prproj|aep)$/i.test(key)) {
      bytes = await readFile(path);
      if (/\.prproj$/i.test(key)) bytes = gunzipSync(bytes);
      projectBytes.set(key, bytes);
    } else if (key === 'READ ME - TotalCollect.txt') {
      bytes = Buffer.from((await readFile(path, 'utf8')).replace(
        /^Date: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z(?=\r?$)/m, 'Date: <ISO>'));
    } else if (key === 'TotalCollect-report.md') {
      bytes = Buffer.from((await readFile(path, 'utf8')).replace(/^- Time \d+(?:\.\d+)? s$/m, '- Time <n> s'));
    }
    tree.set(key, bytes === undefined
      ? { size: (await lstat(path)).size, sha256: await digest(path) }
      : { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return { tree, projectBytes, records, verify: await verifyLog(dest) };
}

function compareSnapshots(expected, actual) {
  const differences = [];
  for (const key of new Set([...expected.tree.keys(), ...actual.tree.keys()])) {
    const a = expected.tree.get(key), b = actual.tree.get(key);
    if (!a || !b) differences.push((a ? 'Rust' : 'Node') + ' missing ' + key);
    else if (a.size !== b.size || a.sha256 !== b.sha256 || a.directory !== b.directory) differences.push('File ' + key);
    else if (expected.projectBytes.has(key) && !expected.projectBytes.get(key).equals(actual.projectBytes.get(key))) {
      differences.push('Project bytes ' + key);
    }
  }
  for (const [label, a, b] of [['journal', expected.records, actual.records], ['verify', expected.verify, actual.verify]]) {
    try { assert.deepEqual(b, a); } catch { differences.push(label + ' differs'); }
  }
  return differences;
}

function compareCli(node, rust) {
  const differences = [];
  if (node.code !== rust.code) differences.push('exit codes ' + node.code + ' / ' + rust.code);
  for (const key of ['stdout', 'stderr']) {
    if (node[key].replaceAll('\r\n', '\n') !== rust[key].replaceAll('\r\n', '\n')) {
      differences.push(key + ' differs');
    }
  }
  return differences;
}

async function guardedScratch() {
  const out = join(root, 'out');
  await mkdir(out, { recursive: true });
  assert.equal(await realpath(out), out, 'Redirected out directory');
  assert.ok((await lstat(out)).isDirectory());
  const parity = join(out, 'parity');
  await mkdir(parity).catch(error => { if (error.code !== 'EEXIST') throw error; });
  assert.equal(await realpath(parity), parity, 'Redirected parity directory');
  assert.ok((await lstat(parity)).isDirectory());
  return parity;
}

async function compare(project, structure, scratch) {
  const dest = await mkdtemp(join(scratch, 'package-'));
  let owned = await lstat(dest, { bigint: true });
  let node, rust, differences = [];
  async function removeOwned() {
    assert.ok(inside(scratch, dest) && inside(join(root, 'out', 'parity'), dest));
    assert.equal(await realpath(dest), dest, 'Redirected parity destination');
    const current = await lstat(dest, { bigint: true });
    assert.ok(current.isDirectory() && owned.dev === current.dev && owned.ino === current.ino,
      'Parity destination replaced during run');
    await rm(dest, { recursive: true });
  }
  const args = [project, dest, '--structure', structure, '--hash'];
  try {
    node = await run(process.execPath, [join(root, 'tools', 'collect.mjs'), ...args]);
    if (node.expired) throw Error(`Node timed out after ${timeoutMs} ms`);
    if (node.signal) throw Error('Node terminated with ' + node.signal);
    let expected;
    try { expected = await snapshot(dest); }
    catch (error) { differences.push('Node output: ' + error.message + (node.stderr ? ' / ' + node.stderr.trim() : '')); }
    await removeOwned();
    owned = null;
    await mkdir(dest);
    owned = await lstat(dest, { bigint: true });
    rust = await run(exe, args);
    if (rust.expired) throw Error(`Rust timed out after ${timeoutMs} ms`);
    if (rust.signal) throw Error('Rust terminated with ' + rust.signal);
    let actual;
    try { actual = await snapshot(dest); }
    catch (error) { differences.push('Rust output: ' + error.message + (rust.stderr ? ' / ' + rust.stderr.trim() : '')); }
    differences.push(...compareCli(node, rust));
    if (expected && actual) differences.push(...compareSnapshots(expected, actual));
  } catch (error) {
    differences.push(error.message);
  } finally {
    if (owned) {
      try { await removeOwned(); } catch (error) { differences.push('Cleanup: ' + error.message); }
    }
  }
  return { node, rust, differences };
}

async function main() {
  const parity = await guardedScratch();
  await lstat(exe);
  const scratch = await mkdtemp(join(parity, 'run-'));
  // Written fresh with their real location, so After Effects links resolve too.
  const fixtures = (await writeFixtures(join(scratch, 'sources'), { live: true })).filter(path => /\.prproj$/i.test(path));
  const projects = requested.length === 1 && requested[0] === '--fixtures' ? fixtures
    : requested.length ? requested.map(path => resolve(path)) : fixtures;
  const before = await sourceHashes(projects);
  console.log('Source .prproj and .aep files hashed before run: ' + before.size);
  const rows = [];
  let unchanged = false;
  try {
    for (const source of projects) {
      for (const structure of structures) {
        console.log(`Comparing ${source} (${structure})`);
        const { node, rust, differences } = await compare(source, structure, scratch);
        const name = inside(root, source) ? unix(relative(root, source)) : unix(relative(dirname(dirname(source)), source));
        rows.push({
          Project: name, Layout: structure, 'Node s': node ? (node.ms / 1000).toFixed(3) : '—',
          'Rust s': rust ? (rust.ms / 1000).toFixed(3) : '—', 'Node exit': node?.code ?? '—',
          'Rust exit': rust?.code ?? '—', Parity: differences.length ? 'FAIL' : 'PASS',
        });
        if (differences.length) console.error(name + ' / ' + structure + ' — ' + differences.slice(0, 8).join(' | '));
      }
    }
  } finally {
    const after = await sourceHashes(projects);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path));
    unchanged = changed.length === 0;
    console.table(rows);
    console.log('Source .prproj and .aep hashes unchanged: ' + (unchanged ? 'yes' : 'no') + ' (' + before.size + ' before, ' + after.size + ' after)');
    for (const path of changed) console.error('Source hash changed: ' + path);
  }
  if (!unchanged || rows.some(row => row.Parity === 'FAIL')) process.exitCode = 1;
}

export { compareCli, compareSnapshots, exe, root, run, snapshot, sourceHashes, structures, walk };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

