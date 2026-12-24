import aeScript from '../../ae/relink.jsx';
import { missingEffects, premiereVersions } from '../../src/core/downgrade.js';
import { createPipeline } from './pipeline.js';
import { premiereHost } from './premiere.js';
import { oldRegistrations } from './storage.js';
import { nativePath } from './paths.js';
import { switches, layouts, proxyModes, availability, folderPreview, stepOf, progressShare, helpfulNotes } from './options.js';
import manifest from '../manifest.json';

const fs = require('fs');
const os = require('os');
const uxp = require('uxp');
const { shell, storage } = uxp;
const host = premiereHost(require('premierepro'));
const element = (id) => document.getElementById(id);
const store = (key, value) => {
  try {
    if (value === undefined) return globalThis.localStorage.getItem('tc.' + key);
    globalThis.localStorage.setItem('tc.' + key, value);
  } catch { /* storage unavailable */ }
  return null;
};
const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();
const shortPaths = (text) => String(text ?? '').replace(/(?:[A-Za-z]:)?[\\/][^\s"'<>|]*[\\/]([^\\/\s"'<>|]+)/g, '$1');
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');
const size = (bytes) => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : Math.max(bytes ? 1 : 0, Math.round(bytes / 1e6)) + ' MB';
const clock = (seconds) => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

// Versions below the running Premiere are the only useful older copies.
const hostMajor = parseInt(uxp.host?.version, 10) || 27;
const targets = Object.keys(premiereVersions).filter((version) => parseInt(version, 10) < hostMajor);

const choice = { structure: 'bins', proxyMode: 'both', targetVersion: targets[targets.length - 1] ?? '25.x', inPlace: false, destination: undefined };
for (const [id, { start }] of Object.entries(switches)) choice[id] = Boolean(start);
const skipped = new Set(); // main sequences the user turned off
const added = new Set(); // nested sequences the user picked by hand
let overview; // what the saved project holds
let overviewError;
let details = {};
let presets = new Map();
let presetText = '';
let openInfo;
let showNested = false;
let showAll = false;
const SHORT_LIST = 8;
let showMore = store('open.more') !== '0';
let showNotes = false;
let view = 'setup';
let busy = false;
let result;
let progress = { step: 0, share: 0, text: '', file: '' };
let startedAt = 0;
let timer;

function h(className, ...children) {
  const node = document.createElement('div');
  node.className = className;
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)));
  }
  return node;
}
function picture(src, className = '') {
  const node = document.createElement('img');
  node.setAttribute('src', src);
  node.setAttribute('alt', '');
  node.className = className;
  return node;
}
// UXP loads an image again for every new node, so each drawing of the screen reuses the nodes of the last one.
const loaded = new Map();
function art(name, className = '') {
  if (!loaded.has(name)) loaded.set(name, { nodes: [], used: 0 });
  const kept = loaded.get(name);
  const node = kept.nodes[kept.used] ??= picture('art-' + name + '.png');
  kept.used += 1;
  node.className = className;
  return node;
}
function press(node, label, action, role = 'button') {
  node.setAttribute('role', role);
  node.setAttribute('tabindex', '0');
  if (label) node.setAttribute('aria-label', label);
  if (!/button|link/.test(node.className)) node.className += ' press';
  node.addEventListener('click', (event) => { event.stopPropagation(); action(); });
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    action();
  });
  return node;
}
const button = (text, action, extra = '') => press(h('button ' + extra, text), '', action);
const link = (text, action) => press(h('link small', text), '', action);

// Choices
const mains = () => (overview?.sequences ?? []).filter(({ main }) => main);
const nested = () => (overview?.sequences ?? []).filter(({ main }) => !main);
const chosen = () => [...mains().filter(({ id }) => !skipped.has(id)), ...nested().filter(({ id }) => added.has(id))];
// Every main sequence and nothing extra means the whole project, unused media included.
const wholeProject = () => !overview || (mains().every(({ id }) => !skipped.has(id)) && !nested().some(({ id }) => added.has(id)));
const context = () => ({ choice, overview, partial: !wholeProject() });
const stateOf = (id) => availability(id, context());

