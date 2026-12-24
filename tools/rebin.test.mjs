import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { cleanPrproj, parsePrproj, rewritePrproj } from '../src/core/prproj.js';

const rewrite = (xml, resolvePath = () => undefined, chosenSequences) =>
  rewritePrproj(xml, { target: '/archive/copy.prproj', resolvePath, rebinByType: true, chosenSequences });
const uid = (id) => `<Item ObjectURef="${id}"/>`;
const ref = (id) => `<Item ObjectRef="${id}"/>`;
const container = (...items) => `<ProjectItemContainer Version="1"><Items Version="1">${items.join('')}</Items></ProjectItemContainer>`;
const item = (tag, identity, name, body = '') =>
  `<${tag} ${identity}><ProjectItem Version="1"><Name>${name}</Name></ProjectItem>${body}</${tag}>`;
const media = (id, path) => `
  ${item('ClipProjectItem', `ObjectUID="${id}"`, 'Duplicate', `<MasterClip ObjectURef="${id}-master"/>`)}
  <MasterClip ObjectUID="${id}-master"><Clips><Clip ObjectURef="${id}-clip"/></Clips></MasterClip>
  <VideoClip ObjectUID="${id}-clip"><Clip><Source ObjectURef="${id}-source"/></Clip></VideoClip>
  <VideoMediaSource ObjectUID="${id}-source"><MediaSource><Media ObjectURef="${id}-media"/></MediaSource></VideoMediaSource>
  <Media ObjectUID="${id}-media"><FilePath>${path}</FilePath></Media>`;
const panels = ({ items }) => items.map(({ id, binPath }) => [id, binPath.join('/')]);
const ids = ({ items }) => items.map(({ id }) => id).sort();
const order = ['Main Sequences', 'Nested Sequences', 'Other Sequences', 'Video', 'Music', 'Images', 'Adjustment Layers', 'Graphics', 'After Effects', 'Others'];

