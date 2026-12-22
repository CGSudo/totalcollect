// Builds the download files into dist/. Usage: node tools/build-release.mjs [v0.6.0]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = join(root, 'dist');
const { version } = JSON.parse(readFileSync(join(root, 'plugin', 'manifest.json'), 'utf8'));
const tag = process.argv[2];
if (tag && tag !== 'v' + version) throw new Error(`The tag is ${tag}, but plugin/manifest.json says ${version}`);
const engine = readFileSync(join(root, 'engine', 'Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)[1];
if (engine !== version) console.warn(`Warning: plugin/manifest.json says ${version}, but engine/Cargo.toml says ${engine}`);
const script = join(root, 'setup', 'build.ps1');
if (!existsSync(script)) throw new Error('setup/build.ps1 is missing. The installer source is needed to build a release.');

// The installer build also makes the panel package and the exe it contains.
const result = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { cwd: root, stdio: 'inherit' });
if (result.status !== 0) throw new Error('Installer build failed');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
const setup = `TotalCollect-${version}-Setup.exe`;
copyFileSync(join(root, 'setup', 'dist', setup), join(dist, setup));
copyFileSync(join(root, 'setup', 'build', 'payload', 'panel.ccx'), join(dist, `TotalCollect-${version}.ccx`));
copyFileSync(join(root, 'setup', 'build', 'payload', 'TotalCollect.exe'), join(dist, 'TotalCollect.exe'));
for (const name of ['LICENSE', 'NOTICE', 'THIRD-PARTY.md']) copyFileSync(join(root, name), join(dist, name));
const sums = readdirSync(dist).map((name) => createHash('sha256').update(readFileSync(join(dist, name))).digest('hex') + '  ' + name);
writeFileSync(join(dist, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
console.log(sums.join('\n'));
