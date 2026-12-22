import { destinationNames, pathKey } from './planner.js';
import { pointerHtml } from './pointer.js';

export async function sequenceContents({ lstat, readdir, join }, src, dest, warnings) {
  const files = [];
  const directories = [dest];
  const errors = [];
  const claim = destinationNames((from, to) => warnings.push('collision renamed: ' + from + ' → ' + to));
  async function visit(source, target) {
    try {
      const names = await readdir(source);
      for (const name of names.sort()) {
        const path = join(source, name);
        try {
          const info = await lstat(path);
          if (info.isDirectory()) {
            const child = claim(target, name, true);
            directories.push(child);
            await visit(path, child);
          } else if (info.isFile()) {
            files.push({ src: path, dest: claim(target, name), size: info.size });
          } else {
            throw new Error('Unsupported sequence member');
          }
        } catch (error) {
          errors.push(path + ' (' + error.message + ')');
        }
      }
    } catch (error) {
      errors.push(source + ' (' + error.message + ')');
    }
  }
  try {
    if (!(await lstat(src)).isDirectory()) throw new Error('Expected a sequence folder');
    await visit(src, dest);
  } catch (error) {
    errors.push(src + ' (' + error.message + ')');
  }
  return { files, directories, errors };
}

export async function copyFiles(plan, prepared, io, { hash, concurrency = 4, progress = () => {} }) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error('Invalid copy concurrency');
  const { output, protect, dirname, directory, regular, readText, append, stat, atomicWrite, copy, digest, writeText } = io;
  const journalPath = output('.totalcollect/journal.jsonl');
  await directory(dirname(journalPath));
  const previous = new Map();
  let journal = '';
  if (await regular(journalPath)) journal = await readText(journalPath);
  for (const line of journal.split('\n').filter(Boolean)) {
    try {
      const entry = JSON.parse(line);
      previous.set(entry.dest, entry);
    } catch {
      // An interruption can leave the last journal line incomplete.
    }
  }
  let journalTail = Promise.resolve();
  let separator = journal && !journal.endsWith('\n') ? '\n' : '';
  function record(entry) {
    const line = separator + JSON.stringify(entry) + '\n';
    separator = '';
    const write = journalTail.then(() => append(journalPath, line));
    journalTail = write.catch(() => {});
    return write;
  }

  const manifest = new Map();
  async function copyOne({ src, dest, size }) {
    const entry = { src, dest, size, mtimeMs: null };
    let owned = false;
    try {
      const source = await stat(src);
      if (!source.isFile()) throw new Error('Expected a regular source file');
      entry.size = source.size;
      entry.mtimeMs = source.mtimeMs;
      const target = output(dest);
      if (pathKey(src) === pathKey(target)) {
        if (hash) manifest.set(dest, await digest(src));
        return 'in-place';
      }
      protect(target);
      await directory(dirname(target));
      const current = await regular(target);
      const prior = previous.get(dest);
      const sameSource = typeof prior?.src === 'string' && pathKey(prior.src) === pathKey(src);
      if (prior?.status === 'done' && sameSource && prior.size === source.size &&
          prior.mtimeMs === source.mtimeMs && current?.size === source.size &&
          current.mtimeMs === prior.destMtimeMs) {
        if (!hash) return 'skipped';
        const currentHash = await digest(target);
        if ((!prior.hash || prior.hash === currentHash) && await digest(src) === currentHash) {
          if (!prior.hash) await record({ ...prior, hash: currentHash });
          manifest.set(dest, currentHash);
          return 'skipped';
        }
      }
      if (io.rejectUnowned && current && !sameSource) {
        throw new Error('Destination belongs to another file');
      }
      // Refusing beats overwriting work someone did inside the package. FAT and some NAS drives round times to 2 seconds.
      const stamps = [prior?.destMtimeMs, prior?.relinkedMtimeMs].filter(Number.isFinite);
      const knownStamp = prior?.relinkedMtimeMs !== undefined || !/\.aep$/i.test(dest);
      if (io.rejectUnowned && current && prior?.status === 'done' && knownStamp && stamps.length
          && stamps.every((stamp) => Math.abs(current.mtimeMs - stamp) > 2000)) {
        throw new Error('Edited inside the package since it was collected, so it was left untouched. Package into a new folder');
      }
      if (io.rejectUnowned && !current) await record({ ...entry, status: 'pending' });
      owned = true;
      await atomicWrite(target, async (partial) => {
        await copy(src, partial);
        const after = await stat(src);
        if (after.size !== source.size || after.mtimeMs !== source.mtimeMs) throw new Error('Source changed during copy');
        if (hash) {
          entry.hash = await digest(partial);
          if (entry.hash !== await digest(src)) throw new Error('Checksum mismatch after copy');
        }
      }, { newOnly: !current });
      const done = { ...entry, destMtimeMs: (await stat(target)).mtimeMs, status: 'done' };
      previous.set(dest, done);
      await record(done);
      if (hash) manifest.set(dest, entry.hash);
      return 'copied';
    } catch (error) {
      if (!io.rejectUnowned || owned) await record({ ...entry, status: 'failed', error: error.message }).catch(() => {});
      return dest + ' (' + error.message + ')';
    }
  }

  const results = [];
  const pointerResults = [];
  let completed = 0;
  const jobs = [
    ...plan.copies.map((copy, index) => async () => {
      const sequence = prepared.get(copy.dest);
      const errors = [...(sequence?.errors ?? [])];
      let copied = false;
      let inPlace = pathKey(copy.src) === pathKey(output(copy.dest));
      for (const folder of sequence?.directories ?? []) {
        try {
          if (inPlace && (await stat(output(folder))).isDirectory()) continue;
          protect(output(folder));
          if (await directory(output(folder))) copied = true;
        } catch (error) {
          errors.push(folder + ' (' + error.message + ')');
        }
      }
      for (const file of sequence?.files ?? [copy]) {
        const result = await copyOne(file);
        if (result === 'copied') copied = true;
        else if (result === 'in-place') inPlace = true;
        else if (result !== 'skipped') errors.push(result);
      }
      const status = errors.length ? 'failed' : copied ? 'copied' : inPlace ? 'in-place' : 'skipped';
      results[index] = { dest: copy.dest, status, errors };
      progress(++completed, jobs.length, results[index]);
    }),
    ...plan.pointers.map((pointer, index) => async () => {
      try {
        const target = io.resolvePointer?.(pointer);
        if (target && !successful.has(target)) {
          throw new Error('Pointer target was not collected');
        }
        const path = output(pointer.at);
        protect(path);
        const content = pointerHtml(pointer.target, pointer);
        if (io.rejectUnowned && await regular(path)) {
          if (await readText(path) !== content) throw new Error('Pointer destination is occupied');
        } else {
          await atomicWrite(path, (partial) => writeText(partial, content));
        }
        pointerResults[index] = { dest: pointer.at, status: 'written' };
      } catch (error) {
        pointerResults[index] = { dest: pointer.at, status: 'failed', errors: [error.message] };
      }
      progress(++completed, jobs.length, pointerResults[index]);
    }),
  ];
  let next = 0;
  async function runUntil(limit) {
    await Promise.all(Array.from({ length: Math.min(concurrency, limit - next) }, async () => {
      while (next < limit) await jobs[next++]();
    }));
  }
  await runUntil(plan.copies.length);
  const successful = new Set(results.filter(({ status }) => status !== 'failed').map(({ dest }) => dest));
  await runUntil(jobs.length);
  async function relinked(dest, path) {
    const prior = previous.get(dest);
    if (prior?.status === 'done') await record({ ...prior, relinkedMtimeMs: (await stat(path)).mtimeMs });
  }
  return { results, pointerResults, manifest, relinked };
}
