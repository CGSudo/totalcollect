import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { appendFile, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';
import { planCollect, sanitizeName } from '../src/core/planner.js';
import { copyFiles, sequenceContents } from '../src/core/copy.js';
import { collectedBase, leftOutLinks, rewriteCollection } from '../src/core/relink.js';
import { inventory } from './inventory.mjs';
import { createRunLog, packageReadme, readmeName } from '../src/core/runlog.js';
import { leftOutWarning, verificationSummary, verifyPackage } from '../src/core/verify.js';

const workspace = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const inside = (root, path) => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};
const absent = (error) => {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
};
const inspect = (path) => lstat(path).catch(absent);

async function directory(path) {
  if (dirname(path) === path) return false;
  await directory(dirname(path));
  try {
    await mkdir(path);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(path)).isDirectory()) throw new Error('Output directory is redirected: ' + path);
    return false;
  }
}

async function regular(path) {
  const info = await inspect(path);
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error('Output file is redirected or occupied: ' + path);
  return info;
}

async function atomicWrite(dest, write, { newOnly = false } = {}) {
  await directory(dirname(dest));
  await regular(dest);
  // Not plain ".partial": browsers and ingest tools use that name for their own unfinished files.
  const partial = dest + '.totalcollect-partial';
  if (await regular(partial)) await unlink(partial);
  await write(partial);
  if (newOnly && await regular(dest)) throw new Error('Output file is occupied: ' + dest);
  try {
    await rename(partial, dest);
  } catch (error) {
    // A copy of a read-only original is read-only too, and Windows will not rename over it.
    if (!/^(EPERM|EACCES)$/.test(error.code) || !await regular(dest)) throw error;
    await unlink(dest);
    await rename(partial, dest);
  }
}

// shortcut: sha256 via Node; switch to xxhash64 in UXP/hybrid later
async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function destinationTree(plan) {
  const root = new Map();
  for (const [dest, data] of [
    ...plan.copies.map(({ dest, size, isFolder }) => [dest, { size, isFolder }]),
    ...plan.pointers.map(({ at, target }) => [at, { target }]),
  ]) {
    let folder = root;
    for (const name of dest.split('/').slice(0, -1)) {
      if (!folder.has(name)) folder.set(name, new Map());
      folder = folder.get(name);
    }
    folder.set(dest.split('/').at(-1), data);
  }
  const children = (folder) => [...folder].map(([name, data]) => data instanceof Map
    ? { name, children: children(data) } : { name, ...data });
  return children(root);
}

const section = (heading, entries) => ['', '## ' + heading, '', ...(entries.length ? entries : ['None'])];
const bullets = (entries) => entries.map((entry) => '- ' + entry);
const totalsText = ({ copies, pointers, folders, bytes }) =>
  [copies + ' copy targets', folders + ' sequence folders', pointers + ' pointers',
    bytes + ' bytes (' + (bytes / 1e9).toFixed(3) + ' GB)'];
function treeLines(nodes, indent = '') {
  return nodes.flatMap(({ name, children, size, isFolder, target }) => [
    indent + '- ' + name + (children || isFolder ? '/' : '') +
      (size === undefined ? '' : ' (' + size + ' bytes)') + (target ? ' → ' + target : ''),
    ...treeLines(children ?? [], indent + '  '),
  ]);
}

