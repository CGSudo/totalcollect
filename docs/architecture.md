# How TotalCollect works

## The idea

A package is right when all four of these are true:

1. Every file the project can ask for when it opens is inside the package.
2. Every link in every packaged project points at a file in the package.
3. Premiere and After Effects open the package with nothing missing.
4. The originals are the same, byte for byte, as before.

Folder layout, bins and older copies sit on top of that. They never weaken it.

## The steps

```text
project.prproj
   |
   v
1 Read      inventory.js   unzip and parse the project, follow linked .aep files, look at each file on disk
   v
2 Plan      planner.js     choose files, drop duplicates, give each one a place in the package
   v
3 Copy      copy.js        copy to a temporary name, rename when complete, write each step to a journal
   v
4 Connect   relink.js      rewrite the copied .prproj and .aep files so links point into the package
   v
5 Check     verify.js      read the copies again and confirm each link leads to a file in the package
   v
report, read-me and log
```

Only step 5 can report `complete`. If a link fails, the result says so and names the file.

## The parts

| Part | Job | Notes |
| --- | --- | --- |
| `src/core/` | The rules: parsing, planning, relinking, checking | No Node or Premiere calls. Files, paths and unzip functions are passed in |
| `plugin/` | The panel in Premiere | Passes Premiere's file functions to `src/core` |
| `tools/collect.mjs` | Node command line | Passes Node's file functions to `src/core`. This is the reference for behaviour |
| `engine/` | `TotalCollect.exe` | A Rust port with one Rust file for each JavaScript file |
| `setup/` | The Windows installer, when present | Contains the panel and the exe |
| `ae/relink.jsx` | Optional second pass inside After Effects | Off by default (`verifyInAfterEffects`). The user runs it by hand from the package |

Two engines exist because the panel must run inside Premiere, which runs JavaScript, while a command line tool is faster and easier to share as one exe. `tools/parity.mjs` collects the same projects with both and compares every file, so they cannot drift apart.

## Inside `src/core`

| File | Job |
| --- | --- |
| `prproj.js` | Parse Premiere XML, find media, sequences, fonts and LUTs, rewrite paths and bins |
| `aep.js` | Parse After Effects files, find footage and fonts, rewrite links |
| `inventory.js` | Join both: follow links between projects, check what exists, find side files and fonts |
| `planner.js` | Decide what is copied and where. Also path comparison and safe file names |
| `copy.js` | Copy, resume after an interruption, refuse to overwrite edited files |
| `relink.js` | Rewrite each packaged project |
| `verify.js` | The final check |
| `downgrade.js` | Copies for older Premiere and After Effects versions, and warnings about newer effects |
| `fonts.js`, `gzip.js`, `hash.js` | Font names, unzip and zip, SHA-256. Written here because the panel cannot use Node's versions |
| `runlog.js`, `pointer.js` | Report, read-me, log and small link pages to shared files |

[`src/core/README.md`](../src/core/README.md) lists the tests for each file.

## What a package contains

```text
Harbour Lights (TotalCollect)/
  Harbour Lights.prproj          the relinked copy
  Video/MOV/  Images/PNG/  ...   media, laid out the way the user chose
  After Effects/                 relinked .aep copies
  READ ME - TotalCollect.txt     for the next person
  TotalCollect-report.md         everything that was copied, skipped or missing
  .totalcollect/                 journal for resuming, and logs
```

The panel and the command line differ slightly in the extra files they write. The projects and media match.
