# TotalCollect

TotalCollect packages Premiere projects and their linked media, including After Effects dependencies.
It has a JavaScript engine and UXP panel; a Rust CLI port (`engine/`, `TotalCollect.exe`) gives byte-identical packages, checked by `tools/parity.mjs`.
Windows only. A Mac version is planned.

This file is the entry point for AI tools and new developers. Read it first, then only the document you need.

## 30-second map

| Folder | Start here |
| --- | --- |
| `src/core/` | Shared project parsing, planning, copy, relink, and verification |
| `plugin/` | Premiere UXP panel and pipeline |
| `tools/` | Node CLI, tests, path verifier, parity check |
| `engine/` | Rust CLI port `TotalCollect.exe` (parity-checked) |
| `setup/` | Windows installer (Rust) |
| `ae/` | Optional After Effects relink script |
| `site/`, `promo/`, `brand/` | Website, intro film, logo |
| `docs/` | How it works, formats, decisions, guides |

## Invariants

- Never modify source originals; rewrite only packaged copies.
- AE relink must keep `ascendcount_*` keys and update their values.
- Verification must pass before reporting `complete`.
- Installer must leave exactly one TotalCollect registry entry.
- Any behaviour change goes into JS first, then Rust, then `node tools/parity.mjs`.
- `src/core` makes no Node or Premiere calls; hosts pass those in.
- Public text and tests use invented project names only. No client names, real paths, logs or reports.
- Say "TotalCollect for Premiere Pro", never "Adobe TotalCollect". Mac is "planned".

## Commands

- Tests: `node --test tools/*.test.mjs plugin/pipeline.test.mjs`
- Build panel: `cd plugin && npm run build`
- Rust: `cd engine && cargo test`, then `cargo build --release`
- Parity: `node tools/parity.mjs` (needs the release exe)
- Run CLI: `node tools/collect.mjs "<project.prproj>" "<destination>" --structure type --dry-run`

## Where to change X

| Change | File |
| --- | --- |
| Premiere project parsing and XML rewrite | `src/core/prproj.js` |
| After Effects parsing and binary relink | `src/core/aep.js` |
| Project/media inventory | `src/core/inventory.js` |
| Collection layout and dedupe | `src/core/planner.js` |
| Media copy behavior | `src/core/copy.js` |
| Project rewrite orchestration | `src/core/relink.js` |
| Package verification | `src/core/verify.js` |
| Fonts | `src/core/fonts.js` |
| Hashing | `src/core/hash.js` |
| Gzip project handling | `src/core/gzip.js` |
| Package log and handoff README | `src/core/runlog.js` |
| Project downgrade | `src/core/downgrade.js` |
| Premiere panel UI | `plugin/src/panel.js` |
| UXP and Premiere host calls | `plugin/src/premiere.js` |
| Plugin collect pipeline | `plugin/src/pipeline.js` |
| Panel option texts, reasons and folder preview | `plugin/src/options.js` |
| Plugin plan and AE jobs | `plugin/src/plan.js` |
| Plugin storage and registration check | `plugin/src/storage.js` |
| CLI options and run | `tools/collect.mjs` |
| CLI inventory adapters | `tools/inventory.mjs` |
| The Rust version of any core file | `engine/src/<same name>.rs` |
| Sample projects for tests | `tools/make-fixtures.mjs` |

## Read next

| You want to | Read |
| --- | --- |
| Understand the data flow | `docs/architecture.md` |
| Set up, test, add a feature, release | `docs/development.md` |
| Know what is inside `.prproj` and `.aep` files | `docs/formats.md` |
| Work on the panel | `docs/premiere-uxp.md`, `plugin/README.md` |
| Know why something is the way it is | `docs/decisions.md` |
| See gaps and plans, including Mac | `docs/roadmap.md` |
| See how AI and skills were used | `docs/ai-workflow.md` |
| Know every button | `docs/user-guide.md`; update it with any panel change |

`src/core/README.md`, `plugin/README.md`, `tools/README.md` and `engine/README.md` map each file to its tests.
