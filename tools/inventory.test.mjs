import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaPathKey, parsePrproj, rewritePrproj } from '../src/core/prproj.js';
import { ascendCounts, parseAep, rewriteAep } from '../src/core/aep.js';
import { familyRoot, fontNames } from '../src/core/fonts.js';
import { resolveFonts } from './inventory.mjs';

test('Premiere rewrite updates conflicting path aliases, proxies and caches with the right escaping', () => {
  const source = 'E:/source/project.prproj';
  const target = 'E:/collect/project.prproj';
  const paths = new Map([
    ['E:/source/real.aep', 'E:/collect/FX & shots/real.aep'],
    ['E:/source/proxy & shot.mov', 'E:/collect/Proxies/proxy & shot.mov'],
    ['E:/source/cache.cfa', 'E:/collect/Previews/cache.cfa'],
  ].map(([from, to]) => [mediaPathKey(from, source), to]));
  const xml = String.raw`<PremiereData>
    <!-- <FilePath>E:\source\real.aep</FilePath> -->
    <RootProjectItem ObjectUID="root"/>
    <Media ObjectID="2">
      <FilePath>D:\stale\real.aep</FilePath>
      <ActualMediaFilePath>\\?\E:\source\real.aep</ActualMediaFilePath>
      <RelativePath>.\old\real.aep</RelativePath><RelativePath>.\older\real.aep</RelativePath>
      <Title><![CDATA[Comp > 01/real.aep]]></Title>
    </Media>
    <Media ObjectID="3"><IsProxy>true</IsProxy><RelativePath>.\proxy &amp;amp; shot.mov</RelativePath></Media>
    <ConformedAudioPath>E:\source\cache.cfa</ConformedAudioPath>
    <PeakFilePath>E:\source\uncopied.pek</PeakFilePath>
    <FilePath>12345</FilePath>
    <VideoPreviewLocation0>MyDocuments</VideoPreviewLocation0>
  </PremiereData>`;
  const rewritten = rewritePrproj(xml, { target, resolvePath: (path) => paths.get(mediaPathKey(path, source)) });
  const parsed = parsePrproj(rewritten.xml);
  assert.deepEqual(parsed.unassignedMedia[0].pathFields, {
    FilePath: [String.raw`E:\collect\FX & shots\real.aep`],
    ActualMediaFilePath: [String.raw`E:\collect\FX & shots\real.aep`],
    RelativePath: Array(2).fill(String.raw`.\FX &amp; shots\real.aep`),
  });
  assert.equal(parsed.unassignedMedia[1].mediaPath, String.raw`.\Proxies\proxy & shot.mov`);
  assert.deepEqual(parsed.extras.previews.map(({ path }) => path), [String.raw`E:\collect\Previews\cache.cfa`]);
  assert.deepEqual(parsed.extras.scratch, []);
  assert.ok(rewritten.xml.includes(String.raw`<!-- <FilePath>E:\source\real.aep</FilePath> -->`));
  assert.ok(rewritten.xml.includes('<Title><![CDATA[Comp > 01/real.aep]]></Title>'));
  assert.ok(rewritten.xml.includes('<FilePath>12345</FilePath>'));
  assert.ok(rewritten.xml.includes('<PeakFilePath></PeakFilePath>'));
});

