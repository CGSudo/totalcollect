// What each option means, when it applies, and what it does right now. No DOM or host calls here.

const uses = 'media your chosen sequences use';
export const switches = {
  aeRelink: { label: 'After Effects projects', start: true,
    help: 'Copies linked After Effects projects with all their footage, then points them at the copies.',
    on: 'Linked compositions keep working on another computer.',
    off: 'The After Effects projects are copied, but their footage links stay on the original files.' },
  fonts: { label: 'Fonts', start: true, help: 'Copies every font your titles and graphics use into a Fonts folder, with its whole family.',
    on: 'All installed weights and styles are copied. Fonts that only come from Adobe Fonts are listed instead, because Adobe does not allow copying them.',
    off: 'Text can look different on a computer without these fonts.' },
  luts: { label: 'LUTs and looks', start: true, help: 'Copies the colour files used by Lumetri and other effects.',
    on: 'Colour looks the same on another computer.', off: 'Clips that use a custom LUT can lose their colour elsewhere.' },
  mogrt: { label: 'Motion Graphics templates', start: true, help: 'Copies the .mogrt files behind your graphics.',
    on: 'Templates used in the project travel with it.', off: 'Graphics stay in the timeline, but the template files are not included.' },
  sidecars: { label: 'Camera and XMP files', start: true, help: 'Copies the small files that sit beside a clip and share its name.',
    on: 'Camera metadata and XMP notes stay with their clips.', off: 'Only the clips are copied.' },
  downgrade: { label: 'Also save for an older version', help: 'Adds a second Premiere project, and second After Effects projects, marked for an older release. The normal ones are always made too.',
    on: 'You get both: the current project and an older copy.', off: 'Only people with your version of Premiere or newer can open the package.' },
  clean: { label: 'Clean up unused items', help: 'Removes clips, bins and sequences you don’t use from the packaged project. Your own project is never changed.',
    on: 'The package holds only what your ticked sequences use.', off: 'The packaged project keeps everything in your Project panel.' },
  usedOnly: { label: 'Only media used in sequences', help: 'Leaves out Project panel items that no sequence uses.',
    on: 'Copies only ' + uses + '.', off: 'Copies everything in the Project panel, used or not.' },
  skipMuted: { label: 'Skip muted tracks', help: 'Leaves out clips that sit only on muted tracks.',
    on: 'Clips on muted tracks are left out.', off: 'Clips on muted tracks are copied too.' },
  skipDisabled: { label: 'Skip disabled clips', help: 'Leaves out clips you switched off in the timeline.',
    on: 'Disabled clips are left out.', off: 'Disabled clips are copied too.' },
  usedAnglesOnly: { label: 'Only the camera angles used', help: 'For multicam clips, copies just the angles that appear in the edit.',
    on: 'Unused angles are left out, so you cannot switch to them later.', off: 'Every angle is copied, so you can still switch.' },
  outsideProjectOnly: { label: 'Skip files already in the project folder', help: 'Copies only media stored somewhere else.',
    on: 'Files in your project folder are not copied. Send that folder along with the package.', off: 'All media is copied, wherever it is stored.' },
  previews: { label: 'Preview renders', help: 'Copies rendered previews and conformed audio.',
    on: 'Premiere has less to render when the package opens. The package gets bigger.', off: 'Premiere makes new previews when needed.' },
  nameAfterPanel: { label: 'Use Project panel names', help: 'Names the copied files the way clips are named in Premiere.',
    on: 'Copies are renamed. Originals keep their names.', off: 'Copies keep their original file names.' },
  hash: { label: 'Double-check every copy', help: 'Reads each file again after copying and compares it with a checksum.',
    on: 'Safest for a final archive. Takes longer.', off: 'File sizes and links are still checked.' },
  openProject: { label: 'Open the package when done', help: 'Opens the packaged project in Premiere after every check passes.',
    on: 'Premiere switches to the packaged project.', off: 'You stay in your current project.' },
  background: { label: 'Pause after copying', help: 'Stops once the files are copied, so you can finish later.',
    on: 'Press Finish later to connect and check the project.', off: 'Runs from start to finish in one go.' },
};

export const layouts = {
  type: { label: 'By type', text: 'Videos, images, music, each split by format' },
  bins: { label: 'Like my bins', text: 'Same folders as the Project panel' },
  disk: { label: 'Like my drive', text: 'Same folders the files are in now' },
  flat: { label: 'One folder', text: 'Everything together' },
};
export const proxyModes = {
  both: { label: 'Both', now: 'Originals and proxies are copied.' },
  originals: { label: 'Originals', now: 'Only the full-quality files are copied.' },
  only: { label: 'Proxies', now: 'Only proxies are copied. Smaller, but not for a final export.' },
};

