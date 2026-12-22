/**
 * createPipeline({ fs, platform, home, host, aeScript?, log?, progress? })
 * progress receives { phase, done, total, message, file?, bytesDone?, bytesTotal?, rebin? }.
 * Phases are analyse, copy, aep-rewrite, prproj-rewrite, rebin and verify.
 *
 * analyse(destination, options = {}) returns { state, prepared } without writing.
 * Without a destination it makes a new folder: options.into/<project>, or <project> (TotalCollect) beside the project.
 * collect(destination, options = {}) and resume(destination) return
 * { status, outputProject, counts: { copied, inPlace, skipped, failed }, warnings,
 *   failures: [{ path, error }], timings, reportPath?, afterEffects?, error? }.
 * Counts are per copy target, with failed counting reported failures.
 * 'already-collected' returns the active project's path and a warning without writing.
 * inPlace uses the source's folder. background pauses at 'copied' until resume.
 * package saves first. openProject optionally opens the verified archive.
 * aeRelink defaults to true. verifyInAfterEffects writes an optional JSX job.
 * Binary AE relink completes without a script or Resume.
 */
import { gunzip, gzip } from '../../src/core/gzip.js';
import { downgradeProject, linkOlderAeps, newerEffects, olderAeps } from '../../src/core/downgrade.js';
import { sha256 } from '../../src/core/hash.js';
import { parsePrproj } from '../../src/core/prproj.js';
import { copyFiles } from '../../src/core/copy.js';
import { collectedBase, rewriteCollection } from '../../src/core/relink.js';
import { inside, parentPath, pathKey, planTypeBins, sanitizeName } from '../../src/core/planner.js';
import { aeJob, aeSequenceFrames, buildPlan, prepareCopies, scanner } from './plan.js';
import { basename, nativePath, resolve } from './paths.js';
import { destinationIO, diskIO } from './storage.js';
import { createRunLog, packageReadme, readmeName } from '../../src/core/runlog.js';
import { leftOutWarning, verificationSummary, verifyPackage } from '../../src/core/verify.js';

