// RFC 1951/1952. The UXP runtime has no documented zlib module.
const invalid = () => { throw new Error('Invalid or unsupported DEFLATE data'); };
const lengths = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function huffman(widths) {
  const count = new Uint16Array(16);
  const next = new Uint16Array(16);
  const max = Math.max(...widths, 0);
  const table = new Uint16Array(1 << max);
  for (const width of widths) if (width) count[width]++;
  for (let i = 1; i <= max; i++) {
    next[i] = (next[i - 1] + count[i - 1]) << 1;
    if (next[i] + count[i] > 1 << i) invalid();
  }
  for (let symbol = 0; symbol < widths.length; symbol++) {
    const width = widths[symbol];
    if (!width) continue;
    let code = next[width]++;
    let reversed = 0;
    for (let i = 0; i < width; i++, code >>>= 1) reversed = (reversed << 1) | (code & 1);
    for (let i = reversed; i < table.length; i += 1 << width) table[i] = (symbol << 4) | width;
  }
  return { max, table };
}

const fixed = [
  huffman(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)),
  huffman(Array(32).fill(5)),
];

export function inflateRaw(bytes, limit) {
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 256 * 1024 * 1024) {
    throw new Error('Project exceeds the DEFLATE scan limit');
  }
  const out = new Uint8Array(limit);
  let bit = 0;
  let size = 0;
  const peek = (width) => {
    const at = bit >>> 3;
    return ((bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)) >>> (bit & 7)) & ((1 << width) - 1);
  };
  function advance(width) {
    bit += width;
    if (bit > bytes.length * 8) invalid();
  }
  function read(width) {
    const value = peek(width);
    advance(width);
    return value;
  }
  function symbol({ max, table }) {
    const value = table[peek(max)];
    if (!value) invalid();
    advance(value & 15);
    return value >>> 4;
  }
  function dynamic() {
    const literals = read(5) + 257;
    const distances = read(5) + 1;
    const count = read(4) + 4;
    if (literals > 286) invalid();
    const alphabet = Array(19).fill(0);
    for (let i = 0; i < count; i++) alphabet[order[i]] = read(3);
    const codes = huffman(alphabet);
    const widths = [];
    while (widths.length < literals + distances) {
      const value = symbol(codes);
      if (value < 16) widths.push(value);
      else {
        if (value === 16 && !widths.length) invalid();
        const repeated = value === 16 ? widths.at(-1) : 0;
        const run = value === 16 ? read(2) + 3 : value === 17 ? read(3) + 3 : read(7) + 11;
        for (let i = 0; i < run; i++) widths.push(repeated);
      }
    }
    if (widths.length !== literals + distances || !widths[256]) invalid();
    return [huffman(widths.slice(0, literals)), huffman(widths.slice(literals))];
  }
  let last;
  do {
    last = read(1);
    const kind = read(2);
    if (!kind) {
      advance((8 - (bit & 7)) & 7);
      const length = read(16);
      if ((length ^ read(16)) !== 0xffff || size + length > limit) invalid();
      const at = bit >>> 3;
      advance(length * 8);
      out.set(bytes.subarray(at, at + length), size);
      size += length;
      continue;
    }
    if (kind === 3) invalid();
    const [literal, distance] = kind === 1 ? fixed : dynamic();
    for (let code = symbol(literal); code !== 256; code = symbol(literal)) {
      if (code < 256) {
        if (size === limit) invalid();
        out[size++] = code;
        continue;
      }
      const index = code - 257;
      if (index >= lengths.length) invalid();
      const length = lengths[index] + read(index < 8 || index === 28 ? 0 : (index >>> 2) - 1);
      const slot = symbol(distance);
      if (slot > 29) invalid();
      const extra = slot < 4 ? 0 : (slot >>> 1) - 1;
      const back = (slot < 4 ? slot + 1 : ((2 + (slot & 1)) << extra) + 1) + read(extra);
      if (back > size || size + length > limit) invalid();
      for (let i = 0; i < length; i++, size++) out[size] = out[size - back];
    }
  } while (!last);
  if (Math.ceil(bit / 8) !== bytes.length) invalid();
  return out.subarray(0, size);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ -1) >>> 0;
}

export function gunzip(bytes) {
  const end = bytes.length - 8;
  if (end < 10 || bytes[0] !== 31 || bytes[1] !== 139 || bytes[2] !== 8 || bytes[3] & 224) {
    throw new Error('Expected a gzip-compressed Premiere project');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = bytes[3];
  let at = 10;
  if (flags & 4) at += 2 + view.getUint16(at, true);
  for (const flag of [8, 16]) if (flags & flag) while (at < end && bytes[at++] !== 0) { /* skip field */ }
  if (flags & 2) at += 2;
  if (at >= end) invalid();
  const size = view.getUint32(end + 4, true);
  const data = inflateRaw(bytes.subarray(at, end), size);
  if (data.length !== size || crc32(data) !== view.getUint32(end, true)) throw new Error('Gzip checksum mismatch');
  return data;
}

export function gzip(bytes) {
  // Stored DEFLATE blocks keep the writer small and produce a standard gzip stream.
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(18 + blocks * 5 + bytes.length);
  out.set([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]);
  const view = new DataView(out.buffer);
  let at = 10;
  for (let i = 0; i < blocks; i++) {
    const chunk = bytes.subarray(i * 65535, (i + 1) * 65535);
    out[at] = Number(i === blocks - 1);
    view.setUint16(at + 1, chunk.length, true);
    view.setUint16(at + 3, chunk.length ^ 0xffff, true);
    out.set(chunk, at + 5);
    at += 5 + chunk.length;
  }
  view.setUint32(at, crc32(bytes), true);
  view.setUint32(at + 4, bytes.length, true);
  return out;
}