function options() {
  const active = Object.fromEntries(Object.keys(switches).map((id) => [id, stateOf(id).on]));
  return { structure: choice.structure, targetVersion: choice.targetVersion, ...active,
    into: choice.inPlace ? undefined : choice.destination,
    proxyMode: overview && !overview.proxies ? 'both' : choice.proxyMode,
    sequences: wholeProject() && !(choice.clean && overview) ? [] : chosen().map(({ id }) => id), inPlace: choice.inPlace };
}
function remember() {
  const { destination, inPlace, ...saved } = choice; // where a package goes is asked every time
  store('lastOptions', JSON.stringify(saved));
  store('skipped', JSON.stringify([...skipped].slice(-200)));
}
function apply(saved) {
  for (const id of Object.keys(switches)) if (typeof saved[id] === 'boolean') choice[id] = saved[id];
  if (Object.hasOwn(layouts, saved.structure)) choice.structure = saved.structure;
  if (Object.hasOwn(proxyModes, saved.proxyMode)) choice.proxyMode = saved.proxyMode;
  if (targets.includes(saved.targetVersion)) choice.targetVersion = saved.targetVersion;
  if (typeof saved.inPlace === 'boolean') choice.inPlace = saved.inPlace;
}
function change(update) {
  if (busy) return;
  update();
  remember();
  render();
}

// Setup screen
const logo = picture('logo.png');
const ring = picture('art-ring.png');
const makerLine = () => h('maker small', h('text soft', 'Made by CG Sudo'),
  link('LinkedIn', () => openLink('https://www.linkedin.com/in/cgsudo', 'Open CG Sudo on LinkedIn in your browser.')),
  link('Email', () => openLink('mailto:cgsudo@proton.me', 'Write an email to CG Sudo.')));
function infoMark(id, label) {
  const mark = h('info' + (openInfo === id ? ' open' : ''), h('', 'i'));
  mark.setAttribute('aria-expanded', String(openInfo === id));
  return press(mark, 'About ' + label, () => { openInfo = openInfo === id ? undefined : id; render(); });
}
const explanation = (help, now, on) => h('explain', help, h('now' + (on ? ' on' : ''), now));

let moved;
// UXP has no CSS transitions, so the knob is moved here.
function slide(knob, on) {
  let step = 0;
  const place = () => {
    const share = 1 - (1 - step / 7) ** 3;
    knob.style.left = Math.round(2 + 16 * (on ? share : 1 - share)) + 'px';
  };
  place();
  const motion = setInterval(() => {
    step += 1;
    place();
    if (step >= 7) clearInterval(motion);
  }, 16);
}
function switchItem(id) {
  const { label, help } = switches[id];
  const { on, fixed, why, now } = stateOf(id);
  const control = h('switch' + (on ? ' on' : '') + (fixed ? ' fixed' : ''), art(on ? 'on' : 'off'), h('', art(on ? 'knob' : 'knob-off')));
  const row = h('row', h('text' + (fixed && !on ? ' soft' : ''), label, why && h('why', why)), infoMark(id, label), control);
  if (moved === id) slide(control.lastChild, on);
  // A fixed switch answers a click with its reason instead of doing nothing.
  press(row, label, () => {
    if (fixed) { openInfo = id; render(); return; }
    moved = id;
    change(() => { choice[id] = !choice[id]; });
    moved = undefined;
  }, 'switch');
  row.setAttribute('aria-checked', String(on));
  if (fixed) row.setAttribute('aria-disabled', 'true');
  return h('item', row, openInfo === id && explanation(help, now, on));
}
function segments(values, current, select) {
  return h('segments', ...values.map(([value, label]) => {
    const node = press(h('segment cut' + (value === current ? ' on' : ''), label), '', () => change(() => select(value)), 'radio');
    node.setAttribute('aria-checked', String(value === current));
    return node;
  }));
}
function section(title, action, ...children) {
  return h('section', h('section-head', h('name', title), action), ...children);
}

