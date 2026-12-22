import { inventoryReader } from '../../src/core/inventory.js';
import { inflateRaw, gunzip } from '../../src/core/gzip.js';
import { parentPath, planCollect, sanitizeName } from '../../src/core/planner.js';
import { collectedBase, leftOutLinks } from '../../src/core/relink.js';
import { sequenceContents } from '../../src/core/copy.js';
import { basename, join, paths } from './paths.js';

const numberedImage = /^(.*?)(\d+)(\.(?:avif|bmp|dpx|exr|gif|heic|jpe?g|png|psd|tga|tiff?|webp))$/i;

export function aeSequenceFrames(plan, prepared) {
  const frames = {};
  for (const { sequence, sequenceName, newPath, oldPath, aepDest } of plan.relinkMap.ae) {
    if (!sequence) continue;
    if (!prepared.has(newPath)) {
      frames[JSON.stringify([aepDest, oldPath])] = { first: newPath };
      continue;
    }
    const range = sequenceName?.match(/^(.*?)\[(\d+)\s*-\s*(\d+)\](\.[^.]+)$/);
    // unverified: folder aliases may appear as first-frame paths in AE's FileSource.
    const candidates = prepared.get(newPath).files.filter(({ src, dest }) =>
      dest.slice(newPath.length + 1).indexOf('/') < 0 && numberedImage.test(basename(src)));
    const groups = new Set();
    const matching = candidates.filter(({ src }) => {
      const [, prefix, number, ext] = basename(src).match(numberedImage);
      const selected = !range || (prefix === range[1] && ext.toLowerCase() === range[4].toLowerCase()
        && Number(number) >= Number(range[2]) && Number(number) <= Number(range[3]));
      if (selected) groups.add(JSON.stringify([prefix, number.length, ext.toLowerCase()]));
      return selected;
    });
    if (groups.size !== 1) continue;
    const first = matching.sort((a, b) => basename(a.src).localeCompare(basename(b.src), undefined, { numeric: true }))[0];
    frames[JSON.stringify([aepDest, oldPath])] = { first: first.dest, alias: join(oldPath, basename(first.src)) };
  }
  return frames;
}

export function scanner(disk, platform, home) {
  const fontLocations = platform === 'win32'
    ? { local: ['C:/Windows/Fonts', join(home, 'AppData/Local/Microsoft/Windows/Fonts')],
      adobe: join(home, 'AppData/Roaming/Adobe/CoreSync/plugins/livetype') }
    : { local: ['/System/Library/Fonts', '/Library/Fonts', join(home, 'Library/Fonts')],
      adobe: join(home, 'Library/Application Support/Adobe/CoreSync/plugins/livetype') };
  // unverified: CoreSync paths and per-user font installation layout depend on OS configuration.
  return inventoryReader({ fs: disk, paths, platform, fontLocations, inflateRaw, gunzip,
    withinWorkspace: (path) => paths.isAbsolute(path),
    projectFile: async (path) => {
      if (!(await disk.stat(path)).isFile()) throw new Error('Project path is not a regular file: ' + path);
      return path;
    },
  }).inventory;
}

export function buildPlan(inventory, destination, options, projectName) {
  const name = projectName ?? collectedBase(sanitizeName(basename(inventory.input).replace(/\.prproj$/i, '')), options.inPlace);
  if (options.inPlace) destination = parentPath(inventory.input);
  const projectFile = name + '.prproj';
  const downgradeFile = options.downgrade ? name + ' (for Premiere ' + options.targetVersion + ').prproj' : null;
  const planOptions = {
    ...options, destDir: destination, reservedNames: [projectFile, downgradeFile,
      'TotalCollect-report.html', 'TotalCollect-report.json'].filter(Boolean),
  };
  const plan = planCollect(inventory, planOptions);
  return { plan, projectFile, downgradeFile, leftOut: leftOutLinks(inventory, planOptions, plan) };
}

export async function prepareCopies(plan, disk, output) {
  const prepared = new Map();
  for (const copy of plan.copies) {
    if (!copy.isFolder) continue;
    const contents = await sequenceContents({ ...disk, join }, copy.src, copy.dest, plan.warnings);
    prepared.set(copy.dest, contents);
    copy.size = contents.files.reduce((sum, { size }) => sum + size, 0);
    for (const problem of contents.errors) plan.warnings.push('Sequence folder: ' + problem);
    for (const dest of [...contents.directories, ...contents.files.map(({ dest }) => dest)]) {
      if (output(dest).length > 240) plan.warnings.push('Destination path > 240 characters: ' + output(dest));
    }
  }
  plan.totals.bytes = plan.copies.reduce((sum, { size }) => sum + size, 0);
  plan.warnings = [...new Set(plan.warnings)];
  return prepared;
}

export function aeJob(plan, output, available, firstFrame, result) {
  const jobs = new Map();
  for (const { aepDest, oldPath, newPath, sequence } of plan.relinkMap.ae) {
    if (!available(aepDest) || !available(newPath)) continue;
    const frame = sequence ? firstFrame(newPath, aepDest, oldPath) : null;
    if (sequence && !frame) continue;
    const aep = output(aepDest);
    if (!jobs.has(aep)) jobs.set(aep, { aep, map: [] });
    const entry = { oldPath, newPath: output(newPath), ...(frame ? { sequence: true, firstFrame: output(frame.first) } : {}) };
    jobs.get(aep).map.push(entry);
    if (frame?.alias) jobs.get(aep).map.push({ ...entry, oldPath: frame.alias });
  }
  return { jobs: [...jobs.values()], result, quitWhenDone: false };
}
