// node render.mjs still "1,2.5" [--w=1920 --h=1080 --n=64 --out=work/s]   PNG stills
// node render.mjs film out.mkv [--w=3840 --h=2160 --n=128 --from=0 --to=15 --fps=60 --bare --loop]
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve, extname, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';
const root = fileURLToPath(new URL('.', import.meta.url)), repo = resolve(root, '..');
const [task, arg, ...rest] = process.argv.slice(2);
const o = { w: 1920, h: 1080, n: 64, out: 'work/s', from: 0, to: 15, fps: 60, ...Object.fromEntries(rest.map(a => { const [k, v = '1'] = a.replace(/^--/, '').split('='); return [k, isNaN(v) ? v : +v]; })) };
os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
let sink, next = 0;
const server = createServer(async (req, res) => {
  try {
    const path = resolve(repo, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (![resolve(root), resolve(repo, 'brand')].some(d => path.startsWith(d + sep))) throw Error('outside');
    const data = await readFile(path);
    res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream' }).end(data);
  } catch { res.writeHead(404).end(); }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
// Frames leave the browser through a plain WebSocket: a POST of 33 MB takes ten times longer than drawing it.
server.on('upgrade', (req, s) => {
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  const size = o.w * o.h * 4; let frame = Buffer.allocUnsafe(size), at = 0, head = Buffer.alloc(0), left = 0, mask, k = 0, busy = Promise.resolve();
  s.on('error', () => {}); s.on('data', d => {
    while (d.length) {
      if (!left) { const before = head.length; head = Buffer.concat([head, d.subarray(0, 14 - before)]); const l = head[1] & 127, n = l === 127 ? 14 : l === 126 ? 8 : 6; if (head.length < n) return;
        left = l === 127 ? Number(head.readBigUInt64BE(2)) : l === 126 ? head.readUInt16BE(2) : l; mask = Buffer.from(head.subarray(n - 4, n)); k = 0; if ((head[0] & 15) === 8) return s.end(); d = d.subarray(n - before); head = Buffer.alloc(0); continue; }
      const m = Math.min(left, d.length); for (let i = 0; i < m; i++) frame[at + i] = d[i] ^ mask[(k + i) & 3]; at += m; k += m; left -= m; d = d.subarray(m);
      if (at === size) { const f = frame; frame = Buffer.allocUnsafe(size); at = 0; next++; busy = busy.then(() => sink(f)).then(() => s.write(Buffer.from([0x81, 1, 107]))); }
    } });
});
const browser = await chromium.launch({ headless: true, channel: process.env.PROMO_CHROME ? undefined : 'chrome', executablePath: process.env.PROMO_CHROME,
  args: ['--use-angle=' + (process.env.PROMO_ANGLE || 'd3d11'), '--enable-gpu', '--ignore-gpu-blocklist', '--force-color-profile=srgb', '--disable-background-networking'] });
const ffmpeg = args => { const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${o.w}x${o.h}`, '-r', String(o.fps), '-i', 'pipe:0', '-vf', 'vflip', ...args], { stdio: ['pipe', 'inherit', 'inherit'] }); p.done = once(p, 'exit'); return p; };
let code = 0;
try {
  const page = await browser.newPage();
  page.on('console', m => m.type() !== 'debug' && !/GPU stall/.test(m.text()) && console.log('page:', m.text().slice(0, 1200)));
  page.on('pageerror', e => { console.log('pageerror', e.message); code = 1; });
  await page.goto(`http://127.0.0.1:${server.address().port}/promo/index.html?w=${o.w}&h=${o.h}${o.bare ? '&bare=1' : ''}${o.loop ? '&loop=1' : ''}`);
  await page.waitForFunction('window.ready', null, { timeout: 60000 });
  let id = 0; const draw = (t, n) => page.evaluate(a => window.shoot(...a), [t, n, id++]), flush = () => page.evaluate(() => window.flush());
  if (task === 'still') {
    for (const t of String(arg).split(',').map(Number)) {
      const file = resolve(root, `${o.out}-${t.toFixed(3)}.png`); await mkdir(dirname(file), { recursive: true });
      sink = async b => { const p = ffmpeg(['-frames:v', '1', file]); p.stdin.end(b); await p.done; };
      await draw(t, o.n); await flush();
    }
  } else {
    // Near-lossless 10-bit intermediate; every deliverable is encoded from it.
    const enc = ffmpeg(['-c:v', 'hevc_nvenc', '-preset', 'p7', '-rc', 'constqp', '-qp', '8', '-pix_fmt', 'p010le', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-vf', 'vflip,scale=out_color_matrix=bt709:out_range=tv', resolve(root, arg)]);
    sink = async b => { if (!enc.stdin.write(b)) await once(enc.stdin, 'drain'); };
    const total = Math.round((o.to - o.from) * o.fps), t0 = Date.now();
    for (let i = 0; i < total; i++) { await draw(o.from + i / o.fps, o.n); if (i % 60 === 0 || i === 5) console.log(i, '/', total, ((Date.now() - t0) / 1000).toFixed(0) + 's'); }
    await flush(); if (next !== total) throw Error(`${next} of ${total} frames arrived`); enc.stdin.end(); const [c] = await enc.done; if (c) throw Error('ffmpeg ' + c);
  }
} catch (e) { console.error(e); code = 1; } finally { await browser.close(); server.close(); }
process.exit(code);
