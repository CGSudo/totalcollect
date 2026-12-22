import { absolute, parentPath, pathString } from '../../src/core/planner.js';

const win = /^(?:[a-z]:[\\/]|[\\/]{2})/i;
export const isAbsolute = (path) => typeof path === 'string' && (win.test(path) || path.startsWith('/'));
export const basename = (path, suffix = '') => {
  const name = path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? '';
  return suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
};
export const extname = (path) => basename(path).match(/(?<=.)\.[^.]*$/)?.[0] ?? '';
export const join = (...parts) => parts.filter(Boolean).join('/').replaceAll('\\', '/');
export const resolve = (...parts) => parts.reduce((base, path) => pathString(absolute(path, base)), '/');

function relative(from, to) {
  const a = absolute(from);
  const b = absolute(to);
  const key = (part) => win.test(from) ? part.toLowerCase() : part;
  if (key(a.root) !== key(b.root)) return to;
  let common = 0;
  while (common < Math.min(a.parts.length, b.parts.length)
    && key(a.parts[common]) === key(b.parts[common])) common++;
  return [...a.parts.slice(common).map(() => '..'), ...b.parts.slice(common)].join('/');
}

const fileURLToPath = (value) => {
  const path = decodeURIComponent(value.slice(5));
  if (/^\/{1,3}[a-z]:\//i.test(path)) return path.replace(/^\/+/, '');
  return path.startsWith('///') ? path.slice(2) : path;
};
const dialect = { basename, extname, join, isAbsolute, relative, dirname: parentPath, normalize: resolve };
export const paths = { ...dialect, resolve, sep: '/', win32: dialect, posix: dialect, fileURLToPath };
export const nativePath = (path) => win.test(path) ? path.replaceAll('/', '\\') : path;
