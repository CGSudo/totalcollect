import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { constants, deflateRawSync, gzipSync, gunzipSync } from 'node:zlib';
import { aepMajor, downgradeProject, linkOlderAeps, missingEffects, newerEffects, olderAeps } from '../src/core/downgrade.js';
import { parseAep } from '../src/core/aep.js';
import { parsePrproj } from '../src/core/prproj.js';
import { gzip, gunzip, inflateRaw } from '../src/core/gzip.js';
import { sha256 } from '../src/core/hash.js';
import { createPipeline } from './src/pipeline.js';
import { aeJob, aeSequenceFrames } from './src/plan.js';
import { premiereHost } from './src/premiere.js';

import { verifyPackage } from '../src/core/verify.js';
import { destinationIO, diskIO, oldRegistrations } from './src/storage.js';
import { availability, folderPreview, progressShare, switches } from './src/options.js';
const xml = (extra = '') => `<PremiereData>
  <Project ObjectID="1" Version="46"><RootProjectItem ObjectURef="root"/></Project>
  <RootProjectItem ObjectUID="root"><ProjectItemContainer><Items>
    <Item ObjectURef="clip"/>
  </Items></ProjectItemContainer></RootProjectItem>
  <ClipProjectItem ObjectUID="clip"><ProjectItem><Name>Interview</Name></ProjectItem><MasterClip ObjectURef="master"/></ClipProjectItem>
  <MasterClip ObjectUID="master"><Clips><Clip ObjectRef="3"/></Clips></MasterClip>
  <VideoClip ObjectID="3"><Clip><Source ObjectRef="4"/></Clip></VideoClip>
  <VideoMediaSource ObjectID="4"><MediaSource>
    <Content><ProxyMedia ObjectURef="proxy"/></Content><Media ObjectURef="clip-media"/>
  </MediaSource></VideoMediaSource>
  <Media ObjectUID="clip-media"><FilePath>/media/clip.mov</FilePath></Media>
  <Media ObjectUID="proxy"><IsProxy>true</IsProxy><FilePath>/media/clip-proxy.mov</FilePath></Media>
  ${extra}</PremiereData>`;

test('bundler text fallbacks preserve Unicode, font encodings and base64 without browser codecs', async () => {
  const source = await readFile(new URL('./src/encoding.js', import.meta.url), 'utf8');
  const fallback = runInNewContext(source.replaceAll('export const ', 'const ') + '\n({ TextEncoder, TextDecoder, atob })');
  for (const text of ['ascii', 'Türkçe தமிழ் 🎬', '\ud800abc']) {
    const encoded = Buffer.from(new fallback.TextEncoder().encode(text));
    assert.deepEqual(encoded, Buffer.from(text));
    assert.equal(new fallback.TextDecoder().decode(encoded), encoded.toString('utf8'));
  }
  const uints = Uint8Array.from({ length: 128 }, (_, i) => 128 + i);
  assert.equal(new fallback.TextDecoder('macintosh').decode(uints), new TextDecoder('macintosh').decode(uints));
  assert.equal(new fallback.TextDecoder('utf-16le').decode(Buffer.from('🎬 title', 'utf16le')), '🎬 title');
  assert.equal(fallback.atob('ZsOp'), Buffer.from('fé').toString('latin1'));
  const invalid = Uint8Array.of(0xe2, 0x82, 0x58, 0xed, 0xa0, 0x80);
  assert.equal(new fallback.TextDecoder().decode(invalid), new TextDecoder().decode(invalid));
});

