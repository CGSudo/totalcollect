// The whole soundtrack, computed here from nothing: no samples, no libraries. D major, 120 BPM, on the times in src/cues.js.
import { writeFileSync } from 'node:fs';
import { DUR, SNAPS, CLICK, LANES, landAt, RELINK, HERO_LAND, FOLD, THUD, RING, FLAT } from './src/cues.js';
const SR = 48000, N = DUR * SR, TAU = 2 * Math.PI, { sin, exp, min, max, abs, pow, floor } = Math;
let seed = 11; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }, noise = () => rnd() * 2 - 1;
const bus = () => [new Float32Array(N), new Float32Array(N)], dry = bus(), wet = bus(), hz = m => 440 * pow(2, (m - 69) / 12), sat = x => min(1, max(0, x)), S = x => { x = sat(x); return x * x * (3 - 2 * x); };
function add(t, len, f, { gain = 1, pan = 0, send = .25 } = {}) { const a = floor(t * SR), n = floor(len * SR), th = (pan + 1) * Math.PI / 4, l = Math.cos(th) * 1.2, r = sin(th) * 1.2; for (let i = 0; i < n; i++) { const k = a + i; if (k < 0 || k >= N) continue; const v = f(i / SR, i) * gain * min(1, (n - i) / 200); dry[0][k] += v * l; dry[1][k] += v * r; wet[0][k] += v * l * send; wet[1][k] += v * r * send; } }
const lp = fc => { let y = 0; return (x, f = fc) => y += (1 - exp(-TAU * f / SR)) * (x - y); };
const bp = (fc, q) => { let a = 0, b = 0; return (x, f = fc) => { const g = 2 * sin(Math.PI * min(f, 6000) / SR); b += g * a; const h = x - b - a / q; a += g * h; return a; }; };
// struck body: a few decaying partials plus a short breath of contact noise
const strike = (t, f, { gain = .1, decay = .5, parts = [[1, 1], [2.76, .35], [5.4, .12]], nz = .25, ...o } = {}) => { const b = bp(f * 3, .8); add(t, decay * 6, s => parts.reduce((v, [m, a]) => v + a * sin(TAU * f * m * s) * exp(-s * (1 + m * .6) / decay), 0) * (1 - exp(-s * 2500)) + nz * b(noise()) * exp(-s * 190), { gain, ...o }); };
const WOOD = [[1, 1], [2.57, .28], [4.9, .08]], GLASS = [[1, 1], [2.01, .32], [3.02, .2], [4.21, .12], [6.3, .05]];

// room: air, before the click and after
{ const l = lp(320), r = lp(300); for (let i = 0; i < N; i++) { const t = i / SR, g = .035 * S(t / .6) * (1 - .88 * S((t - 3.3) / .25) * (1 - S((t - 4.45) / .2))) * (1 - S((t - 13) / 2)); dry[0][i] += l(noise()) * g * 2; dry[1][i] += r(noise()) * g * 2; } }

// pad: detuned voices with a slowly opening filter
function pad(a, b, notes, gain, bright, att = .7, rel = .7) { notes.forEach((m, k) => { for (const d of [-.07, .06]) { const f = hz(m + d), p = rnd() * 6, L = lp(500); add(a, b - a + rel, s => { const x = s / (b - a), env = S(s / att) * (1 - S((s - (b - a)) / rel)); let v = 0; for (let h = 1; h < 9; h++) v += sin(TAU * f * h * s + p * h) / h * (h % 2 ? 1 : .6); return L(v, bright[0] + (bright[1] - bright[0]) * sat(x)) * env * (1 + .08 * sin(s * 2.3 + k)); }, { gain: gain * (k ? .5 : .26) / notes.length, pan: (k / (notes.length - 1 || 1) - .5) * 1.2 + d * 4, send: .5 }); } }); }
pad(0, 3.2, [38, 50, 57, 60, 64], .34, [260, 620], .5, .18);           // Dm9, unsettled, cut dead by the last snap
pad(CLICK + .02, 6.5, [38, 50, 57, 62, 66], .30, [240, 1300], .5, .5);   // D
pad(6.5, 8.5, [43, 50, 59, 62, 69], .36, [900, 1900], .4, .4);           // G
pad(8.5, THUD - .1, [45, 52, 57, 64, 69], .36, [1500, 3800], .3, .06);    // A, inhaling
pad(THUD + .02, 12.6, [38, 50, 57, 62, 66, 69], .42, [900, 1500], .5, 2.2); // home

