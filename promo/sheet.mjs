// node sheet.mjs out.png cols cellWidth file...   (contact sheet, in the order given)
import { spawnSync } from 'node:child_process';
const [out, cols, w, ...f] = process.argv.slice(2), n = f.length, rows = Math.ceil(n / cols);
const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...f.flatMap(x => ['-i', x]), '-filter_complex', f.map((_, i) => `[${i}]scale=${w}:-2,setsar=1[a${i}]`).join(';') + ';' + f.map((_, i) => `[a${i}]`).join('') + (n > 1 ? `concat=n=${n}:v=1,tile=${cols}x${rows}:padding=6:color=0x333333` : 'null'), '-frames:v', '1', '-update', '1', out], { stdio: 'inherit' });
process.exit(r.status);