test('Premiere bins, both reference spaces, paths, proxy, offline and Dynamic Link', () => {
  const parsed = parsePrproj(String.raw`
    <PremiereData>
      <Project ObjectID="1"><RootProjectItem ObjectURef="root"/></Project>
      <RootProjectItem ObjectUID="root"><ProjectItemContainer ObjectRef="2"/></RootProjectItem>
      <ProjectItemContainer ObjectID="2"><Items><Item ObjectURef="bin"/></Items></ProjectItemContainer>
      <BinProjectItem ObjectUID="bin"><ProjectItem><Name>FX &amp; titles</Name></ProjectItem>
        <ProjectItemContainer><Items><Item ObjectURef="comp"/><Item ObjectURef="still"/></Items></ProjectItemContainer>
      </BinProjectItem>
      <ClipProjectItem ObjectUID="comp"><ProjectItem><Name>Renamed</Name></ProjectItem><MasterClip ObjectURef="master"/></ClipProjectItem>
      <MasterClip ObjectUID="master"><Clips><Clip ObjectRef="3"/></Clips></MasterClip>
      <VideoClip ObjectID="3"><Clip><Source ObjectRef="4"/></Clip></VideoClip>
      <VideoMediaSource ObjectID="4"><MediaSource>
        <Content><ProxyMedia ObjectURef="proxy"/></Content><Media ObjectURef="aep"/>
      </MediaSource></VideoMediaSource>
      <Media ObjectUID="aep">
        <FilePath>D:\old.aep</FilePath><ActualMediaFilePath>E:\edit.aep</ActualMediaFilePath>
        <RelativePath>.\edit.aep</RelativePath><RelativePath>.\backup\edit.aep</RelativePath>
        <Title><![CDATA[Scene > 01/edit.aep]]></Title><OfflineReason>1</OfflineReason>
      </Media>
      <Media ObjectUID="proxy"><IsProxy>true</IsProxy><FilePath>E:\proxy.mov</FilePath></Media>
      <ClipProjectItem ObjectUID="still"><ProjectItem><Name>Plate [01-20].png</Name></ProjectItem><MasterClip ObjectRef="5"/></ClipProjectItem>
      <MasterClip ObjectID="5"><Clips><Clip ObjectRef="6"/></Clips></MasterClip>
      <VideoClip ObjectID="6"><Clip><Source ObjectRef="7"/></Clip></VideoClip>
      <VideoMediaSource ObjectID="7"><MediaSource><Media ObjectRef="8"/></MediaSource></VideoMediaSource>
      <Media ObjectID="8"><RelativePath>.\Plate01.png</RelativePath></Media>
    </PremiereData>`);
  assert.deepEqual(parsed.bins.children, [{ id: 'bin', name: 'FX & titles', children: [] }]);
  const [comp, sequence] = parsed.items;
  assert.deepEqual(comp.binPath, ['FX & titles']);
  assert.equal(comp.name, 'Renamed');
  assert.equal(comp.kind, 'ae-comp');
  assert.equal(comp.isOffline, true);
  assert.equal(comp.aepPath, 'E:\\edit.aep');
  assert.equal(comp.compName, 'Scene > 01');
  assert.equal(comp.proxyPath, 'E:\\proxy.mov');
  assert.deepEqual(comp.pathFields.RelativePath, ['.\\edit.aep', '.\\backup\\edit.aep']);
  assert.equal(sequence.kind, 'still');
  assert.equal(sequence.isImageSequence, true);
  assert.equal(sequence.isSequence, false);
  assert.deepEqual(parsed.pathFieldCounts, { ActualMediaFilePath: 1, FilePath: 2, RelativePath: 2 });
});