test('a read-only collected copy is replaced by its relinked version', async () => {
  const { fs, put, resolveData } = memoryFs();
  const { rename, unlink } = fs;
  const readOnly = new Set(['/dest/comp.aep']);
  fs.rename = async (source, target) => {
    if (readOnly.has(target)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    return rename(source, target);
  };
  fs.unlink = async (path) => { readOnly.delete(path); return unlink(path); };
  put('/dest/comp.aep', 'old');
  const io = destinationIO(fs, diskIO(fs), '/dest', { files: [], afterEffects: [] });
  await io.atomicWrite('/dest/comp.aep', (partial) => io.writeText(partial, 'relinked'));
  assert.equal(resolveData('/dest/comp.aep').toString(), 'relinked');
});

for (const [name, options, leftBehind] of [
  ['Originals', { proxyMode: 'originals' }, '/media/clip-proxy.mov'],
  ['Proxies only', { proxyMode: 'only' }, '/media/clip.mov'],
  ['Used media only', { usedOnly: true, sequences: [] }, '/media/clip.mov'],
  ['Skip files in the project folder', { outsideProjectOnly: true }, '/project/inside.mov'],
]) test('links left behind on purpose do not fail the package: ' + name, async () => {
  const { fs, put } = memoryFs();
  put('/project/Demo.prproj', gzipSync(xml().replace(options.outsideProjectOnly ? '/media/clip.mov' : '\0', '/project/inside.mov')));
  for (const path of ['/media/clip.mov', '/media/clip-proxy.mov', '/project/inside.mov']) put(path, path);
  const host = premiereHost({ Project: { getActiveProject: async () => ({ path: '/project/Demo.prproj', save: async () => true }) } });
  const pipeline = createPipeline({ fs, host, platform: 'darwin', home: '/home' });
  const run = await pipeline.package('/dest', { structure: 'bins', openProject: false, ...options });
  assert.deepEqual(run.failures, []);
  assert.equal(run.status, 'complete');
  assert.ok(run.warnings.some((warning) => warning.includes('left at the original location') && warning.includes(leftBehind)));
});

test('a retry on a nearly full disk only needs space for what is still missing', async () => {
  const { fs, put } = memoryFs();
  put('/project/Demo.prproj', gzipSync(xml()));
  for (const path of ['/media/clip.mov', '/media/clip-proxy.mov']) put(path, path);
  const host = premiereHost({ Project: { getActiveProject: async () => ({ path: '/project/Demo.prproj', save: async () => true }) } });
  const pipeline = createPipeline({ fs, host, platform: 'darwin', home: '/home' });
  const options = { structure: 'bins', openProject: false };
  assert.equal((await pipeline.package('/dest', { ...options, background: true })).status, 'copied');
  fs.statfs = async () => ({ bavail: 1, bsize: 1 });
  assert.equal((await pipeline.package('/dest', options)).status, 'complete');
});

function memoryFs() {
  const directories = new Set(['/', '/project', '/dest', '/media']);
  const files = new Map();
  const fail = (code) => Object.assign(new Error(code), { code });
  let clock = 0;
  const lookup = (path) => {
    if (!files.has(path)) throw fail('ENOENT');
    return files.get(path);
  };
  const put = (path, data) => files.set(path, { data: Buffer.from(data), mtimeMs: ++clock });
  const resolveData = (path) => lookup(path).data;
  const calls = [];
  const fs = {
    lstat: async (path) => {
      const folder = directories.has(path);
      const file = folder ? null : lookup(path);
      return { isFile: () => !folder, isDirectory: () => folder, size: file?.data.length,
        nlink: 1, mtimeMs: file?.mtimeMs };
    },
    readFile: async (path) => Uint8Array.from(resolveData(path)).buffer,
    readdir: async (path) => {
      if (!directories.has(path)) throw fail('ENOENT');
      const prefix = path === '/' ? path : path + '/';
      return [...directories, ...files.keys()].filter((key) => key.startsWith(prefix) && key !== prefix)
        .map((name) => name.slice(prefix.length)).filter((name) => !name.includes('/'));
    },
    mkdir: async (path) => {
      if (directories.has(path)) throw fail('EEXIST');
      directories.add(path);
    },
    writeFile: async (path, data, { flag } = {}) => {
      if (flag === 'wx' && files.has(path)) throw fail('EEXIST');
      put(path, flag === 'a' && files.has(path) ? Buffer.concat([resolveData(path), Buffer.from(data)]) : data);
    },
    copyFile: async (source, target) => {
      calls.push(['copy', source, target]);
      put(target, resolveData(source));
    },
    rename: async (source, target) => {
      files.set(target, lookup(source));
      files.delete(source);
    },
    unlink: async (path) => { files.delete(path); },
    open: async (path) => ({ data: resolveData(path), offset: 0 }),
    read: async (fd, buffer, offset, length) => {
      const data = fd.data.subarray(fd.offset, fd.offset + length);
      new Uint8Array(buffer).set(data, offset);
      fd.offset += data.length;
      return { bytesRead: data.length, buffer };
    },
    close: async () => {},
  };
  return { fs, files, calls, put, resolveData };
}

test('SHA-256 matches Node across chunk and padding boundaries', () => {
  for (const length of [0, 3, 55, 56, 63, 64, 65, 116, 129, 1024 * 1024 + 1]) {
    const payload = Uint8Array.from({ length }, (_, i) => i & 255);
    const hash = sha256();
    for (let at = 0; at < length; at += 257) hash.update(payload.subarray(at, at + 257));
    const expected = createHash('sha256').update(payload).digest('hex');
    assert.equal(hash.hex(), expected);
    assert.equal(hash.hex(), expected);
  }
});

test('gzip round trips stored, fixed and dynamic DEFLATE and rejects corruption', async () => {
  const xmlData = Buffer.from(xml('<CaptionTrack/>').repeat(500));
  for (const input of [Buffer.alloc(0), xmlData]) {
    for (const params of [{ level: 0 }, { strategy: constants.Z_FIXED }, { level: 6 }]) {
      assert.deepEqual(Buffer.from(gunzip(gzipSync(input, params))), input);
      assert.deepEqual(Buffer.from(inflateRaw(deflateRawSync(input, params), input.length)), input);
    }
    assert.deepEqual(gunzipSync(gzip(input)), input);
  }
  const fixture = await readFile(new URL('../fixtures/harbour-lights/Harbour Lights.prproj', import.meta.url));
  assert.deepEqual(Buffer.from(gunzip(fixture)), gunzipSync(fixture));
  const broken = gzipSync(xmlData);
  broken[broken.length - 8] ^= 1;
  assert.throws(() => gunzip(broken), /checksum/i);
  assert.throws(() => inflateRaw(deflateRawSync(xmlData), xmlData.length - 1), /DEFLATE/);
});

test('downgrade rewrites only Project Version and lists all five risk groups', () => {
  const input = xml('<Lumetri/><CaptionTrack/><MotionGraphicsTemplate/><GenerativeExtend/><ProductionGUID/>')
    .replace('<Project ', '<!-- <Project Version="99"> --><Project ');
  const output = downgradeProject(input, '25.x');
  assert.equal(output.xml, input.replace('Version="46"', 'Version="43"'));
  assert.equal(output.warnings.length, 5);
  assert.equal(downgradeProject(input, '26.x').version, 45);
  assert.equal(downgradeProject(input, '27.x').version, 46);
  assert.throws(() => downgradeProject(output.xml, '27.x'), /increase/);
  assert.throws(() => downgradeProject('<Project/>', '25.x'), /missing/);
  assert.equal(downgradeProject(input, '24.x').version, 42);
  assert.throws(() => downgradeProject(input, '12.x'), /unknown/i);
});

test('effects newer than the target Premiere are named with their count', () => {
  const effect = (name, match) => `<X><Component><DisplayName>${name}</DisplayName></Component><MatchName>${match}</MatchName></X>`;
  const input = xml(effect('Drop Shadow', 'AE.ADBE Drop Shadow') + effect('Cross Dissolve', 'AE.AE_Impact_Dissolve')
    + effect('Cross Dissolve', 'AE.AE_Impact_Dissolve') + effect('Gradient', 'AE.Impact_Gradient_FX') + effect('Posterize', 'AE.Impact_Posterize_FX'));
  const effects = newerEffects(input);
  assert.deepEqual(effects.map(({ name, since, count }) => [name, since, count]),
    [['Cross Dissolve', '26.0', 2], ['Gradient', '26.2', 1], ['Posterize', '27.0', 1]]);
  assert.deepEqual(missingEffects(effects, '25.x').length, 3);
  assert.deepEqual(missingEffects(effects, '26.x').map(({ name }) => name), ['Gradient', 'Posterize']);
  assert.deepEqual(missingEffects(effects, '27.x'), []);
  assert.match(downgradeProject(input, '25.x').warnings[0], /Cross Dissolve \(used 2 times\) needs Premiere 26\.0/);
});

const riff = (id, ...parts) => {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const head = Buffer.alloc(8);
  head.write(id, 'latin1');
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
};
const aepFile = (stamp, links) => riff('RIFX', 'Egg!', riff('head', Buffer.from(stamp + '000000', 'hex')), riff('LIST', 'Fold',
  ...links.map((fullpath) => riff('LIST', 'Item', riff('Utf8', 'link'), riff('LIST', 'Pin ', riff('LIST', 'Als2',
    riff('alas', JSON.stringify({ ascendcount_base: 1, ascendcount_target: 1, fullpath, platform: 'Win', target_is_folder: false }))))))));

test('older After Effects copies change only the version stamp and link to each other', () => {
  const v27 = '006200060f18064e80';
  const v25 = '006000060f0a860480';
  const projects = [
    { path: 'E:/P & Q/a.aep', bytes: aepFile(v25, ['E:\\P & Q\\b.aep', 'E:\\P & Q\\x.png']) },
    { path: 'E:/P & Q/b.aep', bytes: aepFile(v27, []) }, { path: 'E:/P & Q/c.aep', bytes: aepFile(v25, []) }];
  assert.equal(aepMajor(projects[1].bytes), 27);
  const older = olderAeps(projects, '25.x');
  assert.deepEqual(older.map(({ path }) => path), ['E:/P & Q/a (for After Effects 25.x).aep', 'E:/P & Q/b (for After Effects 25.x).aep']);
  assert.deepEqual(parseAep(older[0].bytes).footage.map(({ fullpath }) => fullpath),
    ['E:\\P & Q\\b (for After Effects 25.x).aep', 'E:\\P & Q\\x.png']);
  assert.deepEqual(Buffer.from(older[1].bytes), aepFile(v25, []));
  assert.equal(aepMajor(olderAeps(projects, '24.x')[2].bytes), 24);
  // A project saved on a Mac keeps its operating system bits.
  assert.equal(Buffer.from(olderAeps([{ path: '/m.aep', bytes: aepFile('006200060f58064e80', []) }], '26.x')[0].bytes).toString('hex', 24, 28), '0f528659');
  assert.deepEqual(olderAeps(projects, '27.x'), []);
  const linked = linkOlderAeps('<Name>Comp/b.aep</Name><FilePath>E:\\P &amp; Q\\b.aep</FilePath><RelativePath>.\\b.aep</RelativePath>'
    + '<FilePath>E:\\P &amp; Q\\c.aep</FilePath>', 'E:/P & Q/x.prproj', '25.x', ['E:/P & Q/b.aep']);
  assert.equal(linked, '<Name>Comp/b.aep</Name><FilePath>E:\\P &amp; Q\\b (for After Effects 25.x).aep</FilePath>'
    + '<RelativePath>.\\b (for After Effects 25.x).aep</RelativePath><FilePath>E:\\P &amp; Q\\c.aep</FilePath>');
});

test('dry run is read-only, background pauses, and Resume rewrites before opening', async () => {
  const { fs, files, calls, put, resolveData } = memoryFs();
  const source = '/project/Demo.prproj';
  let active = source;
  const events = [];
  const host = {
    activePath: async () => active,
    open: async (destination) => {
      calls.push(['open']);
      assert.equal(destination, '/dest/Demo.prproj');
      const [item] = parsePrproj(gunzipSync(resolveData(destination)).toString()).items;
      assert.equal(item.mediaPath, '/dest/Interview.mov');
      assert.equal(item.proxyPath, '/dest/clip-proxy.mov');
      active = destination;
    },
  };
  const newPipeline = () => createPipeline({ fs, platform: 'darwin', home: '/home', host, progress: (event) => events.push(event) });
  put(source, gzipSync(xml()));
  put('/media/clip.mov', 'synthetic original');
  put('/media/clip-proxy.mov', 'synthetic proxy');
  const options = { background: true, proxyMode: 'both', structure: 'flat', hash: true,
    nameAfterPanel: true, downgrade: true, targetVersion: '25.x', openProject: true };
  const dry = await newPipeline().analyse('/dest', options);
  assert.equal(dry.state.plan.totals.copies, 2);
  assert.equal(files.size, 3);
  assert.deepEqual(calls, []);
  const paused = await newPipeline().collect('/dest', options);
  assert.equal(paused.status, 'copied');
  assert.deepEqual(calls.map(([call]) => call), ['copy', 'copy']);
  assert.ok(calls.every(([, , path]) => path.endsWith('.partial')));
  put(source, gzipSync(xml('<CaptionTrack/>')));
  const result = await newPipeline().resume('/dest');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 'complete');
  assert.deepEqual(calls.map(([call]) => call), ['copy', 'copy', 'open']);
  const logs = [...files.keys()].filter((path) => /^\/dest\/\.totalcollect\/logs\/.+\.log$/.test(path));
  assert.equal(logs.length, 2, 'collect and resume each leave a log beside the collection');
  assert.equal(result.logPath, logs.find((path) => path.endsWith('-resume.log')));
  const text = resolveData(result.logPath).toString();
  assert.match(text, /INFO +\[run\] Start resume/);
  assert.match(text, /\[prproj-rewrite\]/);
  assert.match(text, /Finished resume: complete/);
  const sunk = [];
  const dryLogged = await createPipeline({ fs, platform: 'darwin', home: '/home', host,
    logSink: async (name, body) => { sunk.push([name, body]); return '/plugin-data/' + name; } }).analyse('/elsewhere', options);
  assert.equal(dryLogged.state.logPath, '/plugin-data/' + sunk[0][0]);
  assert.match(sunk[0][1], /Finished analyse/);
  assert.deepEqual(result.counts, { copied: 0, inPlace: 0, skipped: 2, failed: 0 });
  assert.deepEqual(new Set(events.map(({ phase }) => phase)), new Set(['analyse', 'copy', 'aep-rewrite', 'prproj-rewrite', 'verify']));
  assert.ok(events.every(({ done, total, message }) => done >= 0 && done <= total && message));
  assert.ok(events.some(({ phase, bytesDone, bytesTotal }) => phase === 'copy' && bytesDone === bytesTotal));
  const report = JSON.parse(resolveData('/dest/TotalCollect-report.json'));
  assert.equal(report.skipped.length, 2);
  assert.equal(report.relinked.length, 2);
  assert.equal(report.downgrade.warnings.length, 1);
  assert.match(gunzipSync(resolveData('/dest/Demo (for Premiere 25.x).prproj')).toString(), /Version="43"/);
  assert.match(resolveData('/dest/TotalCollect-manifest.sha256').toString(), /Interview\.mov/);
  assert.match(resolveData('/dest/TotalCollect-report.html').toString(), /TotalCollect-report\.json/);
  assert.match(gunzipSync(resolveData(source)).toString(), /<FilePath>\/media\/clip\.mov<\/FilePath>/);

  const before = [...files.entries()];
  const recollect = await newPipeline().collect('/dest', options);
  assert.equal(recollect.status, 'already-collected');
  assert.equal(recollect.outputProject, active);
  assert.match(recollect.warnings[0], /already inside the collection destination/);
  assert.deepEqual([...files.entries()], before);
});

