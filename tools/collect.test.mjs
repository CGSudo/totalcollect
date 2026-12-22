import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { inventory } from './inventory.mjs';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const collector = join(workspace, 'tools', 'collect.mjs');

function storedZip(name, content) {
  const filename = Buffer.from(name);
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  const end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(filename.length, 26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(filename.length, 28);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + content.length, 16);
  return Buffer.concat([local, filename, content, central, filename, end]);
}
async function projectFixture(t, names, bins = null) {
  const base = resolve(workspace, 'out/e2e');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'collect-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'project.prproj');
  const items = names.map((_, index) => '<Item ObjectURef="item' + index + '"/>');
  const refs = bins ? bins.map((_, index) => '<Item ObjectURef="bin' + index + '"/>') : items;
  const binXml = bins?.map((name, index) => '<BinProjectItem ObjectUID="bin' + index + '"><ProjectItem><Name>' + name +
    '</Name></ProjectItem><ProjectItemContainer><Items>' + items[index] + '</Items></ProjectItemContainer></BinProjectItem>');
  const xml = '<PremiereData><RootProjectItem ObjectUID="root"><ProjectItemContainer><Items>' +
    refs.join('') + '</Items></ProjectItemContainer></RootProjectItem>' + (binXml ?? []).join('') +
    names.map((name, index) => {
      const source = join(root, name).replaceAll('&', '&amp;');
      return '<ClipProjectItem ObjectUID="item' + index + '"><ProjectItem><Name>' +
        (name.includes('frames') ? 'Plate [01-02].png' : name) + '</Name></ProjectItem><MasterClip ObjectURef="master' + index +
        '"/></ClipProjectItem><MasterClip ObjectUID="master' + index + '"><Clips><Clip ObjectURef="clip' + index +
        '"/></Clips></MasterClip><VideoClip ObjectUID="clip' + index + '"><Clip><Source ObjectURef="source' + index +
        '"/></Clip></VideoClip><VideoMediaSource ObjectUID="source' + index + '"><MediaSource><Media ObjectURef="media' + index +
        '"/></MediaSource></VideoMediaSource><Media ObjectUID="media' + index + '"><ActualMediaFilePath>' + source +
        '</ActualMediaFilePath></Media>';
    }).join('') + '</PremiereData>';
  await writeFile(path, gzipSync(xml));
  const out = join(root, 'result');
  const run = (flags = [], nodeFlags = []) => spawnSync(process.execPath,
    [...nodeFlags, collector, path, out, ...flags], { cwd: workspace, encoding: 'utf8' });
  return { root, out, run };
}

test('dry-run discovers RED segments, BRAW and camera metadata, scoped previews and packaged graphics', async (t) => {
  const names = ['RED/A001_001.R3D', 'Black/Cam.braw', 'Sony/Clip/C0001.MXF', 'ARRI/A001.ari', 'fx.mogrt', 'grade.cube'];
  const { root, out, run } = await projectFixture(t, names);
  const files = [...names, 'RED/A001_002.R3D', 'RED/A001.RMD', 'RED/OTHER_002.R3D', 'Black/Cam.braw.sidecar',
    'Sony/Metadata/C0001M01.XML', 'Sony/Metadata/C0002M01.XML', 'ARRI/A001.xml', 'ARRI/A001_metadata/clip.xml',
    'project.prproj.PRV/render.mov', 'Adobe Premiere Pro Audio Previews/project.prproj.PRV/voice.cfa',
    'Adobe Premiere Pro Audio Previews/another.prproj.PRV/wrong.cfa'];
  for (const name of files) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, name === 'fx.mogrt' ? storedZip('graphic.aegraphic', storedZip('media/logo.png', Buffer.from('synthetic'))) : 'fixture');
  }
  const { extras } = await inventory(join(root, 'project.prproj'));
  assert.deepEqual(extras.graphicsPackages[0].members, ['graphic.aegraphic', 'graphic.aegraphic/media/logo.png']);
  const dry = run(['--dry-run', '--structure', 'type', '--previews']);
  assert.equal(dry.status, 0, dry.stderr);
  const { copyGroups } = JSON.parse(await readFile(join(out, 'TotalCollect-plan.json'), 'utf8'));
  assert.deepEqual(copyGroups.sidecars.sort(), ['Video/ARI/A001.xml', 'Video/ARI/A001_metadata', 'Video/BRAW/Cam.braw.sidecar',
    'Video/MXF/Metadata/C0001M01.XML', 'Video/R3D/A001.RMD', 'Video/R3D/A001_002.R3D']);
  assert.deepEqual(copyGroups.previews.sort(), ['Previews/Adobe Premiere Pro Audio Previews/project.prproj.PRV', 'Previews/project.prproj.PRV']);
  assert.deepEqual(copyGroups.mogrt, ['Graphics/fx.mogrt']);
  assert.deepEqual(copyGroups.luts, ['LUTs/grade.cube']);
  assert.deepEqual((await readdir(out)).sort(), ['TotalCollect-plan.json', 'TotalCollect-plan.md']);
});

