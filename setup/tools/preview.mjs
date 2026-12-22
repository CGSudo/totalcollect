// Writes build/preview.html: the Setup page with a pretend host, to look at every state in a browser without installing.
//   node setup/tools/preview.mjs, then open the file and run preview.use('new' | 'update' | 'same' | 'open' | 'missing' | 'remove' | 'fail' | 'late') in the console
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const setup = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, setup), 'utf8');
const version = read('Cargo.toml').match(/^version = "(.+?)"/m)[1];
const host = `<script>
{
  let kind = 'new', state;
  const listeners = [], sent = [];
  const make = () => ({ type: 'state', version: '${version}', installed: { update: ['0.6.0'], same: ['${version}'], remove: ['${version}'] }[kind] ?? [],
    remove: kind === 'remove', creativeCloud: kind !== 'missing', open: kind === 'open' ? ['Premiere Pro', 'After Effects'] : [] });
  state = make();
  const tell = (data) => listeners.forEach((listen) => listen({ data: structuredClone(data) }));
  const work = (removed) => {
    const times = [60, 120, 180, 1800, 2000];
    ["TotalCollect.exe", "UPI.db", "TotalCollect-${version}.ccx", "index.html", "panel.js", "logo.png"].forEach((name, i) => setTimeout(() => tell({ type: "file", name }), [60, 120, 180, 1500, 1500, 1500][i]));
    times.forEach((ms, i) => (kind !== 'fail' || i < 3) && (kind !== 'late' || i < 2 || preview.again) && setTimeout(() => tell({ type: 'step', done: i + 1 }), ms));
    if (kind === 'late' && !preview.again) setTimeout(() => { preview.again = true; state.open = ['Premiere Pro']; tell({ type: 'wait', open: state.open }); }, 900);
    else if (kind === 'fail') setTimeout(() => tell({ type: 'fail', code: 6, what: "Adobe's own installer stopped with code 9.", fix: 'Check that Premiere Pro is 25.6 or newer, restart the Creative Cloud app, then try again.' }), 1500);
    else setTimeout(() => tell({ type: 'done', removed }), 2010);
  };
  window.preview = { sent, tell, use(next) { kind = next; preview.again = false; tell(state = make()); }, setOpen(...open) { state.open = open; tell(state); } };
  window.chrome ??= {};
  Object.defineProperty(window.chrome, 'webview', { value: { addEventListener: (_, listen) => listeners.push(listen), postMessage(message) {
    sent.push(message);
    if (message === 'ready') setTimeout(() => tell(state));
    if (message === 'install' || message === 'remove') work(message === 'remove');
  } } });
}
</script>`;
mkdirSync(new URL('build/', setup), { recursive: true });
writeFileSync(new URL('build/preview.html', setup), read('ui/setup.html').replace('<!--LOGO-->', () => read('../brand/logo/svg/1-cradle-animate.svg'))
  .replace('<script>\n"use strict"', () => host + '\n<script>\n"use strict"'));
