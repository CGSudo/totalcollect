import { sha256 } from '../../src/core/hash.js';
import { parentPath, pathKey } from '../../src/core/planner.js';
import { isAbsolute, join, resolve } from './paths.js';

const missing = (error) => ['ENOENT', 'ENOTDIR'].includes(error.code)
  || /no such file or directory/i.test(error.message);
const exists = (error) => error.code === 'EEXIST' || /already exists/i.test(error.message);
export const yieldToHost = () => new Promise((done) => setTimeout(done, 0));

export function diskIO(fs) {
  async function lstat(path) {
    const info = await fs.lstat(path);
    // unverified: Stats field availability is platform-specific in UXP.
    return { size: info.size, mtimeMs: info.mtimeMs ?? new Date(info.mtime).getTime(),
      nlink: info.nlink, isFile: () => info.isFile(), isDirectory: () => info.isDirectory() };
  }
  async function inspect(path) {
    try { return await lstat(path); } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  async function readFile(path) {
    return new Uint8Array(await fs.readFile(path));
  }
  async function readdir(path, options) {
    const names = await fs.readdir(path);
    if (!options?.withFileTypes) return names;
    const entries = [];
    for (const name of names) {
      const info = await inspect(join(path, name));
      if (info) entries.push({ name, ...info });
    }
    return entries;
  }
  async function freeBytes(path) {
    if (typeof fs.statfs !== 'function') return;
    while (!await inspect(path)) {
      const parent = parentPath(path);
      if (parent === path) return;
      path = parent;
    }
    const { bavail, bsize } = await fs.statfs(path);
    return Number(bavail) * Number(bsize);
  }
  return { lstat, stat: lstat, readFile, readdir, inspect, freeBytes };
}

export function destinationIO(fs, disk, destination, inventory) {
  const root = resolve(destination);
  const rootKey = pathKey(root);
  const within = (path, folder) => path === folder || path.startsWith(folder.replace(/\/$/, '') + '/');
  const protectedPaths = new Set([inventory.input, ...inventory.files.map(({ path }) => path),
    ...inventory.afterEffects.map(({ path }) => path)].filter(isAbsolute).map((path) => pathKey(path)));
  const sources = inventory.files.filter(({ path, type }) => isAbsolute(path) && type === 'directory')
    .map(({ path }) => pathKey(path));
  for (const { src, isFolder } of inventory.plannedCopies ?? []) if (isFolder) sources.push(pathKey(src));
  const output = (relative) => {
    const target = resolve(root, relative);
    if (!within(pathKey(target), rootKey)) throw new Error('Collect target escaped the destination');
    return target;
  };
  function protect(path) {
    const key = pathKey(path);
    if (protectedPaths.has(key) || sources.some((source) => within(key, source))) {
      throw new Error('Destination overlaps project source: ' + path);
    }
  }
  protect(root);
  async function directory(path) {
    const parent = parentPath(path);
    if (parent !== path) await directory(parent);
    const info = await disk.inspect(path);
    if (info?.isDirectory()) return false;
    if (info || !within(pathKey(path), rootKey)) throw new Error('Redirected or missing destination folder: ' + path);
    protect(path);
    try {
      await fs.mkdir(path);
      return true;
    } catch (error) {
      if (!exists(error) || !(await disk.lstat(path)).isDirectory()) throw error;
      return false;
    }
  }
  async function regular(path) {
    const info = await disk.inspect(path);
    if (info && (!info.isFile() || info.nlink > 1)) throw new Error('Redirected or occupied output file: ' + path);
    return info;
  }
  async function atomicWrite(path, write, { newOnly = false } = {}) {
    protect(path);
    await directory(parentPath(path));
    await regular(path);
    const partial = output('.totalcollect/staging/' + path.slice(root.replace(/\/$/, '').length + 1) + '.partial');
    protect(partial);
    await directory(parentPath(partial));
    if (await regular(partial)) await fs.unlink(partial);
    // unverified: replace-by-rename behavior on Windows, UNC and NAS needs a host test.
    await write(partial);
    if (newOnly && await regular(path)) throw new Error('Output file is occupied: ' + path);
    try {
      await fs.rename(partial, path);
    } catch (error) {
      // A copy of a read-only original is read-only too, and Windows will not rename over it.
      if (!await regular(path)) throw error;
      await fs.unlink(path);
      await fs.rename(partial, path);
    }
  }
  async function digest(path) {
    const fd = await fs.open(path, 'r');
    const hash = sha256();
    const buffer = new ArrayBuffer(1024 * 1024);
    try {
      for (;;) {
        const { bytesRead, buffer: result } = await fs.read(fd, buffer, 0, buffer.byteLength, -1);
        if (!bytesRead) return hash.hex();
        hash.update(new Uint8Array(result ?? buffer, 0, bytesRead));
        await yieldToHost();
      }
    } finally {
      await fs.close(fd);
    }
  }
  const readText = async (path) => new TextDecoder().decode(await disk.readFile(path));
  const writeText = (path, content) => fs.writeFile(path, content, { flag: 'wx', encoding: 'utf-8' });
  const writeBytes = (path, bytes) => fs.writeFile(path, bytes, { flag: 'wx' });
  async function append(path, content) {
    protect(path);
    await fs.writeFile(path, content, { flag: 'a', encoding: 'utf-8' });
  }
  return { output, protect, dirname: parentPath, directory, regular, atomicWrite, digest, readText, writeText,
    append, stat: disk.stat, statIfPresent: disk.inspect, readBytes: disk.readFile, writeBytes, rejectUnowned: true,
    copy: (source, partial) => fs.copyFile(source, partial, 1), // UV_FS_COPYFILE_EXCL
    resolvePointer: ({ at, target }) => resolve('/' + at, '..', target).slice(1),
  };
}

export function oldRegistrations(registry, pluginId, runningVersion) {
  const matches = registry?.plugins?.filter((entry) => entry.pluginId === pluginId) ?? [];
  if (matches.length > 1) return true;
  const installed = matches[0]?.versionString ?? matches[0]?.version;
  if (typeof installed !== 'string' || !/^\d+(?:\.\d+)*$/.test(installed)) return false;
  const current = runningVersion.split('.').map(Number);
  const registered = installed.split('.').map(Number);
  for (let index = 0; index < Math.max(current.length, registered.length); index++) {
    const delta = (registered[index] ?? 0) - (current[index] ?? 0);
    if (delta) return delta > 0;
  }
  return false;
}
