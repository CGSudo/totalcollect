// The film. Every frame is a pure function of time: shoot(t, n) draws the scene n times with the lens, the light,
// the pixel and the shutter each nudged a little, and averages them. That gives real depth of field, soft shadows,
// motion blur and clean edges from one mechanism.
import * as THREE from 'three';
import { SNAPS, CLICK, LANES, landAt, RELINK, HERO_LAND, FOLD, THUD, RING, FLAT, TEXT } from './cues.js';
import { rng, atlas, label, honeyFace, logo, slabFace, clipFace } from './art.js';

await Promise.all([200, 300, 400, 500, 600, 700, 800, 900].map(w => document.fonts.load(`${w} 40px "Inter Tight"`)));
const Q = new URLSearchParams(location.search), W = +Q.get('w') || 1920, H = +Q.get('h') || 1080, BARE = Q.has('bare'), LOOP = Q.has('loop'), TALL = H > W;
const { PI, sin, cos, min, max, abs, pow, exp, sqrt, floor } = Math;
const V = (x, y, z) => new THREE.Vector3(x, y, z), sat = x => min(1, max(0, x)), lerp = (a, b, k) => a + (b - a) * k;
const seg = (t, a, b) => sat((t - a) / (b - a)), smooth = x => x * x * x * (x * (x * 6 - 15) + 10), out = x => 1 - pow(1 - x, 4), io = x => x < .5 ? 4 * x * x * x : 1 - pow(2 - 2 * x, 3) / 2;
const S01 = x => smooth(sat(x));
const BG = new THREE.Color('#0E0E10'), FL = -2.6, U = 2.6 / 132, TOP = FL + .62, AZ = -PI / 3, FOV = 32, TF = Math.tan(FOV * PI / 360);
const right = V(cos(AZ), 0, -sin(AZ)), toward = V(sin(AZ), 0, cos(AZ)), room = (u, v, w) => V(0, v, 0).addScaledVector(right, u).addScaledVector(toward, w);

/* ---------- renderer and targets ---------- */
const R = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
R.setSize(W, H, false); R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFShadowMap; R.toneMapping = THREE.NoToneMapping; R.autoClear = false; document.body.append(R.domElement);
const target = (w, h, type, depth) => new THREE.WebGLRenderTarget(w, h, { type, depthBuffer: depth, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
const shot = target(W, H, THREE.HalfFloatType, true), sum = target(W, H, THREE.FloatType, false), final = target(W, H, THREE.UnsignedByteType, false);
const TONE = `const float K=.72; vec3 tone(vec3 x){return mix(x,K+(1.-K)*(1.-exp(-(x-K)/(1.-K))),step(K,x));} vec3 untone(vec3 y){y=min(y,.9985);return mix(y,K-(1.-K)*log(1.-(y-K)/(1.-K)),step(K,y));}`;
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); quad.frustumCulled = false; const flat = new THREE.Camera(), qs = new THREE.Scene(); qs.add(quad);
const pass = (mat, to) => { quad.material = mat; R.setRenderTarget(to); R.render(qs, flat); };
const full = (frag, uniforms, extra) => new THREE.ShaderMaterial({ uniforms, depthTest: false, depthWrite: false, vertexShader: 'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'varying vec2 v;' + frag, ...extra });
const addM = full('uniform sampler2D a;uniform float k;void main(){gl_FragColor=vec4(min(texture2D(a,v).rgb,vec3(10.))*k,1.);}', { a: { value: shot.texture }, k: { value: 1 } }, { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true });
const mips = [2, 4, 8, 16, 32].map(d => target(max(2, W / d | 0), max(2, H / d | 0), THREE.HalfFloatType, false));
const downM = full('uniform sampler2D a;uniform vec2 p;uniform float th;void main(){vec3 c=vec3(0.);for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++){vec3 s=texture2D(a,v+vec2(i,j)*p).rgb;c+=s*max(0.,max(s.r,max(s.g,s.b))-th)/max(1e-3,max(s.r,max(s.g,s.b)))*(i==0?2.:1.)*(j==0?2.:1.);}gl_FragColor=vec4(c/16.,1.);}', { a: { value: null }, p: { value: new THREE.Vector2() }, th: { value: 0 } });
const lastM = full(`uniform sampler2D a,b0,b1,b2,b3,b4;uniform float bloom,fade,vig,fr,mo;uniform sampler2D mk;uniform vec4 mr;uniform vec3 bg;${TONE}
float h(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
void main(){vec3 c=texture2D(a,v).rgb;c+=bloom*(texture2D(b0,v).rgb*.2+texture2D(b1,v).rgb*.25+texture2D(b2,v).rgb*.25+texture2D(b3,v).rgb*.2+texture2D(b4,v).rgb*.15);
vec2 d=(v-.5)*vec2(1.,.8);c*=1.-vig*smoothstep(.1,.62,length(d));c=mix(bg,c,fade);c=tone(max(c,0.));c=mix(c*12.92,1.055*pow(max(c,1e-5),vec3(1./2.4))-.055,step(.0031308,c));
if(mo>0.){vec2 q=(v-mr.xy)/mr.zw+.5;if(q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.){vec4 l=texture2D(mk,q);c=c*(1.-l.a)+l.rgb;}}
c+=(h(gl_FragCoord.xy+fr)+h(gl_FragCoord.yx+fr*1.7+11.)-1.)*1.1/255.;gl_FragColor=vec4(c,1.);}`, { a: { value: sum.texture }, ...Object.fromEntries(mips.map((m, i) => ['b' + i, { value: m.texture }])), bloom: { value: .5 }, fade: { value: 1 }, vig: { value: .5 }, fr: { value: 0 }, mo: { value: 0 }, mk: { value: null }, mr: { value: new THREE.Vector4() }, bg: { value: BG } });

/* ---------- solids ---------- */
// Rounded slab, front face on z=0 looking at +z, depth going back, soft edges, uv = front view.
function slab(w, h, r, d, f, n = 7, e = 4) {
  const pos = [], nor = [], uv = [], idx = [], con = [];
  for (const [sx, sy, a0] of [[1, 1, 0], [-1, 1, PI / 2], [-1, -1, PI], [1, -1, 1.5 * PI]]) for (let i = 0; i <= n; i++) { const a = a0 + i / n * PI / 2; con.push([sx * (w / 2 - r), sy * (h / 2 - r), cos(a), sin(a)]); }
  const prof = []; for (let i = 0; i <= e; i++) { const a = PI / 2 * (1 - i / e); prof.push([f - f * cos(a), -f + f * sin(a), cos(a), sin(a)]); } for (let i = 0; i <= e; i++) { const a = -PI / 2 * i / e; prof.push([f - f * cos(a), -d + f + f * sin(a), cos(a), sin(a)]); }
  const put = (x, y, z, a, b, c) => { pos.push(x, y, z); nor.push(a, b, c); uv.push(x / w + .5, y / h + .5); return pos.length / 3 - 1; };
  const rows = prof.map(([o, z, na, nz]) => con.map(([cx, cy, ca, sa]) => put(cx + ca * (r - o), cy + sa * (r - o), z, ca * na, sa * na, nz)));
  const m = con.length; for (let i = 0; i + 1 < rows.length; i++) for (let j = 0; j < m; j++) { const k = (j + 1) % m; idx.push(rows[i][j], rows[i + 1][j], rows[i][k], rows[i][k], rows[i + 1][j], rows[i + 1][k]); }
  const a = put(0, 0, 0, 0, 0, 1), b = put(0, 0, -d, 0, 0, -1), L = rows.length - 1; for (let j = 0; j < m; j++) { const k = (j + 1) % m; idx.push(a, rows[0][j], rows[0][k], b, rows[L][k], rows[L][j]); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
}
const scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(BG, .03);
const A = atlas(R.capabilities.getMaxAnisotropy());
const uni = { flat: { value: 0 } };

function studio() {
  const s = new THREE.Scene(), p = (x, y, z, w, h, c, k) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: 2 })); m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m); };
  s.add(new THREE.Mesh(new THREE.SphereGeometry(60), new THREE.MeshBasicMaterial({ color: new THREE.Color('#101013'), side: 1 })));
  p(-6, 20, -10, 26, 10, '#fff4e6', 5); p(26, 6, 4, 5, 24, '#ffe2c4', 3.2); p(-26, 4, 10, 4, 26, '#dfe6f2', 2.6); p(4, 8, 28, 22, 3, '#fff', 1.6); p(0, -24, 6, 30, 6, '#3a3a42', 1);
  const g = new THREE.PMREMGenerator(R), t = g.fromScene(s, .02).texture; g.dispose(); return t;
}
scene.environment = studio();

