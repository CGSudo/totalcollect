const windows = /^(?:[a-z]:[\\/]|[\\/]{2})/i;
const fold = (name) => name.normalize('NFC').toLowerCase();
const split = (path) => path.split(/[\\/]/).filter(Boolean);
const basename = (path) => path.split(windows.test(path) ? /[\\/]/ : '/').filter(Boolean).at(-1) ?? '';

export const stripExtendedPath = (path) => path
  .replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, '//')
  .replace(/^[\\/]{2}\?[\\/](?=[a-z]:[\\/])/i, '');

export function absolute(path, base = '/') {
  path = stripExtendedPath(path);
  base = stripExtendedPath(base);
  const portable = windows.test(path) || (windows.test(base) && !path.startsWith('/'))
    ? path.replaceAll('\\', '/') : path;
  const root = portable.match(/^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i)?.[0];
  const parsed = root
    ? { root: root.replace(/\/?$/, '/'), parts: [] }
    : absolute(base);
  for (const part of portable.slice(root?.length ?? 0).split('/')) {
    if (part === '..') parsed.parts.pop();
    else if (part && part !== '.') parsed.parts.push(part);
  }
  return parsed;
}

export const pathString = ({ root, parts }) => root + parts.join('/');
export const pathKey = (path, base) => {
  const key = pathString(absolute(path, base)).normalize('NFC');
  return windows.test(key) ? key.toLowerCase() : key;
};
export const parentPath = (path) => {
  const parsed = absolute(path);
  parsed.parts.pop();
  return pathString(parsed);
};
export const inside = (key, parent) => key === parent || key.startsWith(parent.replace(/\/$/, '') + '/');
const typeBins = {
  'sequence-main': 'Main Sequences', 'sequence-nested': 'Nested Sequences', 'sequence-other': 'Other Sequences',
  video: 'Video', footage: 'Video', audio: 'Music', still: 'Images', 'image-sequence': 'Images',
  'adjustment-layer': 'Adjustment Layers', graphics: 'Graphics', mogrt: 'Graphics', 'ae-comp': 'After Effects',
};
export const typeBinOrder = [...new Set(Object.values(typeBins)), 'Others'];

const formatBins = new Set(['Video', 'Images', 'Music']);
const formatNames = { JPEG: 'JPG', TIFF: 'TIF', AIFF: 'AIF' };

// Media bins split by file format. With a sequence choice, the chosen ones are the main sequences.
function typeBinPath(item, { main, chosen }, path = item.mediaPath) {
  if (/^(?:sequence-|multicam$|merged$)/.test(item.kind)) {
    if ((chosen ?? main).has(item.sequenceId)) return ['Main Sequences'];
    if (main.has(item.sequenceId)) return ['Other Sequences'];
    if (item.kind !== 'sequence-main') return ['Nested Sequences'];
  }
  const bin = Object.hasOwn(typeBins, item.kind) ? typeBins[item.kind] : 'Others';
  const format = formatBins.has(bin) && basename(path ?? '').match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase();
  return format ? [bin, formatNames[format] ?? format] : [bin];
}

const sequenceRoles = (sequences = [], chosen) => ({
  main: new Set(sequences.filter(({ main }) => main).map(({ id }) => id)), chosen: chosen && new Set(chosen) });

export function planTypeBins({ items = [], sequences }, chosen) {
  const roles = sequenceRoles(sequences, chosen);
  return items.map((item) => ({ itemId: item.id, targetBinPath: typeBinPath(item, roles) }));
}

const extraBins = { fonts: ['Fonts'], luts: ['LUTs'], mogrt: ['Graphics'], graphicsMedia: ['Graphics'], previews: ['Previews'] };

export function sanitizeName(name) {
  const clean = name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(clean) ? '_' + clean : clean || '_';
}

