# File formats

What we learned from project files saved by Premiere and After Effects. Adobe does not document these formats, so check anything new against a real file.

- `.prproj` files are gzip-compressed XML (`src/core/gzip.js`); `src/core/prproj.js` reads media references from `ActualMediaFilePath`, `FilePath`, and `RelativePath` fields in the XML model.
- Premiere bin reorganization follows `ObjectUID`/`ObjectURef` relationships to rewrite the project tree; see `rewritePrproj` and `tools/rebin.test.mjs`.
- `.aep` files use RIFX with root type `Egg!`; the rewriter locates `alas` chunks under `LIST:Als2`, decodes their UTF-8 JSON, and rewrites aliases.
- AE alias JSON uses `fullpath`, `ascendcount_base`, `ascendcount_target`, and `target_is_folder`; rewrite retains the `ascendcount_*` keys.
- `ascendCounts` splits paths into components, counts source components after the last shared component for `ascendcount_base`, and target components after it for `ascendcount_target`; folder targets add one. Drive components compare case-insensitively; no shared component returns `null`.
- Rewritten AEP chunk sizes, including the RIFX root size, are recomputed; an appended XMP trailer is preserved. `LRdr` render-queue output is skipped and is not a dependency.

## Version stamps

- `.prproj` `<Project Version>`: 24.x = 42 (community source), 25.x = 43, 26.x = 45, 27.x = 46 (read from real files).
- `.aep` `head` chunk data: byte 4 bits 2-6 are the major version divided by 8, byte 5 bits 3-5 the remainder; byte 4 low 2 and byte 5 top 2 bits are the operating system. Stamps are in `aeStamps` in `src/core/downgrade.js`.

## Premiere projects in more detail

- Objects are flat children of `<PremiereData>`. `ObjectRef` points to an `ObjectID` (a number), `ObjectURef` to an `ObjectUID` (a UUID). A panel item leads to its media in five steps: `ClipProjectItem` > `MasterClip` > `VideoClip` or `AudioClip` > `VideoMediaSource` or `AudioMediaSource` > `Media`.
- `RelativePath` is escaped twice: `&` is stored as `&amp;amp;`. It can also hold a drive letter after `..\`, which is not a usable relative path.
- One `Media` object can hold an old `FilePath` beside a correct `ActualMediaFilePath`. All of them get the same new path.
- The saved offline mark can be out of date, mostly on After Effects comps. A file found on disk is collected anyway.
- Linked After Effects comps are `Media` objects whose path ends in `.aep`. The title is `<comp name>/<file name>`.
- Text styles are base64 JSON with a short binary header, in UTF-8 or UTF-16. Font names are inside. LUT paths can be in plain text or inside base64 values of a Lumetri effect.
- `.mogrt` files are ZIP archives. They can hold `.aegraphic` files, which are ZIP archives with an `.aep` inside.
- The project is edited as text at known positions, not parsed and written again, so everything we do not understand stays exactly as it was.

## After Effects projects in more detail

- Sizes are big-endian and odd-sized chunks get one padding byte. `LIST` and `RIFX` chunks hold other chunks, but some lists hold private data and must be left alone.
- The folder tree is in `LIST:Fold`. An `Item` has its name in the first `Utf8` chunk, a folder's children in `LIST:Sfdr`, and footage links in `LIST:Pin `.
- An image sequence points at the folder, with `target_is_folder` set to true.
- After Effects refuses a link with a missing `ascendcount_*` key, so the keys stay and only their values change.
- Font names are in `LIST:btds`, partly in raw `LIST:btdk` data as `CoolTypeFont` entries in UTF-16.
