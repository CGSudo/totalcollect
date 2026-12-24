// Real-life collection cases, run through both engines (Node CLI and, when built, TotalCollect.exe).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parseAep } from '../src/core/aep.js';
import { parsePrproj } from '../src/core/prproj.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const exe = join(root, 'engine/target/release/TotalCollect.exe');
const engines = { node: [process.execPath, join(root, 'tools/collect.mjs')] };
if (existsSync(exe)) engines.rust = [exe];
const windows = process.platform === 'win32';

const xmlText = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
function prproj(paths) {
  const ids = paths.map((_, i) => i);
  return gzipSync('<PremiereData><RootProjectItem ObjectUID="root"><ProjectItemContainer><Items>' +
    ids.map((i) => `<Item ObjectURef="item${i}"/>`).join('') + '</Items></ProjectItemContainer></RootProjectItem>' +
    paths.map((path, i) => `<ClipProjectItem ObjectUID="item${i}"><ProjectItem><Name>${xmlText(basename(path))}</Name></ProjectItem>` +
      `<MasterClip ObjectURef="master${i}"/></ClipProjectItem><MasterClip ObjectUID="master${i}"><Clips><Clip ObjectURef="clip${i}"/></Clips></MasterClip>` +
      `<VideoClip ObjectUID="clip${i}"><Clip><Source ObjectURef="source${i}"/></Clip></VideoClip>` +
      `<VideoMediaSource ObjectUID="source${i}"><MediaSource><Media ObjectURef="media${i}"/></MediaSource></VideoMediaSource>` +
      `<Media ObjectUID="media${i}"><ActualMediaFilePath>${xmlText(path)}</ActualMediaFilePath></Media>`).join('') + '</PremiereData>');
}
function chunk(id, ...parts) {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const head = Buffer.alloc(8);
  head.write(id, 'latin1');
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
}
const aep = (paths) => chunk('RIFX', 'Egg!', chunk('LIST', 'Fold', ...paths.map((fullpath) =>
  chunk('LIST', 'Item', chunk('Utf8', basename(fullpath)), chunk('LIST', 'Pin ', chunk('LIST', 'Als2',
    chunk('alas', JSON.stringify({ ascendcount_base: 1, ascendcount_target: 1, fullpath, platform: 'Win', target_is_folder: false }))))))));

async function tree(dir) {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  return files.filter((f) => f.isFile()).map((f) => relative(dir, join(f.parentPath, f.name)).split(sep).join('/'))
    .filter((f) => !f.startsWith('.totalcollect/')).sort();
}

