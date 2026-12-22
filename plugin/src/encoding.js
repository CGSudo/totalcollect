// esbuild injects these names for UXP hosts without the browser text codecs.
const macRoman = '\u00c4\u00c5\u00c7\u00c9\u00d1\u00d6\u00dc\u00e1\u00e0\u00e2\u00e4\u00e3\u00e5\u00e7\u00e9\u00e8'
  + '\u00ea\u00eb\u00ed\u00ec\u00ee\u00ef\u00f1\u00f3\u00f2\u00f4\u00f6\u00f5\u00fa\u00f9\u00fb\u00fc'
  + '\u2020\u00b0\u00a2\u00a3\u00a7\u2022\u00b6\u00df\u00ae\u00a9\u2122\u00b4\u00a8\u2260\u00c6\u00d8'
  + '\u221e\u00b1\u2264\u2265\u00a5\u00b5\u2202\u2211\u220f\u03c0\u222b\u00aa\u00ba\u03a9\u00e6\u00f8'
  + '\u00bf\u00a1\u00ac\u221a\u0192\u2248\u2206\u00ab\u00bb\u2026\u00a0\u00c0\u00c3\u00d5\u0152\u0153'
  + '\u2013\u2014\u201c\u201d\u2018\u2019\u00f7\u25ca\u00ff\u0178\u2044\u20ac\u2039\u203a\ufb01\ufb02'
  + '\u2021\u00b7\u201a\u201e\u2030\u00c2\u00ca\u00c1\u00cb\u00c8\u00cd\u00ce\u00cf\u00cc\u00d3\u00d4'
  + '\uf8ff\u00d2\u00da\u00db\u00d9\u0131\u02c6\u02dc\u00af\u02d8\u02d9\u02da\u00b8\u02dd\u02db\u02c7';

function utf8(bytes) {
  let text = '';
  for (let at = 0; at < bytes.length;) {
    const lead = bytes[at++];
    if (lead < 128) {
      text += String.fromCharCode(lead);
      continue;
    }
    const length = lead < 194 || lead > 244 ? 0 : lead < 224 ? 2 : lead < 240 ? 3 : 4;
    let code = lead & (127 >>> length);
    let remaining = length - 1;
    const lo = lead === 224 ? 160 : lead === 240 ? 144 : 128;
    const hi = lead === 237 ? 159 : lead === 244 ? 143 : 191;
    for (; remaining > 0; remaining--) {
      const next = bytes[at];
      const first = remaining === length - 1;
      if (!(next >= (first ? lo : 128) && next <= (first ? hi : 191))) break;
      at++;
      code = (code << 6) | (next & 63);
    }
    text += length && remaining === 0 ? String.fromCodePoint(code) : '\ufffd';
  }
  return text;
}

export const TextDecoder = globalThis.TextDecoder ?? class {
  constructor(encoding = 'utf-8') { this.encoding = encoding; }
  decode(bytes) {
    if (this.encoding === 'utf-8') return utf8(bytes).replace(/^\ufeff/, '');
    let text = '';
    if (this.encoding === 'macintosh') {
      for (const byte of bytes) text += byte < 128 ? String.fromCharCode(byte) : macRoman[byte - 128];
      return text;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      text += String.fromCharCode(view.getUint16(i, this.encoding === 'utf-16le'));
    }
    return (text + (bytes.length & 1 ? '\ufffd' : '')).replace(/^\ufeff/, '')
      .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (value) => value.length === 2 ? value : '\ufffd');
  }
};

export const TextEncoder = globalThis.TextEncoder ?? class {
  encode(text) {
    const bytes = new Uint8Array(text.length * 3);
    let at = 0;
    for (const character of text) {
      let code = character.codePointAt(0);
      if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
      if (code < 128) bytes[at++] = code;
      else {
        if (code < 0x800) bytes[at++] = 192 | (code >>> 6);
        else {
          if (code < 0x10000) bytes[at++] = 224 | (code >>> 12);
          else {
            bytes[at++] = 240 | (code >>> 18);
            bytes[at++] = 128 | ((code >>> 12) & 63);
          }
          bytes[at++] = 128 | ((code >>> 6) & 63);
        }
        bytes[at++] = 128 | (code & 63);
      }
    }
    return bytes.subarray(0, at);
  }
};

export const atob = globalThis.atob ?? ((text) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let encoded = text.replace(/[\t\n\f\r ]/g, '');
  if (encoded.length % 4 === 0) encoded = encoded.replace(/={1,2}$/, '');
  if (encoded.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(encoded)) throw new Error('Invalid base64');
  let decoded = '';
  let bits = 0;
  let value = 0;
  for (const char of encoded) {
    value = (value << 6) | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      decoded += String.fromCharCode((value >>> bits) & 255);
    }
  }
  return decoded;
});
