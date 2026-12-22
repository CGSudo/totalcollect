function archive(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder();
  const fourcc = (offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const decode = ({ start, end }) => utf8.decode(bytes.subarray(start, end)).replace(/\0+$/, '');

  function* chunks(start, end, parent) {
    while (start < end) {
      if (end - start < 8) throw new Error('Truncated AEP chunk header at ' + start);
      const id = fourcc(start);
      const size = data.getUint32(start + 4);
      const payload = start + 8;
      const stop = payload + size;
      const next = stop + (size & 1);
      const group = id === 'LIST' || id === 'RIFX';
      if (next > end || (group && size < 4)) throw new Error('Invalid AEP chunk ' + id + ' at ' + start);
      yield { id, type: group ? fourcc(payload) : null, offset: start, size, parent,
        start: payload + (group ? 4 : 0), end: stop, next };
      start = next;
    }
  }
  const root = chunks(0, bytes.length).next().value;
  if (root?.id !== 'RIFX' || root.type !== 'Egg!') throw new Error('Expected RIFX Egg! AEP');
  // Files can append an XMP packet after the declared RIFX payload.
  const children = (node) => chunks(node.start, node.end, node);
  const top = [...children(root)];
  return { children, top, decode, root };
}

function* footageChunks({ children, top }) {
  const pending = [...top];
  while (pending.length) {
    const chunk = pending.pop();
    if (chunk.type === 'LRdr' || chunk.type === 'btdk') continue;
    yield chunk;
    if (!chunk.type) continue;
    try {
      pending.push(...children(chunk));
    } catch {
      // Some proprietary LIST payloads are opaque rather than RIFF children.
    }
  }
}

export function verifyAepStructure(bytes) {
  const aep = archive(bytes);
  const { root, decode } = aep;
  const trailer = new TextDecoder().decode(bytes.subarray(root.end));
  if (root.next !== root.end || (bytes.length > root.end
    && !/^<\?xpacket\s+begin=[^?]*\?>\s*<[\s\S]*<\?xpacket\s+end=["'][rw]["']\s*\?>\s*$/.test(trailer))) {
    throw new Error('AEP RIFX root size or XMP trailer is inconsistent');
  }
  const footage = [];
  const warnings = readFootage(aep).warnings.filter((warning) => !warning.startsWith('No LIST:Fold'));
  for (const chunk of footageChunks(aep)) {
    if (chunk.id !== 'alas' || chunk.parent?.type !== 'Als2') continue;
    try {
      const alias = JSON.parse(decode(chunk));
      if (typeof alias?.fullpath !== 'string' || !alias.fullpath) throw new Error('Missing fullpath');
      footage.push({ fullpath: alias.fullpath, isFolderTarget: alias.target_is_folder === true });
    } catch (error) {
      warnings.push('Invalid footage alias at ' + chunk.start + ' (' + error.message + ')');
    }
  }
  return { footage, warnings: [...new Set(warnings)] };
}

export function parseAep(bytes) {
  const aep = archive(bytes);
  const { children, top, decode } = aep;
  const fonts = new Map();
  const textChunks = top.map((chunk) => ({ chunk, textLayer: false }));
  while (textChunks.length) {
    const { chunk, textLayer } = textChunks.pop();
    if (chunk.type === 'btdk' && textLayer) {
      // The COS font dictionary lives in raw LIST:btdk bytes, not nested RIFF chunks.
      const payload = decode(chunk);
      for (const [, raw] of payload.matchAll(/\/99\s+\/CoolTypeFont\s+\/0\s*<<\s*\/0\s*\(([^()]+)\)/g)) {
        const name = raw.replace(/^\uFFFD{1,2}/, '').replace(/\0/g, '');
        if (/^[A-Za-z0-9_.-]+$/.test(name) && name !== 'AdobeInvisFont') {
          fonts.set(name, { postScriptName: name, evidence: 'LIST:btds/LIST:btdk CoolTypeFont', offset: chunk.start });
        }
      }
    } else if (chunk.id === 'fnam' && textLayer) {
      const name = decode(chunk).replace(/^Utf8[\0\s]*/, '').trim();
      if (/^[\p{L}\p{N}][\p{L}\p{N} ._-]{1,126}$/u.test(name)) {
        fonts.set(name, { name, evidence: 'LIST:btds/fnam', offset: chunk.start });
      }
    } else if (chunk.type && chunk.type !== 'LRdr' && chunk.type !== 'btdk') {
      try {
        for (const nested of children(chunk)) textChunks.push({ chunk: nested, textLayer: textLayer || chunk.type === 'btds' });
      } catch {
        // Some proprietary LIST payloads are opaque rather than RIFF children.
      }
    }
  }
  const result = readFootage(aep);
  let expressions = false;
  for (const chunk of footageChunks(aep)) {
    if (chunk.type || chunk.id === 'alas') continue;
    if (/\$\s*\.\s*evalFile\b|["'](?:file:\/|[a-z]:[\\/]|\\\\|\/(?!\/))[^"'\r\n\0]+["']/i.test(decode(chunk))) {
      expressions = true;
      break;
    }
  }
  return { ...result, fonts: [...fonts.values()], expressions };
}

function readFootage({ children, top, decode }, visit = () => {}) {
  const folders = { name: 'Root', children: [] };
  const footage = [];
  const warnings = [];
  const fold = top.find((node) => node.type === 'Fold');
  if (!fold) return { folders, footage, warnings: ['No LIST:Fold Project panel'] };

  function readAliases(pin, name, aeFolderPath) {
    const pending = [[pin, children(pin)]];
    while (pending.length) {
      const [group, iter] = pending.at(-1);
      const { value: chunk, done } = iter.next();
      if (done) pending.pop();
      else if (chunk.type === 'LRdr') continue;
      else if (chunk.type !== null) pending.push([chunk, children(chunk)]);
      else if (group.type === 'Als2' && chunk.id === 'alas') {
        let alias;
        try {
          alias = JSON.parse(decode(chunk));
        } catch {
          warnings.push('Invalid alas JSON at ' + chunk.start);
          continue;
        }
        if (typeof alias?.fullpath !== 'string' || !alias.fullpath) {
          warnings.push('Missing alas fullpath at ' + chunk.start);
          continue;
        }
        const fullpath = alias.fullpath;
        const isFolderTarget = alias.target_is_folder === true;
        const displayName = name || fullpath.split(/[\\/]/).filter(Boolean).at(-1);
        const entry = { name: displayName, aeFolderPath, fullpath, isFolderTarget,
          ...(alias.platform === undefined ? {} : { platform: alias.platform }) };
        if (/\[\d+\s*-\s*\d+\]/.test(displayName)) entry.isSequence = true;
        const { ascendcount_base, ascendcount_target } = alias;
        if (Number.isInteger(ascendcount_base) && Number.isInteger(ascendcount_target)) {
          entry.relativeHint = { ascendcount_base, ascendcount_target };
        }
        footage.push(entry);
        visit(alias, chunk, entry);
      }
    }
  }

  const pending = [{ iter: children(fold), folder: folders, path: [] }];
  while (pending.length) {
    const { iter, folder, path } = pending.at(-1);
    const { value: chunk, done } = iter.next();
    if (done) {
      pending.pop();
      continue;
    }
    if (chunk.type !== 'Item') continue;
    const item = [...children(chunk)];
    const nameChunk = item.find((entry) => entry.id === 'Utf8');
    const name = nameChunk ? decode(nameChunk) : '';
    const subfolder = item.find((entry) => entry.type === 'Sfdr');
    if (subfolder) {
      const branch = { name, children: [] };
      folder.children.push(branch);
      pending.push({ iter: children(subfolder), folder: branch, path: [...path, name] });
    }
    for (const pin of item.filter((entry) => entry.type === 'Pin ')) readAliases(pin, name, path);
  }
  return { folders, footage, warnings };
}

// After Effects locates moved footage with these counts and refuses aliases without them ("missing key").
// base = path parts from the common ancestor down to the .aep; target = parts down to the footage, +1 for folders.
export function ascendCounts(aepPath, targetPath, isFolder) {
  const parts = (path) => String(path).split(/[\\/]+/).filter(Boolean);
  const a = parts(aepPath);
  const b = parts(targetPath);
  const fold = /^[a-z]:$/i.test(a[0] ?? '') || /^[a-z]:$/i.test(b[0] ?? '');
  let common = 0;
  while (common < a.length - 1 && common < b.length
    && (fold ? a[common].toLowerCase() === b[common].toLowerCase() : a[common] === b[common])) common++;
  if (!common) return null;
  return { ascendcount_base: a.length - common, ascendcount_target: b.length - common + (isFolder ? 1 : 0) };
}

export function rewriteAep(bytes, resolvePath, aepPath) {
  const encoder = new TextEncoder();
  const edits = [];
  const sizes = new Map();
  let delta = 0;
  const linked = new Set();
  const { warnings } = readFootage(archive(bytes), (alias, chunk, entry) => {
    const path = resolvePath(alias.fullpath, entry);
    if (!path) return;
    linked.add(path);
    // Keep the keys (After Effects requires them); update the values when the new location is known.
    const counts = aepPath ? ascendCounts(aepPath, path, alias.target_is_folder === true) : null;
    const before = JSON.stringify(alias);
    alias.fullpath = path;
    if (counts) {
      if ('ascendcount_base' in alias) alias.ascendcount_base = counts.ascendcount_base;
      if ('ascendcount_target' in alias) alias.ascendcount_target = counts.ascendcount_target;
    }
    if (JSON.stringify(alias) === before) return;
    const json = encoder.encode(JSON.stringify(alias));
    let terminator = chunk.end;
    while (terminator > chunk.start && bytes[terminator - 1] === 0) terminator--;
    const size = json.length + chunk.end - terminator;
    const replacement = new Uint8Array(8 + size + (size & 1));
    replacement.set(bytes.subarray(chunk.offset, chunk.offset + 4));
    new DataView(replacement.buffer).setUint32(4, size);
    replacement.set(json, 8);
    const difference = replacement.length - (chunk.next - chunk.offset);
    delta += difference;
    for (let parent = chunk.parent; parent; parent = parent.parent) {
      sizes.set(parent, (sizes.get(parent) ?? parent.size) + difference);
    }
    edits.push({ start: chunk.offset, end: chunk.next, bytes: replacement });
  });
  if (!edits.length) return { bytes, linked, warnings };
  for (const [chunk, size] of sizes) {
    if (size > 0xffffffff) throw new Error('AEP chunk exceeds the RIFX size limit');
    const field = new Uint8Array(4);
    new DataView(field.buffer).setUint32(0, size);
    edits.push({ start: chunk.offset + 4, end: chunk.offset + 8, bytes: field });
  }
  const output = new Uint8Array(bytes.length + delta);
  let start = 0;
  let at = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    output.set(bytes.subarray(start, edit.start), at);
    at += edit.start - start;
    output.set(edit.bytes, at);
    at += edit.bytes.length;
    start = edit.end;
  }
  // Includes the trailing XMP packet, which is outside the RIFX size.
  output.set(bytes.subarray(start), at);
  return { bytes: output, linked, warnings };
}
