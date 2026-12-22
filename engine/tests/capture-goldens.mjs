import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, basename, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { planCollect, pathKey } from '../../src/core/planner.js';
import { rewritePrproj } from '../../src/core/prproj.js';
import { rewriteAep } from '../../src/core/aep.js';
import { pointerHtml } from '../../src/core/pointer.js';
import { sha256 } from '../../src/core/hash.js';
import { gzip } from '../../src/core/gzip.js';

// Fonts come from the sample folder, so goldens are the same on every computer.
process.env.WINDIR = resolve('fixtures/windows');
delete process.env.LOCALAPPDATA;
process.env.APPDATA = resolve('fixtures/windows/Roaming');
const { inventory } = await import('../../tools/inventory.mjs');
const portable = (value) => JSON.parse(JSON.stringify(value), (_, entry) =>
  typeof entry === 'string' ? entry.replaceAll(process.cwd(), 'D:\\totalcollect') : entry);
const gold = new URL('./golden/', import.meta.url);
const save = (name, data) => writeFileSync(new URL(name, gold), data);
const json = (name, value) => save(name, JSON.stringify(value) + '\n');
const digest = (bytes) => { const hash = sha256(); hash.update(bytes); return hash.hex(); };
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
const paths = [
  ['C:\\Cafe\u0301\\a\\..\\MEDIA.mov', '/'], ['\\\\?\\UNC\\Server\\Share\\A\\..\\B', '/'],
  ['..\\A.mov', 'E:/main/project'], ['./Cafe\u0301.MOV', '/work/a'], ['//Host/Share', '/'], ['/', 'E:/work'],
];
json('path-keys.json', paths.map(([path, base]) => [path, base, pathKey(path, base)]));
for (const len of [0, 65535, 65536, 131070]) {
  const bytes = Uint8Array.from({length: len}, (_, i) => (i * 31 + 7) & 255);
  save('gzip-' + len + '.gz', gzip(bytes));
}
json('hash.json', ['', 'abc', 'Café 世界', 'x'.repeat(65)].map((input) => [input, digest(Buffer.from(input))]));
save('pointer.html', pointerHtml('../A & B/é?#.mov', {binPath: ['Top', 'A & B "<>']}));
const fixtures = walk(resolve('fixtures')).filter((file) => /\.(prproj|aep)$/i.test(file));
const aepTarget = 'E:/TotalCollect-Golden/After Effects/Fx.aep';
const target = 'E:/TotalCollect-Golden/Result.prproj';
const replace = (source) => 'E:/TotalCollect-Golden/Media/' + source.split(/[\\/]/).filter(Boolean).at(-1);
const aepOutputs = {};
const prprojOutputs = {};
for (const file of fixtures) {
  const key = relative(process.cwd(), file).replaceAll('\\','/');
  const bytes = readFileSync(file);
  if (file.endsWith('.aep')) {
    try { aepOutputs[key] = digest(rewriteAep(bytes, replace, aepTarget).bytes); }
    catch (error) { aepOutputs[key] = {error: error.message}; }
    continue;
  }
  const xml = gunzipSync(bytes).toString('utf8');
  const name = 'prproj-' + Object.keys(prprojOutputs).length;
  const entry = {name};
  for (const [mode, rebinByType] of [['paths', false], ['type', true]]) {
    try {
      const result = rewritePrproj(xml, {target, rebinByType, resolvePath: replace});
      const payload = Buffer.from(result.xml);
      entry[mode] = {sha256: digest(payload), ...(result.rebin ? {rebin: result.rebin} : {})};
      save(name + '-' + mode + '.xml.gz', gzipSync(payload));
    } catch (error) {
      entry[mode] = {error: error.message};
    }
  }
  prprojOutputs[key] = entry;
  // Saved with the plans, so the planner test never depends on which drives are connected.
  const input = portable(await inventory(file, xml));
  const plans = {};
  for (const structure of ['bins', 'type', 'flat', 'disk']) {
    plans[structure] = planCollect(input, {structure, destDir: 'E:/TotalCollect-Golden', reservedNames: [basename(file)]});
  }
  save(name + '-plans.json.gz', gzipSync(JSON.stringify({input, plans})));
}
json('aep.json', aepOutputs);
json('prproj.json', prprojOutputs);
console.log('Captured', Object.keys(prprojOutputs).length, 'Premiere fixture sets and', Object.keys(aepOutputs).length, 'AEP digests');