function shapeOf({ id, name }) {
  const known = details[id.toLowerCase()] ?? {};
  if (known.width > 0 && known.height > 0) return known;
  const ratio = name.match(/(\d{1,2})\s?[x:]\s?(\d{1,2})(?!\d)/i);
  return { ...known, width: undefined, ratio: ratio ? ratio[1] / ratio[2] : 16 / 9 };
}
function sequenceItem(sequence) {
  const on = sequence.main ? !skipped.has(sequence.id) : added.has(sequence.id);
  const shape = shapeOf(sequence);
  const ratio = shape.width ? shape.width / shape.height : shape.ratio;
  const frame = art(on ? 'frame-on' : 'frame-off');
  frame.style.width = Math.round(ratio >= 1 ? 40 : 40 * ratio) + 'px';
  frame.style.height = Math.round(ratio >= 1 ? 40 / ratio : 40) + 'px';
  const facts = [shape.width && shape.width + ' × ' + shape.height, shape.seconds > 0 && clock(shape.seconds),
    plural(sequence.clips, 'clip'), sequence.comps && plural(sequence.comps, 'AE comp')].filter(Boolean);
  const row = h('row', h('shape', frame),
    h('text', h('wrap', sequence.name || 'Untitled sequence', shape.active && ' (open now)'), h('why cut', facts.join(' · '))), art(on ? 'tick' : 'untick', 'tick'));
  press(row, sequence.name, () => change(() => {
    const [set, include] = sequence.main ? [skipped, !on] : [added, on];
    if (include) set.delete(sequence.id);
    else set.add(sequence.id);
  }), 'checkbox');
  row.setAttribute('aria-checked', String(on));
  return h('item', row);
}
function sequenceSection() {
  if (overviewError) return section('Sequences', link('Try again', () => load(true)), h('alert', overviewError));
  if (!overview) return section('Sequences', null, h('group', h('item', h('row', h('soft', 'Reading your project…')))));
  const list = mains();
  const inner = nested();
  if (!list.length && !inner.length) {
    return section('Sequences', null, h('group', h('item', h('row', h('text', 'No sequences yet', h('why', 'Everything in the Project panel will be packaged.'))))));
  }
  const all = list.every(({ id }) => !skipped.has(id));
  const count = chosen().length;
  const note = !count ? 'Choose at least one sequence.'
    : wholeProject() ? stateOf('usedOnly').on ? 'All sequences, and only the media they use.' : 'The whole project is packaged, including media no sequence uses.'
      : 'Only media used by ' + (count === 1 ? 'this sequence' : 'these ' + count + ' sequences') + ' is copied.';
  const long = list.length > SHORT_LIST + 1;
  const rows = long ? [...list].sort((a, b) => Boolean(shapeOf(b).active) - Boolean(shapeOf(a).active)) : list;
  const more = list.length - SHORT_LIST;
  return section('Which sequences?', link(all ? 'Clear all' : 'Select all', () => change(() => {
    for (const { id } of list) all ? skipped.add(id) : skipped.delete(id);
    if (all) added.clear();
  })), h('group', ...rows.slice(0, long && !showAll ? SHORT_LIST : undefined).map(sequenceItem), ...(showNested ? inner.map(sequenceItem) : [])),
  long && h('row small', h('text soft', showAll ? 'All ' + list.length + ' sequences' : more + ' more, ' + rows.slice(SHORT_LIST).filter(({ id }) => !skipped.has(id)).length + ' ticked'),
    link(showAll ? 'Show fewer' : 'Show all', () => { showAll = !showAll; render(); })),
  h('small soft hint', note), inner.length > 0 && h('row small', h('text soft', plural(inner.length, 'nested sequence') + ' included automatically when used'),
    link(showNested ? 'Hide' : 'Show', () => { showNested = !showNested; render(); })));
}
function destinationSection() {
  const card = (inPlace, name, text) => {
    const on = choice.inPlace === inPlace;
    const node = press(h('card' + (on ? ' on' : ''), h('name', name), h('small soft', text)), name, () => change(() => { choice.inPlace = inPlace; }), 'radio');
    node.setAttribute('aria-checked', String(on));
    return node;
  };
  const folder = choice.destination;
  const ask = !choice.inPlace && !folder;
  return section('Where should it go?', null, h('cards', card(false, 'Separate folder', 'Best for handing over or archiving'),
    card(true, 'Next to my project', 'Gathers copies beside the project file')),
  ask ? h('ask', h('title', 'Choose a folder'), h('small', 'Your package gets its own folder inside it, named after the project.'),
    h('buttons', button('Choose a folder…', chooseFolder, 'primary')))
  : h('group', h('item', h('row', choice.inPlace
    ? h('text', h('cut', overview ? nativePath(overview.path).replace(/[\\/][^\\/]+$/, '') : 'Your project’s folder'), h('why', 'Your original files stay where they are.'))
    : h('text', h('wrap', folder), h('why', 'Your package gets its own folder here, named after the project.')),
  !choice.inPlace && link('Change…', chooseFolder)))));
}
const folderArt = { 'Main Sequences': 'sequence', 'Other Sequences': 'sequence', 'Nested Sequences': 'sequence', Video: 'video', Images: 'image',
  Music: 'music', Graphics: 'graphics', 'After Effects': 'effects', Fonts: 'fonts' };