test('Premiere sequence kinds and private media', () => {
  const parsed = parsePrproj(`
    <PremiereData>
      <RootProjectItem ObjectUID="root"><ProjectItemContainer><Items>
        <Item ObjectURef="plain"/><Item ObjectURef="multi"/><Item ObjectURef="merge"/><Item ObjectURef="root"/>
      </Items></ProjectItemContainer></RootProjectItem>
      <ClipProjectItem ObjectUID="plain"><MasterClip ObjectURef="plain-master"/></ClipProjectItem>
      <ClipProjectItem ObjectUID="multi"><MasterClip ObjectURef="multi-master"/></ClipProjectItem>
      <ClipProjectItem ObjectUID="merge"><MasterClip ObjectURef="merge-master"/></ClipProjectItem>
      <MasterClip ObjectUID="plain-master"><Clips><Clip ObjectRef="1"/></Clips></MasterClip>
      <MasterClip ObjectUID="multi-master"><Node><Properties>
        <Source.Monitor.Multicam.Enabled>true</Source.Monitor.Multicam.Enabled>
      </Properties></Node><Clips><Clip ObjectRef="1"/></Clips></MasterClip>
      <MasterClip ObjectUID="merge-master"><Clips><Clip ObjectRef="2"/></Clips></MasterClip>
      <VideoClip ObjectID="1"><Clip><Source ObjectRef="3"/></Clip></VideoClip>
      <VideoClip ObjectID="2"><Clip><Source ObjectRef="4"/></Clip></VideoClip>
      <VideoSequenceSource ObjectID="3"><SequenceSource><Sequence ObjectURef="s"/></SequenceSource></VideoSequenceSource>
      <VideoSequenceSource ObjectID="4"><SequenceSource><Sequence ObjectURef="m"/></SequenceSource></VideoSequenceSource>
      <Sequence ObjectUID="s"/>
      <Sequence ObjectUID="m"><Node><Properties><BE.Sequence.IsMergedClip>true</BE.Sequence.IsMergedClip></Properties></Node></Sequence>
      <Media ObjectUID="synthetic"><FilePath>1398035014</FilePath></Media>
      <Media ObjectUID="private"><Title>Private</Title><FilePath>/source/private.mov</FilePath></Media>
    </PremiereData>`);
  assert.deepEqual(parsed.items.map(({ kind }) => kind), ['sequence-main', 'multicam', 'merged']);
  assert.ok(parsed.items.every(({ isSequence, mediaPath }) => isSequence && mediaPath === null));
  assert.equal(parsed.unassignedMedia.length, 1);
  assert.equal(parsed.unassignedMedia[0].mediaPath, '/source/private.mov');
  assert.match(parsed.warnings[0], /Cyclic bin/);
});