// on: the value that will be used. fixed: another choice or the project decides it, and why says so.
export function availability(id, { choice, overview, partial }) {
  const { on: whenOn, off: whenOff } = switches[id];
  const free = (why) => ({ on: choice[id], fixed: false, why, now: (choice[id] ? 'On now. ' + whenOn : 'Off now. ' + whenOff) });
  const fixed = (on, why) => ({ on, fixed: true, why, now: why + ' ' + (on ? whenOn : '') });
  if (id === 'usedOnly') {
    if (choice.clean) return fixed(true, 'On because “' + switches.clean.label + '” is on.');
    if (partial) return fixed(true, 'On because you chose specific sequences.');
    const cause = ['skipMuted', 'skipDisabled'].find((other) => choice[other])
      ?? (choice.usedAnglesOnly && overview?.multicam ? 'usedAnglesOnly' : undefined);
    if (cause) return fixed(true, 'On because “' + switches[cause].label + '” is on.');
  }
  if (id === 'usedAnglesOnly' && overview && !overview.multicam) return fixed(false, 'Off because this project has no multicam clips.');
  if (id === 'aeRelink' && overview && !overview.afterEffects) return fixed(false, 'Off because this project has no After Effects comps.');
  if (id === 'openProject' && choice.openProject && choice.background) return free('Opens after you press Finish, because “Pause after copying” is on.');
  return free();
}

// Folders the package will contain, as { name, text }.
export function folderPreview({ choice, overview, active, partial }) {
  const folders = [];
  const add = (name, text) => folders.push({ name, text });
  if (choice.structure === 'type') {
    const counts = overview?.typeBins ?? { 'Main Sequences': 0, Video: 0, Images: 0, Music: 0 };
    const chosen = active.sequences.length;
    const formats = new Map();
    const order = ['Main Sequences', 'Nested Sequences', 'Video', 'Images', 'Music', 'Graphics', 'After Effects'];
    const rank = ([path]) => (order.indexOf(path.split('/')[0]) + order.length + 1) % (order.length + 1);
    for (const [path, count] of Object.entries(counts).sort((a, b) => rank(a) - rank(b))) {
      const [name, format] = path.split('/');
      if (!formats.has(name)) formats.set(name, []);
      if (format) formats.get(name).push([format, count]);
    }
    for (const [name, list] of formats) {
      if (name === 'Main Sequences' && chosen) {
        add(name, chosen + ' chosen');
        const others = overview.sequences.filter(({ id, main }) => main && !active.sequences.includes(id)).length;
        if (others && !active.clean) add('Other Sequences', others + ' not chosen');
      } else {
        add(name, list.length ? list.sort(([a], [b]) => (a < b ? -1 : 1)).map(([format, count]) => format + (partial ? '' : ' ' + count)).join(' · ')
          : counts[name] ? String(counts[name]) : '');
      }
    }
  } else if (choice.structure === 'bins') {
    const bins = [...new Set(overview?.bins)];
    for (const name of bins.slice(0, 8)) add(name);
    if (bins.length > 8) add('and ' + (bins.length - 8) + ' more');
    if (!bins.length) add('Your bins');
  } else if (choice.structure === 'disk') add('Your folders', 'Kept as they are now');
  else add('All files', 'No subfolders for media');
  if (active.fonts && !folders.some(({ name }) => name === 'Fonts')) add('Fonts');
  return folders;
}

const steps = { analyse: 0, copy: 1, 'aep-rewrite': 2, 'prproj-rewrite': 2, rebin: 2, verify: 3 };
export const stepOf = (phase) => steps[phase] ?? 0;
// Overall percent. Copying takes nearly all the time, and bytes move it more evenly than file counts.
export function progressShare({ phase, done = 0, total = 0, bytesDone, bytesTotal }) {
  const [from, to] = { analyse: [0, 4], copy: [4, 88], 'aep-rewrite': [88, 92], 'prproj-rewrite': [92, 95], rebin: [95, 96], verify: [96, 100] }[phase] ?? [0, 0];
  const part = bytesTotal ? bytesDone / bytesTotal : total ? done / total : 0;
  return from + (to - from) * Math.min(1, part);
}

// Advice for before a run says nothing useful once every link has been checked.
export const helpfulNotes = (warnings) => {
  const spare = [...new Set(warnings)].filter((text) => text.startsWith('not needed: ')).map((text) => text.split(/[\\/]/).pop());
  const names = spare.slice(0, 3).join(', ') + (spare.length > 3 ? ' and ' + (spare.length - 3) + ' more' : '');
  return [...otherNotes(warnings), ...(spare.length ? ['Not found, but nothing in your edit shows or plays it: ' + names] : [])];
};
const otherNotes = (warnings) => [...new Set(warnings)].filter((text) =>
  !/^(?:not needed: |Check that cloud placeholders|After Effects projects are packaged as last saved|Destination free space is unavailable)/.test(text));