const N = LANES.reduce((a, l) => a + l.n, 0);
function tileMaterial() {
  const m = new THREE.MeshPhysicalMaterial({ roughness: .46, clearcoat: .55, clearcoatRoughness: .3, envMapIntensity: .75 });
  m.onBeforeCompile = s => {
    s.uniforms.atl = { value: A.tex };
    s.vertexShader = 'attribute vec4 aCell,aState;attribute vec3 aTint;varying vec4 vCell,vState;varying vec3 vTint;varying vec2 vUv2;varying float vFront;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCell=aCell;vState=aState;vTint=aTint;vUv2=uv;vFront=normal.z;');
    s.fragmentShader = `uniform sampler2D atl;varying vec4 vCell,vState;varying vec3 vTint;varying vec2 vUv2;varying float vFront;\n` + s.fragmentShader.replace('#include <map_fragment>', `
      vec2 q=clamp((vUv2-.5)*1.0+.5,.004,.996); vec3 art=texture2D(atl,vCell.xy+q*vCell.zw).rgb;
      vec4 oc=vec4(${A.cells.offline.join(',')}); art=mix(art,texture2D(atl,oc.xy+q*oc.zw).rgb,vState.y);
      float fr=smoothstep(.9,.99,vFront), lum=dot(art,vec3(.3,.59,.11));
      vec3 grey=pow(lum,.8)*vec3(.80,.81,.85)+.015, body=mix(vec3(.085,.085,.092),vTint*.55,vState.x);
      vec3 face=mix(grey,art*1.02,vState.x);
      diffuseColor.rgb=mix(body,face,fr);`).replace('#include <emissivemap_fragment>', `
      totalEmissiveRadiance+=diffuseColor.rgb*(vState.x*.1+vState.z*1.3)+vec3(1.,.36,.07)*vState.z*.16*(1.-fr*.6)+vec3(1.,.33,.055)*vState.w*vState.w*1.3;`);
  };
  return m;
}
const tiles = new THREE.InstancedMesh(slab(1.6, 1, .1, .085, .022), tileMaterial(), N);
const cell = new Float32Array(N * 4), state = new Float32Array(N * 4), tint = new Float32Array(N * 3);
tiles.geometry.setAttribute('aCell', new THREE.InstancedBufferAttribute(cell, 4)); tiles.geometry.setAttribute('aState', new THREE.InstancedBufferAttribute(state, 4)); tiles.geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
tiles.castShadow = tiles.receiveShadow = true; tiles.frustumCulled = false; scene.add(tiles);

/* where each tile lives */
const X = k => (k - 2.5) * 1.85, STEP = .3, FRONT = 3.7, TILT = Math.asin(.085 / STEP), rnd = rng(77), T = [];
// two layers per lane: the first half of the files, then the second half on top
const lanePos = (k, j) => { const h = LANES[k].n / 2, up = j >= h; return V(X(k), FL + .1 + .5 * sin(TILT) + (up ? .32 : 0), FRONT - (h - 1 - (up ? j - h : j)) * STEP); }, laneQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-PI / 2 + TILT, 0, 0));
const wakeAt = r => CLICK + 1.2 * pow(r / 24, 1.2);
{
  const spots = [], HP = TALL ? [.75, 2.5, 3.2] : [2.5, 1.35, 3.4]; const want = N - 1, sx = TALL ? 9 : 15;
  while (spots.length < want) {
    const u = (rnd() * 2 - 1) * sx, v = (rnd() * 2 - 1) * (TALL ? 13 : 9), w = -20 + 35 * pow(rnd(), 1.25), p = V(u, v, w);
    if (p.length() < 4.4 || spots.some(s => s.distanceTo(p) < 1.6)) continue;
    // keep the camera's corridor and the words' part of the frame clear
    if (w > 6 && Math.hypot(u, v) < 2.1) continue;
    let bad = false; for (const [d, y0, y1, x1] of TALL ? [[21, -.52, -.18, 1], [13, -.62, -.2, 1]] : [[21, -.82, -.42, .72], [13, -.86, -.44, .72]]) { const z = d - w; if (z > .3 && z < d + 5) { const nx = u / (z * TF * W / H), ny = v / (z * TF), m = 1 / (z * TF); if (abs(nx) < x1 + m * H / W && ny > y0 - m * .7 && ny < y1 + m * .7) bad = true; } }
    if (bad) continue; spots.push(p);
  }
  spots.sort((a, b) => a.length() - b.length());
  const all = LANES.flatMap((l, k) => [...Array(l.n)].map((_, j) => ({ k, j, land: landAt(k, j) }))).filter(o => !(o.k === 0 && o.j === LANES[0].n - 1)).sort((a, b) => a.land - b.land);
  all.forEach((o, i) => { const s = spots[i]; T.push({ ...o, c: room(s.x, s.y, s.z), uv: s }); });
  T.push({ k: 0, j: LANES[0].n - 1, land: HERO_LAND, hero: true, c: room(...HP), uv: V(...HP) });
  const col = new THREE.Color(), face0 = new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), AZ);
  T.forEach((o, i) => {
    const L = LANES[o.k], v = (o.j * 5 + o.k) % 8; o.lane = lanePos(o.k, o.j); o.v = v;
    cell.set(o.hero ? A.cells.hero : A.cells[L.type][v], i * 4); col.set(L.tint); tint.set([col.r, col.g, col.b], i * 3);
    o.r = Math.hypot(o.c.x, o.c.z); o.th = Math.atan2(o.c.x, o.c.z); o.wake = o.hero ? 7.62 : wakeAt(o.c.length());
    o.ro = L.type === 'TTF' ? 4.3 + rnd() * .9 : L.type === 'AEP' ? 6.7 + rnd() * .7 : 9 + rnd() * 4.6; o.yo = (rnd() - .5) * .9; o.om = 5.4 / o.ro + .25;
    o.ax = V(rnd() - .5, rnd() - .5, rnd() - .5).normalize(); o.q = face0.clone().multiply(new THREE.Quaternion().setFromAxisAngle(V(rnd() - .5, rnd() - .5, (rnd() - .5) * .8).normalize(), .25 + rnd() * 1.15)); o.ph = rnd() * 7; o.sp = (rnd() - .5) * .35;
    if (o.hero) o.q = face0.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(.12, -.32, .06)));
  });
}
const HERO = N - 1;
const near = (u, v, w) => { let b = 0, d = 1e9; T.forEach((o, i) => { const e = o.uv.distanceTo(V(u, v, w)); if (!o.hero && e < d) { d = e; b = i; } }); return b; };
const snapped = new Map([[near(TALL ? -2.2 : -4.6, 2, 3), SNAPS[0]], [near(TALL ? 1.6 : 1.8, 3.2, 1), SNAPS[1]], [HERO, SNAPS[2]]]);

