'use strict';
// 日本語名→英語名の辞書を作る。 node build-dict.js （名簿の写し catalog\*.json が先に要る）
// 出どころ（どれも無料・鍵なし）: Wikidata（登場人物など）／PokeAPI（ポケモンとどうぐの名前）／ja.js の手書き分。
// 名簿に1枚も当たらない言葉は辞書に入れない（探しても出ない言葉を「ある」と見せないため）。
const fs = require('node:fs');
const path = require('node:path');
const ja = require('./ja');

const OUT = path.join(__dirname, 'catalog');
const UA = process.env.TCGCSV_USER_AGENT || 'CardProfitAnalyzer/1.0';
const cnorm = (s) => String(s || '').toLowerCase().replace(/[\s\-_:.]/g, '');

async function get(url, accept) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': `${UA} (name dictionary builder)`, Accept: accept || '*/*' }, signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`${res.status}`);
      return await res.text();
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 4000 * i));
    }
  }
}

async function wikidata(works, excludeSpecies) {
  const q = `SELECT DISTINCT ?c ?ja ?en WHERE { VALUES ?w { ${works.map((w) => 'wd:' + w).join(' ')} } ?c wdt:P1441|wdt:P1080 ?w . ?c rdfs:label ?ja FILTER(LANG(?ja)="ja") . ?c rdfs:label ?en FILTER(LANG(?en)="en") ${excludeSpecies ? '. FILTER NOT EXISTS { ?c wdt:P31/wdt:P279* wd:Q3966183 }' : ''} }`;
  const json = JSON.parse(await get('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), 'application/sparql-results+json'));
  return json.results.bindings.map((b) => [b.ja.value, b.en.value]);
}

async function pokeapi(file) {
  const csv = await get(`https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/${file}`);
  const jaN = {}, enN = {};
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const m = /^(\d+),(\d+),("(?:[^"]|"")*"|[^,]*)/.exec(line);
    if (!m) continue;
    const name = m[3].replace(/^"|"$/g, '').replace(/""/g, '"');
    if (m[2] === '1') jaN[m[1]] = name;
    if (m[2] === '9') enN[m[1]] = name;
  }
  return Object.keys(jaN).filter((id) => enN[id]).map((id) => [jaN[id], enN[id]]);
}

// 「ロロノア・ゾロ = Roronoa Zoro」のように数が合う時は、部分どうしも辞書に入れる（ゾロ→Zoro）。
function parts(pairs) {
  const out = [];
  for (const [j, e] of pairs) {
    const js = j.split(/[・･=＝\s]+/).filter(Boolean);
    const es = e.split(/[\s.]+/).filter(Boolean);
    if (js.length < 2 || js.length !== es.length) continue;
    js.forEach((p, i) => { if (p.length >= 2 && es[i].length >= 2) out.push([p, es[i]]); });
  }
  return out;
}

function build(game, sources, hand, always) {
  const file = path.join(OUT, `${game}.json`);
  const cat = JSON.parse(fs.readFileSync(file, 'utf8'));
  const hay = '|' + cat.rows.map((r) => cnorm(r[2])).join('|') + '|';
  const inCatalog = (en) => { const n = cnorm(en); return n.length >= 2 && hay.includes(n); };
  const dict = {};
  const stat = { candidates: 0, kept: 0, dropped: 0 };
  const add = (j, e, force) => {
    const key = String(j || '').normalize('NFKC').trim();
    const val = String(e || '').trim();
    if (key.length < 2 || !val || !/[^\x00-\x7F]/.test(key) || /[^\x00-\x7F]/.test(val.replace(/[éÉ’'♀♂]/g, ''))) return;
    stat.candidates++;
    if (!force && !inCatalog(val)) { stat.dropped++; return; }
    if (!(key in dict)) { dict[key] = val.replace(/’/g, "'"); stat.kept++; }
  };
  for (const [j, e] of Object.entries(hand)) add(j, e, false);       // 手書き分が先（同じ言葉は手書きを優先）
  for (const [j, e] of always) add(j, e, true);                        // ポケモンの名前は名簿に無くても入れる
  for (const list of sources) { for (const [j, e] of list) add(j, e, false); }
  // 土台（前に作れた辞書）。外のデータが取れなかった日でも、これより小さくならない。
  try { for (const [j, e] of Object.entries(JSON.parse(fs.readFileSync(path.join(__dirname, 'dict-base', `ja-${game}.json`), 'utf8')))) add(j, e, false); } catch { /* 土台が無ければ無しで作る */ }
  for (const list of sources) { for (const [j, e] of parts(list)) add(j, e, false); }
  fs.writeFileSync(path.join(OUT, `ja-${game}.json`), JSON.stringify(dict));
  return stat;
}

async function buildDicts() {
  const safe = async (label, fn) => { try { const r = await fn(); console.log(`  ${label}: ${r.length} 組`); return r; } catch (e) { console.log(`  ${label}: 取れませんでした（${e.message}）。この分は抜きで作ります。`); return []; } };
  const species = await safe('PokeAPI ポケモンの名前', () => pokeapi('pokemon_species_names.csv'));
  const items = await safe('PokeAPI どうぐの名前', () => pokeapi('item_names.csv'));
  const pkChars = await safe('Wikidata ポケモンの登場人物など', () => wikidata(['Q864', 'Q17562848'], true));
  await new Promise((r) => setTimeout(r, 2000));
  const opChars = await safe('Wikidata ワンピースの登場人物など', () => wikidata(['Q673', 'Q16682047', 'Q710324'], false));
  const pk = build('pokemon', [pkChars, items], ja.POKEMON_EXTRA, species);
  const op = build('onepiece', [opChars], ja.ONEPIECE, []);
  console.log(`日本語名の辞書: ポケモン ${pk.kept} 語（名簿に当たらず落とした ${pk.dropped}）／ワンピース ${op.kept} 語（落とした ${op.dropped}）`);
  return { pokemon: pk, onepiece: op };
}

module.exports = { buildDicts };
if (require.main === module) buildDicts().catch((e) => { console.error('失敗:', e.message); process.exit(1); });
