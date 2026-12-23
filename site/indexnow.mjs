// Tells Bing, Yandex and other IndexNow engines about the pages in sitemap.xml. Sends only with --send.
// Usage, after the site is live: node site/indexnow.mjs --send
import { readFileSync } from 'node:fs';

const key = '9757e9df9db40e63b1456e7c932083c7';
const site = 'https://cgsudo.github.io/totalcollect/';
const urlList = [...readFileSync(new URL('sitemap.xml', import.meta.url), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
const body = { host: 'cgsudo.github.io', key, keyLocation: site + key + '.txt', urlList };

if (!process.argv.includes('--send')) {
  console.log('Dry run, nothing sent. Add --send to submit:\n' + JSON.stringify(body, null, 2));
} else {
  const live = await fetch(body.keyLocation);
  if (!live.ok || (await live.text()).trim() !== key) throw new Error('Key file is not live yet: ' + body.keyLocation);
  const reply = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  console.log(reply.status, reply.ok ? 'accepted ' + urlList.length + ' pages' : await reply.text());
  if (!reply.ok) process.exitCode = 1;
}
