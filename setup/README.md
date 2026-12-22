# TotalCollect Setup

One Windows program that installs the Premiere Pro panel and the `TotalCollect.exe` command line tool for the current user. It asks for no administrator rights.

Build it with:

```
powershell -ExecutionPolicy Bypass -File setup\build.ps1
```

The result is `setup\dist\TotalCollect-<version>-Setup.exe`. You need Rust, the Windows SDK (`rc.exe`) and `npm install` done once in `plugin\`. The build stops if `plugin\manifest.json` and `setup\Cargo.toml` have different versions.

## What it does

| Step | Work |
| --- | --- |
| 1 | Checks that Premiere, After Effects, Media Encoder and Adobe's plugin installer (UPIA) are closed, and that UPIA exists |
| 2 | Writes the panel package to a new temp folder and the tool to `%LOCALAPPDATA%\Programs\TotalCollect` |
| 3 | Reads `premierepro.json`, then backs up and removes earlier TotalCollect rows from `UPI.db` and from that list |
| 4 | Checks again that the apps are closed, then runs UPIA with the package |
| 5 | Checks that Premiere lists exactly one TotalCollect, with the new version |

The window waits when an Adobe app is open and starts by itself once it is closed. The app check runs again before each change to Adobe's records.

Backups sit beside the originals: `UPI.db.<time>.bak` and `premierepro.json.<time>.bak`. If UPIA fails in step 4, the old registration is already gone and Premiere shows no TotalCollect panel until Setup succeeds. The PowerShell installer behaved the same way.

`docs/decisions.md` and `docs/formats.md` explain why the old rows must go.

## Options

| Option | Effect |
| --- | --- |
| `--silent` | Installs without a window |
| `--uninstall` | Opens the window to remove TotalCollect. Add `--silent` for no window |
| `--dry-run` | Says what would happen and changes nothing. Works with `--uninstall` |
| `--plain` | Uses plain Windows dialogs. Setup does this by itself when WebView2 is missing |

| Exit code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Wrong option |
| 2 | An Adobe app is open |
| 3 | The Creative Cloud app is missing |
| 4 | Setup could not change its own files |
| 5 | Adobe's records could not be read or cleaned |
| 6 | Adobe's installer failed |
| 7 | The check afterwards failed |
| 8 | Closed without finishing |
| 9 | Creative Cloud did not start |

Setup is a window program, so PowerShell does not wait for it. Use `Start-Process -Wait -PassThru` to get the exit code, or pipe the output to read it.

The log is `%LOCALAPPDATA%\TotalCollect\setup.log`. It holds each step with its time in milliseconds. A dry run writes no log.

Removing TotalCollect leaves the log, Adobe's backups and any older `com.totalcollect.premiere_*` folders that Adobe left in its plugin folder.

## Parts

| File | Holds |
| --- | --- |
| `src/flow.rs` | The steps, the failures and their words. No Windows code: everything outside goes through the `Host` trait |
| `src/registry.rs` | `premierepro.json` |
| `src/db.rs` | `UPI.db`, through the SQLite that Windows includes |
| `src/win.rs` | The Windows `Host`: processes, paths, log |
| `src/window.rs` | The window, WebView2 and the plain dialogs |
| `src/tests.rs` | The real steps on made-up records in a temp folder |
| `ui/setup.html` | The page. `build.rs` puts the logo from `brand/` into it |
| `tools/preview.mjs` | Writes `build/preview.html`, which shows every state in a browser |
| `tools/make-icons.ps1` | Makes `icon.ico` and the panel's icons from the logo |

Test with `cargo test` inside `setup\`. To time the steps on copies of real records, put copies of `UPI.db` and `premierepro.json` in a folder, set `TC_COPIES` to it and run `cargo test timing_on_copies -- --ignored --nocapture`.

## Compared with the Liquid Glass Setup

I studied `setup.cpp`, `setup.html`, `stage.js`, `build.ps1`, its tests and `release.ps1`.

Kept:

- one program with everything inside, a WebView2 page in a native window, and plain dialogs when WebView2 is missing
- UPIA for the panel, checked afterwards
- no closing halfway through, and a short list of links the page may open
- a static C runtime, so it starts on a clean PC
- files unpacked to a new temp folder and removed at the end

Changed:

- **Rust, with the steps apart from Windows.** Tests run the real steps, and a Mac host can use them.
- **The native window draws the logo first.** WebView2 takes a few hundred milliseconds, so the page appears over the same logo in the same place.
- **The page lives in memory.** Liquid Glass unpacks its page and scripts to disk and maps a web address to them.
- **Setup waits for open apps** and continues by itself. Liquid Glass disables its button.
- **No administrator rights.** Nothing goes into Program Files.
- **`--dry-run`, `--uninstall`, a log and one exit code per kind of failure.**
- **No acrylic, moving lights or looks preview.** The logo is the progress display: one file enters the ring for each finished step.

Three things differ from `out/install-helper.ps1`. Setup starts Creative Cloud when it is closed, because Adobe's installer otherwise waits five minutes and fails with code -642. Each run of that installer is limited to 60 seconds and tried three times, and the earlier panel is put back if it still fails. Setup also refuses while Media Encoder runs, which the script did not check. It also gives Creative Cloud three seconds to release the database and five to write its list before it reports a failure.

## Measured

Windows 11, one PC, 2026-12-22. Times count from the start of the process.

| What | Time |
| --- | --- |
| Window with the logo | 35 to 56 ms (4 starts) |
| Page ready to use, first start | 649 ms |
| Page ready to use, next 3 starts | 416 to 560 ms |
| `--dry-run` | 108 ms |
| Writing files, step 2 (debug build) | 4 ms |
| Cleaning both records, step 3, on copies (debug build) | 30 ms |

Adobe's installer in step 4 has not been timed. The log records it on the first real install.

## Signing

The Setup is not signed. Windows SmartScreen will probably show "Windows protected your PC" with an unknown publisher, and people must choose **More info > Run anyway**. Signing puts a name there, but the warning can stay until enough people have used the file.

| Choice | Cost | Fits CG Sudo? |
| --- | --- | --- |
| SignPath Foundation | Free | For open source with a public repository and an OSI licence. They approve projects, and the publisher shown is "SignPath Foundation" |
| Certum Open Source Code Signing | From €69 | Shows your legal name with "Open Source Developer" before it |
| Azure Artifact Signing | About $9.99 a month | Individuals in the USA and Canada only; organisations in the USA, Canada, EU and UK |
| OV certificate | $150 to $300 a year | Worldwide |
| EV certificate | $400 or more a year | No SmartScreen advantage over OV since 2024 |

Certum and Artifact Signing check the real person behind the name. The launch brief keeps that name out of public text, which leaves SignPath Foundation as the first one to try once the repository is public.

Checked on 2026-12-22: [Microsoft's list of signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options), [SmartScreen reputation](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation), [SignPath Foundation terms](https://signpath.org/terms), [Certum shop](https://shop.certum.eu/open-source-code-signing.html).
