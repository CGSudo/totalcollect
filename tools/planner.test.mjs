import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planCollect } from '../src/core/planner.js';
import { leftOutLinks } from '../src/core/relink.js';
import { pointerHtml } from '../src/core/pointer.js';

const clip = (mediaPath, binPath, extras = {}) => ({ id: mediaPath, binPath, kind: 'footage',
  mediaPath, file: { path: mediaPath, exists: true, size: 7 }, ...extras });
const inventory = (items, afterEffects = []) => ({
  input: 'C:/edit/project.prproj', premiere: { items }, afterEffects,
});
const footage = (fullpath, aeFolderPath, extras = {}) => ({ fullpath, aeFolderPath, ...extras });

test('Windows NFC dedupe keeps first bin and one portable pointer per other bin', () => {
  const plan = planCollect(inventory([
    clip('D:/Assets/Café.mov', ['A', 'Nested'], { id: 1 }),
    clip('d:\\assets\\extra\\..\\Cafe\u0301.mov', ['B'], { id: 2 }),
    clip('D:/Assets/Café.mov', ['B'], { id: 3 }),
  ]));
  assert.equal(plan.copies.length, 1);
  assert.equal(plan.copies[0].src, 'D:/Assets/Café.mov');
  assert.equal(plan.copies[0].refs.length, 3);
  assert.deepEqual(plan.pointers, [{ at: 'B/Café.mov (in A - Nested).html',
    target: '../A/Nested/Café.mov', binPath: ['A', 'Nested'] }]);
  assert.deepEqual(plan.relinkMap.premiere.map(({ newPath }) => newPath), Array(3).fill('A/Nested/Café.mov'));
});

test('AE footage mirrors panel folders and relinks shared Premiere media to its first copy', () => {
  const aep = 'D:/Projects/comp.aep';
  const shared = 'D:/Assets/a.mov';
  const plan = planCollect(inventory([clip(aep, ['Comps']), clip(shared, ['Source'])], [
    { path: aep, footage: [footage('D:/Assets/b.mov', ['Layers', 'Stills']), footage(shared, ['Layers'])] },
  ]));
  assert.deepEqual(plan.copies.map(({ dest }) => dest), ['Comps/comp.aep', 'Source/a.mov',
    'Comps/comp (Footage)/Layers/Stills/b.mov']);
  assert.deepEqual(plan.relinkMap.ae, [
    { aepDest: 'Comps/comp.aep', oldPath: 'D:/Assets/b.mov', newPath: 'Comps/comp (Footage)/Layers/Stills/b.mov' },
    { aepDest: 'Comps/comp.aep', oldPath: shared, newPath: 'Source/a.mov' },
  ]);
});

test('sequence targets collect whole folders and retain the Premiere frame path for relinking', () => {
  const aep = 'D:/comp.aep';
  const plan = planCollect(inventory([clip(aep, []), clip('D:/plates/001.png', ['PR'], { kind: 'image-sequence' })], [
    { path: aep, footage: [footage('D:/frames', ['AE'], { isFolderTarget: true })] },
  ]));
  assert.deepEqual(plan.copies.filter(({ isFolder }) => isFolder).map(({ src, dest }) => [src, dest]),
    [['D:/plates', 'PR/plates'], ['D:/frames', 'comp (Footage)/AE/frames']]);
  assert.deepEqual(plan.relinkMap.premiere[1], {
    itemId: 'D:/plates/001.png', oldPath: 'D:/plates/001.png', newPath: 'PR/plates/001.png',
  });
});

test('destination sanitization, stable collision suffixes and long-path warnings', () => {
  const plan = planCollect(inventory([
    clip('D:/one/CON.mov', ['Bad<>:"/\\|?*... ']),
    clip('D:/two/con.mov', ['Bad<>:"/\\|?*... ']),
    clip('D:/three/CON.mov', ['Bad<>:"/\\|?*... ']),
    clip('D:/ok.mov', ['x'.repeat(230)]),
  ]), { destDir: 'C:/output' });
  assert.deepEqual(plan.copies.slice(0, 3).map(({ dest }) => dest),
    ['Bad_________/_CON.mov', 'Bad_________/_con (2).mov', 'Bad_________/_CON (3).mov']);
  assert.equal(plan.copies[0].src, 'D:/one/CON.mov');
  assert.equal(plan.warnings.filter((warning) => warning.startsWith('collision renamed')).length, 2);
  assert.equal(plan.warnings.filter((warning) => warning.startsWith('dest path > 240 chars')).length, 1);
});

