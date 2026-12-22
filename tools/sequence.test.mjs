// A chosen sequence must give the same package from both engines: same files, same project, same bins.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { parsePrproj } from '../src/core/prproj.js';
import { writeFixtures } from './make-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const exe = join(root, 'engine/target/release/TotalCollect.exe');

test('choosing a sequence gives the same package in Node and Rust', { skip: !existsSync(exe) && 'Build the exe first' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totalcollect-sequence-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await writeFixtures(dir, { live: true });
  const project = join(dir, 'harbour-lights', 'Harbour Lights.prproj');
  const { sequences } = parsePrproj(gunzipSync(await readFile(project)).toString('utf8'));
  const chosen = sequences.find(({ name }) => name === 'Titles Nest').id;
  const dest = join(dir, 'package');
  async function collect(command, ...prefix) {
    const run = spawnSync(command, [...prefix, project, dest, '--structure', 'type', '--sequence', chosen], { encoding: 'utf8' });
    const files = (await readdir(dest, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
      .map((entry) => relative(dest, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).filter((name) => !name.startsWith('.totalcollect/')).sort();
    const xml = gunzipSync(await readFile(join(dest, 'Harbour Lights.prproj'))).toString('utf8');
    await rm(dest, { recursive: true });
    return { code: run.status, files, xml };
  }
  const node = await collect(process.execPath, join(root, 'tools/collect.mjs'));
  const rust = await collect(exe);
  assert.deepEqual(rust, node);
  assert.deepEqual(parsePrproj(node.xml).items.filter(({ binPath }) => binPath[0] === 'Main Sequences').map(({ name }) => name), ['Titles Nest']);
  assert.ok(!node.files.some((name) => name.endsWith('Gulls & Rope.mp4')), 'Media of other sequences was copied');
});
