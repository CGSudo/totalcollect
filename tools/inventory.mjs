import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, dirname, basename, extname, sep, posix, win32 } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { inventoryReader } from '../src/core/inventory.js';

const workspace = await realpath(fileURLToPath(new URL('../', import.meta.url)));
// Reads only: the CLI may scan any project the user points it at.
const withinWorkspace = () => true;
function fontLocations() {
  const app = process.env.APPDATA;
  const local = process.env.LOCALAPPDATA;
  if (process.platform === 'win32') return {
    local: [resolve(process.env.WINDIR ?? 'C:/Windows', 'Fonts'),
      ...(local ? [resolve(local, 'Microsoft/Windows/Fonts')] : [])],
    adobe: app ? resolve(app, 'Adobe/CoreSync/plugins/livetype') : null,
  };
  if (process.platform === 'darwin') return {
    local: ['/Library/Fonts', resolve(homedir(), 'Library/Fonts')],
    adobe: resolve(homedir(), 'Library/Application Support/Adobe/CoreSync/plugins/livetype'),
  };
  return { local: [], adobe: null };
}

async function projectFile(path) {
  return realpath(path);
}

export const { inventory, resolveFonts } = inventoryReader({
  fs: { readFile, readdir, stat },
  paths: { isAbsolute, resolve, dirname, basename, extname, sep, posix, win32, fileURLToPath },
  platform: process.platform, fontLocations: fontLocations(), withinWorkspace, projectFile,
  gunzip: gunzipSync, inflateRaw: (bytes, maxOutputLength) => inflateRawSync(bytes, { maxOutputLength }),
});

function summary(report) {
  const lines = ['# Project inventory', '', report.input, ''];
  const section = (name, entries) => lines.push('## ' + name, '', ...(entries.length ? entries : ['None']), '');
  function tree(node, depth = 0) {
    return ['  '.repeat(depth) + '- ' + node.name, ...node.children.flatMap((child) => tree(child, depth + 1))];
  }
  const bullets = (entries) => entries.map((entry) => '- ' + entry);
  const paths = (entries) => bullets(entries.map((entry) => entry.path));
  section('Counts', bullets([
    ...Object.entries(report.kinds).map(([kind, count]) => kind + ' ' + count),
    ...(report.premiere ? ['Main sequences ' + report.premiere.sequences.filter(({ main }) => main).length,
      'Nested sequences ' + report.premiere.sequences.filter(({ main }) => !main).length] : []),
    ...Object.entries(report.premiere?.pathFieldCounts ?? {}).map(([field, count]) => field + ' on ' + count + ' Media objects'),
    'Unique dependency targets ' + report.files.length,
    'Present ' + report.files.filter((file) => file.exists).length,
    'Missing ' + report.missing.length,
    'Unchecked ' + report.unchecked.length,
    'Wrong target type ' + report.typeMismatches.length,
    'Files in multiple bins within a project ' + report.duplicates.length,
    'Files shared across projects ' + report.sharedAcrossProjects.length,
    'Paths over 240 characters ' + report.longPaths.length,
    'Cloud placeholders skipped (stat exposes no Windows recall attributes)',
  ]));
  if (report.premiere) section('Premiere bins', tree(report.premiere.bins));
  if (report.premiere) section('Sequence usage', bullets(report.premiere.sequences.map(({ name, main, uses, nestedIn }) =>
    `${name} (${main ? 'main' : 'nested'}, ${uses.length} track items, ${uses.filter(({ muted }) => muted).length} muted, `
    + `${uses.filter(({ disabled }) => disabled).length} disabled)${nestedIn.length ? ' in ' + nestedIn.join(', ') : ''}`)));
  section('Fonts', bullets([...new Set(report.extras.fonts.map((font) =>
    [font.postScriptName ?? font.name ?? font.family, font.path ?? font.status, font.evidence].join(' — ')))]));
  for (const [key, label] of [['luts', 'LUTs'], ['mogrt', 'Motion Graphics templates'], ['graphicsMedia', 'Graphics media'],
    ['sidecars', 'Sidecars'], ['previews', 'Previews and conformed audio']]) {
    section(label, bullets([...new Set((report.extras[key] ?? []).map(({ path, evidence, file }) =>
      `${path} (${file?.exists ? 'present' : file?.exists === false ? 'missing' : 'unchecked'}, ${evidence})`))]));
  }
  section('Unresolved extras', bullets([...new Set((report.extras.unresolved ?? []).map(({ kind, reason }) => kind + ' — ' + reason))]));
  section('Graphics packages', bullets(report.extras.graphicsPackages.flatMap(({ path, members, error }) => error
    ? [path + ' (' + error + ')'] : [path, ...members.map((member) => '  ' + member)])));
  section('After Effects footage', report.afterEffects.flatMap((project) => {
    const name = '- ' + basename(project.path);
    if (project.error) return [name + ' (' + project.error + ')'];
    const unique = new Set(project.footage.map((entry) => entry.file?.path ?? entry.fullpath));
    return [name + ' has ' + project.footage.length + ' references to ' + unique.size + ' targets',
      ...tree(project.folders, 1)];
  }));
  section('Missing', paths(report.missing));
  section('Unchecked', paths(report.unchecked));
  section('Wrong target type', paths(report.typeMismatches));
  section('Duplicates across bins', paths(report.duplicates));
  section('Shared across projects', paths(report.sharedAcrossProjects));
  section('Paths over 240 characters', bullets(report.longPaths));
  section('Unscanned After Effects references', bullets(report.aepReferences.filter((entry) => entry.error)
    .map((entry) => entry.storedPath + ' (' + entry.error + ')')));
  section('Parser warnings', bullets([
    ...(report.premiere?.warnings ?? []),
    ...report.afterEffects.flatMap((project) => project.warnings ?? []),
    ...report.warnings,
  ]));
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) try {
  const [argument] = process.argv.slice(2);
  if (!argument || !/\.(prproj|aep)$/i.test(argument)) {
    throw new Error('Usage: node tools/inventory.mjs <project.prproj|project.aep>');
  }
  const report = await inventory(argument);
  const out = resolve(workspace, 'out');
  await mkdir(out, { recursive: true });
  if ((await realpath(out)) !== out) throw new Error('Output directory is redirected');
  for (const [name, content] of [
    ['inventory.json', JSON.stringify(report, null, 2) + '\n'],
    ['inventory.md', summary(report)],
  ]) {
    const path = resolve(out, name);
    const existing = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error('Output file is redirected');
    await writeFile(path, content, { flag: existing ? 'w' : 'wx' });
  }
  console.log('Wrote out/inventory.json and out/inventory.md');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
