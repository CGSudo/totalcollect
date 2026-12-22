// Hero scene: loose grey files turn orange, orbit once and press into the tile of the logo while their path draws the ring.
// Runs once, about 4.6 s. Without JavaScript or with reduced motion the finished logo simply shows.
const hero = document.querySelector('.gathering');
if (hero) play().catch(() => hero.classList.remove('gathering'));

async function play() {
  await Promise.race([document.fonts.load('600 16px "Inter Tight"'), new Promise((done) => setTimeout(done, 800))]);
  const mark = hero.querySelector('.mark');
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  hero.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const box = hero.getBoundingClientRect();
  const local = (el) => { const r = el.getBoundingClientRect(); return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }; };
  const small = box.width < 820;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = box.width * ratio;
  canvas.height = box.height * ratio;

  const target = local(mark);
  const cx = target.x + target.w / 2, cy = target.y + target.h / 2;
  const orbit = target.w * 146 / 512; // middle of the ring in the logo's 512 box
  const size = small ? 46 : 62;
  const names = ['MOV', 'MP4', 'PSD', 'AEP', 'WAV', 'PNG', 'TTF', 'CUBE', 'MXF', 'AI'];
  const load = (name) => { const img = new Image(); img.src = new URL(`file-${name}.webp`, import.meta.url); return img.decode().then(() => img); };
  const [stone, ...lit] = await Promise.all(['stone', 'honey', 'wax', 'sand', 'honey'].map(load));

  const sprite = (name, material) => {
    const s = document.createElement('canvas');
    s.width = s.height = size * 1.3 * ratio;
    const c = s.getContext('2d');
    c.scale(1.3 * ratio, 1.3 * ratio);
    c.drawImage(material, 0, 0, size, size);
    c.fillStyle = 'rgb(45 20 0 / .72)';
    c.font = `600 ${size * .23}px "Inter Tight", sans-serif`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(name, size / 2, size / 2 + 1);
    return s;
  };

  // Keep loose files clear of the words.
  const words = [...hero.querySelectorAll('.words > *')].map(local);
  const clear = (x, y, pad) => words.every((w) => x < w.x - pad || x > w.x + w.w + pad || y < w.y - pad || y > w.y + w.h + pad);
  const tiles = [];
  for (let tries = 0; tiles.length < (small ? 20 : 42) && tries < 4000; tries++) {
    const x = Math.random() * box.width, y = Math.random() * box.height, scale = .5 + Math.random() * .65;
    const gap = size * scale;
    if (!clear(x, y, gap * .75) || tiles.some((t) => Math.hypot(t.x - x, t.y - y) < gap * 1.15)) continue;
    const i = tiles.length, name = names[i % names.length];
    tiles.push({ x, y, scale, turn: (Math.random() - .5) * 1.5, angle: Math.atan2(y - cy, x - cx),
      loose: sprite(name, stone), safe: sprite(name, lit[i % lit.length]) });
  }
  tiles.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));

  const clamp = (v) => Math.max(0, Math.min(1, v));
  const smooth = (v) => { v = clamp(v); return v * v * v * (v * (v * 6 - 15) + 10); };
  const hold = 700, flight = 2500, last = 1100, end = hold + flight + last;
  let start;
  const frame = (now) => {
    start ??= now;
    const t = now - start;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    let landed = 0;
    tiles.forEach((tile, i) => {
      const u = clamp((t - hold - last * i / tiles.length) / flight);
      if (u === 1) { landed++; return; }
      const join = smooth(u / .55), fold = smooth((u - .6) / .4), colour = smooth(u / .3);
      const angle = tile.angle + smooth(u) * Math.PI * 1.7;
      const r = orbit * (1 - fold);
      const x = tile.x + (cx + Math.cos(angle) * r - tile.x) * join;
      const y = tile.y + (cy + Math.sin(angle) * r - tile.y) * join;
      const scale = (tile.scale + (target.w / 512 * 96 / size - tile.scale) * join) * (1 - fold * .35);
      ctx.setTransform(ratio * scale, 0, 0, ratio * scale, x * ratio, y * ratio);
      ctx.rotate(tile.turn * (1 - join));
      if (colour < 1) { ctx.globalAlpha = 1; ctx.drawImage(tile.loose, -size / 2, -size / 2, size, size); }
      ctx.globalAlpha = colour;
      ctx.drawImage(tile.safe, -size / 2, -size / 2, size, size);
      ctx.globalAlpha = 1;
    });
    mark.style.setProperty('--a', smooth((t - hold - flight * .45) / (end - hold - flight * .45)) * 374 - 14 + 'deg');
    mark.style.setProperty('--s', .35 * smooth((t - hold - flight * .8) / 400) + .65 * smooth((landed / tiles.length)));
    if (t < end) requestAnimationFrame(frame);
    else { canvas.remove(); hero.classList.remove('gathering'); }
  };
  requestAnimationFrame(frame);
  // A resize would leave the tiles aimed at the old place, so finish at once.
  const width = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== width) start = -end; });
}
