import { parseAep, rewriteAep } from './aep.js';
import { pathKey, planCollect } from './planner.js';
import { cleanPrproj, mediaPathKey, rewritePrproj } from './prproj.js';

export const collectedBase = (base, inPlace) => base + (inPlace ? ' (TotalCollect)' : '');

// Links left at their originals, as [key, original path]: by an option, or spare (missing, and never seen or heard).
// Any other outside link is a failure.
export function leftOutLinks(inventory, options, plan) {
  const { usedOnly, clean, sequences, skipMuted, skipDisabled, usedAnglesOnly, outsideProjectOnly, proxyMode = 'both' } = options;
  const spares = plan.relinkMap.premiere.filter(({ spare }) => spare)
    .map(({ oldPath }) => [mediaPathKey(oldPath, inventory.input), oldPath, true]);
  if (!usedOnly && !clean && !sequences?.length && !skipMuted && !skipDisabled && !usedAnglesOnly && !outsideProjectOnly
    && proxyMode === 'both') return spares;
  const links = ({ copies, relinkMap }) => {
    const sources = new Map(copies.map(({ src, dest }) => [dest, src]));
    return new Map([...copies.map(({ src }) => [pathKey(src), src]),
      ...[...relinkMap.premiere, ...relinkMap.ae].map(({ oldPath, newPath, aepDest }) =>
        [mediaPathKey(oldPath, sources.get(aepDest) ?? inventory.input), sources.get(newPath) ?? oldPath])]);
  };
  const all = links(planCollect(inventory, { ...options, usedOnly: false, clean: false, sequences: undefined, skipMuted: false,
    skipDisabled: false, usedAnglesOnly: false, outsideProjectOnly: false, proxyMode: 'both' }));
  for (const key of links(plan).keys()) all.delete(key);
  return [...all, ...spares];
}

// AE names an imported sequence "shot_[0001-0100].exr"; frames missing at the source render as gaps.
function missingFrames(name, members) {
  const range = /^(.*)\[(\d+)-(\d+)\](.*)$/.exec(name ?? '');
  if (!range) return [];
  const [, head, first, last, tail] = range;
  const present = new Set(members.map((path) => path.split('/').at(-1).toLowerCase()));
  const missing = [];
  for (let frame = Number(first); frame <= Number(last); frame++) {
    const file = head + String(frame).padStart(first.length, '0') + tail;
    if (!present.has(file.toLowerCase())) missing.push(file);
  }
  // A renamed item or an unusual pattern matches nothing. Only a partly matched range shows real gaps.
  return missing.length > Number(last) - Number(first) ? [] : missing;
}

