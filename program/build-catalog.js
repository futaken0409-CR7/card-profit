'use strict';
// カード名簿と海外相場の「写し」を作る（端末版に同梱する分）。 node build-catalog.js
// TCGCSV から全セットを1回ずつ取る（約1,100回・間を150msあける・1日1万回の決まりの内）。お金はかからない。
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, 'catalog');
const UA = process.env.TCGCSV_USER_AGENT || 'CardProfitAnalyzer/1.0';
const BASE = 'https://tcgcsv.com';
const CATEGORY = { pokemon: 85, onepiece: 68 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let count = 0;

async function get(url, asText = false) {
  for (let i = 1; ; i++) {
    await sleep(150);
    count++;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${res.status}`);
      return asText ? await res.text() : await res.json();
    } catch (e) {
      if (i >= 3) throw new Error(`${url} が取れませんでした（${e.message}）`);
      await sleep(2000 * i);
    }
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const dataUpdated = new Date((await get(`${BASE}/last-updated.txt`, true)).trim()).toISOString();
  let fx = null;
  try { const j = await get('https://api.frankfurter.dev/v1/latest?base=USD&symbols=JPY'); fx = { rate: Number(j.rates.JPY), date: j.date }; } catch (e) { console.log('為替は取れませんでした（円はデータなしで出します）:', e.message); }

  for (const [game, cat] of Object.entries(CATEGORY)) {
    const groups = (await get(`${BASE}/tcgplayer/${cat}/groups`)).results;
    const gmap = {}, rows = [];
    let failed = 0;
    for (const [n, g] of groups.entries()) {
      try {
        const products = (await get(`${BASE}/tcgplayer/${cat}/${g.groupId}/products`)).results || [];
        const prices = (await get(`${BASE}/tcgplayer/${cat}/${g.groupId}/prices`)).results || [];
        const byProduct = new Map();
        for (const r of prices) { if (!byProduct.has(r.productId)) byProduct.set(r.productId, []); byProduct.get(r.productId).push(r); }
        let used = 0;
        for (const p of products) {
          const ext = (k) => ((p.extendedData || []).find((e) => e.name === k) || {}).value || '';
          const number = String(ext('Number'));
          if (!number) continue; // 箱やパックは入れない
          const list = byProduct.get(p.productId) || [{ subTypeName: '', marketPrice: null }];
          for (const r of list) rows.push([g.groupId, p.productId, String(p.name || ''), number, String(ext('Rarity')), String(r.subTypeName || ''), r.marketPrice ?? null]);
          used++;
        }
        if (used) gmap[g.groupId] = [String(g.name || ''), String(g.abbreviation || ''), g.publishedOn ? String(g.publishedOn).slice(0, 10) : ''];
      } catch (e) { failed++; console.log('  とばしました:', e.message); }
      if ((n + 1) % 50 === 0) console.log(`${game}: ${n + 1}/${groups.length} セット・${rows.length} 行`);
    }
    // 取れた量が少なすぎる時は書き出さずに止める（空の名簿で上書きしないため）。
    if (rows.length < 1000 || failed > groups.length / 10) throw new Error(`${game} の名簿が少なすぎます（${rows.length} 行・失敗 ${failed} セット）。前の写しを残します。`);
    const out = { v: 1, game, built_at: new Date().toISOString(), data_updated: dataUpdated, fx, source: 'TCGCSV（TCGplayer 市場価格・米国）', groups: gmap, failed_groups: failed, rows };
    fs.writeFileSync(path.join(OUT, `${game}.json`), JSON.stringify(out));
    console.log(`${game}: ${Object.keys(gmap).length} セット・${rows.length} 行・失敗 ${failed}`);
  }

  // ポケモンの日本語名→英語名（PokeAPI の公開データ・無料・鍵なし）
  try {
    const csv = await get('https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species_names.csv', true);
    const ja = {}, en = {};
    for (const line of csv.split(/\r?\n/).slice(1)) {
      const m = /^(\d+),(\d+),([^,]*),/.exec(line + ',');
      if (!m) continue;
      if (m[2] === '1') ja[m[1]] = m[3];
      if (m[2] === '9') en[m[1]] = m[3];
    }
    const dict = {};
    for (const id of Object.keys(ja)) if (en[id]) dict[ja[id]] = en[id];
    fs.writeFileSync(path.join(OUT, 'ja-pokemon.json'), JSON.stringify(dict));
    console.log(`日本語名の辞書: ポケモン ${Object.keys(dict).length} 件`);
  } catch (e) { console.log('日本語名の辞書は作れませんでした:', e.message); }
  console.log(`終わり。取りに行った回数 ${count}`);
})().catch((e) => { console.error('失敗:', e.message); process.exit(1); });
