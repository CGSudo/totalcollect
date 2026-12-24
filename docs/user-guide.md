# TotalCollect user guide

TotalCollect copies a Premiere project and everything it uses into one folder: footage, After Effects projects and their footage, fonts, LUTs and templates. It then points the copied projects at the copied files. Your original files are never changed, moved or deleted.

## Install (once per computer)

1. Save your work and double-click `TotalCollect-0.6.5-Setup.exe`.
2. Press **Install**. If Premiere, After Effects or Media Encoder is open, Setup asks you to close it and then continues by itself.
3. Open Premiere, then **Window > UXP Plugins > TotalCollect**.

You need Windows, Premiere 25.6 or newer and the Creative Cloud app. Setup installs for your Windows account only and needs no administrator password. The same steps update an older version.

**Updates install by themselves.** When you sign in to Windows, TotalCollect looks for a new version on GitHub and installs it while Premiere, After Effects and Media Encoder are closed. It only asks GitHub for the newest version and sends nothing about your projects. To turn this off, open Windows **Settings > Apps > Startup** and switch off TotalCollect. Versions before 0.6.5 need this one installed by hand first.

**Windows says "Windows protected your PC".** The Setup has no paid signature yet, so Windows does not know the publisher. If you downloaded it from the TotalCollect page, choose **More info**, then **Run anyway**.

**To remove TotalCollect,** open the same Setup and choose **Remove TotalCollect**. Your projects and packages stay.

If Setup stops, it says why and what to do. **Open the log** shows the details to send for support.

## Everyday use

1. **Save your After Effects projects.** TotalCollect saves the Premiere project for you but cannot save After Effects. It packages the last saved version.
2. Tick the sequences you want. All of them are ticked at first, which packages the whole project.
3. Check where it goes and how it is organised. The small pictures show the folders you will get.
4. Press **Package** and choose the folder to copy everything into. It asks every time and never reuses the last place.
5. Wait for the big tick and **Your package is ready**, press **Show folder** and send that whole folder.

The package goes in a new folder inside the one you choose, named `<project>`, then `<project> (2)`.

## Reading the panel

- **Cream** is on or chosen. **Grey** is off, and you can click it. **Orange** is the button that starts the work.
- **Faded, with a reason underneath** means the project or another choice decides it. Click it to read why.
- **Yellow** is something to look at before you send. An **orange tick** on a pale disc means checked and safe to send. **Red** needs a fix.
- **i** opens a short explanation of what the option does and what it is doing right now.

## What happens after you press Package

| Step on screen | What it does |
| --- | --- |
| Read your project | Saves the open project, lists every file used, checks free space |
| Copy the files | Copies each file once, even if Premiere and After Effects both use it |
| Connect everything to the copies | Points the copied Premiere and After Effects projects at the copied files, sorts the bins, makes the older copies |
| Check every link | Opens the copied projects and checks each link leads to a file in the package |

If the package isn't complete, the panel lists each file and the reason. Fix it, then package again. Files that already copied are not copied twice.

You can keep editing while it copies. If you save the project during the run, TotalCollect reads it again or asks you to package again.

## Every button and option

Your choices are remembered.

**Where should it go?**

| Button | What it does |
| --- | --- |
| Separate folder | Makes a new folder to send or archive. Press **Choose a folder…** first. The package gets its own folder there, named after the project. **Change…** picks another place |
| Next to my project | Copies outside files in beside your project and saves a second project named `<project> (TotalCollect)` |

The orange box stays until you choose. The folder is asked for every time and never remembered.

**Which sequences?**

| What you tick | What is copied |
| --- | --- |
| All main sequences | The whole project, including media no sequence uses |
| Some of them | Only media those sequences use, including anything nested inside them |

The other sequences stay in the project, but their own media is not copied. Nested sequences are included when a chosen sequence uses them. Press **Show** to pick one by hand. A nested sequence you no longer use anywhere is listed there too, if it still has its default name. With 10 or more sequences the panel lists eight, the open one first. Press **Show all** for the rest. The list updates when you save the project.

**Start clean?**

| Option | What it does |
| --- | --- |
| Clean up unused items | Removes clips, bins and sequences your ticked sequences don't use from the packaged project, and doesn't copy their files. Your own project is never changed |

Muted tracks and disabled clips stay, because they are part of your edit.

**How should it be organised?**

| Option | What it does |
| --- | --- |
| By type | Folders and bins by kind, then by format: `Video/MOV`, `Video/MP4`, `Images/PNG`, `Images/PSD`, `Music/WAV`. Your old bins are removed in the copy |
| Like my bins | Folders match your Project panel |
| Like my drive | Keeps the folder layout the files have now |
| One folder | Everything together |

