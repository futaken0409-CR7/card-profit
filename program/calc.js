'use strict';
// 利益計算・資金管理・仕入れ判断。画面もサーバーもこの1か所を使う（外への通信なし）。

const KINDS = { listing: '出品価格', sold: '実売価格', buyback: '店舗買取価格', overseas: '海外相場（参考）' };

function toInt(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
}

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}

function daysBetween(from, to) {
  const a = parseDate(from), b = parseDate(to);
  if (a == null || b == null) return null;
  return Math.round((b - a) / 86400000);
}

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
}

// 貼り付けた文から値段を拾う。「¥」か「円」の付いた数字があればそれだけ、無ければ区切られた数字を全部。
function parsePrices(text) {
  const s = String(text || '').normalize('NFKC').replace(/￥/g, '¥');
  const out = [];
  const push = (v) => { const n = Number(String(v).replace(/,/g, '')); if (Number.isInteger(n) && n > 0 && n <= 100000000) out.push(n); };
  const marked = [...s.matchAll(/¥\s*(\d[\d,]*)|(\d[\d,]*)\s*円/g)];
  if (marked.length) marked.forEach((m) => push(m[1] || m[2]));
  else s.split(/[\s、;]+/).forEach((t) => { if (/^\d[\d,]*$/.test(t)) push(t); });
  return out.slice(0, 50);
}

// 販売手数料は小数点以下を切り捨てる。
function calcFee(sell, feeRate) {
  return Math.floor(toInt(sell) * Number(feeRate || 0));
}

function calcProfit({ buy, sell, feeRate = 0, shipping = 0, other = 0, fee = null }) {
  const b = toInt(buy), s = toInt(sell);
  const f = fee == null ? calcFee(s, feeRate) : toInt(fee);
  const ship = toInt(shipping), oth = toInt(other);
  const net = s - f - ship - oth - b;
  return { buy: b, sell: s, fee: f, shipping: ship, other: oth, net, roi: b > 0 ? net / b : null };
}

// 損益分岐の売値 = 純利益が 0 円以上になる一番安い売値。
function breakevenSell({ buy, feeRate = 0, shipping = 0, other = 0 }) {
  const r = Number(feeRate || 0);
  if (r >= 1) return null;
  const cost = toInt(buy) + toInt(shipping) + toInt(other);
  let s = Math.max(0, Math.ceil(cost / (1 - r)) - 2);
  for (let i = 0; i < 10; i++, s++) {
    if (s - calcFee(s, r) - cost >= 0) return s;
  }
  return s;
}

// 目標の利益率（純利益 ÷ 仕入れ）を満たす仕入れ上限。
function maxBuyFor({ sell, feeRate = 0, shipping = 0, other = 0, targetRoi = 0 }) {
  const s = toInt(sell);
  const left = s - calcFee(s, feeRate) - toInt(shipping) - toInt(other);
  if (left <= 0) return 0;
  let b = Math.floor(left / (1 + Number(targetRoi || 0)));
  while (b > 0 && left - b < Number(targetRoi || 0) * b) b--;
  return Math.max(0, b);
}

function tradeCost(t) {
  return toInt(t.buy_price) + toInt(t.buy_other);
}

function tradeProfit(t) {
  if (t.sell_price == null || !t.sell_date) return null;
  return toInt(t.sell_price) - toInt(t.sell_fee) - toInt(t.sell_shipping) - toInt(t.sell_other) - tradeCost(t);
}

