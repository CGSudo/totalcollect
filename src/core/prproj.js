import { parentPath, pathKey, absolute, pathString, planTypeBins, typeBinOrder } from './planner.js';
import { sha256 } from './hash.js';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, token) => {
  if (token[0] !== '#') return entities[token] ?? _;
  const code = token[1].toLowerCase() === 'x'
    ? Number.parseInt(token.slice(2), 16) : Number(token.slice(1));
  return String.fromCodePoint(code);
});

// PremiereData uses ordinary elements, attributes and entities. No DTD or XML dependencies.
function readXml(xml, positions = false) {
  const root = { children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[\w:.-]+(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/gy;
  while (token.lastIndex < xml.length) {
    const offset = token.lastIndex;
    const match = token.exec(xml);
    if (!match) throw new Error('Unsupported Premiere XML at offset ' + offset);
    const part = match[0];
    const parent = stack.at(-1);
    if (part.startsWith('<![CDATA[')) {
      parent.text += part.slice(9, -3);
    } else if (part.startsWith('<!--') || part.startsWith('<?')) {
      continue;
    } else if (part.startsWith('</')) {
      if (stack.length === 1 || parent.tag !== part.slice(2, -1).trim()) {
        throw new Error('Mismatched Premiere XML close tag ' + part);
      }
      if (positions) Object.assign(parent, { end: offset, after: token.lastIndex });
      stack.pop();
    } else if (part.startsWith('<')) {
      const tag = part.slice(1).match(/^[\w:.-]+/)[0];
      const attrs = Object.fromEntries(Array.from(
        part.slice(tag.length + 1).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
        ([, key, double, single]) => [key, decode(double ?? single)],
      ));
      const node = { tag, attrs, children: [], text: '' };
      parent.children.push(node);
      if (positions) Object.assign(node, { offset, after: token.lastIndex });
      if (!part.endsWith('/>')) {
        if (positions) node.start = token.lastIndex;
        stack.push(node);
      }
    } else if (parent !== root) {
      parent.text += decode(part);
    }
  }
  if (stack.length !== 1 || root.children.length !== 1 || root.children[0].tag !== 'PremiereData') {
    throw new Error('Expected a complete PremiereData XML document');
  }
  return root.children[0];
}

const child = (node, tag) => node?.children.find((entry) => entry.tag === tag);
const children = (node, tag) => (tag ? child(node, tag) : node)?.children ?? [];
const value = (node, tag) => child(node, tag)?.text.trim();
const flag = (node, tag) => /^(true|1)$/i.test(value(node, tag) ?? '');
const idOf = (node) => node?.attrs.ObjectUID ?? node?.attrs.ObjectID;
const properties = (node) => child(child(node, 'Node'), 'Properties');
const basename = (path) => path.split(/[\\/]/).at(-1);
const isAbsolute = (path) => /^(?:[A-Z]:[\\/]|[\\/]|file:)/i.test(path);
const fields = ['ActualMediaFilePath', 'FilePath', 'RelativePath'];
export const decodeRelativePath = (path) => path.replaceAll('&amp;', '&');
const still = /\.(avif|bmp|dpx|exr|gif|heic|jpe?g|png|tga|tiff?|webp|psd|ai)$/i;
const ae = /\.aepx?$/i;
const mogrt = /\.mogrt$/i;
const lut = /\.(cube|look)$/i;
const audio = /\.(aac|aif[fc]?|flac|m4a|mp3|ogg|opus|wav|wma)$/i;

function fontField(tag) {
  if (/^(?:m)?(?:font)?postscript(?:font)?name$|^mFontName$/i.test(tag)) return 'postScriptName';
  if (/^(?:m)?fontFamily(?:Name)?$/i.test(tag)) return 'family';
  if (/^(?:m)?fontStyle(?:Name)?$/i.test(tag)) return 'style';
  if (/^FontName$/i.test(tag)) return 'name';
}

function jsonPayload(node) {
  const raw = node.text.trim();
  try {
    if (node.attrs.Encoding?.toLowerCase() !== 'base64') return JSON.parse(raw);
    const bytes = Uint8Array.from(atob(raw), (character) => character.charCodeAt(0));
    for (const header of [8, 4, 0]) {
      if (bytes[header] === 123) {
        const encoding = bytes[header + 1] === 0 ? 'utf-16le' : 'utf-8';
        return JSON.parse(new TextDecoder(encoding).decode(bytes.subarray(header)).replace(/\0+$/, ''));
      }
    }
  } catch {
    // Binary parameters can contain private data instead of JSON.
  }
}

function describeMedia(media) {
  const pathFields = {};
  for (const field of fields) {
    const entries = media?.children.filter((node) => node.tag === field).map((node) => node.text.trim());
    if (entries?.length) pathFields[field] = entries;
  }
  const paths = fields.flatMap((field) => field === 'RelativePath'
    ? (pathFields[field] ?? []).map(decodeRelativePath) : pathFields[field] ?? [])
    .filter((path) => path && !/^\d+$/.test(path));
  return { mediaPath: paths.find(isAbsolute) ?? paths[0] ?? null, pathFields };
}

const encode = (text) => text.replace(/[&<>]/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
const xmlAttrs = (attrs) => Object.entries(attrs).map(([name, value]) =>
  ` ${name}="${encode(value).replaceAll('"', '&quot;')}"`).join('');
const cachePath = /^(?:ConformedAudioPath|PeakFilePath|PreviewFilePath)$/i;
const cacheFile = /\.(?:cfa|pek|prv)$/i;
const windowsPath = /^(?:[a-z]:[\\/]|[\\/]{2})/i;
function filePath(path) {
  if (!/^file:/i.test(path)) return path;
  try {
    return decodeURIComponent(path.slice(5)).replace(/^\/{1,3}(?=[a-z]:\/)/i, '').replace(/^\/\/\//, '/');
  } catch {
    return path;
  }
}

export function mediaPathKey(path, owner) {
  const base = parentPath(owner);
  return pathKey(filePath(path).replaceAll('\\', '/'), base);
}

export function premiereMediaPaths(xml) {
  const nodes = [readXml(xml)];
  const paths = [];
  for (const node of nodes) {
    for (const child of node.children) nodes.push(child);
    const path = node.text.trim();
    if (!path || /^\d+$/.test(path) || cacheFile.test(path)) continue;
    if (fields.includes(node.tag) || (ae.test(path) && /(?:path|filename)$/i.test(node.tag))) {
      paths.push(node.tag === 'RelativePath' ? decodeRelativePath(path) : path);
    }
  }
  return paths;
}

export function rewritePrproj(xml, { target, resolvePath, rebinByType = false, chosenSequences }) {
  const root = readXml(xml, true);
  const targetDir = parentPath(target);
  const onWindows = windowsPath.test(targetDir);
  const native = (path) => onWindows ? path.replaceAll('/', '\\') : path;
  const patches = [];
  const rebin = rebinByType ? typeBinPatches(root, patches, xml.includes('\r\n') ? '\r\n' : '\n', chosenSequences) : null;
  const linked = new Set();
  const append = (node, text) => patches.push({ start: node.start, end: node.end, text });
  const pathText = (node) => node.tag === 'RelativePath' ? decodeRelativePath(node.text.trim()) : node.text.trim();
  const lookup = (node) => {
    const path = pathText(node);
    return path && !/^\d+$/.test(path) ? resolvePath(path) : undefined;
  };
  const pending = [[root, null]];
  while (pending.length) {
    const [node, mediaTarget] = pending.pop();
    if (rebin?.replaced.has(node)) continue;
    if (node.children.length) {
      // FilePath and RelativePath can be stale aliases of the same Media object.
      const targetForMedia = node.tag === 'Media'
        ? fields.flatMap((tag) => node.children.filter((entry) => entry.tag === tag)).map(lookup).find(Boolean)
        : null;
      for (const entry of node.children) pending.push([entry, targetForMedia]);
      continue;
    }
    if (node.end === undefined || !node.text.trim()) continue;
    const isMedia = fields.includes(node.tag);
    const isCache = cachePath.test(node.tag) || (isMedia && cacheFile.test(pathText(node)));
    const isPath = isMedia || isCache || /(?:path|filename|look|lut)$/i.test(node.tag) || lut.test(node.text.trim());
    const replacement = (isMedia && !isCache && mediaTarget) || (isPath && lookup(node));
    if (replacement) {
      linked.add(replacement);
      const full = pathString(absolute(replacement));
      const prefix = targetDir.replace(/\/$/, '') + '/';
      const relative = pathKey(full).startsWith(pathKey(targetDir).replace(/\/$/, '') + '/')
        ? './' + full.slice(prefix.length) : full;
      const value = native(node.tag === 'RelativePath' ? relative : full);
      append(node, encode(node.tag === 'RelativePath' ? value.replaceAll('&', '&amp;') : value));
    } else if (isCache) {
      // Cache files can be rebuilt when their optional copies are unavailable.
      append(node, '');
    } else if (node.tag === 'project.settings.lastknowngoodprojectpath') {
      append(node, encode(native(target)));
    } else if (node.tag === 'project.settings.lastknownparentdirectorypathaboveprojectpath') {
      append(node, encode(native(parentPath(targetDir))));
    }
  }
  const rewritten = patched(xml, patches);
  if (rebin) {
    const result = panelLayout(readXml(rewritten));
    const actual = referenceCounts(result.references);
    if (JSON.stringify(binTree(result.root, result.resolve)) !== JSON.stringify(rebin.layout)
      || result.bins.length !== rebin.layout.bins.reduce((sum, { bins }) => sum + 1 + bins.length, 0)) {
      throw new Error('Re-binned Premiere project has an unexpected bin layout');
    }
    if (actual.size !== rebin.before.size || [...rebin.before].some(([key, count]) => actual.get(key) !== count)) {
      throw new Error('Re-binning changed the Premiere Project panel item references');
    }
    return { xml: rewritten, linked, rebin: { counts: rebin.counts, removedBins: rebin.removedBins } };
  }
  return { xml: rewritten, linked };
}

function objectReferences(project) {
  const ids = new Map();
  const uids = new Map();
  for (const node of project.children) {
    if (node.attrs.ObjectID) ids.set(node.attrs.ObjectID, node);
    if (node.attrs.ObjectUID) uids.set(node.attrs.ObjectUID, node);
  }
  function resolve(node) {
    if (node?.attrs.ObjectURef) return uids.get(node.attrs.ObjectURef);
    if (node?.attrs.ObjectRef) return ids.get(node.attrs.ObjectRef);
    return node;
  }
  const root = resolve(child(resolve(child(project, 'Project')), 'RootProjectItem'))
    ?? child(project, 'RootProjectItem');
  if (!root) throw new Error('Premiere project has no RootProjectItem');
  return { root, resolve };
}

const containerOf = (node, resolve) => resolve(child(node, 'ProjectItemContainer'));
const binName = (bin) => value(child(bin, 'ProjectItem'), 'Name');

function binTree(bin, resolve) {
  const entries = children(containerOf(bin, resolve), 'Items').map((entry) => resolve(entry));
  const bins = entries.filter((entry) => entry?.tag === 'BinProjectItem');
  return { items: entries.length - bins.length, bins: bins.map((entry) => ({ name: binName(entry), ...binTree(entry, resolve) })) };
}

function panelLayout(project) {
  const { root, resolve } = objectReferences(project);
  const bins = project.children.filter(({ tag }) => tag === 'BinProjectItem');
  const containers = new Set([root, ...bins].map((bin) => containerOf(bin, resolve)).filter(Boolean));
  // Each serialized container contributes its references once, even if a bin is linked more than once.
  const references = [...containers].flatMap((container) => children(container, 'Items'))
    .filter((entry) => resolve(entry)?.tag !== 'BinProjectItem');
  return { root, resolve, bins, containers, references };
}

function referenceCounts(entries) {
  const counts = new Map();
  for (const { attrs } of entries) {
    const key = JSON.stringify([attrs.ObjectURef, attrs.ObjectRef]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const itemList = (rows, newline) => [
  '<Items Version="1">',
  ...rows.map(({ attrs: { Index, ...attrs } }, index) => `\t\t\t\t<Item${xmlAttrs({ Index: String(index), ...attrs })}/>`),
  '\t\t\t</Items>',
].join(newline);

// Takes the panel items that are not in keep out of the project, with emptied bins and every object only they used.
// Premiere saves only what the project reaches, so this leaves the file Premiere would write after deleting them.
export function cleanPrproj(xml, keep) {
  const project = readXml(xml, true);
  const { root, resolve } = objectReferences(project);
  const newline = xml.includes('\r\n') ? '\r\n' : '\n';
  const wanted = new Set(keep);
  const lists = [];
  const dropped = new Set();
  const seen = new Set();
  function prune(bin) {
    seen.add(bin);
    const items = child(containerOf(bin, resolve), 'Items');
    const rows = (items?.children ?? []).filter((entry) => {
      const target = resolve(entry);
      if (!target) return true;
      if (target.tag !== 'BinProjectItem') return wanted.has(idOf(target));
      return seen.has(target) || prune(target);
    });
    if (items && rows.length < items.children.length) {
      lists.push([items, rows]);
      for (const entry of items.children) if (!rows.includes(entry)) dropped.add(entry);
    }
    return rows.length > 0;
  }
  prune(root);

  const kept = new Set(project.children.filter(({ attrs }) => !attrs.ObjectID && !attrs.ObjectUID));
  const nodes = [...kept];
  for (const node of nodes) {
    if (dropped.has(node)) continue;
    const target = node.attrs.ObjectRef || node.attrs.ObjectURef ? resolve(node) : null;
    if (target && !kept.has(target)) {
      kept.add(target);
      nodes.push(target);
    }
    for (const entry of node.children) nodes.push(entry);
  }

  const patches = [];
  const reached = new Set(nodes);
  for (const [items, rows] of lists) {
    if (reached.has(items)) patches.push({ start: items.offset, end: items.after, text: itemList(rows, newline) });
  }
  for (const [index, node] of project.children.entries()) {
    if (!kept.has(node)) patches.push({ start: project.children[index - 1]?.after ?? node.offset, end: node.after, text: '' });
  }
  // Premiere writes shared binary data once and repeats only its hash. Data that left with an unused item moves to the next user.
  const removed = new Map();
  const present = new Set();
  const waiting = [];
  (function visit(list, gone) {
    for (const node of list) {
      const hash = node.attrs.BinaryHash;
      const away = gone || (list === project.children && !kept.has(node));
      if (hash && node.text.trim()) away ? removed.set(hash, node) : present.add(hash);
      else if (hash && !away) waiting.push(node);
      visit(node.children, away);
    }
  })(project.children, false);
  for (const node of waiting) {
    const { BinaryHash: hash } = node.attrs;
    if (present.has(hash) || !removed.has(hash)) continue;
    present.add(hash);
    const holder = removed.get(hash);
    const open = xml.slice(node.offset, node.start ?? node.after).replace(/\s*\/?>$/, '>');
    patches.push({ start: node.offset, end: node.after, text: open + xml.slice(holder.start, holder.end) + '</' + node.tag + '>' });
  }
  return patched(xml, patches);
}

function patched(xml, patches) {
  let start = 0;
  const output = [];
  for (const patch of patches.sort((a, b) => a.start - b.start)) {
    output.push(xml.slice(start, patch.start), patch.text);
    start = patch.end;
  }
  output.push(xml.slice(start));
  return output.join('');
}

function typeBinPatches(project, patches, newline, chosenSequences) {
  const { root, resolve, bins, containers, references } = panelLayout(project);
  const assignments = new Map(planTypeBins(parseProject(project), chosenSequences)
    .map(({ itemId, targetBinPath }) => [itemId, targetBinPath]));
  const groups = new Map(typeBinOrder.map((name) => [name, { entries: [], formats: new Map() }]));
  for (const entry of references) {
    if (!entry.attrs.ObjectURef && !entry.attrs.ObjectRef) throw new Error('Premiere panel item has no object reference');
    const [name, format] = assignments.get(idOf(resolve(entry))) ?? ['Others'];
    const group = groups.get(name);
    if (!format) group.entries.push(entry);
    else if (group.formats.has(format)) group.formats.get(format).push(entry);
    else group.formats.set(format, [entry]);
  }

  const occupied = new Map(project.children.filter((node) => node.attrs.ObjectUID)
    .map((node) => [node.attrs.ObjectUID.toLowerCase(), node]));
  const encoder = new TextEncoder();
  function target(path, entries, bins = []) {
    const name = path.at(-1);
    // Stable UUIDs give interrupted writes the same bytes when retried from the source.
    for (let salt = 0; ; salt++) {
      const hash = sha256();
      hash.update(encoder.encode(JSON.stringify(['TotalCollect type bin', idOf(root), path.join('/'), salt])));
      const hex = hash.hex();
      const variant = (8 | (Number.parseInt(hex[16], 16) & 3)).toString(16);
      const uid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      const existing = occupied.get(uid);
      if (existing && (existing.tag !== 'BinProjectItem' || binName(existing) !== name)) continue;
      return { name, uid, entries, bins };
    }
  }
  const targets = [];
  for (const [name, { entries, formats }] of groups) {
    if (!entries.length && !formats.size) continue;
    const bins = [...formats.keys()].sort().map((format) => target([name, format], formats.get(format)));
    targets.push(target([name], entries, bins));
  }
  const allTargets = targets.flatMap((top) => [top, ...top.bins]);
  const rootContainer = containerOf(root, resolve);
  const rootItems = children(rootContainer, 'Items');
  const counts = Object.fromEntries(targets.flatMap(({ name, entries, bins }) => [
    ...(entries.length ? [[name, entries.length]] : []), ...bins.map((bin) => [name + '/' + bin.name, bin.entries.length])]));
  const layoutOf = ({ entries, bins }) => ({ items: entries.length, bins: bins.map((bin) => ({ name: bin.name, ...layoutOf(bin) })) });
  const layout = layoutOf({ entries: [], bins: targets });
  const before = referenceCounts(references);
  const replaced = new Set();
  const matches = (items, wanted) => items.length === wanted.length && wanted.every(({ uid, entries, bins: inner }, index) => {
    const bin = resolve(items[index]);
    const current = children(containerOf(bin, resolve), 'Items');
    return bin?.attrs.ObjectUID === uid && current.length === inner.length + entries.length &&
      matches(current.slice(0, inner.length), inner) && entries.every((entry, i) => entry === current[inner.length + i]);
  });
  if (bins.length === allTargets.length && matches(rootItems, targets)) return { before, counts, layout, removedBins: 0, replaced };

  function replace(node, text) {
    replaced.add(node);
    patches.push({ start: node.offset, end: node.after, text });
  }
  for (const bin of bins) replace(bin, '');
  for (const container of containers) {
    if (container !== rootContainer && project.children.includes(container)) replace(container, '');
  }

  const binRows = (list) => list.map(({ uid }) => ({ attrs: { ObjectURef: uid } }));
  const newRootItems = itemList(binRows(targets), newline);
  const oldItems = child(rootContainer, 'Items');
  if (oldItems) replace(oldItems, newRootItems);
  else if (targets.length) {
    if (rootContainer?.end !== undefined) {
      patches.push({ start: rootContainer.end, end: rootContainer.end, text: `\t${newRootItems}${newline}\t\t` });
    } else if (rootContainer) {
      const attrs = xmlAttrs({ Version: '1', ...rootContainer.attrs });
      replace(rootContainer, `<ProjectItemContainer${attrs}>${newline}\t\t\t${newRootItems}${newline}\t\t</ProjectItemContainer>`);
    } else if (root.end !== undefined && !child(root, 'ProjectItemContainer')) {
      patches.push({ start: root.end, end: root.end,
        text: `\t<ProjectItemContainer Version="1">${newline}\t\t\t${newRootItems}${newline}\t\t</ProjectItemContainer>${newline}\t` });
    } else throw new Error('Premiere root ProjectItemContainer could not be updated');
  }

  const order = new Map([targets, ...targets.map((top) => top.bins)].flatMap((list) => list.map((bin, index) => [bin, index])));
  const binXml = allTargets.map((bin) => [bin, order.get(bin)]).map(([{ name, uid, entries, bins: inner }, index]) => [
    `\t<BinProjectItem ObjectUID="${uid}" ClassID="dbfd6653-24da-480e-a35e-ba45e9504e4b" Version="1">`,
    '\t\t<ProjectItem Version="1">',
    '\t\t\t<Node Version="1">',
    '\t\t\t\t<Properties Version="1">',
    `\t\t\t\t\t<project.icon.view.grid.order>${index}</project.icon.view.grid.order>`,
    '\t\t\t\t\t<Column.PropertyText.Label>BE.Prefs.LabelColors.7</Column.PropertyText.Label>',
    '\t\t\t\t</Properties>',
    '\t\t\t</Node>',
    `\t\t\t<Name>${name}</Name>`,
    '\t\t</ProjectItem>',
    '\t\t<ProjectItemContainer Version="1">',
    '\t\t\t' + itemList([...binRows(inner), ...entries], newline),
    '\t\t</ProjectItemContainer>',
    '\t</BinProjectItem>' + newline,
  ].join(newline)).join('');
  patches.push({ start: project.end, end: project.end, text: binXml });
  return { before, counts, layout, removedBins: bins.length, replaced };
}

export function parsePrproj(xmlString) {
  return parseProject(readXml(xmlString));
}

function parseProject(project) {
  const { root, resolve } = objectReferences(project);
  const binary = new Map();
  const objects = [...project.children];
  for (const node of objects) {
    if (node.attrs.BinaryHash && node.text.trim()) binary.set(node.attrs.BinaryHash, node.text);
    for (const nested of node.children) objects.push(nested);
  }

  const items = [];
  const claimed = new Set();
  const warnings = [];
  const timelineItems = [];
  const byMaster = new Map();
  const byMedia = new Map();
  const bySequence = new Map();
  function indexItem(index, object, item) {
    if (!object) return;
    const entries = index.get(object);
    if (entries) entries.push(item);
    else index.set(object, [item]);
  }
  const extras = { fonts: [], luts: [], mogrt: [], graphicsMedia: [], previews: [], scratch: [], unresolved: [] };
  const recognizedExtras = new Set();
  // A remixed music clip wraps an AudioClip, and plays a hidden sequence that holds the cut-up music.
  const sourceOf = (clip) => {
    const inner = child(clip, 'AudioClip') ?? clip;
    return resolve(child(child(inner, 'Clip') ?? inner, 'Source'));
  };
  const sequenceOf = (source) => resolve(child(child(source, 'SequenceSource') ?? source, 'Sequence'));
  const mediaOf = (source) => resolve(child(child(source, 'MediaSource') ?? source, 'Media'));
  const isMulticam = (node) => flag(properties(node), 'Source.Monitor.Multicam.Enabled');
  const sequenceNodes = project.children.filter((node) => node.tag === 'Sequence' && idOf(node));
  const sequenceById = new Map(sequenceNodes.map((node) => [idOf(node), node]));
  const sequenceGraph = new Map(sequenceNodes.map((node) => [node, {
    id: idOf(node), name: value(node, 'Name') ?? '', main: true, nestedIn: [], uses: [], tracks: [],
    ...(isMulticam(node) ? { multicam: true } : {}),
  }]));

  function describeItem({ id, name, binPath, master, clips, sequence, node }) {
    const sources = clips.map(sourceOf).filter(Boolean);
    const mediaSources = sources.map((source) => child(source, 'MediaSource') ?? source);
    const media = [...new Set(sources.map(mediaOf).filter(Boolean))];
    const proxies = [...new Set([
      ...mediaSources.map((source) => resolve(child(child(source, 'Content'), 'ProxyMedia'))),
      ...media.filter((entry) => flag(entry, 'IsProxy')),
    ].filter(Boolean))];
    const primary = media.filter((entry) => !proxies.includes(entry));
    for (const entry of [...media, ...proxies]) claimed.add(entry);
    const source = primary.find((entry) => describeMedia(entry).mediaPath) ?? primary[0];
    const { mediaPath, pathFields } = describeMedia(source);
    const title = value(source, 'Title') ?? name;
    const isSequence = Boolean(sequence) || node?.tag === 'SequenceProjectItem';
    const merged = flag(properties(sequence), 'BE.Sequence.IsMergedClip');
    const multicam = isMulticam(master) || isMulticam(sequence);
    if (multicam && sequenceGraph.has(sequence)) sequenceGraph.get(sequence).multicam = true;
    const isAEComp = Boolean(mediaPath && ae.test(mediaPath));
    const imageSequence = flag(source, 'IsImageSequence') || flag(source, 'ImageSequence')
      || (Boolean(mediaPath && still.test(mediaPath)) && !flag(source, 'Infinite')
        && [title, name, mediaPath].some((entry) => /\[\d+\s*-\s*\d+\]/.test(entry)));
    const isOffline = primary.some((entry) => child(entry, 'OfflineReason') || flag(entry, 'IsOffline'));
    let kind = 'other';
    if (flag(master, 'IsAdjustmentLayer') || clips.some((clip) => flag(clip, 'AdjustmentLayer'))) kind = 'adjustment-layer';
    else if (mediaPath && /\.(?:mogrt|aegraphic)$/i.test(mediaPath)) kind = 'mogrt';
    else if (merged) kind = 'merged';
    else if (multicam) kind = 'multicam';
    else if (isSequence) kind = 'sequence-main';
    else if (isAEComp) kind = 'ae-comp';
    else if (imageSequence || (mediaPath && still.test(mediaPath))) kind = 'still';
    else if (mediaPath && !child(source, 'VideoStream') && (child(source, 'AudioStream') || audio.test(mediaPath))) kind = 'audio';
    else if (mediaPath && !lut.test(mediaPath)) kind = 'video';

    const result = { id, name, binPath, kind, mediaPath, isSequence, pathFields };
    if (sequence) result.sequenceId = idOf(sequence);
    if (imageSequence) result.isImageSequence = true;
    if (isOffline) result.isOffline = true;
    if (isAEComp) {
      const suffix = '/' + basename(mediaPath);
      const compName = value(source, 'CompName') ?? (title.toLowerCase().endsWith(suffix.toLowerCase())
        ? title.slice(0, -suffix.length) : null);
      Object.assign(result, { isAEComp, aepPath: mediaPath, compName });
    }
    const proxy = proxies.find((entry) => describeMedia(entry).mediaPath);
    if (proxy) {
      const path = describeMedia(proxy);
      result.proxyPath = path.mediaPath;
      result.proxyPathFields = path.pathFields;
    }
    const additionalMedia = primary.filter((entry) => entry !== source).map(describeMedia)
      .filter((entry) => entry.mediaPath && entry.mediaPath !== mediaPath);
    if (additionalMedia.length) result.additionalMedia = additionalMedia;
    if (mediaPath && mogrt.test(mediaPath)) extras.mogrt.push({ path: mediaPath, itemId: id, evidence: 'Media/FilePath' });
    if (mediaPath && lut.test(mediaPath)) extras.luts.push({ path: mediaPath, itemId: id, evidence: 'Media/FilePath' });
    return { result, primary };
  }

  function scanExtras(node, owner, item) {
    const pending = [[node, '', false, false]];
    const seen = new Set();
    let graphic = false;
    let template = false;
    let templatePath = false;
    function record(path, evidence, inGraphics, inLumetri, role) {
      if (mogrt.test(path)) {
        template = templatePath = true;
        extras.mogrt.push({ path, ...owner, evidence });
      } else if (inLumetri && lut.test(path)) {
        extras.luts.push({ path, ...owner, evidence, ...(role ? { role } : {}) });
      } else if (inGraphics && /\.(?:aepx?|ai|avif|bmp|dpx|exr|gif|jpe?g|m4a|mov|mp[34]|mxf|png|psd|svg|tiff?|wav|webm|webp)$/i.test(path)) {
        extras.graphicsMedia.push({ path, ...owner, evidence });
      }
    }
    function readPayload(payload, evidence, inGraphics, inLumetri, role) {
      const pending = [payload];
      while (pending.length) {
        const data = pending.pop();
        if (typeof data === 'string') record(data, evidence, inGraphics, inLumetri, role);
        if (!data || typeof data !== 'object') continue;
        if (Array.isArray(data)) {
          for (const entry of data) pending.push(entry);
          continue;
        }
        const font = {};
        const fontRuns = new Map();
        for (const [key, entry] of Object.entries(data)) {
          const field = fontField(key);
          if (field && typeof entry === 'string') font[field] = entry;
          else if (field && Array.isArray(entry?.mParamValues)) {
            for (const pair of entry.mParamValues) {
              if (typeof pair?.[1] !== 'string') continue;
              if (!fontRuns.has(pair[0])) fontRuns.set(pair[0], {});
              fontRuns.get(pair[0])[field] = pair[1];
            }
          } else if (typeof entry === 'object' || /(?:path|file|media|lut|look)/i.test(key)) pending.push(entry);
        }
        for (const [key, field] of [['fontEditValue', 'postScriptName'], ['fontFamilyEditValue', 'family'], ['fontStyleEditValue', 'style']]) {
          if (typeof data[key] === 'string') font[field] = data[key];
        }
        for (const entry of [font, ...fontRuns.values()]) {
          if (entry.name || entry.family || entry.postScriptName) extras.fonts.push({ ...entry, ...owner, evidence });
        }
      }
    }
    while (pending.length) {
      const [current, trail, parentGraphics, parentLumetri, parentRole] = pending.pop();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      const tag = current.tag;
      const match = value(current, 'MatchName') ?? '';
      const isTemplate = /(?:mogrt|motiongraphicstemplate|aegraphic|blueprintvideocomponentchain|mgt(?:clip|media|properties))/i.test(tag)
        || match === 'AE.ADBE Capsule';
      const inGraphics = parentGraphics || isTemplate || /(?:EssentialGraphics|GraphicsMedia|GraphicAndType)/i.test(tag)
        || /^AE\.ADBE (?:Text|Shape)$/i.test(match);
      const inLumetri = parentLumetri || /lumetri/i.test(match) || /lumetri/i.test(tag);
      const label = tag + ' ' + (value(current, 'Name') ?? '');
      const role = /input[\s._]*lut/i.test(label) ? 'input' : /creative[\s._]*look/i.test(label) ? 'creative' : parentRole;
      const evidence = trail ? trail + '/' + tag : tag;
      if (isTemplate) template = true;
      if (inGraphics) graphic = true;
      const raw = (current.text.trim() || binary.get(current.attrs.BinaryHash) || '').trim();
      if (raw && !current.children.length) {
        if (/(?:path|filename|look|lut|value)$/i.test(tag) || isTemplate) record(raw, evidence, inGraphics, inLumetri, role);
        if (inLumetri && /(?:Keyframe|Value|PrivateData)/.test(tag)) {
          let texts = [raw];
          if (current.attrs.Encoding === 'base64') {
            try {
              const bytes = Uint8Array.from(atob(raw), (character) => character.charCodeAt(0));
              const wide = new TextDecoder('utf-16le');
              texts = [new TextDecoder().decode(bytes), wide.decode(bytes), wide.decode(bytes.subarray(1))];
            } catch { texts = []; }
          }
          for (const text of texts) {
            for (const [path] of text.matchAll(/(?:[A-Z]:[\\/]|\\\\|\/)[^\x00-\x1f\x7f"<>|,]*?\.(?:cube|look)\b/gi)) {
              record(path, evidence, false, true, role);
            }
          }
        }
        if (/^[{[]/.test(raw) || (current.attrs.Encoding === 'base64' && /Keyframe|Text|PrivateData|Value/i.test(tag))) {
          const payload = jsonPayload({ ...current, text: raw });
          if (payload) readPayload(payload, evidence, inGraphics, inLumetri, role);
        }
        if (tag === 'FormattedTextData' && current.attrs.Encoding === 'base64') {
          let bytes;
          try { bytes = Uint8Array.from(atob(raw), (character) => character.charCodeAt(0)); } catch { continue; }
          const view = new DataView(bytes.buffer);
          for (let offset = 8; offset + 4 < bytes.length; offset += 4) {
            const length = view.getUint32(offset, true);
            if (length < 4 || length > 127 || bytes[offset + 4 + length] !== 0) continue;
            const name = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 4 + length));
            if (/^[A-Za-z][\w.]*-[\w.-]+$/.test(name)) extras.fonts.push({ postScriptName: name, ...owner, evidence });
          }
        }
      }
      const font = Object.fromEntries(current.children.map((entry) => [fontField(entry.tag), entry.text.trim()])
        .filter(([field, name]) => field && name));
      if (font.name || font.family || font.postScriptName) extras.fonts.push({ ...font, ...owner, evidence });
      for (const entry of current.children) {
        if (/Transition/.test(entry.tag)) continue;
        const isRef = entry.attrs.ObjectRef || entry.attrs.ObjectURef;
        if (!isRef || /^(?:Components?|Param|BlockVectorItem)$/.test(entry.tag)
          || /Mogrt|GraphicsMedia|MotionGraphicsTemplate|EssentialGraphics|BlueprintVideoComponentChain/.test(entry.tag)
          || (inGraphics && /^(?:Media|Source|ReplacementMedia)$/.test(entry.tag))) {
          const target = resolve(entry);
          pending.push([target, evidence === tag ? tag : trail + '/' + tag, inGraphics, inLumetri, role]);
        }
      }
      recognizedExtras.add(current);
    }
    if (template && !templatePath && !mogrt.test(item?.mediaPath ?? '')) {
      extras.unresolved.push({ kind: 'mogrt', ...owner, evidence: node.tag, reason: 'Template marker with no source .mogrt path' });
    }
    if (item && item.kind !== 'adjustment-layer' && (template || (graphic && item.kind === 'other'))) {
      item.kind = template ? 'mogrt' : 'graphics';
    }
    return template ? 'mogrt' : graphic ? 'graphics' : undefined;
  }
  function visit(node, binPath, ancestors) {
    const item = child(node, 'ProjectItem');
    const name = value(item, 'Name') ?? value(node, 'Name') ?? '';
    const id = idOf(node) ?? value(child(item, 'Node'), 'ID') ?? null;
    if (node.tag === 'BinProjectItem' || node.tag === 'RootProjectItem') {
      const tree = { id, name, children: [] };
      if (ancestors.has(node)) {
        warnings.push('Cyclic bin reference ' + id);
        return tree;
      }
      ancestors.add(node);
      const path = node === root ? binPath : [...binPath, name];
      const entries = children(containerOf(node, resolve), 'Items');
      for (const entry of entries) {
        const target = resolve(entry);
        if (!target) warnings.push('Unresolved project item ' + (entry.attrs.ObjectURef ?? entry.attrs.ObjectRef));
        else {
          const bin = visit(target, path, ancestors);
          if (bin) tree.children.push(bin);
        }
      }
      ancestors.delete(node);
      return tree;
    }

    const master = resolve(child(node, 'MasterClip'));
    const clips = children(master, 'Clips').map(resolve).filter(Boolean);
    const sequence = resolve(child(node, 'Sequence')) ?? clips.map((clip) => sequenceOf(sourceOf(clip))).find(Boolean);
    const { result, primary } = describeItem({ id, name, binPath, master, clips, sequence, node });
    indexItem(byMaster, master, result);
    indexItem(bySequence, sequence, result);
    for (const media of primary) indexItem(byMedia, media, result);
    scanExtras(master, { itemId: id }, result);
    items.push(result);
  }

  const bins = visit(root, [], new Set());
  function audioMuted(track) {
    const chain = resolve(child(child(track, 'ComponentOwner'), 'Components'));
    for (const entry of children(child(chain, 'ComponentChain'), 'Components')) {
      const component = child(child(resolve(entry), 'AudioComponent'), 'Component');
      for (const paramRef of children(component, 'Params')) {
        const param = resolve(paramRef);
        if (value(param, 'Name') !== 'Mute') continue;
        const enabled = value(param, 'StartKeyframe')?.split(',')[1] ?? value(param, 'CurrentValue');
        if (/^(true|1)$/i.test(enabled ?? '')) return true;
      }
    }
    return false;
  }
  for (const [sequence, graph] of sequenceGraph) {
    graph.name ||= bySequence.get(sequence)?.[0].name ?? '';
    const sequenceId = graph.id;
    scanExtras(child(sequence, 'ComponentOwner'), { sequenceId });
    for (const groupRef of children(sequence, 'TrackGroups')) {
      const group = resolve(child(groupRef, 'Second') ?? groupRef);
      const trackType = { VideoTrackGroup: 'video', AudioTrackGroup: 'audio', DataTrackGroup: 'data' }[group?.tag];
      if (!trackType) {
        if (!group) warnings.push('Unresolved track group in sequence ' + sequenceId);
        continue;
      }
      scanExtras(child(group, 'ComponentOwner'), { sequenceId });
      const trackRefs = children(child(group, 'TrackGroup') ?? group, 'Tracks');
      for (const [index, trackRef] of trackRefs.entries()) {
        const track = resolve(trackRef);
        const container = child(track, 'DataClipTrack') ?? track;
        const clipTrack = child(container, 'ClipTrack') ?? container;
        const state = child(clipTrack, 'Track') ?? clipTrack;
        const trackIndex = Number(trackRef.attrs.Index ?? value(state, 'Index') ?? index);
        const audioTrack = child(track, 'AudioTrack');
        const muted = flag(state, 'IsMuted') || flag(audioTrack, 'IsMuted') || flag(audioTrack, 'MutedBySolo') || audioMuted(audioTrack);
        const locked = flag(state, 'IsLocked');
        if (!track) warnings.push('Unresolved track in sequence ' + sequenceId);
        const owner = { sequenceId, trackType, trackIndex };
        graph.tracks.push({ id: idOf(track), trackType, trackIndex, muted, locked });
        scanExtras(child(track, 'ComponentOwner'), owner);
        scanExtras(child(audioTrack, 'ComponentOwner'), owner);
        for (const [position, itemRef] of children(child(clipTrack, 'ClipItems'), 'TrackItems').entries()) {
          const trackItem = resolve(itemRef);
          if (!trackItem) {
            warnings.push('Unresolved track item in sequence ' + sequenceId);
            continue;
          }
          if (/Transition/.test(trackItem.tag)) continue;
          const clipItem = child(child(trackItem, 'DataClipTrackItem') ?? trackItem, 'ClipTrackItem') ?? trackItem;
          const sub = resolve(child(clipItem, 'SubClip'));
          const clip = resolve(child(sub, 'Clip'));
          const master = resolve(child(sub, 'MasterClip'));
          const source = sourceOf(clip);
          const media = mediaOf(source);
          let matches = byMaster.get(master) ?? byMedia.get(media);
          const nested = sequenceOf(source) ?? sequenceById.get(matches?.[0].sequenceId);
          const nestedGraph = sequenceGraph.get(nested);
          matches ??= bySequence.get(nested);
          let item = matches?.[0];
          if (nestedGraph && nested !== sequence && !nestedGraph.nestedIn.includes(sequenceId)) {
            nestedGraph.main = false;
            nestedGraph.nestedIn.push(sequenceId);
          }
          const trackItemId = idOf(trackItem) ?? `${sequenceId}:${trackType}:${trackIndex}:${position}`;
          const reference = { ...owner, trackItemId };
          const graphicsKind = scanExtras(trackItem, reference);
          if (!item || (media && !claimed.has(media))) {
            const name = value(sub, 'Name') ?? value(master, 'Name') ?? '';
            const id = 'timeline:' + trackItemId;
            item = describeItem({ id, name, binPath: [], master, clips: [clip], sequence: nested }).result;
            timelineItems.push(item);
            matches = [item];
            if (!sub && !graphicsKind) warnings.push('Track item without a SubClip: ' + trackItemId);
          }
          if (flag(clip, 'AdjustmentLayer')) {
            for (const match of matches) match.kind = 'adjustment-layer';
          } else if (graphicsKind) {
            for (const match of matches) {
              if (match.kind !== 'adjustment-layer' && (graphicsKind === 'mogrt' || match.kind === 'other')) {
                match.kind = graphicsKind;
              }
            }
          }
          const trackState = child(clipItem, 'TrackItem');
          const disabled = [clipItem, trackState].some((node) => flag(node, 'IsMuted') || flag(node, 'Disabled')
            || flag(node, 'IsDisabled') || /^(?:false|0)$/i.test(value(node, 'Enabled') ?? value(node, 'IsEnabled') ?? ''));
          // Only a per-placement selection can choose the view. Source Monitor's flag identifies the source.
          const selectedTrack = value(clipItem, 'MulticamAngle') ?? value(clip, 'MulticamAngle');
          const angle = nestedGraph?.multicam && trackType === 'video' && /^\d+$/.test(selectedTrack ?? '')
            ? Number(selectedTrack) : undefined;
          graph.uses.push({ itemId: item.id, trackType, trackIndex, trackItemId, muted, locked, disabled,
            ...(master ? { masterClipId: idOf(master) } : {}), ...(media ? { mediaId: idOf(media) } : {}),
            ...(nestedGraph ? { sequenceId: nestedGraph.id } : {}), ...(angle !== undefined ? { angle } : {}) });
        }
      }
    }
  }
  for (const item of [...items, ...timelineItems]) {
    if (item.kind === 'sequence-main' && sequenceGraph.get(sequenceById.get(item.sequenceId))?.main === false) {
      item.kind = 'sequence-nested';
    }
  }
  const knownTemplates = new Set(extras.mogrt.map(({ path }) => path));
  for (const node of objects) {
    const path = node.text.trim();
    if (/^(?:Audio|Video)PreviewLocation\d*$/.test(node.tag) && path && !/^(?:SameAsProject|MyDocuments)$/i.test(path)) {
      extras.scratch.push({ path, evidence: node.tag });
    }
    if ((cachePath.test(node.tag) || fields.includes(node.tag)) && cacheFile.test(path)) {
      extras.previews.push({ path: node.tag === 'RelativePath' ? decodeRelativePath(path) : path, evidence: node.tag });
    }
    if (!recognizedExtras.has(node) && (/(?:mogrt|motiongraphicstemplate)/i.test(node.tag) || (mogrt.test(path) && !knownTemplates.has(path))
      || /lumetri/i.test(value(node, 'MatchName') ?? node.tag))) scanExtras(node, {});
  }
  const mediaObjects = project.children.filter((entry) => entry.tag === 'Media' && idOf(entry));
  const pathFieldCounts = Object.fromEntries(fields.map((field) =>
    [field, mediaObjects.filter((entry) => child(entry, field)).length]));
  // Private sequence media can lack a panel item (for example, merged clip sources).
  const unassignedMedia = mediaObjects.filter((entry) => !claimed.has(entry))
    .map((entry) => ({ id: idOf(entry), name: value(entry, 'Title'), ...describeMedia(entry) }))
    .filter((entry) => entry.mediaPath);
  return { bins, items, timelineItems, sequences: [...sequenceGraph.values()], extras, pathFieldCounts, unassignedMedia, warnings };
}