test('an unowned destination and a production project are guarded', async () => {
  const { fs, calls, put, resolveData } = memoryFs();
  put('/project/Demo.prproj', gzipSync(xml()));
  put('/media/clip.mov', 'original');
  put('/dest/clip.mov', 'unowned');
  const host = { activePath: async () => '/project/Demo.prproj' };
  const pipeline = createPipeline({ fs, platform: 'darwin', home: '/home', host });
  const result = await pipeline.collect('/dest', { background: true, proxyMode: 'originals' });
  assert.equal(result.status, 'failed');
  assert.equal(result.failures[0].path, '/dest/clip.mov');
  assert.deepEqual(result.verification.problems.map(({ path, reason }) => ({ path, reason })), [
    { path: '/media/clip.mov', reason: 'Outside the package' },
  ]);
  assert.equal(result.counts.failed, 1 + result.verification.problems.length);
  assert.deepEqual(calls, []);
  assert.equal(resolveData('/dest/clip.mov').toString(), 'unowned');
  put('/project/Demo.prodset', '');
  await assert.rejects(pipeline.analyse('/dest', {}), /Productions are unsupported/);
});

test('Package saves before analysis and continues a matching suffixed default checkpoint', async () => {
  const { fs, calls, put, resolveData } = memoryFs();
  const source = '/project/Demo.prproj';
  const occupied = '/project/Demo (TotalCollect)';
  const destination = occupied + ' (2)';
  await fs.mkdir(occupied);
  put(occupied + '/keep.txt', 'untouched');
  put(source, gzipSync(xml()));
  put('/media/clip.mov', 'original');
  put('/media/clip-proxy.mov', 'proxy');
  const events = [];
  const project = { path: source, save: async () => { events.push('save'); return true; } };
  const host = premiereHost({ Project: { getActiveProject: async () => project } });
  const pipeline = createPipeline({ fs, platform: 'darwin', home: '/home', host, progress: ({ phase, done }) => {
    if (phase === 'analyse' && done === 0) events.push('analyse');
  } });
  const options = { structure: 'flat' };
  assert.equal((await pipeline.analyse(null, options)).state.destination, destination);
  assert.deepEqual(events, ['analyse']);
  assert.equal((await pipeline.collect(null, { ...options, background: true })).status, 'copied');
  events.length = 0;
  const result = await pipeline.package(null, options);
  assert.deepEqual(events, ['save', 'analyse']);
  assert.equal(result.destination, destination);
  assert.equal(result.status, 'complete');
  assert.equal(calls.length, 2, 'the checkpoint reuses both copied files');
  assert.equal(resolveData(occupied + '/keep.txt').toString(), 'untouched');
  assert.match(resolveData(destination + '/READ ME - TotalCollect.txt').toString(), /How to open\r\n- Open Demo\.prproj/);
  assert.match(resolveData(result.logPath).toString(), /\[verify\] Verification passed/);
  assert.equal((await pipeline.analyse(null, options)).state.destination, occupied + ' (3)');
});
test('A chosen folder gets one folder named after the project, and never mixes with what is there', async () => {
  const { fs, put, resolveData } = memoryFs();
  const source = '/project/Demo.prproj';
  put(source, gzipSync(xml()));
  put('/media/clip.mov', 'original');
  put('/media/clip-proxy.mov', 'proxy');
  await fs.mkdir('/deliveries');
  put('/deliveries/keep.txt', 'untouched');
  const project = { path: source, save: async () => true };
  const host = premiereHost({ Project: { getActiveProject: async () => project } });
  const pipeline = createPipeline({ fs, platform: 'darwin', home: '/home', host });
  const options = { structure: 'type', into: '/deliveries' };
  assert.equal((await pipeline.package(undefined, { ...options, background: true })).status, 'copied');
  const result = await pipeline.package(undefined, options);
  assert.equal(result.status, 'complete');
  assert.equal(result.destination, '/deliveries/Demo', 'the second run continues the first');
  assert.ok(resolveData('/deliveries/Demo/Demo.prproj'));
  assert.deepEqual((await fs.readdir('/deliveries')).sort(), ['Demo', 'keep.txt']);
  assert.equal((await pipeline.package(undefined, options)).destination, '/deliveries/Demo (2)');
});
test('Package rejects an untitled project or a failed save before reading the project', async () => {
  const project = { path: '', save: async () => false };
  const host = premiereHost({ Project: { getActiveProject: async () => project } });
  const pipeline = createPipeline({ fs: {}, platform: 'darwin', home: '/home', host });
  await assert.rejects(pipeline.package(null), /Save an untitled project/);
  project.path = '/project/Demo.prproj';
  await assert.rejects(pipeline.package(null), /Premiere did not save the project/);
});
test('Save settlement times out even when a filesystem stat never returns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const project = { path: '/project/Demo.prproj', save: async () => true };
  const host = premiereHost({ Project: { getActiveProject: async () => project } });
  let started;
  const statCalled = new Promise((resolve) => { started = resolve; });
  const saving = host.saveActive(() => {
    started();
    return new Promise(() => {});
  });
  const finished = assert.rejects(saving, /did not settle on disk within 5 seconds/);
  await statCalled;
  t.mock.timers.tick(5000);
  await finished;
});
test('Analysis blocks Team Projects and insufficient space, and lists preflight warnings', async () => {
  const { fs, put } = memoryFs();
  const source = '/project/Demo.prproj';
  const longName = 'x'.repeat(240) + '.mov';
  put('/media/' + longName, 'media');
  put('/media/clip-proxy.mov', 'proxy');
  const projectXml = xml().replace('clip.mov', longName);
  const pipeline = createPipeline({ fs, platform: 'darwin', home: '/home', host: { activePath: async () => source } });
  put(source, gzipSync(projectXml.replace('</PremiereData>', '<IsTeamProject>true</IsTeamProject></PremiereData>')));
  await assert.rejects(pipeline.analyse('/dest'), /Team Projects are unsupported/);
  put(source, gzipSync(projectXml));
  const { state } = await pipeline.analyse('/dest', { structure: 'flat' });
  assert.ok(state.plan.warnings.some((warning) => warning.includes('/dest/' + longName)));
  assert.ok(state.plan.warnings.some((warning) => warning.includes('cloud placeholders')));
  assert.ok(state.plan.warnings.some((warning) => warning.includes('free space is unavailable')));
  fs.statfs = async () => ({ bavail: 1, bsize: 1 });
  await assert.rejects(pipeline.analyse('/dest'), /Insufficient destination disk space/);
});
function aepChunk(tag, contents, ...children) {
  const payload = Buffer.concat([Buffer.from(contents), ...children]);
  const bytes = Buffer.alloc(8 + payload.length + (payload.length & 1));
  bytes.write(tag);
  bytes.writeUInt32BE(payload.length, 4);
  payload.copy(bytes, 8);
  return bytes;
}
test('Analysis warns about AEPX, file expressions and non-Windows aliases', async () => {
  const { fs, put } = memoryFs();
  const source = '/project/Demo.prproj';
  const aep = '/media/edit.aep';
  const aepx = '/media/edit.aepx';
  const plate = '/media/plate.png';
  const alias = aepChunk('LIST', 'Als2', aepChunk('alas', JSON.stringify({ fullpath: plate, platform: 'mac' })));
  put(aep, aepChunk('RIFX', 'Egg!',
    aepChunk('LIST', 'Fold', aepChunk('LIST', 'Item', aepChunk('LIST', 'Pin ', alias))),
    aepChunk('expr', '$.evalFile("/external/helpers.jsx")')));
  put(aepx, '<AfterEffectsProject/>');
  put(plate, 'plate');
  put(source, gzipSync(xml().replace('/media/clip.mov', aep).replace('/media/clip-proxy.mov', aepx)));
  const pipeline = createPipeline({ fs, platform: 'win32', home: '/home', host: { activePath: async () => source } });
  const { state: { plan } } = await pipeline.analyse('/dest', { structure: 'flat' });
  assert.ok(plan.copies.some(({ src }) => src === aepx));
  assert.ok(plan.warnings.some((warning) => warning.includes('copied but not relinked') && warning.includes(aepx)));
  assert.ok(plan.warnings.some((warning) => warning.includes('$.evalFile')));
  assert.ok(plan.warnings.some((warning) => warning.includes('Non-Windows After Effects alias') && warning.includes(plate)));
});
test('Verification follows Premiere Dynamic Link and proxy paths, checks AEP trailers, and skips render outputs', async () => {
  const { fs, put } = memoryFs();
  const alias = (fullpath) => aepChunk('LIST', 'Als2', aepChunk('alas', JSON.stringify({ fullpath })));
  const aep = aepChunk('RIFX', 'Egg!',
    aepChunk('LIST', 'Fold', aepChunk('LIST', 'Item', aepChunk('LIST', 'Pin ', alias('plate.png')))),
    aepChunk('LIST', 'LRdr', alias('/outside/render.mov')));
  put('/dest/Demo.prproj', gzipSync(xml().replace('/media/clip.mov', 'comp.aep')
    .replace('/media/clip-proxy.mov', 'proxy.mov')));
  put('/dest/comp.aep', Buffer.concat([aep, Buffer.from('<?xpacket begin=""?><x:xmpmeta/><?xpacket end="w"?>')]));
  put('/dest/proxy.mov', 'proxy');
  const verify = () => verifyPackage('/dest', ['Demo.prproj'], {
    readBytes: (path) => fs.readFile(path).then((bytes) => new Uint8Array(bytes)),
    statIfPresent: (path) => fs.lstat(path).catch(() => undefined),
  });
  assert.deepEqual((await verify()).problems, [{ project: '/dest/comp.aep', path: '/dest/plate.png', reason: 'Missing file' }]);
  put('/dest/plate.png', 'plate');
  assert.deepEqual(await verify(), { ok: true, checked: { premiere: 2, afterEffects: 1 }, problems: [] });
  put('/dest/comp.aep', Buffer.concat([aep, Buffer.from('invalid trailer')]));
  assert.match((await verify()).problems[0].reason, /RIFX root size or XMP trailer/);
});
test('Registration banner detects duplicate entries or a newer registered version', () => {
  const id = 'com.totalcollect.premiere';
  const current = { pluginId: id, versionString: '0.5.0' };
  const warns = (...plugins) => oldRegistrations({ plugins }, id, '0.5.0');
  assert.equal(warns(current, { pluginId: 'another.plugin', versionString: '1.0.0' }), false);
  assert.equal(warns(current, current), true);
  assert.equal(warns({ ...current, versionString: '0.4.10' }), false);
  assert.equal(warns({ ...current, versionString: '0.10.0' }), true);
});
test('AE handoff groups copied projects and excludes incomplete files and sequences', () => {
  const pair = { aepDest: 'comp.aep', oldPath: '/source/plate', newPath: 'footage/plate', sequence: true };
  const plan = { relinkMap: { ae: [pair, { ...pair, aepDest: 'failed.aep' }, { ...pair, newPath: 'unmatched' }] } };
  const job = aeJob(plan, (path) => '/dest/' + path, (path) => path !== 'failed.aep',
    (path) => path === pair.newPath ? { first: 'footage/plate/001.png' } : null, '/dest/result.json');
  assert.deepEqual(job, { jobs: [{ aep: '/dest/comp.aep', map: [{ oldPath: pair.oldPath,
    newPath: '/dest/footage/plate', sequence: true, firstFrame: '/dest/footage/plate/001.png' }] }],
    result: '/dest/result.json', quitWhenDone: false });
  const prepared = new Map([[pair.newPath, { files: [
    { src: '/source/plate/plate001.png', dest: 'footage/plate/plate001.png' },
    { src: '/source/plate/plate002.png', dest: 'footage/plate/plate002.png' },
  ] }]]);
  const frames = aeSequenceFrames({ relinkMap: { ae: [{ ...pair, sequenceName: 'plate[001-002].png' }] } }, prepared);
  assert.deepEqual(Object.values(frames), [{ first: 'footage/plate/plate001.png', alias: '/source/plate/plate001.png' }]);
});