// 資金の今。現金 = 元金 + 実現した利益 − 仕入れ中の額（引き出しは無い前提）。
function capitalSummary(settings, trades) {
  const principal = toInt(settings.principal);
  const goal = toInt(settings.goal);
  let invested = 0, realized = 0, soldRevenue = 0;
  const byCard = {};
  for (const t of trades) {
    const p = tradeProfit(t);
    if (p == null) {
      invested += tradeCost(t);
      const k = `${t.name}｜${t.grade}`;
      byCard[k] = (byCard[k] || 0) + tradeCost(t);
    } else {
      realized += p;
      soldRevenue += toInt(t.sell_price) - toInt(t.sell_fee) - toInt(t.sell_shipping) - toInt(t.sell_other);
    }
  }
  const cash = principal + realized - invested;
  // 準備金 = 何があっても触らない分。予備資金 = 値下げや急な出費に備える分。残りが投資可能額。
  const reserve = Math.round(principal * Number(settings.reservePct || 0));
  const buffer = Math.round(principal * Number(settings.bufferPct || 0));
  const perCardCap = Math.round(principal * Number(settings.maxPerCardPct || 1));
  const reserveHeld = Math.min(Math.max(cash, 0), reserve);
  const bufferHeld = Math.min(Math.max(cash - reserve, 0), buffer);
  return {
    principal, goal, invested, realized, soldRevenue, cash,
    total: cash + invested,
    reserve, buffer, reserveHeld, bufferHeld, perCardCap,
    usable: Math.max(0, cash - reserve - buffer),
    progress: goal > 0 ? realized / goal : 0,
    byCard: Object.entries(byCard).map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount),
  };
}

// 仕入れの前の資金チェック。errors は通さない、warnings は確かめてから通す。
function checkBuy(settings, cap, amount) {
  const a = toInt(amount);
  const errors = [], warnings = [];
  if (a <= 0) errors.push('仕入れ価格が入っていません。');
  if (a > cap.cash) errors.push(`現金が足りません（現金 ${cap.cash.toLocaleString('ja-JP')}円）。`);
  if (a > cap.perCardCap) warnings.push(`1枚の上限 ${cap.perCardCap.toLocaleString('ja-JP')}円 を超えます。`);
  if (cap.cash - a < cap.reserve) warnings.push(`準備金 ${cap.reserve.toLocaleString('ja-JP')}円 を割ります。`);
  else if (cap.buffer > 0 && cap.cash - a < cap.reserve + cap.buffer) warnings.push(`予備資金 ${cap.buffer.toLocaleString('ja-JP')}円 に食い込みます。`);
  return { errors, warnings };
}

function holdingInfo(t, today, turnDays) {
  const end = t.sell_date || today;
  const days = daysBetween(t.buy_date, end);
  let alert = 'ok';
  if (!t.sell_date && !t.is_grading) {
    if (days > turnDays) alert = 'over';
    else if (days >= turnDays - 4) alert = 'near';
  }
  return { days, alert, daysLeft: t.sell_date || t.is_grading ? null : turnDays - days };
}

function tradeStats(trades, today, turnDays) {
  const sold = trades.filter((t) => tradeProfit(t) != null);
  const profits = sold.map(tradeProfit);
  const wins = profits.filter((p) => p > 0).length;
  const rois = sold.map((t) => (tradeCost(t) > 0 ? tradeProfit(t) / tradeCost(t) : null)).filter((v) => v != null);
  const days = sold.map((t) => daysBetween(t.buy_date, t.sell_date)).filter((v) => v != null);
  const monthly = {}, byCard = {};
  for (const t of sold) {
    const m = String(t.sell_date).slice(0, 7);
    monthly[m] = (monthly[m] || 0) + tradeProfit(t);
    const k = `${t.name}｜${t.grade === 'psa10' ? 'PSA10' : '素体'}`;
    byCard[k] = byCard[k] || { name: k, count: 0, profit: 0 };
    byCard[k].count++;
    byCard[k].profit += tradeProfit(t);
  }
  const within = sold.filter((t) => !t.is_grading && daysBetween(t.buy_date, t.sell_date) <= turnDays).length;
  const turnTargets = sold.filter((t) => !t.is_grading).length;
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    soldCount: sold.length,
    holdingCount: trades.length - sold.length,
    totalProfit: profits.reduce((x, y) => x + y, 0),
    winRate: sold.length ? wins / sold.length : null,
    avgRoi: avg(rois),
    avgDays: avg(days),
    withinTurnRate: turnTargets ? within / turnTargets : null,
    overCount: trades.filter((t) => holdingInfo(t, today, turnDays).alert === 'over').length,
    monthly: Object.entries(monthly).map(([month, profit]) => ({ month, profit })).sort((a, b) => (a.month < b.month ? 1 : -1)),
    byCard: Object.values(byCard).sort((a, b) => b.profit - a.profit),
  };
}