// Directory paths are shared, while copied folders and files own their names.
export function destinationNames(onRename = () => {}) {
  const slots = new Map();
  return function claim(folder, rawName, directory = false, file = !directory) {
    const name = sanitizeName(rawName);
    const extension = file && name.lastIndexOf('.') > 0 ? name.slice(name.lastIndexOf('.')) : '';
    const prefix = folder ? folder + '/' : '';
    let candidate = name;
    for (let index = 2; ; index++) {
      const key = fold(prefix + candidate);
      const current = slots.get(key);
      if (directory && current?.directory && current.name === rawName) return current.path;
      if (!current && (directory || !slots.has(key + '.partial'))) {
        const path = prefix + candidate;
        slots.set(key, { directory, name: rawName, path });
        if (!directory) slots.set(key + '.partial', {});
        if (candidate !== name) onRename(prefix + name, path);
        return path;
      }
      candidate = name.slice(0, name.length - extension.length) + ' (' + index + ')' + extension;
    }
  };
}

function relativeTarget(at, target) {
  const from = at.split('/').slice(0, -1);
  const to = target.split('/');
  let common = 0;
  while (common < from.length && from[common] === to[common]) common++;
  return [...from.slice(common).map(() => '..'), ...to.slice(common)].join('/');
}

export function planCollect(inventory, options = {}) {
  const { structure = 'bins', usedOnly, clean, sequences, skipMuted, skipDisabled, usedAnglesOnly,
    outsideProjectOnly, inPlace, proxyMode = 'both', nameAfterPanel = false, reservedNames = [] } = options;
  if (!['bins', 'flat', 'disk', 'type'].includes(structure)) throw new Error('Invalid collection structure: ' + structure);
  const { input, premiere, afterEffects = [], files = [] } = inventory;
  const projectDir = parentPath(input);
  const destDir = inPlace ? projectDir : options.destDir ?? '';
  const key = (path) => pathKey(path, projectDir);
  const projectKey = key(projectDir);
  const fileByPath = new Map(files.map((file) => [key(file.path), file]));
  const projects = new Map(afterEffects.map((project) => [key(project.path), project]));
  const projectsByStored = new Map(afterEffects.map((project) => [key(project.storedPath ?? project.path), project]));
  const warnings = new Set([...(inventory.warnings ?? []), ...(premiere?.warnings ?? [])]);
  const copies = [];
  const pointers = [];
  const relinkMap = { premiere: [], ae: [] };
  const copied = new Map();
  const claim = destinationNames((from, to) => warnings.add('collision renamed: ' + from + ' → ' + to));
  for (const reserved of ['.totalcollect', 'TotalCollect-plan.md', 'TotalCollect-plan.json',
    'TotalCollect-report.md', 'TotalCollect-manifest.sha256', 'READ ME - TotalCollect.txt', ...reservedNames]) claim('', reserved);
  const folderAt = (parts, base = '') => parts.reduce((folder, part) => claim(folder, part, true), base);
  const checkLength = (path) => {
    if (path.length + (destDir ? destDir.length + 1 : 0) > 240) warnings.add('dest path > 240 chars: ' + path);
  };
  if (inventory.production || inventory.isProduction || premiere?.production || premiere?.isProduction) {
    warnings.add('Productions project hint');
  }
  if (inventory.teamProject || inventory.isTeamProject || premiere?.teamProject || premiere?.isTeamProject) {
    warnings.add('Team Project hint');
  }

  const panelItems = premiere?.items ?? [];
  const items = [...panelItems, ...(premiere?.timelineItems ?? [])];
  const itemById = new Map(items.map((item) => [item.id, item]));
  let used;
  const usedTrackItems = new Set();
  const usedTracks = new Set();
  const usedSequences = new Set();
  let chosenSequences;
  const trackKey = ({ sequenceId, trackType, trackIndex }) => JSON.stringify([sequenceId, trackType, trackIndex]);
  let keep;
  let played;
  const graph = premiere?.sequences;
  const graphById = new Map(graph?.map((sequence) => [sequence.id, sequence]));
  const bySequenceId = new Map(panelItems.filter((item) => item.sequenceId !== undefined)
    .map((item) => [item.sequenceId, item.id]));
  function reach(roots, rules, found = { items: new Set(), trackItems: new Set(), tracks: new Set(), sequences: new Set() }) {
    const pending = roots.map((sequence) => [sequence, undefined]);
    const visited = new Set();
    while (pending.length) {
      const [sequence, angle] = pending.pop();
      const state = JSON.stringify([sequence.id, angle]);
      if (visited.has(state)) continue;
      visited.add(state);
      found.sequences.add(sequence.id);
      if (bySequenceId.has(sequence.id)) found.items.add(bySequenceId.get(sequence.id));
      for (const use of sequence.uses) {
        if ((rules.skipMuted && use.muted) || (rules.skipDisabled && use.disabled)
          || (angle !== undefined && use.trackType === 'video' && use.trackIndex !== undefined && use.trackIndex !== angle)) continue;
        found.items.add(use.itemId);
        found.trackItems.add(use.trackItemId);
        found.tracks.add(trackKey({ ...use, sequenceId: sequence.id }));
        const nested = graphById.get(use.sequenceId ?? itemById.get(use.itemId)?.sequenceId);
        if (!nested) continue;
        // Multicam audio can come from a separate mix or angle. Keep audio and only prune video tracks.
        if (rules.usedAnglesOnly && nested.multicam && use.trackType === 'audio' && nested.uses.some((entry) => entry.trackType === 'audio')) {
          pending.push([nested, null]);
        } else {
          const mapped = rules.usedAnglesOnly && nested.multicam && Number.isInteger(use.angle)
            && (nested.tracks ?? nested.uses).some((track) => track.trackType === 'video' && track.trackIndex === use.angle);
          if (rules.usedAnglesOnly && nested.multicam && !mapped) warnings.add('Multicam angle unresolved; kept all angles: ' + nested.name);
          pending.push([nested, mapped ? use.angle : undefined]);
        }
      }
    }
    return found;
  }
  const mains = (graph ?? []).filter(({ main }) => main);
  let roots = mains.length ? mains : graph ?? [];
  const cleaning = clean && roots.length > 0;
  if (clean && !cleaning) warnings.add('Nothing was cleaned up because this project has no sequences.');
  if (usedOnly || cleaning || sequences?.length || skipMuted || skipDisabled || usedAnglesOnly) {
    if (!graph) {
      const usage = premiere?.sequenceUsage;
      if (usage && !skipMuted && !skipDisabled && !usedAnglesOnly) {
        used = new Set((sequences ?? Object.keys(usage)).flatMap((name) => usage[name] ?? []));
      } else warnings.add('Premiere timeline graph unavailable. Media selection was kept unfiltered.');
    } else {
      if (sequences?.length) {
        chosenSequences = [];
        roots = [];
        for (const selected of sequences) {
          const exact = graphById.get(selected) ?? graphById.get(itemById.get(selected)?.sequenceId);
          const matches = exact ? [exact] : graph.filter(({ name }) => name === selected);
          if (!matches.length) warnings.add('Unknown sequence: ' + selected);
          if (matches.length > 1) warnings.add('Sequence name matched multiple IDs: ' + selected);
          for (const match of matches) {
            roots.push(match);
            if (!chosenSequences.includes(match.id)) chosenSequences.push(match.id);
          }
        }
      }
      used = new Set();
      reach(roots, { skipMuted, skipDisabled, usedAnglesOnly },
        { items: used, trackItems: usedTrackItems, tracks: usedTracks, sequences: usedSequences });
      if (cleaning && roots.length) keep = [...reach(roots, {}).items];
    }
  }
  // Only what someone sees or hears has to be there. A missing file on a muted track is no reason to fail.
  if (roots.length) {
    const items = reach(roots, { skipMuted: true, skipDisabled: true }).items;
    played = new Set([...itemById.values()].filter(({ id }) => items.has(id))
      .flatMap((item) => [item, ...(item.additionalMedia ?? []), { mediaPath: item.proxyPath, file: item.proxyFile }])
      .map(({ mediaPath, file }) => file?.path ?? mediaPath).filter(Boolean).map(key));
  }
  const roles = sequenceRoles(premiere?.sequences, chosenSequences);
  const rebinPlan = structure === 'type' ? planTypeBins(premiere ?? {}, chosenSequences) : [];

  function candidate(entry, details, owner) {
    const oldPath = entry.fullpath ?? entry.mediaPath;
    if (!oldPath) {
      if (details.offline) warnings.add('offline: ' + details.name);
      return null;
    }
    const base = owner ? parentPath(owner.path) : projectDir;
    const rawSource = entry.file?.path ?? oldPath;
    const source = windows.test(rawSource) || rawSource.startsWith('/') ? rawSource : pathString(absolute(rawSource, base));
    if (outsideProjectOnly && inside(key(source), projectKey)) return null;
    const file = { ...fileByPath.get(key(source)), ...entry.file };
    const folderTarget = entry.isFolder || entry.isFolderTarget || file.isFolder || file.type === 'directory';
    const frameTarget = !folderTarget && (entry.isImageSequence || details.kind === 'image-sequence' || (owner && entry.isSequence));
    const src = frameTarget ? parentPath(source) : source;
    let unavailable;
    if (file.exists === false || file.exists === null || (file.typeMismatch && !folderTarget && !frameTarget)) {
      unavailable = file.exists === false ? 'missing' : file.typeMismatch ? 'wrong target type' : 'unavailable';
    }
    // Premiere's saved offline flag can be stale (e.g. Dynamic Link comps); a file found on disk is still collected.
    if (details.offline && file.exists !== true) unavailable ??= 'offline';
    const spare = Boolean(unavailable && played && details.itemId !== undefined && details.role !== 'unassigned' && !played.has(key(source)));
    if (unavailable) warnings.add((spare ? 'not needed: ' : unavailable + ': ') + source);
    return { ...details, oldPath, spare, src, frame: frameTarget ? basename(source) : null,
      unavailable, isFolder: Boolean(folderTarget || frameTarget), size: frameTarget ? 0 : file.size ?? 0 };
  }

  const pr = [];
  function addPremiere(entry, item, role) {
    if (/\.(?:mogrt|cube|look)$/i.test(entry.mediaPath ?? '')) return;
    const binPath = structure === 'type' ? typeBinPath(item, roles, entry.mediaPath) : item.binPath ?? [];
    const details = { itemId: item.id, name: item.name, binPath, role,
      kind: role === 'media' ? item.kind : role, offline: item.isOffline || item.kind === 'offline' };
    if (role === 'proxy') details.offline = false;
    const aep = entry.aep?.scannedPath ? projects.get(key(entry.aep.scannedPath))
      : entry.mediaPath && projectsByStored.get(key(entry.mediaPath));
    const record = candidate(aep ? { ...entry, file: { ...entry.file, path: aep.path, exists: true } } : entry, details);
    if (record || aep) pr.push({ record, aep, details, path: entry.file?.path ?? entry.mediaPath });
    if (entry.aep?.error) warnings.add('unscanned After Effects project: ' + entry.aep.storedPath);
  }
  for (const item of items) {
    if (used && !used.has(item.id)) continue;
    // Dynamic Link projects stay collectable in every mode. They are project dependencies, not footage proxies.
    if (proxyMode !== 'only' || item.kind === 'ae-comp') {
      addPremiere(item, item, 'media');
      for (const entry of item.additionalMedia ?? []) addPremiere(entry, item, 'additional-media');
    } else if (item.mediaPath && !item.proxyPath) {
      warnings.add('Proxy only: no proxy for ' + item.name);
    }
    if (proxyMode !== 'originals' && item.proxyPath) {
      addPremiere({ mediaPath: item.proxyPath, file: item.proxyFile }, item, 'proxy');
    }
  }
  if (!used) {
    for (const item of premiere?.unassignedMedia ?? []) addPremiere(item, item, 'unassigned');
  }

  const diskRoots = new Map();
  if (structure === 'disk') {
    for (const { record } of pr) {
      if (!record) continue;
      const { root, parts } = absolute(record.src);
      const volume = fold(root);
      const dirs = parts.slice(0, -1);
      const common = diskRoots.get(volume) ?? dirs;
      let length = 0;
      while (length < common.length && length < dirs.length &&
        (windows.test(root) ? fold(common[length]) === fold(dirs[length]) : common[length] === dirs[length])) length++;
      diskRoots.set(volume, common.slice(0, length));
    }
  }

  function premiereFolder(path, binPath) {
    if (structure === 'bins' || structure === 'type') return folderAt(binPath);
    if (structure === 'flat') return '';
    const { root, parts } = absolute(path, projectDir);
    if (diskRoots.size > 1) {
      const volume = root === '/' ? 'root' : split(root).join(' - ').replace(/:$/, '');
      return folderAt([volume, ...parts.slice(0, -1)]);
    }
    return folderAt(parts.slice(diskRoots.get(fold(root))?.length ?? 0, -1));
  }

  function place(record, folder, ref, premiereBin) {
    if (/\.aepx$/i.test(record.src)) warnings.add('After Effects XML project will be copied but not relinked: ' + record.src);
    const sourceKey = key(record.src);
    let existing = copied.get(sourceKey);
    if (!existing) {
      const original = basename(record.src);
      const extension = original.match(/\.[^.]+$/)?.[0] ?? '';
      const label = nameAfterPanel && record.role === 'media' && !record.isFolder && record.name
        ? record.name.replace(/\.[^.]+$/, (suffix) => fold(suffix) === fold(extension) ? '' : suffix) + extension
        : original;
      let dest = claim(folder, label, false, !record.isFolder);
      if (destDir && /\.aep$/i.test(record.src) && key(destDir.replace(/\/$/, '') + '/' + dest) === sourceKey) {
        dest = claim(folder, label.replace(/\.aep$/i, ' (TotalCollect)$&'));
      }
      const copy = { src: record.src, dest, size: record.size, kind: record.kind, isFolder: record.isFolder, refs: [] };
      if (record.unavailable) copy.unavailable = record.unavailable;
      existing = { copy, bins: new Set(), binPath: premiereBin };
      copied.set(sourceKey, existing);
      if (!copy.unavailable) copies.push(copy);
      checkLength(dest);
    } else if (!existing.copy.unavailable && premiereBin && existing.binPath && !existing.bins.has(JSON.stringify(premiereBin))) {
      const label = existing.binPath.join(' - ') || 'Root';
      const at = claim(folderAt(premiereBin), basename(existing.copy.src) + ' (in ' + label + ').html');
      pointers.push({ at, target: relativeTarget(at, existing.copy.dest), binPath: existing.binPath });
      checkLength(at);
    }
    if (premiereBin) {
      existing.binPath ??= premiereBin;
      existing.bins.add(JSON.stringify(premiereBin));
    }
    existing.copy.refs.push(ref);
    return existing.copy.dest;
  }

  const pending = [];
  const relinkPath = (record, dest) => record.frame ? dest + '/' + sanitizeName(record.frame) : dest;
  for (const { record, aep, details, path } of pr) {
    const folder = premiereFolder(record?.src ?? path, details.binPath);
    let dest;
    if (record) {
      const { itemId, binPath, role, oldPath } = record;
      dest = place(record, folder, { itemId, binPath, role, oldPath }, binPath);
      relinkMap.premiere.push({
        itemId, oldPath, newPath: relinkPath(record, dest), ...(role === 'media' ? {} : { role }),
        ...(record.unavailable ? { unavailable: record.unavailable } : {}), ...(record.spare ? { spare: true } : {}),
      });
    }
    if (aep) pending.push({ aep, folder, dest });
  }
  const visited = new Set();
  function collectAe({ aep, folder, dest }) {
    if (visited.has(aep)) return;
    visited.add(aep);
    if (aep.error) warnings.add('unscanned After Effects project: ' + aep.path + ' (' + aep.error + ')');
    for (const warning of aep.warnings ?? []) warnings.add(warning);
    const label = basename(dest ?? aep.storedPath ?? aep.path).replace(/\.aepx?$/i, '') + ' (Footage)';
    const parent = dest ? dest.split('/').slice(0, -1).join('/') : folder;
    for (const entry of aep.footage ?? []) {
      let binPath = entry.aeFolderPath ?? [];
      // Sequence-folder targets carry their own folder name as the last AE path part; don't nest it twice.
      if (binPath.length && binPath.at(-1) === basename(entry.fullpath ?? '')) binPath = binPath.slice(0, -1);
      const nested = entry.aep?.scannedPath ? projects.get(key(entry.aep.scannedPath)) : projectsByStored.get(key(entry.fullpath));
      const kind = nested ? 'aep' : 'ae-footage';
      const record = candidate(nested ? { ...entry, file: { ...entry.file, path: nested.path, exists: true } } : entry,
        { name: entry.name, kind, offline: entry.isOffline }, aep);
      if (entry.aep?.error) warnings.add('unscanned After Effects project: ' + entry.aep.storedPath);
      if (!record && !nested) continue;
      const subfolder = folderAt([label, ...binPath], parent);
      const newPath = record && place(record, subfolder, { aepDest: dest, binPath, oldPath: record.oldPath });
      if (dest && newPath) relinkMap.ae.push({
        aepDest: dest, oldPath: record.oldPath, newPath: relinkPath(record, newPath),
        ...(record.unavailable ? { unavailable: record.unavailable } : {}),
        ...(record.isFolder ? { sequence: true, sequenceName: entry.name } : {}),
      });
      if (nested) collectAe({ aep: nested, folder: subfolder, dest: newPath });
    }
  }
  for (const entry of pending) collectAe(entry);
  const extras = inventory.extras ?? premiere?.extras ?? {};
  const included = (entry) => !used || (entry.trackItemId ? usedTrackItems.has(entry.trackItemId)
    : entry.trackType ? usedTracks.has(trackKey(entry)) : entry.itemId != null ? used.has(entry.itemId)
      : entry.sequenceId ? usedSequences.has(entry.sequenceId) : !entry.aepPath || [...visited].some(({ path }) => path === entry.aepPath));
  const copyGroups = { fonts: [], luts: [], mogrt: [], sidecars: [], previews: [] };
  function placeExtra(entry, kind, folder) {
    if (entry.file?.typeMismatch) {
      warnings.add('wrong target type: ' + entry.path);
      return;
    }
    const record = candidate({ mediaPath: entry.path, file: entry.file, isFolder: entry.isFolder }, { kind });
    if (!record || record.unavailable) return;
    const dest = place(record, folder, { role: kind, oldPath: entry.path, evidence: entry.evidence });
    if (kind !== 'sidecars' && kind !== 'fonts') relinkMap.premiere.push({ oldPath: entry.storedPath ?? entry.path, newPath: dest });
    if (copyGroups[kind] && !copyGroups[kind].includes(dest)) copyGroups[kind].push(dest);
  }
  for (const [kind, bin] of Object.entries(extraBins)) {
    if (options[kind] === false || (kind === 'previews' && !options.previews)) continue;
    for (const entry of extras[kind] ?? []) {
      if (!included(entry)) continue;
      if (kind === 'fonts' && entry.status !== 'local') {
        warnings.add((entry.postScriptName ?? entry.name ?? entry.family) + ': ' + entry.status);
      }
      if (entry.path) placeExtra(entry, kind, folderAt([...(entry.binPath ?? bin), ...(entry.subfolder ?? [])]));
    }
  }
  if (options.sidecars !== false) {
    for (const entry of extras.sidecars ?? []) {
      const media = copied.get(key(entry.mediaPath))?.copy;
      if (!media || media.unavailable) continue;
      const folder = media.dest.split('/').slice(0, -1).join('/');
      if (basename(media.src) !== basename(media.dest)) warnings.add('Sidecar association may need repair after a filename collision: ' + media.dest);
      placeExtra(entry, 'sidecars', folderAt(entry.subfolder ?? [], folder));
    }
  }
  for (const entry of extras.unresolved ?? []) {
    if (included(entry)) warnings.add(entry.kind + ': ' + entry.reason);
  }
  const totals = { copies: copies.length, pointers: pointers.length, folders: copies.filter((copy) => copy.isFolder).length,
    bytes: copies.reduce((sum, copy) => sum + copy.size, 0) };
  return { copies, pointers, warnings: [...warnings], totals, relinkMap, rebinPlan, copyGroups,
    ...(chosenSequences ? { chosenSequences } : {}), ...(keep ? { keep } : {}) };
}