test('CLI resumes after interruption and writes a manifest for skipped and copied files', async (t) => {
  const { root, out, run } = await projectFixture(t, ['one.mov', 'two.mov', 'frames/01.png']);
  const sources = { 'one.mov': 'one', 'two.mov': 'two', 'frames/01.png': 'frame 1', 'frames/02.png': 'frame 2' };
  for (const [name, content] of Object.entries(sources)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  const dry = run(['--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual((await readdir(out)).sort(), ['TotalCollect-plan.json', 'TotalCollect-plan.md']);
  const plan = JSON.parse(await readFile(join(out, 'TotalCollect-plan.json'), 'utf8'));
  assert.equal(plan.totals.bytes, 20);
  const interrupt = [
    "import fs from 'node:fs';",
    "import {syncBuiltinESMExports} from 'node:module';",
    'const copy = fs.promises.copyFile;',
    'fs.promises.copyFile = async (src, dest, ...args) => {',
    "  if (src.endsWith('two.mov')) {",
    "    await fs.promises.writeFile(dest, 'interrupted');",
    '    process.exit(77);',
    '  }',
    '  return copy(src, dest, ...args);',
    '};',
    'syncBuiltinESMExports();',
  ].join('\n');
  const stopped = run(['--hash', '--concurrency', '1'], ['--import', 'data:text/javascript,' + encodeURIComponent(interrupt)]);
  assert.equal(stopped.status, 77, stopped.stderr);
  assert.equal(await readFile(join(out, 'two.mov.totalcollect-partial'), 'utf8'), 'interrupted');
  const journal = join(out, '.totalcollect/journal.jsonl');
  await writeFile(journal, '{"dest":', { flag: 'a' });
  const first = await stat(join(out, 'one.mov'));
  const resumed = run(['--hash']);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal((await stat(join(out, 'one.mov'))).mtimeMs, first.mtimeMs);
  await assert.rejects(stat(join(out, 'two.mov.totalcollect-partial')), { code: 'ENOENT' });
  const manifest = (await readFile(join(out, 'TotalCollect-manifest.sha256'), 'utf8')).trim().split('\n');
  assert.deepEqual(manifest, Object.entries(sources).sort().map(([name, content]) =>
    createHash('sha256').update(content).digest('hex') + '  ' + name));
  for (const [name, content] of Object.entries(sources)) assert.equal(await readFile(join(out, name), 'utf8'), content);
  assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /Skipped \(1\)\s+- one\.mov/);
  const repeated = run(['--hash']);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /Skipped \(3\)/);
  await writeFile(join(root, 'one.mov'), 'changed');
  const changed = run();
  assert.equal(changed.status, 0, changed.stderr);
  assert.equal(await readFile(join(out, 'one.mov'), 'utf8'), 'changed');
  assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /Copied \(1\)\s+- one\.mov/);
});

test('CLI reports an occupied destination and continues copying and writing pointers', async (t) => {
  const { root, out, run } = await projectFixture(t, ['one.mov', 'two.mov', 'two.mov'], ['A', 'B', 'C']);
  await writeFile(join(root, 'one.mov'), 'one');
  await writeFile(join(root, 'two.mov'), 'two');
  await mkdir(join(out, 'A', 'one.mov'), { recursive: true });
  const result = run();
  assert.equal(result.status, 1);
  assert.equal(await readFile(join(out, 'B', 'two.mov'), 'utf8'), 'two');
  assert.match(await readFile(join(out, 'C', 'two.mov (in B).html'), 'utf8'), /\.\.\/B\/two\.mov/);
  assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /Failed \(1\)\s+- A\/one\.mov/);
});