test('XML rebin moves duplicate names by reference, removes nested bins and preserves synthetic items', () => {
  const xml = `<PremiereData Version="3">
    <Project ObjectRef="1"/><Project ObjectID="1"><RootProjectItem ObjectURef="root"/></Project>
    ${item('RootProjectItem', 'ObjectUID="root"', 'Root Bin', container(uid('old'), uid('sound'), uid('main')))}
    ${item('BinProjectItem', 'ObjectUID="old"', 'Video', container(uid('movie'), ref(10), ref(11)))}
    ${item('BinProjectItem', 'ObjectID="10"', 'Old Nested', '<ProjectItemContainer ObjectRef="12"/>')}
    ${container(uid('still'), uid('adjust'), uid('bars'), uid('title'), uid('dynamic'), uid('nested'), uid('multicam'))
      .replace('Version="1"', 'ObjectID="12" Version="1"')}
    ${item('BinProjectItem', 'ObjectID="11"', 'Empty Old Bin', '<ProjectItemContainer Version="1"/>')}
    ${item('ClipProjectItem', 'ObjectUID="adjust"', 'Adjustment Layer', '<MasterClip ObjectRef="13"/>')}
    <MasterClip ObjectID="13"><IsAdjustmentLayer>true</IsAdjustmentLayer></MasterClip>
    ${item('ClipProjectItem', 'ObjectUID="bars"', 'Bars and Tone')}
    ${item('ClipProjectItem', 'ObjectUID="title"', 'Title', '<MasterClip ObjectRef="14"/>')}
    <MasterClip ObjectID="14"><MogrtSourcePath>/media/title.mogrt</MogrtSourcePath></MasterClip>
    ${item('SequenceProjectItem', 'ObjectUID="main"', 'Main', '<Sequence ObjectURef="cut"/>')}
    ${item('SequenceProjectItem', 'ObjectUID="nested"', 'Nest', '<Sequence ObjectURef="nest"/>')}
    ${item('SequenceProjectItem', 'ObjectUID="multicam"', 'Multicam', '<Sequence ObjectURef="cams"/>')}
    <Sequence ObjectUID="cut"><TrackGroups><TrackGroup ObjectRef="15"/></TrackGroups></Sequence>
    <Sequence ObjectUID="nest"/>
    <Sequence ObjectUID="cams"><Node><Properties><Source.Monitor.Multicam.Enabled>true</Source.Monitor.Multicam.Enabled></Properties></Node></Sequence>
    <VideoTrackGroup ObjectID="15"><TrackGroup><Tracks><Track ObjectURef="track"/></Tracks></TrackGroup></VideoTrackGroup>
    <VideoClipTrack ObjectUID="track"><ClipTrack><ClipItems><TrackItems><TrackItem ObjectRef="16"/>
      <TrackItem ObjectRef="17"/></TrackItems></ClipItems></ClipTrack></VideoClipTrack>
    <VideoClipTrackItem ObjectID="16"><ClipTrackItem><SubClip ObjectRef="18"/></ClipTrackItem></VideoClipTrackItem>
    <VideoClipTrackItem ObjectID="17"><ClipTrackItem><SubClip ObjectRef="19"/></ClipTrackItem></VideoClipTrackItem>
    <SubClip ObjectID="18"><Clip ObjectRef="20"/></SubClip>
    <SubClip ObjectID="19"><Clip ObjectRef="21"/></SubClip>
    <VideoClip ObjectID="20"><Clip><Source ObjectRef="22"/></Clip></VideoClip>
    <VideoClip ObjectID="21"><Clip><Source ObjectRef="23"/></Clip></VideoClip>
    <VideoSequenceSource ObjectID="22"><SequenceSource><Sequence ObjectURef="nest"/></SequenceSource></VideoSequenceSource>
    <VideoSequenceSource ObjectID="23"><SequenceSource><Sequence ObjectURef="cams"/></SequenceSource></VideoSequenceSource>
    ${media('movie', '/media/shot.mov')}${media('still', '/media/photo.png')}
    ${media('sound', '/media/song.wav')}${media('dynamic', '/media/comp.aep')}
  </PremiereData>`;
  const before = parsePrproj(xml);
  const collected = rewrite(xml, (path) => path === '/media/shot.mov' ? '/archive/Video/shot.mov' : undefined);
  const after = parsePrproj(collected.xml);
  assert.deepEqual(ids(after), ids(before));
  assert.deepEqual(after.warnings, []);
  assert.deepEqual(panels(after), [
    ['main', 'Main Sequences'], ['nested', 'Nested Sequences'], ['multicam', 'Nested Sequences'], ['movie', 'Video/MOV'],
    ['sound', 'Music/WAV'], ['still', 'Images/PNG'], ['adjust', 'Adjustment Layers'], ['title', 'Graphics'],
    ['dynamic', 'After Effects'], ['bars', 'Others'],
  ]);
  assert.equal(after.items.find(({ id }) => id === 'movie').mediaPath, '/archive/Video/shot.mov');
  const used = order.filter((name) => name !== 'Other Sequences');
  assert.deepEqual(after.bins.children.map(({ name }) => name), used);
  assert.ok(allBins(after.bins).every(({ id }) => /^[a-f0-9-]{36}$/.test(id)));
  assert.doesNotMatch(collected.xml, /ObjectUID="old"|ObjectID="1[012]"|Old Nested|Empty Old Bin/);
  assert.match(collected.xml, /BinProjectItem ObjectUID="[^"]+" ClassID="dbfd6653-24da-480e-a35e-ba45e9504e4b" Version="1"/);
  assert.deepEqual(collected.rebin, { counts: Object.fromEntries(used.map((name) => [
    { Video: 'Video/MOV', Music: 'Music/WAV', Images: 'Images/PNG' }[name] ?? name, name === 'Nested Sequences' ? 2 : 1])), removedBins: 3 });
  const rerun = rewrite(collected.xml);
  assert.equal(rerun.xml, collected.xml);
  assert.deepEqual(rerun.rebin, { ...collected.rebin, removedBins: 0 });
  const chosen = rewrite(xml, undefined, ['nest']);
  assert.deepEqual(panels(parsePrproj(chosen.xml)).slice(0, 3),
    [['nested', 'Main Sequences'], ['multicam', 'Nested Sequences'], ['main', 'Other Sequences']]);
  assert.equal(rewrite(chosen.xml, undefined, ['nest']).xml, chosen.xml);
});

test('XML rebin preserves repeated numeric and unresolved references and omits empty target bins', () => {
  const xml = `<PremiereData>
    <RootProjectItem ObjectUID="root">${container(uid('bin'), ref(2), uid('unresolved'))}</RootProjectItem>
    ${item('BinProjectItem', 'ObjectUID="bin"', 'Old', container(ref(2)))}
    ${item('ClipProjectItem', 'ObjectID="2"', 'Color Matte')}
  </PremiereData>`;
  const collected = rewrite(xml);
  const after = parsePrproj(collected.xml);
  assert.deepEqual(panels(after), [['2', 'Others'], ['2', 'Others']]);
  assert.deepEqual(after.warnings, ['Unresolved project item unresolved']);
  assert.deepEqual(after.bins.children.map(({ name }) => name), ['Others']);
  assert.deepEqual(collected.rebin, { counts: { Others: 3 }, removedBins: 1 });
  assert.equal(rewrite(collected.xml).xml, collected.xml);
});

