// Writes THIRD-PARTY.md: every package inside the exe and the installer, with its licence text.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const found = new Map();
for (const [folder, product] of [['engine', 'TotalCollect.exe'], ['setup', 'Setup']]) {
  const manifest = join(root, folder, 'Cargo.toml');
  if (!existsSync(manifest)) continue;
  const result = spawnSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc', '--manifest-path', manifest],
    { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.status !== 0) throw new Error('cargo metadata failed for ' + folder + '\n' + result.stderr);
  const { packages, resolve } = JSON.parse(result.stdout);
  const nodes = new Map(resolve.nodes.map((node) => [node.id, node]));
  const byId = new Map(packages.map((entry) => [entry.id, entry]));
  const pending = [resolve.root], seen = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = byId.get(id);
    // Build tools and compile-time macros do not end up in the exe.
    if (entry.targets.some(({ kind }) => kind.includes('proc-macro'))) continue;
    if (id !== resolve.root) {
      const key = entry.name + ' ' + entry.version;
      if (!found.has(key)) found.set(key, { entry, products: [] });
      found.get(key).products.push(product);
    }
    for (const { pkg, dep_kinds } of nodes.get(id).deps) if (dep_kinds.some(({ kind }) => kind === null)) pending.push(pkg);
  }
}
const texts = new Map();
const rows = [...found].sort(([a], [b]) => a < b ? -1 : 1).map(([key, { entry, products }]) => {
  const dir = dirname(entry.manifest_path);
  const files = readdirSync(dir).filter((name) => /^(?:licen[cs]e|copying|unlicense|notice)/i.test(name) && !/apache/i.test(name));
  for (const file of files) {
    let text;
    try { text = readFileSync(join(dir, file), 'utf8').replaceAll('\r\n', '\n').replace(/[ \t]+$/gm, '').trim(); } catch { continue; }
    if (/^\s*Apache License/.test(text) || text.length < 200) continue;
    texts.set(text, [...(texts.get(text) ?? []), key]);
  }
  return `| [${entry.name}](https://crates.io/crates/${entry.name}/${entry.version}) | ${entry.version} | ${entry.license ?? 'see its files'} | ${products.join(', ')} |`;
});
const fonts = [];
function look(dir) {
  for (const entry of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    if (entry.isDirectory()) { if (!['node_modules', 'target'].includes(entry.name)) look(join(dir, entry.name)); }
    else if (/\.(?:woff2?|ttf|otf)$/i.test(entry.name)) fonts.push(join(dir, entry.name).slice(root.length).replaceAll('\\', '/'));
  }
}
for (const dir of ['site', 'promo', 'setup', 'plugin']) look(join(root, dir));

writeFileSync(join(root, 'THIRD-PARTY.md'), `# Other people's code

TotalCollect is made with the open-source work below. Thank you to everyone who wrote it. This file is written by \`npm run third-party\`.

## Inside the download

| Package | Version | Licence | Used in |
| --- | --- | --- | --- |
${rows.join('\n')}

Where a package offers a choice that includes Apache-2.0, its text is the same as [LICENSE](LICENSE).
The panel contains no third-party code.

## Only used to build

| Package | Licence |
| --- | --- |
| [esbuild](https://github.com/evanw/esbuild) | MIT |
${fonts.length ? `
## Fonts

Inter Tight is under the SIL Open Font License 1.1. Its licence text belongs next to the font files:

${fonts.map((name) => '- `' + name + '`').join('\n')}
` : ''}
## Licence texts

${[...texts].map(([text, keys]) => `### ${keys.join(', ')}\n\n\`\`\`text\n${text}\n\`\`\``).join('\n\n')}
`);
console.log('Listed ' + rows.length + ' packages in THIRD-PARTY.md');
