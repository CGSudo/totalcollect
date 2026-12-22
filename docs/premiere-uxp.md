# Premiere panels: limits we ran into

UXP is Adobe's system for panels in Premiere. It looks like a browser but is not one. These notes come from building and running this panel in Premiere 25.6 to 27.

## Screen

- **Buttons and checkboxes** are drawn by UXP, with uneven corners and a grey look that CSS cannot fully change. The panel uses styled `div` elements, so it must handle the keyboard and focus itself.
- **CSS transitions do not work.** Movement is set from JavaScript.
- **`title` tooltips are unreliable.** Explanations open inside the panel instead.
- **Images load again when the screen is drawn again.** The panel reuses its image elements (`art()` in `plugin/src/panel.js`).
- **No blur or inner shadow.** The soft light on buttons, switches and icons is drawn once into `plugin/art-*.png` by `brand/logo/src/panel-art.mjs`, in the logo's material. Every lit surface also has a plain colour under it.

## Files

- Paths need care. Windows drive letters, network paths and `file:` addresses all appear. Go through `plugin/src/paths.js` and `plugin/src/storage.js`.
- The usual text encoders and decoders are missing in some hosts. `plugin/src/encoding.js` adds them during the build.
- Node modules such as `zlib` and `crypto` are not available. That is why `src/core` has its own unzip and SHA-256 code.
- A panel cannot start After Effects with a script. `shell.openPath` opens a file with its default app and asks the user first.

## Premiere

- `Project.save()` can return before the file on disk is finished. The panel waits until size and date stop changing.
- The panel can save the Premiere project, but not an open After Effects project.
- The panel reads the saved project file, not Premiere's memory. The file holds links that the API does not offer, such as After Effects footage, LUTs and template fonts.
- Team Projects and Productions store data differently, so the panel stops with a clear message.
- The permission list is in `plugin/manifest.json`. After changing it, unload and load the panel again.

## Not proven

Search the code for `unverified:`. Those comments mark guesses about Premiere or UXP that still need a test in the real app.
