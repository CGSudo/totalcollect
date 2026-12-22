# TotalCollect intro film: storyboard

15 seconds, 16:9, 3840x2160, 60 fps, plus a 9:16 cut from the same scene. One continuous camera move, no hard cuts.
Real rendered frames, one per shot: `storyboard.png`. Every time below lives in `src/cues.js`, which the picture and the sound both read.

Idea: the logo is a ring that holds one tile. So the film is about loose files finding their ring.

Look: near-black room (#0E0E10), soft studio light, tiles with real thickness, one orange family taken from the logo. Every file starts grey and gains colour only when it is collected. Colour means "safe".
Type: Inter Tight, large, few words. Words come in and out of focus through the same lens as the scene.

| # | Time | Picture | Words on screen | Sound |
| --- | --- | --- | --- | --- |
| 1 | 0.0-2.1 | Macro, shallow focus. One grey clip, `ridge_sunrise_02.mov`, fills the lens, then drifts away into the room. Focus follows it back: hundreds of tiles hang in deep space. | Your project is everywhere. | Low room tone, uneasy chord, small ticks |
| 2 | 2.1-3.7 | The camera pushes in on the project's timeline. Threads tie tiles to its clips. Three go tight and snap. Their clips go dark; the last one is the clip from shot 1, now "Media offline". | One missing file breaks it. | Three dry snaps, the third cuts the music dead |
| 3 | 3.7-4.6 | Stillness. One orange button, the only colour so far. A pointer presses it. | Package (on the button) | Near silence, one warm click, low pulse |
| 4 | 4.6-6.8 | A ring of light leaves the button. Each tile it passes wakes, gains colour and joins an orbit. The camera cranes up and round, so chaos reads as orbit. | Footage / After Effects / Fonts | Rising swirl, scattered ticks fall into rhythm |
| 5 | 6.8-8.9 | From above, the orbit pours into six lanes: MOV, MP4, PNG, WAV, AEP, TTF, two layers deep. Orange threads reconnect the lanes to the timeline. The missing clip flies in last, wakes, and lands. A ripple runs out from it. | Sorted. Relinked. Checked. | Cards land on the beat, six rising notes, one clear chord for the last file |
| 6 | 8.9-10.05 | The timeline folds over, the lanes turn inward like pages, the block heats and presses into one orange tile. | none | Page turns, everything inhales, one deep thud |
| 7 | 10.05-11.05 | The thud pushes out one thin orbit line. The C draws itself along that line and thickens. The camera arrives flat on: the Cradle logo. | none | Rubbed glass, closing on the home note |
| 8 | 11.05-15.0 | The mark slides left, the wordmark comes out from behind it. Everything is still from 12.2 s. | TotalCollect / One folder. Nothing missing. / Free for Premiere Pro on Windows / by CG Sudo | Tail to silence |

## Changed from the first storyboard, and why

- The clip from shot 1 is now the file that goes missing in shot 2, and it comes home on the word "Checked." in shot 5, not in shot 6. The film must not say "checked" while a file is still loose.
- "Package" is the button's own label, not a caption beside it.
- 15 s instead of 14, so the end card can be read twice.

## Rules

- The settled mark is `brand/logo/svg/1-cradle.svg` itself. `overlay.mjs` measures it.
- Shot 6's tile IS the logo tile. Shot 7's ring IS the orbit path. Both solids wear the logo's own paint. There is no logo card.
- Motion is heavy and eased, with overlap. No bounce, glitch, lens flare, particles for their own sake, or purple glow.
