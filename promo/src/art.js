// Everything drawn flat: the made-up media on the tiles, the words, the logo textures.
import * as THREE from 'three';
import { LANES } from './cues.js';

export const rng = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const F = (w, px) => `${w} ${px}px "Inter Tight"`;
const mix = (a, b, k) => { const p = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)); const A = p(a), B = p(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * k).toString(16).padStart(2, '0')).join(''); };
const DARK = '#1C0E07', PALE = '#FFF0D6';
const NAMES = {
  MOV: ['ridge_sunrise_02', 'harbour_wide', 'dunes_tracking', 'night_city_A', 'road_north_04', 'ridge_dusk', 'harbour_fog', 'dunes_close'],
  MP4: ['city_timelapse', 'road_drone', 'ridge_aerial', 'harbour_boat', 'dunes_wind', 'city_rooftop', 'road_rain', 'ridge_clouds'],
  PNG: ['title_card', 'poster_moon', 'lower_third', 'end_frame', 'map_route', 'badge_round', 'paper_edge', 'frame_mask'],
  WAV: ['score_main', 'wind_ridge', 'harbour_bells', 'voice_take_3', 'footsteps', 'room_tone', 'engine_low', 'score_end'],
  AEP: ['title_open', 'map_move', 'logo_sting', 'lower_thirds', 'end_cards', 'route_line', 'titles_v2', 'counter'],
  TTF: ['Headline-Bold', 'Text-Regular', 'Text-Medium', 'Headline-Black', 'Caption-Light', 'Text-Bold', 'Display-Thin', 'Caption-Regular'] };

function scene(g, w, h, kind, tint, r) {
  const sky = g.createLinearGradient(0, 0, 0, h), night = kind === 'city' || r() < .25;
  sky.addColorStop(0, mix(tint, DARK, night ? .82 : .45)); sky.addColorStop(.62, mix(tint, PALE, night ? .05 : .6)); sky.addColorStop(1, mix(tint, DARK, .3));
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  const sx = w * (.25 + r() * .5), sy = h * (.34 + r() * .14), sr = h * (.09 + r() * .06);
  const halo = g.createRadialGradient(sx, sy, 0, sx, sy, sr * 6); halo.addColorStop(0, PALE + 'cc'); halo.addColorStop(1, PALE + '00');
  g.fillStyle = halo; g.fillRect(0, 0, w, h); g.fillStyle = '#FFF8EA'; g.beginPath(); g.arc(sx, sy, sr, 0, 7); g.fill();
  const ridge = (y, amp, col, rough = 1) => { const p = [r() * 9, r() * 9, r() * 9]; g.fillStyle = col; g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x += 3) { const u = x / w; let v = Math.sin(u * 5 + p[0]) + .55 * Math.sin(u * 11 + p[1]) + rough * (.22 * Math.abs(Math.sin(u * 31 + p[2])) + .1 * Math.sin(u * 83 + p[0])); g.lineTo(x, y - amp * v); } g.lineTo(w, h); g.fill(); };
  if (kind === 'ridge') for (let i = 0; i < 5; i++) ridge(h * (.55 + i * .1), h * (.075 - i * .004), mix(mix(tint, PALE, .35), DARK, .2 + i * .19));
  if (kind === 'dunes') for (let i = 0; i < 4; i++) ridge(h * (.6 + i * .12), h * .06, mix(mix(tint, PALE, .4 - i * .1), DARK, i * .22), 0);
  if (kind === 'harbour') { const s = g.createLinearGradient(0, h * .6, 0, h); s.addColorStop(0, mix(tint, PALE, .45)); s.addColorStop(1, mix(tint, DARK, .8)); ridge(h * .6, h * .02, mix(tint, DARK, .5)); g.fillStyle = s; g.fillRect(0, h * .6, w, h);
    for (let i = 0; i < 60; i++) { const y = h * (.61 + Math.pow(r(), 1.5) * .38), l = w * (.02 + r() * .1) * (y / h); g.fillStyle = '#FFF3DC' + (i % 2 ? '66' : '33'); g.fillRect(sx - l / 2 + (r() - .5) * w * .12, y, l, h * .006); }
    g.fillStyle = DARK; const bx = w * (.68 + r() * .12); g.beginPath(); g.moveTo(bx - w * .07, h * .66); g.lineTo(bx + w * .07, h * .66); g.lineTo(bx + w * .05, h * .7); g.lineTo(bx - w * .05, h * .7); g.fill(); g.beginPath(); g.moveTo(bx, h * .42); g.lineTo(bx + w * .055, h * .645); g.lineTo(bx, h * .645); g.fill(); }
  if (kind === 'city') for (let l = 0; l < 3; l++) for (let x = -20; x < w;) { const bw = w * (.05 + r() * .07), bh = h * (.2 + r() * .3) * (1 - l * .12); g.fillStyle = mix(mix(tint, DARK, .45), DARK, l * .42); g.fillRect(x, h - bh, bw, bh);
    if (l) for (let yy = h - bh + 8; yy < h - 8; yy += h * .035) for (let xx = x + 6; xx < x + bw - 8; xx += w * .014) if (r() < .35) { g.fillStyle = PALE + (r() < .4 ? 'ee' : '77'); g.fillRect(xx, yy, w * .006, h * .015); } x += bw + 2; }
  if (kind === 'road') { ridge(h * .6, h * .05, mix(tint, DARK, .55)); g.fillStyle = mix(tint, DARK, .72); g.fillRect(0, h * .62, w, h); g.fillStyle = '#120904'; g.beginPath(); g.moveTo(w * .49, h * .62); g.lineTo(w * .51, h * .62); g.lineTo(w * .82, h); g.lineTo(w * .18, h); g.fill();
    g.fillStyle = PALE; for (let i = 0; i < 7; i++) { const a = Math.pow(i / 7, 2.2), b = Math.pow((i + .5) / 7, 2.2), y = v => h * (.62 + .38 * v), k = v => w * .012 * v; g.beginPath(); g.moveTo(w / 2 - k(a), y(a)); g.lineTo(w / 2 + k(a), y(a)); g.lineTo(w / 2 + k(b), y(b)); g.lineTo(w / 2 - k(b), y(b)); g.fill(); } }
}