test('XML rebin stays stable when timeline graphics evidence applies to multiple panel aliases', () => {
  const xml = `<PremiereData>
    <RootProjectItem ObjectUID="root">${container(uid('alias'), uid('template'))}</RootProjectItem>
    ${item('ClipProjectItem', 'ObjectUID="alias"', 'Duplicate', '<MasterClip ObjectURef="template-master"/>')}
    ${media('template', '/media/template.mov')}
    <Sequence ObjectUID="cut"><TrackGroups><TrackGroup ObjectRef="1"/></TrackGroups></Sequence>
    <VideoTrackGroup ObjectID="1"><TrackGroup><Tracks><Track ObjectURef="track"/></Tracks></TrackGroup></VideoTrackGroup>
    <VideoClipTrack ObjectUID="track"><ClipTrack><ClipItems><TrackItems><TrackItem ObjectRef="2"/>
      </TrackItems></ClipItems></ClipTrack></VideoClipTrack>
    <VideoClipTrackItem ObjectID="2"><ClipTrackItem><SubClip ObjectRef="3"/></ClipTrackItem>
      <MogrtSourcePath>/media/template.mogrt</MogrtSourcePath></VideoClipTrackItem>
    <SubClip ObjectID="3"><MasterClip ObjectURef="template-master"/></SubClip>
  </PremiereData>`;
  const collected = rewrite(xml);
  assert.deepEqual(panels(parsePrproj(collected.xml)), [['alias', 'Graphics'], ['template', 'Graphics']]);
  assert.equal(rewrite(collected.xml).xml, collected.xml);
});

function allBins(node) { return node.children.flatMap((bin) => [bin, ...allBins(bin)]); }
for (const name of ['harbour-lights/Harbour Lights', 'paper-boats/Paper Boats', 'night-market/Night Market']) {
  const path = new URL(`../fixtures/${name}.prproj`, import.meta.url);
  test(`XML rebin round-trips all panel items in ${name}`, { skip: !existsSync(path) }, () => {
    const xml = gunzipSync(readFileSync(path)).toString();
    const before = parsePrproj(xml);
    const collected = rewrite(xml);
    const after = parsePrproj(collected.xml);
    assert.deepEqual(ids(after), ids(before));
    assert.equal(new Set(ids(after)).size, after.items.length);
    const original = allBins(before.bins);
    const roots = after.bins.children.map(({ name }) => name);
    assert.deepEqual(roots, order.filter((name) => roots.includes(name)));
    assert.ok(after.bins.children.every(({ name, children }) => ['Video', 'Images', 'Music'].includes(name) || !children.length));
    assert.ok(after.items.every(({ binPath }) => binPath.length <= 2 && roots.includes(binPath[0])));
    for (const { id, name } of original) {
      assert.ok(!collected.xml.includes(`ObjectUID="${id}"`));
      if (!order.includes(name)) assert.ok(!roots.includes(name));
    }
    assert.equal(collected.rebin.removedBins, original.length);
    assert.equal(rewrite(collected.xml).xml, collected.xml);
  });
}

test('cleaning removes unused items, emptied bins and their objects, and keeps shared data', () => {
  const xml = `<PremiereData Version="3">
    <Project ObjectRef="1"/><Project ObjectID="1"><RootProjectItem ObjectURef="root"/></Project>
    ${item('RootProjectItem', 'ObjectUID="root"', 'Root Bin', container(uid('junk'), uid('used'), uid('main'), uid('old')))}
    ${item('BinProjectItem', 'ObjectUID="junk"', 'Junk', container(uid('spare')))}
    ${media('spare', '/m/spare.mov').replace('</FilePath>', '</FilePath><Prefs BinaryHash="h1">QUJD</Prefs>')}
    ${media('used', '/m/used.mov').replace('</FilePath>', '</FilePath><Prefs BinaryHash="h1"/>')}
    ${item('SequenceProjectItem', 'ObjectUID="main"', 'Main', '<Sequence ObjectURef="cut"/>')}
    <Sequence ObjectUID="cut"><Name>Main</Name></Sequence>
    ${item('SequenceProjectItem', 'ObjectUID="old"', 'Old', '<Sequence ObjectURef="cut-old"/>')}
    <Sequence ObjectUID="cut-old"><Name>Old</Name></Sequence>
  </PremiereData>`;
  const cleaned = cleanPrproj(xml, ['used', 'main']);
  assert.deepEqual(ids(parsePrproj(cleaned)), ['main', 'used']);
  assert.doesNotMatch(cleaned, /spare|junk|cut-old/i);
  assert.match(cleaned, /<Prefs BinaryHash="h1">QUJD<\/Prefs>/);
  const known = new Set([...cleaned.matchAll(/Object(?:UID|ID)="([^"]+)"/g)].map(([, id]) => id));
  for (const [, id] of cleaned.matchAll(/ObjectU?Ref="([^"]+)"/g)) assert.ok(known.has(id), id);
  assert.equal(cleanPrproj(cleaned, ['used', 'main']), cleaned);
  assert.equal(cleanPrproj(xml, ['spare', 'used', 'main', 'old']), xml);
  assert.deepEqual(ids(parsePrproj(rewrite(cleaned).xml)), ['main', 'used']);
});
