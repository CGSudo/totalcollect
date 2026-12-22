// Writes the invented sample projects used by the tests. No file here comes from a real project.
//   node tools/make-fixtures.mjs          rebuild fixtures/ (stored paths point at a drive folder that does not exist)
// writeFixtures(dir, { live: true }) stores the real location instead, so every link works. Parity uses that.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('é', '&#xE9;').replaceAll("'", '&#39;');
const uid = (name) => createHash('sha256').update(name).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*/, '$1-$2-$3-$4-$5');
const base64 = (text, encoding = 'utf8') => Buffer.from(text, encoding).toString('base64');

// ---- Premiere projects: gzip-compressed XML whose objects point at each other by ObjectID / ObjectUID.
class Premiere {
  constructor(base, { version = 46, newline = '\n' } = {}) {
    Object.assign(this, { base, version, newline, objects: [], next: 100 });
  }
  add(xml) { this.objects.push(xml); }
  id() { return this.next++; }
  // `path` is relative to the project folder, or absolute for media that lives somewhere else.
  media(key, path, { title, body = '', video = true, stale } = {}) {
    const outside = /^[A-Z]:/.test(path);
    const full = outside ? path : this.base + '\\' + path.replaceAll('/', '\\');
    // Premiere has been seen to store a drive letter inside a relative path; the reader must ignore it.
    const relative = outside ? `<RelativePath>${escape('..\\' + path)}</RelativePath>` : `<RelativePath>${escape(escape('.\\' + path.replaceAll('/', '\\')))}</RelativePath>`;
    this.add(`<Media ObjectUID="${uid(key + ':media')}" ClassID="7a5c103e-f3ac-4391-b6b4-7cc3d2f9a7ff" Version="30">
      ${relative}<FilePath>${escape(stale ?? full)}</FilePath><ActualMediaFilePath>${escape(full)}</ActualMediaFilePath>
      <Title>${escape(title ?? basename(path))}</Title>${video ? '<VideoStream ObjectRef="9"/>' : '<AudioStream ObjectRef="9"/>'}${body}</Media>`);
    return uid(key + ':media');
  }
  // One panel item: item -> MasterClip -> Clip -> MediaSource -> Media.
  clip(name, path, { key = name, master = '', clip = '', outer = '', content = '', ...media } = {}) {
    const audio = media.video === false;
    const source = path === null ? '' : this.media(key, path, media);
    this.add(`<ClipProjectItem ObjectUID="${uid(key)}" ClassID="cb4e0ed7-aca1-4171-8525-e3658dec06dd" Version="1">
      <ProjectItem Version="1"><Node Version="1"><Properties Version="1"/></Node><Name>${escape(name)}</Name></ProjectItem>
      <MasterClip ObjectURef="${uid(key + ':master')}"/></ClipProjectItem>`);
    this.add(`<MasterClip ObjectUID="${uid(key + ':master')}" Version="12"><Name>${escape(name)}</Name>${master}
      <Clips Version="1"><Clip Index="0" ObjectURef="${uid(key + ':clip')}"/></Clips></MasterClip>`);
    this.add(`<${audio ? 'Audio' : 'Video'}Clip ObjectUID="${uid(key + ':clip')}" Version="11">${outer}<Clip Version="18">${clip}
      ${source && `<Source ObjectURef="${uid(key + ':source')}"/>`}</Clip></${audio ? 'Audio' : 'Video'}Clip>`);
    if (source) this.add(`<${audio ? 'Audio' : 'Video'}MediaSource ObjectUID="${uid(key + ':source')}" Version="2">
      <MediaSource Version="4">${content}<Media ObjectURef="${source}"/></MediaSource></${audio ? 'Audio' : 'Video'}MediaSource>`);
    return key;
  }
  // tracks: [{ type, muted, locked, items: [{ key, disabled, extra, angle, sequence }] }]
  sequence(name, tracks, { key = name, properties = '', panel = true } = {}) {
    const groups = ['video', 'audio', 'data'].map((type) => [type, tracks.filter((track) => (track.type ?? 'video') === type)])
      .filter(([, list]) => list.length).map(([type, list]) => {
        const Type = type[0].toUpperCase() + type.slice(1);
        const refs = list.map((track, index) => {
          const items = track.items.map((item) => {
            const id = this.id(), sub = this.id();
            let clipRef = `<MasterClip ObjectURef="${uid(item.key + ':master')}"/><Clip ObjectURef="${uid(item.key + ':clip')}"/>`;
            if (item.sequence) {
              const clip = this.id(), source = this.id();
              this.add(`<VideoClip ObjectID="${clip}"><Clip><Source ObjectRef="${source}"/>${item.angle === undefined ? '' : `<MulticamAngle>${item.angle}</MulticamAngle>`}</Clip></VideoClip>`);
              this.add(`<VideoSequenceSource ObjectID="${source}"><SequenceSource><Sequence ObjectURef="${uid(item.sequence + ':sequence')}"/></SequenceSource></VideoSequenceSource>`);
              clipRef = `<Clip ObjectRef="${clip}"/>`;
            }
            const disabled = item.disabled ? '<IsMuted>true</IsMuted>' : '';
            this.add(`<${Type}ClipTrackItem ObjectID="${id}" Version="8"><ClipTrackItem Version="8"><TrackItem Version="4"><Start>0</Start><End>254016000000</End></TrackItem>
              <SubClip ObjectRef="${sub}"/><HeadTransition ObjectRef="9"/>${disabled}</ClipTrackItem>${item.extra ?? ''}</${Type}ClipTrackItem>`);
            this.add(`<SubClip ObjectID="${sub}" Version="6">${clipRef}<Name>${escape(item.key ?? item.sequence)}</Name></SubClip>`);
            return `<TrackItem ObjectRef="${id}"/>`;
          }).join('') + (track.transition ? this.transition() : '');
          const track_ = uid(key + type + index);
          const state = `<Track Version="4"><ID>${index + 1}</ID><Index>${index}</Index><IsMuted>${Boolean(track.muted)}</IsMuted><IsLocked>${Boolean(track.locked)}</IsLocked></Track>`;
          const clipTrack = `<ClipTrack Version="2">${state}<ClipItems Version="3"><TrackItems Version="1">${items}</TrackItems></ClipItems></ClipTrack>`;
          this.add(`<${Type}ClipTrack ObjectUID="${track_}" Version="1">${type === 'data' ? `<DataClipTrack>${clipTrack}</DataClipTrack>` : clipTrack}
            ${type === 'audio' ? `<AudioTrack>${track.muteEffect ? this.muteEffect() : ''}</AudioTrack>` : ''}</${Type}ClipTrack>`);
          return `<Track Index="${index}" ObjectURef="${track_}"/>`;
        });
        const group = this.id();
        this.add(`<${Type}TrackGroup ObjectID="${group}" Version="1"><TrackGroup Version="1"><Tracks Version="1">${refs.join('')}</Tracks></TrackGroup></${Type}TrackGroup>`);
        return `<TrackGroup Version="1"><First>${uid(type)}</First><Second ObjectRef="${group}"/></TrackGroup>`;
      });
    this.add(`<Sequence ObjectUID="${uid(key + ':sequence')}" Version="11"><Node Version="1"><Properties Version="1">${properties}</Properties></Node>
      <TrackGroups Version="1">${groups.join('')}</TrackGroups><Name>${escape(name)}</Name></Sequence>`);
    if (panel) {
      this.add(`<ClipProjectItem ObjectUID="${uid(key)}" Version="1"><ProjectItem Version="1"><Name>${escape(name)}</Name></ProjectItem><MasterClip ObjectURef="${uid(key + ':master')}"/></ClipProjectItem>`);
      this.add(`<MasterClip ObjectUID="${uid(key + ':master')}" Version="12"><Clips Version="1"><Clip Index="0" ObjectURef="${uid(key + ':clip')}"/></Clips></MasterClip>`);
      this.add(`<VideoClip ObjectUID="${uid(key + ':clip')}"><Clip><Source ObjectURef="${uid(key + ':source')}"/></Clip></VideoClip>`);
      this.add(`<VideoSequenceSource ObjectUID="${uid(key + ':source')}"><SequenceSource><Sequence ObjectURef="${uid(key + ':sequence')}"/></SequenceSource></VideoSequenceSource>`);
    }
    return key;
  }
  transition() {
    const id = this.id();
    this.add(`<VideoTransitionTrackItem ObjectID="${id}"><TransitionTrackItem/></VideoTransitionTrackItem>`);
    return `<TrackItem ObjectRef="${id}"/>`;
  }
  muteEffect() {
    const [chain, filter, param, volume, other] = [this.id(), this.id(), this.id(), this.id(), this.id()];
    this.add(`<AudioComponentChain ObjectID="${chain}"><ComponentChain><Components><Component ObjectRef="${filter}"/></Components></ComponentChain></AudioComponentChain>`);
    this.add(`<AudioFader ObjectID="${filter}"><AudioComponent><Component><Params><Param ObjectRef="${volume}"/><Param ObjectRef="${other}"/><Param ObjectRef="${param}"/></Params></Component></AudioComponent></AudioFader>`);
    this.add(`<AudioComponentParam ObjectID="${param}"><Name>Mute</Name><StartKeyframe>-91445760000000000,true,0,0</StartKeyframe></AudioComponentParam>`);
    this.add(`<AudioComponentParam ObjectID="${volume}"><Name>Volume</Name><CurrentValue>1</CurrentValue></AudioComponentParam>`);
    this.add(`<AudioComponentParam ObjectID="${other}"><Name>Mute</Name><CurrentValue>false</CurrentValue></AudioComponentParam>`);
    return `<ComponentOwner><Components ObjectRef="${chain}"/></ComponentOwner>`;
  }
  // A graphics or colour effect hung on a timeline clip.
  effect(match, params, tag = 'VideoFilterComponent') {
    const [chain, effect] = [this.id(), this.id()];
    const refs = params.map((body, index) => {
      const id = this.id();
      this.add(`<ArbVideoComponentParam ObjectID="${id}">${body}</ArbVideoComponentParam>`);
      return `<Param Index="${index}" ObjectRef="${id}"/>`;
    });
    this.add(`<VideoComponentChain ObjectID="${chain}"><ComponentChain><Components><Component ObjectRef="${effect}"/></Components></ComponentChain></VideoComponentChain>`);
    this.add(`<${tag} ObjectID="${effect}"><MatchName>${match}</MatchName><Component><Params>${refs.join('')}</Params></Component></${tag}>`);
    return `<ComponentOwner><Components ObjectRef="${chain}"/></ComponentOwner>`;
  }
  // Folders in the project panel. A string is an item key, an array is [bin name, children].
  bins(entries) {
    const list = (children) => children.map((entry, index) => {
      if (!Array.isArray(entry)) return `<Item Index="${index}" ObjectURef="${uid(entry)}"/>`;
      const [name, inner] = entry;
      const id = uid('bin:' + name + JSON.stringify(inner));
      this.add(`<BinProjectItem ObjectUID="${id}" ClassID="dbfd6653-24da-480e-a35e-ba45e9504e4b" Version="1"><ProjectItem Version="1"><Name>${escape(name)}</Name></ProjectItem>
        <ProjectItemContainer Version="1">${inner.length ? `<Items Version="1">${list(inner)}</Items>` : ''}</ProjectItemContainer></BinProjectItem>`);
      return `<Item Index="${index}" ObjectURef="${id}"/>`;
    }).join('');
    this.container = entries.length ? `<ProjectItemContainer Version="1"><Items Version="1">${list(entries)}</Items></ProjectItemContainer>` : '';
  }
  bytes(settings = '') {
    const xml = `<?xml version="1.0" encoding="UTF-8" ?>
<PremiereData Version="3">
<Project ObjectRef="1"/>
<Project ObjectID="1" ClassID="62ad66dd-0dcd-42da-a660-6d8fbde94876" Version="${this.version}">
<Node Version="1"><Properties Version="1">${settings}</Properties></Node>
<RootProjectItem ObjectURef="${uid('root')}"/>
</Project>
<RootProjectItem ObjectUID="${uid('root')}" ClassID="1c307a89-9318-47d7-a583-bf2553736543" Version="1"><ProjectItem Version="1"><Name>Root Bin</Name></ProjectItem>${this.container}</RootProjectItem>
${this.objects.join('\n').replace(/\n\s+/g, '\n')}
</PremiereData>
`;
    return gzipSync(xml.replaceAll('\n', this.newline));
  }
}