/* the project: a small timeline with its own clips */
const project = new THREE.Group(), PW = 7.8, PH = 2.74; scene.add(project);
const mapMat = (map, o) => new THREE.MeshPhysicalMaterial({ map, roughness: .5, clearcoat: .4, clearcoatRoughness: .35, envMapIntensity: .7, ...o });
const panel = new THREE.Mesh(slab(PW, PH, .14, .14, .035), mapMat(slabFace())); project.add(panel);
const clips = [[0, 6, 14, 'title_open', 4], [0, 34, 21, 'city_timelapse', 1], [0, 68, 12, 'poster_moon', 2], [1, 0, 19, 'ridge_sunrise_02', 0], [1, 19.4, 13, 'road_drone', 1], [1, 32.8, 24, 'harbour_wide', 0], [1, 57.2, 16, 'dunes_tracking', 0], [1, 73.6, 26, 'ridge_aerial', 1],
  [2, 3, 27, 'voice_take_3', 3], [2, 33, 17, 'harbour_bells', 3], [2, 55, 38, 'wind_ridge', 3], [3, 0, 62, 'score_main', 3], [3, 62.6, 37, 'score_end', 3]].map(([row, x, w, name, c], i) => ({ i, row, c, x: (150 + (x + w / 2) * 21.5) / 2340, w: w * 21.5 / 300 - .012, y: 1 - (118 + row * 170 + 77) / 822, name }));
const tr = rng(4); for (const c of clips) { const g = slab(c.w, .513, .05, .07, .018, 5, 3); c.m = new THREE.Mesh(g, mapMat(clipFace(c.w, c.name, c.row > 1, tr), { emissive: '#FF7A28', emissiveIntensity: 0 })); c.m.position.set((c.x - .5) * PW, (c.y - .5) * PH, .07); project.add(c.m); }
const playhead = new THREE.Mesh(slab(.034, 2.5, .012, .05, .006, 2, 2), new THREE.MeshStandardMaterial({ color: '#E8E8EC', roughness: .4, emissive: '#FF6A1C', emissiveIntensity: 0 })); playhead.position.set(.35, -.1, .14); project.add(playhead);
project.traverse(m => { m.castShadow = m.receiveShadow = true; });
const lost = [1, 10, 5];

/* button and pointer */
const btn = new THREE.Group(); scene.add(btn);
const bl = label('Package', 600, { color: '#1A0B03' });
const pill = new THREE.Mesh(slab(2.5, .72, .3, .24, .07, 14, 6), new THREE.MeshPhysicalMaterial({ color: '#FF7F14', roughness: .38, clearcoat: .8, clearcoatRoughness: .22, envMapIntensity: .7, emissive: '#FF6A1C', emissiveIntensity: .22 }));
const bt = new THREE.Mesh(new THREE.PlaneGeometry(bl.w * .34, bl.h * .34), new THREE.MeshBasicMaterial({ map: bl.tex, transparent: true, premultipliedAlpha: true, fog: false })); bt.position.set(0, -.012, .004); pill.castShadow = pill.receiveShadow = true;
const face = new THREE.Mesh(new THREE.PlaneGeometry(2.48, .7), new THREE.MeshBasicMaterial({ map: honeyFace(2.48, .7, .29).tex, transparent: true, premultipliedAlpha: true, fog: false })); face.position.z = .002; face.renderOrder = 1; bt.renderOrder = 2; btn.add(pill, face, bt);
const ps = new THREE.Shape([[0, 0], [0, -1], [.235, -.78], [.385, -1.12], [.53, -1.055], [.385, -.72], [.7, -.7]].map(p => new THREE.Vector2(...p)));
const pointer = new THREE.Mesh(new THREE.ExtrudeGeometry(ps, { depth: .07, bevelSize: .035, bevelThickness: .03, bevelSegments: 4, curveSegments: 6 }), new THREE.MeshPhysicalMaterial({ color: '#F4F2EE', roughness: .35, clearcoat: .6 })); pointer.castShadow = true; pointer.scale.setScalar(.5); scene.add(pointer);
const spark = new THREE.PointLight('#FF7A28', 0, 30, 1.6); scene.add(spark);

/* floor */
const floorM = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), new THREE.MeshLambertMaterial({ color: '#28282c', transparent: true, depthWrite: false }));
floorM.material.onBeforeCompile = s => { s.vertexShader = 'varying vec2 vF;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvF=position.xy;'); s.fragmentShader = 'varying vec2 vF;\n' + s.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a*=1.-smoothstep(4.,17.,length(vF));'); };
floorM.rotation.x = -PI / 2; floorM.position.y = FL; floorM.receiveShadow = true; floorM.renderOrder = -1; scene.add(floorM);

const laneNames = LANES.map((l, k) => { const b = label(l.type, 600, { color: '#F4F2EE' }), m = new THREE.Mesh(new THREE.PlaneGeometry(b.w * .74, b.h * .74), new THREE.MeshBasicMaterial({ map: b.tex, transparent: true, premultipliedAlpha: true, depthWrite: false, fog: false })); m.rotation.x = -PI / 2; m.position.set(X(k), FL + .02, FRONT - (l.n / 2 - 1) * STEP - 1.65); scene.add(m); return m; });

/* light */
const key = new THREE.DirectionalLight('#fff1e0', 2.6); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 60 }); key.shadow.bias = -.0006; key.shadow.normalBias = .02; scene.add(key, key.target);

/* threads, light wave and orbit paths: one ribbon buffer */
const RV = 60000, rp = new Float32Array(RV * 3), rd = new Float32Array(RV * 3), rc = new Float32Array(RV * 4), rs = new Float32Array(RV * 2), ri = new Uint32Array(RV * 3); let rn = 0, rk = 0;
const rg = new THREE.BufferGeometry(); for (const [n, a, s] of [['position', rp, 3], ['dir', rd, 3], ['col', rc, 4], ['side', rs, 2]]) rg.setAttribute(n, new THREE.BufferAttribute(a, s).setUsage(THREE.DynamicDrawUsage)); rg.setIndex(new THREE.BufferAttribute(ri, 1));
const ribbons = new THREE.Mesh(rg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: 2, uniforms: { px: { value: new THREE.Vector2(W, H) }, fog: { value: 0 } },
  vertexShader: 'attribute vec3 dir;attribute vec4 col;attribute vec2 side;uniform vec2 px;uniform float fog;varying vec4 c;void main(){vec4 a=projectionMatrix*modelViewMatrix*vec4(position,1.),b=projectionMatrix*modelViewMatrix*vec4(position+dir*.02,1.);vec2 d=(b.xy/b.w-a.xy/a.w)*px;d=length(d)>1e-6?normalize(d):vec2(1.,0.);float w=max(side.y*projectionMatrix[1][1]/a.w*px.y*.5,px.y*.0007);float th=clamp(side.y*projectionMatrix[1][1]/a.w*px.y*.5/(px.y*.0007),.35,1.);a.xy+=vec2(-d.y,d.x)*side.x*w*2./px*a.w;gl_Position=a;float f=1.-exp(-fog*fog*a.w*a.w);c=vec4(col.rgb,col.a*(1.-f)*th);}',
  fragmentShader: 'varying vec4 c;void main(){gl_FragColor=c;}' })); ribbons.frustumCulled = false; scene.add(ribbons);
const cc = new THREE.Color();
function line(n, at, width, color, gain, alpha) {
  if (rn + n * 2 > RV) return; cc.set(color); const a = V(), b = V(), start = rn; at(0, a);
  for (let i = 0; i < n; i++) { const u = i / (n - 1); at(u, a); at(min(1, u + .004), b); if (u > .995) { at(u - .004, b); b.sub(a).negate(); } else b.sub(a); b.normalize(); const al = typeof alpha === 'function' ? alpha(u) : alpha, wd = typeof width === 'function' ? width(u) : width;
    for (const s of [-1, 1]) { rp.set([a.x, a.y, a.z], rn * 3); rd.set([b.x, b.y, b.z], rn * 3); rc.set([cc.r * gain, cc.g * gain, cc.b * gain, al], rn * 4); rs.set([s, wd], rn * 2); rn++; }
    if (i) { const q = rn - 4; ri.set([q, q + 1, q + 2, q + 2, q + 1, q + 3], rk); rk += 6; } }
}