const folderItem = ({ name, text }) => h('folder', art(folderArt[name] ?? 'folder', 'glyph'), h('small', name, text && h('soft', text)));
function layoutSection() {
  return section('How should it be organised?', null, h('cards', ...Object.entries(layouts).map(([id, { label, text }]) => {
    const on = choice.structure === id;
    const node = press(h('card' + (on ? ' on' : ''), h('name', label), h('small soft', text)), label, () => change(() => { choice.structure = id; }), 'radio');
    node.setAttribute('aria-checked', String(on));
    return node;
  })), h('group', h('folders', ...folderPreview({ ...context(), active: options() }).map(folderItem))));
}
function olderSection() {
  if (!targets.length) return null;
  const { on } = stateOf('downgrade');
  const version = choice.targetVersion;
  const missing = on && overview ? missingEffects(overview.effects, version) : [];
  return section('Older versions', null, h('group', switchItem('downgrade'),
    on && h('item roomy', h('row', h('text', 'Oldest version they use')), segments(targets.map((target) => [target, '20' + parseInt(target, 10)]),
      version, (value) => { choice.targetVersion = value; }))),
  missing.length > 0 && h('alert', h('', missing.length === 1 ? 'One effect may be missing in ' + version : missing.length + ' effects may be missing in ' + version),
    ...missing.slice(0, 8).map(({ name, since, count }) => h('effect small', h('name cut', name + ' × ' + count), h('', 'added in ' + since))),
    missing.length > 8 && h('small', 'and ' + (missing.length - 8) + ' more'),
    h('small', 'Those clips will play without the effect. Swap it for an older one first if it matters.')),
  on && h('small soft hint', 'Adobe has no official way to do this for Premiere, so open the older copy once before you send it.'));
}
function moreSection() {
  const toggle = link(showMore ? 'Hide' : 'Show', () => { showMore = !showMore; store('open.more', showMore ? '1' : '0'); render(); });
  if (!showMore) return section('More options', toggle);
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Name these settings';
  input.value = presetText;
  input.addEventListener('input', () => { presetText = input.value; });
  return section('More options', toggle,
    h('group', ...['usedOnly', 'skipMuted', 'skipDisabled', 'usedAnglesOnly', 'outsideProjectOnly'].map(switchItem)),
    h('group', ...['previews', 'nameAfterPanel', 'hash', 'openProject', 'background'].map(switchItem)),
    h('group', h('item', h('row', h('text', 'Saved settings')),
      presets.size > 0 && h('chips', ...[...presets.keys()].map((name) => press(h('chip', name), 'Use ' + name, () => change(() => apply(presets.get(name)))))),
      h('row', input, link('Save', savePreset)))),
    lastLog && h('row', link('Open the last log', () => openPath(lastLog, 'Open the TotalCollect run log.'))));
}
function proxyItem() {
  const none = overview && !overview.proxies;
  const mode = proxyModes[none ? 'both' : choice.proxyMode];
  return h('item' + (none || openInfo === 'proxies' ? '' : ' roomy'), h('row', h('text' + (none ? ' soft' : ''), 'Proxies', none && h('why', 'Off because this project has no proxies.')), infoMark('proxies', 'Proxies')),
    !none && segments(Object.entries(proxyModes).map(([id, { label }]) => [id, label]), choice.proxyMode, (value) => { choice.proxyMode = value; }),
    openInfo === 'proxies' && explanation('Proxies are small stand-in files Premiere uses for smooth editing.', none ? 'Nothing to choose: only originals exist.' : mode.now, !none));
}
function setupView() {
  const name = overview ? baseName(overview.path).replace(/\.prproj$/i, '') : 'TotalCollect';
  return [h('head', logo, h('names', h('title cut', name), h('small soft', 'TotalCollect ' + 'v' + manifest.version)), link('Refresh', () => load(true))),
    destinationSection(), sequenceSection(), section('Start clean?', null, h('group', switchItem('clean'))), layoutSection(),
    section('What goes with it?', null, h('group', ...['aeRelink', 'fonts', 'luts', 'mogrt', 'sidecars'].map(switchItem), proxyItem())),
    olderSection(), moreSection(), makerLine()];
}

