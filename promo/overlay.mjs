// node overlay.mjs frame.png t   Lays brand/logo/svg/1-cradle.svg (drawn by the browser, not by the film) over a film frame and measures the difference.
import { chromium } from 'playwright-core'; import { readFileSync } from 'node:fs';
const [f, t = '14.5'] = process.argv.slice(2), b64 = p => readFileSync(p).toString('base64');
const b = await chromium.launch({ headless: true, channel: 'chrome' }), p = await b.newPage();
const r = await p.evaluate(async ([png, svg, t, ref]) => {
  const load = s => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = s; }), F = await load('data:image/png;base64,' + png), W = F.width, H = F.height;
  const dist = +t > 11.8 ? 55 : 21.6, cx = +t > 11.8 ? -.56 : 0, cy = +t > 11.8 ? .2 : 0, box = Math.round(512 * (2.6 / 132) / (dist * 2 * Math.tan(16 * Math.PI / 180)) * H), x = Math.round(W / 2 * (1 + cx) - box / 2), y = Math.round(H / 2 * (1 - cy) - box / 2);
  const S = await load('data:image/svg+xml;base64,' + btoa(atob(svg).replace('<svg ', `<svg width="${box * 2}" height="${box * 2}" `)));
  const mk = d => { const c = new OffscreenCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#0E0E10'; g.fillRect(0, 0, W, H); d(g); return g.getImageData(x | 0, y | 0, box + 1 | 0, box + 1 | 0).data; };
  const A = mk(g => g.drawImage(F, 0, 0)), cmp = I => { const B = mk(g => { g.imageSmoothingQuality = 'high'; g.drawImage(I, x, y, box, box); }); let sum = 0, mx = 0, over = 0, n = 0; for (let i = 0; i < A.length; i++) { if (i % 4 === 3) continue; const d = Math.abs(A[i] - B[i]); sum += d; mx = Math.max(mx, d); over += d > 8; n++; }
  return { boxPx: box, meanDiff: (sum / n).toFixed(3), maxDiff: mx, over8: (over / n * 100).toFixed(3) + '%' }; };
  const big = new OffscreenCanvas(4096, 4096); big.getContext('2d').drawImage(S, 0, 0, 4096, 4096); return { svg: cmp(await createImageBitmap(big, { resizeWidth: box, resizeHeight: box, resizeQuality: 'high' })), brandPng: cmp(await load('data:image/png;base64,' + ref)) };
}, [b64(f), b64('../brand/logo/svg/1-cradle.svg'), t, b64('../brand/logo/png/1-cradle.png')]); console.log(f, r); await b.close();