// 仕入れ候補1件の判断。根拠（何件・いつ・どこの価格か）を必ず返す。
// 判定: recommend（推奨）／caution（要確認）／skip（見送り）／nodata（データ不足＝推奨を出さない）
function evaluate(card, prices, settings, cap, today) {
  const win = Number(settings.soldWindowDays || 30);
  const fresh = Number(settings.freshDays || 7);
  const turn = Number(settings.turnDays || 14);
  const age = (p) => daysBetween(p.observed_at, today);
  const mine = prices.filter((p) => p.card_id === card.id);
  const real = mine.filter((p) => !p.is_sample);
  const sampleOnly = mine.length > 0 && real.length === 0;
  const use = sampleOnly ? mine : real;

  const sold = use.filter((p) => p.kind === 'sold' && age(p) != null && age(p) <= win && age(p) >= 0);
  const sold14 = sold.filter((p) => age(p) <= turn);
  const listings = use.filter((p) => p.kind === 'listing' && age(p) != null && age(p) <= fresh && age(p) >= 0);
  const buybacks = use.filter((p) => p.kind === 'buyback' && age(p) != null && age(p) <= fresh && age(p) >= 0)
    .sort((a, b) => (a.observed_at < b.observed_at ? 1 : -1));
  const overseas = use.filter((p) => p.kind === 'overseas').sort((a, b) => (a.observed_at < b.observed_at ? 1 : -1))[0] || null;

  const soldPrices = sold.map((p) => p.price_jpy);
  const sellExpected = median(soldPrices);
  const sellCautious = soldPrices.length ? Math.min(...soldPrices) : null;
  const latestSoldAge = sold.length ? Math.min(...sold.map(age)) : null;
  const lowestListing = listings.length ? listings.slice().sort((a, b) => a.price_jpy - b.price_jpy)[0] : null;
  const buyback = buybacks[0] || null;

  let buy = null, buyBasis = null;
  if (card.plan_buy != null && card.plan_buy !== '') {
    buy = toInt(card.plan_buy);
    buyBasis = '自分で入れた仕入れ予定価格';
  } else if (lowestListing) {
    buy = lowestListing.price_jpy;
    buyBasis = `いちばん安い出品価格（${lowestListing.source}・${lowestListing.observed_at}）`;
  }

  const reasons = [], notes = [];
  const channels = [];
  const ch = settings.channels || {};
  if (buy != null && sellExpected != null) {
    for (const key of ['mercari', 'yahoo']) {
      if (!ch[key]) continue;
      const e = calcProfit({ buy, sell: sellExpected, feeRate: ch[key].feeRate, shipping: ch[key].shipping });
      const c = calcProfit({ buy, sell: sellCautious, feeRate: ch[key].feeRate, shipping: ch[key].shipping });
      channels.push({ key, label: ch[key].label, sell: sellExpected, net: e.net, roi: e.roi, fee: e.fee, shipping: e.shipping, netCautious: c.net,
        breakeven: breakevenSell({ buy, feeRate: ch[key].feeRate, shipping: ch[key].shipping }),
        maxBuy: maxBuyFor({ sell: sellExpected, feeRate: ch[key].feeRate, shipping: ch[key].shipping, targetRoi: settings.targetRoi }) });
    }
  }
  if (buy != null && buyback && ch.shop) {
    const e = calcProfit({ buy, sell: buyback.price_jpy, feeRate: ch.shop.feeRate, shipping: ch.shop.shipping });
    channels.push({ key: 'shop', label: ch.shop.label, sell: buyback.price_jpy, net: e.net, roi: e.roi, fee: e.fee, shipping: e.shipping, netCautious: e.net,
      breakeven: breakevenSell({ buy, feeRate: ch.shop.feeRate, shipping: ch.shop.shipping }),
      maxBuy: maxBuyFor({ sell: buyback.price_jpy, feeRate: ch.shop.feeRate, shipping: ch.shop.shipping, targetRoi: settings.targetRoi }) });
  }
  const flea = channels.filter((c) => c.key !== 'shop').sort((a, b) => b.net - a.net)[0] || null;
  const best = flea || channels[0] || null;

  let verdict;
  if (sampleOnly) {
    verdict = 'nodata';
    reasons.push('サンプル価格だけです。実際の相場ではないので判断に使えません。');
  } else if (buy == null) {
    verdict = 'nodata';
    reasons.push('仕入れ価格の当てがありません（仕入れ予定価格か、7日以内の出品価格を入れてください）。');
  } else if (!sold.length) {
    verdict = 'nodata';
    reasons.push(`直近${win}日の国内の実売価格がありません。`);
    if (overseas) notes.push('海外相場はありますが、国内で売れる値段の根拠にはしません。');
  } else {
    if (sold.length < 3) reasons.push(`実売の記録が ${sold.length} 件だけです（3件以上で判断）。`);
    if (latestSoldAge > fresh) reasons.push(`いちばん新しい実売が ${latestSoldAge} 日前です。`);
    if (sold14.length < 2) reasons.push(`直近${turn}日に売れた記録が ${sold14.length} 件です（${turn}日で回るか弱い）。`);
    if (sellExpected > 0 && (Math.max(...soldPrices) - sellCautious) / sellExpected > 0.3) reasons.push('実売の値幅が大きいです（30%超）。');
    if (flea && flea.netCautious < 0) reasons.push('安い方の実売で売れると赤字です。');
    if (cap && buy > cap.perCardCap) reasons.push(`1枚の上限 ${cap.perCardCap.toLocaleString('ja-JP')}円 を超えます。`);
    if (cap && buy > cap.usable) reasons.push(`投資可能額 ${cap.usable.toLocaleString('ja-JP')}円 を超えます。`);
    const target = Number(settings.targetRoi || 0);
    if (!flea || flea.roi == null || flea.roi < target) {
      verdict = 'skip';
      reasons.unshift(`利益率が目標 ${Math.round(target * 100)}% に届きません。`);
    } else {
      verdict = reasons.length ? 'caution' : 'recommend';
    }
    if (buyback && buyback.price_jpy >= buy) notes.push('店舗買取でも仕入れ値を割りません（出口が固い）。');
  }

  // 信頼度: 件数（最大60）＋新しさ（最大40）。
  let confidence = 0;
  if (!sampleOnly && sold.length) {
    confidence = Math.min(60, sold.length * 12) + (latestSoldAge <= 3 ? 40 : latestSoldAge <= fresh ? 25 : latestSoldAge <= 14 ? 10 : 0);
  }

  return {
    cardId: card.id, verdict, reasons, notes, confidence, sampleOnly,
    buy, buyBasis, sellExpected, sellCautious,
    soldCount: sold.length, sold14Count: sold14.length, latestSoldAge,
    lowestListing: lowestListing ? lowestListing.price_jpy : null,
    buyback: buyback ? buyback.price_jpy : null,
    overseas: overseas ? { jpy: overseas.price_jpy, orig: overseas.price_orig, currency: overseas.currency, observed_at: overseas.observed_at, source: overseas.source } : null,
    channels, best,
    net: best ? best.net : null, roi: best ? best.roi : null,
  };
}

module.exports = {
  KINDS, parsePrices, toInt, daysBetween, localDate, median, calcFee, calcProfit, breakevenSell, maxBuyFor,
  tradeCost, tradeProfit, capitalSummary, checkBuy, holdingInfo, tradeStats, evaluate,
};
