'use strict';
// 端末の中で動く版（iPhone・iPad 用）を ..\site に書き出す。 node build-site.js
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'site');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
fs.mkdirSync(OUT, { recursive: true });

// Node 用の書き方（module.exports）のまま、ブラウザで読める形に包む。
const wrap = (src, name) => `(function(){var module={exports:{}};\n${src}\nwindow.${name}=module.exports;})();\n`;
// 名簿の写し（build-catalog.js が作る）があれば同梱する。無ければ名簿なしの版になる。
const CAT = path.join(__dirname, 'catalog');
const hasCatalog = ['pokemon.json', 'onepiece.json'].every((f) => fs.existsSync(path.join(CAT, f)));
if (hasCatalog) {
  fs.mkdirSync(path.join(OUT, 'catalog'), { recursive: true });
  for (const f of ['pokemon.json', 'onepiece.json', 'ja-pokemon.json', 'ja-onepiece.json']) if (fs.existsSync(path.join(CAT, f))) fs.copyFileSync(path.join(CAT, f), path.join(OUT, 'catalog', f));
}
const getJson = "function(u){return fetch(u,{cache:'no-cache'}).then(function(r){if(!r.ok)throw new Error('読めませんでした '+r.status);return r.json();});}";
const lib = `window.BUILD = "${stamp}";\n` + wrap(read('calc.js'), 'Calc') + wrap(read('ja.js'), 'Ja') + wrap(read('local-api.js'), 'LocalApi') +
  `window.LOCAL = window.LocalApi.createLocalApi({ calc: window.Calc, storage: window.localStorage, ja: window.Ja${hasCatalog ? `, loadCatalog: function(g){return (${getJson})('catalog/'+g+'.json');}, loadDict: function(g){return (${getJson})('catalog/ja-'+g+'.json');}` : ''} });\n` +
  "if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function(){});\n";

// アイコンは program\icons から写す（GitHub の上で作る時も同じ物が入るように）。
const ICONS = path.join(__dirname, 'icons');
if (fs.existsSync(ICONS)) for (const f of fs.readdirSync(ICONS)) fs.copyFileSync(path.join(ICONS, f), path.join(OUT, f));

const html = read('public/index.html')
  .replace('<link rel="stylesheet" href="style.css">', '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src \'self\'; img-src \'self\' data:; style-src \'self\'; script-src \'self\'">\n<meta name="referrer" content="no-referrer">\n<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-title" content="カード利益">\n<meta name="theme-color" content="#1f5fbf">\n<link rel="manifest" href="manifest.webmanifest">\n<link rel="apple-touch-icon" href="apple-touch-icon.png">\n<link rel="stylesheet" href="style.css">')
  .replace('<script src="main.js"></script>', '<script src="lib.js"></script>\n<script src="main.js"></script>');
if (!html.includes('lib.js') || !html.includes('manifest.webmanifest')) throw new Error('index.html の差し替えに失敗しました');

const files = ['./', 'index.html', 'style.css', 'lib.js', 'main.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const sw = `const CACHE = 'card-${stamp}';
const FILES = ${JSON.stringify(files)};
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
// 新しい版があれば先に取りに行き、つながらない時は手元の写しで開く。
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
`;

const manifest = { name: 'CARD PROFIT ANALYZER PRO', short_name: 'カード利益', start_url: './', scope: './', display: 'standalone', background_color: '#f4f5f7', theme_color: '#1f5fbf', lang: 'ja',
  icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] };

fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.writeFileSync(path.join(OUT, 'style.css'), read('public/style.css'));
fs.writeFileSync(path.join(OUT, 'main.js'), read('public/main.js'));
fs.writeFileSync(path.join(OUT, 'lib.js'), lib);
fs.writeFileSync(path.join(OUT, 'sw.js'), sw);
fs.writeFileSync(path.join(OUT, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2));
fs.writeFileSync(path.join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
fs.writeFileSync(path.join(OUT, '_headers'), "/*\n  X-Robots-Tag: noindex, nofollow\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  Content-Security-Policy: default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'\n/sw.js\n  Cache-Control: no-cache\n");
console.log(`site を書き出しました（版 ${stamp}・名簿の写し ${hasCatalog ? 'あり' : 'なし'}）: ${OUT}`);
