# src/core

Shared pure-JS core for the TotalCollect plugin and Node CLI.

| file | job | key exports | test that covers it |
|---|---|---|---|
| aep.js | Parse, verify and rewrite After Effects `.aep` project binaries | verifyAepStructure, parseAep, ascendCounts, rewriteAep | tools/inventory.test.mjs; plugin/pipeline.test.mjs |
| copy.js | Sequence folder contents and copy planned files with concurrency | sequenceContents, copyFiles | none |
| downgrade.js | Downgrade Premiere project XML to an older version; format warnings | premiereVersions, projectFormatWarnings, downgradeProject | plugin/pipeline.test.mjs |
| fonts.js | Read font family/style names from OpenType name tables | fontNames | tools/inventory.test.mjs |
| gzip.js | Pure-JS DEFLATE/gzip (UXP runtime has no zlib) | inflateRaw, gunzip, gzip | plugin/pipeline.test.mjs |
| hash.js | Pure-JS SHA-256 | sha256 | plugin/pipeline.test.mjs |
| inventory.js | Build media, font and project inventory from injected fs/platform | inventoryReader | none |
| planner.js | Plan collect destinations, bins, name sanitizing, path keys | stripExtendedPath, absolute, pathKey, inside, typeBinOrder, planTypeBins, sanitizeName, destinationNames, planCollect | tools/planner.test.mjs |
| pointer.js | Build HTML pointer file for a collected item | pointerHtml | tools/planner.test.mjs |
| prproj.js | Parse and rewrite Premiere `.prproj` XML media paths and bins | decodeRelativePath, mediaPathKey, premiereMediaPaths, rewritePrproj, parsePrproj | tools/inventory.test.mjs; tools/rebin.test.mjs; plugin/pipeline.test.mjs |
| relink.js | Rewrite project and AEP paths to collected copies | collectedBase, rewriteCollection | none |
| runlog.js | Timestamped run log and package READ ME text | createRunLog, readmeName, packageReadme | none |
| verify.js | Verify collected package paths, AEP and prproj structure | verifyPackage, verificationSummary | plugin/pipeline.test.mjs |

Rust port of each file: engine/src/<same name>.rs (see engine/README.md)
