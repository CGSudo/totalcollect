// Replay reference unit tests while capturing their inputs and complete outputs.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const target = new URL('../target/unit-goldens/', import.meta.url);
await mkdir(target, { recursive: true });
const recorder = new URL('record.mjs', target);
await writeFile(recorder, [
  ...['planner', 'prproj', 'aep', 'fonts', 'pointer'].map(name =>
    'import * as ' + name + ' from ' + JSON.stringify(new URL('src/core/' + name + '.js', root).href) + ';'),
  'export { leftOutLinks } from ' + JSON.stringify(new URL('src/core/relink.js', root).href) + ';',
  'export { resolveFonts } from ' + JSON.stringify(new URL('tools/inventory.mjs', root).href) + ';',
  String.raw`
export const cases = [];
function capture(module, method, args, callback = null) {
  const normalized = args.map((arg, index) => arg instanceof Uint8Array ? Buffer.from(arg).toString('hex') : callback && index === args.length - 1 ? arg : arg === undefined ? null : JSON.parse(JSON.stringify(arg)));
  try {
    const value = module[method](...(callback ? callback(args) : args));
    const output = method === 'rewriteAep'
      ? {bytes: Buffer.from(value.bytes).toString('hex'), linked: [...value.linked], warnings: value.warnings}
      : method === 'rewritePrproj' ? {...value, linked: [...value.linked]} : value;
    cases.push({method, args: normalized, output});
    return value;
  } catch (error) {
    cases.push({method, args: normalized, error: error.message});
    throw error;
  }
}
export const planCollect = (...args) => capture(planner, 'planCollect', args);
export const pointerHtml = (...args) => capture(pointer, 'pointerHtml', args);
export const parsePrproj = (...args) => capture(prproj, 'parsePrproj', args);
export const cleanPrproj = (...args) => capture(prproj, 'cleanPrproj', args);
export const mediaPathKey = (...args) => capture(prproj, 'mediaPathKey', args);
export const parseAep = (...args) => capture(aep, 'parseAep', args);
export const ascendCounts = (...args) => capture(aep, 'ascendCounts', args);
export const fontNames = (...args) => capture(fonts, 'fontNames', args);
export const familyRoot = fonts.familyRoot;
export const rewritePrproj = (xml, options) => {
  // The Rust replay has no way to pass a sequence choice. tools/sequence.test.mjs checks that on both engines.
  if (options.chosenSequences) return prproj.rewritePrproj(xml, options);
  const paths = Object.create(null);
  return capture(prproj, 'rewritePrproj', [xml, {...options, resolvePath: undefined}, paths], () => [
    xml, {...options, resolvePath: path => paths[path] = options.resolvePath(path)}
  ]);
};
export const rewriteAep = (bytes, resolvePath, target) => {
  const paths = Object.create(null);
  return capture(aep, 'rewriteAep', [bytes, target, paths], () => [
    bytes, (path, entry) => paths[path] = resolvePath(path, entry), target
  ]);
};
`,
].join('\n'));

const { cases } = await import(recorder);
for (const name of ['planner', 'inventory', 'rebin']) {
  const input = await readFile(new URL('tools/' + name + '.test.mjs', root), 'utf8');
  const source = input
    .replace(/from '\.\.\/src\/core\/(?:prproj|aep|fonts|pointer|planner|relink)\.js'/g, "from './record.mjs'")
    .replace("from './inventory.mjs'", "from './record.mjs'")
    .replace("import { test } from 'node:test';", String.raw`
function test(name, options, run) {
  if (options.skip || /local fx\.aep|font resolver/.test(name)) return;
  queueMicrotask(run ?? options); // after the module body, like node:test
}
`);
  const file = new URL(name + '.mjs', target);
  await writeFile(file, source);
  await import(file);
}
await writeFile(new URL('golden/unit-cases.json', import.meta.url), JSON.stringify(cases) + '\n');
console.log('Captured ' + cases.length + ' reference unit calls.');

