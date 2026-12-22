const styleWords = new Set('thin hairline extralight ultralight light semilight demilight extra ultra semi demi book regular normal medium semibold demibold bold extrabold ultrabold black heavy extrablack ultrablack condensed semicondensed extracondensed compressed narrow semiexpanded expanded extended wide italic oblique variable'.split(' '));
// Many families register each weight as a family of its own: "Helvetica Light" belongs with "Helvetica".
export function familyRoot(name) {
  const words = name.split(' ');
  while (words.length > 1 && styleWords.has(words.at(-1))) words.pop();
  return words.join(' ');
}

// OpenType name records are relative to a face's name table, even in a collection.
export function fontNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at) => view.getUint16(at);
  const u32 = (at) => view.getUint32(at);
  const names = [];
  if (bytes.length < 12) return names;
  const collection = u32(0) === 0x74746366; // ttcf
  const faces = collection ? u32(8) : 1;
  if (collection && faces > (bytes.length - 12) / 4) return names;
  const utf16 = new TextDecoder('utf-16be');
  const roman = new TextDecoder('macintosh');
  for (let index = 0; index < faces; index++) {
    const face = collection ? u32(12 + index * 4) : 0;
    if (face + 12 > bytes.length || ![0x10000, 0x4f54544f, 0x74727565].includes(u32(face))) continue;
    const tables = u16(face + 4);
    if (face + 12 + tables * 16 > bytes.length) continue;
    for (let table = face + 12; table < face + 12 + tables * 16; table += 16) {
      if (u32(table) !== 0x6e616d65) continue; // name
      const start = u32(table + 8);
      const end = start + u32(table + 12);
      if (end > bytes.length || start + 6 > end) break;
      const count = u16(start + 2);
      const storage = start + u16(start + 4);
      if (start + 6 + count * 12 > storage || storage > end) break;
      const localized = new Map();
      for (let record = start + 6; record < start + 6 + count * 12; record += 12) {
        const platform = u16(record);
        const encoding = u16(record + 2);
        const id = u16(record + 6);
        const length = u16(record + 8);
        const at = storage + u16(record + 10);
        if (at + length > end || ![1, 2, 4, 6, 16, 17].includes(id)) continue;
        const decoder = platform === 0 || (platform === 3 && [0, 1, 10].includes(encoding)) ? utf16
          : platform === 1 && encoding === 0 ? roman : null;
        if (!decoder) continue;
        const name = decoder.decode(bytes.subarray(at, at + length)).trim();
        if (!name) continue;
        const locale = `${platform}:${encoding}:${u16(record + 4)}`;
        if (!localized.has(locale)) localized.set(locale, {});
        localized.get(locale)[id] = name;
      }
      for (const entries of localized.values()) {
        const { 1: legacyFamily, 2: legacyStyle, 4: name, 6: postScriptName } = entries;
        names.push({ name, postScriptName, family: entries[16] ?? legacyFamily, style: entries[17] ?? legacyStyle,
          legacyFamily, legacyStyle });
      }
      break;
    }
  }
  return names;
}
