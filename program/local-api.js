'use strict';
// 端末の中だけで動く版の「保存と受け口」。サーバー版 app.js と同じ入口・同じ返事の形にしてある。
// 保存先は端末のブラウザの中（localStorage）。外へは何も送らない。
const DEFAULTS = {
  principal: 400000, goal: 1000000, targetRoi: 0.15, maxPerCardPct: 0.2, reservePct: 0.2, bufferPct: 0.1,
  turnDays: 14, soldWindowDays: 30, freshDays: 7,
  channels: {
    mercari: { label: 'メルカリ', feeRate: 0.1, shipping: 210 },
    yahoo: { label: 'Yahoo!オークション', feeRate: 0.1, shipping: 210 },
    shop: { label: 'カードショップ', feeRate: 0, shipping: 0 },
  },
};
const GAMES = ['pokemon', 'onepiece'];
const GRADES = ['raw', 'psa10'];
const MANUAL_KINDS = ['listing', 'sold', 'buyback'];
const CHANNELS = ['mercari', 'yahoo', 'shop'];
const KEY = 'card-profit-v1';

const CATALOG_SOURCE = 'TCGCSV の写し（このページに同梱・米国 TCGplayer 市場価格）';

// loadCatalog(game) = 同梱した名簿の写しを読む関数。loadDict() = ポケモンの日本語名の辞書。無ければ名簿なしで動く。
function createLocalApi({ calc, storage, today = () => calc.localDate(), loadCatalog = null, loadDict = null, ja = null }) {
  const cache = {};
  const cnorm = (s) => String(s || '').toLowerCase().replace(/[\s\-_:.]/g, '');
  async function catalog(game) {
    if (!loadCatalog) fail(404, 'この版には名簿が入っていません。');
    if (!GAMES.includes(game)) fail(400, 'ゲームの指定が違います。');
    if (cache[game]) return cache[game];
    let c;
    try { c = await loadCatalog(game); } catch (e) { fail(502, `名簿の写しが読めませんでした（${e.message}）。`); }
    if (!c || c.v !== 1 || !Array.isArray(c.rows) || !c.groups) fail(502, '名簿の写しの形が違います。');
    c.hay = null;
    cache[game] = c;
    return c;
  }
  async function dictFor(game) {
    if (!ja) return {};
    const hand = game === 'onepiece' ? ja.ONEPIECE : ja.POKEMON_EXTRA;
    cache.dict = cache.dict || {};
    if (cache.dict[game]) return cache.dict[game];
    let file = {};
    try { file = (loadDict && (await loadDict(game))) || {}; } catch { return hand; } // 辞書が読めなくても、手書き分・英語・型番では探せる
    cache.dict[game] = { ...file, ...hand };
    return cache.dict[game];
  }
  const dayOf = (c) => String(c.data_updated || '').slice(0, 10);
  function overseasRecord(d, card, c) {
    const rows = c.rows.filter((r) => r[1] === card.tcg_product_id);
    const row = rows.find((r) => r[5] === card.tcg_sub_type) || rows[0];
    if (!row || row[6] == null) return 'nodata';
    if (d.prices.some((p) => p.card_id === card.id && p.kind === 'overseas' && p.observed_at === dayOf(c))) return 'unchanged';
    d.prices.push({ id: nextId(d), card_id: card.id, kind: 'overseas', price_jpy: c.fx ? Math.round(row[6] * c.fx.rate) : null, price_orig: row[6], currency: 'USD', fx_rate: c.fx ? c.fx.rate : null,
      source: CATALOG_SOURCE, source_url: '', observed_at: dayOf(c), fetched_at: new Date().toISOString(), origin: 'api', is_sample: 0, note: row[5] || '' });
    return 'updated';
  }
  function fail(status, message, data) {
    const e = new Error(message);
    e.status = status; e.data = { error: message, ...(data || {}) };
    throw e;
  }
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && calc.daysBetween(s, s) === 0;
  function money(v, label, { allowZero = false, optional = false } = {}) {
    if (v === '' || v == null) { if (optional) return null; fail(400, `${label}が入っていません。`); }
    const n = Number(v);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || (!allowZero && n === 0) || n > 100000000) fail(400, `${label}は円の整数で入れてください。`);
    return n;
  }
  const text = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
  const blank = () => ({ v: 1, seq: 0, settings: {}, cards: [], prices: [], trades: [], adjustments: [] });

  function load() {
    let raw = null;
    try { raw = storage.getItem(KEY); } catch { fail(500, 'この端末の保存場所が読めません（プライベートブラウズでは使えません）。'); }
    if (!raw) return blank();
    let d;
    try { d = JSON.parse(raw); } catch { fail(500, '保存した中身が壊れていて読めません。控えから戻してください。'); }
    if (!d || d.v !== 1) fail(500, '保存した中身の形が違います。控えから戻してください。');
    for (const k of ['cards', 'prices', 'trades', 'adjustments']) if (!Array.isArray(d[k])) d[k] = [];
    return d;
  }
  function save(d) {
    try { storage.setItem(KEY, JSON.stringify(d)); } catch { fail(500, 'この端末に保存できませんでした（空きが足りないか、保存が止められています）。'); }
  }
  function settingsOf(d) {
    const saved = d.settings || {};
    const s = { ...DEFAULTS, ...saved, channels: {} };
    if (saved.reservePct != null && saved.bufferPct == null) s.bufferPct = 0;
    for (const k of CHANNELS) s.channels[k] = { ...DEFAULTS.channels[k], ...((saved.channels || {})[k] || {}) };
    return s;
  }
  const nextId = (d) => { d.seq = (d.seq || 0) + 1; return d.seq; };
  const byDateDesc = (f) => (a, b) => (a[f] < b[f] ? 1 : a[f] > b[f] ? -1 : b.id - a.id);

  function state(d = load()) {
    const settings = settingsOf(d);
    const day = today();
    const trades = d.trades.slice().sort(byDateDesc('buy_date'));
    const cards = d.cards.slice().sort((a, b) => b.id - a.id);
    const prices = d.prices.slice().sort(byDateDesc('observed_at'));
    const adjustments = d.adjustments.slice().sort(byDateDesc('date'));
    const capital = calc.capitalSummary(settings, trades);
    const count = (kind) => {
      const rows = d.prices.filter((p) => p.kind === kind && !p.is_sample);
      return { n: rows.length, at: rows.reduce((m, p) => (m && m > p.fetched_at ? m : p.fetched_at), null) };
    };
    return {
      today: day, settings, capital, local: true, hasCatalog: !!loadCatalog,
      stats: calc.tradeStats(trades, day, settings.turnDays),
      ranking: cards.map((c) => ({ card: c, ev: calc.evaluate(c, prices, settings, capital, day) })),
      holdings: trades.filter((t) => !t.sell_date).map((t) => ({ ...t, cost: calc.tradeCost(t), ...calc.holdingInfo(t, day, settings.turnDays), adjustments: adjustments.filter((a) => a.trade_id === t.id) })),
      sold: trades.filter((t) => t.sell_date).map((t) => ({ ...t, cost: calc.tradeCost(t), profit: calc.tradeProfit(t), roi: calc.tradeCost(t) > 0 ? calc.tradeProfit(t) / calc.tradeCost(t) : null, days: calc.daysBetween(t.buy_date, t.sell_date), adjustments: adjustments.filter((a) => a.trade_id === t.id) })).sort(byDateDesc('sell_date')),
      prices,
      update: { refresh: d.refresh || null, verify: d.verify || null, fx: d.fx || null,
        catalog: { linkedCards: d.cards.filter((c) => c.tcg_product_id && !c.is_sample).length, overseasPrices: d.prices.filter((p) => p.kind === 'overseas').length },
        counts: { listing: count('listing'), sold: count('sold'), buyback: count('buyback'), overseas: count('overseas') }, sampleCards: d.cards.filter((c) => c.is_sample).length },
    };
  }

  function openTrade(d, id) {
    const t = d.trades.find((x) => x.id === id);
    if (!t) fail(404, 'その取引は見つかりません。');
    if (t.sell_date) fail(400, 'もう売却済みです。');
    return t;
  }
  function dropCard(d, id) {
    d.cards = d.cards.filter((c) => c.id !== id);
    d.prices = d.prices.filter((p) => p.card_id !== id);
  }

  const routes = {
    'GET /api/state': () => state(),

    'POST /api/settings': (b) => {
      const d = load(), cur = settingsOf(d);
      const pct = (v, label, max = 1) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > max) fail(400, `${label}の値が範囲の外です。`); return n; };
      const next = {
        principal: money(b.principal ?? cur.principal, '元金'),
        goal: money(b.goal ?? cur.goal, '利益の目標'),
        targetRoi: pct(b.targetRoi ?? cur.targetRoi, '目標の利益率', 5),
        maxPerCardPct: pct(b.maxPerCardPct ?? cur.maxPerCardPct, '1枚の上限'),
        reservePct: pct(b.reservePct ?? cur.reservePct, '準備金'),
        bufferPct: pct(b.bufferPct ?? cur.bufferPct, '予備資金'),
        turnDays: Math.min(365, Math.max(1, money(b.turnDays ?? cur.turnDays, '回転の日数'))),
        soldWindowDays: Math.min(365, Math.max(1, money(b.soldWindowDays ?? cur.soldWindowDays, '実売を見る日数'))),
        freshDays: Math.min(90, Math.max(1, money(b.freshDays ?? cur.freshDays, '新しいと見る日数'))),
        channels: {},
      };
      for (const k of CHANNELS) {
        const src = (b.channels || {})[k] || cur.channels[k];
        next.channels[k] = { label: DEFAULTS.channels[k].label, feeRate: pct(src.feeRate, `${DEFAULTS.channels[k].label}の手数料`, 0.9), shipping: money(src.shipping, `${DEFAULTS.channels[k].label}の送料`, { allowZero: true }) };
      }
      d.settings = next; save(d);
      return state(d);
    },

    'POST /api/calc': (b) => {
      const settings = settingsOf(load());
      const ch = settings.channels[b.channel] || settings.channels.mercari;
      const feeRate = b.feeRate != null && b.feeRate !== '' ? Number(b.feeRate) : ch.feeRate;
      const shipping = b.shipping != null && b.shipping !== '' ? money(b.shipping, '送料', { allowZero: true }) : ch.shipping;
      const other = money(b.other, 'その他経費', { allowZero: true, optional: true }) || 0;
      const buy = money(b.buy, '仕入れ価格');
      const sell = money(b.sell, '売却予想価格');
      const targetRoi = b.targetRoi != null && b.targetRoi !== '' ? Number(b.targetRoi) : settings.targetRoi;
      if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate > 0.9) fail(400, '手数料の率が範囲の外です。');
      if (!Number.isFinite(targetRoi) || targetRoi < 0) fail(400, '目標の利益率が範囲の外です。');
      return { ...calc.calcProfit({ buy, sell, feeRate, shipping, other }), feeRate, targetRoi,
        breakeven: calc.breakevenSell({ buy, feeRate, shipping, other }),
        maxBuy: calc.maxBuyFor({ sell, feeRate, shipping, other, targetRoi }) };
    },

    'POST /api/cards': async (b) => {
      const d = load();
      if (!GAMES.includes(b.game)) fail(400, 'ゲームを選んでください。');
      if (!GRADES.includes(b.grade)) fail(400, '素体か PSA10 かを選んでください。');
      const name = text(b.name);
      if (!name) fail(400, 'カード名が入っていません。');
      const card = { id: nextId(d), game: b.game, name, number: text(b.number, 40), grade: b.grade, plan_buy: money(b.plan_buy, '仕入れ予定価格', { optional: true }),
        tcg_product_id: b.tcg_product_id ? Number(b.tcg_product_id) : null, tcg_sub_type: b.tcg_sub_type ? text(b.tcg_sub_type, 40) : null, note: text(b.note, 500), is_sample: 0, created_at: new Date().toISOString() };
      d.cards.push(card);
      // 名簿から足した素体は、写しにある海外相場をその場で記録する（自動取得の印が付く）。
      if (card.tcg_product_id && card.grade === 'raw' && loadCatalog) {
        try { const c = await catalog(card.game); overseasRecord(d, card, c); if (c.fx) d.fx = { ...c.fx, source: '名簿の写しを作った時の為替' }; } catch { /* 読めない時は価格なしで足す */ }
      }
      save(d);
      return { id: card.id, ...state(d) };
    },

    'GET /api/catalog/groups': async (_b, _id, params) => {
      const c = await catalog(params.get('game'));
      const groups = Object.entries(c.groups).map(([id, g]) => ({ group_id: Number(id), name: g[0], abbreviation: g[1], published_on: g[2] }))
        .sort((a, b) => (a.published_on < b.published_on ? 1 : a.published_on > b.published_on ? -1 : 0));
      return { groups };
    },

    'GET /api/catalog/search': async (_b, _id, params) => {
      const game = params.get('game');
      const c = await catalog(game);
      const groupId = Number(params.get('group') || 0);
      const tr = ja ? ja.translate(params.get('q') || '', await dictFor(game)) : { q: params.get('q') || '', unknown: [], changed: [] };
      // 辞書に無い日本語は、ほかに探せる言葉があれば外して探す（外した事は画面に出す）。
      let words = tr.q.split(/\s+/).filter(Boolean);
      const known = words.filter((w) => !tr.unknown.includes(w));
      const dropped = known.length || groupId ? tr.unknown : [];
      if (dropped.length) words = known;
      const tokens = words.map(cnorm).filter(Boolean);
      const base = { dataUpdated: c.data_updated, fx: c.fx || null, translated: tr.changed, unknown: tr.unknown, dropped, snapshot: true };
      if (!tokens.length && !groupId) return { ...base, items: [], total: 0, note: 'セットを選ぶか、型番・カード名を入れてください。' };
      if (!c.hay) c.hay = c.rows.map((r) => cnorm(`${r[2]} ${r[3]} ${(c.groups[r[0]] || [])[1] || ''}`));
      const hits = [];
      let total = 0;
      for (let i = 0; i < c.rows.length; i++) {
        const r = c.rows[i];
        if (groupId && r[0] !== groupId) continue;
        if (!tokens.every((t) => c.hay[i].includes(t))) continue;
        total++;
        // 言葉が丸ごと合うカードを先に出す（「Uta」で「Haruta」が先に来ないように）。
        const nameWords = r[2].toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        const score = tokens.filter((t) => nameWords.includes(t) || cnorm(r[3]) === t).length;
        hits.push({ score, product_id: r[1], group_id: r[0], name: r[2], number: r[3], rarity: r[4], image_url: '', url: '', group_name: (c.groups[r[0]] || [''])[0], sub_type: r[5], market: r[6], market_jpy: r[6] != null && c.fx ? Math.round(r[6] * c.fx.rate) : null });
      }
      hits.sort((a, b) => b.score - a.score);
      hits.length = Math.min(hits.length, 120);
      return { ...base, items: hits, total, note: total > hits.length ? `${total}件のうち初めの ${hits.length}件です。言葉を足して絞ってください。` : '' };
    },

    'POST /api/refresh': async () => {
      const d = load();
      const result = { ok: true, updated: 0, unchanged: 0, nodata: 0, errors: [], fx: null, dataUpdated: null };
      for (const game of GAMES) {
        const cards = d.cards.filter((x) => x.game === game && x.tcg_product_id && x.grade === 'raw' && !x.is_sample);
        if (!cards.length) continue;
        let c;
        try { c = await catalog(game); } catch (e) { result.errors.push(e.message); continue; }
        result.dataUpdated = c.data_updated; result.fx = c.fx || null;
        if (c.fx) d.fx = { ...c.fx, source: '名簿の写しを作った時の為替' };
        for (const card of cards) result[overseasRecord(d, card, c)]++;
      }
      result.ok = result.errors.length === 0;
      d.refresh = { at: new Date().toISOString(), ...result };
      save(d);
      return { result: d.refresh, ...state(d) };
    },

    // 同梱した写しが読めるかを確かめる。外の取得元には取りに行かない（＝リアルタイムではない）。
    'POST /api/verify': async () => {
      const d = load();
      const steps = [];
      for (const game of GAMES) {
        const t0 = Date.now();
        const url = `catalog/${game}.json`;
        try {
          delete cache[game];
          const c = await catalog(game);
          const priced = c.rows.filter((r) => r[6] != null).length;
          const first = c.rows.find((r) => r[6] != null);
          steps.push({ name: `${game === 'pokemon' ? 'ポケモン（日本版）' : 'ワンピース（英語版）'} の名簿の写し`, url, ok: true, ms: Date.now() - t0, count: c.rows.length,
            summary: c.rows.length ? `${Object.keys(c.groups).length} セット・${c.rows.length} 行（価格つき ${priced}）・${dayOf(c)} 時点` : '対象カードなし（写しが空です）',
            response: first ? JSON.stringify({ name: first[2], number: first[3], sub_type: first[5], market: first[6] }).slice(0, 300) : '' });
          if (c.fx) d.fx = { ...c.fx, source: '名簿の写しを作った時の為替' };
        } catch (e) { steps.push({ name: `${game} の名簿の写し`, url, ok: false, ms: Date.now() - t0, summary: e.message, response: '' }); }
      }
      for (const game of GAMES) {
        const t0 = Date.now();
        const url = `catalog/ja-${game}.json`;
        const hand = Object.keys(game === 'onepiece' ? ja.ONEPIECE : ja.POKEMON_EXTRA).length;
        try {
          if (cache.dict) delete cache.dict[game];
          const file = (ja && loadDict && (await loadDict(game))) || {};
          const n = Object.keys(file).length;
          steps.push({ name: `${game === 'pokemon' ? 'ポケモン' : 'ワンピース'} の日本語名の辞書`, url, ok: true, ms: Date.now() - t0, count: n, summary: `${n} 語`, response: '' });
        } catch (e) { steps.push({ name: `${game === 'pokemon' ? 'ポケモン' : 'ワンピース'} の日本語名の辞書`, url, ok: false, ms: Date.now() - t0, summary: `読めませんでした（${e.message}）。手で入れた ${hand} 語だけで探します。`, response: '' }); }
      }
      d.verify = { checked_at: new Date().toISOString(), ok: steps.every((s) => s.ok), source: CATALOG_SOURCE, snapshot: true, steps };
      save(d);
      return { result: d.verify, ...state(d) };
    },

    'POST /api/cards/:id': (b, id) => {
      const d = load();
      const c = d.cards.find((x) => x.id === id);
      if (!c) fail(404, 'そのカードは見つかりません。');
      if ('plan_buy' in b) c.plan_buy = money(b.plan_buy, '仕入れ予定価格', { optional: true });
      if ('note' in b) c.note = text(b.note, 500);
      save(d);
      return state(d);
    },

    'DELETE /api/cards/:id': (_b, id) => { const d = load(); dropCard(d, id); save(d); return state(d); },

    'POST /api/prices': (b) => {
      const d = load();
      const c = d.cards.find((x) => x.id === Number(b.card_id));
      if (!c) fail(404, 'そのカードは見つかりません。');
      if (!MANUAL_KINDS.includes(b.kind)) fail(400, '価格の種類（出品・実売・店舗買取）を選んでください。');
      const source = text(b.source, 80);
      if (!source) fail(400, '取得元（どこで見た価格か）を入れてください。');
      const day = b.observed_at || today();
      if (!isDate(day)) fail(400, '日付の形が違います。');
      if (calc.daysBetween(day, today()) < 0) fail(400, '先の日付は入れられません。');
      const price = money(b.price, '価格');
      d.prices.push({ id: nextId(d), card_id: c.id, kind: b.kind, price_jpy: price, price_orig: price, currency: 'JPY', fx_rate: null, source, source_url: text(b.source_url, 500), observed_at: day, fetched_at: new Date().toISOString(), origin: 'manual', is_sample: 0, note: text(b.note, 200) });
      save(d);
      return state(d);
    },

    'POST /api/prices-bulk': (b) => {
      const d = load();
      const c = d.cards.find((x) => x.id === Number(b.card_id));
      if (!c) fail(404, 'そのカードは見つかりません。');
      if (!MANUAL_KINDS.includes(b.kind)) fail(400, '価格の種類（出品・実売・店舗買取）を選んでください。');
      const source = text(b.source, 80);
      if (!source) fail(400, '取得元（どこで見た価格か）を入れてください。');
      const day = b.observed_at || today();
      if (!isDate(day)) fail(400, '日付の形が違います。');
      if (calc.daysBetween(day, today()) < 0) fail(400, '先の日付は入れられません。');
      const list = calc.parsePrices(b.text);
      if (!list.length) fail(400, '値段が1つも読めませんでした。「11,000円」や「¥11,000」の形か、数字を改行で区切って入れてください。');
      if (b.dry) return { parsed: list };
      const now = new Date().toISOString();
      for (const p of list) d.prices.push({ id: nextId(d), card_id: c.id, kind: b.kind, price_jpy: p, price_orig: p, currency: 'JPY', fx_rate: null, source, source_url: '', observed_at: day, fetched_at: now, origin: 'manual', is_sample: 0, note: 'まとめて入力' });
      save(d);
      return { parsed: list, ...state(d) };
    },

    'DELETE /api/prices/:id': (_b, id) => { const d = load(); d.prices = d.prices.filter((p) => p.id !== id); save(d); return state(d); },

    'POST /api/trades': (b) => {
      const d = load(), settings = settingsOf(d);
      let base = { game: b.game, name: text(b.name), number: text(b.number, 40), grade: b.grade, card_id: null };
      if (b.card_id) {
        const c = d.cards.find((x) => x.id === Number(b.card_id));
        if (!c) fail(404, 'そのカードは見つかりません。');
        if (c.is_sample) fail(400, 'サンプルのカードは仕入れに記録できません。');
        base = { game: c.game, name: c.name, number: c.number, grade: c.grade, card_id: c.id };
      }
      if (!GAMES.includes(base.game)) fail(400, 'ゲームを選んでください。');
      if (!GRADES.includes(base.grade)) fail(400, '素体か PSA10 かを選んでください。');
      if (!base.name) fail(400, 'カード名が入っていません。');
      const buy = money(b.buy_price, '仕入れ価格');
      const other = money(b.buy_other, '仕入れの経費', { allowZero: true, optional: true }) || 0;
      const day = b.buy_date || today();
      if (!isDate(day)) fail(400, '仕入れ日の形が違います。');
      const chk = calc.checkBuy(settings, calc.capitalSummary(settings, d.trades), buy + other);
      if (chk.errors.length) fail(400, chk.errors.join(' '));
      if (chk.warnings.length && !b.force) fail(409, chk.warnings.join(' '), { needConfirm: true, warnings: chk.warnings });
      const t = { id: nextId(d), ...base, is_grading: b.is_grading ? 1 : 0, buy_price: buy, buy_other: other, buy_date: day, buy_source: text(b.buy_source, 80),
        list_date: null, list_price: null, list_channel: null, sell_date: null, sell_price: null, sell_channel: null, sell_fee: null, sell_shipping: null, sell_other: null,
        note: text(b.note, 500), created_at: new Date().toISOString() };
      d.trades.push(t); save(d);
      return { id: t.id, ...state(d) };
    },

    'POST /api/trades/:id/list': (b, id) => {
      const d = load(), t = openTrade(d, id);
      if (!CHANNELS.includes(b.channel)) fail(400, '売却先を選んでください。');
      const day = b.date || today();
      if (!isDate(day)) fail(400, '出品日の形が違います。');
      if (calc.daysBetween(t.buy_date, day) < 0) fail(400, '出品日が仕入れ日より前です。');
      const price = money(b.price, '出品価格');
      if (t.list_price != null && t.list_price !== price) d.adjustments.push({ id: nextId(d), trade_id: id, date: day, old_price: t.list_price, new_price: price, note: text(b.note, 200) });
      t.list_date = t.list_date || day; t.list_price = price; t.list_channel = b.channel;
      save(d);
      return state(d);
    },

    'POST /api/trades/:id/sell': (b, id) => {
      const d = load(), t = openTrade(d, id), settings = settingsOf(d);
      if (!CHANNELS.includes(b.channel)) fail(400, '売却先を選んでください。');
      const day = b.date || today();
      if (!isDate(day)) fail(400, '売却日の形が違います。');
      if (calc.daysBetween(t.buy_date, day) < 0) fail(400, '売却日が仕入れ日より前です。');
      const price = money(b.price, '売却価格');
      const ch = settings.channels[b.channel];
      t.sell_fee = b.fee === '' || b.fee == null ? calc.calcFee(price, ch.feeRate) : money(b.fee, '販売手数料', { allowZero: true });
      t.sell_shipping = b.shipping === '' || b.shipping == null ? ch.shipping : money(b.shipping, '送料', { allowZero: true });
      t.sell_other = money(b.other, 'その他経費', { allowZero: true, optional: true }) || 0;
      t.sell_date = day; t.sell_price = price; t.sell_channel = b.channel;
      save(d);
      return state(d);
    },

    'POST /api/trades/:id/unsell': (_b, id) => {
      const d = load(), t = d.trades.find((x) => x.id === id);
      if (t) { t.sell_date = t.sell_price = t.sell_channel = t.sell_fee = t.sell_shipping = t.sell_other = null; save(d); }
      return state(d);
    },

    'DELETE /api/trades/:id': (_b, id) => {
      const d = load();
      d.trades = d.trades.filter((t) => t.id !== id);
      d.adjustments = d.adjustments.filter((a) => a.trade_id !== id);
      save(d);
      return state(d);
    },

    'POST /api/sample/load': () => {
      const d = load();
      if (d.cards.some((c) => c.is_sample)) return state(d);
      const back = (n) => { const x = new Date(`${today()}T12:00:00`); x.setDate(x.getDate() - n); return calc.localDate(x); };
      const now = new Date().toISOString();
      const rows = [
        { game: 'pokemon', name: '【サンプル】見本カードA', number: '000/000', grade: 'raw', plan: 8000, sold: [11000, 10500, 11800], buyback: 7000 },
        { game: 'pokemon', name: '【サンプル】見本カードA', number: '000/000', grade: 'psa10', plan: 30000, sold: [36000, 35000, 38000], buyback: 27000 },
        { game: 'onepiece', name: '【サンプル】見本カードB', number: 'XX00-000', grade: 'raw', plan: 5000, sold: [5200, 5600], buyback: 3500 },
      ];
      const price = (cardId, kind, p, day) => ({ id: nextId(d), card_id: cardId, kind, price_jpy: p, price_orig: p, currency: 'JPY', fx_rate: null, source: 'サンプル', source_url: '', observed_at: day, fetched_at: now, origin: 'sample', is_sample: 1, note: '' });
      for (const r of rows) {
        const id = nextId(d);
        d.cards.push({ id, game: r.game, name: r.name, number: r.number, grade: r.grade, plan_buy: r.plan, tcg_product_id: null, tcg_sub_type: null, note: '画面を試すための作り物です', is_sample: 1, created_at: now });
        r.sold.forEach((p, i) => d.prices.push(price(id, 'sold', p, back(i * 2 + 1))));
        d.prices.push(price(id, 'buyback', r.buyback, today()));
      }
      save(d);
      return state(d);
    },

    'POST /api/sample/clear': () => {
      const d = load();
      for (const c of d.cards.filter((x) => x.is_sample)) dropCard(d, c.id);
      save(d);
      return state(d);
    },

    'GET /api/export': () => {
      const d = load();
      return { exported_at: new Date().toISOString(), settings: settingsOf(d), cards: d.cards, prices: d.prices, trades: d.trades, price_adjustments: d.adjustments };
    },

    // 控えから戻す。今この端末にある記録は、控えの中身に置き換わる。
    'POST /api/import': (b) => {
      for (const k of ['cards', 'prices', 'trades']) if (!Array.isArray(b[k])) fail(400, 'このファイルは控えの形ではありません。');
      const okCard = (c) => c && Number.isInteger(c.id) && GAMES.includes(c.game) && GRADES.includes(c.grade) && typeof c.name === 'string';
      const okPrice = (p) => p && Number.isInteger(p.id) && Number.isInteger(p.card_id) && typeof p.kind === 'string' && isDate(String(p.observed_at).slice(0, 10));
      const okTrade = (t) => t && Number.isInteger(t.id) && typeof t.name === 'string' && Number.isInteger(t.buy_price) && isDate(t.buy_date);
      if (!b.cards.every(okCard) || !b.prices.every(okPrice) || !b.trades.every(okTrade)) fail(400, '控えの中に読めない行があります。何も変えていません。');
      const adj = Array.isArray(b.price_adjustments) ? b.price_adjustments : [];
      const d = blank();
      d.cards = b.cards; d.prices = b.prices; d.trades = b.trades; d.adjustments = adj;
      d.seq = Math.max(0, ...[...d.cards, ...d.prices, ...d.trades, ...adj].map((x) => Number(x.id) || 0));
      save(d);
      try { if (b.settings) routes['POST /api/settings'](b.settings); } catch { /* 設定だけ読めない時は初めの値のまま */ }
      return state();
    },
  };

  async function call(method, path, body) {
    const [clean, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    const parts = clean.split('/');
    let key = `${method} ${clean}`, id = null;
    if (!routes[key] && /^\d+$/.test(parts[3] || '')) {
      id = Number(parts[3]);
      key = `${method} /api/${parts[2]}/:id${parts[4] ? '/' + parts[4] : ''}`;
    }
    if (!routes[key]) fail(404, 'この版では使えない機能です。');
    return routes[key](body || {}, id, params);
  }

  return { call };
}

module.exports = { createLocalApi, KEY };