With **By type**, the sequences you ticked go in a **Main Sequences** bin. The rest go in **Other Sequences** and **Nested Sequences**.

**What goes with it?**

| Option | What it does |
| --- | --- |
| After Effects projects | Copies and connects linked AE projects with their footage |
| Fonts | Copies the whole installed family of every font you use, all weights and styles. If a font comes from Adobe Fonts and the same family is also installed on this computer, the installed one is copied. If it only comes from Adobe Fonts, the readme lists it and the other person must activate it, because Adobe's licence does not allow copying it |
| LUTs and looks, Motion Graphics templates | Copies colour files and .mogrt files |
| Camera and XMP files | Copies the small files that sit beside a clip |
| Proxies | Both, only originals, or only proxies |

**Older versions**

**Also save for an older version** adds a second Premiere project for 2024, 2025 or 2026. Each linked After Effects project gets an older copy too, and the older Premiere project links to it. The normal projects are always there as well.

The yellow box lists effects in your project that the older Premiere does not have, with how often you used them. It knows the effects added in 26.0, 26.2, 26.3 and 27.0. It does not check effects added in 25.x, third-party effects or After Effects effects.

Adobe has no official way to save a Premiere project for an older version, so treat this copy as a best effort. Open it in the older version before you send it. For After Effects, the official way is **File > Save As > Save a Copy As**.

**More options** (smaller packages)

| Option | What it does |
| --- | --- |
| Only media used in sequences | Skips clips that are in no sequence |
| Skip muted tracks, Skip disabled clips, Only the camera angles used | Skips what you don't see or hear |
| Skip files already in the project folder | Copies only files stored elsewhere |

Anything a filter skips still points to its original place. The report lists it, and the package can still finish with the tick. On another computer those clips will be offline.

**More options** (the rest)

| Option | What it does |
| --- | --- |
| Preview renders | Off by default. Large, and Premiere can rebuild them |
| Use Project panel names | Files take the names you gave the clips |
| Double-check every copy | Compares every copy with its original. Slower; use it for final archives |
| Open the package when done | Opens the copy when it passes |
| Pause after copying | Stops after copying. Press **Finish now** to connect and check it |
| Saved settings | Stores the current options under a name. Click the name to use them again |

**Other buttons**

| Button | What it does |
| --- | --- |
| LinkedIn, Email | At the bottom of the settings. Contact CG Sudo, who made TotalCollect. Premiere may ask before it opens your browser or mail app |
| Preview without copying | Shows the number of files and the size. Reads the last saved project |
| Show folder, Report, Log | The package, the full list of what happened, and technical details to send for support |

## The person who receives it

1. Copy the whole folder to their computer. Don't take single files out of it.
2. Install the fonts in the `Fonts` folder and activate any Adobe Fonts listed in the readme.
3. Open the `.prproj` in the package. If Premiere asks for a file, point it at the package once.

They need the same Premiere and After Effects version or newer (or the older copies, if you made them), and any third-party effects you used.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Red banner about old versions | Close Premiere and run TotalCollect Setup again |
| Source missing | The original is gone or its drive is off. Reconnect it, or relink it in Premiere, then package again. TotalCollect first tries every address Premiere has saved for the file |
| "Not found, but nothing in your edit shows or plays it" | Nothing. The file is missing, but it is unused, muted or disabled, so the package is still complete |
| Another program is using a file | Finish the export or copy, then package again |
| Not enough space | Free some space or choose another folder. A retry only needs room for what is left |
| Computer or Premiere closed midway | Open the project and package with the same options. It continues |
| "Edited inside the package" | Someone changed a file in the package. It was left alone. Package into a new folder |

## Check these yourself

TotalCollect cannot confirm them:

- third-party effects and plugins on the other computer
- file paths typed inside AE expressions or scripts (it warns when it finds them)
- `.aepx` projects: save them as `.aep` first, because their footage is not collected
- LUTs stored inside a preset or keyframe rather than as a normal file link

## Without Premiere

`TotalCollect.exe` does the same job from a command prompt, for many projects or overnight. Setup puts it in `%LOCALAPPDATA%\Programs\TotalCollect`:

```
%LOCALAPPDATA%\Programs\TotalCollect\TotalCollect.exe "E:\Work\Film.prproj" "F:\Packages\Film" --structure type
```

Save the project in Premiere first. The exe reads the file on disk.