// shot 1: loose tiles brushing past, no rhythm on purpose
for (let i = 0; i < 17; i++) { const t = .1 + 2.9 * pow(rnd(), .9); strike(t, 900 + rnd() * 2300, { gain: .03 + rnd() * .035, decay: .05 + rnd() * .09, parts: rnd() < .5 ? WOOD : GLASS, pan: rnd() * 1.8 - .9, send: .7 }); }
{ const b = bp(700, 1.4); add(0, 1.6, s => b(noise(), 500 + 900 * exp(-s * 2)) * S(s / .12) * exp(-s * 2.1), { gain: .16, pan: -.2, send: .5 }); }
// shot 2: three snaps
SNAPS.forEach((t, k) => { const big = k === 2 ? 1.35 : 1, h = bp(2600 - k * 300, .9); add(t, .5, s => h(noise()) * exp(-s * 130) * 1.6 + .55 * sin(TAU * (190 - 20 * k) * s * (1 + .5 * exp(-s * 40))) * exp(-s * 26) + .22 * sin(TAU * (1240 - k * 160) * s + 3 * sin(TAU * 46 * s) * exp(-s * 6)) * exp(-s * 13), { gain: .52 * big, pan: [-.55, .25, .5][k], send: .16 }); });
// shot 3: the button. Down, up, and a low pulse that leaves with the light
strike(CLICK, 330, { gain: .3, decay: .05, parts: WOOD, nz: 1.6, send: .12 }); strike(CLICK + .085, 520, { gain: .13, decay: .03, parts: WOOD, nz: 1.2, send: .12 });
add(CLICK, 1.5, s => sin(TAU * (44 * s + 20 * (1 - exp(-s * 14)) / 14 * 3)) * (1 - exp(-s * 300)) * exp(-s * 3.2), { gain: .5, send: .05 });
strike(CLICK + .02, hz(74), { gain: .1, decay: .8, parts: GLASS, nz: 0, send: .8 });
// light passing: noise that opens and turns round the head
for (const side of [0, 1]) { const b = bp(400, 1.6), a0 = floor(CLICK * SR); for (let i = 0; i < 2.9 * SR; i++) { const s = i / SR, e = S(s / 1.4) * (1 - S((s - 1.7) / 1.2)), rot = .5 + .5 * sin(TAU * .55 * s + side * Math.PI), v = b(noise(), 350 + 2600 * S(s / 2) ) * e * rot * .15; dry[side][a0 + i] += v; wet[side][a0 + i] += v * .4; } }
// ticks fall into rhythm: scattered wakes, then eighths, then sixteenths
for (let i = 0; i < 12; i++) strike(CLICK + .15 + i * .06 + rnd() * .05, hz([74, 78, 81, 86][floor(rnd() * 4)]), { gain: .018, decay: .12, parts: GLASS, pan: rnd() * 1.6 - .8, nz: .1, send: .7 });
const arp = [62, 69, 74, 78, 81, 78, 74, 69], arpG = [62, 67, 71, 74, 79, 74, 71, 67], arpA = [64, 69, 73, 76, 81, 76, 73, 69];
for (let t = 5, i = 0; t < 9.7; t += t < 6.5 ? .25 : .125, i++) { const A = t < 6.5 ? arp : t < 8.5 ? arpG : arpA, g = S((t - 4.8) / 1.2) * (t > 9.4 ? .5 : 1); strike(t, hz(A[i % 8]), { gain: .095 * g * (i % 4 ? .75 : 1), decay: .2, parts: WOOD, nz: .35, pan: .5 * sin(i * .8), send: .45 }); }
// low pulse on the beat
for (let t = 5; t < 9.5; t += .5) { const f = t < 6.5 ? 38 : t < 8.5 ? 31 : 33; add(t, .45, s => (sin(TAU * hz(f + 12) * s) + .35 * sin(TAU * hz(f + 24) * s)) * (1 - exp(-s * 160)) * exp(-s * 6), { gain: .17 * S((t - 4.6) / 1.4), send: .06 }); add(t, .2, s => sin(TAU * (52 * s + 60 * (1 - exp(-s * 45)) / 45)) * exp(-s * 17), { gain: .3 * S((t - 4.4) / 1.8), send: .04 }); }
// shot 5: cards landing. Quiet, dense, panned by lane; every eighth card is heard properly
LANES.forEach((l, k) => { for (let j = 0; j < l.n; j++) { const big = j % 8 === 0; strike(landAt(k, j), (big ? 210 : 420) * (1 + k * .07) * (1 + (rnd() - .5) * .08), { gain: big ? .12 : .024, decay: big ? .045 : .02, parts: WOOD, nz: big ? 1.1 : 1.8, pan: (k - 2.5) * .3, send: .14 }); } });
// relinked: strings pulled tight, one per lane, rising
[67, 71, 74, 79, 81, 83].forEach((m, k) => strike(RELINK + k * .0625, hz(m), { gain: .085, decay: .5, parts: GLASS, nz: .2, pan: (k - 2.5) * .28, send: .75 }));
// the last file
{ const b = bp(600, 1.2); add(HERO_LAND - .55, .56, s => b(noise(), 300 + 2600 * pow(s / .55, 2)) * pow(s / .55, 2.4), { gain: .2, pan: .35, send: .2 }); }
strike(HERO_LAND, 150, { gain: .34, decay: .07, parts: WOOD, nz: 1.2, send: .15 }); [74, 81, 86].forEach((m, i) => strike(HERO_LAND + i * .02, hz(m), { gain: .075, decay: .75, parts: GLASS, nz: .1, pan: i * .3 - .3, send: .8 }));
// shot 6: pages turning over, then everything breathes in
[[FOLD, .4, -.1], [FOLD + .1, .4, -.5], [FOLD + .14, .4, .5], [FOLD + .37, .4, -.3], [FOLD + .42, .4, .3]].forEach(([t, d, pan]) => { const b = bp(900, .9); add(t, d, s => b(noise(), 500 + 1900 * sin(Math.PI * s / d)) * pow(sin(Math.PI * s / d), 2), { gain: .13, pan, send: .2 }); strike(t + d - .03, 170, { gain: .1, decay: .05, parts: WOOD, nz: 1, pan, send: .1 }); });
{ const b = bp(500, 1.1), T = .85; add(THUD - .93, T, s => { const x = s / T; return (b(noise(), 300 + 5200 * x * x) * .7 + .25 * sin(TAU * (110 * s + 130 * s * s))) * pow(x, 2.6); }, { gain: .3, send: .15 }); }
add(THUD, 2.2, s => (sin(TAU * (41 * s + 75 * (1 - exp(-s * 26)) / 26)) * exp(-s * 2.9) + .4 * sin(TAU * 98 * s) * exp(-s * 14)) * (1 - exp(-s * 700)), { gain: .82, send: .1 }); strike(THUD, 120, { gain: .3, decay: .06, parts: WOOD, nz: 1.4, send: .3 });
// shot 7: the ring is drawn like a finger round a glass, and closes on the tonic
{ const T = RING[1] - RING[0]; for (const [m, p] of [[81, -.4], [86, .4]]) { const f = hz(m); add(RING[0], T + 1.6, s => sin(TAU * f * s + .5 * sin(TAU * 5.2 * s)) * S(s / T) * exp(-max(0, s - T) * 2.6) * (1 + .3 * sin(TAU * f * 1.003 * s)), { gain: .05, pan: p, send: .9 }); } }
strike(RING[1], hz(50), { gain: .2, decay: .5, parts: WOOD, nz: .5, send: .3 }); [62, 69, 74, 78, 86].forEach((m, i) => strike(FLAT + i * .012, hz(m), { gain: .12 - i * .012, decay: 1.25, parts: GLASS, nz: .08, pan: i * .35 - .7, send: .85 }));
[[11.5, 74], [11.625, 78], [11.75, 81]].forEach(([t, m], i) => strike(t, hz(m), { gain: .03, decay: .5, parts: GLASS, nz: .05, pan: i * .3 - .3, send: .8 }));