test('XML usage resolves nested sources, captures mute and lock, and ignores transitions', () => {
  const xml = `<PremiereData>
    <RootProjectItem><ProjectItemContainer><Items><Item ObjectURef="nestedItem"/><Item ObjectURef="plate"/></Items></ProjectItemContainer></RootProjectItem>
    <ClipProjectItem ObjectUID="nestedItem"><MasterClip ObjectURef="nestedMaster"/></ClipProjectItem>
    <MasterClip ObjectUID="nestedMaster"><Clips><Clip ObjectRef="10"/></Clips></MasterClip>
    <VideoClip ObjectID="10"><Clip><Source ObjectRef="11"/></Clip></VideoClip>
    <VideoSequenceSource ObjectID="11"><SequenceSource><Sequence ObjectURef="nest"/></SequenceSource></VideoSequenceSource>
    <ClipProjectItem ObjectUID="plate"><MasterClip ObjectURef="plateMaster"/></ClipProjectItem>
    <MasterClip ObjectUID="plateMaster"><Clips><Clip ObjectRef="20"/></Clips></MasterClip>
    <VideoClip ObjectID="20"><Clip><Source ObjectRef="21"/></Clip></VideoClip>
    <VideoMediaSource ObjectID="21"><MediaSource><Media ObjectURef="media"/></MediaSource></VideoMediaSource>
    <Media ObjectUID="media"><FilePath>/media/video.mov</FilePath></Media>
    <Sequence ObjectUID="main"><Name>Cut</Name><TrackGroups><TrackGroup><Second ObjectRef="30"/></TrackGroup><TrackGroup><Second ObjectRef="60"/></TrackGroup></TrackGroups></Sequence>
    <Sequence ObjectUID="nest"><Name>Assembly</Name><TrackGroups><TrackGroup><Second ObjectRef="40"/></TrackGroup></TrackGroups></Sequence>
    <VideoTrackGroup ObjectID="30"><TrackGroup><Tracks><Track ObjectURef="v1"/></Tracks></TrackGroup></VideoTrackGroup>
    <VideoTrackGroup ObjectID="40"><TrackGroup><Tracks><Track ObjectURef="v2"/></Tracks></TrackGroup></VideoTrackGroup>
    <AudioTrackGroup ObjectID="60"><TrackGroup><Tracks><Track ObjectURef="a1"/></Tracks></TrackGroup></AudioTrackGroup>
    <VideoClipTrack ObjectUID="v1"><ClipTrack><Track><IsLocked>true</IsLocked></Track><ClipItems><TrackItems>
      <TrackItem ObjectRef="31"/><TrackItem ObjectRef="35"/>
    </TrackItems></ClipItems><TransitionItems><TrackItems><TrackItem ObjectRef="35"/></TrackItems></TransitionItems></ClipTrack></VideoClipTrack>
    <VideoClipTrackItem ObjectID="31"><ClipTrackItem><SubClip ObjectRef="32"/></ClipTrackItem></VideoClipTrackItem>
    <SubClip ObjectID="32"><Clip ObjectRef="10"/><MasterClip ObjectURef="nestedMaster"/></SubClip>
    <VideoTransitionTrackItem ObjectID="35"/>
    <VideoClipTrack ObjectUID="v2"><ClipTrack><Track><IsMuted>true</IsMuted></Track><ClipItems><TrackItems>
      <TrackItem ObjectRef="41"/></TrackItems></ClipItems></ClipTrack></VideoClipTrack>
    <VideoClipTrackItem ObjectID="41"><ClipTrackItem><SubClip ObjectRef="42"/><IsMuted>true</IsMuted></ClipTrackItem></VideoClipTrackItem>
    <SubClip ObjectID="42"><Clip ObjectRef="20"/><MasterClip ObjectURef="plateMaster"/></SubClip>
    <AudioClipTrack ObjectUID="a1"><ClipTrack><Track/></ClipTrack><AudioTrack><ComponentOwner><Components ObjectRef="61"/></ComponentOwner></AudioTrack></AudioClipTrack>
    <AudioComponentChain ObjectID="61"><ComponentChain><Components><Component ObjectRef="62"/></Components></ComponentChain></AudioComponentChain>
    <AudioFader ObjectID="62"><AudioComponent><Component><Params><Param ObjectRef="63"/></Params></Component></AudioComponent></AudioFader>
    <AudioComponentParam ObjectID="63"><Name>Mute</Name><StartKeyframe>-91445760000000000,true,0</StartKeyframe></AudioComponentParam>
  </PremiereData>`;
  const parsed = parsePrproj(xml);
  const [main, nest] = parsed.sequences;
  assert.equal(main.main, true);
  assert.deepEqual(main.uses, [{ itemId: 'nestedItem', trackType: 'video', trackIndex: 0, trackItemId: '31',
    muted: false, locked: true, disabled: false, masterClipId: 'nestedMaster', sequenceId: 'nest' }]);
  assert.deepEqual(main.tracks.at(-1), { id: 'a1', trackType: 'audio', trackIndex: 0, muted: true, locked: false });
  assert.equal(nest.main, false);
  assert.deepEqual(nest.nestedIn, ['main']);
  assert.deepEqual(nest.uses, [{ itemId: 'plate', trackType: 'video', trackIndex: 0, trackItemId: '41', muted: true,
    locked: false, disabled: true, masterClipId: 'plateMaster', mediaId: 'media' }]);
  assert.deepEqual(parsed.items.map(({ kind }) => kind), ['sequence-nested', 'video']);
  const remix = parsePrproj(xml.replace('<VideoClip ObjectID="10"><Clip><Source ObjectRef="11"/></Clip></VideoClip>',
    '<RemixClip ObjectID="10"><AudioClip><Clip><Source ObjectRef="11"/></Clip></AudioClip></RemixClip>'));
  assert.deepEqual(remix.sequences, parsed.sequences, 'a remixed clip leads to its hidden sequence');
  const multicam = parsePrproj(xml
    .replace('<MasterClip ObjectUID="nestedMaster">', '<MasterClip ObjectUID="nestedMaster"><Node><Properties>'
      + '<Source.Monitor.Multicam.Enabled>true</Source.Monitor.Multicam.Enabled></Properties></Node>')
    .replace('<SubClip ObjectRef="32"/>', '<SubClip ObjectRef="32"/><MulticamAngle>0</MulticamAngle>'));
  assert.equal(multicam.items[0].kind, 'multicam');
  assert.equal(multicam.sequences[1].multicam, true);
  assert.equal(multicam.sequences[0].uses[0].angle, 0);
});