const json = (data) => JSON.stringify(data, null, 2) + '\n';
const decode = (bytes) => new TextDecoder().decode(bytes);
const metadata = '.totalcollect/';
const reportName = 'TotalCollect-report';
const stateName = metadata + 'state.json';
const empty = { inventory: { files: [], afterEffects: [] } };
const counts = () => ({ copied: 0, inPlace: 0, skipped: 0, failed: 0 });
function fingerprint(bytes) {
  const hash = sha256();
  hash.update(bytes);
  return hash.hex();
}
const escape = (value) => String(value).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function createPipeline({ fs, platform, home, host, aeScript, log: show = () => {}, progress: report_ = () => {},
  env = {}, logSink }) {
  let runLog = null;
  const log = (message) => {
    runLog?.add('info', '', message);
    show(message);
  };
  const progress = (p) => {
    // Per-file copy ticks without a message are detail; everything else is a step worth reading.
    runLog?.add(p.phase === 'copy' && !p.message ? 'debug' : 'info', p.phase, p.message ?? p.file ?? '',
      { done: p.done, total: p.total, ...(p.file && p.message ? { file: p.file } : {}),
        ...(p.bytesDone !== undefined ? { bytesDone: p.bytesDone, bytesTotal: p.bytesTotal } : {}), ...p.rebin });
    report_(p);
  };
  const disk = diskIO(fs);
  const inventory = scanner(disk, platform, home);
  const ioFor = (destination, state = empty) => destinationIO(fs, disk, destination,
    { ...state.inventory, plannedCopies: state.plan?.copies });
  const readJson = async (io, name) => {
    const path = io.output(name);
    return await io.regular(path) ? JSON.parse(await io.readText(path)) : null;
  };
  const compatibleOptions = (options = {}) => JSON.stringify(Object.entries(options)
    .filter(([key, value]) => key !== 'background' && key !== 'openProject' && value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)));
  const matches = (state, source, destination, options, stamp) => state?.version === 2
    && ['copying', 'copied', 'rewritten', 'failed'].includes(state.status)
    && state.inventory?.input && state.destination && state.projectFile && state.stamp === stamp
    && pathKey(state.inventory.input) === pathKey(source) && pathKey(state.destination) === pathKey(destination)
    && compatibleOptions(state.options) === compatibleOptions(options);

  async function defaultDestination(source, base, options, stamp) {
    // options.into is the folder the user chose. The package gets its own folder in it, named after the project.
    const stem = options.into ? resolve(options.into, base) : resolve(parentPath(source), base + ' (TotalCollect)');
    for (let suffix = 1; ; suffix++) {
      const folder = suffix === 1 ? stem : stem + ' (' + suffix + ')';
      const info = await disk.inspect(folder);
      if (!info) return { folder, fresh: true };
      if (!info.isDirectory()) continue;
      const prior = await readJson(ioFor(folder), stateName).catch(() => null);
      if (matches(prior, source, folder, options, stamp)) return { folder };
    }
  }
  const write = (io, name, value) => io.atomicWrite(io.output(name), (partial) => io.writeText(partial, value));
  const checkpoint = (io, state) => write(io, stateName, json(state));
  const writeManifest = (io, manifest) => write(io, 'TotalCollect-manifest.sha256', [...manifest]
    .sort(([a], [b]) => a.localeCompare(b)).map(([path, digest]) => digest + '  ' + path + '\n').join(''));

  async function scan(project) {
    for (let folder = parentPath(project); ; folder = parentPath(folder)) {
      const names = await disk.readdir(folder).catch(() => []);
      if (names.some((name) => /\.prodset$/i.test(name))) throw new Error('Productions are unsupported. Open a standalone project.');
      if (parentPath(folder) === folder) break;
    }
    const bytes = await disk.readFile(project);
    // unverified: Team Project markers are private XML. Unsaved/cloud-only projects fail the saved-path check.
    const xml = decode(gunzip(bytes));
    if (/<(?:TeamProjectID|TeamProjectGuid|TeamProjectPath)>[^<\s]|<IsTeamProject>\s*(?:1|true)\s*</i.test(xml)) {
      throw new Error('Team Projects are unsupported. Open a standalone project.');
    }
    const result = await inventory(project, xml);
    const stamp = fingerprint(bytes);
    if (stamp !== fingerprint(await disk.readFile(project))) throw new Error('Project changed during analysis. Try again after saving.');
    return { result, stamp };
  }

  async function analyse(destination, options = {}, project, chosenName) {
    const started = Date.now();
    const source = resolve(project ?? await host.activePath());
    progress({ phase: 'analyse', done: 0, total: 1, message: 'Scanning the saved project', file: source });
    destination = options.inPlace ? parentPath(source) : destination && resolve(destination);
    const base = sanitizeName(basename(source).replace(/\.prproj$/i, ''));
    const initial = options.inPlace ? await readJson(ioFor(destination), stateName) : null;
    const previousOutput = initial?.projectFile && ioFor(destination).output(initial.projectFile);
    const alreadyCollected = options.inPlace
      ? /\(TotalCollect\)(?: \(\d+\))?$/i.test(base) || (previousOutput && pathKey(source) === pathKey(previousOutput))
      : destination && inside(pathKey(source), pathKey(destination));
    if (alreadyCollected) {
      const message = 'The active project is already inside the collection destination. Open the original project to collect again.';
      progress({ phase: 'analyse', done: 1, total: 1, message, file: source });
      return { state: { status: 'already-collected', outputProject: source, sequences: [], destination,
        plan: { warnings: [message], totals: { copies: 0, pointers: 0, folders: 0, bytes: 0 } },
        timings: { analysisMs: Date.now() - started } }, prepared: new Map() };
    }
    const { result, stamp } = await scan(source);
    let fresh = false;
    if (!destination) ({ folder: destination, fresh = false } = await defaultDestination(source, base, options, stamp));
    const previous = initial ?? (fresh ? null : await readJson(ioFor(destination), stateName));
    const continuing = matches(previous, source, destination, options, stamp) ? previous : null;
    const { sequences, items } = result.premiere;
    const sequenceIds = new Set(sequences.map(({ id }) => id));
    if (options.sequences?.some((id) => !sequenceIds.has(id))) {
      throw new Error('The chosen sequence changed. Refresh sequences and choose again.');
    }
    let name = chosenName ?? (continuing ? basename(continuing.projectFile, '.prproj') : collectedBase(base, options.inPlace));
    if (!chosenName && !continuing) {
      for (let suffix = 2; ; suffix++) {
        const pristine = !await disk.inspect(resolve(destination, name + '.prproj'));
        const older = !options.downgrade || !await disk.inspect(resolve(destination,
          name + ' (for Premiere ' + options.targetVersion + ').prproj'));
        if (pristine && older) break;
        if (options.inPlace) {
          if (older && previous?.status === 'complete' && previous.projectFile === name + '.prproj' &&
              previous.inventory?.input && pathKey(previous.inventory.input) === pathKey(source)) break;
          throw new Error('In-place output is occupied: ' + name + '.prproj');
        }
        name = base + ' (' + suffix + ')';
      }
    }
    const state = {
      version: 2, status: 'copying', destination, stamp, options, items, sequences, started,
      inventory: { input: source, files: result.files.map(({ path, type }) => ({ path, type })),
        afterEffects: result.afterEffects.map(({ path }) => ({ path })), fonts: result.extras.fonts },
      ...buildPlan(result, destination, options, name),
      timings: {},
    };
    const io = destination ? ioFor(destination, state) : null;
    if (options.proxyMode === 'only') state.plan.warnings.push('Proxy-only projects retain original links. Enable proxies for playback.');
    state.plan.warnings.push('Check that cloud placeholders are downloaded before packaging.');
    const prepared = await prepareCopies(state.plan, disk, io.output);
    for (const path of [state.projectFile, state.downgradeFile, readmeName,
      reportName + '.html', reportName + '.json', ...state.plan.copies.map(({ dest }) => dest),
      ...state.plan.pointers.map(({ at }) => at)].filter(Boolean)) {
      const target = io.output(path);
      if (target.length > 240) state.plan.warnings.push('Destination path > 240 characters: ' + target);
    }
    if (state.plan.copies.some(({ dest, isFolder }) => !isFolder && /\.aep$/i.test(dest))) {
      state.plan.warnings.push('After Effects projects are packaged as last saved. Save them in After Effects before packaging.');
    }
    const free = await disk.freeBytes(destination).catch(() => undefined);
    // A retry after an interruption only needs room for what has not arrived yet.
    let needed = state.plan.totals.bytes;
    if (continuing) {
      for (const { dest, size } of [...prepared.values()].flatMap(({ files }) => files)
        .concat(state.plan.copies.filter(({ isFolder }) => !isFolder))) {
        if ((await disk.inspect(io.output(dest)).catch(() => null))?.size === size) needed -= size;
      }
    }
    if (!Number.isFinite(free)) state.plan.warnings.push('Destination free space is unavailable. Check it before packaging.');
    else if (free < needed) {
      throw new Error('Insufficient destination disk space: ' + free + ' bytes available, '
        + needed + ' bytes needed.');
    }
    state.plan.warnings = [...new Set(state.plan.warnings)];
    state.timings.analysisMs = Date.now() - started;
    progress({ phase: 'analyse', done: 1, total: 1, message: 'Collection plan ready', file: source });
    return { state, prepared, continuing, previous, fresh };
  }

  async function copy(state, io, prepared) {
    const started = Date.now();
    prepared ??= await prepareCopies(state.plan, disk, io.output);
    const sizes = new Map(state.plan.copies.map(({ dest, size }) => [dest, size]));
    const bytesTotal = state.plan.totals.bytes;
    let bytesDone = 0;
    progress({ phase: 'copy', done: 0, total: state.plan.totals.copies + state.plan.totals.pointers,
      message: 'Collecting files', bytesDone, bytesTotal });
    const result = await copyFiles(state.plan, prepared, io, {
      hash: state.options.hash, concurrency: state.options.concurrency,
      progress: (done, total, entry) => {
        bytesDone += sizes.get(entry.dest) ?? 0;
        progress({ phase: 'copy', done, total, file: io.output(entry.dest), bytesDone, bytesTotal,
          message: entry.status + ' ' + entry.dest + (entry.errors?.length ? ': ' + entry.errors.join(', ') : '') });
      },
    });
    state.copy = { ...result, manifest: Object.fromEntries(result.manifest) };
    if (state.options.hash) await writeManifest(io, result.manifest);
    state.timings.copyMs = Date.now() - started;
    state.status = 'copied';
    await checkpoint(io, state);
    return prepared;
  }

  async function report(state, io) {
    const copies = state.copy?.results ?? [];
    const pointers = state.copy?.pointerResults ?? [];
    const fonts = state.inventory.fonts.map((font) => {
      const file = state.plan.copies.find(({ src }) => font.path && pathKey(font.path) === pathKey(src));
      const copyStatus = file ? copies.find(({ dest }) => dest === file.dest)?.status : undefined;
      return { ...font, copyStatus: copyStatus ?? (state.options.fonts === false ? 'disabled' : 'not collected') };
    });
    const failed = [...copies, ...pointers].filter(({ status }) => status === 'failed')
      .map(({ dest, errors }) => ({ path: io.output(dest), error: errors.join(', ') }));
    const failures = [...failed, ...(state.failures ?? []),
      ...(state.error ? [{ path: state.inventory.input, error: state.error }] : []),
      ...(state.downgrade?.status === 'failed' ? [{ path: io.output(state.downgradeFile),
        error: 'Older-Premiere copy was not made: ' + state.downgrade.error }] : []),
      ...(state.verification?.problems ?? []).map(({ project, path, reason }) => ({ path, error: project + ' — ' + reason }))];
    const totals = counts();
    for (const { status } of copies) {
      if (status !== 'failed') totals[status === 'in-place' ? 'inPlace' : status]++;
    }
    totals.failed = failures.length;
    const result = { status: state.status, destination: state.destination, outputProject: state.outputProject ? nativePath(state.outputProject) : null,
      counts: totals, failures, warnings: state.plan.warnings, timings: state.timings,
      verification: state.verification, bytes: state.plan.totals.bytes,
      reportPath: nativePath(io.output(reportName + '.html')), afterEffects: state.ae, error: state.error };
    const data = {
      ...result, source: state.inventory.input, collectedProject: result.outputProject,
      totals: state.plan.totals, copied: copies.filter(({ status }) => status === 'copied'),
      inPlace: copies.filter(({ status }) => status === 'in-place'), skipped: copies.filter(({ status }) => status === 'skipped'),
      failed: failures, relinked: state.relinked ?? [], pointers, fonts, downgrade: state.downgrade,
      verificationSummary: state.verification && verificationSummary(state.verification),
      elapsedMs: Date.now() - state.started,
    };
    const sections = Object.entries(data).map(([name, value]) =>
      '<h2>' + escape(name) + '</h2><pre>' + escape(typeof value === 'string' ? value : json(value ?? null)) + '</pre>');
    await write(io, reportName + '.json', json(data));
    await write(io, reportName + '.html', '<!doctype html><html lang="en"><meta charset="utf-8">'
      + '<title>TotalCollect report</title><style>body{font:16px/1.5 system-ui;max-width:60rem;margin:2rem auto;padding:0 1.5rem;background:#171615;color:#f6f4f2}a{color:#ffab66}h2{margin:2rem 0 .5rem;font-size:1.1rem}pre{margin:0;padding:1rem;border-radius:12px;background:#242220;white-space:pre-wrap;overflow-wrap:anywhere}</style>'
      + '<h1>TotalCollect report</h1><a href="' + reportName + '.json">JSON report</a>' + sections.join('') + '</html>');
    await write(io, readmeName, packageReadme({ source: state.inventory.input, projectFile: state.projectFile,
      started: state.started, plan: state.plan, copies, fonts, failures, verification: state.verification,
      aeRelink: state.options.aeRelink !== false }));
    return result;
  }

  async function verify(state, io) {
    const started = Date.now();
    const projects = [state.projectFile,
      ...(state.downgrade?.path ? [state.downgrade.path, ...(state.downgrade.afterEffects ?? [])] : []),
      ...state.plan.copies.filter(({ dest, isFolder }) => !isFolder && /\.(?:aep|prproj)$/i.test(dest)).map(({ dest }) => dest)];
    progress({ phase: 'verify', done: 0, total: 1, message: 'Reading packaged project links' });
    state.verification = await verifyPackage(state.destination, projects, io, state.leftOut);
    state.plan.warnings.push(...leftOutWarning(state.verification));
    state.timings.verifyMs = Date.now() - started;
    progress({ phase: 'verify', done: 1, total: 1, message: verificationSummary(state.verification) });
  }

  async function finish(state, io, prepared) {
    if (state.status === 'complete') return report(state, io);
    const source = state.inventory.input;
    if (state.status === 'copied') {
      let bytes = await disk.readFile(source);
      if (state.stamp !== fingerprint(bytes)) {
        log('Saved project changed. Re-analysing before rewriting the archive.');
        const updated = await analyse(state.destination, state.options, source, basename(state.projectFile, '.prproj'));
        Object.assign(state, updated.state);
        io = ioFor(state.destination, state);
        await checkpoint(io, state);
        prepared = await copy(state, io, updated.prepared);
        bytes = await disk.readFile(source);
        if (state.stamp !== fingerprint(bytes)) throw new Error('The source changed during copy. Save it and package again.');
      }
      prepared ??= await prepareCopies(state.plan, disk, io.output);
      const copyResult = { ...state.copy, manifest: new Map(Object.entries(state.copy.manifest)) };
      const rewritten = await rewriteCollection({ source, xml: decode(gunzip(bytes)), projectFile: state.projectFile,
        plan: state.plan, prepared, leftOut: state.leftOut, copy: copyResult, io, gzip, gunzip, progress, rewriteAfterEffects: state.options.aeRelink !== false,
        rebinByType: state.options.structure === 'type',
        ownsProject: (current) => state.outputStamp === fingerprint(current),
        beforeProjectWrite: async () => {
          if (state.stamp !== fingerprint(await disk.readFile(source))) {
            throw new Error('The source changed during collection. Save it and package again.');
          }
        } });
      state.outputProject = rewritten.outputProject;
      state.outputStamp = fingerprint(await disk.readFile(state.outputProject));
      state.relinked = rewritten.relinked;
      state.failures = rewritten.failures;
      state.ae = rewritten.afterEffects;
      state.plan.warnings.push(...rewritten.warnings);
      Object.assign(state.timings, rewritten.timings);
      if (state.options.hash) await writeManifest(io, copyResult.manifest);
      state.copy.manifest = Object.fromEntries(copyResult.manifest);
      state.status = 'rewritten';
      await checkpoint(io, state);
    }

    const target = io.output(state.projectFile);
    io.protect(target);
    if (state.downgradeFile && !state.downgrade?.path) {
      const start = Date.now();
      const output = io.output(state.downgradeFile);
      try {
        const version = state.options.targetVersion;
        const payload = downgradeProject(decode(gunzip(await disk.readFile(target))), version);
        if (await io.regular(output)) throw new Error('Downgrade target is occupied: ' + output);
        const collected = new Set(state.copy.results.filter(({ status }) => status !== 'failed').map(({ dest }) => dest));
        const projects = [];
        for (const { dest, isFolder } of state.plan.copies) {
          if (isFolder || !/\.aep$/i.test(dest) || !collected.has(dest)) continue;
          projects.push({ path: io.output(dest), bytes: await disk.readFile(io.output(dest)) });
        }
        const older = olderAeps(projects, version);
        for (const { path, bytes } of older) {
          io.protect(path);
          const current = await io.regular(path) && await disk.readFile(path);
          if (current && fingerprint(current) === fingerprint(bytes)) continue;
          if (current) throw new Error('Older After Effects copy is occupied: ' + path);
          await io.atomicWrite(path, (partial) => io.writeBytes(partial, bytes), { newOnly: true });
        }
        payload.xml = linkOlderAeps(payload.xml, target, version, older.map(({ from }) => from));
        if (older.length) payload.warnings.push(older.length + ' After Effects ' + (older.length === 1 ? 'project was' : 'projects were')
          + ' also saved for After Effects ' + version + '. Effects added after that release are not checked. Open them once before you send the package.');
        await io.atomicWrite(output, (partial) => io.writeBytes(partial,
          gzip(new TextEncoder().encode(payload.xml))), { newOnly: true });
        state.downgrade = { status: 'experimental', path: output, from: payload.from, version: payload.version,
          afterEffects: older.map(({ path }) => path), warnings: payload.warnings };
        state.plan.warnings.push(...payload.warnings);
      } catch (error) {
        state.downgrade = { status: 'failed', error: error.message };
        state.plan.warnings.push('Downgrade: ' + error.message);
      }
      state.timings.downgradeMs = Date.now() - start;
    }

    if (state.options.verifyInAfterEffects && aeScript) {
      prepared ??= await prepareCopies(state.plan, disk, io.output);
      const frames = aeSequenceFrames(state.plan, prepared);
      const complete = new Set(state.copy.results.filter(({ status }) => status !== 'failed').map(({ dest }) => dest));
      const resultName = metadata + 'ae-relink-result-' + state.started + '.json';
      const job = aeJob(state.plan, (path) => nativePath(io.output(path)),
        (path) => complete.has(path) || complete.has(path.slice(0, path.lastIndexOf('/'))),
        (_, aep, old) => frames[JSON.stringify([aep, old])], nativePath(io.output(resultName)));
      if (job.jobs.length) {
        const verifyOnly = state.ae?.status === 'rewritten';
        await write(io, metadata + 'relink.jsx', aeScript);
        await write(io, metadata + 'ae-relink.json', json({ ...job, verifyOnly }));
        state.ae = { ...state.ae, script: nativePath(io.output(metadata + 'relink.jsx')),
          instructions: 'Optional: run this script in After Effects to check or repair the collected projects.' };
      }
    }
    await verify(state, io);
    const copyFailed = [...state.copy.results, ...state.copy.pointerResults].some(({ status }) => status === 'failed');
    const workFailed = copyFailed || state.downgrade?.status === 'failed' || Boolean(state.failures?.length);
    state.status = state.verification.ok && !workFailed ? 'complete' : 'failed';
    if (state.status === 'complete' && state.options.openProject) {
      try {
        await host.open(target);
      } catch (error) {
        state.plan.warnings.push(error.message);
      }
    }
    await checkpoint(io, state);
    return report(state, io);
  }

  async function runCollection(state, io, prepared, pause = false) {
    try {
      delete state.error;
      if (state.status === 'copying') prepared = await copy(state, io, prepared);
      return pause && ![...state.copy.results, ...state.copy.pointerResults].some(({ status }) => status === 'failed')
        ? await report(state, io) : await finish(state, io, prepared);
    } catch (error) {
      state.status = 'failed';
      state.error = error.message;
      await verify(state, io);
      await checkpoint(io, state);
      return report(state, io);
    }
  }

  async function resume(destination) {
    const state = await readJson(ioFor(destination), stateName);
    if (!state || pathKey(state.destination) !== pathKey(destination)) throw new Error('No resumable collection in this destination');
    if (state.version !== 2) throw new Error('Open the saved original and start a new collection to replace this older checkpoint.');
    if (state.status === 'failed') return collect(destination, state.options);
    return runCollection(state, ioFor(destination, state));
  }

  async function collect(destination, options = {}, project) {
    const { state, prepared, continuing, previous, fresh } = await analyse(destination, options, project);
    if (state.status === 'already-collected') {
      return { status: state.status, outputProject: nativePath(state.outputProject), counts: counts(),
        warnings: state.plan.warnings, failures: [], timings: state.timings };
    }
    if (previous?.version === 2 && previous.status !== 'complete' && !continuing) {
      throw new Error('This destination holds an unfinished collection for a different project revision or options. Choose another folder.');
    }
    const io = ioFor(state.destination, state);
    if (fresh) {
      // Claim the default folder before any checkpoint writes.
      await io.directory(parentPath(state.destination));
      await fs.mkdir(state.destination);
    }
    if (continuing && continuing.status !== 'failed') {
      continuing.options = options;
      return runCollection(continuing, ioFor(state.destination, continuing), undefined);
    }
    if (continuing) {
      state.outputStamp = continuing.outputStamp;
      state.downgrade = continuing.downgrade;
    }
    await checkpoint(io, state);
    return runCollection(state, io, prepared, options.background && !continuing);
  }

  // Writes the run log beside the collection (.totalcollect/logs) and to logSink (the plugin's own log folder).
  async function saveLog(name, current, destination) {
    const file = current.stamp() + '-' + name + '.log';
    const text = current.text();
    let logPath;
    if (destination) {
      try {
        const io = ioFor(destination);
        const path = io.output(metadata + 'logs/' + file);
        await io.atomicWrite(path, (partial) => io.writeText(partial, text));
        logPath = nativePath(path);
      } catch (error) {
        show('Could not write the log beside the collection: ' + error.message);
      }
    }
    if (logSink) {
      try {
        logPath ??= await logSink(file, text);
      } catch (error) {
        show('Could not write the plugin log: ' + error.message);
      }
    }
    return logPath;
  }

  let busy = false;
  const traced = (name, run) => async (...args) => {
    if (busy) throw new Error('A collection is already running.');
    busy = true;
    const current = runLog = createRunLog();
    current.add('info', 'run', 'Start ' + name, { destination: args[0] ?? null, options: args[1] ?? null, env, platform });
    let destination = typeof args[0] === 'string' ? args[0] : null;
    try {
      const result = await run(...args);
      const summary = result.state ?? result;
      destination = summary.destination ?? destination;
      for (const warning of summary.warnings ?? summary.plan?.warnings ?? []) current.add('warn', 'result', warning);
      for (const { path, error } of summary.failures ?? []) current.add('error', 'result', error, { path });
      current.add(summary.status === 'failed' ? 'error' : 'info', 'run', 'Finished ' + name + ': ' + summary.status,
        { counts: summary.counts, totals: summary.plan?.totals, timings: summary.timings, error: summary.error,
          verification: summary.verification, outputProject: summary.outputProject, elapsedMs: Date.now() - current.started.getTime() });
      // Dry runs and refused re-collects must not write into the destination.
      const logPath = await saveLog(name, current,
        name === 'analyse' || summary.status === 'already-collected' ? null : destination);
      if (result.state) result.state.logPath = logPath;
      else result.logPath = logPath;
      return result;
    } catch (error) {
      current.add('error', 'run', error.message, { stack: error.stack });
      error.logPath = await saveLog(name, current, null);
      throw error;
    } finally {
      busy = false;
      runLog = null;
    }
  };
  const packageProject = async (destination, options) => collect(destination, options, await host.saveActive(disk.stat));
  return { analyse: traced('analyse', analyse), package: traced('package', packageProject),
    collect: traced('collect', collect), resume: traced('resume', resume),
    // Changes whenever another project is active or the project is saved again.
    savedStamp: async () => {
      const path = await host.activePath();
      return path + ':' + (await disk.stat(path)).mtimeMs;
    },
    // Read-only look at the saved project, for the panel's sequence list and older-version check.
    overview: async () => {
      const path = await host.activePath();
      const xml = decode(gunzip(await disk.readFile(path)));
      const project = parsePrproj(xml);
      const { sequences, items } = project;
      const typeBins = {};
      for (const { targetBinPath } of planTypeBins(project)) {
        const bin = targetBinPath.join('/');
        typeBins[bin] = (typeBins[bin] ?? 0) + 1;
      }
      const kinds = new Map(items.map(({ id, kind }) => [id, kind]));
      const inPanel = new Set(items.map(({ sequenceId }) => sequenceId));
      const visible = sequences.filter(({ id }) => inPanel.has(id));
      // A nest that is no longer placed anywhere still has Premiere's default name.
      const leftover = ({ name }) => /^Nested Sequence \d+$/i.test(name);
      const named = visible.some((sequence) => sequence.main && !leftover(sequence));
      return { path, typeBins, bins: project.bins.children.map(({ name }) => name), effects: newerEffects(xml), multicam: items.some(({ kind }) => kind === 'multicam'),
        proxies: items.some(({ proxyPath }) => proxyPath), afterEffects: items.some(({ kind }) => kind === 'ae-comp'),
        sequences: (visible.length ? visible : sequences).map(({ id, name, main, uses }) => ({ id, name,
          main: main && !(named && leftover({ name })),
          clips: new Set(uses.map(({ trackItemId }) => trackItemId)).size,
          comps: new Set(uses.filter(({ itemId }) => kinds.get(itemId) === 'ae-comp').map(({ itemId }) => itemId)).size })) };
    } };
}