test('type collection writes bins and relinks together, logs counts, and can skip opening', async () => {
  for (const openProject of [false, true]) {
    const { fs, put, resolveData } = memoryFs();
    const source = '/project/Demo.prproj';
    const target = '/dest/Demo.prproj';
    const sourceBytes = gzipSync(xml(`<BinProjectItem ObjectUID="old"><ProjectItem><Name>Old</Name></ProjectItem>
      <ProjectItemContainer><Items><Item ObjectURef="clip"/></Items></ProjectItemContainer></BinProjectItem>`)
      .replace('<Item ObjectURef="clip"/>', '<Item ObjectURef="old"/>'));
    put(source, sourceBytes);
    put('/media/clip.mov', 'source media');
    put('/media/clip-proxy.mov', 'source proxy');
    let active = { path: source };
    function checkCollected() {
      const { bins, items } = parsePrproj(gunzipSync(resolveData(target)).toString());
      assert.deepEqual(bins.children.map(({ name }) => name), ['Video']);
      assert.deepEqual(items[0].binPath, ['Video', 'MOV']);
      assert.equal(items[0].mediaPath, '/dest/Video/MOV/clip.mov');
    }
    const host = premiereHost({ Project: { getActiveProject: async () => active, open: async (path) => {
      assert.equal(path, target);
      checkCollected();
      active = { path };
      return active;
    } } });
    const pipeline = createPipeline({ fs, host, platform: 'darwin', home: '/home' });
    const result = await pipeline.collect('/dest', { structure: 'type', openProject });
    assert.equal(result.status, 'complete');
    assert.deepEqual(result.failures, []);
    assert.equal(active.path, openProject ? target : source);
    if (openProject) await assert.rejects(host.requireActive(source), /activate/i);
    checkCollected();
    assert.deepEqual(resolveData(source), sourceBytes);
    assert.match(resolveData(result.logPath).toString(), /\[rebin\].*"counts":\{"Video\/MOV":1\},"removedBins":1/);
  }
});