test('graphics and Lumetri retain source evidence and typed font fields', () => {
  const json = JSON.stringify({ mTextParam: { mFontName: { mParamValues: [[0, 'Example-Bold']] } } });
  const payload = Buffer.concat([Buffer.alloc(8), Buffer.from(json, 'utf16le')]).toString('base64');
  const parsed = parsePrproj(`<PremiereData><RootProjectItem><ProjectItemContainer><Items>
    <Item ObjectURef="title"/><Item ObjectURef="adjust"/>
    </Items></ProjectItemContainer></RootProjectItem>
    <ClipProjectItem ObjectUID="title"><MasterClip ObjectRef="1"/></ClipProjectItem>
    <ClipProjectItem ObjectUID="adjust"><MasterClip ObjectRef="8"/></ClipProjectItem>
    <MasterClip ObjectID="1"><BlueprintVideoComponentChain ObjectRef="2"/>
      <MogrtSourcePath>/project/title.mogrt</MogrtSourcePath></MasterClip>
    <VideoComponentChain ObjectID="2"><ComponentChain><Components><Component ObjectRef="3"/>
      <Component ObjectRef="4"/></Components></ComponentChain></VideoComponentChain>
    <VideoFilterComponent ObjectID="3"><MatchName>AE.ADBE Capsule</MatchName><ReplacementMediaPath>/project/logo.png</ReplacementMediaPath>
      <Component><Params><Param ObjectRef="5"/></Params></Component></VideoFilterComponent>
    <VideoFilterComponent ObjectID="4"><MatchName>AE.ADBE Lumetri</MatchName><InputLUTPath>/luts/camera.cube</InputLUTPath>
      <Component><Params><Param ObjectRef="6"/></Params></Component></VideoFilterComponent>
    <ArbVideoComponentParam ObjectID="5"><FontFamily>Example</FontFamily><FontStyle>Bold</FontStyle>
      <StartKeyframeValue Encoding="base64" BinaryHash="shared"/></ArbVideoComponentParam>
    <ArbVideoComponentParam ObjectID="6"><Name>Creative Look</Name><StartKeyframe>-1,D:\\luts\\warm.look,0</StartKeyframe></ArbVideoComponentParam>
    <ArbVideoComponentParam ObjectID="7"><StartKeyframeValue Encoding="base64" BinaryHash="shared">${payload}</StartKeyframeValue></ArbVideoComponentParam>
    <MasterClip ObjectID="8"><IsAdjustmentLayer>true</IsAdjustmentLayer></MasterClip>
    <Project><ScratchDiskSettings><AudioPreviewLocation0>/preview/project</AudioPreviewLocation0></ScratchDiskSettings></Project>
    <AudioStream><ConformedAudioPath>/cache/voice.cfa</ConformedAudioPath></AudioStream>
  </PremiereData>`);
  assert.deepEqual(parsed.items.map(({ kind }) => kind), ['mogrt', 'adjustment-layer']);
  assert.deepEqual(parsed.extras.mogrt.map(({ path, itemId }) => [path, itemId]), [['/project/title.mogrt', 'title']]);
  assert.deepEqual(parsed.extras.graphicsMedia.map(({ path }) => path), ['/project/logo.png']);
  assert.deepEqual(parsed.extras.luts.map(({ path, role }) => [path, role]).sort(),
    [['/luts/camera.cube', 'input'], ['D:\\luts\\warm.look', 'creative']]);
  assert.ok(parsed.extras.fonts.some(({ family, style }) => family === 'Example' && style === 'Bold'));
  assert.ok(parsed.extras.fonts.some(({ postScriptName, evidence }) => postScriptName === 'Example-Bold' && evidence.includes('StartKeyframeValue')));
  assert.equal(parsed.extras.previews[0].path, '/cache/voice.cfa');
  assert.equal(parsed.extras.scratch[0].path, '/preview/project');
});