async function copyPlan(plan, output, prepared, protect, { hash, concurrency, structure }, source, bytes, projectFile, started, destDir, fonts, leftOut) {
  const io = {
    output, protect, dirname, directory, regular, stat, atomicWrite, digest: sha256,
    statIfPresent: inspect, readBytes: readFile,
    readText: (path) => readFile(path, 'utf8'), append: appendFile,
    copy: (src, dest) => copyFile(src, dest, constants.COPYFILE_EXCL),
    writeText: (path, content) => writeFile(path, content, { flag: 'wx' }),
    writeBytes: (path, content) => writeFile(path, content, { flag: 'wx' }),
    rejectUnowned: true,
  };
  const copied = await copyFiles(plan, prepared, io, { hash, concurrency });
  const { results, pointerResults, manifest } = copied;
  const rewritten = await rewriteCollection({ source, xml: gunzipSync(bytes).toString('utf8'), projectFile, plan,
    prepared, copy: copied, io, gzip: gzipSync, gunzip: gunzipSync, rebinByType: structure === 'type', leftOut,
    beforeProjectWrite: async () => {
      if (!bytes.equals(await readFile(source))) throw new Error('The source project changed during collection. Run again after saving.');
    },
  });
  plan.warnings.push(...rewritten.warnings);
  const failures = [...results, ...pointerResults].filter(({ status }) => status === 'failed')
    .concat(rewritten.failures.map(({ path, error }) => ({ dest: path, errors: [error] })));
  const projects = [rewritten.outputProject, ...plan.copies
    .filter(({ dest, isFolder }) => !isFolder && /\.(?:aep|prproj)$/i.test(dest)).map(({ dest }) => output(dest))];
  const verification = await verifyPackage(destDir, projects, io, leftOut);
  plan.warnings.push(...leftOutWarning(verification));
  const status = verification.ok && !failures.length ? 'complete' : 'failed';
  const summary = verificationSummary(verification);
  const problems = verification.problems.map(({ project, path, reason }) => project + ' — ' + path + ' — ' + reason);
  const report = ['# TotalCollect report', '', 'Status: ' + status,
    ...section('Verification', [summary, ...bullets(problems)]),
    ...section('Collected project', [rewritten.outputProject]),
    ...section('Totals', bullets([...totalsText(plan.totals), 'Time ' + ((Date.now() - started) / 1000).toFixed(2) + ' s'])),
    ...(rewritten.rebin ? section('Rebin', bullets([
      ...Object.entries(rewritten.rebin.counts).map(([name, count]) => name + ' — ' + count),
      'Original bins removed — ' + rewritten.rebin.removedBins,
    ])) : []),
    ...['copied', 'in-place', 'skipped'].flatMap((status) => {
      const paths = results.filter((entry) => entry.status === status).map(({ dest }) => dest);
      return section(status[0].toUpperCase() + status.slice(1) + ' (' + paths.length + ')', bullets(paths));
    }),
    ...section('Failed (' + failures.length + ')', bullets(failures.map(({ dest, errors }) => dest + ' — ' + errors.join('; ')))),
    ...section('Pointers (' + pointerResults.filter(({ status }) => status === 'written').length + ')',
      bullets(pointerResults.map(({ dest, status }) => dest + ' (' + status + ')'))),
    ...section('Warnings', bullets(plan.warnings)), '',
  ].join('\n');
  await atomicWrite(output('TotalCollect-report.md'), (path) => writeFile(path, report, { flag: 'wx' }));
  await atomicWrite(output(readmeName), (path) => writeFile(path, packageReadme({
    source, projectFile, started, plan, copies: results, fonts,
    failures: [...failures.map(({ dest, errors }) => ({ path: dest, error: errors.join('; ') })),
      ...verification.problems.map(({ path, reason }) => ({ path, error: reason }))],
    verification, aeRelink: true,
  }), { flag: 'wx' }));
  const log = createRunLog(() => new Date(started));
  log.add(verification.ok ? 'info' : 'error', 'verify', summary, verification);
  log.add(status === 'complete' ? 'info' : 'error', 'run', 'Finished collect: ' + status, { failures });
  await atomicWrite(output('.totalcollect/logs/' + log.stamp() + '-collect.log'),
    (path) => writeFile(path, log.text(), { flag: 'wx' }));
  if (hash) {
    const lines = [...manifest].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    await atomicWrite(output('TotalCollect-manifest.sha256'), (path) =>
      writeFile(path, lines.map(([name, digest]) => digest + '  ' + name + '\n').join(''), { flag: 'wx' }));
  }
  console.log('Collected project: ' + rewritten.outputProject);
  if (failures.length) console.error(failures.length + ' collection failures. See TotalCollect-report.md.');
  console.log(summary + ' · Package ' + status);
  for (const problem of problems) console.error(problem);
  return status;
}