function face(g, w, h, type, tint, v, r) {
  const head = h * .19;
  g.fillStyle = mix(tint, DARK, .04); g.fillRect(0, 0, w, h);
  g.save(); g.translate(0, head); g.beginPath(); g.rect(0, 0, w, h - head); g.clip();
  const H = h - head;
  if (type === 'MOV' || type === 'MP4') scene(g, w, H, NAMES[type][v].split('_')[0].replace('night', 'city'), tint, r);
  else if (type === 'WAV') { g.fillStyle = mix(tint, DARK, .72); g.fillRect(0, 0, w, H); const n = 58; for (let i = 0; i < n; i++) { const u = i / n, e = .12 + .88 * Math.abs(Math.sin(u * 7 + v) * Math.sin(u * 23 + v * 2)) * (.6 + .4 * r()), b = H * .4 * e; g.fillStyle = mix(tint, PALE, .1 + .5 * e); g.beginPath(); g.roundRect(w * (.05 + .9 * u), H / 2 - b, w * .0085, b * 2, 4); g.fill(); } }
  else if (type === 'TTF') { g.fillStyle = v % 2 ? mix(tint, DARK, .06) : mix(tint, '#F28A1E', .3); g.fillRect(0, 0, w, H); g.fillStyle = DARK; g.font = F([800, 400, 500, 900, 300, 700, 200, 400][v], H * .86); g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText(['Aa', 'Rg', '&', 'Gg', 'fi', 'Qe', 'Kk', '?!'][v], w / 2, H * .77); g.textAlign = 'left'; }
  else if (type === 'AEP') { g.fillStyle = mix(tint, DARK, .74); g.fillRect(0, 0, w, H); g.strokeStyle = mix(tint, PALE, .2) + '33'; g.lineWidth = w * .002; for (let i = 1; i < 10; i++) { g.beginPath(); g.moveTo(w * i / 10, 0); g.lineTo(w * i / 10, H); g.stroke(); if (i < 6) { g.beginPath(); g.moveTo(0, H * i / 6); g.lineTo(w, H * i / 6); g.stroke(); } }
    for (let c = 0; c < 2; c++) { const y0 = H * (.8 - c * .1 - r() * .1), y1 = H * (.2 + r() * .2 + c * .15), a = w * .1, b = w * .9; g.strokeStyle = c ? mix(tint, PALE, .75) : '#FF8A2E'; g.lineWidth = w * .008; g.beginPath(); g.moveTo(a, y0); g.bezierCurveTo(a + w * (.3 + r() * .2), y0, b - w * (.4 + r() * .2), y1, b, y1); g.stroke();
      for (const [x, y] of [[a, y0], [b, y1]]) { g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.fillStyle = PALE; g.fillRect(-w * .016, -w * .016, w * .032, w * .032); g.restore(); } } }
  else { // PNG: flat graphics
    g.fillStyle = mix(tint, PALE, .35); g.fillRect(0, 0, w, H); const c = [mix(tint, '#C9551C', .75), DARK, '#F28A1E', '#FFF6E6'];
    if (v % 4 === 0) { g.fillStyle = c[0]; g.fillRect(0, 0, w, H); g.fillStyle = c[3]; g.font = F(700, H * .3); g.fillText('North', w * .08, H * .5); g.fillRect(w * .085, H * .62, w * .4, H * .05); }
    if (v % 4 === 1) { g.fillStyle = c[1]; g.fillRect(0, 0, w, H); g.fillStyle = c[3]; g.beginPath(); g.arc(w * .5, H * .5, H * .33, 0, 7); g.fill(); g.fillStyle = c[1]; g.beginPath(); g.arc(w * .58, H * .44, H * .29, 0, 7); g.fill(); }
    if (v % 4 === 2) { const q = H / 8; for (let y = 0; y < 8; y++) for (let x = 0; x * q < w; x++) { g.fillStyle = (x + y) % 2 ? '#F6DDB6' : '#E4C08E'; g.fillRect(x * q, y * q, q, q); } g.fillStyle = c[2]; g.beginPath(); g.roundRect(w * .08, H * .6, w * .62, H * .24, H * .05); g.fill(); }
    if (v % 4 === 3) { g.fillStyle = c[2]; for (let i = 0; i < 4; i++) { g.beginPath(); g.arc(w * .5, H * 1.05, H * (.95 - i * .22), Math.PI, 0); g.fill(); g.fillStyle = c[(i + 1) % 2 ? 3 : 0]; } } }
  g.restore();
  g.textBaseline = 'middle'; g.fillStyle = DARK; g.font = F(700, h * .115); g.fillText(type, w * .045, head * .54);
  g.font = F(500, h * .088); g.globalAlpha = .8; g.textAlign = 'right'; g.fillText(NAMES[type][v] + '.' + type.toLowerCase(), w * .955, head * .54); g.globalAlpha = 1; g.textAlign = 'left';
}