// one room for everything: 8-line feedback delay reverb
const D = [1423, 1777, 2137, 2503, 2843, 3187, 3643, 4021], lines = D.map(d => new Float32Array(d)), pos = D.map(() => 0), damp = D.map(() => lp(4200)), g = D.map(d => pow(10, -3 * d / SR / 1.9)), out = bus(); const hpL = lp(170), hpR = lp(170);
for (let i = 0; i < N; i++) { const x = lines.map((l, k) => damp[k](l[pos[k]]) * g[k]), sum = x.reduce((a, b) => a + b, 0) / 4; let l = 0, r = 0; for (let k = 0; k < 8; k++) { lines[k][pos[k]] = x[k] - sum + (k % 2 ? wet[1][i] : wet[0][i]) * .5; pos[k] = (pos[k] + 1) % D[k]; k % 2 ? r += x[k] : l += x[k]; } l -= hpL(l); r -= hpR(r); out[0][i] = dry[0][i] + l * .55; out[1][i] = dry[1][i] + r * .55; }
// glue: soft ceiling, fades
let peak = 0; const G = 1.9; for (const c of out) for (let i = 0; i < N; i++) { const t = i / SR; c[i] = Math.tanh(c[i] * G) * S(t / .02) * (1 - S((t - 13.4) / 1.55)); peak = max(peak, abs(c[i])); }
const b = Buffer.alloc(44 + N * 8); b.write('RIFF'); b.writeUInt32LE(36 + N * 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 8, 28); b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(N * 8, 40);
for (let i = 0; i < N; i++) for (const c of [0, 1]) { const v = out[c][i] * .84 / peak; if (!Number.isFinite(v)) throw Error('NaN at ' + i / SR); b.writeFloatLE(v, 44 + (i * 2 + c) * 4); }
writeFileSync(new URL('assets/score.wav', import.meta.url), b); console.log('score.wav', DUR + ' s, peak before scaling', peak.toFixed(2));
