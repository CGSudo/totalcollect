# TotalCollect Rust engine

The Windows CLI packages Premiere projects and linked After Effects footage. The JavaScript CLI remains the parity reference.

| Module | Mirrors | Job and coverage |
| --- | --- | --- |
| [gzip](src/gzip.rs) | src/core/gzip.js | Read gzip and write deterministic stored blocks. tests/bytes.rs checks four block boundaries against Node. |
| [hash](src/hash.rs) | src/core/hash.js | SHA-256 for bin IDs, files, and manifests. tests/bytes.rs, tests/formats.rs, tests/resume.rs. |
| [paths](src/paths.rs) | src/core/planner.js | Normalize project keys and prepare Windows I/O paths. tests/bytes.rs, tests/unit_cases.rs. |
| [js](src/js.rs) | JavaScript language behavior | Serialize ordered JSON and match text rules used by Adobe formats. tests/formats.rs, tests/unit_cases.rs. |
| [pointer](src/pointer.rs) | src/core/pointer.js | Write portable HTML pointers to shared copies. tests/bytes.rs, tests/unit_cases.rs, tests/cli.rs. |
| [prproj](src/prproj.rs) | src/core/prproj.js | Inventory media and timeline use, relink XML, and rebuild bins. tests/formats.rs, tests/unit_cases.rs. |
| [aep](src/aep.rs) | src/core/aep.js | Scan RIFX footage and fonts, relink aliases, and preserve XMP. tests/formats.rs, tests/unit_cases.rs. |
| [fonts](src/fonts.rs) | src/core/fonts.js and src/core/inventory.js | Read OpenType names and resolve local and Adobe faces. tests/unit_cases.rs, tests/cli.rs. |
| [inventory](src/inventory.rs) | src/core/inventory.js and tools/inventory.mjs | Probe media, follow AEPs, and find graphics, metadata, and previews. tests/plans.rs, tests/cli.rs. |
| [planner](src/planner.rs) | src/core/planner.js | Select, deduplicate, name, and place assets across four layouts. tests/plans.rs, tests/unit_cases.rs. |
| [copy](src/copy.rs) | src/core/copy.js | Copy in parallel, resume from a journal, and write pointers after copying. tests/resume.rs, tests/cli.rs. |
| [relink](src/relink.rs) | src/core/relink.js | Rewrite packaged projects and recheck collected targets. tests/resume.rs, tests/cli.rs. |
| [verify](src/verify.rs) | src/core/verify.js | Check project links and reject redirected or outside paths. tests/resume.rs, tests/cli.rs. |
| [runlog](src/runlog.rs) | src/core/runlog.js and tools/collect.mjs | Render the plan, report, README, log, and manifest. tests/cli.rs, ISO date unit test. |
| [lib](src/lib.rs) | src/core/ modules | Expose the shared Rust modules to the CLI and integration tests. |
| [main](src/main.rs) | tools/collect.mjs | Parse options, run collection, and handle batches. tests/cli.rs. |

From the repository root in PowerShell

    Push-Location engine
    cargo build --release
    cargo test
    cargo test --release
    Pop-Location
    .\engine\target\release\TotalCollect.exe --help
    node tools/parity.mjs --fixtures
    node tools/parity.mjs '<absolute project path>.prproj'

The parity harness writes the sample projects to a scratch folder and collects each one with both engines. Pass a project path to check your own; its originals are only read. The harness writes to `out/parity/`, checks source hashes before and after, and reports elapsed time for each layout.

Refresh the reference samples with `npm run goldens`.