// Running and result screens
const stepNames = ['Read your project', 'Copy the files', 'Connect everything to the copies', 'Check every link'];
function runView() {
  const text = h('');
  text.id = 'runText';
  const file = h('small soft cut');
  file.id = 'runFile';
  const percent = h('percent');
  percent.id = 'percent';
  const steps = h('steps group');
  steps.id = 'steps';
  steps.style.padding = '8px 12px';
  const elapsed = h('small soft');
  elapsed.id = 'elapsed';
  return [h('stage', h('ring', ring), percent, text, file, steps, elapsed)];
}
let shownShare = 0;
let shownStep;
function paintProgress() {
  if (view !== 'run' || !element('percent')) return;
  ring.style.marginLeft = -160 * Math.floor(shownShare / 4) + 'px';
  element('percent').textContent = Math.round(shownShare) + '%';
  element('runText').textContent = progress.text;
  element('runFile').textContent = progress.file || ' ';
  element('elapsed').textContent = clock((Date.now() - startedAt) / 1000) + ' so far. Your originals are only read, never changed.';
  if (shownStep === progress.step) return;
  shownStep = progress.step;
  const steps = element('steps');
  steps.textContent = '';
  for (const name of ['tick', 'untick', 'dot']) if (loaded.has(name)) loaded.get(name).used = 0;
  stepNames.forEach((name, index) => steps.appendChild(h('step' + (index < progress.step ? ' done' : index === progress.step ? ' active' : ''),
    art(index < progress.step ? 'tick' : index === progress.step ? 'dot' : 'untick', 'dot'), name)));
}
function onProgress(p) {
  const step = stepOf(p.phase);
  progress = { step: Math.max(progress.step, step), share: Math.max(progress.share, progressShare(p)),
    text: p.phase === 'copy' && p.total ? 'Copying ' + Math.min(p.done + 1, p.total) + ' of ' + p.total + (p.bytesTotal ? ' · ' + size(p.bytesDone) + ' of ' + size(p.bytesTotal) : '')
      : stepNames[step], file: progress.file };
}
// Every file the work opens goes past here, so the run screen always names the one in hand.
function watched() {
  const seen = {};
  for (const name of ['lstat', 'readFile', 'readdir', 'open', 'read', 'close', 'copyFile', 'writeFile', 'mkdir', 'unlink', 'rename', 'statfs']) {
    if (typeof fs[name] !== 'function') continue;
    seen[name] = (path, ...rest) => {
      // Our own notes and plain folders are not worth showing.
      if (typeof path === 'string' && !/[\\/]\.totalcollect[\\/](?!staging)/.test(path) && /\.\w{2,8}$/.test(path)) progress.file = baseName(path.replace(/\.partial$/, ''));
      return fs[name](path, ...rest);
    };
  }
  return seen;
}