test('flat and disk layouts preserve deterministic first placement', () => {
  const data = inventory([clip('D:/media/one/a.mov', ['Bin']), clip('D:/media/two/b.mov', ['Next'])]);
  const layout = (structure) => planCollect(data, { structure }).copies.map(({ dest }) => dest);
  assert.deepEqual(layout('flat'), ['a.mov', 'b.mov']);
  assert.deepEqual(layout('disk'), ['one/a.mov', 'two/b.mov']);
  data.premiere.items.push(clip('E:/media/three/c.mov', ['Bin']));
  assert.deepEqual(layout('disk'), ['D/media/one/a.mov', 'D/media/two/b.mov', 'E/media/three/c.mov']);
});

test('outside-only uses the project parent and a path segment boundary', () => {
  const plan = planCollect(inventory([clip('c:\\EDIT\\inner\\a.mov', []), clip('C:/editor/b.mov', [])]),
    { outsideProjectOnly: true });
  assert.deepEqual(plan.copies.map(({ dest }) => dest), ['b.mov']);
});

test('legacy usage remains readable and missing timeline graphs warn', () => {
  const data = inventory([clip('D:/a.mov', [], { id: 1 }), clip('D:/b.mov', [], { id: 2 })]);
  const options = { usedOnly: true, sequences: ['Cut'] };
  const fallback = planCollect(data, options);
  assert.deepEqual(fallback.warnings, ['Premiere timeline graph unavailable. Media selection was kept unfiltered.']);
  assert.equal(fallback.copies.length, 2);
  data.premiere.sequenceUsage = { Cut: [2], Assembly: [1, 2] };
  assert.deepEqual(planCollect(data, options).copies.map(({ dest }) => dest), ['b.mov']);
});

test('selected sequences traverse nests and independently skip muted tracks and disabled clips', () => {
  const data = inventory(['shared', 'muted', 'disabled', 'other'].map((id) => clip(`D:/${id}.mov`, [], { id })));
  data.premiere.items.push({ id: 'nested', sequenceId: 'nest' });
  data.premiere.sequences = [
    { id: 'cut', name: 'Cut', main: true, uses: [{ itemId: 'nested' }] },
    { id: 'nest', name: 'Nest', main: false, uses: [{ itemId: 'shared', locked: true },
      { itemId: 'muted', muted: true }, { itemId: 'disabled', disabled: true }, { itemId: 'nested' }] },
    { id: 'another', name: 'Another', main: true, uses: [{ itemId: 'other' }] },
  ];
  const copies = (options) => planCollect(data, options).copies.map(({ dest }) => dest);
  assert.deepEqual(copies({ usedOnly: true }), ['shared.mov', 'muted.mov', 'disabled.mov', 'other.mov']);
  assert.deepEqual(copies({ sequences: ['cut'], skipMuted: true }), ['shared.mov', 'disabled.mov']);
  assert.deepEqual(copies({ sequences: ['Cut'], skipDisabled: true }), ['shared.mov', 'muted.mov']);
  assert.deepEqual(copies({ sequences: ['nested'], skipMuted: true, skipDisabled: true }), ['shared.mov']);
  assert.deepEqual(copies({ sequences: ['absent'] }), []);
  assert.match(planCollect(data, { sequences: ['absent'] }).warnings[0], /Unknown sequence/);
});

test('used multicam angles preserve audio, union angle choices and fall back for unknown angles', () => {
  const data = inventory(['wide', 'close', 'lav'].map((id) => clip(`D:/${id}.mov`, [], { id })));
  const choice = { itemId: 'multicam', sequenceId: 'source', trackType: 'video', angle: 1 };
  data.premiere.sequences = [
    { id: 'cut', name: 'Cut', main: true, uses: [choice, { ...choice, angle: undefined, trackType: 'audio' }] },
    { id: 'source', name: 'Cameras', main: false, multicam: true, uses: [
      { itemId: 'wide', trackType: 'video', trackIndex: 0 },
      { itemId: 'close', trackType: 'video', trackIndex: 1 },
      { itemId: 'lav', trackType: 'audio', trackIndex: 0 },
    ] },
  ];
  const plan = (enabled) => planCollect(data, { usedOnly: true, usedAnglesOnly: enabled });
  const destinations = (enabled) => plan(enabled).copies.map(({ dest }) => dest);
  assert.deepEqual(destinations(false), ['wide.mov', 'close.mov', 'lav.mov']);
  assert.deepEqual(destinations(true), ['close.mov', 'lav.mov']);
  const other = { ...choice, angle: 0 };
  data.premiere.sequences[0].uses.push(other);
  assert.deepEqual(destinations(true), ['wide.mov', 'close.mov', 'lav.mov']);
  other.angle = 99;
  assert.deepEqual(destinations(true), ['wide.mov', 'close.mov', 'lav.mov']);
  assert.match(plan(true).warnings[0], /Multicam angle unresolved/);
});

