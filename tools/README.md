# tools

Node CLI and tests. Core logic lives in src/core/.

| file | job | how to run |
|---|---|---|
| collect.mjs | Collect a Premiere project and its media into a destination folder | `node tools/collect.mjs <project.prproj> <dest> [--structure bins\|type\|flat\|disk] [--dry-run] [--hash] [--in-place] [--concurrency N]` |
| collect.test.mjs | Tests for collect.mjs (spawns it) | `node --test tools/collect.test.mjs` |
| inventory.mjs | List media, fonts and dependencies of a project; exports `inventory`, `resolveFonts` | `node tools/inventory.mjs <project.prproj\|project.aep>` |
| inventory.test.mjs | Tests for inventory and prproj/aep/font parsing | `node --test tools/inventory.test.mjs` |
| planner.test.mjs | Tests for collect planning and pointer HTML | `node --test tools/planner.test.mjs` |
| rebin.test.mjs | Tests for prproj bin rewriting | `node --test tools/rebin.test.mjs` |
| scenarios.test.mjs | Real-life cases on both engines, Node and TotalCollect.exe | `node --test tools/scenarios.test.mjs` |
| verify-paths.cjs | Check that every path in a collected `.prproj` resolves | `node tools/verify-paths.cjs <collected.prproj>` |

Tests: `node --test tools/*.test.mjs plugin/pipeline.test.mjs`

`parity.mjs` collects the sample projects with the Node CLI and the Rust exe and compares every byte.
`make-fixtures.mjs` writes the sample projects in `fixtures/`. `build-release.mjs` builds the download files.