/* the logo, as a solid */
let mark, ringMesh, tileMesh, words = [], L;
const ringGeo = new THREE.BufferGeometry();
function buildRing(hw, a0, a1, d) { // centre line r=146, angles clockwise on screen from the lower cap, thickness d, half width hw (logo units)
  const f = min(hw, d / 2) * .42, e = 5, S = 150, C = 18, pos = [], nor = [], uv = [], idx = [];
  const half = []; half.push([0, 0, 0, 1]); for (let i = 0; i <= e; i++) { const a = PI / 2 * (1 - i / e); half.push([hw - f + f * cos(a), -f + f * sin(a), cos(a), sin(a)]); } for (let i = 0; i <= e; i++) { const a = -PI / 2 * i / e; half.push([hw - f + f * cos(a), -d + f + f * sin(a), cos(a), sin(a)]); }
  const put = (x, y, z, a, b, c) => { pos.push(x, y, z); nor.push(a, b, c); uv.push(.5 + x / 512, .5 + y / 512); };
  const grid = (rows, cols, base, flip) => { for (let i = 0; i + 1 < rows; i++) for (let j = 0; j + 1 < cols; j++) { const a = base + i * cols + j, b = a + cols; flip ? idx.push(a, a + 1, b, b, a + 1, b + 1) : idx.push(a, b, a + 1, a + 1, b, b + 1); } };
  for (const s of [1, -1]) { const base = pos.length / 3; for (let i = 0; i <= S; i++) { const a = lerp(a0, a1, i / S), c = cos(a), n = sin(a); for (const [x, z, nx, nz] of half) put(c * (146 + s * x), n * (146 + s * x), z, s * c * nx, s * n * nx, nz); } grid(S + 1, half.length, base, s < 0); }
  for (const [a, s] of [[a0, -1], [a1, 1]]) { const base = pos.length / 3, cx = 146 * cos(a), cy = 146 * sin(a); for (let i = 0; i <= C; i++) { const p = a + s * PI * i / C, c = cos(p), n = sin(p); for (const [x, z, nx, nz] of half) put(cx + c * x, cy + n * x, z, c * nx, n * nx, nz); } grid(C + 1, half.length, base, s < 0); }
  ringGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); ringGeo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); ringGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); ringGeo.setIndex(idx);
}
function logoMat(map, uvScale) {
  const m = new THREE.MeshPhysicalMaterial({ map, side: 2, roughness: .4, clearcoat: .6, clearcoatRoughness: .28, envMapIntensity: .55, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: .32 }); m.fog = false;
  m.onBeforeCompile = s => { s.uniforms.uFlat = uni.flat; s.fragmentShader = 'uniform float uFlat;\n' + s.fragmentShader.replace('void main() {', TONE + '\nvoid main() {').replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.rgb=mix(gl_FragColor.rgb,untone(texture2D(map,vMapUv).rgb),uFlat);'); };
  return m;
}
const ang = 42.98 * PI / 180;
const markPx = Math.round(512 * U / ((TALL ? 44 : 55) * TF * 2) * H);
async function buildLogo() {
  L = await logo(markPx); mark = new THREE.Group(); mark.rotation.x = -PI / 2; mark.scale.setScalar(U); mark.position.y = TOP; scene.add(mark);
  buildRing(48, ang, 2 * PI - ang, 30); ringMesh = new THREE.Mesh(ringGeo, logoMat(L.ring)); const tg = slab(132, 132, 42, 30, 7, 20, 6), p = tg.attributes.position, u = tg.attributes.uv; for (let i = 0; i < p.count; i++) u.setXY(i, .5 + p.getX(i) / 512, .5 + p.getY(i) / 512);
  tileMesh = new THREE.Mesh(tg, logoMat(L.tile)); for (const m of [ringMesh, tileMesh]) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; mark.add(m); }
}

/* ---------- words: drawn through the same lens ---------- */
const wordScene = new THREE.Scene();
function word(tex, w, h) { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  uniforms: { m: { value: tex }, haze: { value: 0 }, sz: { value: new THREE.Vector2(w, h) }, r: { value: new THREE.Vector4() }, off: { value: new THREE.Vector2() }, a: { value: 0 }, clip: { value: -9 } },
  vertexShader: 'uniform vec4 r;uniform vec2 off,sz;uniform float haze;varying vec2 v;varying float x;void main(){v=uv;vec2 k=1.+haze*2.6/sz;v=(uv-.5)*k+.5;vec2 p=r.xy+position.xy*k*r.zw+off;x=p.x;gl_Position=vec4(p,0.,1.);}',
  fragmentShader: `uniform sampler2D m;uniform float a,clip,haze;uniform vec2 sz;varying vec2 v;varying float x;${TONE}void main(){vec2 e=abs(v-.5)*sz-sz*.5+.35;float hz=haze*exp(-3.2*dot(max(e,0.),max(e,0.)));vec4 c=v.x<0.||v.x>1.||v.y<0.||v.y>1.?vec4(0.):texture2D(m,v);if(c.a>.002)c.rgb=untone(c.rgb/c.a);float k=a*c.a*smoothstep(clip,clip+.012,x);gl_FragColor=vec4(c.rgb*k+vec3(.0044)*hz*a*(1.-c.a),k+hz*a*(1.-c.a));}` })); m.frustumCulled = false; m.visible = false; wordScene.add(m); return { m, w, h, u: m.material.uniforms, base: .62 }; }
// place by cap-height em size s (fraction of frame height), centre x,y in NDC
const put = (o, x, y, s, a, blur = 0, clip = -9, haze = 0) => { o.m.visible = a > .001; o.u.r.value.set(x, y, o.w * s * 2 * H / W, o.h * s * 2); o.u.a.value = a; o.blur = blur; o.u.clip.value = clip; o.u.haze.value = haze; };
const D = {};
function buildWords() {
  const mk = (k, s, w = 600, o) => { const l = label(s, w, o); D[k] = word(l.tex, l.w, l.h); };
  if (TALL) { mk('e1', 'Your project'); mk('e2', 'is everywhere.'); mk('b1', 'One missing file'); mk('b2', 'breaks it.'); } else { mk('e1', 'Your project is everywhere.'); mk('b1', 'One missing file breaks it.'); }
  mk('footage', 'Footage'); mk('ae', 'After Effects'); mk('fonts', 'Fonts'); mk('sorted', 'Sorted.'); mk('relinked', 'Relinked.'); mk('checked', 'Checked.');
  mk('promise', 'One folder. Nothing missing.', 500); mk('free', 'Free for Premiere Pro on Windows', 500, { color: '#BDB9B2', track: -.005 }); mk('by', 'by CG Sudo', 500, { color: '#BDB9B2', track: -.005 });
  D.word = word(L.word.tex, L.word.w, L.word.h); D.mark = word(L.full.tex, 1, 1);
}
// in: comes into focus. out: falls out of focus.
const vis = ([a, b], t, i = .34, o = .3) => { const p = out(seg(t, a, a + i)), q = smooth(seg(t, b - o, b)); return { a: p * (1 - q), blur: (1 - p) * .011 + q * .012, p }; };

