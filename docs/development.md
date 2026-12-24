# Development guide

## What you need

| Tool | Version | Needed for |
| --- | --- | --- |
| Windows | 10 or 11 | The exe, the parity check and the panel |
| Node.js | 22 or newer | Tests, the panel build and the Node command line |
| Rust | Current stable, from [rustup.rs](https://rustup.rs) | `engine/` and `setup/` |
| Premiere Pro | 25.6 or newer | Trying the panel |
| Adobe UXP Developer Tool | 2.2 or newer, from Creative Cloud | Loading the panel while you work |

You can work on `src/core` and run its tests without Premiere or Rust.

## Commands

| Command | What it does |
| --- | --- |
| `npm run setup` | Install the one build tool, esbuild |
| `npm run build` | Build `plugin/panel.js` |
| `npm test` | JavaScript tests |
| `npm run test:rust` | Rust tests |
| `npm run build:rust` | Build `engine/target/release/TotalCollect.exe` |
| `npm run parity` | Collect the sample projects with both engines and compare them. Build the exe first |
| `npm run fixtures` | Write the sample projects again |
| `npm run goldens` | Save new expected results from the JavaScript engine for the Rust tests |
| `npm run release` | Build the download files into `dist/` |

## Try the panel

1. Run `npm run setup` and `npm run build`.
2. Turn on Developer Mode in the UXP Developer Tool and in Premiere under **Settings > Plugins**. Restart Premiere.
3. In the tool, choose **Add Plugin**, select `plugin/manifest.json`, then **Load & Watch**.
4. In Premiere, open **Window > UXP Plugins > TotalCollect**.

Remove an installed copy of TotalCollect first, so you know which one you are looking at.

## Test without risking real work

- Tests use `fixtures/`, invented projects written by `tools/make-fixtures.mjs`. The media files are a few bytes of text.
- To try your own project, look before you copy:

```powershell
node tools/collect.mjs "D:\Work\Film.prproj" "D:\Packages\Film" --dry-run
```

- A real run writes only to the package folder. The parity check also compares hashes of the source projects before and after: `node tools/parity.mjs "D:\Work\Film.prproj"`.
- Use a copy of the project when you change code that writes files.
- Never commit a real project, log or report. They contain names and folder paths.

## Add a feature, step by step

Example: collect a new kind of side file.

1. **Find the place.** The table in [AGENTS.md](../AGENTS.md) says which file does what.
2. **Add a sample.** Put the new case in `tools/make-fixtures.mjs`, then run `npm run fixtures`.
3. **Write the test.** Use the nearest `*.test.mjs` file. Run it and see it fail.
4. **Change `src/core`.** Keep Node and Premiere calls out of it.
5. **Connect the option** if there is one: `tools/collect.mjs` for the command line, `plugin/src/options.js` and `plugin/src/panel.js` for the panel.
6. **Run `npm test`.**
7. **Save the new expected results** with `npm run goldens`. Read the difference in git. Each change should be one you meant.
8. **Make the same change in Rust**, in the file with the same name under `engine/src`. Run `npm run test:rust` until it passes.
9. **Run `npm run build:rust` and `npm run parity`.** Every row must say PASS.
10. **Try it in Premiere** if the panel changed.
11. **Update the docs:** `docs/user-guide.md` for anything a user sees, and one line in `docs/decisions.md` for a choice someone may question later.

## Make a release

1. Set the same version in `plugin/manifest.json` and `engine/Cargo.toml`, and in `setup/Cargo.toml` if it is there. Check the text in the panel too.
2. Run all the checks above.
3. Push to `main`. When the version is new, GitHub builds the files, tags the source and makes a draft release.
4. Download the draft files, install them on a real computer, package a project, then publish. Publishing sends the update to every installed copy.
