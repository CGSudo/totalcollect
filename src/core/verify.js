import { verifyAepStructure } from './aep.js';
import { gunzip } from './gzip.js';
import { absolute, inside, parentPath, pathKey, pathString } from './planner.js';
import { premiereMediaPaths } from './prproj.js';

const projectType = (path) => /\.prproj$/i.test(path) ? 'premiere' : /\.aep$/i.test(path) ? 'afterEffects' : null;

function resolvePath(path, base) {
  if (/^file:/i.test(path)) {
    path = decodeURIComponent(path.slice(5)).replace(/^\/{1,3}(?=[a-z]:[\\/])/i, '').replace(/^\/\/\//, '/');
  }
  if (/^[a-z]:(?![\\/])|^[a-z][a-z\d+.-]+:/i.test(path)) throw new Error('Unsupported file path');
  if (/^[a-z]:\/|^\/\//i.test(base) && /^[\\/](?![\\/])/.test(path)) {
    path = absolute(base).root + path.slice(1);
  }
  return pathString(absolute(path.replaceAll('\\', '/'), base));
}

// io.statIfPresent uses lstat so links and redirected folders cannot pass as packaged files.
export async function verifyPackage(root, projects, io, leftOut = []) {
  root = resolvePath(root, '/');
  const rootKey = pathKey(root);
  const checked = { premiere: 0, afterEffects: 0 };
  const problems = [];
  const expectedOutside = new Map(leftOut.map(([key, , spare]) => [key, spare]));
  const outside = new Set();
  const pending = [...projects];
  const visited = new Set();
  const inspected = new Map();

  function inspect(path) {
    const key = pathKey(path);
    if (!inspected.has(key)) inspected.set(key, io.statIfPresent(path));
    return inspected.get(key);
  }

  async function check(target, folder = false) {
    if (!inside(pathKey(target), rootKey)) return 'Outside the package';
    for (let dir = folder ? target : parentPath(target); ; dir = parentPath(dir)) {
      const entry = await inspect(dir);
      if (!entry) return 'Missing directory: ' + dir;
      if (!entry.isDirectory()) return 'Redirected or invalid directory: ' + dir;
      if (pathKey(dir) === rootKey) break;
      if (parentPath(dir) === dir) return 'Outside the package';
    }
    if (folder) return null;
    const entry = await inspect(target);
    return !entry ? 'Missing file' : !entry.isFile() ? 'Redirected or invalid file' : null;
  }

  function problem(project, path, reason) {
    problems.push({ project, path, reason });
  }

  for (const input of pending) {
    const project = resolvePath(input, root);
    const type = projectType(project);
    if (!type || visited.has(pathKey(project))) continue;
    visited.add(pathKey(project));

    try {
      const invalid = await check(project);
      if (invalid) {
        problem(project, project, invalid);
        continue;
      }
      const bytes = await io.readBytes(project);
      const parsed = type === 'premiere'
        ? { footage: premiereMediaPaths(new TextDecoder().decode(gunzip(bytes))).map((fullpath) => ({ fullpath })) }
        : verifyAepStructure(bytes);
      for (const reason of parsed.warnings ?? []) problem(project, project, reason);
      const links = new Set();
      for (const { fullpath, isFolderTarget } of parsed.footage) {
        try {
          const target = resolvePath(fullpath, parentPath(project));
          const key = JSON.stringify([pathKey(target), Boolean(isFolderTarget)]);
          if (links.has(key)) continue;
          links.add(key);
          checked[type]++;
          if (expectedOutside.get(pathKey(target))) continue;
          if (!inside(pathKey(target), rootKey) && expectedOutside.has(pathKey(target))) {
            outside.add(target);
            continue;
          }
          const reason = await check(target, isFolderTarget);
          if (reason) problem(project, target, reason);
          else if (!isFolderTarget && projectType(target)) pending.push(target);
        } catch (error) {
          problem(project, fullpath, error.message);
        }
      }
    } catch (error) {
      problem(project, project, error.message);
    }
  }
  return { ok: problems.length === 0, checked, problems, ...(outside.size ? { leftOut: [...outside] } : {}) };
}

export const leftOutWarning = ({ leftOut = [] }) => leftOut.length
  ? [leftOut.length + ' links left at the original location because of your options: ' + leftOut.slice(0, 10).join(', ')
    + (leftOut.length > 10 ? ' …' : '')] : [];

export function verificationSummary({ ok, checked, problems }) {
  return 'Verification ' + (ok ? 'passed' : 'failed') + ' · PR links checked ' + checked.premiere
    + ' · AE links checked ' + checked.afterEffects + ' · ' + problems.length + ' problems';
}