export function atlas(max) {
  const S = 8192, W = 1024, H = 640, c = canvas(S, S), g = c.getContext('2d'), cells = {};
  const at = (x, y, w, h, fn) => { g.save(); g.translate(x, y); g.beginPath(); g.rect(0, 0, w, h); g.clip(); fn(); g.restore(); return [x / S, 1 - (y + h) / S, w / S, h / S]; };
  LANES.forEach((l, k) => cells[l.type] = [...Array(8)].map((_, v) => at(v * W, k * H, W, H, () => face(g, W, H, l.type, l.tint, v, rng(k * 97 + v * 13 + 5)))));
  cells.hero = at(0, 6 * H, 3072, 1920, () => face(g, 3072, 1920, 'MOV', '#F28A1E', 0, rng(5)));
  cells.offline = at(3072, 6 * H, 2048, 1280, () => { const w = 2048, h = 1280; g.fillStyle = '#161618'; g.fillRect(0, 0, w, h); g.strokeStyle = '#8C8C92'; g.lineWidth = 14; g.setLineDash([54, 40]); g.beginPath(); g.roundRect(90, 90, w - 180, h - 180, 90); g.stroke(); g.fillStyle = '#DADADF'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = F(600, 210); g.fillText('Media offline', w / 2, h / 2); });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = max; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return { tex: t, cells };
}

