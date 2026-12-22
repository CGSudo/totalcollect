// node panel-art.mjs -> plugin/art-*.png: every lit element of the panel, in the logo's own material (build.mjs) and shape (1-cradle-animate.svg).
// UXP has no blur or inset shadow, so the light is drawn here once. Needs Chrome (set CHROME to its path) and ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const src = readFileSync(at('build.mjs'), 'utf8'), pick = (a, b) => src.slice(src.indexOf(a), src.indexOf(b));
const extra = `ash: { mid:'#3C3A39', deep:'#302E2D', glow:'#5F5B58', through:'#4C4643' },
  amber: { mid:'#F79A35', deep:'#E0701A', glow:'#FFDF9A', through:'#FF7A2C' }, cream: { mid:'#D6C8BA', deep:'#B5A494', glow:'#F6EADD', through:'#DDBFA4' }, stone: { mid:'#857D76', deep:'#655E58', glow:'#B3AAA1', through:'#8F7F72' },
  rose: { mid:'#F07A62', deep:'#C2402E', glow:'#FFD3C0', through:'#FF5A48' }, jade1:`;
const { body, rr } = new Function(pick('const rr', '// mid:') + pick('const M = {', 'const marks').replace('jade1:', extra) + 'return { body, rr }')();

const hole = (outer, inner) => `<path fill-rule="evenodd" clip-rule="evenodd" d="${outer}${inner}"/>`;
const box = (x, y, w, h, r) => `M${x+r} ${y}H${x+w-r}A${r} ${r} 0 0 1 ${x+w} ${y+r}V${y+h-r}A${r} ${r} 0 0 1 ${x+w-r} ${y+h}H${x+r}A${r} ${r} 0 0 1 ${x} ${y+h-r}V${y+r}A${r} ${r} 0 0 1 ${x+r} ${y}Z`;
const poly = (pts, r) => pts.map((b, i) => { const a = pts.at(i-1), c = pts[(i+1) % pts.length], go = (t) => { const l = Math.hypot(t[0]-b[0], t[1]-b[1]); return [b[0]+(t[0]-b[0])/l*r, b[1]+(t[1]-b[1])/l*r].map((v) => v.toFixed(2)).join(' '); };
  return `${i ? 'L' : 'M'}${go(a)}Q${b.join(' ')} ${go(c)}`; }).join('') + 'Z';
const path = (d) => `<path d="${d}"/>`, disc = (r, x = 256, y = 256) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const diamond = (r) => [[256, 256-r], [256+r, 256], [256, 256+r], [256-r, 256]];
// Wide parts: the same light, but it fades with the height, so a long button has no dark box in the middle.
let count = 0;
function slab(w, h, r, [top, mid, low, edge, rim]) {
  const id = 's' + ++count, shape = rr(w/2, h/2, w, h, r), blur = (k, n) => `<filter id="${id}${n}" filterUnits="userSpaceOnUse" x="${-h}" y="${-h}" width="${w+2*h}" height="${3*h}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${k}"/></filter>`;
  const line = (color, width, opacity, dy, n) => `<g fill="none" stroke="${color}" stroke-width="${width}" opacity="${opacity}" transform="translate(0 ${dy})" filter="url(#${id}${n})">${shape}</g>`;
  return { w, h, view: [w, h], art: `<defs><clipPath id="${id}">${shape}</clipPath>${blur(h*.2, 'a')}${blur(h*.07, 'b')}${blur(.8, 'c')}<linearGradient id="${id}g" x1=".1" y1="0" x2=".9" y2="1"><stop offset="0" stop-color="${top}"/><stop offset=".5" stop-color="${mid}"/><stop offset="1" stop-color="${low}"/></linearGradient></defs>
<g clip-path="url(#${id})"><rect width="${w}" height="${h}" fill="url(#${id}g)"/>${line(edge, h*.36, .75, -h*.05, 'a')}${line(rim, h*.12, .55, h*.02, 'b')}${line('#fff', 1.6, .35, .8, 'c')}</g>` };
}
const HONEY = ['#FFC274', '#F79A35', '#EC7E22', '#FF8A3A', '#FFDFA6'], ASH = ['#4A4643', '#3B3836', '#34312F', '#4E4742', '#5C5651'], LIT = ['#3A3633', '#36322F', '#34302D', '#3A3531', '#4A4440'], PICK = ['#69625C', '#58524D', '#504A46', '#6A6058', '#8C837B'];
const pill = (mat, w, h, r, soft) => ({ w, h, view: [w, h], art: body(rr(w/2, h/2, w, h, r), mat, { soft, box: [0, 0, w, h] }) });
const wide = (a) => ({ ...a, w: a.w*2, h: a.h*2 }); // body() paints 512 units at most
// Cream (the C) marks what is chosen. Orange (the tile) is only for the button that starts the work, and for progress.
// Icons are a grey holder around a pale core.
const two = (holder, core, [x, y, w, h], soft = .62, mat = 'stone') => icon(body(holder, mat, { bleed: [[core, '#FFF1E2', .5]] }) + body(core, 'cream', { soft, box: [x, y, w, h] }));
const icon = (art, size = 56) => ({ w: size, h: size, view: [512, 512], art });
const mark = (d, color, width = 58) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const CHECK = 'M160 266L228 334L354 192';
const outline = (a, b, c, width) => { // CHECK as one filled shape, so it can carry light too
  const h = width/2, n = (p, q) => { const l = Math.hypot(q[0]-p[0], q[1]-p[1]); return [-(q[1]-p[1])/l*h, (q[0]-p[0])/l*h]; }, u = n(a, b), v = n(b, c), go = (p, t, k) => [p[0]+k*t[0], p[1]+k*t[1]];
  const s = go(a, u, -1), z = go(c, v, -1), d = [b[0]-a[0], b[1]-a[1]], t = [b[0]-c[0], b[1]-c[1]], k = ((z[0]-s[0])*t[1]-(z[1]-s[1])*t[0])/(d[0]*t[1]-d[1]*t[0]), P = (p) => p.map((x) => x.toFixed(2)).join(' '), arc = `A${h} ${h} 0 0 1 `;
  return path(`M${P(s)}L${P(go(s, d, k))}L${P(z)}${arc}${P(go(c, v, 1))}L${P(go(b, v, 1))}${arc}${P(go(b, u, 1))}L${P(go(a, u, 1))}${arc}${P(s)}Z`);
};
const bar = (y, w, x = 56) => rr(x + w/2, y, w, 92, 46);
const cradle = readFileSync(at('../svg/1-cradle-animate.svg'), 'utf8').replace(/^[\s\S]*?-->/, '').replace('</svg>', '');

