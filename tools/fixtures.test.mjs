import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { writeFixtures } from './make-fixtures.mjs';

test('the saved sample projects match the script that writes them', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totalcollect-fixtures-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = fileURLToPath(new URL('../fixtures/', import.meta.url));
  // Compressed bytes can differ between Node versions, the content cannot.
  const content = async (path) => { const bytes = await readFile(path); return /\.prproj$/.test(path) ? gunzipSync(bytes) : bytes; };
  for (const path of await writeFixtures(dir)) {
    const name = relative(dir, path);
    assert.ok((await content(path)).equals(await content(join(saved, name))), name + ' differs. Run npm run fixtures');
  }
});
