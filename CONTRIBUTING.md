# Contributing

Thank you for helping. You do not need to ask before opening an issue or a pull request.

## Report a problem

Use the bug form under **Issues**. The most useful things are your Premiere version, what you ticked, and what the report said.

**Never attach a client project, footage or an unedited log.** Logs and reports contain file names and folder paths. Rename or remove anything private, or make a small test project that shows the same problem.

## Change the code

1. Set up the project with the [development guide](docs/development.md).
2. Write a test that fails, then make it pass.
3. Change the JavaScript in `src/core` first, then the Rust in `engine`, then run the parity check. Both versions must make identical packages.
4. Run the checks:

```powershell
npm run build
npm test
npm run test:rust
npm run build:rust
npm run parity
```

5. Open a pull request that says what changed for the person using it.

Keep each pull request to one change. Use only the invented sample projects from `tools/make-fixtures.mjs` in tests. If you need a new case, add it to that script.

## Licence of your work

TotalCollect is closed source. All rights reserved: see [LICENSE](LICENSE). This repository is a private backup.
