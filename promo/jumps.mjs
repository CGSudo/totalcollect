// node jumps.mjs film.mp4   Mean frame-to-frame change (0-255), flags spikes against their neighbours, frozen and black frames.
import { spawnSync } from 'node:child_process';
const w = 160, h = 90, b = spawnSync('ffmpeg', ['-v', 'error', '-i', process.argv[2], '-vf', `scale=${w}:${h}:flags=area`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 1e9 }).stdout, n = b.length / (w * h), d = [], lum = [];
for (let f = 0; f < n; f++) { let s = 0, l = 0; for (let i = 0; i < w * h; i++) { const v = b[f * w * h + i]; l += v; if (f) s += Math.abs(v - b[(f - 1) * w * h + i]); } d.push(s / w / h); lum.push(l / w / h); }
const spikes = []; for (let f = 3; f < n - 3; f++) { const near = [d[f - 3], d[f - 2], d[f + 2], d[f + 3]].sort((a, b) => a - b)[2]; if (d[f] > 1.2 && d[f] > near * 2.2) spikes.push(`${(f / 60).toFixed(2)}s ${d[f].toFixed(1)} vs ${near.toFixed(1)}`); }
let still = 0, run = 0; for (let f = 1; f < n; f++) { run = d[f] < .02 ? run + 1 : 0; if (f < 60 * 12) still = Math.max(still, run); }
console.log({ frames: n, spikes, longestFreezeBefore12s: (still / 60).toFixed(2) + 's', darkestFrame: Math.min(...lum).toFixed(1) });