// ---- After Effects projects: RIFX chunks (big-endian sizes, padded to even), links stored as JSON in `alas`.
function chunk(id, ...parts) {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const head = Buffer.alloc(8);
  head.write(id, 'latin1');
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
}
const list = (type, ...parts) => chunk('LIST', type, ...parts);
// The first eight bytes of `head` say which After Effects wrote the file; see docs/formats.md.
const stamps = { 24: '005f00060f032603', 25: '006000060f0a8604', 26: '0061000a0f128659', 27: '006200060f18064e' };
const stamp = (major) => chunk('head', Buffer.from(stamps[major], 'hex'), Buffer.alloc(12));
const alias = (fullpath, { folder = false, counts = [1, 1], nul = 0, platform = 'Win' } = {}) =>
  list('Pin ', list('Als2', chunk('alas', JSON.stringify({ ...(counts ? { ascendcount_base: counts[0], ascendcount_target: counts[1] } : {}),
    fullpath, platform, server_name: '', server_volume_name: '', target_is_folder: folder }), Buffer.alloc(nul))));
const footage = (name, ...pins) => list('Item', chunk('Utf8', name), ...pins);
const folder = (name, ...items) => list('Item', chunk('Utf8', name), list('Sfdr', ...items));
const textLayer = (postScriptName, family) => list('Layr', list('btds',
  list('btdk', ` /99 /CoolTypeFont /0 << /0 (`, Buffer.from('\ufeff' + postScriptName, 'utf16le').swap16(), ') >> '),
  ...(family ? [chunk('fnam', 'Utf8\0\0\0\0' + family)] : [])));
