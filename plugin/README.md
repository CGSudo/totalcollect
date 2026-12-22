# TotalCollect for Premiere Pro

## Load in UXP Developer Tool

Use Premiere Pro 25.6 or later and UXP Developer Tool (UDT) 2.2 or later. Enable Developer Mode in UDT and in Premiere under Settings > Plugins. Restart Premiere after changing the preference. [Adobe's UDT setup](https://developer.adobe.com/premiere-pro/uxp/plugins/)

Build `panel.js` before the first load and after each source edit. Run from the repository root.

~~~powershell
npm.cmd --prefix plugin install
npm.cmd --prefix plugin run build
node --test
~~~

Use `npm` in place of `npm.cmd` on macOS. In UDT choose **Add Plugin**, select `plugin/manifest.json`, then **Load** or **Load & Watch**. Open **Window > UXP Plugins > TotalCollect** in Premiere. Unload and reload after manifest edits. [Add a plugin](https://developer.adobe.com/premiere-pro/uxp/plugins/tutorials/udt-deep-dive/plugin-management)

## Collection and recovery

Save the standalone project before analysis. **Analyse (dry run)** reads the saved project, estimates copy size and shows warnings in the panel. **Collect** saves its options and journal under the destination's `.totalcollect` directory. On interruption, choose the same destination and click **Resume**. Each copy writes to a staged `.partial` file before rename. With SHA-256 enabled, the plugin compares source and destination bytes and writes a checksum manifest.

Background mode pauses after copying. Save any edits to the original project and leave it active before clicking **Resume**. If the saved project changed, Resume re-analyses it and reuses verified copies. If Save As succeeded before an interruption, open the collected project and click Resume. An existing project filename gets a numbered suffix on a new run.

Proxy-only mode attaches the collected proxies and leaves the original media links in place. Enable proxies to test playback. Originals mode leaves existing proxy attachments in place. Used-only filters the files collected. Uncollected Project panel items stay in the saved copy. Adobe Fonts may require activation. Check font redistribution rights before sharing copied fonts. Check available disk space and hydrate cloud placeholders before collecting. Media in private merged-clip sources can require manual relinking.

## After Effects handoff

TotalCollect stages `.totalcollect/relink.jsx` beside `.totalcollect/ae-relink.json`. Open After Effects and choose **File > Scripts > Run Script File**, then select the staged script. Save any open AE project first. Enable **Allow Scripts to Write Files and Access Network** in AE's Scripting & Expressions preferences if needed for the result file. Click **Resume** in Premiere after the script writes its result to update the report and any checksums of rewritten AEPs. If it aborts because of unsaved AE work, save and rerun the script. [Adobe's AE script instructions](https://helpx.adobe.com/after-effects/desktop/automate-in-after-effects/automate-animation/scripts.html)

UXP `shell.openPath` opens the OS default handler and requires consent. It cannot specify `AfterFX.exe -r` arguments. A JSX association can open an editor. Adobe documents Hybrid support from Premiere 26.2, outside the minimum of this manifest. The plugin uses the manual handoff and grants `launchProcess` for the HTML report link. [UXP shell](https://developer.adobe.com/premiere-pro/uxp/resources/recipes/external-process/) · [Hybrid host support](https://developer.adobe.com/uxp/guides/how-to/hybrid-plugins/)

## Manual test checklist

1. Load in Premiere 25.6 and a current build. Check narrow panel scrolling, destination and dropdowns, and preset save/load after reload. Use a disposable project with generated test assets.
2. Analyse every structure. Compare the plan with the timeline and bins for nested sequences, proxies, duplicate clips, muted tracks, disabled clips, multicam angles, AE projects and extras. Confirm dry run writes nothing.
3. Collect in background. Confirm the source remains active and the panel shows **PAUSED — click Resume when you stop editing**. Reload the panel, select the same folder and Resume. Repeat after an interruption and a saved project edit. Check that occupied targets are preserved, the JSONL journal can recover, unchanged files skip and the SHA-256 manifest verifies. Exercise Unicode, long paths and network storage where available.
4. Confirm Save As activates the destination. Check type bins, item matching, `changeMediaFilePath` and `attachProxy` on the minimum host. Include offline media, duplicate names, image sequences, merged clips and Dynamic Link comps. Confirm failures appear in the report and later items still run. Reopen the collected project with original fixtures unavailable and play the selected sequences.
5. Run the staged AE script. Confirm nested AEPs, proxies and image sequences point inside the collected folder. Reopen the Premiere copy and verify Dynamic Link targets the collected AEP and intended comp. If Premiere rejects Dynamic Link relinking, try **Link Media** on the collected copy and record the behavior.
6. Produce the experimental downgrade. Open only the extra copy in the selected older host. Verify risky features and record any loss. Check the HTML report link and verify the JSON's copies, skipped files, failures, relinks, pointers, font status and timings.