test('type layout, AE subtree and re-bin use the same categories', () => {
  const data = inventory([
    { id: 'main', kind: 'sequence-main' }, { id: 'nested', kind: 'sequence-nested' },
    clip('D:/shot.mov', ['Source'], { id: 'shot', kind: 'video' }),
    clip('D:/voice.wav', [], { id: 'voice', kind: 'audio' }),
    clip('D:/photo.png', [], { id: 'photo', kind: 'still' }),
    { id: 'adjust', kind: 'adjustment-layer' }, { id: 'graphic', kind: 'graphics' }, { id: 'template', kind: 'mogrt' },
    clip('D:/comp.aep', ['FX'], { id: 'ae', kind: 'ae-comp' }), { id: 'other', kind: 'other' },
    { id: 'lut', kind: 'other', mediaPath: 'D:/grade.cube' },
  ], [{ path: 'D:/comp.aep', footage: [footage('D:/bg.png', ['Assets'])] }]);
  const plan = planCollect(data, { structure: 'type' });
  assert.deepEqual(plan.rebinPlan.map(({ targetBinPath }) => targetBinPath.join('/')), ['Main Sequences', 'Nested Sequences',
    'Video/MOV', 'Music/WAV', 'Images/PNG', 'Adjustment Layers', 'Graphics', 'Graphics', 'After Effects', 'Others', 'Others']);
  assert.deepEqual(plan.copies.map(({ dest }) => dest), ['Video/MOV/shot.mov', 'Music/WAV/voice.wav', 'Images/PNG/photo.png',
    'After Effects/comp.aep', 'After Effects/comp (Footage)/Assets/bg.png']);
  data.premiere.sequenceUsage = { Cut: ['shot'] };
  const used = planCollect(data, { structure: 'type', usedOnly: true });
  assert.deepEqual(used.copies.map(({ dest }) => dest), ['Video/MOV/shot.mov']);
  assert.deepEqual(used.rebinPlan, plan.rebinPlan);
  assert.deepEqual(planCollect(data).rebinPlan, []);
  assert.equal(planCollect(data).copies[0].dest, 'Source/shot.mov');
});

test('choosing sequences collects only their media and names them the main sequences', () => {
  const uses = (itemId) => [{ itemId, trackType: 'video', trackIndex: 0 }];
  const data = inventory([
    { id: 'wide', kind: 'sequence-main', sequenceId: 'w' }, { id: 'tall', kind: 'sequence-main', sequenceId: 't' },
    clip('D:/a.MP4', [], { id: 'a', kind: 'video' }), clip('D:/b.jpeg', [], { id: 'b', kind: 'still' }), clip('D:/unused.psd', [], { id: 'c', kind: 'still' }),
  ]);
  data.premiere.sequences = [{ id: 'w', name: 'Wide', main: true, uses: uses('a') }, { id: 't', name: 'Tall', main: true, uses: uses('b') }];
  const run = (sequences) => planCollect(data, { structure: 'type', sequences });
  assert.deepEqual(run([]).copies.map(({ dest }) => dest), ['Video/MP4/a.MP4', 'Images/JPG/b.jpeg', 'Images/PSD/unused.psd']);
  assert.equal(run([]).chosenSequences, undefined);
  const both = run(['w', 't']);
  assert.deepEqual(both.copies.map(({ dest }) => dest), ['Video/MP4/a.MP4', 'Images/JPG/b.jpeg']);
  const one = run(['Tall']);
  assert.deepEqual(one.copies.map(({ dest }) => dest), ['Images/JPG/b.jpeg']);
  assert.deepEqual(one.chosenSequences, ['t']);
  assert.deepEqual(one.rebinPlan.slice(0, 2).map(({ targetBinPath }) => targetBinPath), [['Other Sequences'], ['Main Sequences']]);
});