/* ---------- camera ---------- */
// t, azimuth, elevation (degrees), distance, target y, target z, focus distance (0 = target), lens radius, fog, x shift, y shift
const wide = [
  [0, -63, 5, 22.0, 0, 0, 2.5, .055, .030, 0, 0], [.45, -62.6, 5, 21.4, 0, 0, 3.2, .065, .030, 0, 0], [1.5, -61, 4.4, 19.2, 0, 0, 15, .16, .030, 0, 0], [2.4, -60, 3.6, 15.2, 0, 0, 14, .13, .032, 0, 0],
  [3.4, -60, 2.6, 10.8, 0, 0, 9.6, .075, .036, 0, 0], [4.05, -60, 2, 9.2, 0, 0, 6.8, .12, .04, 0, 0], [4.55, -60, 2, 8.9, 0, 0, 6.5, .12, .04, 0, 0], [5.4, -46, 22, 20, -.4, 0, 0, .2, .021, 0, 0],
  [6.3, -20, 42, 25.5, -1.4, 0, 0, .22, .015, 0, 0], [7.2, -4, 52, 26.5, FL, 1.3, 0, .2, .012, 0, -.11], [8.7, 0, 57, 25, FL, 1.3, 0, .18, .012, 0, -.11], [9.35, 0, 71, 20, FL, .2, 0, .14, .011, 0, 0],
  [9.9, 0, 83, 18.5, TOP, 0, 0, .12, .01, 0, 0], [10.95, 0, 90, 21.5, TOP, 0, 0, .06, 0, 0, 0], [11.15, 0, 90, 21.6, TOP, 0, 0, 0, 0, 0, 0], [11.8, 0, 90, 55, TOP, 0, 0, 0, 0, -.56, .2], [15.1, 0, 90, 55, TOP, 0, 0, 0, 0, -.56, .2]];
const tall = [
  [0, -63, 5, 22.0, 0, 0, 5.5, .16, .030, 0, .1], [.45, -62.6, 5, 21.4, 0, 0, 6.2, .16, .030, 0, .1], [1.5, -61, 4.4, 19.2, 0, 0, 15, .16, .030, 0, .1], [2.4, -60, 3.6, 17, 0, 0, 15.6, .13, .032, 0, .1],
  [3.4, -60, 2.6, 15, 0, 0, 13.6, .09, .03, 0, .1], [4.05, -60, 2, 13.6, 0, 0, 11.2, .14, .03, 0, .1], [4.55, -60, 2, 13.2, 0, 0, 10.8, .14, .03, 0, .1], [5.4, -46, 26, 28, -.4, 0, 0, .3, .014, 0, 0],
  [6.3, -20, 46, 39, -1.4, 0, 0, .34, .009, 0, 0], [7.2, -4, 56, 41, FL, .9, 0, .36, .007, 0, -.04], [8.7, 0, 60, 39.5, FL, .9, 0, .34, .007, 0, -.04], [9.35, 0, 73, 33, FL, .2, 0, .24, .007, 0, 0],
  [9.9, 0, 83, 28, TOP, 0, 0, .2, .006, 0, 0], [10.95, 0, 90, 27, TOP, 0, 0, .06, 0, 0, 0], [11.15, 0, 90, 27.2, TOP, 0, 0, 0, 0, 0, 0], [11.8, 0, 90, 44, TOP, 0, 0, 0, 0, 0, .32], [15.1, 0, 90, 44, TOP, 0, 0, 0, 0, 0, .32]];
const KEYS = TALL ? tall : wide; for (const k of KEYS) k[6] ||= k[3];
const slopes = KEYS[0].map((_, c) => { const d = KEYS.slice(1).map((k, i) => (k[c] - KEYS[i][c]) / (k[0] - KEYS[i][0])); return KEYS.map((_, i) => i === 0 || i === KEYS.length - 1 || d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i])); });
function track(t) { let i = 0; while (i < KEYS.length - 2 && t >= KEYS[i + 1][0]) i++; const a = KEYS[i], b = KEYS[i + 1], h = b[0] - a[0], s = sat((t - a[0]) / h), s2 = s * s, s3 = s2 * s; return a.map((v, c) => (2 * s3 - 3 * s2 + 1) * v + (s3 - 2 * s2 + s) * h * slopes[c][i] + (3 * s2 - 2 * s3) * b[c] + (s3 - s2) * h * slopes[c][i + 1]); }
const cam = new THREE.PerspectiveCamera(FOV, W / H, .15, 200); cam.matrixAutoUpdate = false;
const view = { pos: V(), r: V(), u: V(), d: V(), P: null, focus: 1, lens: 0, sx: 0, sy: 0 };
function aim(t) {
  const [, az, el, dist, ty, tz, fo, lens, fog, sx, sy] = track(t), a = az * PI / 180, e = min(el, 90) * PI / 180;
  view.d.set(sin(a) * cos(e), sin(e), cos(a) * cos(e)); view.r.set(cos(a), 0, -sin(a)); view.u.set(-sin(a) * sin(e), cos(e), -cos(a) * sin(e));
  view.pos.set(0, ty, tz).addScaledVector(view.d, dist); Object.assign(view, { focus: fo, lens, sx, sy, dist }); scene.fog.density = fog; ribbons.material.uniforms.fog.value = fog;
}
function lensAt(lx, ly, jx, jy) { // move the eye across the lens, keep the focus plane still
  const ox = lx * view.lens, oy = ly * view.lens, p = V().copy(view.pos).addScaledVector(view.r, ox).addScaledVector(view.u, oy);
  cam.matrixWorld.makeBasis(view.r, view.u, view.d).setPosition(p); cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  const n = .15, f = 200, P1 = 1 / TF, P0 = P1 * H / W; cam.projectionMatrix.set(P0, 0, -P0 * ox / view.focus - view.sx - jx, 0, 0, P1, -P1 * oy / view.focus - view.sy - jy, 0, 0, 0, -(f + n) / (f - n), -2 * f * n / (f - n), 0, 0, -1, 0); cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
}

/* ---------- pose everything at time t ---------- */
const m4 = new THREE.Matrix4(), mA = new THREE.Matrix4(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), p1 = V(), p2 = V(), s1 = V(), eu = new THREE.Euler(), heroFrom = V();
const hinge = (x, y, ang) => new THREE.Matrix4().makeTranslation(x, y, 0).multiply(mA.makeRotationZ(ang)).multiply(new THREE.Matrix4().makeTranslation(-x, -y, 0));
const waveR = t => 24 * pow(max(0, t - CLICK) / 1.2, 1 / 1.2);
const press = t => smooth(seg(t, CLICK - .1, CLICK)) * (1 - out(seg(t, CLICK + .03, CLICK + .3)));