function chunk(id, payload) {
  const body = Buffer.from(payload);
  const bytes = Buffer.alloc(8 + body.length + (body.length & 1));
  bytes.write(id, 0, 'ascii');
  bytes.writeUInt32BE(body.length, 4);
  body.copy(bytes, 8);
  return bytes;
}
const group = (id, type, ...children) => chunk(id, Buffer.concat([Buffer.from(type), ...children]));
const list = (type, ...children) => group('LIST', type, ...children);
const alias = (data) => list('Als2', chunk('alas', JSON.stringify(data)));
const item = (name, ...children) => list('Item', chunk('Utf8', name), ...children);

test('AEP odd chunks, folders, UTF-8, sequence, nested reference and XMP trailer', () => {
  const file = group('RIFX', 'Egg!',
    list('Fold', chunk('fdta', 'a'), item('素材', list('Sfdr',
      item('Fill [00-73].png', list('Pin ', alias({
        fullpath: '/fx/素材', target_is_folder: true, ascendcount_base: 1, ascendcount_target: 2,
      }))),
      item('', list('Pin ', alias({ fullpath: '/fx/nested.aep', target_is_folder: false }))),
      item('imported.aep', list('Sfdr')),
    ))),
    list('LRdr', list('LOm ', alias({ fullpath: '/render/output' }))),
    list('btds', chunk('LIST', 'btdk<< /0 << /99 /CoolTypeFont /0 << /0 (Example-Bold) >> >> >>'), chunk('fnam', 'Other Face')),
    list('sspc', chunk('fnam', 'Gaussian Blur')),
  );
  const wrapped = Buffer.concat([Buffer.from('prefix'), file, Buffer.from('<?xpacket')]);
  const result = parseAep(wrapped.subarray(6));
  assert.deepEqual(result.folders.children, [{ name: '素材', children: [{ name: 'imported.aep', children: [] }] }]);
  assert.deepEqual(result.footage, [
    { name: 'Fill [00-73].png', aeFolderPath: ['素材'], fullpath: '/fx/素材', isSequence: true,
      isFolderTarget: true, relativeHint: { ascendcount_base: 1, ascendcount_target: 2 } },
    { name: 'nested.aep', aeFolderPath: ['素材'], fullpath: '/fx/nested.aep', isFolderTarget: false },
  ]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.fonts.map((font) => font.postScriptName ?? font.name).sort(), ['Example-Bold', 'Other Face']);
  assert.throws(() => parseAep(file.subarray(0, -2)), /Invalid AEP chunk/);
});