for (const [engine, [command, ...prefix]] of Object.entries(engines)) describe(engine, { concurrency: 4 }, () => {
  async function fixture(t, files, linked = Object.keys(files)) {
    await mkdir(join(root, 'out/e2e'), { recursive: true });
    const dir = await mkdtemp(join(root, 'out/e2e/scenario-'));
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
    for (const [name, body] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), typeof body === 'function' ? body(dir) : body);
    }
    const project = join(dir, 'project.prproj');
    await writeFile(project, prproj(linked.map((name) => join(dir, name))));
    const run = (dest = join(dir, 'pkg'), ...flags) =>
      spawnSync(command, [...prefix, project, dest, '--structure', 'type', '--no-fonts', ...flags], { encoding: 'utf8' });
    const links = async (dest = join(dir, 'pkg')) =>
      parsePrproj(gunzipSync(await readFile(join(dest, 'project.prproj'))).toString('utf8'));
    return { dir, project, out: join(dir, 'pkg'), run, links };
  }
  const passed = (result) => assert.equal(result.status, 0, result.stdout + result.stderr);

  test('an unfinished transfer already in the destination is never deleted', async (t) => {
    const { out, run } = await fixture(t, { 'clip.mov': 'CLIP' });
    await mkdir(join(out, 'Video/MOV'), { recursive: true });
    await writeFile(join(out, 'Video/MOV/clip.mov.partial'), 'SOMEONE ELSE');
    passed(run());
    assert.equal(await readFile(join(out, 'Video/MOV/clip.mov.partial'), 'utf8'), 'SOMEONE ELSE');
    assert.equal(await readFile(join(out, 'Video/MOV/clip.mov'), 'utf8'), 'CLIP');
  });

  test('work done inside a package survives packaging into it again', async (t) => {
    const { out, run } = await fixture(t, { 'logo.png': 'LOGO', 'clip.mov': 'CLIP', 'comp.aep': (d) => aep([join(d, 'logo.png')]) },
      ['comp.aep', 'clip.mov']);
    passed(run());
    const edited = ['comp.aep', 'clip.mov'].map((name) => join(out, name));
    for (const [i, name] of ['comp.aep', 'clip.mov'].entries()) edited[i] = join(out, (await tree(out)).find((f) => f.endsWith(name)));
    const later = new Date(Date.now() + 60_000);
    for (const path of edited) {
      await writeFile(path, 'EDITED BY HAND');
      await utimes(path, later, later);
    }
    const again = run();
    for (const path of edited) assert.equal(await readFile(path, 'utf8'), 'EDITED BY HAND');
    assert.notEqual(again.status, 0);
    assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /Edited inside the package/);
  });

  test('links left out by an option do not fail the package, and point to the original', async (t) => {
    const { dir, out, run, links } = await fixture(t, { 'inside.mov': 'IN' });
    const outside = await mkdtemp(join(root, 'out/e2e/scenario-'));
    t.after(() => rm(outside, { recursive: true, force: true, maxRetries: 5 }));
    await writeFile(join(outside, 'far.mov'), 'FAR');
    await writeFile(join(dir, 'project.prproj'), prproj([join(dir, 'inside.mov'), join(outside, 'far.mov')]));
    passed(run(undefined, '--outside-only'));
    assert.deepEqual((await tree(out)).filter((f) => f.endsWith('.mov')), ['Video/MOV/far.mov']);
    assert.ok(JSON.stringify(await links()).includes(JSON.stringify(join(dir, 'inside.mov')).slice(1, -1)));
    assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /1 links left at the original location/);
  });

  // [stored path fields, item name] with a sequence that uses only the first ones.
  const timeline = (clips, used) => gzipSync('<PremiereData><Project ObjectRef="1"/><Project ObjectID="1"><RootProjectItem ObjectURef="root"/></Project>' +
    '<RootProjectItem ObjectUID="root"><ProjectItemContainer><Items><Item ObjectURef="cut-item"/><Item ObjectURef="bin"/></Items></ProjectItemContainer></RootProjectItem>' +
    '<BinProjectItem ObjectUID="bin"><ProjectItem><Name>Clips</Name></ProjectItem><ProjectItemContainer><Items>' +
    clips.map((_, i) => `<Item ObjectURef="item${i}"/>`).join('') + '</Items></ProjectItemContainer></BinProjectItem>' +
    '<ClipProjectItem ObjectUID="cut-item"><ProjectItem><Name>Cut</Name></ProjectItem><MasterClip ObjectURef="cut-master"/></ClipProjectItem>' +
    '<MasterClip ObjectUID="cut-master"><Clips><Clip ObjectURef="cut-clip"/></Clips></MasterClip>' +
    '<VideoClip ObjectUID="cut-clip"><Clip><Source ObjectURef="cut-source"/></Clip></VideoClip>' +
    '<VideoSequenceSource ObjectUID="cut-source"><SequenceSource><Sequence ObjectURef="cut"/></SequenceSource></VideoSequenceSource>' +
    '<Sequence ObjectUID="cut"><Name>Cut</Name><TrackGroups><TrackGroup><Second ObjectRef="20"/></TrackGroup></TrackGroups></Sequence>' +
    '<VideoTrackGroup ObjectID="20"><TrackGroup><Tracks><Track ObjectURef="track"/></Tracks></TrackGroup></VideoTrackGroup>' +
    '<VideoClipTrack ObjectUID="track"><ClipTrack><ClipItems><TrackItems>' +
    clips.slice(0, used).map((_, i) => `<TrackItem ObjectRef="${100 + i}"/>`).join('') + '</TrackItems></ClipItems></ClipTrack></VideoClipTrack>' +
    clips.map((fields, i) => (i < used ? `<VideoClipTrackItem ObjectID="${100 + i}"><ClipTrackItem><SubClip ObjectRef="${200 + i}"/></ClipTrackItem></VideoClipTrackItem>` +
      `<SubClip ObjectID="${200 + i}"><MasterClip ObjectURef="master${i}"/><Clip ObjectURef="clip${i}"/></SubClip>` : '') +
      `<ClipProjectItem ObjectUID="item${i}"><ProjectItem><Name>Clip ${i}</Name></ProjectItem><MasterClip ObjectURef="master${i}"/></ClipProjectItem>` +
      `<MasterClip ObjectUID="master${i}"><Clips><Clip ObjectURef="clip${i}"/></Clips></MasterClip>` +
      `<VideoClip ObjectUID="clip${i}"><Clip><Source ObjectURef="source${i}"/></Clip></VideoClip>` +
      `<VideoMediaSource ObjectUID="source${i}"><MediaSource><Media ObjectURef="media${i}"/></MediaSource></VideoMediaSource>` +
      `<Media ObjectUID="media${i}">${Object.entries(fields).map(([tag, path]) => `<${tag}>${xmlText(path)}</${tag}>`).join('')}</Media>`).join('') + '</PremiereData>');

  test('a clip whose first stored address is dead is found at its other address', async (t) => {
    const { dir, project, out, run, links } = await fixture(t, { 'drive/clip.mov': 'CLIP' });
    await writeFile(project, timeline([{ ActualMediaFilePath: join(dir, 'gone/clip.mov'), FilePath: join(dir, 'drive/clip.mov') }], 1));
    passed(run());
    assert.equal(await readFile(join(out, 'Video/MOV/clip.mov'), 'utf8'), 'CLIP');
    const { pathFields } = (await links()).items.find(({ mediaPath }) => mediaPath);
    for (const [path] of Object.values(pathFields)) assert.equal(path, join(out, 'Video/MOV/clip.mov'));
  });

  test('a missing file fails the package only when the edit uses it', async (t) => {
    const { dir, project, out, run } = await fixture(t, { 'a.mov': 'A' });
    const clips = [{ FilePath: join(dir, 'a.mov') }, { FilePath: join(dir, 'lost.mov') }];
    await writeFile(project, timeline(clips, 1));
    passed(run());
    assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /not needed: .*lost\.mov/);
    await writeFile(project, timeline(clips, 2));
    assert.notEqual(run(join(dir, 'second')).status, 0);
  });

  test('--clean leaves only what the edit uses, in every layout', async (t) => {
    const { dir, project, run, links } = await fixture(t, { 'a.mov': 'A', 'b.mov': 'B' });
    await writeFile(project, timeline([{ FilePath: join(dir, 'a.mov') }, { FilePath: join(dir, 'b.mov') }, { FilePath: join(dir, 'lost.mov') }], 1));
    const before = await readFile(project);
    for (const structure of ['type', 'bins']) {
      const dest = join(dir, structure);
      passed(run(dest, '--clean', '--structure', structure));
      assert.deepEqual((await tree(dest)).filter((f) => f.endsWith('.mov')), [structure === 'type' ? 'Video/MOV/a.mov' : 'Clips/a.mov']);
      const packaged = await links(dest);
      assert.deepEqual(packaged.items.map(({ name }) => name).sort(), ['Clip 0', 'Cut']);
      assert.deepEqual(packaged.unassignedMedia, []);
    }
    assert.deepEqual(await readFile(project), before);
  });

  test('an XMP file beside a clip travels with it', async (t) => {
    const { out, run } = await fixture(t, { 'clip.mov': 'CLIP', 'clip.xmp': 'XMP' }, ['clip.mov']);
    passed(run());
    assert.equal((await tree(out)).filter((f) => f.endsWith('clip.xmp')).length, 1);
  });

  test('a LUT named in a Lumetri effect is copied and relinked', async (t) => {
    const { dir, project, out, run } = await fixture(t, { 'clip.mov': 'CLIP', 'grades/Show.cube': 'LUT' }, ['clip.mov']);
    const xml = gunzipSync(await readFile(project)).toString('utf8');
    await writeFile(project, gzipSync(xml.replace('</PremiereData>', () => `<Lumetri ObjectID="9"><Value>${xmlText(join(dir, 'grades/Show.cube'))}</Value></Lumetri></PremiereData>`)));
    passed(run());
    const lut = (await tree(out)).find((f) => f.endsWith('Show.cube'));
    const value = gunzipSync(await readFile(join(out, 'project.prproj'))).toString('utf8').match(/<Value>([^<]*)</)[1];
    assert.equal(value, join(out, lut));
  });

  test('a gap in an AE image sequence is named in the report', async (t) => {
    const { dir, out, run } = await fixture(t, { 'seq/shot_0001.png': '1', 'seq/shot_0003.png': '3', 'comp.aep': (d) =>
      chunk('RIFX', 'Egg!', chunk('LIST', 'Fold', chunk('LIST', 'Item', chunk('Utf8', 'shot_[0001-0003].png'), chunk('LIST', 'Pin ',
        chunk('LIST', 'Als2', chunk('alas', JSON.stringify({ ascendcount_base: 1, ascendcount_target: 1, fullpath: join(d, 'seq'),
          platform: 'Win', target_is_folder: true }))))))) }, ['comp.aep']);
    run();
    assert.match(await readFile(join(out, 'TotalCollect-report.md'), 'utf8'), /1 missing frames.*shot_0002\.png/);
  });

  test('two different clips with one name both arrive, each linked to its own content', async (t) => {
    const { out, run, links } = await fixture(t, { 'cam A/clip.mov': 'AAAA', 'cam B/clip.mov': 'BBBB' });
    passed(run());
    const xml = JSON.stringify(await links());
    const clips = (await tree(out)).filter((f) => f.endsWith('.mov'));
    assert.equal(clips.length, 2);
    assert.deepEqual((await Promise.all(clips.map((f) => readFile(join(out, f), 'utf8')))).sort(), ['AAAA', 'BBBB']);
    for (const clip of clips) assert.ok(xml.includes(basename(clip)), clip + ' is not linked');
  });

  test('a clip used in Premiere and inside an AE comp is copied once, and AE points to that copy', async (t) => {
    const { dir, out, run } = await fixture(t, {
      'shot.mov': 'SHOT', 'logo.png': 'LOGO', 'comp.aep': (d) => aep([join(d, 'shot.mov'), join(d, 'logo.png')]),
    }, ['shot.mov', 'comp.aep']);
    passed(run());
    const files = await tree(out);
    assert.equal(files.filter((f) => f.endsWith('shot.mov')).length, 1);
    assert.equal(files.filter((f) => f.endsWith('logo.png')).length, 1);
    const text = (await readFile(join(out, files.find((f) => f.endsWith('.aep'))))).toString('utf8');
    assert.ok(!text.includes(JSON.stringify(join(dir, 'shot.mov'))), 'AE still points to the original');
    for (const [, path] of text.matchAll(/"fullpath":("(?:[^"\\]|\\.)*")/g)) assert.ok(existsSync(JSON.parse(path)), path);
    assert.ok(parseAep(await readFile(join(out, files.find((f) => f.endsWith('.aep'))))));
  });

  test('an AE project nested inside an AE project brings its own footage', async (t) => {
    const { out, run } = await fixture(t, {
      'deep.png': 'DEEP', 'inner.aep': (d) => aep([join(d, 'deep.png')]), 'outer.aep': (d) => aep([join(d, 'inner.aep')]),
    }, ['outer.aep']);
    passed(run());
    const files = await tree(out);
    for (const name of ['deep.png', 'inner.aep', 'outer.aep']) assert.equal(files.filter((f) => f.endsWith(name)).length, 1, name);
  });

  test('missing footage inside an AE project is reported by name and never passes silently', async (t) => {
    const { run } = await fixture(t, { 'comp.aep': (d) => aep([join(d, 'gone.mov')]) });
    const result = run();
    assert.match(result.stdout + result.stderr, /gone\.mov/);
    assert.notEqual(result.status, 0, result.stdout);
  });

  test('emoji, Hindi, accents and symbols survive in names and links', async (t) => {
    const names = ['प्रोजेक्ट वीडियो.mov', 'final 🎬 v2.mov', "it's 100% & #1 (ok).mov", 'cafe\u0301.mov'];
    const { out, run, links } = await fixture(t, Object.fromEntries(names.map((name) => [name, name])));
    passed(run());
    const files = await tree(out);
    assert.equal(files.filter((f) => f.endsWith('.mov')).length, names.length);
    assert.ok(await links());
  });

  test('one clip referenced with different case and slashes is copied once', { skip: !windows }, async (t) => {
    const { dir, project, out, run } = await fixture(t, { 'Footage/Clip.mov': 'ONE' });
    await writeFile(project, prproj([join(dir, 'Footage/Clip.mov'), join(dir, 'footage/CLIP.MOV').replaceAll('\\', '/')]));
    passed(run());
    assert.equal((await tree(out)).filter((f) => /clip/i.test(f) && /\.mov$/i.test(f)).length, 1);
  });

  test('read-only media and a read-only AE project are collected and relinked', async (t) => {
    const { dir, out, run } = await fixture(t, { 'card.mov': 'CARD', 'comp.aep': (d) => aep([join(d, 'card.mov')]) });
    const locked = [join(dir, 'card.mov'), join(dir, 'comp.aep'), join(dir, 'project.prproj')];
    for (const path of locked) await chmod(path, 0o444);
    try {
      passed(run());
      passed(run()); // Packaging again must also work over the previous copies.
    } finally {
      for (const path of locked) await chmod(path, 0o666);
      for (const f of await tree(out).catch(() => [])) await chmod(join(out, f), 0o666);
    }
  });

  test('a file locked by another program fails loudly, then a second run completes', { skip: !windows }, async (t) => {
    const { dir, run } = await fixture(t, { 'free.mov': 'FREE', 'busy.mov': 'BUSY' });
    const script = "$f=[IO.File]::Open($env:TC_LOCK,'Open','ReadWrite','None');'locked';[Console]::In.ReadLine()|Out-Null;$f.Close()";
    const holder = spawn('powershell', ['-NoProfile', '-Command', script],
      { env: { ...process.env, TC_LOCK: join(dir, 'busy.mov') }, windowsHide: true });
    const closed = new Promise((done) => holder.on('close', done));
    await new Promise((done) => holder.stdout.once('data', done));
    const result = run();
    holder.stdin.end('\n');
    await closed;
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /busy\.mov/);
    passed(run());
  });

  test('a destination path beyond 260 characters works', async (t) => {
    const { dir, run } = await fixture(t, { 'clip.mov': 'LONG', 'comp.aep': (d) => aep([join(d, 'clip.mov')]) });
    const dest = join(dir, ...Array(5).fill('a very long client folder name '.repeat(2).trim()));
    passed(run(dest));
    assert.equal((await tree(dest)).filter((f) => f.endsWith('clip.mov')).length, 1);
  });

  test('packaging twice copies nothing new, and replaced media is refreshed', async (t) => {
    const { dir, out, run } = await fixture(t, { 'clip.mov': 'OLD' });
    passed(run());
    const before = await tree(out);
    passed(run());
    // A repeat run writes "project (2).prproj" so edits made inside the package are never overwritten.
    assert.deepEqual((await tree(out)).filter((f) => !/ \(2\)\.prproj$/.test(f)), before);
    await writeFile(join(dir, 'clip.mov'), 'NEWER');
    passed(run());
    assert.equal(await readFile(join(out, before.find((f) => f.endsWith('clip.mov'))), 'utf8'), 'NEWER');
  });

  test('a package can be packaged again and stands alone', async (t) => {
    const { dir, out, run } = await fixture(t, { 'clip.mov': 'CLIP', 'comp.aep': (d) => aep([join(d, 'clip.mov')]) });
    passed(run());
    await rm(join(dir, 'clip.mov'));
    await rm(join(dir, 'comp.aep'));
    const second = join(dir, 'second');
    const again = spawnSync(command, [...prefix, join(out, 'project.prproj'), second, '--structure', 'type', '--no-fonts'], { encoding: 'utf8' });
    passed(again);
    assert.equal((await tree(second)).filter((f) => f.endsWith('clip.mov')).length, 1);
  });

  test('empty files and a project without media are handled', async (t) => {
    const { run } = await fixture(t, { 'empty.wav': '' });
    passed(run());
    const none = await fixture(t, {});
    passed(none.run());
  });
});