function pose(t) {
  const live = t < THUD + .02; tiles.visible = live;
  // folding
  const a1 = -PI * io(seg(t, FOLD + .05, FOLD + .5)), a2 = -PI * io(seg(t, FOLD + .32, FOLD + .8)), sq = smooth(seg(t, FOLD + .52, THUD - .21)), folding = t > FOLD;
  let F0, F1, F4, F5, SQ; if (folding) { const y1 = FL + .3, y2 = FL + .52, l1 = hinge(-1.85, y2, a2), r1 = hinge(1.85, y2, -a2); F1 = l1; F4 = r1; F0 = l1.clone().multiply(hinge(-3.7, y1, a1)); F5 = r1.clone().multiply(hinge(3.7, y1, -a1)); const sx = lerp(1, .5, sq), sz = lerp(1, .17, sq); SQ = new THREE.Matrix4().makeTranslation(0, FL, -.12 * sq).multiply(mA.makeScale(sx, lerp(1, .45, sq), sz)).multiply(new THREE.Matrix4().makeTranslation(0, -FL, 0)); }
  if (live) for (let i = 0; i < N; i++) {
    const o = T[i], tw = t - o.wake; let scale = 1, wake = smooth(sat(tw / .5)), flash = tw > 0 ? exp(-tw * 4.2) * sat(tw / .05) : 0, off = 0;
    if (o.hero && t < 6) {
      const k = io(seg(t, -.35, 2.15)); p2.copy(view.pos).addScaledVector(view.d, TALL ? -5.5 : -2.55).addScaledVector(view.r, (TALL ? 0 : -.3) + .16 * t).addScaledVector(view.u, .1 + .1 * t); p1.copy(room(o.uv.x, o.uv.y + .05 * sin(t * 1.3), o.uv.z)); p1.lerpVectors(p2, p1, k);
      q1.copy(o.q).multiply(q2.setFromEuler(eu.set(.12 * sin(t * .9), .3 * sin(t * .7 + .3), .05 * t)));
    } else {
      p1.copy(o.c); p1.y += .16 * sin(t * .8 + o.ph); p1.addScaledVector(right, .2 * sin(t * .45 + o.ph * 2)); q1.setFromAxisAngle(o.ax, o.sp * (t - 1.5)).multiply(o.q);
      if (tw > 0 && !o.hero) {
        const k = smooth(sat(tw / 1.35)), tau = .9, adv = o.om * (tw < tau ? tw * tw / (2 * tau) : tw - tau / 2), r = lerp(Math.hypot(p1.x, p1.z), o.ro, k), th = Math.atan2(p1.x, p1.z) + adv;
        p1.set(r * sin(th), lerp(p1.y, o.yo + .12 * sin(t * 1.4 + o.ph), k), r * cos(th)); q2.setFromEuler(eu.set(-PI / 2 + .55, th, 0, 'YXZ')); q1.slerp(q2, k); eu.order = 'XYZ';
      }
    }
    const cut = snapped.get(i); if (cut !== undefined) { const s = t - cut; off = s > 0 ? sat(s / .07) * (1 - (o.hero ? smooth(sat(tw / .3)) : smooth(sat(tw / .4)))) : 0; if (s > 0) { const e = min(s, CLICK - cut); p1.y -= o.hero ? (TALL ? -.35 : 1.5) * pow(max(0, s - .12), 2.2) : .22 * out(sat(e / .8)) * (1 - sat(tw / 1)); q1.multiply(q2.setFromEuler(eu.set(.5 * (1 - exp(-3 * s)) * (1 - sat(tw)), 0, (o.hero ? -.5 : .35) * (1 - exp(-4 * s)) * (1 - sat(tw))))); flash = max(flash, 0); } }
    if (o.hero && t > 4.6) { scale = t > 7.3 ? 1 : 0; const s = seg(t, 7.4, HERO_LAND), k = s < 1 ? pow(s, 2.1) * (1 + 1.1 * (1 - s)) / 1 : 1; p1.set(3.4, 9.5, 9).lerp(o.lane, min(1, k)); q1.setFromEuler(eu.set(-1.0, .5, .35)).slerp(laneQ, smooth(s)); }
    else { const s = seg(t, o.land - .85, o.land); if (s > 0) { const k = io(s), l = sin(PI * k); p1.lerp(o.lane, k); p1.y += l * 1.1 * (1 - k * .5); q1.slerp(laneQ, smooth(sat(s * 1.12))); } }
    const s = t - o.land; if (s > 0 && s < .5) p1.y -= .035 * sin(PI * sat(s / .14)) * exp(-s * 8);
    if (o.hero && s > 0) flash = max(flash, .75 * exp(-s * 4));
    if (!o.hero && t > HERO_LAND) { const d = o.lane.distanceTo(T[HERO].lane), h = t - HERO_LAND - d * .035; if (h > 0) flash = max(flash, .42 * exp(-h * 5) * sat(h / .06)); }
    if (t > 4.6 && !o.hero) scale *= S01((p1.distanceTo(view.pos) - 3.5) / 5); // nothing brushes the lens once the camera flies
    m4.compose(p1, q1, s1.setScalar(max(scale, 1e-4)));
    if (folding) { if (o.k === 0) m4.premultiply(F0); if (o.k === 1) m4.premultiply(F1); if (o.k === 4) m4.premultiply(F4); if (o.k === 5) m4.premultiply(F5); m4.premultiply(SQ); }
    m4.toArray(tiles.instanceMatrix.array, i * 16); state.set([wake, off, flash, smooth(seg(t, FOLD + .55, THUD - .05))], i * 4);
  }
  tiles.instanceMatrix.needsUpdate = tiles.geometry.attributes.aState.needsUpdate = true;

  // the project panel: hangs in the middle, lies down in front of the lanes, folds in
  project.visible = t < FOLD + 1.1; const k = io(seg(t, 5.3, 6.9)), wakeP = smooth(seg(t, CLICK + .02, CLICK + .5));
  q1.setFromEuler(eu.set(-.1, AZ, 0, 'YXZ')); eu.order = 'XYZ'; q2.setFromEuler(eu.set(-PI / 2, 0, 0)); q1.slerp(q2, k); p1.set(0, .05, 0).lerp(p2.set(0, FL + .24, 6.35), k); p1.y += sin(PI * k) * .8;
  project.matrixAutoUpdate = false; project.matrix.compose(p1, q1, s1.setScalar(lerp(1, 1.18, k)));
  if (t > FOLD - .1) { const f = io(seg(t, FOLD - .08, FOLD + .36)), y = FL + .26, z = 4.62; project.matrix.premultiply(new THREE.Matrix4().makeTranslation(0, y, z).multiply(new THREE.Matrix4().makeRotationX(-PI * f)).multiply(new THREE.Matrix4().makeTranslation(0, -y, -z))); if (SQ) project.matrix.premultiply(SQ).multiply(new THREE.Matrix4().makeScale(lerp(1, .42, sq), lerp(1, .8, sq), 1)); }
  project.matrixWorldNeedsUpdate = true;
  clips.forEach((c, i) => { const li = lost.indexOf(i), back = li === 2 ? HERO_LAND : RELINK + .15, dead = li >= 0 ? sat((t - SNAPS[li]) / .06) * (1 - seg(t, back, back + .2)) : 0; c.m.material.color.set('#8E8E95').lerp(cc.set(LANES[c.c].tint), wakeP).lerp(cc.set('#050506'), dead * .96); c.m.material.emissiveIntensity = li >= 0 && t > back ? .7 * exp(-(t - back) * 4) : .035 * wakeP; });
  panel.material.color.setScalar(lerp(1, .5, k)); panel.material.envMapIntensity = lerp(.7, .25, k);
  playhead.material.color.set('#E8E8EC').lerp(cc.set('#FF8A32'), wakeP); playhead.material.emissiveIntensity = wakeP * .8; playhead.position.x = -1.2 + .22 * min(t, 9);

  // button and pointer
  const bi = out(seg(t, 3.5, 4.05)), bo = smooth(seg(t, CLICK + .12, CLICK + .55)); btn.visible = bi > 0 && bo < 1; const pr = press(t), bw = TALL ? 2.6 : 2.4;
  btn.position.copy(room(0, -.12, lerp(-.3, bw, bi) - pr * .16 - bo * 1.6)); btn.rotation.set(0, AZ, 0); btn.rotateX(-.04); btn.scale.setScalar(max(1e-3, (1 - bo) * (1 - pr * .05))); btn.traverse(m => { if (m.material) m.material.needsUpdate = false; }); bt.material.opacity = (1 - bo) * bi;
  const pi = smooth(seg(t, 3.7, 4.36)), po = smooth(seg(t, CLICK + .1, CLICK + .42)); pointer.visible = t > 3.7 && po < 1; pointer.position.copy(room(lerp(3.4, .62, pi) + po * 2.4, lerp(-2.6, -.14, pi) + .25 * sin(PI * pi) - po * 1.9, bw + .16 + (1 - pr) * .13)); pointer.rotation.set(0, AZ, 0); pointer.rotateX(-.18); pointer.rotateZ(.06);
  scene.environmentIntensity = lerp(1.75, .95, smooth(seg(t, 4.5, 6)));
  spark.position.copy(room(0, 0, 3.2)); spark.intensity = 9 * exp(-max(0, t - CLICK) * 2.6) * smooth(seg(t, CLICK - .03, CLICK + .06)) + (t > THUD ? 5 * exp(-(t - THUD) * 5) : 0); if (t > 9) spark.position.set(0, TOP + 1.6, 0);

  // ribbons
  rn = rk = 0; const S = V(), E = V(), Mi = V();
  if (t < 5.6) threads.forEach(h => {
    m4.fromArray(tiles.instanceMatrix.array, h.i * 16); E.set(0, 0, -.05).applyMatrix4(m4); S.set((clips[h.c].x - .5) * PW, (clips[h.c].y - .5) * PH, .12).applyMatrix4(project.matrix); const Ls = S.distanceTo(E), cut = snapped.get(h.i), s = cut === undefined ? -1 : t - cut;
    const taut = cut === undefined ? 0 : smooth(seg(t, cut - .45, cut)); Mi.copy(S).add(E).multiplyScalar(.5); Mi.y -= Ls * lerp(.13, 0, taut);
    const curve = (a, b, c) => (u, o) => o.set(0, 0, 0).addScaledVector(a, (1 - u) * (1 - u)).addScaledVector(b, 2 * u * (1 - u)).addScaledVector(c, u * u);
    const wk = smooth(seg(t, CLICK + .05, CLICK + .45)), fadeO = 1 - smooth(seg(t, CLICK + .35, CLICK + .95)), col = '#' + cc.set('#A3A3AB').lerp(new THREE.Color('#FF8A32'), wk).getHexString(), inn = smooth(seg(t, .5 + h.ph * .8, 1.6 + h.ph * .8));
    if (s < 0) line(36, curve(S, Mi, E), .011 + taut * .004, col, .7 + wk * 1.6 + taut * .9, .85 * inn * fadeO);
    else { const rec = 1 - exp(-s * 7), fo = 1 - seg(s, .5, 1.2), wob = exp(-s * 5) * sin(s * 46); for (const [a, b, dir] of [[S, E, 1], [E, S, -1]]) { const len = lerp(.5, .1, rec), c = V().copy(b).sub(a).multiplyScalar(len).add(a); c.y -= Ls * .16 * rec; const mid = V().copy(a).add(c).multiplyScalar(.5).addScaledVector(right, dir * wob * Ls * .07); mid.y += wob * Ls * .05 + Ls * .05 * rec; if (fo > 0) line(28, curve(a, mid, c), .015, '#DADAE0', 1.2, u => fo * (1 - .7 * u)); } }
  });
  if (t > CLICK && t < 6.4) { const r = waveR(t), fo = 1 - smooth(seg(t, 5.1, 6.1)); line(220, (u, o) => o.set(r * sin(u * 2 * PI), -.12, r * cos(u * 2 * PI)), .035 + r * .003, '#FF7E2B', 2.2 * exp(-(t - CLICK) * .9) + .9, fo * .95); line(220, (u, o) => o.set(r * .93 * sin(u * 2 * PI), -.12, r * .93 * cos(u * 2 * PI)), .02 + r * .012, '#FF6A1C', .8, fo * .16); }
  if (t > 4.9 && t < 7.9) [[4.75, 5.55], [7.05, 5.3], [11.3, 5.05]].forEach(([r, a]) => { const al = smooth(seg(t, a, a + .5)) * (1 - smooth(seg(t, 6.7, 7.5))); line(220, (u, o) => o.set(r * sin(u * 2 * PI), 0, r * cos(u * 2 * PI)), .016, '#FF9A4A', 1.1, al * .5); });
  if (t > RELINK - .1 && t < FOLD + .1) relinks.forEach((h, i) => { const st = h.hero ? HERO_LAND + .02 : RELINK + i * .035, g = out(seg(t, st, st + .38)); if (g <= 0) return; const fo = 1 - smooth(seg(t, FOLD - .2, FOLD + .05)); S.set(X(h.k) + h.dx, FL + .5, FRONT + .42); E.set((clips[h.c].x - .5) * PW, (clips[h.c].y - .5) * PH, .13).applyMatrix4(project.matrix); Mi.copy(S).add(E).multiplyScalar(.5); Mi.y += 1.15; line(34, (u, o) => { u *= g; o.set(0, 0, 0).addScaledVector(S, (1 - u) * (1 - u)).addScaledVector(Mi, 2 * u * (1 - u)).addScaledVector(E, u * u); }, h.hero ? .034 : .022, h.hero ? '#FFC58A' : '#FF8A32', 1.3 + 2.2 * exp(-max(0, t - st - .3) * 5), fo); });

  // logo
  const on = t > THUD - .28 && (LOOP || t < FLAT + .16); mark.visible = on; if (on) {
    const g = smooth(seg(t, THUD - .28, THUD - .18)), lift = (1 - pow(seg(t, THUD - .26, THUD), 3)) * 1.0, sqz = t > THUD ? exp(-(t - THUD) * 9) * sin((t - THUD) * 20) : 0;
    tileMesh.position.z = lift / U - sqz * 6; tileMesh.scale.set(lerp(.72, 1, g) * (1 + .02 * sqz), lerp(.72, 1, g) * (1 + .02 * sqz), 1); tileMesh.material.emissiveIntensity = .3 + .45 * (1 - smooth(seg(t, THUD - .1, THUD + .5)));
    uni.flat.value = .72 + .28 * smooth(seg(t, RING[1] - .12, FLAT + .06));
    const dr = seg(t, RING[0], RING[1]), sw = smooth(pow(dr, .8)), th = out(seg(t, RING[0] + .05, RING[1])); ringMesh.visible = dr > 0;
    if (dr > 0 && dr < 1 || ringMesh.hw !== 48) { const hw = lerp(3, 48, dr >= 1 ? 1 : th), a0 = ang, a1 = 2 * PI - ang, span = (a1 - a0) * (dr >= 1 ? 1 : max(.01, sw)); buildRing(hw, a0, a0 + span, lerp(4, 30, dr >= 1 ? 1 : th)); ringMesh.hw = dr >= 1 ? 48 : hw; }
    ringMesh.material.emissiveIntensity = .32 + .7 * (1 - smooth(seg(t, RING[0] + .1, RING[1])));
    const pr2 = lerp(66, 146, out(seg(t, THUD, THUD + .22))) * U, al = seg(t, THUD, THUD + .04) * (1 - smooth(seg(t, RING[1] - .35, RING[1] - .05)));
    if (al > 0) line(240, (u, o) => o.set(pr2 * cos(u * 2 * PI), TOP - .12, pr2 * sin(u * 2 * PI)), .022, '#FF8A32', 2.6, al);
  }
  rg.setDrawRange(0, rk); for (const n of ['position', 'dir', 'col', 'side']) rg.attributes[n].needsUpdate = true; rg.index.needsUpdate = true;
  floorM.material.opacity = smooth(seg(t, 5.7, 6.9)) * (1 - smooth(seg(t, RING[0] + .2, RING[1])));
  laneNames.forEach((m, k) => { const a = smooth(seg(t, 7.0 + k * .07, 7.45 + k * .07)) * (1 - smooth(seg(t, FOLD - .15, FOLD + .15))); m.visible = a > 0; m.material.opacity = a * .92; });
  floorM.visible = floorM.material.opacity > 0;
}
const threads = [], relinks = [];
{ const r = rng(31), used = new Set(); const load = clips.map(() => 0), clipFor = (p, r) => { const x = sat(p.x / 13 + .5), y = sat(p.y / 11 + .5); let b = 0, m = 1e9; clips.forEach((c, i) => { const d = Math.hypot(c.x - x, (c.y - y) * .8) + load[i] * .3 + (lost.includes(i) ? 1 : 0); if (d < m) { m = d; b = i; } }); load[b]++; return b; }; const add = i => { if (used.has(i)) return; used.add(i); threads.push({ i, c: snapped.has(i) ? lost[[...snapped.keys()].indexOf(i)] : clipFor(T[i].uv, r), ph: snapped.has(i) ? 0 : r() }); };
  [...snapped.keys()].forEach(add); T.map((o, i) => [o.uv.length() + r() * 5, i]).sort((a, b) => a[0] - b[0]).slice(0, 20).forEach(x => add(x[1]));
  LANES.forEach((_, k) => [-.45, .1].forEach((dx, n) => relinks.push({ k, dx: dx + .1 * n, c: clips.findIndex((c, i) => i >= (k * 5 + n * 3) % (clips.length - 4) && c.y > .5 && !lost.includes(i)) }))); clips.forEach((c, i) => c.i = i);
  // nearest upper clip to each lane, so the lines never cross
  relinks.forEach(h => { const x = (X(h.k) + h.dx) / (PW * 1.18) + .5; h.c = clips.filter(c => c.y > .35 && !lost.includes(c.i)).sort((a, b) => abs(a.x - x) + abs(a.y - .75) * .2 - abs(b.x - x) - abs(b.y - .75) * .2)[0].i; });
  relinks.push({ k: 0, dx: .62, c: lost[2], hero: true }); }

