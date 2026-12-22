// node build.mjs -> five SVG marks (flat, front-on) and lockups. The "scattering" is layered blurred light, clipped to each shape.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const out = fileURLToPath(new URL('../', import.meta.url));
const rr = (cx, cy, w, h, r) => `<rect x="${cx-w/2}" y="${cy-h/2}" width="${w}" height="${h}" rx="${r}"/>`;
// mid: body, deep: thick shaded side, glow: light leaving the material, rim: thin lit edge
const M = {
  wax:   { mid:'#F3C48C', deep:'#C97A3A', glow:'#FFF0D6', through:'#FF9A4A' },
  honey: { mid:'#F28A1E', deep:'#B53C08', glow:'#FFD680', through:'#FF5A1F' },
  jade1: { mid:'#2E9A72', deep:'#0B5440', glow:'#A5EBB8', through:'#63D98A' },
  jade2: { mid:'#45B086', deep:'#16694F', glow:'#BDF2C6', through:'#86E596' },
  jade3: { mid:'#66C49C', deep:'#268062', glow:'#D3F8D6', through:'#A9EE9F' },
  peach: { mid:'#F58B69', deep:'#C23F24', glow:'#FFDCBE', through:'#FF6038' },
  ice1:  { mid:'#1D5FC2', deep:'#0A2C74', glow:'#7DB9F7', through:'#2F9BFF' },
  ice2:  { mid:'#4A93E6', deep:'#1B55B4', glow:'#B4DCFF', through:'#4CC3FF' },
  ice3:  { mid:'#9CCBF7', deep:'#4C8FDE', glow:'#EAF7FF', through:'#7FE0FF' },
  sea:   { mid:'#23889A', deep:'#0A4557', glow:'#96E3DF', through:'#35D0B8' },
  sand:  { mid:'#F4C27E', deep:'#CF7F34', glow:'#FFF1D2', through:'#FF9F4D' },
};
let n = 0;
// s: shape markup. bleed: [shape, colour] of neighbours whose light soaks into this one. soft: scale of the blurs.
function body(s, mat, { bleed = [], soft = 1, box = [0,0,512,512], carve = '' } = {}) {
  const c = M[mat], id = 'm' + ++n, [x,y,w,h] = box, q = (v) => +(v*soft).toFixed(2);
  const b = (k) => `<filter id="${id}b${k}" filterUnits="userSpaceOnUse" x="-80" y="-80" width="672" height="672" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${q(k)}"/></filter>`;
  const f = (k) => `filter="url(#${id}b${k})"`;
  const line = (col, width, o, dx, dy, k) => `<g fill="none" stroke="${col}" stroke-width="${q(width)}" opacity="${o}" transform="translate(${q(dx)} ${q(dy)})" ${f(k)}>${s}</g>`;
  return `<defs><clipPath id="${id}">${s}</clipPath>${[2,12,20,30].map(b).join('')}
<linearGradient id="${id}g" gradientUnits="userSpaceOnUse" x1="${x+w*.12}" y1="${y}" x2="${x+w*.88}" y2="${y+h}"><stop offset="0" stop-color="${c.glow}"/><stop offset=".34" stop-color="${c.mid}"/><stop offset=".78" stop-color="${c.deep}"/><stop offset="1" stop-color="${c.mid}"/></linearGradient></defs>
<g clip-path="url(#${id})"><rect width="512" height="512" fill="${c.mid}"/><rect width="512" height="512" fill="url(#${id}g)" opacity=".8"/>
${line(c.glow, 54, .75, 4, 6, 20)}${line(c.through, 46, .95, -10, -12, 20)}${line(c.glow, 16, .8, -2, -3, 12)}
${bleed.map(([shape, col, o = .8]) => `<g fill="${col}" opacity="${o}" ${f(30)}>${shape}</g>`).join('')}${carve}
${line('#fff', 3, .5, 1.2, 1.6, 2)}</g>`;
}
const arc = (cx, cy, R, t, deg) => { // C ring with round ends, open to the right, as one outline
  const a = deg*Math.PI/180, r = R-t/2, o = R+t/2, p = (q, s) => `${(cx+q*Math.cos(a)).toFixed(2)} ${(cy+s*q*Math.sin(a)).toFixed(2)}`;
  return `<path d="M${p(o,-1)}A${o} ${o} 0 1 0 ${p(o,1)}A${t/2} ${t/2} 0 0 0 ${p(r,1)}A${r} ${r} 0 1 1 ${p(r,-1)}A${t/2} ${t/2} 0 0 0 ${p(o,-1)}Z"/>`;
};
const marks = {
  '1-cradle'() {
    const c = arc(256,256,146,96,43), t = rr(256,256,132,132,42);
    return body(c,'wax',{bleed:[[t,'#FF6A1C',.62]],box:[62,62,388,388]}) + body(t,'honey',{soft:.62,box:[190,190,132,132]});
  },
  '2-clips'() { // a cut on a timeline: two clips across, one down
    const a = rr(187,132,246,136,52), b = rr(384,132,128,136,52), c = rr(256,331,144,234,52);
    return body(a,'jade1',{bleed:[[b,'#A6F0B4',.45]],soft:.95,box:[64,64,246,136]}) + body(b,'jade3',{soft:.8,box:[320,64,128,136]}) + body(c,'jade2',{bleed:[[a,'#0B5440',.2]],soft:.9,box:[184,214,144,234]});
  },
  '3-parcel'() {
    const s = rr(256,256,384,384,116), tee = '<path d="M40 172H472V220H280V480H232V220H40Z"/>';
    const f = (k) => `<filter id="p${k}" filterUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><feGaussianBlur stdDeviation="${k}"/></filter>`;
    const carve = `<defs>${f(16)}${f(7)}<clipPath id="pc">${tee}</clipPath></defs><g fill="#FFE9CF" opacity=".8" filter="url(#p16)">${tee}</g>
<g clip-path="url(#pc)"><rect width="512" height="512" fill="#FFF0DE"/><g fill="none" stroke="#FF9C6E" stroke-width="14" opacity=".6" transform="translate(3 4)" filter="url(#p7)">${tee}</g></g>`;
    return body(s,'peach',{carve,box:[64,64,384,384]});
  },
  '4-layers'() {
    const w = 252, r = 78, a = rr(190,190,w,w,r), b = rr(256,256,w,w,r), c = rr(322,322,w,w,r);
    return body(a,'ice1',{bleed:[[b,'#58B0FF',.45]],soft:.9,box:[64,64,w,w]}) + body(b,'ice2',{bleed:[[c,'#C4ECFF',.5]],soft:.9,box:[130,130,w,w]}) + body(c,'ice3',{soft:.9,box:[196,196,w,w]});
  },
  '5-fit'() {
    const g = 7, R = 54, x = 256, r = 112, neck = 30; // two halves, a round tab seated in a round socket
    const knob = (rad, half) => { const dx = Math.sqrt(rad*rad-half*half); return [half, rad, dx]; };
    const [h1, r1, d1] = knob(R, neck), [h2, r2, d2] = knob(R+2*g, neck+2*g), cx = x+g+d2+1;
    const left = `<path d="M${64+r} 64H${x-g}V${256-h1}H${(cx-d1).toFixed(1)}A${r1} ${r1} 0 1 1 ${(cx-d1).toFixed(1)} ${256+h1}H${x-g}V448H${64+r}A${r} ${r} 0 0 1 64 ${448-r}V${64+r}A${r} ${r} 0 0 1 ${64+r} 64Z"/>`;
    const right = `<path d="M${448-r} 64H${x+g}V${256-h2}H${(cx-d2).toFixed(1)}A${r2} ${r2} 0 1 1 ${(cx-d2).toFixed(1)} ${256+h2}H${x+g}V448H${448-r}A${r} ${r} 0 0 0 448 ${448-r}V${64+r}A${r} ${r} 0 0 0 ${448-r} 64Z"/>`;
    return body(left,'sea',{bleed:[[right,'#FFC27A',.35]],box:[64,64,260,384]}) + body(right,'sand',{bleed:[[left,'#2BA69B',.4]],box:[256,64,192,384]});
  },
};
mkdirSync(out+'svg',{recursive:true});
const inner = {};
for (const [name, fn] of Object.entries(marks)) {
  inner[name] = fn();
  writeFileSync(`${out}svg/${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${inner[name]}</svg>\n`);
}
const names = Object.keys(marks), title = { '1-cradle':'Cradle','2-clips':'Clips','3-parcel':'Parcel','4-layers':'Layers','5-fit':'Fit' };
// ids must stay unique when one page inlines several marks, so pages use <img>
const img = (k, z) => `<img src="../svg/${k}.svg" width="${z}" height="${z}">`;
const css = `*{box-sizing:border-box}body{margin:0;font-family:'Inter Tight',Inter,sans-serif;font-weight:500}.lock{display:flex;align-items:center;letter-spacing:-.028em}img{display:block}`;
for (const k of names) for (const [tone, ink] of [['on-light','#1D1D1F'],['on-dark','#F4F2EE']])
  writeFileSync(`${out}src/lock-${k}-${tone}.html`, `<style>${css}.lock{width:1240px;height:320px;padding:32px;gap:44px;font-size:148px;color:${ink}}</style><div class="lock">${img(k,256)}<span>TotalCollect</span></div>`);
const row = (k, i) => `<section><div class="n">${i+1}<b>${title[k]}</b></div><div class="p l">${img(k,208)}</div><div class="p l wide"><div class="lock">${img(k,68)}TotalCollect</div></div><div class="p d wide"><div class="lock">${img(k,68)}TotalCollect</div></div><div class="p d z">${[48,32,20].map(z=>img(k,z)).join('')}</div></section>`;
writeFileSync(out+'src/overview.html', `<style>${css}body{width:1600px;background:#fff;padding:32px;color:#1D1D1F}section{display:flex;gap:12px;margin-bottom:12px;height:264px}section:last-child{margin:0}.n{width:104px;font-size:32px;padding-top:4px}.n b{display:block;font-size:18px;font-weight:500;color:#6B6B70;margin-top:4px}.p{border-radius:16px;display:flex;align-items:center;justify-content:center;flex:none}.l{background:#F4F2EE}.d{background:#1E1E1F;color:#F4F2EE}.l:not(.wide){width:320px}.wide{width:440px}.lock{gap:14px;font-size:46px}.z{flex:1;gap:16px}</style>${names.map(row).join('')}`);
