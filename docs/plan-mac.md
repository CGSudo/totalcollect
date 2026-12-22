# Plan: TotalCollect for Mac

Status: planned, not built. Written on 2026-12-22 on a Windows PC. Anything marked **check** needs a real Mac before anyone relies on it.

## What already helps

- The panel is JavaScript and already has Mac font paths in `plugin/src/plan.js`.
- The engine has `cfg` branches for Mac in `copy.rs`, `fonts.rs`, `inventory.rs`, `main.rs` and `paths.rs`. Nobody has compiled or run them on a Mac.
- Setup keeps its steps in `setup/src/flow.rs` behind the `Host` trait. `db.rs` already links the system `sqlite3` on Mac.

## Adobe paths

| What | Windows | Mac |
| --- | --- | --- |
| Plugin installer (UPIA) | `%ProgramFiles%\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe` | `/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent` |
| Install, remove, list | `/install`, `/remove`, `/list all` | `--install`, `--remove`, `--list all` |
| Installer database | `%APPDATA%\Adobe\UPI\Configuration\DB\UPI.db` | Probably under `~/Library/Application Support/Adobe/UPI` (**check**) |
| Panel list | `%APPDATA%\Adobe\UXP\PluginsInfo\v1\premierepro.json` | Probably `~/Library/Application Support/Adobe/UXP/PluginsInfo/v1/premierepro.json` (**check**) |

The UPIA path and commands come from [Adobe's UPIA help](https://helpx.adobe.com/ca/creative-cloud/apps/integration-with-other-apps/manage-plugins/get-help-upia-tool.html) and [Adobe's developer blog](https://blog.developer.adobe.com/en/publish/2022/03/how-to-install-uxp-plugins-using-command-line-tools). Run UPIA as the logged-in user, not with `sudo`.

First question for the Mac: does UPIA stack old versions there too? Install 0.6.0 and then 0.6.1 with UPIA alone and read the panel list. If only one entry remains, the Mac host can skip the cleaning step.

## Engine

1. `rustup target add aarch64-apple-darwin x86_64-apple-darwin`, then build both.
2. Join them: `lipo -create -output TotalCollect <arm64 build> <x86_64 build>`. Check with `lipo -archs TotalCollect`.
3. Run `cargo test` and `node tools/parity.mjs` on the Mac. As always, a behaviour change goes into JavaScript first, then Rust, then parity.

Points to work through:

- **Fonts.** The panel looks in `/System/Library/Fonts`, `/Library/Fonts` and `~/Library/Fonts`. The CLI and the engine skip `/System/Library/Fonts`. Choose one rule for all three, and check the licence question for Apple's system fonts first. Mac fonts also come as `.ttc` and `.dfont` files.
- **Adobe Fonts** live under `~/Library/Application Support/Adobe/CoreSync/plugins/livetype`. They are listed, never copied, as on Windows.
- **Case.** Mac disks usually ignore case, but a disk can be formatted to respect it. Then `Clip.mov` and `clip.mov` are two files. Find out per disk instead of per system.
- **Accents in names.** A Mac path can hold é as one character or two. Compare normalised names and write the name the disk gives back.
- **Paths from the other system.** A project from Windows holds `C:\` paths, and the engine already leaves those alone on Mac. Check `/Volumes/...` links in the other direction.
- **Aliases in `.aep` files.** Mac After Effects may store alias data beside the path. `docs/decisions.md` lists the alias rewrite as open. This is the largest unknown: a copied project could still point to the original through its alias.
- **Permissions.** macOS asks before a program reads Desktop, Documents, Downloads or an external disk. Decide what the panel says when the person refuses.
- **Copy speed.** `std::fs::copy` can clone files on the same APFS disk. Measure before adding anything.

## Panel

- `checkRegistrations` in `plugin/src/panel.js` runs on Windows only. Add the Mac path once it is confirmed.
- Test the folder picker, `shell.openPath`, `shell.openExternal`, long names and the After Effects script handoff.
- The same `.ccx` should serve both systems (**check**).

## Setup

Add `setup/src/mac.rs` with a second `Host`, and a window beside `window.rs`. `flow.rs`, `registry.rs`, `db.rs`, `ui/setup.html` and the tests stay shared.

- **Window.** An `NSWindow` with a `WKWebView`, through the `objc2` crates. The page needs one small bridge: it sends through `window.webkit.messageHandlers` and receives through a function the host calls. Its messages stay the same.
- **Host.** Find open apps through `NSWorkspace.runningApplications` and bundle identifiers. Translate `/install` and `/remove` to the Mac options in `run_adobe`.
- **Words.** `flow.rs` says "Creative Cloud from the icon near the clock" and the page says "your Windows account". Both need a Mac version.
- **Tool.** Put the command line tool in a folder of the user's own, such as `~/.local/bin`, and say where it is.
- **Form.** `TotalCollect Setup.app` inside a `.dmg`. A `.pkg` runs with its own rules about users and rights, and UPIA has to run as the logged-in user.

## Signing and notarisation

Mac needs this from day one. Since macOS Sequoia, Control-click > Open no longer gets past the block for unsigned apps, so people would have to go through System Settings.

1. Join the [Apple Developer Program](https://developer.apple.com/programs/whats-included/): 99 USD a year.
2. Create a Developer ID Application certificate. It shows the account holder's legal name, and the launch brief keeps that name out of public text. The owner has to decide this before paying.
3. Sign the engine, then the app, with the hardened runtime and a timestamp: `codesign --options runtime --timestamp`.
4. Send the `.dmg` with `xcrun notarytool submit --wait`, then run `xcrun stapler staple`.
5. Check with `spctl --assess` on a Mac that has never seen the file.

## What must be tested on a real Mac

- [ ] Apple silicon and Intel, or Rosetta for the second one
- [ ] The oldest macOS that Premiere 25.6 supports, and the newest
- [ ] First install, update from an older version, removal, and Setup while Premiere is open
- [ ] No Creative Cloud app
- [ ] A package with After Effects comps opens with the original drive disconnected
- [ ] A package made on Windows opens on Mac, and the other way round
- [ ] Names with accents, a disk that respects case, an external disk, a network drive
- [ ] Refused folder permissions
- [ ] Download through a browser, then open: no Gatekeeper warning

## Order of work

1. Read Adobe's real paths on a Mac and answer the question about stacked versions.
2. Compile the engine and run the tests and parity.
3. Load the panel in Premiere on Mac and package a small project.
4. Look into After Effects aliases. If a copied project can still reach the originals, solve that before going on.
5. Fonts, case and accents.
6. Decide about the Apple account and the name it shows.
7. The Setup host and window.
8. Sign, notarise and go through the list above.
9. Only then change "planned" to "available" on the site and in the README.

Steps 1 to 4 need a Mac with Premiere and After Effects but no paid account. They decide whether the rest is worth starting.
