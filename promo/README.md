# TotalCollect intro film

15 seconds, one continuous 3D camera move, ending on the exact Cradle logo. The story is in [STORYBOARD.md](STORYBOARD.md), with one real frame per shot in `storyboard.png`. `contact-sheet.png` shows the whole film, one frame every half second.

## Files to use (`dist/`)

| File | For |
| --- | --- |
| `totalcollect-film-4k60.mp4` | Master, 3840x2160, 60 fps, H.264, sound |
| `totalcollect-film-1080p.mp4` | Sharing and GitHub, 1920x1080, 60 fps, sound |
| `totalcollect-film-9x16.mp4` | Phones, 1080x1920, 60 fps, sound. Its own framing, not a crop |
| `hero-loop.mp4`, `hero-loop.webm` | Website hero. Shots 4 to 7, silent, no captions so page text can sit on top. Starts and ends on #0E0E10 |
| `hero-poster.jpg` | First picture for the hero loop |
| `poster.jpg` | Poster for the film, the end card |
| `totalcollect-film.webp` | Animated picture for the GitHub README |

When you post the film, add near it: "Not affiliated with or endorsed by Adobe." It is not in the picture because the end card would then hold too much to read.

## How it is made

- `src/cues.js` holds every time in the film. Picture and sound both read it.
- `src/film.js` is the scene, in Three.js. `src/art.js` draws the made-up media, the words and the logo textures.
- Every frame depends only on its time, so any frame can be rendered alone and in any order.
- Each frame is the average of 160 renders. The lens, light, pixel and shutter are nudged a little for each one. That gives real depth of field, soft shadows, motion blur and clean edges.
- `score.mjs` computes the whole soundtrack.

## Build it again

Needs Node 20 or newer, Chrome, FFmpeg with `hevc_nvenc` and `h264_nvenc`, and a real graphics card. The browser is headless, so nothing opens on screen.

```powershell
npm install
node score.mjs
node chunks.mjs loop
node chunks.mjs tall
node chunks.mjs wide
node export.mjs
node storyboard.mjs
```

On an RTX 5060 Ti a 4K frame takes under a second, so `wide` takes about 15 minutes. Delete `work/wide` before you render again after a change, or it will reuse finished pieces.

Single frames for a quick look: `node render.mjs still 5.7,8.5 --n=32`, written to `work/`.

## Sources and licences

| What | Source | Licence |
| --- | --- | --- |
| Music and every sound | Computed in `score.mjs`. No samples, no library, no AI service | Same as this repository |
| Pictures on the tiles, file names, timeline | Drawn in `src/art.js`. All names are made up | Same as this repository |
| Inter Tight | npm `@fontsource-variable/inter-tight` 5.3.1 | SIL Open Font License 1.1, `assets/fonts/OFL-InterTight.txt` |
| Three.js 0.170.0 | npm, used to render, not shipped in the videos | MIT |
| playwright-core 1.63.0 | npm, used to render, not shipped in the videos | Apache-2.0 |
| Logo and wordmark | `brand/logo/` | The project's own brand |

## Checks

Run on the finished files on 2026-12-22.

| Check | Result |
| --- | --- |
| Every video decodes from start to end | No errors. The three films are 900 frames, 15.0 s, 60 fps, with sound. Both hero loops are 468 frames, 7.8 s, silent |
| Sizes | 4K 70.4 MB, 1080p 7.9 MB, 9:16 8.9 MB, loop 3.3 MB (MP4) and 2.7 MB (WebM), README picture 2.2 MB |
| Last frame against `brand/logo/svg/1-cradle.svg`, before compression (`overlay.mjs`) | Average difference 0.35 of 255, largest 5 |
| The same frame taken from the finished 4K MP4 | Average 1.4, largest 57, and 0.5% of values are off by more than 8. This is video compression, mostly along edges |
| A frame every half second | Looked at in `contact-sheet.png`, and larger up to 11.5 s. No clipped words. Everything is still from 12.2 s |
| Jumps and dead frames (`jumps.mjs`) | No black frame and no freeze over 0.05 s before the end card. The script flags 9.37 s, the fast page fold, which is meant. The vertical film also flags 3.53 s, where the button arrives, and 9.78 s, where the tile replaces the stack |
| Loudness | -14.9 LUFS, peak -2.5 dBFS |

Not checked: nobody has listened to the sound by ear, watched the film at normal speed, or played it on a phone or in Safari.

Do not publish `node_modules/` or `work/`.