export async function rewriteCollection({ source, xml, projectFile, plan, prepared, copy, io, gzip, gunzip, leftOut = [],
  beforeProjectWrite, ownsProject = async () => false, rewriteAfterEffects = true, rebinByType = false, progress = () => {} }) {
  const start = Date.now();
  const timings = {};
  const failures = new Map();
  const warnings = [];
  const recorded = new Set(copy.results.filter(({ status }) => status !== 'failed').map(({ dest }) => dest));
  const target = io.output(projectFile);
  const targets = new Map();
  const files = new Map();
  const recordFailure = (path, error) => failures.set(path, { path, error });

  for (const entry of plan.copies) {
    if (!recorded.has(entry.dest)) continue;
    files.set(entry.dest, entry);
    const sequence = prepared.get(entry.dest);
    for (const member of sequence?.files ?? []) files.set(member.dest, member);
    for (const folder of sequence?.directories ?? []) files.set(folder, { isFolder: true });
  }

  async function link(entry, owner, links, format = (path) => path) {
    const { oldPath, newPath, unavailable, spare } = entry;
    if (spare) return;
    const path = io.output(newPath);
    if (unavailable) {
      recordFailure(oldPath, 'Source ' + unavailable + '. Expected collected path: ' + path);
      if (await io.statIfPresent(path)) return;
    } else if (!files.has(newPath)) {
      // Copy failures are reported at the copy target. A missing sequence member has no copy entry.
      if (!plan.copies.some(({ dest }) => dest === newPath || newPath.startsWith(dest + '/')) ||
          [...recorded].some((dest) => newPath.startsWith(dest + '/'))) {
        recordFailure(oldPath, 'No collected target for ' + path);
      }
      return;
    } else {
      targets.set(path, Boolean(files.get(newPath).isFolder));
    }
    const formatted = format(path);
    links.set(mediaPathKey(oldPath, owner), formatted);
    return formatted;
  }

  const aeMaps = new Map();
  for (const entry of plan.relinkMap.ae) {
    if (!aeMaps.has(entry.aepDest)) aeMaps.set(entry.aepDest, []);
    aeMaps.get(entry.aepDest).push(entry);
  }
  const projects = rewriteAfterEffects
    ? plan.copies.filter(({ dest, isFolder }) => !isFolder && /\.aep$/i.test(dest) && recorded.has(dest)) : [];
  let rewritten = 0;
  progress({ phase: 'aep-rewrite', done: 0, total: projects.length, message: 'Relinking After Effects footage' });
  for (const [index, { src, dest }] of projects.entries()) {
    const path = io.output(dest);
    try {
      io.protect(path);
      await io.regular(path);
      const links = new Map();
      const format = (targetPath) => /^[a-z]:|^[\\/]{2}/i.test(path) ? targetPath.replaceAll('/', '\\') : targetPath;
      for (const entry of aeMaps.get(dest) ?? []) {
        const resolved = await link(entry, src, links, format);
        if (resolved) links.set(mediaPathKey(resolved, path), resolved);
      }
      const original = await io.readBytes(path);
      const result = rewriteAep(original, (oldPath) => links.get(mediaPathKey(oldPath, src)), path);
      warnings.push(...result.warnings.map((warning) => path + ' — ' + warning));
      if (result.bytes !== original) {
        const actual = new Set(parseAep(result.bytes).footage.map(({ fullpath }) => fullpath));
        if ([...result.linked].some((linked) => !actual.has(linked))) throw new Error('Rewritten AEP paths did not round-trip');
        await io.atomicWrite(path, (partial) => io.writeBytes(partial, result.bytes));
      }
      await copy.relinked?.(dest, path);
      if (copy.manifest.has(dest)) copy.manifest.set(dest, await io.digest(path));
      rewritten++;
    } catch (error) {
      recordFailure(path, error.message);
    }
    progress({ phase: 'aep-rewrite', done: index + 1, total: projects.length, message: 'Processed ' + dest, file: path });
  }
  timings.aepRewriteMs = Date.now() - start;

  const prStart = Date.now();
  progress({ phase: 'prproj-rewrite', done: 0, total: 1, message: 'Relinking Premiere project', file: target });
  for (const { sequence, sequenceName, oldPath, newPath } of plan.relinkMap.ae) {
    if (!sequence) continue;
    const folder = [...prepared].find(([dest]) => newPath === dest || newPath.startsWith(dest + '/'));
    const missing = folder ? missingFrames(sequenceName, folder[1].files.map(({ src }) => src.replaceAll('\\', '/'))) : [];
    if (missing.length) warnings.push('Sequence has ' + missing.length + ' missing frames at the source: ' + oldPath
      + ' (first: ' + missing[0] + ')');
  }
  const links = new Map(leftOut);
  for (const [dest, { src }] of files) {
    if (src) links.set(mediaPathKey(src, source), io.output(dest));
  }
  for (const entry of plan.relinkMap.premiere) await link(entry, source, links);
  if (rebinByType) progress({ phase: 'rebin', done: 0, total: 1, message: 'Organizing Premiere Project panel by type' });
  const project = rewritePrproj(plan.keep ? cleanPrproj(xml, plan.keep) : xml, { target, resolvePath: (path) => links.get(mediaPathKey(path, source)), rebinByType,
    chosenSequences: plan.chosenSequences });
  if (project.rebin) progress({ phase: 'rebin', done: 1, total: 1, message: 'Verified Premiere Project panel bins',
    rebin: project.rebin });
  const decoder = new TextDecoder();
  await beforeProjectWrite();
  io.protect(target);
  const current = await io.regular(target) && await io.readBytes(target);
  if (!current || decoder.decode(gunzip(current)) !== project.xml) {
    if (current && !await ownsProject(current)) throw new Error('Collected project destination is occupied: ' + target);
    const compressed = gzip(new TextEncoder().encode(project.xml));
    await io.atomicWrite(target, (partial) => io.writeBytes(partial, compressed), { newOnly: !current });
  }
  timings.prprojRewriteMs = Date.now() - prStart;
  progress({ phase: 'prproj-rewrite', done: 1, total: 1, message: 'Wrote collected Premiere project', file: target });

  if (decoder.decode(gunzip(await io.readBytes(target))) !== project.xml) {
    throw new Error('Collected Premiere project failed verification: ' + target);
  }
  for (const [path, folder] of targets) {
    const info = await io.statIfPresent(path);
    if (!(folder ? info?.isDirectory() : info?.isFile())) recordFailure(path, 'Collected target is missing or has the wrong type');
  }
  return { outputProject: target, relinked: [...project.linked].filter((path) => !leftOut.some(([, original]) => original === path)), warnings, failures: [...failures.values()], timings, rebin: project.rebin,
    afterEffects: projects.length ? { status: rewritten === projects.length ? 'rewritten' : 'incomplete', projects: rewritten } : undefined };
}
