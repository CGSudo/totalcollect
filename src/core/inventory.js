import { decodeRelativePath, parsePrproj } from './prproj.js';
import { parseAep } from './aep.js';
import { familyRoot, fontNames } from './fonts.js';
import { stripExtendedPath } from './planner.js';

const aepFile = /\.aep$/i;
const windowsPath = /^(?:[A-Z]:[\\/]|\\\\)/i;
const errorCode = (error) => error.code ?? error.message;
const missingCode = (code) => code === 'ENOENT' || code === 'ENOTDIR';
const fontKey = (name) => name?.normalize('NFKC').trim().toLowerCase();
const fontFile = /\.(?:ttf|otf|ttc|otc)$/i;
const previewFile = /\.(?:prv|cfa|pek)$/i;


// Hosts supply filesystem operations, path dialect, read policy and codecs.
export function inventoryReader({ fs, paths, platform, fontLocations, withinWorkspace, projectFile, gunzip, inflateRaw }) {
  const { readFile, readdir, stat } = fs;
  const { isAbsolute, resolve, dirname, basename, extname, sep, posix, win32, fileURLToPath } = paths;
  const normalizeKey = (path) => windowsPath.test(path) || platform === 'win32'
    ? win32.normalize(path).toLowerCase() : resolve(path);

  async function resolveFonts(references, locations = fontLocations) {
    const warnings = [];
    const faces = [];
    async function scan(directory, adobe) {
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (!missingCode(error.code)) warnings.push('Font directory unavailable: ' + directory + ' (' + errorCode(error) + ')');
        return;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) await scan(path, adobe);
        else if (entry.isFile() && (fontFile.test(entry.name) || (adobe && /^\.?\d+$/.test(entry.name)))) {
          try {
            for (const names of fontNames(await readFile(path))) faces.push({ ...names, path, adobe });
          } catch (error) {
            warnings.push('Font file unavailable: ' + path + ' (' + errorCode(error) + ')');
          }
        }
      }
    }
    if (references.length) {
      for (const root of locations.local) await scan(root, false);
      if (locations.adobe) await scan(locations.adobe, true);
    }
    const fonts = [];
    const matchesByName = new Map();
    for (const ref of references) {
      const { postScriptName, name, family, style } = ref;
      const key = JSON.stringify([postScriptName, name, family, style].map(fontKey));
      let matches = matchesByName.get(key);
      if (!matches) {
        matches = faces.filter((face) => {
          if (postScriptName) return fontKey(face.postScriptName) === fontKey(postScriptName);
          if (family) {
            return [[face.family, face.style], [face.legacyFamily, face.legacyStyle]].some(([f, s]) =>
              fontKey(f) === fontKey(family) && (!style || fontKey(s) === fontKey(style)));
          }
          return Boolean(name && [face.name, face.postScriptName, face.family, face.legacyFamily]
            .some((value) => fontKey(value) === fontKey(name)));
        });
        // Variable fonts expose instances like "Montserrat-Medium" only in fvar, not the name table: fall back to the family.
        // Also when only Adobe Fonts matched: a local copy of the same family is the only copyable option.
        const familyGuess = matches.every((face) => face.adobe) && (family ?? postScriptName?.split('-')[0]);
        if (familyGuess) matches = [...matches, ...faces.filter((face) => !face.adobe && !matches.includes(face)
          && [face.family, face.legacyFamily, face.postScriptName?.split('-')[0]]
            .some((value) => fontKey(value) === fontKey(familyGuess)))];
        // The rest of each family goes along, so any weight or style can be used on the other computer.
        const families = new Set(matches.flatMap((face) => [face.family, face.legacyFamily]).filter(Boolean).map((name) => familyRoot(fontKey(name))));
        const siblings = faces.filter((face) => !face.adobe && !matches.includes(face)
          && [face.family, face.legacyFamily].some((value) => value && families.has(familyRoot(fontKey(value)))));
        matches = [...matches.map((face) => ({ face })), ...siblings.map((face) => ({ face, sibling: true }))];
        matchesByName.set(key, matches);
      }
      const installed = matches.some(({ face }) => !face.adobe);
      const unique = new Set();
      for (const { face, sibling } of matches) {
        if (unique.has(face.path)) continue;
        unique.add(face.path);
        const [first, second] = sibling ? [face, ref] : [ref, face];
        const details = { ...ref, family: first.family ?? second.family, style: first.style ?? second.style,
          postScriptName: first.postScriptName ?? second.postScriptName };
        fonts.push(face.adobe ? { ...details, status: installed
          ? 'Activate via Adobe Fonts if needed; the installed copy of this family is packaged' : 'Activate via Adobe Fonts, not copyable' }
          : { ...details, status: 'local', path: face.path });
      }
      if (!unique.size) fonts.push({ ...ref, status: 'unresolved' });
    }
    return { fonts, warnings };
  }

  function graphicsArchive(bytes, prefix = '', depth = 0) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const members = [];
    const fonts = [];
    const limit = 64 * 1024 * 1024;
    let end = bytes.length - 22;
    while (end >= Math.max(0, bytes.length - 65557)) {
      if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
      end--;
    }
    if (end < Math.max(0, bytes.length - 65557)) throw new Error('ZIP directory not found');
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    if (count === 0xffff || at === 0xffffffff || view.getUint16(end + 4, true) !== 0) throw new Error('Unsupported ZIP directory');
    let expanded = 0;
    for (let index = 0; index < count; index++) {
      if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) throw new Error('Invalid ZIP member');
      const method = view.getUint16(at + 10, true);
      const compressed = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const length = view.getUint16(at + 28, true);
      const local = view.getUint32(at + 42, true);
      const name = prefix + new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length));
      at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      if (at > end) throw new Error('Invalid ZIP member name');
      if (!name.endsWith('/')) members.push(name);
      if (!/\.(?:aegraphic|aep)$/i.test(name) || (depth && /\.aegraphic$/i.test(name))) continue;
      if (size > limit - expanded || local + 30 > end || view.getUint32(local, true) !== 0x04034b50) {
        throw new Error('Embedded project exceeds scan limit or has an invalid ZIP header');
      }
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + compressed > end || ![0, 8].includes(method)) throw new Error('Unsupported ZIP compression or size');
      const data = bytes.subarray(start, start + compressed);
      const payload = method === 0 ? data : inflateRaw(data, Math.max(1, size));
      if (payload.length !== size) throw new Error('Unexpected embedded project size');
      expanded += payload.length;
      if (/\.aegraphic$/i.test(name)) {
        const nested = graphicsArchive(payload, name + '/', depth + 1);
        members.push(...nested.members);
        fonts.push(...nested.fonts);
      } else {
        for (const font of parseAep(payload).fonts) fonts.push({ ...font, evidence: name + '/' + font.evidence });
      }
    }
    return { members, fonts };
  }

  function nativePath(path, owner) {
    if (path.startsWith('file:')) return fileURLToPath(path);
    path = stripExtendedPath(path);
    if (windowsPath.test(path) || isAbsolute(path)) return path;
    // An embedded drive letter in a relative field is not a usable relative path.
    if (path.includes(':')) return null;
    const candidate = resolve(dirname(owner), path.replaceAll('\\', sep));
    return withinWorkspace(candidate) ? candidate : null;
  }

  async function inventory(input, premiereXml) {
    input = await projectFile(resolve(input));
    const files = new Map();
    const projects = new Map();
    const requested = new Map();
    const kinds = {};
    const warnings = [];

    async function inspect(path, owner, reference, folder = false, hints = []) {
      if (!path) return null;
      let candidate;
      let info;
      try {
        candidate = nativePath(path, owner);
      } catch {
        candidate = null;
      }
      if (hints.length && (!candidate || !files.get(normalizeKey(candidate))?.exists)) {
        for (const hint of [candidate, ...localCandidates(path, owner, hints)]) {
          if (!hint || (windowsPath.test(hint) && platform !== 'win32')) continue;
          try {
            const found = await stat(hint);
            if (folder ? found.isDirectory() : found.isFile()) {
              candidate = hint;
              info = found;
              break;
            }
          } catch {
            // The stored path stays in the inventory when no alias is readable.
          }
        }
      }
      const key = candidate ? normalizeKey(candidate) : path;
      if (!files.has(key)) {
        const file = { path: candidate ?? path, references: [] };
        files.set(key, file);
        if (!candidate || (windowsPath.test(candidate) && platform !== 'win32')) {
          file.exists = null;
          file.error = 'Path unavailable on this host';
        } else {
          try {
            info ??= await stat(candidate);
            file.exists = true;
            file.type = info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other';
            file.size = info.isFile() ? info.size : null;
          } catch (error) {
            file.error = errorCode(error);
            file.exists = missingCode(error.code) ? false : null;
          }
        }
      }
      const file = files.get(key);
      file.references.push({ ...reference, storedPath: path, expectedType: folder ? 'directory' : 'file' });
      return {
        path: file.path,
        exists: file.exists,
        size: file.size ?? null,
        ...(file.exists && file.type !== (folder ? 'directory' : 'file') ? { typeMismatch: true } : {}),
      };
    }

    function localCandidates(path, owner, hints, originalOwner) {
      // Premiere can keep a dead first address beside a working one, often on a network drive.
      const elsewhere = hints.filter((hint) => windowsPath.test(hint) || isAbsolute(hint));
      const locations = hints.filter((hint) => !elsewhere.includes(hint));
      const dialect = windowsPath.test(path) ? win32 : posix;
      if (originalOwner && dialect.isAbsolute(originalOwner) && dialect.isAbsolute(path)) {
        locations.push(dialect.relative(dialect.dirname(originalOwner), path));
      }
      locations.push(path, ...elsewhere);
      const candidates = [];
      for (const location of locations) {
        try {
          const candidate = nativePath(location, owner);
          if (candidate && withinWorkspace(candidate)) candidates.push(candidate);
        } catch {
          // Keep the stored path in the inventory even when it cannot be resolved locally.
        }
      }
      return [...new Set(candidates)];
    }

    const relativeHints = (fields) => [...(fields?.RelativePath ?? []).map(decodeRelativePath),
      ...(fields?.ActualMediaFilePath ?? []), ...(fields?.FilePath ?? [])].filter((path) => path && !/^\d+$/.test(path));

    async function follow(path, owner, { hints = [], originalOwner, root = false } = {}) {
      const candidates = localCandidates(path, owner, hints, originalOwner);
      const key = JSON.stringify([normalizeKey(path), candidates.map(normalizeKey)]);
      if (requested.has(key)) return requested.get(key);
      let actual;
      let issue = 'No readable workspace copy';
      for (const candidate of candidates) {
        try {
          actual = await projectFile(candidate);
          break;
        } catch (error) {
          if (!missingCode(error.code)) issue = errorCode(error);
        }
      }
      const link = { storedPath: path, ...(actual ? { scannedPath: actual } : { error: issue }) };
      requested.set(key, link);
      if (!actual) return link;
      const actualKey = normalizeKey(actual);
      if (projects.has(actualKey)) return link;
      const project = { path: actual, storedPath: path };
      projects.set(actualKey, project);
      try {
        Object.assign(project, parseAep(await readFile(actual)));
        if (project.expressions) project.warnings.push(actual + ' — AE expressions may use $.evalFile or absolute file paths.');
        if (platform === 'win32') {
          for (const entry of project.footage) {
            if (entry.platform !== undefined && !['1', 'windows', 'win32'].includes(String(entry.platform).toLowerCase())) {
              project.warnings.push(actual + ' — Non-Windows After Effects alias: ' + entry.fullpath);
            }
          }
        }
      } catch (error) {
        if (root) throw error;
        project.error = errorCode(error);
        return link;
      }
      for (const entry of project.footage) {
        const reference = { project: actual, name: entry.name, binPath: entry.aeFolderPath, role: 'footage' };
        entry.file = await inspect(entry.fullpath, actual, reference, entry.isFolderTarget);
        if (!entry.isFolderTarget && aepFile.test(entry.fullpath)) {
          entry.aep = await follow(entry.fullpath, actual, { originalOwner: path });
        }
      }
      return link;
    }

    let premiere = null;
    if (aepFile.test(input)) {
      const root = await follow(input, input, { root: true });
      if (!root.scannedPath) throw new Error(root.error);
    } else {
      premiere = parsePrproj(premiereXml ?? new TextDecoder().decode(gunzip(await readFile(input))));
      for (const item of premiere.items) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
      for (const item of [...premiere.items, ...premiere.timelineItems]) {
        const reference = { project: input, itemId: item.id, name: item.name, binPath: item.binPath };
        item.file = await inspect(item.mediaPath, input, { ...reference, role: 'media' }, false, relativeHints(item.pathFields));
        if (item.proxyPath) item.proxyFile = await inspect(item.proxyPath, input, { ...reference, role: 'proxy' },
          false, relativeHints(item.proxyPathFields));
        if (item.aepPath && aepFile.test(item.aepPath)) {
          item.aep = await follow(item.aepPath, input, { hints: relativeHints(item.pathFields) });
        }
        for (const entry of item.additionalMedia ?? []) {
          entry.file = await inspect(entry.mediaPath, input, { ...reference, role: 'additional-media' },
            false, relativeHints(entry.pathFields));
          if (aepFile.test(entry.mediaPath)) {
            entry.aep = await follow(entry.mediaPath, input, { hints: relativeHints(entry.pathFields) });
          }
        }
      }
      for (const entry of premiere.unassignedMedia) {
        entry.file = await inspect(entry.mediaPath, input, { project: input, name: entry.name, role: 'unassigned' },
          false, relativeHints(entry.pathFields));
        if (aepFile.test(entry.mediaPath)) {
          entry.aep = await follow(entry.mediaPath, input, { hints: relativeHints(entry.pathFields) });
        }
      }
    }

    const declared = premiere?.extras ?? {};
    const graphicsPackages = new Map();
    const graphicFonts = [];
    for (const entry of [
      ...(declared.mogrt ?? []),
      ...(premiere?.items ?? []).concat(premiere?.timelineItems ?? []).filter(({ mediaPath }) => /\.aegraphic$/i.test(mediaPath ?? ''))
        .map(({ id, mediaPath }) => ({ itemId: id, path: mediaPath, evidence: 'Media/FilePath' })),
    ]) {
      let path;
      try { path = nativePath(entry.path, input); } catch { continue; }
      if (!path || !withinWorkspace(path)) {
        graphicsPackages.set(entry.path, { path: entry.path, error: 'No readable workspace copy of graphics package' });
        continue;
      }
      if (!graphicsPackages.has(path)) {
        try {
          const actual = await projectFile(path);
          if ((await stat(actual)).size > 64 * 1024 * 1024) throw new Error('Graphic package exceeds scan limit');
          graphicsPackages.set(path, { path, ...graphicsArchive(await readFile(actual)) });
        } catch (error) {
          graphicsPackages.set(path, { path, error: errorCode(error) });
        }
      }
      for (const font of graphicsPackages.get(path).fonts ?? []) {
        const { path: packagePath, evidence, ...owner } = entry;
        graphicFonts.push({ ...font, packagePath, ...owner });
      }
    }
    const resolved = await resolveFonts([
      ...(declared.fonts ?? []),
      ...graphicFonts,
      ...[...projects.values()].flatMap((project) => (project.fonts ?? []).map((font) => ({ ...font, aepPath: project.path }))),
    ]);
    warnings.push(...resolved.warnings);
    warnings.push(...[...graphicsPackages.values()].filter(({ error }) => error).map(({ path, error }) => 'Graphics package: ' + path + ' (' + error + ')'));
    const extras = { ...declared, fonts: resolved.fonts, sidecars: [], previews: [], graphicsPackages: [...graphicsPackages.values()] };
    async function checkExtra(entry, role) {
      entry.file = await inspect(entry.path, input, { project: input, role, itemId: entry.itemId }, entry.isFolder);
      return entry;
    }
    for (const kind of ['fonts', 'luts', 'mogrt', 'graphicsMedia']) {
      if (!extras[kind]) continue;
      const unique = new Map();
      for (const entry of extras[kind]) {
        const { evidence, file, ...identity } = entry;
        const key = JSON.stringify(identity);
        if (!unique.has(key)) unique.set(key, { ...entry });
      }
      extras[kind] = [...unique.values()];
      for (const entry of extras[kind]) if (entry.path) await checkExtra(entry, kind);
    }

    const directoryCache = new Map();
    async function listing(directory) {
      if (!directoryCache.has(directory)) {
        directoryCache.set(directory, readdir(directory, { withFileTypes: true }).catch((error) => {
          if (!missingCode(error.code)) warnings.push('Directory unavailable: ' + directory + ' (' + errorCode(error) + ')');
          return [];
        }));
      }
      return directoryCache.get(directory);
    }

    for (const media of [...files.values()]) {
      const extension = extname(media.path).toLowerCase();
      if (media.exists !== true || media.type !== 'file' || !/^(?:\.r3d|\.braw|\.ari|\.arx|\.mxf|\.mov|\.mp4)$/.test(extension)
        || !media.references.some(({ role }) => ['media', 'additional-media', 'unassigned', 'footage', 'graphicsMedia'].includes(role))) continue;
      const dialect = windowsPath.test(media.path) ? win32 : posix;
      const directory = dialect.dirname(media.path);
      const stem = dialect.basename(media.path, dialect.extname(media.path)).toLowerCase();
      const red = stem.replace(/_\d{3}$/, '');
      const redSegment = (name) => /_\d{3}\.r3d$/i.test(name) && name.slice(0, -8) === red;
      const relatedMetadata = (name) => [stem + '.xmp', stem + '.xml', stem + '.mhl', stem + 'm01.xml', stem + '.ale',
        stem + '_metadata.xml'].includes(name);
      async function addSidecar(path, evidence, subfolder = [], isFolder = false) {
        if (normalizeKey(path) !== normalizeKey(media.path)) extras.sidecars.push(await checkExtra({
          path, mediaPath: media.path, evidence, subfolder, isFolder,
        }, 'sidecars'));
      }
      const adjacent = await listing(directory);
      for (const entry of adjacent) {
        const name = entry.name.toLowerCase();
        const path = dialect.join(directory, entry.name);
        if (entry.isFile() && (relatedMetadata(name)
          || (extension === '.r3d' && (name === red + '.rmd' || name === stem + '.rmd' || redSegment(name)))
          || (extension === '.braw' && [stem + '.sidecar', stem + '.braw.sidecar'].includes(name)))) {
          await addSidecar(path, 'Adjacent camera sidecar or segment');
        } else if (entry.isDirectory() && [stem + '.metadata', stem + '_metadata', stem + '.meta'].includes(name)) {
          await addSidecar(path, 'Clip-specific metadata directory', [], true);
        }
      }
      const cardRoot = /^(?:clip|clips|xdroot)$/i.test(dialect.basename(directory)) ? dialect.dirname(directory) : null;
      for (const root of [directory, ...(cardRoot ? [cardRoot] : [])]) {
        for (const entry of await listing(root)) {
          if (!entry.isDirectory() || !/^(?:metadata|meta|sub|edtr)$/i.test(entry.name)) continue;
          const folder = dialect.join(root, entry.name);
          for (const child of await listing(folder)) {
            if (child.isFile() && relatedMetadata(child.name.toLowerCase())) {
              await addSidecar(dialect.join(folder, child.name), 'Matching camera metadata folder entry', [entry.name]);
            }
          }
        }
      }
    }

    const previewPaths = new Set();
    async function addPreview(entry) {
      let path;
      try { path = nativePath(entry.path, input); } catch { return; }
      const key = normalizeKey(path ?? entry.path);
      if (previewPaths.has(key)) return;
      previewPaths.add(key);
      extras.previews.push(await checkExtra({ ...entry, path: path ?? entry.path }, 'previews'));
    }
    for (const entry of declared.previews ?? []) await addPreview(entry);
    if (premiere) {
      const base = basename(input, extname(input));
      const projectNames = [base, basename(input), base + '.prv', basename(input) + '.prv'].map((name) => name.toLowerCase());
      const mediaNames = new Set(premiere.items.map(({ mediaPath }) => mediaPath?.split(/[\\/]/).at(-1).toLowerCase()).filter(Boolean));
      const belongsToMedia = (name) => mediaNames.has(name.toLowerCase().replace(/(?: \d+)?\.(?:cfa|pek)$/, ''));
      const scratch = [dirname(input)];
      for (const { path } of declared.scratch) {
        try {
          const native = nativePath(path, input);
          if (native && (platform === 'win32' || !windowsPath.test(native))) scratch.push(native);
        } catch (error) {
          warnings.push('Invalid preview scratch path: ' + path + ' (' + errorCode(error) + ')');
        }
      }
      for (const root of new Set(scratch)) {
        for (const entry of await listing(root)) {
          const path = resolve(root, entry.name);
          const name = entry.name.toLowerCase();
          if (entry.isFile() && name.endsWith('.prv') && projectNames.includes(name)) {
            await addPreview({ path, evidence: 'Project-named PRV' });
          } else if (entry.isDirectory() && projectNames.includes(name) && (root !== dirname(input) || name.endsWith('.prv'))) {
            await addPreview({ path, isFolder: true, evidence: 'Project-named preview directory' });
          } else if (entry.isDirectory() && /^(?:Adobe Premiere Pro (?:Audio|Video) Previews|Conformed Audio)$/i.test(entry.name)) {
            for (const child of await listing(path)) {
              if (!projectNames.includes(child.name.toLowerCase()) && !(child.isFile() && belongsToMedia(child.name))) continue;
              if (child.isDirectory() || (child.isFile() && previewFile.test(child.name))) {
                await addPreview({ path: resolve(path, child.name), isFolder: child.isDirectory(),
                  subfolder: [entry.name], evidence: 'Project entry under ' + entry.name });
              }
            }
          }
        }
      }
    }

    const allFiles = [...files.values()];
    const duplicates = allFiles.filter(({ references }) => references.some((ref) =>
      ref.binPath && references.some((other) => other.project === ref.project
        && other.binPath && JSON.stringify(other.binPath) !== JSON.stringify(ref.binPath))));
    const sharedAcrossProjects = allFiles.filter(({ references }) =>
      new Set(references.map((ref) => ref.project)).size > 1);
    const missing = allFiles.filter((file) => file.exists === false);
    const unchecked = allFiles.filter((file) => file.exists === null);
    const typeMismatches = allFiles.filter((file) => file.exists && file.references.some((ref) => ref.expectedType !== file.type));
    const longPaths = [...new Set(allFiles.flatMap((file) =>
      [file.path, ...file.references.map((ref) => ref.storedPath)]))].filter((path) => path.length > 240);
    return {
      input, kinds, premiere, afterEffects: [...projects.values()], aepReferences: [...requested.values()],
      files: allFiles, missing, unchecked, typeMismatches, duplicates, sharedAcrossProjects, longPaths, extras, warnings,
      cloudPlaceholders: 'skipped',
    };
  }

  return { inventory, resolveFonts };
}