function captions(t) {
  for (const k in D) D[k].m.visible = false; lastM.uniforms.mo.value = 0;
  const s = .078, sm = TALL ? .05 : s; if (!BARE) {
    let v = vis(TEXT.everywhere, t), y = TALL ? -.3 : -.62; put(D.e1, 0, y, sm, v.a, v.blur, -9, .55); if (D.e2) put(D.e2, 0, y - .115, sm, v.a, v.blur);
    v = vis(TEXT.breaks, t); if (v.a > 0) { put(D.b1, 0, y - (TALL ? .06 : .02), sm, v.a, v.blur, -9, .55); if (D.b2) put(D.b2, 0, y - .175, sm, v.a, v.blur); }
    const st = TALL ? [['footage', -.28, .66, .5], ['ae', .16, .5, .5], ['fonts', -.02, .34, .5]] : [['footage', -.6, .56, .8], ['ae', .56, .34, .8], ['fonts', -.5, -.52, .8]];
    for (const [k, x, y, z] of st) { v = vis(TEXT[k], t); const d = (t - TEXT[k][0]) * .035; put(D[k], x + (k === 'ae' ? -d : d), y + d * .3, TALL ? .052 : .085, v.a, v.blur, -9, .82); }
    const gap = .55, em = .078 * 2 * H / W, ws = [D.sorted.w, D.relinked.w, D.checked.w].map(w => w - .3), x0 = -(ws[0] + ws[1] + ws[2] + 2 * gap) / 2; const row = TALL ? [['sorted', 0, .72], ['relinked', 0, .61], ['checked', 0, .5]] : [['sorted', (x0 + ws[0] / 2) * em, .835], ['relinked', (x0 + ws[0] + gap + ws[1] / 2) * em, .835], ['checked', (x0 + ws[0] + ws[1] + 2 * gap + ws[2] / 2) * em, .835]];
    for (const [k, x, y] of row) { v = vis(TEXT[k], t); put(D[k], x, y, TALL ? .05 : .078, v.a, v.blur, -9, .6 * (1 - smooth(seg(t, 7.3, 7.9)))); }
  }
  if (t > FLAT && !LOOP) {
    const box = 512 * U / (view.dist * TF * 2), cx = view.sx, cy = view.sy, f = box * .578, px = 2 * H / W; // box: logo square as a fraction of frame height
    const set = t > 11.8583; put(D.mark, cx, cy, box, set ? 0 : smooth(seg(t, FLAT + .02, FLAT + .14))); const u = lastM.uniforms; u.mo.value = set ? 1 : 0; u.mk.value = L.raw; const mx = Math.round((cx + 1) / 2 * W - markPx / 2), my = Math.round((1 - cy) / 2 * H - markPx / 2); u.mr.value.set((mx + markPx / 2) / W, 1 - (my + markPx / 2) / H, markPx / W, markPx / H); // settled: the SVG itself, blended the way a browser blends it
    const e = out(seg(t, 11.38, 12.0)), B1 = 512 * U / (55 * TF * 2), F1 = B1 * .578;
    if (!TALL) { const tx = -.56 + (B1 / 2 + B1 * .172 - F1 * .1) * px + D.word.w * F1 * px / 2; put(D.word, lerp(tx - .42, tx, e), cy, F1, smooth(seg(t, 11.38, 11.55)), 0, cx + box * .4 * px); }
    else put(D.word, 0, -.085, .062, smooth(seg(t, 11.62, 11.9)), (1 - out(seg(t, 11.62, 12))) * .01);
    const a = vis([11.55, 99], t, .4), b = vis([11.7, 99], t, .4), c = vis([11.8, 99], t, .4);
    if (!TALL) { put(D.promise, 0, -.3, .062, a.a, a.blur); put(D.free, 0, -.53, .036, b.a, b.blur); put(D.by, 0, -.65, .036, c.a, c.blur); }
    else { put(D.promise, 0, -.245, .034, a.a, a.blur); put(D.free, 0, -.37, .026, b.a, b.blur); put(D.by, 0, -.45, .026, c.a, c.blur); }
  }
}

