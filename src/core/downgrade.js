import { parseAep, rewriteAep } from './aep.js';
import { pathKey } from './planner.js';
import { decodeRelativePath, mediaPathKey } from './prproj.js';

export const premiereVersions = { '24.x': 42, '25.x': 43, '26.x': 45, '27.x': 46 };

// AEP `head` stamps taken from files saved by each release (24.6.2, 25.5, 26.5, 27.0).
const aeStamps = { '24.x': '005f00060f032603', '25.x': '006000060f0a8604', '26.x': '0061000a0f128659', '27.x': '006200060f18064e' };

// Effects and transitions built into Premiere after 25.x, by match name. Sources: docs/decisions.md 2026-12-22.
const later = [
  ['27.0', /^(?:Impact_(?:Bevel_Alpha|Emboss|Posterize|Radial_Blur|Zoom_Blur)_FX|ADBE Color (?:And Contrast|Shift|Texture))$/],
  ['26.3', /^(?:AE_Impact_Shape_Dissolve|Impact_Magnifier_FX)$/],
  ['26.2', /^(?:Impact_(?:Channel_Blur|Gradient)_FX|ADBE_Noise_FX|AE_Custom_Impact_(?:Fall|Spinback_3D))$/],
  ['26.0', /^(?:AE_)?(?:Custom_)?Impact_/],
];

export function newerEffects(xml) {
  const found = new Map();
  for (const [, display, match] of xml.matchAll(/<DisplayName>([^<]*)<\/DisplayName>\s*(?:<\/Component>\s*)?<MatchName>([^<]*)</g)) {
    const since = later.find(([, names]) => names.test(match.replace(/^(?:AE|PR)\./, '')))?.[0];
    if (!since) continue;
    const effect = found.get(match) ?? { name: decodeRelativePath(display) || match, since, count: 0 };
    effect.count++;
    found.set(match, effect);
  }
  return [...found.values()].sort((a, b) => b.count - a.count);
}

// Effects the target release may not have. A 26.x target can still be too old for a 26.2 effect.
export const missingEffects = (effects, target) => effects.filter(({ since }) =>
  parseInt(since, 10) > parseInt(target, 10) || (parseInt(since, 10) === parseInt(target, 10) && !since.endsWith('.0')));

export const effectWarning = ({ name, since, count }) => name + ' (used ' + count + (count === 1 ? ' time' : ' times')
  + ') needs Premiere ' + since + ' or newer. It will be missing in older versions.';

export function projectFormatWarnings(xml) {
  // unverified: private Premiere XML signals vary by project and Premiere version.
  return [
    ['Lumetri colour mode', /Lumetri|ColorManagement|ColorSpace/i],
    ['Captions', /Caption(?:Track|Item|Stream|Segment)|ClosedCaption/i],
    ['MOGRT', /\.mogrt\b|MotionGraphicsTemplate|AEGraphic/i],
    ['AI effects', /Generative(?:Extend|AI)|AI(?:Effect|Mask|Enhance)|ObjectMask|EnhanceSpeech/i],
    ['Productions', /Production(?:ID|GUID|Path|Name)|\.prodset\b/i],
  ].filter(([, pattern]) => pattern.test(xml)).map(([feature]) => feature + ' detected. Check compatibility in the target version.');
}

export function downgradeProject(xml, target) {
  const version = premiereVersions[target];
  if (!Object.hasOwn(premiereVersions, target)) throw new Error('Unknown Premiere target version');
  let from;
  const rewritten = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<Project(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>/g, (tag) => {
    if (!tag.startsWith('<Project') || from !== undefined) return tag;
    return tag.replace(/\sVersion\s*=\s*(["'])(\d+)\1/, (attribute, quote, current) => {
      from = Number(current);
      return attribute.replace(quote + current + quote, quote + version + quote);
    });
  });
  if (from === undefined) throw new Error('Premiere Project Version attribute is missing');
  if (from < version) throw new Error('Selected target would increase the project schema version');
  return { xml: rewritten, from, version, warnings: [
    ...missingEffects(newerEffects(xml), target).map(effectWarning), ...projectFormatWarnings(xml)] };
}

export const olderAepName = (path, target) => path.replace(/\.aep$/i, ' (for After Effects ' + target + ')$&');

function aepHead(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (at) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 20 || id(0) !== 'RIFX') throw new Error('Not an After Effects project');
  for (let at = 12; at + 16 <= bytes.length;) {
    const size = view.getUint32(at + 4);
    if (id(at) === 'head' && size >= 8) return at + 8;
    at += 8 + size + (size & 1);
  }
  throw new Error('After Effects project has no version header');
}

// Major version bits: byte 4 holds the high part (bits 2-6), byte 5 the low three (bits 3-5).
export const aepMajor = (bytes) => {
  const at = aepHead(bytes);
  return ((bytes[at + 4] >> 2) & 31) * 8 + ((bytes[at + 5] >> 3) & 7);
};

// Older copies of the packaged After Effects projects, linked to each other's older copies.
// A project that already opens in the target release and links no newer project needs none.
export function olderAeps(projects, target) {
  if (!Object.hasOwn(aeStamps, target)) throw new Error('Unknown After Effects target version');
  const linked = (path) => (link) => {
    const key = mediaPathKey(link, path);
    return projects.find((project) => pathKey(project.path) === key)?.path;
  };
  const newer = new Set(projects.filter(({ bytes }) => aepMajor(bytes) > parseInt(target, 10)).map(({ path }) => path));
  for (let size = 0; size !== newer.size;) {
    size = newer.size;
    for (const { path, bytes } of projects) {
      if (!newer.has(path) && parseAep(bytes).footage.some(({ fullpath }) => newer.has(linked(path)(fullpath)))) newer.add(path);
    }
  }
  return projects.filter(({ path }) => newer.has(path)).map(({ path, bytes }) => {
    const output = Uint8Array.from(rewriteAep(bytes, (link) => {
      const project = linked(path)(link);
      return newer.has(project) ? olderAepName(link, target) : undefined;
    }, path).bytes);
    if (aepMajor(bytes) > parseInt(target, 10)) {
      const at = aepHead(output);
      const value = aeStamps[target].match(/../g).map((pair) => parseInt(pair, 16));
      // The operating system bits sit between the two version parts and stay as saved.
      value[4] = (value[4] & ~3) | (output[at + 4] & 3);
      value[5] = (value[5] & ~0xC0) | (output[at + 5] & 0xC0);
      output.set(value, at);
    }
    return { from: path, path: olderAepName(path, target), bytes: output };
  });
}

// Points the older Premiere copy at the older After Effects copies. Only the file name changes.
export function linkOlderAeps(xml, projectPath, target, olderPaths) {
  const keys = new Set([...olderPaths].map((path) => pathKey(path)));
  return xml.replace(/>([^<>]*[\\/][^<>]*\.aep)(\s*)</gi, (whole, text, space) => {
    const plain = decodeRelativePath(decodeRelativePath(text.trim())).replaceAll('&apos;', "'").replaceAll('&quot;', '"');
    return keys.has(mediaPathKey(plain, projectPath)) ? '>' + olderAepName(text, target) + space + '<' : whole;
  });
}