test('in-place collection keeps the source projects and same-file media intact', async () => {
  const { fs, calls, put, resolveData } = memoryFs();
  const source = '/project/Demo.prproj';
  const aep = '/project/fx.aep';
  const plate = '/media/plate & layers.png';
  const proxy = '/project/clip-proxy.mov';
  const sourceBytes = gzipSync(xml('<VideoPreviewLocation0>MyDocuments</VideoPreviewLocation0>')
    .replace('/media/clip.mov', aep).replace('/media/clip-proxy.mov', proxy));
  const group = (tag, type, ...chunks) => {
    const data = Buffer.concat([Buffer.from(type), ...chunks]);
    const bytes = Buffer.alloc(8 + data.length + (data.length & 1));
    bytes.write(tag);
    bytes.writeUInt32BE(data.length, 4);
    data.copy(bytes, 8);
    return bytes;
  };
  const aepBytes = group('RIFX', 'Egg!', group('LIST', 'Fold', group('LIST', 'Item',
    group('LIST', 'Pin ', group('LIST', 'Als2', group('alas', JSON.stringify({ fullpath: plate, target_is_folder: false })))))));
  put(source, sourceBytes);
  put(aep, aepBytes);
  put(proxy, 'proxy');
  put(plate, 'plate');
  const pipeline = createPipeline({ fs, platform: 'darwin', home: '/home', host: { activePath: async () => source },
    aeScript: '// verify' });
  const options = { inPlace: true, hash: true, verifyInAfterEffects: true };
  const { state } = await pipeline.analyse(null, options);
  assert.equal(state.destination, '/project');
  assert.equal(state.projectFile, 'Demo (TotalCollect).prproj');
  assert.ok(state.plan.copies.some(({ src, dest }) => src === aep && dest === 'fx (TotalCollect).aep'));
  const result = await pipeline.collect('/dest', options);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.counts, { copied: 2, inPlace: 1, skipped: 0, failed: 0 });
  assert.ok(result.warnings.every((warning) => !warning.includes('MyDocuments')));
  assert.equal(result.outputProject, '/project/Demo (TotalCollect).prproj');
  assert.deepEqual(resolveData(source), sourceBytes);
  assert.deepEqual(resolveData(aep), aepBytes);
  assert.equal(resolveData(proxy).toString(), 'proxy');
  assert.ok(!calls.some(([, src]) => src === proxy));
  const [item] = parsePrproj(gunzipSync(resolveData(result.outputProject)).toString()).items;
  assert.equal(item.aepPath, '/project/fx (TotalCollect).aep');
  const rewritten = resolveData(item.aepPath);
  assert.equal(parseAep(rewritten).footage[0].fullpath, '/project/fx (TotalCollect) (Footage)/plate & layers.png');
  const hash = createHash('sha256').update(rewritten).digest('hex');
  assert.ok(resolveData('/project/TotalCollect-manifest.sha256').toString().includes(hash + '  fx (TotalCollect).aep'));
  assert.equal(JSON.parse(resolveData('/project/.totalcollect/ae-relink.json')).verifyOnly, true);
});