async function main() {
  const started = Date.now();
  const extraOptions = ['fonts', 'luts', 'mogrt', 'sidecars', 'previews'];
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { structure: { type: 'string', default: 'bins' }, 'dry-run': { type: 'boolean' },
      hash: { type: 'boolean' }, concurrency: { type: 'string', default: '4' },
      'outside-only': { type: 'boolean' }, 'used-only': { type: 'boolean' }, clean: { type: 'boolean' }, 'in-place': { type: 'boolean' },
      sequence: { type: 'string', multiple: true }, 'skip-muted': { type: 'boolean' }, 'skip-disabled': { type: 'boolean' },
      'used-angles-only': { type: 'boolean' }, previews: { type: 'boolean' },
      ...Object.fromEntries(extraOptions.filter((name) => name !== 'previews').map((name) => ['no-' + name, { type: 'boolean' }])) },
  });
  const [project, destination] = positionals;
  const concurrency = Number(values.concurrency);
  const inPlace = values['in-place'];
  if ((inPlace ? positionals.length < 1 || positionals.length > 2 : positionals.length !== 2) || !/\.prproj$/i.test(project ?? '') ||
      !['bins', 'flat', 'disk', 'type'].includes(values.structure) || !Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error('Usage: node tools/collect.mjs <project.prproj> <destDir|--in-place> [--structure bins|flat|disk|type]'
      + ' [--dry-run] [--hash] [--concurrency N] [--outside-only] [--used-only] [--clean] [--sequence name-or-id]'
      + ' [--skip-muted] [--skip-disabled] [--used-angles-only] [--no-fonts] [--no-luts] [--no-mogrt] [--no-sidecars] [--previews]');
  }
  const source = await realpath(resolve(project));
  const requested = inPlace ? dirname(source) : resolve(destination);
  const destDir = requested;
  const base = sanitizeName(basename(source).replace(/\.prproj$/i, ''));
  if (!values['dry-run'] && (inPlace ? /\(TotalCollect\)(?: \(\d+\))?$/i.test(base) : inside(destDir, source))) {
    console.warn('The source project is already inside the collection destination. Choose the original project to collect again.');
    return;
  }
  const bytes = await readFile(source);
  const xml = gunzipSync(bytes).toString('utf8');
  if (/<(?:TeamProjectID|TeamProjectGuid|TeamProjectPath)>[^<\s]|<IsTeamProject>\s*(?:1|true)\s*</i.test(xml)) {
    throw new Error('Team Projects are unsupported. Open a standalone project.');
  }
  for (let folder = dirname(source); ; folder = dirname(folder)) {
    if ((await readdir(folder)).some((name) => /\.prodset$/i.test(name))) {
      throw new Error('Productions are unsupported. Open a standalone project.');
    }
    if (dirname(folder) === folder) break;
  }
  const input = await inventory(source, xml);
  let projectFile = collectedBase(base, inPlace) + '.prproj';
  if (!inPlace && !values['dry-run']) {
    for (let suffix = 2; await inspect(resolve(destDir, projectFile)); suffix++) projectFile = base + ' (' + suffix + ').prproj';
  }
  const planOptions = { structure: values.structure, proxyMode: 'both', outsideProjectOnly: values['outside-only'], destDir, inPlace,
    reservedNames: [projectFile],
    usedOnly: values['used-only'], clean: values.clean, sequences: values.sequence, skipMuted: values['skip-muted'],
    skipDisabled: values['skip-disabled'], usedAnglesOnly: values['used-angles-only'],
    ...Object.fromEntries(extraOptions.map((name) => [name, name === 'previews' ? values.previews : !values['no-' + name]])),
  };
  const plan = planCollect(input, planOptions);
  const output = (path) => resolve(destDir, path);
  const localSources = new Set([input.input, ...input.afterEffects.map(({ path }) => path)]);
  const sourceFolders = [];
  for (const file of input.files) {
    if (isAbsolute(file.path)) {
      localSources.add(resolve(file.path));
      if (file.type === 'directory') sourceFolders.push(resolve(file.path));
    }
  }
  for (const copy of plan.copies) {
    if (copy.isFolder && isAbsolute(copy.src)) sourceFolders.push(resolve(copy.src));
  }
  const identity = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
  const protectedPaths = new Set([...localSources].map(identity));
  for (const source of localSources) {
    const actual = await realpath(source).catch(() => null);
    if (actual) protectedPaths.add(identity(actual));
  }
  function protect(path) {
    if (protectedPaths.has(identity(path)) || protectedPaths.has(identity(path + '.totalcollect-partial')) ||
        sourceFolders.some((source) => inside(source, path))) {
      throw new Error('Output overlaps a project source: ' + path);
    }
  }
  protect(destDir);
  for (const path of ['TotalCollect-plan.json', 'TotalCollect-plan.md', 'TotalCollect-report.md',
    'TotalCollect-manifest.sha256', readmeName, '.totalcollect/journal.jsonl']) protect(output(path));

  const prepared = new Map();
  for (const copy of plan.copies.filter(({ isFolder }) => isFolder)) {
    const sequence = await sequenceContents({ lstat, readdir, join: resolve }, copy.src, copy.dest, plan.warnings);
    prepared.set(copy.dest, sequence);
    copy.size = sequence.files.reduce((sum, file) => sum + file.size, 0);
    plan.warnings.push(...sequence.errors.map((error) => 'sequence folder: ' + error));
    for (const path of [...sequence.directories.slice(1), ...sequence.files.map(({ dest }) => dest)]) {
      if (output(path).length > 240) plan.warnings.push('dest path > 240 chars: ' + path);
    }
  }
  plan.totals.bytes = plan.copies.reduce((sum, copy) => sum + copy.size, 0);
  plan.warnings.push('Check that cloud placeholders are downloaded before packaging.');
  for (const path of [projectFile, readmeName, 'TotalCollect-report.md']) {
    if (output(path).length > 240) plan.warnings.push('dest path > 240 chars: ' + output(path));
  }
  let probe = destDir;
  while (!await inspect(probe) && dirname(probe) !== probe) probe = dirname(probe);
  // A dry-run testing an inaccessible destination can still report its plan.
  const space = await statfs(probe).catch(() => null);
  const free = space && space.bavail * space.bsize;
  if (!Number.isFinite(free)) plan.warnings.push('Destination free space is unavailable. Check it before packaging.');
  else if (free < plan.totals.bytes) {
    throw new Error('Insufficient destination disk space: ' + free + ' bytes available, ' + plan.totals.bytes + ' bytes planned.');
  }
  await directory(destDir);
  if (values['dry-run']) {
    const tree = destinationTree(plan);
    const markdown = ['# TotalCollect plan', ...section('Totals', bullets(totalsText(plan.totals))),
      ...section('Warnings', bullets(plan.warnings)), ...section('Destination tree', treeLines(tree)), ''].join('\n');
    await atomicWrite(output('TotalCollect-plan.json'), (path) =>
      writeFile(path, JSON.stringify({ ...plan, tree }, null, 2) + '\n', { flag: 'wx' }));
    await atomicWrite(output('TotalCollect-plan.md'), (path) => writeFile(path, markdown, { flag: 'wx' }));
  } else {
    const status = await copyPlan(plan, output, prepared, protect, { hash: values.hash, concurrency, structure: values.structure },
      source, bytes, projectFile, started, destDir, input.extras.fonts, leftOutLinks(input, planOptions, plan));
    if (status === 'failed') process.exitCode = 1;
  }
  console.log(totalsText(plan.totals).join(', ') + ', ' + plan.warnings.length + ' warnings');
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
