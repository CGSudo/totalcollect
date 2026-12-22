// Usage: node tools/verify-paths.cjs <collected.prproj>
const { lstat, readFile, readdir } = require('node:fs/promises');
const { dirname, resolve } = require('node:path');

async function main() {
  if (!/\.prproj$/i.test(process.argv[2] ?? '')) throw new Error('Pass a collected .prproj file.');
  const { verifyPackage, verificationSummary } = await import('../src/core/verify.js');
  const project = resolve(process.argv[2]);
  const root = dirname(project);
  const projects = [project];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && /\.aep$/i.test(entry.name)) projects.push(resolve(entry.parentPath, entry.name));
  }
  const result = await verifyPackage(root, projects, {
    readBytes: readFile,
    statIfPresent: (path) => lstat(path).catch((error) => {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }),
  });
  console.log(verificationSummary(result));
  for (const { project, path, reason } of result.problems) console.error(project + ' — ' + path + ' — ' + reason);
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
