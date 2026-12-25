<div align="center">
  <img src="brand/logo/svg/1-cradle.svg" width="96" height="96" alt="TotalCollect logo">
  <h1>TotalCollect for Premiere Pro</h1>
  <p>Put a Premiere project and every file it uses into one folder, with every link working.</p>
</div>

[![TotalCollect intro film](promo/dist/totalcollect-film.webp)](https://cgsudo.github.io/totalcollect/)

**[Download for Windows](https://github.com/CGSudo/totalcollect/releases/latest)** · [Website](https://cgsudo.github.io/totalcollect/) · [User guide](docs/user-guide.md)

TotalCollect is a free panel for Premiere Pro. Use it to hand a project to another editor, move to another computer or archive finished work. Your original files are never changed.

## Use it in three steps

1. **Install.** Download the latest release and run the file ending in `Setup.exe`. You need Windows, Premiere Pro 25.6 or newer and the Creative Cloud app. Setup is not signed yet, so Windows may warn you. Choose **More info**, then **Run anyway**.
2. **Pick.** In Premiere, open **Window > UXP Plugins > TotalCollect**. Tick the sequences you want and choose how the folder is organised.
3. **Package.** Press **Package**, choose where the folder goes and wait for the big tick. Send or store the whole folder.

## What goes in the folder

- Video, sound, images and image sequences
- Linked After Effects projects, the footage inside them, and After Effects projects inside those
- Proxies, LUTs, Motion Graphics templates and camera side files (RED, Blackmagic, Sony and ARRI)
- Fonts installed on your computer
- A copy of the project with its links pointing at the new files, a report and a short read-me for the next person

A file used in several places is copied once. At the end, TotalCollect opens the copied projects and checks each link. It says the package is complete only when all of them pass.

You can organise the folder by type and format (`Video/MOV`, `Images/PNG`), like your bins, like your drive, or all in one place. It can also add copies for Premiere 2024, 2025 and 2026.

## What it cannot do

- **Older versions are best effort.** Those copies have not been opened in the real 2024, 2025 or 2026 apps. TotalCollect warns about effects it knows are newer, but it does not check effects added during 25.x, third-party effects or After Effects effects.
- **Adobe Fonts are listed, not copied.** Their licence does not allow it. The next person switches them on in Creative Cloud.
- **Third-party plug-ins are not included.** The next person needs the same ones.
- **Unsaved After Effects work is missed.** Save your After Effects projects first.
- **Team Projects and Productions are not supported.**

## Windows and Mac

| Computer | Status |
| --- | --- |
| Windows | Ready |
| Mac | Planned, not built yet. See the [roadmap](docs/roadmap.md) |

## Start developing

You need [Node.js](https://nodejs.org) 22 or newer and [Rust](https://rustup.rs), on Windows.

```powershell
git clone https://github.com/CGSudo/totalcollect
cd totalcollect
npm run setup
npm run build
npm test
```

To see your panel in Premiere, load `plugin/manifest.json` in Adobe's UXP Developer Tool. The [development guide](docs/development.md) has every step, the Rust commands and how to add a feature.

Working with an AI assistant? Point it at [AGENTS.md](AGENTS.md).

## How it is built

| Part | What it does |
| --- | --- |
| [`src/core`](src/core) | Reads projects, plans the folder, copies, fixes links and checks them. Plain JavaScript |
| [`plugin`](plugin) | The panel inside Premiere. Uses `src/core` |
| [`engine`](engine) | `TotalCollect.exe`, the same job from a command line, written in Rust |
| [`tools`](tools) | A Node command line, the tests, and a check that both versions make identical packages |

Every test uses invented projects made by a script, so you can run everything without your own footage. More in [how it works](docs/architecture.md).

## Contributing

Bug reports, ideas and code are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Please do not attach client projects to an issue.

## Licence

TotalCollect is open source under the [Apache License 2.0](LICENSE). You may use it, change it and share it, for free or for money. If you share it or a version you changed, you must:

- include the licence and the [NOTICE](NOTICE) file, which credits CG Sudo
- say in the files you changed that you changed them

This is a short summary. The LICENSE file is what counts. Other people's code used here is listed in [THIRD-PARTY.md](THIRD-PARTY.md).

Not affiliated with or endorsed by Adobe.

## Who made it

I'm CG Sudo. I built TotalCollect to hand over Premiere projects without missing files.

[Portfolio](https://cgsudo.pages.dev/) · [LinkedIn](https://www.linkedin.com/in/cgsudo) · [GitHub](https://github.com/CGSudo) · [cgsudo@proton.me](mailto:cgsudo@proton.me)
