// node export.mjs [master|share|hero|vertical|stills|webp ...]   Encodes promo/dist from the intermediates in work/ (see README for the renders).
import { spawnSync } from 'node:child_process'; import { mkdirSync, statSync } from 'node:fs'; import os from 'node:os';
os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); mkdirSync('dist', { recursive: true });
const ff = (...a) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a], { stdio: 'inherit' }); if (r.status) process.exit(r.status); }, size = f => console.log(f, (statSync(f).size / 1e6).toFixed(2) + ' MB');
const tag = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'], web = ['-pix_fmt', 'yuv420p', '-movflags', '+faststart', ...tag];
const snd = ['-i', 'assets/score.wav', '-map', '0:v', '-map', '1:a', '-af', 'volume=-1dB', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000'];
const jobs = {
  master: () => { const f = 'dist/totalcollect-film-4k60.mp4'; ff('-i', 'work/wide.mkv', ...snd, '-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-profile:v', 'high', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-maxrate', '44M', '-bufsize', '66M', '-spatial-aq', '1', '-temporal-aq', '1', ...web, f); size(f); },
  share: () => { const f = 'dist/totalcollect-film-1080p.mp4'; ff('-i', 'work/wide.mkv', ...snd, '-vf', 'scale=1920:1080:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-maxrate', '8M', '-bufsize', '12M', ...web, f); size(f); },
  vertical: () => { const f = 'dist/totalcollect-film-9x16.mp4'; ff('-i', 'work/tall.mkv', ...snd, '-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-maxrate', '10M', '-bufsize', '16M', ...web, f); size(f); },
  hero: () => {
    for (const p of [1, 2]) ff('-i', 'work/loop.mkv', '-an', '-c:v', 'libx264', '-preset', 'slow', '-b:v', '3400k', '-maxrate', '6M', '-bufsize', '8M', '-pass', String(p), '-passlogfile', 'work/x264', ...web, ...(p === 1 ? ['-f', 'null', '-'] : ['dist/hero-loop.mp4']));
    for (const p of [1, 2]) ff('-i', 'work/loop.mkv', '-an', '-c:v', 'libvpx-vp9', '-b:v', '3000k', '-maxrate', '5500k', '-pix_fmt', 'yuv420p', '-row-mt', '1', '-tile-columns', '2', '-deadline', 'good', '-cpu-used', p === 1 ? '4' : '2', ...tag, '-pass', String(p), '-passlogfile', 'work/vp9', ...(p === 1 ? ['-f', 'null', '-'] : ['dist/hero-loop.webm']));
    ff('-ss', '3.9', '-i', 'work/loop.mkv', '-frames:v', '1', '-q:v', '2', 'dist/hero-poster.jpg'); ['mp4', 'webm'].forEach(e => size('dist/hero-loop.' + e)); size('dist/hero-poster.jpg'); },
  stills: () => { ff('-ss', '14.5', '-i', 'work/wide.mkv', '-frames:v', '1', '-vf', 'scale=1920:1080:flags=lanczos', '-q:v', '2', 'dist/poster.jpg'); size('dist/poster.jpg'); },
  webp: () => { const f = 'dist/totalcollect-film.webp'; ff('-i', 'work/wide.mkv', '-an', '-vf', 'fps=15,scale=800:450:flags=lanczos', '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', '58', '-compression_level', '5', '-loop', '0', f); size(f); } };
for (const j of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(jobs)) jobs[j]();