const aep = (major, items, { rest = [], xmp = false } = {}) => Buffer.concat([
  chunk('RIFX', 'Egg!', stamp(major), list('Fold', ...items), ...rest),
  Buffer.from(xmp ? '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"/>\n<?xpacket end="w"?>' : ''),
]);

// ---- Small stand-ins for media, a template package and a font.
function storedZip(members) {
  const locals = [], centrals = [];
  let at = 0;
  for (const [name, content] of members) {
    const filename = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt32LE(content.length, 18); local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt32LE(content.length, 20); central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(at, 42);
    locals.push(local, filename, content); centrals.push(central, filename);
    at += 30 + filename.length + content.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}
function font(family, style) {
  const entries = [[1, family], [2, style], [4, family + ' ' + style], [6, family.replaceAll(' ', '') + '-' + style]];
  const strings = entries.map(([, name]) => Buffer.from(name, 'utf16le').swap16());
  const table = Buffer.alloc(6 + entries.length * 12);
  table.writeUInt16BE(entries.length, 2); table.writeUInt16BE(table.length, 4);
  let offset = 0;
  entries.forEach(([id], index) => {
    [3, 1, 0x409, id, strings[index].length, offset].forEach((value, word) => table.writeUInt16BE(value, 6 + index * 12 + word * 2));
    offset += strings[index].length;
  });
  const header = Buffer.alloc(28);
  header.write('OTTO'); header.writeUInt16BE(1, 4); header.write('name', 12);
  header.writeUInt32BE(28, 20); header.writeUInt32BE(table.length + offset, 24);
  return Buffer.concat([header, table, ...strings]);
}

function harbourLights(base, live) {
  const p = new Premiere(base, { newline: '\r\n' });
  const path = (name) => base + '\\' + name.replaceAll('/', '\\');
  const files = Object.fromEntries(['Footage/A001 Pier.mov', 'Footage/A001 Pier.xmp', 'Footage/B Roll/Gulls & Rope.mp4', 'Footage/Interview Cam A.mov',
    'Footage/Interview Cam B.mov', 'Proxies/A001 Pier_Proxy.mov', 'Audio/Narration.wav', 'Audio/Café Theme.mp3', 'Adobe Premiere Pro Audio Previews/Narration.wav 48000.cfa', 'Stills/Title Card.png',
    'Stills/Rain/rain_0001.png', 'Stills/Rain/rain_0002.png', 'Stills/Rain/rain_0003.png', 'Stills/Paper Texture.jpg', 'Stills/Logo Layers.psd',
    'Grades/Dusk.cube', 'Grades/Input Log.cube', 'Loops/Water Loop.mov', 'Adobe Premiere Pro Audio Previews/Harbour Lights.PRV/Narration.pek',
    'Harbour Lights.PRV/Rendered - 1.mov'].map((name) => [name, 'fixture ' + name]));

  p.add('<VideoStream ObjectID="9"/>');
  p.clip('A001 Pier.mov', 'Footage/A001 Pier.mov', { stale: 'D:\\Old Drive\\A001 Pier.mov',
    content: `<Content><ProxyMedia ObjectURef="${uid('proxy:media')}"/></Content>` });
  p.media('proxy', 'Proxies/A001 Pier_Proxy.mov', { body: '<IsProxy>true</IsProxy>' });
  p.clip('Gulls & Rope.mp4', 'Footage/B Roll/Gulls & Rope.mp4');
  p.clip('Interview Cam A.mov', 'Footage/Interview Cam A.mov');
  p.clip('Interview Cam B.mov', 'Footage/Interview Cam B.mov');
  p.clip('Narration.wav', 'Audio/Narration.wav', { video: false,
    body: `<ConformedAudioPath>${path('Adobe Premiere Pro Audio Previews/Narration.wav 48000.cfa')}</ConformedAudioPath><PeakFilePath>${path('Adobe Premiere Pro Audio Previews/Harbour Lights.PRV/Narration.pek')}</PeakFilePath>` });
  p.clip('Café Theme.mp3', 'Audio/Café Theme.mp3', { video: false });
  p.clip('Title Card.png', 'Stills/Title Card.png', { body: '<Infinite>true</Infinite>' });
  p.clip('rain_[0001-0003].png', 'Stills/Rain/rain_0001.png', { body: '<IsImageSequence>true</IsImageSequence>' });
  p.clip('Paper Texture.jpg', 'Stills/Paper Texture.jpg', { body: '<Infinite>true</Infinite>' });
  p.clip('Logo Layers.psd', 'Stills/Logo Layers.psd', { title: "Keeper's logo", body: '<Infinite>true</Infinite>' });
  p.clip('Old Ferry.mov', 'Z:\\Archive 2019\\Old Ferry.mov', { body: '<OfflineReason>1</OfflineReason>' });
  p.clip('Opening Title', 'After Effects/Harbour Titles.aep', { title: 'Opening Title/Harbour Titles.aep' });
  p.clip('Map Move', 'After Effects/Harbour Titles.aep', { key: 'map', title: 'Map Move/Harbour Titles.aep' });
  p.clip('Water Loop', 'After Effects/Loops.aep', { key: 'loop', body: '<CompName>Water Loop</CompName>' });
  p.clip('Adjustment Layer', null, { master: '<IsAdjustmentLayer>true</IsAdjustmentLayer>', outer: '<AdjustmentLayer>true</AdjustmentLayer>' });
  p.clip('Colour Matte', null);
  p.clip('Lower Third', 'Templates/Lower Third.mogrt', { key: 'lower third' });
  p.media('unassigned', 'Footage/Interview Cam B.mov', { title: 'Hidden source' });

  const text = { mTextParam: { mStyleSheet: { mFontName: { mParamValues: [[0, 'HarbourSans-Bold'], [6, 'MarketSerif-Regular'], [9, 'NotInstalled-Light']] } } },
    fontEditValue: 'HarbourSans-Bold', layers: [{ imagePath: path('Stills/Paper Texture.jpg') }] };
  const wide = Buffer.concat([Buffer.alloc(8), Buffer.from(JSON.stringify(text), 'utf16le')]).toString('base64');
  const styled = Buffer.concat([Buffer.alloc(8), Buffer.from([16, 0, 0, 0]), Buffer.from('HarbourSans-Bold\0\0\0\0'), Buffer.alloc(8)]).toString('base64');
  const title = p.effect('AE.ADBE Text', [`<Name>Source Text</Name><StartKeyframeValue Encoding="base64">${wide}</StartKeyframeValue>`,
    `<FormattedTextData Encoding="base64" BinaryHash="${uid('text')}">${styled}</FormattedTextData>`, `<FormattedTextData Encoding="base64" BinaryHash="${uid('text')}"/>`,
    `<Name>Broken</Name><StartKeyframeValue Encoding="base64">${base64('{not json')}</StartKeyframeValue>`]);
  const grade = p.effect('AE.ADBE Lumetri', [`<Name>Input LUT</Name><CurrentValue>${path('Grades/Input Log.cube')}</CurrentValue>`,
    `<Name>Creative Look</Name><StartKeyframeValue Encoding="base64">${base64('\0\0' + path('Grades/Dusk.cube') + '\0', 'utf16le')}</StartKeyframeValue>`]);
  const capsule = p.effect('AE.ADBE Capsule', [`<Name>Font</Name><StartKeyframeValue>${escape(JSON.stringify({ fontFamilyEditValue: 'Market Serif', fontStyleEditValue: 'Regular' }))}</StartKeyframeValue>`]);

  p.sequence('Interview Multicam', [{ items: [{ key: 'Interview Cam A.mov' }] }, { items: [{ key: 'Interview Cam B.mov' }] }],
    { properties: '<Source.Monitor.Multicam.Enabled>true</Source.Monitor.Multicam.Enabled>' });
  p.sequence('Merged Clip', [{ items: [{ key: 'Interview Cam A.mov' }] }, { type: 'audio', items: [{ key: 'Narration.wav' }] }],
    { properties: '<BE.Sequence.IsMergedClip>true</BE.Sequence.IsMergedClip>' });
  p.sequence('Titles Nest', [{ items: [{ key: 'Opening Title' }, { key: 'map' }] }, { items: [{ key: 'Adjustment Layer', extra: grade }] }]);
  p.sequence('Hidden Nest', [{ items: [{ key: 'Paper Texture.jpg' }] }], { panel: false });
  p.sequence('Harbour Lights - Master', [
    { items: [{ key: 'A001 Pier.mov', extra: grade }, { sequence: 'Titles Nest' }, { sequence: 'Interview Multicam', angle: 1 }, { sequence: 'Hidden Nest' }], transition: true },
    { items: [{ key: 'Gulls & Rope.mp4', disabled: true }, { key: 'Title Card.png', extra: title }, { key: 'lower third', extra: capsule }], locked: true },
    { muted: true, items: [{ key: 'Old Ferry.mov' }, { key: 'loop' }, { key: 'rain_[0001-0003].png' }] },
    { type: 'audio', items: [{ key: 'Narration.wav' }, { key: 'Merged Clip' }] },
    { type: 'audio', muteEffect: true, items: [{ key: 'Café Theme.mp3' }] },
    { type: 'data', items: [] },
  ]);
  p.sequence('Harbour Lights - 9x16', [{ items: [{ key: 'A001 Pier.mov' }] }]);
  p.bins([['01 Edits', ['Harbour Lights - Master', ['Nests', ['Titles Nest', 'Interview Multicam', 'Merged Clip']], 'Harbour Lights - 9x16']],
    ['02 Footage', ['A001 Pier.mov', ['B Roll', ['Gulls & Rope.mp4', 'Interview Cam A.mov']], 'Interview Cam B.mov', 'Old Ferry.mov']],
    ['03 Sound', ['Narration.wav', 'Café Theme.mp3']], ['04 Stills', ['Title Card.png', 'rain_[0001-0003].png', 'Paper Texture.jpg', 'Logo Layers.psd']],
    ['05 AE', ['Opening Title', 'map', 'loop']], ['Empty', []], 'Adjustment Layer', 'Colour Matte', 'lower third', 'missing item']);
  files['Harbour Lights.prproj'] = p.bytes(`<project.settings.lastknowngoodprojectpath>${path('Harbour Lights.prproj')}</project.settings.lastknowngoodprojectpath>
<project.settings.lastknownparentdirectorypathaboveprojectpath>${dirname(base.replaceAll('\\', '/')).replaceAll('/', '\\')}</project.settings.lastknownparentdirectorypathaboveprojectpath>
<VideoPreviewLocation1>SameAsProject</VideoPreviewLocation1><AudioPreviewLocation1>${path('Scratch')}</AudioPreviewLocation1>`);

  files['Templates/Lower Third.mogrt'] = storedZip([['definition.json', Buffer.from('{}')],
    ['project.aegraphic', storedZip([['Lower Third.aep', aep(26, [], { rest: [textLayer('MarketSerif-Regular')] })]])]]);
  files['After Effects/Harbour Titles.aep'] = aep(26, [
    folder('Footage', footage('A001 Pier.mov', alias(path('Footage/A001 Pier.mov'), { counts: [2, 2] })),
      folder('Deep', footage('rain_[0001-0003].png', alias(path('Stills/Rain'), { folder: true, counts: [2, 3], nul: 2 })))),
    footage('Logo Layers.psd', alias(path('Stills/Logo Layers.psd'), { counts: [2, 2] })),
    folder('Rain', footage('rain_[0001-0003].png', alias(path('Stills/Rain'), { folder: true, counts: [2, 3] }))),
    chunk('fitt', 'panel state'),
    footage('Loops.aep', alias(path('After Effects/Loops.aep'))),
    footage('', alias(path('Stills/Paper Texture.jpg'), { counts: null })),
    // A damaged link. Not in live runs: Node and Rust word the JSON error differently, so parity would always fail on it.
    ...(live ? [] : [footage('Broken', list('Pin ', list('Als2', chunk('alas', '{oops')), list('Als2', chunk('alas', '{"fullpath":""}'))))]),
    list('Item', chunk('Utf8', 'Render'), list('Pin ', list('LRdr', chunk('Rout', 'ignored output')))),
  ], { rest: [textLayer('HarbourSans-Bold', 'Harbour Sans'), list('Layr', chunk('expr', '$.evalFile("D:/scripts/wiggle.jsx")')), list('LRdr', chunk('Rout', 'render queue'))], xmp: true });
  files['After Effects/Loops.aep'] = aep(25, [footage('Water Loop.mov', alias(path('Loops/Water Loop.mov'), { counts: [2, 2] }))]);
  return files;
}

// Everything is present, so a collection of this one must finish as complete.
function paperBoats(base) {
  const p = new Premiere(base, { version: 45 });
  const files = Object.fromEntries(['Card/A001_C001_001.R3D', 'Card/A001_C001_002.R3D', 'Card/A001_C001.RMD', 'Black/Boat.braw', 'Black/Boat.sidecar',
    'XDROOT/Clip/C0001.MXF', 'XDROOT/Metadata/C0001M01.XML', 'Take 1/boat.mov', 'Take 2/boat.mov', 'Music.aiff', 'Paper.tiff']
    .map((name) => [name, 'fixture ' + name]));
  p.add('<VideoStream ObjectID="9"/>');
  p.clip('Red', 'Card/A001_C001_001.R3D');
  p.clip('Boat.braw', 'Black/Boat.braw');
  p.clip('C0001', 'XDROOT/Clip/C0001.MXF');
  p.clip('boat.mov', 'Take 1/boat.mov', { key: 'boat 1' });
  p.clip('boat.mov', 'Take 2/boat.mov', { key: 'boat 2' });
  p.clip('Music.aiff', 'Music.aiff', { video: false });
  p.clip('Paper.tiff', 'Paper.tiff');
  p.clip('Fold', 'Fold.aep', { key: 'fold' });
  p.sequence('Paper Boats', [{ items: ['Red', 'Boat.braw', 'C0001', 'boat 1', 'fold'].map((key) => ({ key })) }, { type: 'audio', items: [{ key: 'Music.aiff' }] }]);
  p.bins(['Paper Boats', 'Red', 'Boat.braw', 'C0001', ['Takes', ['boat 1', 'boat 2']], ['Sound', ['Music.aiff']], 'Paper.tiff', 'fold']);
  files['Paper Boats.prproj'] = p.bytes();
  files['Fold.aep'] = aep(24, [footage('boat.mov', alias(base + '\\Take 2\\boat.mov', { counts: [1, 2] })), footage('Paper.tiff', alias(base + '\\Paper.tiff'))]);
  return files;
}

function nightMarket(base) {
  const p = new Premiere(base, { version: 43 });
  p.add('<VideoStream ObjectID="9"/>');
  p.clip('Stall.mov', 'Stall.mov');
  p.clip('Stall.mov', 'Stall.mov', { key: 'again' });
  p.clip('Lantern.mov', 'Z:\\Archive 2019\\Lantern.mov');
  p.sequence('Night Market', [{ items: [{ key: 'Stall.mov' }, { key: 'again' }] }]);
  p.bins([['Day 1', ['Stall.mov']], ['Day 2', ['again', 'Lantern.mov']], 'Night Market']);
  const empty = new Premiere(base, { version: 43 });
  empty.bins([]);
  return { 'Stall.mov': 'fixture Stall.mov', 'Night Market.prproj': p.bytes(), 'Empty.prproj': empty.bytes(),
    'Mac.aep': aep(26, [footage('Stall.mov', alias('/Volumes/Market/Stall.mov', { platform: 'Mac', counts: [1, 1] }))]) };
}

const projects = { 'harbour-lights': harbourLights, 'paper-boats': paperBoats, 'night-market': nightMarket };

export async function writeFixtures(dir, { live = false } = {}) {
  const written = [];
  for (const [name, build] of Object.entries(projects)) {
    const files = build(live ? join(dir, name).replaceAll('/', '\\') : 'D:\\Sample Projects\\' + name, live);
    for (const [file, bytes] of Object.entries(files)) {
      const path = join(dir, name, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
      written.push(path);
    }
  }
  // Read as the Windows font folder when goldens are captured, so results do not depend on this computer's fonts.
  await mkdir(join(dir, 'windows', 'Fonts'), { recursive: true });
  const adobe = join(dir, 'windows', 'Roaming', 'Adobe', 'CoreSync', 'plugins', 'livetype');
  await mkdir(join(adobe, 'r'), { recursive: true });
  await writeFile(join(adobe, 'r', '1001'), font('Market Serif', 'Regular'));
  for (const style of ['Bold', 'Regular']) await writeFile(join(dir, 'windows', 'Fonts', `HarbourSans-${style}.otf`), font('Harbour Sans', style));
  return written;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const dir = fileURLToPath(new URL('../fixtures/', import.meta.url));
  console.log('Wrote ' + (await writeFixtures(dir)).length + ' files to ' + dir);
}
