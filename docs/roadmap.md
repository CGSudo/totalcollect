# Known gaps and roadmap

Nothing here has a date. "Planned" means intended, not started.

## Known gaps

| Gap | What happens today |
| --- | --- |
| Older-version copies were never opened in real 2024, 2025 or 2026 apps | The panel says they are best effort |
| Effects added during 25.x, third-party effects and After Effects effects | Not checked for older versions |
| A moved package reopened in Premiere | Not tested. After Effects parts rendered the same frame after a move |
| Some merged clips keep media Premiere hides from the panel | May need linking by hand |
| Media paths inside After Effects expressions | A warning, no relink |
| `.aepx` (After Effects XML) | Copied with a warning, not relinked |
| After Effects projects saved on a Mac | A warning on Windows |
| Cloud files that are not downloaded | Windows does not mark them clearly to the panel, so download them first |
| Team Projects and Productions | Not supported |
| A damaged link inside an After Effects file | Both engines report it, but word the error differently, so the report text is not identical |

## Planned

- **Mac version.** The panel's JavaScript is mostly shared, but paths, fonts, the installer and the command line need work and testing. If `docs/plan-mac.md` is present, it has the details.
- Package several projects from the panel in one go.
- Look for missing media in nearby folders.
- List the effects a project uses, so the next person knows which plug-ins they need.

## Ideas, not decided

- Trim media to the parts that are used
- Convert media while collecting
- Treat identical files with different names as one

If you want to work on one, open an issue first so we can agree on the behaviour.