test('an extended-length active path inside the destination is guarded before disk access', async () => {
  const host = { activePath: async () => String.raw`\\?\E:\Archive\Demo.prproj` };
  const pipeline = createPipeline({ fs: {}, platform: 'win32', home: 'C:/Users/Test', host });
  const result = await pipeline.collect('e:/archive');
  assert.equal(result.status, 'already-collected');
  assert.deepEqual(result.failures, []);
});

test('every switch explains itself, and a fixed switch says why', () => {
  const choice = Object.fromEntries(Object.entries(switches).map(([id, { start }]) => [id, Boolean(start)]));
  const overview = { multicam: false, afterEffects: false, proxies: false, effects: [], bins: [],
    typeBins: { 'Main Sequences': 2, 'Video/MOV': 3, 'Video/MP4': 1 },
    sequences: [{ id: 'a', main: true }, { id: 'b', main: true }] };
  for (const id of Object.keys(switches)) {
    for (const value of [true, false]) {
      const state = availability(id, { choice: { ...choice, [id]: value }, overview, partial: false });
      assert.ok(switches[id].help && state.now, id);
      if (state.fixed) assert.match(state.why, /because/);
      else assert.equal(state.on, value);
    }
  }
  const state = (id, changes = {}, partial = false) => availability(id, { choice: { ...choice, ...changes }, overview, partial });
  assert.deepEqual([state('usedOnly', {}, true).on, state('usedOnly', {}, true).fixed], [true, true]);
  assert.match(state('usedOnly', { skipMuted: true }).why, /Skip muted tracks/);
  assert.equal(state('usedOnly', { usedAnglesOnly: true }).fixed, false);
  assert.equal(state('usedAnglesOnly', { usedAnglesOnly: true }).on, false);
  const folders = (sequences) => folderPreview({ choice: { structure: 'type' }, overview, partial: sequences.length > 0, active: { fonts: true, sequences } });
  assert.deepEqual(folders([]).map(({ name, text }) => [name, text]), [['Main Sequences', '2'], ['Video', 'MOV 3 · MP4 1'], ['Fonts', undefined]]);
  assert.deepEqual(folders(['a']).slice(0, 2).map(({ text }) => text), ['1 chosen', '1 not chosen']);
  assert.equal(progressShare({ phase: 'copy', bytesDone: 5, bytesTotal: 10 }), 46);
  assert.equal(progressShare({ phase: 'verify', done: 1, total: 1 }), 100);
});