function notesBlock(notes) {
  if (!notes.length) return null;
  const visible = showNotes ? notes : notes.slice(0, 3);
  return section('Good to know', notes.length > 3 && link(showNotes ? 'Show less' : 'Show all ' + notes.length, () => { showNotes = !showNotes; render(); }),
    h('group', ...visible.map((note) => h('item', h('note', shortPaths(note))))));
}
const fact = (value, label) => h('fact', h('value cut', value), h('small soft', label));
function doneView() {
  const { kind, data } = result;
  const again = button('Back to settings', () => { view = 'setup'; render(); });
  const files = [data.outputFolder && button('Show folder', () => openPath(nativePath(data.outputFolder), 'Open the TotalCollect package folder.')),
    data.reportPath && button('Report', () => openPath(data.reportPath, 'Open the TotalCollect report in your default browser.')),
    data.logPath && button('Log', () => openPath(data.logPath, 'Open the TotalCollect run log.'))].filter(Boolean);
  if (kind === 'complete') {
    return [h('stage', art('done', 'badge'), h('title', 'Your package is ready'), h('soft', 'Every link was checked. Your originals are untouched.'),
      h('facts', fact(String(data.files), 'files'), fact(size(data.bytes), 'in total'), fact(String(data.links), 'links checked')),
      h('buttons', ...files), h('buttons', again)), notesBlock(data.notes)];
  }
  if (kind === 'copied') {
    return [h('stage', art('hold', 'badge'), h('title', 'Files copied, not finished yet'), h('soft', 'Your project still has to be connected to the copies.'),
      h('buttons', button('Finish now', collect, 'primary')), h('buttons', ...files), h('buttons', again)), notesBlock(data.notes)];
  }
  return [h('stage', art('bad', 'badge'), h('title', kind === 'already' ? 'This is already a package' : 'The package isn’t complete'),
    h('soft', data.message), h('buttons', ...files), h('buttons', again)),
  data.failures.length > 0 && section(plural(data.failures.length, 'problem'), null, h('group', ...data.failures.slice(0, 30).map(({ path, error }) =>
    h('item', h('note', h('', baseName(path) || path), h('soft', shortPaths(error))))))), notesBlock(data.notes)];
}

let shownView;
function render() {
  const scroll = element('scroll');
  const top = shownView === view ? scroll.scrollTop : 0;
  const focused = document.activeElement?.getAttribute?.('aria-label');
  const root = element('view');
  root.textContent = '';
  for (const kept of loaded.values()) kept.used = 0;
  shownStep = undefined;
  for (const node of { setup: setupView, run: runView, done: doneView }[view]()) if (node) root.appendChild(node);
  shownView = view;
  scroll.scrollTop = top;
  if (focused) Array.from(root.querySelectorAll('[aria-label]')).find((node) => node.getAttribute('aria-label') === focused)?.focus?.();
  element('foot').className = view === 'setup' ? '' : 'hidden';
  if (view === 'run') paintProgress();
  if (view !== 'setup') return;
  const count = chosen().length;
  const empty = overview && overview.sequences.length > 0 && !count;
  const ask = !choice.inPlace && !choice.destination; // one orange button at a time: the folder comes first
  element('collect').className = 'button' + (ask ? '' : ' primary') + (empty ? ' blocked' : '');
  element('collect').textContent = empty ? 'Choose a sequence first' : wholeProject() ? 'Package the whole project' : 'Package ' + plural(count, 'sequence');
  element('analyse').className = 'button' + (empty ? ' blocked' : '');
  element('summary').textContent = [layouts[choice.structure].label, choice.inPlace ? 'Next to my project' : choice.destination ? baseName(choice.destination) : 'Asks where to save',
    stateOf('downgrade').on && 'plus ' + choice.targetVersion + ' copy'].filter(Boolean).join(' · ');
}
function message(text, bad = false) {
  element('message').textContent = text ?? '';
  element('message').className = 'small' + (text ? '' : ' hidden');
  element('message').style.color = bad ? '#ffb3ad' : '#a6e8c1';
}