test('AEP rewrite round-trips with exact LIST sizes, padding, untouched chunks and XMP', () => {
  const untouched = chunk('fdta', 'odd');
  untouched[untouched.length - 1] = 113;
  const render = list('LRdr', alias({ fullpath: '/source/plates' }));
  const xmp = Buffer.from('<?xpacket untouched?>');
  const make = (data) => Buffer.concat([group('RIFX', 'Egg!',
    list('Fold', untouched, item('Plates [001-042].png', list('Pin ', list('Als2',
      chunk('alas', JSON.stringify(data) + '\0\0'))))), render), xmp]);
  const original = make({ fullpath: '/source/plates', target_is_folder: true, ascendcount_base: 1, ascendcount_target: 2 });
  const fullpath = '/archive/\u7d20\u6750/Frame Sequence/';
  // After Effects rejects aliases without the ascendcount keys ("missing key"), so they must survive.
  const kept = rewriteAep(original, () => fullpath);
  assert.deepEqual(Buffer.from(kept.bytes), make({ fullpath, target_is_folder: true, ascendcount_base: 1, ascendcount_target: 2 }));
  const { bytes, linked } = rewriteAep(original, () => fullpath, '/archive/AE/project.aep');
  assert.deepEqual([...linked], [fullpath]);
  assert.deepEqual(Buffer.from(bytes), make({ fullpath, target_is_folder: true, ascendcount_base: 2, ascendcount_target: 3 }));
  // Values After Effects itself wrote for these folder shapes.
  assert.deepEqual(ascendCounts('E:\\P\\After Effects\\Fx.aep', 'E:\\P\\Video\\Clip.mp4', false),
    { ascendcount_base: 2, ascendcount_target: 2 });
  assert.deepEqual(ascendCounts('E:\\P\\Footage\\Fx.aep', 'E:\\P\\Footage\\Clip.mp4', false),
    { ascendcount_base: 1, ascendcount_target: 1 });
  assert.deepEqual(ascendCounts('E:\\Work\\2026\\Boats\\Footage\\fx.aep',
    'E:\\Work\\Shared\\web\\2x\\Assets\\Page\\Desktop', true), { ascendcount_base: 4, ascendcount_target: 7 });
  assert.equal(ascendCounts('E:\\P\\a.aep', 'Z:\\Q\\b.mov', false), null);
  const parsed = parseAep(bytes);
  assert.deepEqual(parsed.footage, [{ name: 'Plates [001-042].png', fullpath, isFolderTarget: true,
    isSequence: true, aeFolderPath: [], relativeHint: { ascendcount_base: 2, ascendcount_target: 3 } }]);
  assert.equal(rewriteAep(bytes, () => fullpath).bytes, bytes);
});