test('each extra copy group is optional, and sidecars follow selected media', () => {
  const data = inventory([clip('D:/source/cam.r3d', ['Camera'], { id: 'cam' })]);
  data.premiere.sequences = [{ id: 'cut', name: 'Cut', main: true, uses: [{ itemId: 'cam', trackItemId: 'use' }] }];
  data.extras = {
    fonts: [{ path: 'D:/fonts/type.otf', status: 'local', trackItemId: 'use' },
      { family: 'Cloud', status: 'Activate via Adobe Fonts, not copyable' }],
    mogrt: [{ path: 'D:/title.mogrt' }, { path: 'D:/unused.mogrt', trackItemId: 'unused' }],
    luts: [{ path: 'D:/grade.cube' }], graphicsMedia: [{ path: 'D:/logo.png' }],
    sidecars: [{ path: 'D:/source/cam.rmd', mediaPath: 'D:/source/cam.r3d' },
      { path: 'D:/source/uncollected.rmd', mediaPath: 'D:/source/uncollected.r3d' }],
    previews: [{ path: 'D:/preview.cfa' }],
  };
  const plan = planCollect(data, { usedOnly: true });
  assert.deepEqual(plan.copyGroups, { fonts: ['Fonts/type.otf'], luts: ['LUTs/grade.cube'],
    mogrt: ['Graphics/title.mogrt'], sidecars: ['Camera/cam.rmd'], previews: [] });
  assert.match(plan.warnings[0], /Activate via Adobe Fonts/);
  const optional = planCollect(data, { fonts: false, luts: false, mogrt: false, sidecars: false, previews: true });
  assert.deepEqual(optional.copyGroups, { fonts: [], luts: [], mogrt: [], sidecars: [], previews: ['Previews/preview.cfa'] });
  assert.deepEqual(optional.copies.map(({ dest }) => dest), ['Camera/cam.r3d', 'Graphics/logo.png', 'Previews/preview.cfa']);
});

test('missing and offline media warn, along with unsupported project hints', () => {
  const data = inventory([clip('D:/missing.mov', [], { file: { exists: false } }),
    clip('D:/offline.mov', [], { isOffline: true })]);
  data.premiere.isProduction = true;
  data.premiere.isTeamProject = true;
  const plan = planCollect(data);
  // A stale Premiere offline flag is no warning when the file is on disk and gets collected.
  assert.deepEqual(plan.copies.map(({ src }) => src), ['D:/offline.mov']);
  assert.deepEqual(plan.warnings, ['Productions project hint', 'Team Project hint',
    'missing: D:/missing.mov']);
});

test('a missing file that no sequence shows or plays is not needed, a used one still is', () => {
  const data = inventory([
    clip('D:/used.mov', [], { id: 'used', file: { exists: false } }),
    clip('D:/muted.wav', [], { id: 'muted', file: { exists: false } }),
    clip('D:/unused.mov', [], { id: 'unused', file: { exists: false } }),
    clip('D:/here.mov', [], { id: 'here' })]);
  data.premiere.sequences = [{ id: 'cut', name: 'Cut', main: true, uses: [
    { itemId: 'used', trackItemId: 1, trackType: 'video', trackIndex: 0 },
    { itemId: 'muted', trackItemId: 2, trackType: 'audio', trackIndex: 0, muted: true }] }];
  const plan = planCollect(data);
  assert.deepEqual(plan.warnings, ['missing: D:/used.mov', 'not needed: D:/muted.wav', 'not needed: D:/unused.mov']);
  assert.deepEqual(plan.relinkMap.premiere.map(({ itemId, spare }) => [itemId, spare]),
    [['used', undefined], ['muted', true], ['unused', true], ['here', undefined]]);
  assert.deepEqual(leftOutLinks(data, {}, plan).map(([, path]) => path), ['D:/muted.wav', 'D:/unused.mov']);
  assert.equal(plan.keep, undefined);
  const clean = planCollect(data, { clean: true });
  assert.deepEqual(clean.copies, []);
  assert.deepEqual(clean.keep, ['used', 'muted']);
});

test('pointer HTML escapes text and encodes relative URL segments', () => {
  const html = pointerHtml('../A & B/#100%.mov', { binPath: ['A & B', '<scene>'] });
  assert.match(html, /This file lives in A &amp; B - &lt;scene&gt;/);
  assert.match(html, /href="\.\/\.\.\/A%20%26%20B\/%23100%25\.mov"/);
});