// Work
let lastLog;
// Every run also leaves a full log in the plugin's data folder (and beside the collection).
async function logSink(name, text) {
  const folder = await storage.localFileSystem.getDataFolder();
  const logs = await folder.getEntry('logs').catch(() => folder.createFolder('logs'));
  const file = await logs.createFile(name, { overwrite: true });
  await file.write(text, { format: storage.formats.utf8 });
  return file.nativePath;
}
const env = { plugin: manifest.version, premiere: uxp.host?.version, uxp: uxp.versions?.uxp,
  os: os.platform() + ' ' + (typeof os.release === 'function' ? os.release() : '') };
const pipeline = createPipeline({ fs: watched(), platform: os.platform(), home: os.homedir(), aeScript, host, log: () => {}, progress: onProgress, env, logSink });

async function openPath(path, reason) {
  const error = await shell.openPath(path, reason).catch((problem) => problem.message);
  if (error) message(error, true);
}
async function openLink(url, reason) {
  try {
    const error = await shell.openExternal(url, reason);
    if (error) message(error, true);
  } catch (problem) {
    message(problem.message, true);
  }
}
let choosing = false;
async function chooseFolder() {
  if (busy || choosing) return false;
  choosing = true;
  try {
    const folder = await storage.localFileSystem.getFolder();
    if (folder) change(() => { choice.destination = folder.nativePath; });
    return Boolean(folder);
  } catch (error) {
    message(error.message, true);
  } finally {
    choosing = false;
  }
}

let projectPath;
function forgetPlace() {
  choice.destination = undefined;
  choice.inPlace = false;
}