test('local fx.aep copy round-trips every footage alias and keeps its trailing packet', async (t) => {
  const data = fileURLToPath(new URL('../fixtures/', import.meta.url));
  let directory;
  try {
    directory = await mkdtemp(join(data, 'aep-v2-'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return t.skip('No fixtures directory');
  }
  const copied = join(directory, 'fx.aep');
  t.after(async () => {
    await unlink(copied).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  });
  try {
    await copyFile(join(data, 'harbour-lights', 'After Effects', 'Harbour Titles.aep'), copied);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return t.skip('No sample After Effects project');
  }
  const before = await readFile(copied);
  const original = parseAep(before);
  assert.ok(original.footage.length);
  const paths = new Map(original.footage.map(({ fullpath }, i) => [fullpath, '/archive/Footage/\u7d20\u6750/' + i]));
  const after = Buffer.from(rewriteAep(before, (path) => paths.get(path)).bytes);
  const patched = parseAep(after);
  assert.deepEqual(patched.footage.map(({ fullpath }) => fullpath), original.footage.map(({ fullpath }) => paths.get(fullpath)));
  assert.deepEqual(patched.footage.map(({ isFolderTarget }) => isFolderTarget),
    original.footage.map(({ isFolderTarget }) => isFolderTarget));
  const trailer = (buffer) => {
    const size = buffer.readUInt32BE(4);
    return buffer.subarray(8 + size + (size & 1));
  };
  assert.deepEqual(trailer(after), trailer(before));
});

function opentypeFixture() {
  const entries = [[1, 'Fixture Sans'], [2, 'Bold'], [4, 'Fixture Sans Bold'], [6, 'FixtureSans-Bold'],
    [16, 'Fixture'], [17, 'Text Bold']];
  const storage = 6 + entries.length * 12;
  const strings = entries.map(([, name]) => Buffer.from(name, 'utf16le').swap16());
  const table = Buffer.alloc(storage);
  table.writeUInt16BE(entries.length, 2);
  table.writeUInt16BE(storage, 4);
  let offset = 0;
  for (const [index, [id]] of entries.entries()) {
    const at = 6 + index * 12;
    [3, 1, 0x409, id, strings[index].length, offset].forEach((value, word) => table.writeUInt16BE(value, at + word * 2));
    offset += strings[index].length;
  }
  const header = Buffer.alloc(28);
  header.write('OTTO');
  header.writeUInt16BE(1, 4);
  header.write('name', 12);
  header.writeUInt32BE(header.length, 20);
  header.writeUInt32BE(table.length + offset, 24);
  return Buffer.concat([header, table, ...strings]);
}

test('OpenType name table supports typographic and legacy names, TTC offsets and truncation', () => {
  const bytes = opentypeFixture();
  const names = [{ name: 'Fixture Sans Bold', postScriptName: 'FixtureSans-Bold', family: 'Fixture', style: 'Text Bold',
    legacyFamily: 'Fixture Sans', legacyStyle: 'Bold' }];
  assert.deepEqual(fontNames(bytes), names);
  const header = Buffer.alloc(16);
  header.write('ttcf');
  header.writeUInt32BE(1, 8);
  header.writeUInt32BE(16, 12);
  bytes.writeUInt32BE(44, 20);
  assert.deepEqual(fontNames(Buffer.concat([header, bytes])), names);
  assert.deepEqual(fontNames(bytes.subarray(0, 32)), []);
});

test('font resolver matches actual name records and reports Adobe cache faces without copy paths', async (t) => {
  const base = fileURLToPath(new URL('../out/', import.meta.url));
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, 'font-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const local = join(dir, 'local');
  const adobe = join(dir, 'adobe');
  await mkdir(local);
  await mkdir(adobe);
  await writeFile(join(local, 'unrelated-filename.otf'), opentypeFixture());
  await writeFile(join(adobe, '.123'), opentypeFixture());
  const { fonts, warnings } = await resolveFonts([
    { postScriptName: 'FixtureSans-Bold' }, { family: 'Fixture Sans', style: 'Bold' }, { name: 'Absent' },
  ], { local: [local], adobe });
  const both = 'Activate via Adobe Fonts if needed; the installed copy of this family is packaged';
  assert.deepEqual(fonts.map(({ status }) => status), ['local', both, 'local', both, 'unresolved']);
  assert.equal(fonts[0].path, join(local, 'unrelated-filename.otf'));
  assert.equal(fonts[1].path, undefined);
  assert.deepEqual(warnings, []);

  // One used style brings the rest of its installed family, and never an unrelated font.
  const swap = (from, to) => {
    const bytes = opentypeFixture();
    const wide = (text) => Buffer.from(text, 'utf16le').swap16();
    for (let at = bytes.indexOf(wide(from)); at >= 0; at = bytes.indexOf(wide(from), at)) wide(to).copy(bytes, at);
    return bytes;
  };
  await writeFile(join(local, 'z-thin.otf'), swap('Bold', 'Thin'));
  await writeFile(join(local, 'z-other.otf'), swap('Fixture', 'Another'));
  const family = await resolveFonts([{ postScriptName: 'FixtureSans-Bold' }], { local: [local], adobe });
  assert.deepEqual(family.fonts.map(({ path, postScriptName }) => [path, postScriptName]), [
    [join(local, 'unrelated-filename.otf'), 'FixtureSans-Bold'], [undefined, 'FixtureSans-Bold'], [join(local, 'z-thin.otf'), 'FixtureSans-Thin']]);
  // Weights registered as families of their own belong to the same family.
  await writeFile(join(local, 'z-weight.otf'), swap('Fixture Sans', 'Fixture Bold'));
  const split = await resolveFonts([{ family: 'Fixture Sans' }], { local: [local] });
  assert.ok(split.fonts.some(({ path }) => path === join(local, 'z-weight.otf')));
  assert.deepEqual(['helvetica light', 'helvetica', 'arial black', 'segoe ui semi bold', 'black', 'helvetica rounded'].map(familyRoot),
    ['helvetica', 'helvetica', 'arial', 'segoe ui', 'black', 'helvetica rounded']);
  // Only in Adobe's cache: named, never copied.
  const cloud = await resolveFonts([{ postScriptName: 'FixtureSans-Bold' }], { local: [], adobe });
  assert.deepEqual(cloud.fonts.map(({ path, status }) => [path, status]), [[undefined, 'Activate via Adobe Fonts, not copyable']]);
});