/* ---------- one frame ---------- */
const vdc = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = floor(i / b); } return r; };
const gl = R.getContext(), LIGHT = V(-8, 15, -5), LIGHT0 = room(-9, 11, 13);
function draw(t, n) {
  const shutter = .5 / 60, steps = max(1, min(32, n >> 2)); R.setRenderTarget(sum); R.setClearColor(0, 1); R.clear(); addM.uniforms.k.value = 1 / n;
  for (let i = 0; i < n; i++) {
    if (i % (n / steps) === 0) { const tt = max(0, t + (vdc(i / (n / steps) + 1, 2) - .5) * shutter * 1); aim(LOOP ? min(tt, 11.15) : tt); pose(tt); captions(tt); }
    const a = 2 * PI * vdc(i + 1, 3), r = sqrt((i + .5) / n), j = [vdc(i + 1, 5) - .5, vdc(i + 1, 7) - .5], lx = r * cos(a), ly = r * sin(a), la = 2 * PI * vdc(i + 1, 11), lr = 1.5 * sqrt(vdc(i + 1, 13));
    lensAt(lx, ly, j[0] * 2 / W, j[1] * 2 / H); key.position.copy(LIGHT0).lerp(LIGHT, smooth(seg(t, 4.5, 6.4))).add(p1.set(cos(la) * lr, 0, sin(la) * lr)).multiplyScalar(1.6); key.target.position.set(0, FL * smooth(seg(t, 5, 6.5)), 0); key.target.updateMatrixWorld();
    R.setRenderTarget(shot); R.setClearColor(BG, 1); R.clear(); R.render(scene, cam);
    for (const k in D) if (D[k].m.visible) D[k].u.off.value.set(lx * D[k].blur * 2 * H / W + j[0] * 2 / W, ly * D[k].blur * 2 + j[1] * 2 / H);
    R.render(wordScene, flat); pass(addM, sum);
  }
  let src = sum; mips.forEach((m, i) => { downM.uniforms.a.value = src.texture; downM.uniforms.p.value.set(1 / src.width, 1 / src.height); downM.uniforms.th.value = i ? 0 : .95; pass(downM, m); src = m; });
  const u = lastM.uniforms; u.bloom.value = .55 * (1 - smooth(seg(t, RING[1] - .2, FLAT))); u.vig.value = .5 * (1 - smooth(seg(t, RING[1] - .5, FLAT))); u.fr.value = floor(t * 60 + .5) % 997;
  u.fade.value = LOOP ? smooth(seg(t, 3.7, 4.15)) * (1 - smooth(seg(t, 11.15, 11.55))) : lerp(.8, 1, out(seg(t, 0, .3))); pass(lastM, final);
}
// Up to three frames may be on their way to the encoder while the next one is drawn.
const buf = new Uint8Array(W * H * 4), ws = new WebSocket(location.origin.replace('http', 'ws')); let flying = 0, wake = null; ws.onmessage = () => { flying--; wake?.(); };
const until = async n => { while (flying > n) await new Promise(r => wake = r); }; await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
window.shoot = async (t, n) => { await until(2); draw(t, n); R.setRenderTarget(final); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf); ws.send(buf); flying++; };
window.flush = () => until(0);
(async () => { await buildLogo(); buildWords(); scene.matrixWorldAutoUpdate = true; cam.matrixWorldAutoUpdate = false; draw(0, 1); window.ready = true; })();