// White-on-clear label; returns texture plus its size in em.
export function label(text, weight, { px = 300, track = -.025, color = '#F4F2EE' } = {}) {
  const m = canvas(8, 8).getContext('2d'); m.font = F(weight, px); m.letterSpacing = track * px + 'px';
  const w = Math.ceil(m.measureText(text).width + px * .3), h = Math.ceil(px * 1.4), c = canvas(w, h), g = c.getContext('2d');
  g.font = m.font; g.letterSpacing = m.letterSpacing; g.fillStyle = color; g.textBaseline = 'alphabetic'; g.fillText(text, px * .15, px * 1.02);
  return finish(c, w / px, h / px);
}
export function finish(c, em, emH) {
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.premultiplyAlpha = true;
  return { tex: t, w: em, h: emH };
}
const load = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
export async function raster(svg, S) { const i = await load(URL.createObjectURL(new Blob([svg.replace('<svg ', `<svg width="${S}" height="${S}" `)], { type: 'image/svg+xml' }))), c = canvas(S, S); c.getContext('2d').drawImage(i, 0, 0, S, S); return c; }
export async function logo(px) { // px: size of the settled mark on screen, so it can be laid down pixel for pixel
  const svg = await (await fetch('../brand/logo/svg/1-cradle.svg')).text();
  // The 3D pieces wear the logo's own paint. Dropping the clip lets the paint run past the edge, so the solid's silhouette does the cutting.
  const open = svg.replace(/<g clip-path="url\(#m[12]\)">/g, '<g>'), cut = open.lastIndexOf('<g><rect'), firstEnd = open.indexOf('<defs><clipPath id="m2">');
  const ring = open.slice(0, firstEnd) + '</svg>', tile = open.slice(0, open.indexOf('>') + 1) + open.slice(firstEnd);
  if (cut < 0 || firstEnd < 0) throw Error('logo SVG changed shape');
  const [r, t, full, word] = [await raster(ring, 3072), await raster(tile, 4096), await raster(svg, 2048), await load('../brand/logo/png/1-cradle-wordmark-on-dark.png')];
  const w = canvas(1500, 320); w.getContext('2d').drawImage(word, 640, 160, 1500, 320, 0, 0, 1500, 320);
  return { ring: finish(r, 1, 1).tex, tile: finish(t, 1, 1).tex, full: finish(full, 1, 1), raw: await (async () => { const c = canvas(px, px), g = c.getContext('2d'); g.drawImage(await createImageBitmap(await raster(svg, 4096), { resizeWidth: px, resizeHeight: px, resizeQuality: 'high' }), 0, 0); return Object.assign(finish(c, 1, 1).tex, { colorSpace: THREE.NoColorSpace, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); })(), word: finish(w, 1500 / 296, 320 / 296) };
}
export function honeyFace(wide, high, round) { // the panel's own Package button: HONEY in brand/logo/src/panel-art.mjs
  const h = 400, w = Math.round(h * wide / high), c = canvas(w, h), g = c.getContext('2d'), r = h * round / high;
  const shape = () => { g.beginPath(); g.roundRect(0, 0, w, h, r); }; shape(); g.clip();
  const base = g.createLinearGradient(w * .1, 0, w * .9, h); [[0, '#FFC274'], [.5, '#F79A35'], [1, '#EC7E22']].forEach(a => base.addColorStop(...a)); g.fillStyle = base; g.fillRect(0, 0, w, h);
  for (const [color, width, alpha, dy, blur] of [['#FF8A3A', .36, .75, -.05, .2], ['#FFDFA6', .12, .55, .02, .07], ['#FFFFFF', .036, .35, .018, .018]]) {
    g.save(); g.filter = `blur(${h * blur}px)`; g.globalAlpha = alpha; g.strokeStyle = color; g.lineWidth = h * width; g.translate(0, h * dy); shape(); g.stroke(); g.restore(); }
  return finish(c, wide, high);
}
export function slabFace() { // the project's timeline panel: ruler, two picture tracks, two sound tracks
  const c = canvas(2340, 822), g = c.getContext('2d'); g.fillStyle = '#19191B'; g.fillRect(0, 0, 2340, 822); g.fillStyle = '#77777E'; g.font = F(500, 30); g.textBaseline = 'middle';
  for (let i = 0; i <= 80; i++) g.fillRect(170 + i * 26.4, i % 10 ? 84 : 66, 3, i % 10 ? 14 : 32); for (let i = 0; i < 8; i++) g.fillText('00:' + String(i * 5).padStart(2, '0'), 170 + i * 264, 42);
  ['V2', 'V1', 'A1', 'A2'].forEach((n, i) => { g.fillStyle = '#242427'; g.fillRect(150, 118 + i * 170, 2150, 154); g.fillStyle = '#9A9AA2'; g.font = F(600, 44); g.fillText(n, 52, 118 + i * 170 + 78); });
  return finish(c, 1, 1).tex;
}
export function clipFace(w, name, sound, r) { // pale art, tinted by the clip's material colour
  const W = Math.round(w * 300), H = 154, c = canvas(W, H), g = c.getContext('2d'); g.fillStyle = sound ? '#8d8d8d' : '#c4c4c4'; g.fillRect(0, 0, W, H); g.fillStyle = sound ? '#6a6a6a' : '#a2a2a2'; g.fillRect(0, 0, W, 46);
  if (sound) { g.fillStyle = '#fff'; for (let x = 10; x < W - 8; x += 9) { const b = 40 * (.12 + Math.abs(Math.sin(x * .013) * Math.sin(x * .047 + 1)) * (.55 + .45 * r())); g.fillRect(x, 100 - b, 5, b * 2); } }
  else for (let x = 0; x < W; x += 180) { g.fillStyle = '#e6e6e6'; g.beginPath(); g.arc(x + 118, 82, 15, 0, 7); g.fill(); g.fillStyle = '#7a7a7a'; g.beginPath(); g.moveTo(x, H); for (let u = 0; u <= 180; u += 12) g.lineTo(x + u, 118 - 22 * Math.sin(u * .035 + .4) - 6 * Math.sin(u * .11)); g.lineTo(x + 180, H); g.fill(); g.fillStyle = '#b2b2b2'; g.fillRect(x + 178, 46, 3, H); }
  g.fillStyle = '#161616'; g.font = F(600, 30); g.textBaseline = 'middle'; if (W > 200) g.fillText(name, 14, 24); return finish(c, 1, 1).tex;
}