let stamp;
let loading = false;
async function load(force = false) {
  if (busy || loading || view !== 'setup') return;
  loading = true;
  try {
    const next = await pipeline.savedStamp();
    if (!force && next === stamp) return;
    const [found, sizes] = await Promise.all([pipeline.overview(), host.sequenceDetails().catch(() => ({}))]);
    stamp = next;
    if (projectPath && projectPath !== found.path) forgetPlace();
    projectPath = found.path;
    overview = found;
    details = sizes;
    overviewError = undefined;
    if (force) message();
    render();
  } catch (error) {
    if (stamp === null && !force && overviewError === error.message) return;
    stamp = null;
    overview = undefined;
    overviewError = error.message;
    render();
  } finally {
    loading = false;
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  message();
  startedAt = Date.now();
  progress = { step: 0, share: 0, text: stepNames[0], file: overview ? baseName(overview.path) : '' };
  shownShare = 0;
  showNotes = false;
  view = 'run';
  render();
  timer = setInterval(() => {
    // Reading has no countable steps, so it eases towards the start of the copy.
    if (progress.step === 0) progress.share = 4 * (1 - Math.exp((startedAt - Date.now()) / 8000));
    shownShare += (progress.share - shownShare) * 0.25;
    paintProgress();
  }, 80);
  try {
    await action();
  } catch (error) {
    lastLog = error.logPath ?? lastLog;
    result = { kind: 'failed', data: { message: error.message, failures: [], notes: [], logPath: error.logPath } };
    view = 'done';
  } finally {
    clearInterval(timer);
    busy = false;
    render();
  }
}
const blocked = () => overview && overview.sequences.length > 0 && !chosen().length;
async function collect() {
  if (busy || choosing || blocked()) return;
  if (!choice.inPlace && !choice.destination && !await chooseFolder()) return;
  run(async () => {
    const done = await pipeline.package(undefined, options());
    lastLog = done.logPath ?? lastLog;
    const links = done.verification?.checked;
    const counts = done.counts ?? {};
    const failures = Array.isArray(done.failures) ? done.failures : [];
    const kind = { complete: 'complete', copied: 'copied', 'already-collected': 'already' }[done.status] ?? 'failed';
    result = { kind, data: { outputFolder: done.destination, reportPath: done.reportPath, logPath: done.logPath, bytes: done.bytes ?? 0,
      files: (counts.copied ?? 0) + (counts.inPlace ?? 0) + (counts.skipped ?? 0), links: links ? links.premiere + links.afterEffects : 0,
      failures, notes: kind === 'already' ? [] : helpfulNotes(done.warnings ?? []),
      message: kind === 'already' ? 'Open your original project to package it again.'
        : done.error ?? 'Fix the problems below, then package again. Finished files are not copied twice.' } };
    if (kind === 'complete') forgetPlace(); // an unfinished package keeps its folder, so it can be finished there
    view = 'done';
  });
}
function analyse() {
  if (blocked()) return;
  run(async () => {
    const { state } = await pipeline.analyse(undefined, options());
    lastLog = state.logPath ?? lastLog;
    const { copies, bytes } = state.plan.totals;
    view = 'setup';
    message(state.status === 'already-collected' ? 'This project is already a package. Open your original project.'
      : plural(copies, 'item') + ' · ' + size(bytes) + ' would be copied. Nothing was written.', state.status === 'already-collected');
  });
}

const presetFile = 'plugin-data:/presets.json';
async function readPresets() {
  try {
    return new Map(Object.entries(JSON.parse(await fs.readFile(presetFile, { encoding: 'utf-8' }))));
  } catch (error) {
    if (error.code !== 'ENOENT' && !/no such file/i.test(error.message)) throw error;
    return new Map();
  }
}
async function savePreset() {
  const name = presetText.trim();
  if (!name) return message('Type a name first.', true);
  try {
    presets = await readPresets();
    const { destination, ...saved } = choice;
    presets.set(name, saved);
    await fs.writeFile(presetFile + '.partial', JSON.stringify(Object.fromEntries(presets), null, 2), { encoding: 'utf-8' });
    await fs.rename(presetFile + '.partial', presetFile);
    presetText = '';
    message('Saved “' + name + '”.');
    render();
  } catch (error) {
    message('Could not save these settings: ' + error.message, true);
  }
}
async function checkRegistrations() {
  if (os.platform() !== 'win32') return;
  try {
    const file = os.homedir() + '/AppData/Roaming/Adobe/UXP/PluginsInfo/v1/premierepro.json';
    const raw = await fs.readFile(file, { encoding: 'utf-8' });
    if (oldRegistrations(JSON.parse(raw.replace(/^\uFEFF/, '')), manifest.id, manifest.version)) {
      element('registrationWarning').className = 'alert bad';
    }
  } catch { /* The check is advice only; packaging does not depend on it. */ }
}

try {
  const last = JSON.parse(store('lastOptions'));
  if (last) {
    apply({ ...last, inPlace: false });
  }
  for (const id of JSON.parse(store('skipped')) ?? []) skipped.add(id);
} catch { /* An unreadable preference should not prevent packaging. */ }
press(element('collect'), '', collect);
press(element('analyse'), '', analyse);
render();
checkRegistrations();
readPresets().then((found) => { presets = found; render(); }).catch(() => {});
load();
setInterval(load, 3000);