const STEPS = 25, ring = 200;
function frame(i) { // the logo as progress: the C closes as files arrive and the tile grows with it
  const p = i / STEPS, own = (s) => s.replace(/id="(\w+)"/g, `id="$1f${i}"`).replace(/url\(#(\w+)\)/g, `url(#$1f${i})`);
  const mask = `<mask id="u${i}" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><path d="M362.78 156.43A146 146 0 1 0 362.78 355.57" pathLength="1" fill="none" stroke="#fff" stroke-width="98" stroke-linecap="round" stroke-dasharray="1 2" stroke-dashoffset="${1-p}"/></mask>`;
  const [rings, tile] = cradle.split('<g id="tile">');
  return `${mask}<path d="M362.78 156.43A146 146 0 1 0 362.78 355.57" fill="none" stroke="#2A2827" stroke-width="96" stroke-linecap="round"/>`
    + (i ? `<g mask="url(#u${i})">${own(rings)}</g>` : '') + `<g transform="translate(256 256) scale(${.35+.65*p}) translate(-256 -256)">${own('<g id="tile">' + tile)}</g>`;
}

const art = {
  go: wide(slab(360, 44, 10, HONEY)), quiet: wide(slab(360, 36, 9, ASH)), lit: slab(360, 136, 20, LIT), pick: slab(240, 56, 14, PICK),
  on: pill('cream', 80, 48, 24, .3), off: pill('ash', 80, 48, 24, .3), knob: icon(body(disc(252), 'ash', { soft: 1.6 }), 40), 'knob-off': icon(body(disc(252), 'ash', { soft: 1.6 }) + `<circle cx="256" cy="256" r="252" fill="#fff" opacity=".28"/>`, 40),
  tick: icon(body(disc(250), 'cream', { soft: 1.6 }) + mark(CHECK, '#2B1103', 56), 44), untick: icon(body(disc(250), 'ash', { soft: 1.6 }) + '<circle cx="256" cy="256" r="176" fill="#1a1918"/>', 44),
  dot: icon(body(disc(250), 'honey', { soft: 1.6 }), 44),
  'frame-on': pill('stone', 96, 96, 16, .4), 'frame-off': pill('ash', 96, 96, 16, .4),
  sequence: icon(body(bar(116, 260), 'stone', { soft: .75, box: [56, 70, 260, 92] }) + body(bar(256, 400), 'cream', { soft: .75, box: [56, 210, 400, 92] }) + body(bar(396, 180, 156), 'stone', { soft: .75, box: [156, 350, 180, 92] })),
  video: two(hole(box(42, 96, 428, 320, 96), box(112, 166, 288, 180, 40)), path(poly([[214, 190], [324, 256], [214, 322]], 22)), [214, 190, 110, 132]),
  image: icon((() => { const holder = rr(256, 256, 428, 380, 110), sun = disc(54, 190, 190), hill = path(poly([[110, 396], [270, 226], [420, 396]], 40)); return body(holder, 'stone', { box: [42, 66, 428, 380], bleed: [[hill, '#FFF1E2', .7], [sun, '#FFF1E2', .5]] }) + body(sun, 'cream', { soft: .5, box: [136, 136, 108, 108] }) + body(hill, 'cream', { soft: .7, box: [110, 226, 310, 170] }); })()),
  music: icon((() => { const m = rr(256, 256, 92, 388, 46), l = rr(126, 256, 92, 212, 46), r = rr(386, 256, 92, 212, 46); return [l, r].map((s, i) => body(s, 'stone', { soft: .75, box: [80+260*i, 150, 92, 212], bleed: [[m, '#FFF1E2', .8]] })).join('') + body(m, 'cream', { soft: .75, box: [210, 62, 92, 388] }); })()),
  graphics: icon((() => { const b = rr(204, 200, 292, 292, 92), c = disc(124, 330, 330); return body(b, 'stone', { box: [58, 54, 292, 292], bleed: [[c, '#FFF1E2', .7]] }) + body(c, 'cream', { soft: .9, box: [206, 206, 248, 248] }); })()),
  effects: two(hole(poly(diamond(226), 62), poly(diamond(128), 26)), path(poly(diamond(92), 26)), [180, 180, 152, 152]),
  fonts: icon((() => { const c = '<path fill-rule="evenodd" clip-rule="evenodd" d="M50 268a164 164 0 1 0 328 0a164 164 0 1 0 -328 0ZM136 268a78 78 0 1 1 156 0a78 78 0 1 1 -156 0Z"/>', s = rr(414, 268, 92, 328, 46); return body(c, 'stone', { bleed: [[s, '#FFF1E2', .7]] }) + body(s, 'cream', { soft: .7, box: [368, 104, 92, 328] }); })()),
  folder: two(path('M46 156a62 62 0 0 1 62-62h72a62 62 0 0 1 48 23l16 20a40 40 0 0 0 31 15h129a62 62 0 0 1 62 62v142a62 62 0 0 1-62 62H108a62 62 0 0 1-62-62Z'), rr(256, 290, 150, 132, 42), [181, 224, 150, 132]),
  done: icon((() => { const t = outline([164, 262], [230, 328], [352, 194], 66); return body(disc(236), 'wax', { bleed: [[t, '#FF6A1C', .75]] }) + body(t, 'honey', { soft: .5, box: [130, 160, 256, 204] }); })(), 208),
  hold: icon(body(disc(236), 'sand') + mark('M206 188V324M306 188V324', '#8A3A08', 56), 208),
  bad: icon(body(disc(236), 'rose') + mark('M256 158V276M256 354V355', '#4A0F07', 60), 208),
  ring: { w: ring*(STEPS+1), h: ring, view: [512*(STEPS+1), 512], art: Array.from({ length: STEPS+1 }, (_, i) => `<svg x="${512*i}" width="512" height="512" viewBox="0 0 512 512">${frame(i)}</svg>`).join('') },
};

const temp = mkdtempSync(join(tmpdir(), 'panel-art-')), chrome = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
let y = 0;
const placed = Object.entries(art).map(([name, a]) => { const top = y; y += a.h + 8; return { name, top, ...a }; }), width = Math.max(...placed.map((a) => a.w));
writeFileSync(join(temp, 'sheet.html'), `<!doctype html><body style="margin:0;background:transparent">${placed.map((a) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${a.view.join(' ')}" width="${a.w}" height="${a.h}" style="position:absolute;left:0;top:${a.top}px">${a.art}</svg>`).join('')}`);
execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--default-background-color=00000000', `--user-data-dir=${join(temp, 'profile')}`, `--window-size=${width},${y}`, `--screenshot=${join(temp, 'sheet.png')}`, pathToFileURL(join(temp, 'sheet.html')).href], { stdio: 'ignore' });
for (const { name, top, w, h } of placed) execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(temp, 'sheet.png'), '-vf', `crop=${w}:${h}:0:${top}`, '-compression_level', '9', '-pred', 'mixed', at(`../../../plugin/art-${name}.png`)]);
