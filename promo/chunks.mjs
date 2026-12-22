// node chunks.mjs wide|tall|loop    Long renders in one-second pieces: a hung GPU costs one piece, and a stopped render resumes.
import { spawn, spawnSync } from 'node:child_process'; import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
const name = process.argv[2], [from, to, ...a] = { wide: [0, 15, '--w=3840', '--h=2160'], tall: [0, 15, '--w=1080', '--h=1920'], loop: [3.75, 11.55, '--w=1920', '--h=1080', '--loop', '--bare'] }[name], dir = `work/${name}`;
mkdirSync(dir, { recursive: true }); const list = [], t0 = Date.now();
for (let t = from; t < to - 1e-6; t += 1) {
  const end = Math.min(to, t + 1), f = `${dir}/${t.toFixed(2).padStart(5, '0')}.mkv`; list.push(f); if (existsSync(f)) continue;
  for (let k = 0; ; k++) {
    // from 12.2 s nothing moves, so there is nothing to blur
    const p = spawn(process.execPath, ['render.mjs', 'film', f + '.part.mkv', ...a, `--from=${t}`, `--to=${end}`, `--n=${t >= 13 ? 32 : 160}`], { stdio: 'inherit' }), kill = setTimeout(() => spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']), 240000);
    const code = await new Promise(r => p.once('exit', r)); clearTimeout(kill); if (code === 0) break; if (k === 3) throw Error('gave up at ' + t); console.log('retry', t);
  }
  renameSync(f + '.part.mkv', f); console.log(name, end, 's done', ((Date.now() - t0) / 1000).toFixed(0) + 's');
}
writeFileSync(`${dir}/list.txt`, list.map(f => `file '${f.split('/').pop()}'`).join('\n')); const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-i', `${dir}/list.txt`, '-c', 'copy', `work/${name}.mkv`], { stdio: 'inherit' }); process.exit(r.status);
