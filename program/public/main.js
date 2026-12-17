'use strict';
/* 画面。計算と保存は全部サーバー側。ここは見せるだけ。 */
let S = null;
let tab = 'home';
const F = { game: 'all', grade: 'all', sort: 'roi' };
const search = { game: 'onepiece', groups: {}, result: null, busy: false };
let calcResult = null;

const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const yen = (v) => (v == null ? 'データなし' : `${Number(v).toLocaleString('ja-JP')}円`);
const signed = (v) => (v == null ? 'データなし' : `<span class="${v >= 0 ? 'plus' : 'minus'}">${v > 0 ? '+' : ''}${Number(v).toLocaleString('ja-JP')}円</span>`);
const pct = (v, d = 1) => (v == null ? 'データなし' : `${(v * 100).toFixed(d)}%`);
const when = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'まだ');
const GAME = { pokemon: 'ポケカ', onepiece: 'ワンピ' };
const GRADE = { raw: '素体', psa10: 'PSA10' };
const KIND = { listing: '出品価格', sold: '実売価格', buyback: '店舗買取価格', overseas: '海外相場（参考）' };
const VERDICT = { recommend: '推奨', caution: '要確認', skip: '見送り', nodata: 'データ不足' };
const chLabel = (k) => (S.settings.channels[k] ? S.settings.channels[k].label : k || '');

let toastTimer = null;
function say(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false; t.className = isErr ? 'err' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isErr ? 7000 : 3500);
}

async function api(method, path, body) {
  if (window.LOCAL) {
    try { return await window.LOCAL.call(method, path, body); } catch (e) {
      if (!e.status) { const x = new Error(`うまくいきませんでした: ${e.message}`); x.status = 500; throw x; }
      throw e;
    }
  }
  let res;
  try {
    res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  } catch (e) {
    throw new Error('アプリにつながりません。起動しているか見てください。');
  }
  let json = null;
  try { json = await res.json(); } catch { /* 空 */ }
  if (!res.ok) {
    const err = new Error((json && json.error) || `うまくいきませんでした（${res.status}）`);
    err.status = res.status; err.data = json;
    throw err;
  }
  return json;
}

function take(json) { if (json && json.capital) S = json; render(); }

async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) say(okMsg); return r; } catch (e) { say(e.message, true); return null; }
}

/* ---------- 入力の小窓 ---------- */
function ask(title, fields, okLabel = '保存する', lead = '') {
  return new Promise((resolve) => {
    const dlg = $('#dlg'), form = $('#dlgForm');
    form.innerHTML = `<h3>${esc(title)}</h3>${lead ? `<p class="muted">${lead}</p>` : ''}` + fields.map((f) => {
      if (f.type === 'select') return `<label>${esc(f.label)}<select name="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(f.value) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
      if (f.type === 'textarea') return `<label>${esc(f.label)}<textarea name="${f.name}" rows="5"${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''}>${esc(f.value || '')}</textarea></label>${f.hint ? `<div class="muted small">${esc(f.hint)}</div>` : ''}`;
      if (f.type === 'checkbox') return `<label><input type="checkbox" name="${f.name}"${f.value ? ' checked' : ''}>${esc(f.label)}</label>`;
      return `<label>${esc(f.label)}<input name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value == null ? '' : f.value)}"${f.type === 'number' ? ' inputmode="numeric" min="0" step="1"' : ''}${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ''}></label>${f.hint ? `<div class="muted small">${esc(f.hint)}</div>` : ''}`;
    }).join('') + `<div class="row"><button type="submit" class="main" value="ok">${esc(okLabel)}</button><button type="button" id="dlgCancel">やめる</button></div>`;
    const done = (v) => { dlg.close(); form.onsubmit = null; resolve(v); };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const out = {};
      for (const f of fields) { const el = form.elements[f.name]; out[f.name] = f.type === 'checkbox' ? el.checked : el.value.trim(); }
      done(out);
    };
    $('#dlgCancel').onclick = () => done(null);
    dlg.oncancel = () => { form.onsubmit = null; resolve(null); };
    dlg.showModal();
  });
}

/* ---------- 部品 ---------- */
function cardTags(c) {
  return `<span class="tag">${GAME[c.game] || ''}</span><span class="tag">${GRADE[c.grade] || ''}</span>${c.is_sample ? '<span class="tag sample">サンプル</span>' : ''}${c.is_grading ? '<span class="tag">鑑定出し（14日の外）</span>' : ''}`;
}

// 相場API の今の状態を、見たままの言葉で出す。
const noApi = () => S.local && !S.hasCatalog;
function apiTag() {
  if (noApi()) return '<span class="tag nodata">未接続</span><span class="muted small">この版は相場APIにつないでいません。</span>';
  const v = S.update.verify;
  if (!v) return `<span class="tag nodata">未確認</span><span class="muted small">まだ${S.local ? '名簿の写しを' : '接続を'}確かめていません（「設定」→「接続を確かめる」）。</span>`;
  const bad = v.steps.filter((s) => !s.ok).length;
  if (S.local && v.ok) return `<span class="tag caution">写し</span><span class="muted small">同梱した名簿の写しが読めます（${when(v.checked_at)} に確認）。リアルタイムではありません。</span>`;
  return v.ok ? `<span class="tag recommend">接続OK</span><span class="muted small">${when(v.checked_at)} に確認</span>`
    : `<span class="tag over">エラー</span><span class="muted small">${when(v.checked_at)} の確認で ${bad}件 失敗</span>`;
}

const ORIGIN = { manual: '手入力', api: '自動取得', sample: 'サンプル' };
const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\-‐ー－]/g, '');

// 候補1件の価格を、種類ごと（実売・店舗買取・出品・海外）に分けて出す。
function priceTable(c, ev) {
  const mine = S.prices.filter((p) => p.card_id === c.id);
  const row = (kind, label, value, valueNote) => {
    const rows = mine.filter((p) => p.kind === kind);
    const latest = rows.reduce((m, p) => (m && m > p.observed_at ? m : p.observed_at), null);
    const origins = [...new Set(rows.map((p) => p.origin))];
    const tags = origins.map((o) => `<span class="tag ${o === 'sample' ? 'sample' : o === 'api' ? 'auto' : ''}">${ORIGIN[o] || o}</span>`).join('');
    return `<tr><td>${label}</td><td>${value == null ? 'データなし' : yen(value)}${value != null && valueNote ? `<div class="muted small">${valueNote}</div>` : ''}</td><td>${rows.length}件</td><td>${latest ? esc(latest) : '—'}</td><td>${tags || '—'}</td></tr>`;
  };
  let overseas = '';
  if (!noApi()) {
    let msg = null;
    if (c.grade === 'psa10') msg = '対象外（PSA10 の価格は取得元にありません）';
    else if (!c.tcg_product_id) msg = '未接続（手で足したカードは名簿とつながっていません）';
    else if (!ev.overseas) msg = S.update.refresh ? (S.update.refresh.errors && S.update.refresh.errors.length ? 'エラー（取り直しに失敗しました）' : '対象カードなし（取得元に値がありません）') : '未取得（「海外相場を取り直す」を押すと取りに行きます）';
    overseas = msg ? `<tr><td>海外相場（参考）</td><td colspan="4" class="left">${msg}</td></tr>`
      : row('overseas', '海外相場（参考）', ev.overseas.jpy, `${ev.overseas.orig != null ? '$' + ev.overseas.orig : ''}・判断には使いません`);
  }
  return `<div class="scroll"><table><thead><tr><th>価格の種類</th><th>値</th><th>記録</th><th>最新の日付</th><th>入れ方</th></tr></thead><tbody>
    ${row('sold', '実売価格（成約）', ev.sellExpected, `直近${S.settings.soldWindowDays}日 ${ev.soldCount}件の真ん中・安い方 ${yen(ev.sellCautious)}`)}
    ${row('buyback', '店舗買取価格', ev.buyback, `直近${S.settings.freshDays}日のいちばん新しい値`)}
    ${row('listing', '出品価格', ev.lowestListing, `直近${S.settings.freshDays}日の最安`)}
    ${overseas}</tbody></table></div>`;
}

function sortedRanking() {
  const q = norm(F.q);
  let list = S.ranking.filter((r) => (F.game === 'all' || r.card.game === F.game) && (F.grade === 'all' || r.card.grade === F.grade) && (!q || norm(r.card.name).includes(q) || norm(r.card.number).includes(q)));
  const rank = (r) => (r.ev.verdict === 'nodata' ? 1 : 0);
  const key = { roi: (r) => -(r.ev.roi ?? -9e9), net: (r) => -(r.ev.net ?? -9e9), buy: (r) => r.ev.buy ?? 9e12 }[F.sort];
  return list.slice().sort((a, b) => rank(a) - rank(b) || key(a) - key(b));
}

function candHtml(r, full) {
  const { card: c, ev } = r;
  const best = ev.best;
  const lines = [];
  lines.push(`<div class="title">${esc(c.name)} <span class="muted">${esc(c.number)}</span></div>`);
  lines.push(`<div>${cardTags(c)}<span class="tag ${ev.verdict}">${VERDICT[ev.verdict]}</span><span class="tag">信頼度 ${ev.confidence}</span></div>`);
  lines.push(`<div class="kv"><span>仕入れ <b>${yen(ev.buy)}</b></span><span>売値の見込み <b>${yen(ev.sellExpected)}</b></span><span>純利益 <b>${signed(ev.net)}</b></span><span>利益率 <b>${pct(ev.roi)}</b></span></div>`);
  if (full) {
    lines.push(priceTable(c, ev));
    lines.push(`<div class="kv muted"><span>直近${S.settings.turnDays}日の実売 ${ev.sold14Count}件</span><span>いちばん新しい実売 ${ev.latestSoldAge == null ? 'なし' : ev.latestSoldAge + '日前'}</span></div>`);
    if (ev.buyBasis) lines.push(`<div class="muted small">仕入れの根拠: ${esc(ev.buyBasis)}</div>`);
    if (ev.channels.length) {
      lines.push(`<div class="scroll"><table><thead><tr><th>売却先</th><th>売値</th><th>手数料</th><th>送料</th><th>純利益</th><th>利益率</th><th>損益分岐</th><th>仕入れ上限</th></tr></thead><tbody>${ev.channels.map((x) => `<tr><td>${esc(x.label)}</td><td>${yen(x.sell)}</td><td>${yen(x.fee)}</td><td>${yen(x.shipping)}</td><td>${signed(x.net)}</td><td>${pct(x.roi)}</td><td>${yen(x.breakeven)}</td><td>${yen(x.maxBuy)}</td></tr>`).join('')}</tbody></table></div>`);
    }
  } else if (best) {
    lines.push(`<div class="muted small">売却先の見立て: ${esc(best.label)}／実売 ${ev.soldCount}件</div>`);
  }
  if (ev.reasons.length) lines.push(`<ul class="why">${ev.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`);
  if (full && ev.notes.length) lines.push(`<ul class="why note">${ev.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`);
  if (full) {
    lines.push(`<div class="row"><button data-act="price" data-id="${c.id}">価格を足す</button><button data-act="bulk" data-id="${c.id}">まとめて足す</button><button data-act="history" data-id="${c.id}">価格の履歴</button><button data-act="plan" data-id="${c.id}">仕入れ予定を変える</button>${c.is_sample ? '' : `<button class="main" data-act="buy" data-id="${c.id}">仕入れた</button>`}<button class="danger" data-act="delcard" data-id="${c.id}">外す</button></div>`);
  }
  return `<div class="item">${lines.join('')}</div>`;
}

function seg(name, options) {
  return `<div class="seg">${options.map(([v, l]) => `<button data-seg="${name}" data-val="${v}" class="${F[name] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}

/* ---------- 画面 ---------- */
function viewHome() {
  const c = S.capital, st = S.stats, u = S.update;
  const over = S.holdings.filter((h) => h.alert === 'over');
  const top = sortedRanking().filter((r) => r.ev.verdict !== 'nodata').slice(0, 5);
  const fx = u.fx;
  return `
  ${over.length ? `<div class="alertbox"><b>${S.settings.turnDays}日を超えた保有が ${over.length} 件あります。</b> 「保有」で値下げか売却先の見直しを。</div>` : ''}
  <div class="grid">
    <div class="tile"><div class="lab">現在の運用資金</div><div class="num">${yen(c.total)}</div><div class="hint">元金 ${yen(c.principal)}</div></div>
    <div class="tile"><div class="lab">累計利益（実現した分）</div><div class="num">${signed(c.realized)}</div><div class="hint">目標 ${yen(c.goal)}</div></div>
    <div class="tile"><div class="lab">現金</div><div class="num">${yen(c.cash)}</div><div class="hint">元金＋累計利益−仕入れ中</div></div>
    <div class="tile"><div class="lab">仕入れ中</div><div class="num">${yen(c.invested)}</div><div class="hint">${st.holdingCount}件</div></div>
  </div>
  <div class="box"><h3>現金の内訳</h3>
    <div class="scroll"><table><tbody>
      <tr><td>現金</td><td><b>${yen(c.cash)}</b></td></tr>
      <tr><td>− 準備金<div class="muted small">元金 ${yen(c.principal)} の ${pct(S.settings.reservePct, 0)}＝${yen(c.reserve)}。何があっても仕入れに使わない分です。</div></td><td>${yen(c.reserveHeld)}</td></tr>
      <tr><td>− 予備資金<div class="muted small">元金の ${pct(S.settings.bufferPct, 0)}＝${yen(c.buffer)}。値下げや急な出費に備える分です。</div></td><td>${yen(c.bufferHeld)}</td></tr>
      <tr><td><b>＝ 投資可能額</b><div class="muted small">今、仕入れに回せる額です。</div></td><td><b>${yen(c.usable)}</b></td></tr>
      <tr><td>1枚に使える上限<div class="muted small">元金の ${pct(S.settings.maxPerCardPct, 0)}。1枚に入れすぎないための線です。</div></td><td>${yen(Math.min(c.perCardCap, c.usable))}</td></tr>
    </tbody></table></div>
    ${c.cash < c.reserve ? `<ul class="why"><li>現金が準備金 ${yen(c.reserve)} を割っています。投資可能額は 0円です。</li></ul>` : c.cash < c.reserve + c.buffer ? '<ul class="why"><li>予備資金に食い込んでいます。投資可能額は 0円です。</li></ul>' : ''}
    <div class="muted small">準備金を割る仕入れ、予備資金に食い込む仕入れは、記録の前に確かめます。割合は「設定」で変えられます。</div>
  </div>
  <div class="box"><h3>利益 ${yen(c.goal)} までの進み　${pct(Math.max(0, c.progress))}</h3>
    <progress max="1" value="${Math.max(0, Math.min(1, c.progress))}"></progress>
    <div class="muted small">残り ${yen(Math.max(0, c.goal - c.realized))}。達成を約束する数字ではなく、記録した売買の結果です。売却済みの回収額 ${yen(c.soldRevenue)}。</div></div>

  <h2>保有カード（${S.holdings.length}件）</h2>
  <div class="box">${S.holdings.length ? S.holdings.slice(0, 6).map(holdHtmlShort).join('') : '<span class="muted">保有はありません。</span>'}</div>

  <h2>仕入れ候補の上位</h2>
  <div class="box">${top.length ? top.map((r) => candHtml(r, false)).join('') : '<span class="muted">判断できる候補がありません。「候補」でカードと国内の実売価格を足してください。</span>'}</div>

  <h2>${S.settings.turnDays}日回転の状況</h2>
  <div class="grid">
    <div class="tile"><div class="lab">${S.settings.turnDays}日超え</div><div class="num ${st.overCount ? 'minus' : ''}">${st.overCount}件</div></div>
    <div class="tile"><div class="lab">${S.settings.turnDays}日以内に売れた割合</div><div class="num">${pct(st.withinTurnRate, 0)}</div></div>
    <div class="tile"><div class="lab">平均の保有日数</div><div class="num">${st.avgDays == null ? 'データなし' : st.avgDays.toFixed(1) + '日'}</div></div>
    <div class="tile"><div class="lab">勝率／平均の利益率</div><div class="num">${pct(st.winRate, 0)}</div><div class="hint">${pct(st.avgRoi)}</div></div>
  </div>

  <h2>相場の更新状況</h2>
  <div class="box">
    <div class="kv"><span>国内の実売価格（手入力） <b>${u.counts.sold.n}件</b>・最後 ${when(u.counts.sold.at)}</span><span>出品価格 <b>${u.counts.listing.n}件</b>・最後 ${when(u.counts.listing.at)}</span><span>店舗買取価格 <b>${u.counts.buyback.n}件</b>・最後 ${when(u.counts.buyback.at)}</span></div>
    <div>相場API: ${apiTag()}</div>
    ${noApi() ? '<div class="muted small">この版は端末の中だけで動きます。価格は自動では取りません。見た価格を「候補」→「価格を足す」で入れます。</div>' : `<div class="kv"><span>海外相場（自動・TCGCSV${S.local ? ' の写し' : ''}） <b>${u.counts.overseas.n}件</b>・最後 ${when(u.counts.overseas.at)}</span><span>為替 ${fx ? `1ドル=${fx.rate}円（${esc(fx.date)}）` : 'データなし'}</span></div>
    ${u.refresh && u.refresh.errors && u.refresh.errors.length ? `<ul class="why">${u.refresh.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
    <div class="row"><button data-act="refresh">${S.local ? '名簿の写しから海外相場を入れ直す' : '海外相場を取り直す'}</button></div>`}
    ${u.sampleCards ? '<div class="muted small">サンプルのカードが入っています（紫の印）。資金や判断には入りません。</div>' : ''}
  </div>`;
}

function holdHtmlShort(h) {
  const tag = h.alert === 'over' ? `<span class="tag over">${h.days}日・超過</span>` : h.alert === 'near' ? `<span class="tag near">${h.days}日・あと${h.daysLeft}日</span>` : `<span class="tag">${h.days}日</span>`;
  return `<div class="item"><div class="title">${esc(h.name)} <span class="muted">${esc(h.number)}</span></div><div>${cardTags(h)}${tag}</div><div class="kv"><span>仕入れ <b>${yen(h.cost)}</b></span><span>${h.list_price != null ? `出品 <b>${yen(h.list_price)}</b>（${esc(chLabel(h.list_channel))}）` : '未出品'}</span></div></div>`;
}

function viewCands() {
  const list = sortedRanking();
  // 素体と PSA10 を同じカードで並べる
  const pairs = {};
  for (const r of S.ranking) {
    const k = `${r.card.game}|${r.card.name}|${r.card.number}`;
    (pairs[k] = pairs[k] || {})[r.card.grade] = r;
  }
  const both = Object.values(pairs).filter((p) => p.raw && p.psa10);
  const gameSum = ['pokemon', 'onepiece'].map((g) => {
    const rs = S.ranking.filter((r) => r.card.game === g && !r.card.is_sample);
    const ok = rs.filter((r) => r.ev.roi != null);
    return { g, n: rs.length, rec: rs.filter((r) => r.ev.verdict === 'recommend').length, avg: ok.length ? ok.reduce((a, r) => a + r.ev.roi, 0) / ok.length : null };
  });
  const res = search.result;
  return `
  <h2>仕入れ候補のランキング</h2>
  ${seg('game', [['all', '全部'], ['pokemon', 'ポケカ'], ['onepiece', 'ワンピ']])}
  ${seg('grade', [['all', '全部'], ['raw', '素体'], ['psa10', 'PSA10']])}
  ${seg('sort', [['roi', '純利益率の高い順'], ['net', '純利益額の高い順'], ['buy', '仕入れの安い順']])}
  <div class="filter"><input id="fq" value="${esc(F.q || '')}" placeholder="候補の中をカード名・型番で探す" enterkeyhint="search"><button data-act="filter">探す</button>${F.q ? '<button data-act="unfilter">戻す</button>' : ''}</div>
  <div class="muted small">純利益率 =（売値 − 販売手数料 − 送料 − 仕入れ価格）÷ 仕入れ価格。計算できない候補（データ不足）は下に回します。${F.q ? ` 「${esc(F.q)}」で ${list.length}件。` : ''}</div>
  <div class="box">${list.length ? list.map((r) => candHtml(r, true)).join('') : `<span class="muted">${F.q ? 'その名前・型番の候補はありません。' : '候補がありません。下でカードを足してください。'}</span>`}</div>

  <h2>ポケカ・ワンピの比較</h2>
  <div class="box scroll"><table><thead><tr><th>ゲーム</th><th>候補</th><th>推奨</th><th>平均の利益率</th></tr></thead><tbody>${gameSum.map((x) => `<tr><td>${GAME[x.g]}</td><td>${x.n}件</td><td>${x.rec}件</td><td>${pct(x.avg)}</td></tr>`).join('')}</tbody></table></div>

  <h2>素体と PSA10 の比較</h2>
  <div class="box scroll">${both.length ? `<table><thead><tr><th>カード</th><th>素体 仕入れ</th><th>素体 純利益</th><th>素体 利益率</th><th>PSA10 仕入れ</th><th>PSA10 純利益</th><th>PSA10 利益率</th></tr></thead><tbody>${both.map((p) => `<tr><td>${esc(p.raw.card.name)} ${esc(p.raw.card.number)}${p.raw.card.is_sample ? ' <span class="tag sample">サンプル</span>' : ''}</td><td>${yen(p.raw.ev.buy)}</td><td>${signed(p.raw.ev.net)}</td><td>${pct(p.raw.ev.roi)}</td><td>${yen(p.psa10.ev.buy)}</td><td>${signed(p.psa10.ev.net)}</td><td>${pct(p.psa10.ev.roi)}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">同じカードを素体と PSA10 の両方で候補に入れると、ここに並びます。</span>'}</div>

  ${noApi() ? `<h2>カードを足す</h2>
  <div class="box"><div class="row"><button class="main" data-act="addmanual">候補にカードを足す</button></div>
  <div class="muted small">同じカードを素体と PSA10 の両方で見たい時は、同じ名前・同じ型番で2回足します。</div></div>` : `<h2>カードを探して足す</h2>
  <div class="box">
    <div class="infobox">探せるのは海外の価格データ（TCGCSV＝米国 TCGplayer）のカード名簿${S.local ? 'の<b>写し</b>（このページに同梱・リアルタイムではありません）' : ''}です。型番か名前で探せます。ポケモンの名前と、ワンピースの主なキャラは日本語でも探せます。ポケカは日本版、ワンピは英語版です。日本の実売価格は入っていないので、足した後に「価格を足す」で入れてください。</div>
    <div class="two">
      <label>ゲーム<select id="sGame"><option value="onepiece"${search.game === 'onepiece' ? ' selected' : ''}>ワンピース</option><option value="pokemon"${search.game === 'pokemon' ? ' selected' : ''}>ポケモン</option></select></label>
      <label>セット<select id="sGroup"><option value="">（選ばない）</option>${(search.groups[search.game] || []).map((g) => `<option value="${g.group_id}"${String(search.group || '') === String(g.group_id) ? ' selected' : ''}>${esc(g.abbreviation ? g.abbreviation + '｜' : '')}${esc(g.name)}</option>`).join('')}</select></label>
    </div>
    <label>型番・カード名<input id="sQ" value="${esc(search.q || '')}" placeholder="例: OP07-119 ／ ピカチュウ ／ エース" enterkeyhint="search"></label>
    <div class="row"><button class="main" data-act="search"${search.busy ? ' disabled' : ''}>${search.busy ? '探しています…' : '探す'}</button><button data-act="groups">セットの一覧を読む</button><button data-act="addmanual">名簿に無いカードを手で足す</button></div>
    ${res ? `${res.translated && res.translated.length ? `<div class="muted small">${res.translated.map((x) => `「${esc(x[0])}」→ ${esc(x[1])}`).join('、')} に置き換えて探しました。</div>` : ''}${res.unknown && res.unknown.length ? `<ul class="why"><li>${res.dropped && res.dropped.length ? `辞書に無い言葉は外して探しました: ${res.dropped.map(esc).join('、')}` : `辞書に無い日本語です: ${res.unknown.map(esc).join('、')}。英語の名前か型番で探してください。`}</li></ul>` : ''}${!res.items.length && !res.note ? '<div class="muted">対象カードなし（その言葉に合うカードが名簿にありません）。</div>' : ''}
    <div class="muted small">${res.items.length}件。${esc(res.note || '')} 価格データの日付: ${res.dataUpdated ? esc(res.dataUpdated.slice(0, 10)) : 'データなし'}／${res.fx ? `1ドル=${res.fx.rate}円` : '為替なし（円はデータなし）'}</div>
    ${res.items.map((it, i) => `<div class="item clear">${it.image_url ? `<img class="thumb" loading="lazy" alt="" src="${esc(it.image_url)}">` : ''}<div class="title">${esc(it.name)}</div><div class="muted small">${esc(it.number)}・${esc(it.rarity)}・${esc(it.group_name)}${it.sub_type ? '・' + esc(it.sub_type) : ''}</div><div class="kv"><span>海外相場 <b>${it.market == null ? 'データなし' : '$' + it.market}</b>${it.market_jpy != null ? ` ≒ ${yen(it.market_jpy)}` : ''}</span></div><div class="row"><button data-act="addfound" data-i="${i}" data-grade="raw">素体で足す</button><button data-act="addfound" data-i="${i}" data-grade="psa10">PSA10 で足す</button></div></div>`).join('')}` : ''}
  </div>`}`;
}

function viewCalc() {
  const s = S.settings, r = calcResult;
  return `
  <h2>利益計算</h2>
  <div class="box">
    <div class="two"><label>仕入れ価格（円）<input id="cBuy" type="number" inputmode="numeric" min="0"></label><label>売却予想価格（円）<input id="cSell" type="number" inputmode="numeric" min="0"></label></div>
    <label>売却先<select id="cCh">${Object.entries(s.channels).map(([k, v]) => `<option value="${k}">${esc(v.label)}（手数料 ${(v.feeRate * 100).toFixed(1)}%・送料 ${v.shipping}円）</option>`).join('')}</select></label>
    <div class="two"><label>送料（空なら設定の値）<input id="cShip" type="number" inputmode="numeric" min="0"></label><label>その他経費（円）<input id="cOther" type="number" inputmode="numeric" min="0"></label></div>
    <label>目標の利益率（%・空なら ${(s.targetRoi * 100).toFixed(0)}%）<input id="cTarget" type="number" inputmode="decimal" min="0"></label>
    <div class="row"><button class="main" data-act="calc">計算する</button></div>
    ${r ? `<div class="result"><div class="lab muted">純利益</div><div class="big">${signed(r.net)}</div>
      <div class="kv"><span>投資利益率 <b>${pct(r.roi)}</b></span><span>販売手数料 <b>${yen(r.fee)}</b>（${(r.feeRate * 100).toFixed(1)}%）</span><span>送料 <b>${yen(r.shipping)}</b></span><span>その他経費 <b>${yen(r.other)}</b></span></div>
      <div class="kv"><span>損益分岐の売値 <b>${yen(r.breakeven)}</b></span><span>利益率 ${(r.targetRoi * 100).toFixed(0)}% を取れる仕入れ上限 <b>${yen(r.maxBuy)}</b></span></div></div>` : ''}
  </div>
  <p class="muted small">純利益 = 売値 − 販売手数料（切り捨て）− 送料 − その他経費 − 仕入れ価格。利益率 = 純利益 ÷ 仕入れ価格。</p>`;
}

function viewHold() {
  return `
  <h2>保有カードと${S.settings.turnDays}日回転</h2>
  <div class="row"><button class="main" data-act="buyfree">仕入れを記録する</button></div>
  <div class="box">${S.holdings.length ? S.holdings.map((h) => {
    const tag = h.alert === 'over' ? `<span class="tag over">${h.days}日・${S.settings.turnDays}日超過</span>` : h.alert === 'near' ? `<span class="tag near">${h.days}日・あと${h.daysLeft}日</span>` : `<span class="tag">${h.days}日目</span>`;
    return `<div class="item"><div class="title">${esc(h.name)} <span class="muted">${esc(h.number)}</span></div><div>${cardTags(h)}${tag}</div>
    <div class="kv"><span>仕入れ日 <b>${esc(h.buy_date)}</b></span><span>仕入れ <b>${yen(h.cost)}</b></span><span>仕入れ先 ${esc(h.buy_source || '—')}</span><span>${h.list_date ? `出品日 <b>${esc(h.list_date)}</b>／${esc(chLabel(h.list_channel))} <b>${yen(h.list_price)}</b>` : '未出品'}</span></div>
    ${h.adjustments.length ? `<div class="muted small">価格の調整: ${h.adjustments.map((a) => `${esc(a.date)} ${yen(a.old_price)}→${yen(a.new_price)}${a.note ? '（' + esc(a.note) + '）' : ''}`).join('／')}</div>` : ''}
    <div class="row"><button data-act="list" data-id="${h.id}">${h.list_date ? '値段を変える' : '出品した'}</button><button class="main" data-act="sell" data-id="${h.id}">売れた</button><button class="danger" data-act="deltrade" data-id="${h.id}">消す</button></div></div>`;
  }).join('') : '<span class="muted">保有はありません。</span>'}</div>
  <h2>カード別の投資額</h2>
  <div class="box scroll">${S.capital.byCard.length ? `<table><thead><tr><th>カード</th><th>投資額</th><th>元金に対して</th></tr></thead><tbody>${S.capital.byCard.map((x) => `<tr><td>${esc(x.name.replace('｜raw', '｜素体').replace('｜psa10', '｜PSA10'))}</td><td>${yen(x.amount)}</td><td>${pct(x.amount / S.capital.principal)}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">データなし</span>'}</div>`;
}

function viewHist() {
  const st = S.stats;
  return `
  <h2>売買の成績</h2>
  <div class="grid">
    <div class="tile"><div class="lab">累計利益</div><div class="num">${signed(st.totalProfit)}</div><div class="hint">売却 ${st.soldCount}件</div></div>
    <div class="tile"><div class="lab">勝率</div><div class="num">${pct(st.winRate, 0)}</div></div>
    <div class="tile"><div class="lab">平均の利益率</div><div class="num">${pct(st.avgRoi)}</div></div>
    <div class="tile"><div class="lab">平均の保有日数</div><div class="num">${st.avgDays == null ? 'データなし' : st.avgDays.toFixed(1) + '日'}</div></div>
  </div>
  <h2>月別の利益</h2>
  <div class="box scroll">${st.monthly.length ? `<table><thead><tr><th>月</th><th>利益</th></tr></thead><tbody>${st.monthly.map((m) => `<tr><td>${esc(m.month)}</td><td>${signed(m.profit)}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">データなし</span>'}</div>
  <h2>カードごとの損益</h2>
  <div class="box scroll">${st.byCard.length ? `<table><thead><tr><th>カード</th><th>回数</th><th>損益</th></tr></thead><tbody>${st.byCard.map((m) => `<tr><td>${esc(m.name)}</td><td>${m.count}</td><td>${signed(m.profit)}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">データなし</span>'}</div>
  <h2>売却の履歴</h2>
  <div class="box">${S.sold.length ? S.sold.map((t) => `<div class="item"><div class="title">${esc(t.name)} <span class="muted">${esc(t.number)}</span></div><div>${cardTags(t)}<span class="tag">${t.days}日</span></div>
    <div class="kv"><span>仕入れ ${esc(t.buy_date)} <b>${yen(t.cost)}</b></span><span>売却 ${esc(t.sell_date)} <b>${yen(t.sell_price)}</b>（${esc(chLabel(t.sell_channel))}）</span><span>手数料 ${yen(t.sell_fee)}・送料 ${yen(t.sell_shipping)}・ほか ${yen(t.sell_other)}</span><span>実現純利益 <b>${signed(t.profit)}</b>（${pct(t.roi)}）</span></div>
    ${t.adjustments.length ? `<div class="muted small">価格の調整 ${t.adjustments.length}回</div>` : ''}
    <div class="row"><button data-act="unsell" data-id="${t.id}">売却を取り消す</button></div></div>`).join('') : '<span class="muted">売却の記録はありません。</span>'}</div>
  <h2>仕入れの履歴（全部）</h2>
  <div class="box scroll">${S.holdings.length + S.sold.length ? `<table><thead><tr><th>カード</th><th>仕入れ日</th><th>仕入れ</th><th>状態</th></tr></thead><tbody>${[...S.holdings, ...S.sold].sort((a, b) => (a.buy_date < b.buy_date ? 1 : -1)).map((t) => `<tr><td>${esc(t.name)}（${GRADE[t.grade]}）</td><td>${esc(t.buy_date)}</td><td>${yen(t.cost)}</td><td>${t.sell_date ? '売却済み' : '保有中'}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">データなし</span>'}</div>`;
}

function viewConf() {
  const s = S.settings;
  const n = (id, label, val, hint = '') => `<div><label>${label}<input id="${id}" type="number" inputmode="decimal" min="0" value="${val}"></label>${hint ? `<div class="muted small">${hint}</div>` : ''}</div>`;
  return `
  <h2>設定</h2>
  <div class="box">
    <div class="two">${n('fPrincipal', '元金（円）', s.principal)}${n('fGoal', '利益の目標（円）', s.goal)}</div>
    <div class="two">${n('fTarget', '目標の利益率（%）', +(s.targetRoi * 100).toFixed(2))}${n('fTurn', '回転の目標（日）', s.turnDays)}</div>
    <div class="two">${n('fCap', '1枚の上限（元金の %）', +(s.maxPerCardPct * 100).toFixed(2), '元金を1度に入れすぎないための上限です。')}${n('fReserve', '準備金（元金の %）', +(s.reservePct * 100).toFixed(2), '何があっても使わない分。')}</div>
    <div class="two">${n('fBuffer', '予備資金（元金の %）', +(s.bufferPct * 100).toFixed(2), '値下げや急な出費に備える分。')}<div></div></div>
    <div class="two">${n('fWin', '実売を見る期間（日）', s.soldWindowDays)}${n('fFresh', '新しいと見る日数（日）', s.freshDays)}</div>
    ${Object.entries(s.channels).map(([k, v]) => `<h3>${esc(v.label)}</h3><div class="two">${n('fFee_' + k, '販売手数料（%）', +(v.feeRate * 100).toFixed(2))}${n('fShip_' + k, '送料（円）', v.shipping)}</div>`).join('')}
    <div class="muted small">手数料と送料の初めの値は仮です（メルカリ 10%・Yahoo!オークション 10%・送料 210円）。今の料金を自分で確かめて直してください。</div>
    <div class="row"><button class="main" data-act="saveconf">設定を保存する</button></div>
  </div>
  <h2>価格データについて</h2>
  <div class="box small">
    ${S.local && S.hasCatalog ? '<p><b>この版に入っている物:</b> カード名簿と海外相場の写し（TCGCSV＝米国 TCGplayer・米ドル）。写しを作った日の値で、リアルタイムではありません。新しくするには、PCで作り直した zip を落とし直します。</p><p><b>自動では取れない物:</b> メルカリ・Yahoo!オークションの実売価格、店舗の買取価格、PSA10 の価格。見た価格を「価格を足す」「まとめて足す」で入れます（取得元と日付つき）。</p><p><b>記録の置き場:</b> この端末のブラウザの中だけです。外へは送りません。ほかの端末とは別々なので、移す時は下の控えを使います。</p>' : S.local ? '<p><b>この版は価格を自動では取りません。</b> メルカリ・Yahoo!オークションの実売価格、出品価格、店舗の買取価格を、見たまま「価格を足す」で入れます（取得元と日付つき）。</p><p><b>記録の置き場:</b> この端末のブラウザの中だけです。外へは送りません。ほかの端末とは別々なので、移す時は下の控えを使います。</p>' : `<p><b>自動で取れる物:</b> 海外相場（TCGCSV＝米国 TCGplayer の市場価格・1日1回更新・米ドル）と為替（Frankfurter）。どちらも無料で鍵は要りません。</p>
    <p><b>自動では取れない物:</b> メルカリ・Yahoo!オークションの実売価格、店舗の買取価格、PSA10 の価格。規約に合う無料の取得元が見つかっていないので、見た価格を「価格を足す」で入れます（取得元と日付つき）。</p>`}
    <p><b>判断の決まり:</b> 仕入れの推奨は、国内の実売価格が直近${s.soldWindowDays}日に3件以上ある時だけ出します。${S.local ? '' : '海外相場は参考で、推奨の根拠にはしません。'}</p>
  </div>
  <h2>相場APIの接続</h2>
  <div class="box">${verifyHtml()}</div>
  <h2>サンプルと控え</h2>
  <div class="box"><div class="row"><button data-act="sample">サンプルを入れる</button><button data-act="clearsample">サンプルを消す</button><button data-act="export">控えを保存する</button>${S.local ? '<button data-act="import">控えから戻す</button>' : ''}</div>
  <div class="muted small">サンプルは作り物の値段です。紫の印が付き、資金・成績・推奨には入りません。</div>
  ${S.local ? '<div class="muted small">ブラウザの履歴やサイトのデータを消すと、記録も消えます。ときどき控えを保存してください。ホーム画面に足して使うと消えにくくなります。</div><input type="file" id="importFile" accept=".json,application/json" hidden>' : ''}</div>`;
}

function verifyHtml() {
  if (noApi()) return `<div>${apiTag()}</div><div class="muted small">自動で取った価格は 0件です。入っている価格は全部、手入力（とサンプル）です。</div>`;
  const v = S.update.verify, k = S.update.catalog;
  const got = v ? v.steps.reduce((a, s) => a + (s.ok && s.count ? s.count : 0), 0) : 0;
  return `<div>${apiTag()}</div>${window.BUILD ? `<div class="muted small">この版: ${esc(window.BUILD)}（作った日時・世界標準時）</div>` : ""}
    <div class="row"><button class="main" data-act="verify"${verifyBusy ? ' disabled' : ''}>${verifyBusy ? '確かめています…' : '接続を確かめる'}</button></div>
    ${v ? `<div class="kv"><span>取得元 <b>${esc(v.source)}</b></span><span>確かめた日時 <b>${when(v.checked_at)}</b></span></div>
    <div class="scroll"><table><thead><tr><th>確かめた事</th><th>状態</th><th>結果</th><th>時間</th></tr></thead><tbody>${v.steps.map((s) => `<tr><td>${esc(s.name)}<div class="muted small resp">${esc(s.url)}</div>${s.response ? `<div class="muted small resp">返事: ${esc(s.response)}</div>` : ''}</td><td><span class="tag ${s.ok ? (s.count === 0 ? 'caution' : 'recommend') : 'over'}">${s.ok ? (s.count === 0 ? '対象なし' : 'OK') : 'エラー'}</span></td><td class="left">${esc(s.summary)}</td><td>${s.ms}ms</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="kv">${S.local ? `<span>写しで読めたカード <b>${v ? got + '行' : '未確認'}</b></span>` : `<span>セット <b>${k.groups}件</b>（中身を取り込み済み ${k.groupsLoaded}件）</span><span>取得できたカード <b>${k.products}枚</b></span><span>うち価格つき <b>${k.priced}枚</b></span>`}<span>名簿とつないだ候補 <b>${k.linkedCards}件</b></span><span>自動で取った価格の記録 <b>${k.overseasPrices}件</b></span></div>
    <div class="muted small">${S.local ? 'この版は外の取得元には取りに行きません。同梱した写しを読むだけです。' : 'カードは、探したセットの分だけ取り込みます。'}自動で取れるのは海外相場だけで、国内の実売・店舗買取・出品は手入力です。</div>`;
}
let verifyBusy = false;

function render() {
  if (!S) return;
  const c = S.capital;
  $('#headline').textContent = `運用資金 ${Number(c.total).toLocaleString('ja-JP')}円／累計利益 ${Number(c.realized).toLocaleString('ja-JP')}円（${(Math.max(0, c.progress) * 100).toFixed(1)}%）`;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  const keep = {};
  document.querySelectorAll('#view input[id], #view select[id]').forEach((el) => { if (tab !== 'conf') keep[el.id] = el.value; });
  $('#view').innerHTML = { home: viewHome, cands: viewCands, calc: viewCalc, hold: viewHold, hist: viewHist, conf: viewConf }[tab]();
  for (const [id, v] of Object.entries(keep)) { const el = document.getElementById(id); if (el && el.tagName === 'INPUT') el.value = v; }
}

/* ---------- 操作 ---------- */
const channelOptions = () => Object.entries(S.settings.channels).map(([k, v]) => [k, v.label]);

async function saveTrade(body) {
  try {
    take(await api('POST', '/api/trades', body));
    say('仕入れを記録しました。');
  } catch (e) {
    if (e.status === 409 && e.data && e.data.needConfirm) {
      const ok = await ask('資金の決まりを超えます', [], 'それでも記録する', esc(e.message));
      if (ok) { await act(async () => take(await api('POST', '/api/trades', { ...body, force: true })), '仕入れを記録しました。'); }
    } else say(e.message, true);
  }
}

const actions = {
  filter() { F.q = $('#fq').value.trim(); render(); },
  unfilter() { F.q = ''; render(); $('#fq').value = ''; },
  async verify() {
    verifyBusy = true; render();
    const r = await act(() => api('POST', '/api/verify'));
    verifyBusy = false;
    if (r) { take(r); say(r.result.ok ? '相場APIにつながっています。' : '相場APIの確認で失敗がありました。', !r.result.ok); } else render();
  },
  async refresh() {
    say('海外相場を取りに行っています…');
    const r = await act(() => api('POST', '/api/refresh'));
    if (!r) return;
    take(r);
    const x = r.result;
    say(`取り直しました。新しく ${x.updated}件／変わらず ${x.unchanged}件／データなし ${x.nodata}件${x.errors.length ? '／失敗 ' + x.errors.length + '件' : ''}`, x.errors.length > 0);
  },
  async groups() {
    const g = $('#sGame').value;
    const r = await act(() => api('GET', `/api/catalog/groups?game=${g}`));
    if (r) { search.groups[g] = r.groups; search.game = g; render(); say(`セットを ${r.groups.length}件 読みました。`); }
  },
  async search() {
    search.game = $('#sGame').value; search.group = $('#sGroup').value; search.q = $('#sQ').value.trim();
    search.busy = true; render();
    const r = await act(() => api('GET', `/api/catalog/search?game=${search.game}&group=${encodeURIComponent(search.group)}&q=${encodeURIComponent(search.q)}`));
    search.busy = false;
    if (r) search.result = r;
    render();
  },
  async addfound(el) {
    const it = search.result.items[Number(el.dataset.i)];
    const grade = el.dataset.grade;
    const v = await ask(`${it.name}（${GRADE[grade]}）を候補に足す`, [{ name: 'plan_buy', label: '仕入れ予定価格（円・後でもよい）', type: 'number' }], '足す', grade === 'psa10' ? 'PSA10 の価格は自動では取れません。足した後に実売価格を入れてください。' : '');
    if (!v) return;
    await act(async () => take(await api('POST', '/api/cards', { game: search.game, name: it.name, number: it.number, grade, plan_buy: v.plan_buy, tcg_product_id: it.product_id, tcg_sub_type: it.sub_type })), '候補に足しました。');
  },
  async addmanual() {
    const v = await ask('カードを手で足す', [
      { name: 'game', label: 'ゲーム', type: 'select', options: [['pokemon', 'ポケモン'], ['onepiece', 'ワンピース']], value: search.game },
      { name: 'name', label: 'カード名' }, { name: 'number', label: '型番', placeholder: '例: OP07-119' },
      { name: 'grade', label: '状態', type: 'select', options: [['raw', '素体'], ['psa10', 'PSA10']] },
      { name: 'plan_buy', label: '仕入れ予定価格（円・後でもよい）', type: 'number' }], '足す');
    if (v) await act(async () => take(await api('POST', '/api/cards', v)), '候補に足しました。');
  },
  async price(el) {
    const v = await ask('価格を足す', [
      { name: 'kind', label: '価格の種類', type: 'select', options: [['sold', '実売価格（売れた値段）'], ['listing', '出品価格（今出ている値段）'], ['buyback', '店舗買取価格']] },
      { name: 'price', label: '価格（円）', type: 'number' },
      { name: 'source', label: '取得元（どこで見たか）', placeholder: '例: メルカリ／ヤフオク落札／店名' },
      { name: 'observed_at', label: 'その価格の日付', type: 'date', value: S.today },
      { name: 'source_url', label: 'ページの番地（任意）' }], '足す', '見た価格をそのまま入れます。推定の値は入れないでください。');
    if (v) await act(async () => take(await api('POST', '/api/prices', { ...v, card_id: Number(el.dataset.id) })), '価格を足しました。');
  },
  async bulk(el) {
    const v = await ask('価格をまとめて足す', [
      { name: 'kind', label: '価格の種類', type: 'select', options: [['sold', '実売価格（売れた値段）'], ['listing', '出品価格（今出ている値段）'], ['buyback', '店舗買取価格']] },
      { name: 'text', label: '値段（貼り付けてよい）', type: 'textarea', placeholder: '11,000円\n10,500円\n¥11,800', hint: '「円」か「¥」の付いた数字を拾います。付いていなければ、改行や空白で区切った数字を全部拾います。' },
      { name: 'source', label: '取得元（どこで見たか）', placeholder: '例: メルカリの売り切れ一覧' },
      { name: 'observed_at', label: 'その価格の日付（全部同じ日で入ります）', type: 'date', value: S.today }], '値段を拾う', '自分で開いたページの値段を写して貼ります。アプリがページを読みに行く事はありません。');
    if (!v) return;
    const body = { ...v, card_id: Number(el.dataset.id) };
    const pre = await act(() => api('POST', '/api/prices-bulk', { ...body, dry: true }));
    if (!pre) return;
    const ok = await ask(`${pre.parsed.length}件を足しますか`, [], '足す', esc(pre.parsed.map((p) => p.toLocaleString('ja-JP') + '円').join('、')));
    if (ok) await act(async () => take(await api('POST', '/api/prices-bulk', body)), `${pre.parsed.length}件を足しました。`);
  },
  async history(el) {
    const id = Number(el.dataset.id);
    const rows = S.prices.filter((p) => p.card_id === id);
    const dlg = $('#dlg'), form = $('#dlgForm');
    form.innerHTML = `<h3>価格の履歴（${rows.length}件）</h3><div class="scroll">${rows.length ? `<table><thead><tr><th>日付</th><th>種類</th><th>価格</th><th>取得元</th><th></th></tr></thead><tbody>${rows.map((p) => `<tr><td>${esc(p.observed_at)}${p.is_sample ? ' <span class="tag sample">サンプル</span>' : ''}</td><td>${KIND[p.kind]}</td><td>${yen(p.price_jpy)}${p.currency !== 'JPY' ? `<br><span class="muted small">$${p.price_orig}</span>` : ''}</td><td>${esc(p.source)}<br><span class="muted small">${p.origin === 'api' ? '自動' : p.origin === 'sample' ? 'サンプル' : '手入力'}・${when(p.fetched_at)}</span></td><td>${p.origin === 'manual' ? `<button type="button" class="danger" data-act="delprice" data-id="${p.id}">消す</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">データなし</span>'}</div><div class="row"><button type="button" id="dlgCancel">閉じる</button></div>`;
    $('#dlgCancel').onclick = () => dlg.close();
    dlg.showModal();
  },
  async delprice(el) { $('#dlg').close(); await act(async () => take(await api('DELETE', `/api/prices/${el.dataset.id}`)), '消しました。'); },
  async plan(el) {
    const c = S.ranking.find((r) => r.card.id === Number(el.dataset.id)).card;
    const v = await ask('仕入れ予定価格', [{ name: 'plan_buy', label: '仕入れ予定価格（円・空にすると出品の最安を使う）', type: 'number', value: c.plan_buy }]);
    if (v) await act(async () => take(await api('POST', `/api/cards/${c.id}`, v)), '変えました。');
  },
  async delcard(el) {
    const ok = await ask('この候補を外しますか', [], '外す', '入れた価格の履歴も一緒に消えます。売買の記録は残ります。');
    if (ok) await act(async () => take(await api('DELETE', `/api/cards/${el.dataset.id}`)), '外しました。');
  },
  async buy(el) {
    const r = S.ranking.find((x) => x.card.id === Number(el.dataset.id));
    const v = await ask(`仕入れを記録: ${r.card.name}`, [
      { name: 'buy_price', label: '仕入れ価格（円）', type: 'number', value: r.ev.buy },
      { name: 'buy_other', label: '仕入れの経費（送料など・円）', type: 'number', value: 0 },
      { name: 'buy_date', label: '仕入れ日', type: 'date', value: S.today },
      { name: 'buy_source', label: '仕入れ先' },
      { name: 'is_grading', label: 'これから PSA 鑑定に出す（14日回転の外で管理）', type: 'checkbox' }], '記録する');
    if (v) await saveTrade({ ...v, card_id: r.card.id });
  },
  async buyfree() {
    const v = await ask('仕入れを記録する', [
      { name: 'game', label: 'ゲーム', type: 'select', options: [['pokemon', 'ポケモン'], ['onepiece', 'ワンピース']] },
      { name: 'name', label: 'カード名' }, { name: 'number', label: '型番' },
      { name: 'grade', label: '状態', type: 'select', options: [['raw', '素体'], ['psa10', 'PSA10']] },
      { name: 'buy_price', label: '仕入れ価格（円）', type: 'number' },
      { name: 'buy_other', label: '仕入れの経費（送料など・円）', type: 'number', value: 0 },
      { name: 'buy_date', label: '仕入れ日', type: 'date', value: S.today },
      { name: 'buy_source', label: '仕入れ先' },
      { name: 'is_grading', label: 'これから PSA 鑑定に出す（14日回転の外で管理）', type: 'checkbox' }], '記録する');
    if (v) await saveTrade(v);
  },
  async list(el) {
    const h = S.holdings.find((x) => x.id === Number(el.dataset.id));
    const v = await ask(h.list_date ? '値段を変える' : '出品を記録する', [
      { name: 'channel', label: '売却先', type: 'select', options: channelOptions(), value: h.list_channel || 'mercari' },
      { name: 'price', label: '出品価格（円）', type: 'number', value: h.list_price },
      { name: 'date', label: '日付', type: 'date', value: S.today },
      ...(h.list_date ? [{ name: 'note', label: '変えた理由（任意）' }] : [])]);
    if (v) await act(async () => take(await api('POST', `/api/trades/${h.id}/list`, v)), '記録しました。');
  },
  async sell(el) {
    const h = S.holdings.find((x) => x.id === Number(el.dataset.id));
    const v = await ask(`売却を記録: ${h.name}`, [
      { name: 'channel', label: '売却先', type: 'select', options: channelOptions(), value: h.list_channel || 'mercari' },
      { name: 'price', label: '売却価格（円）', type: 'number', value: h.list_price },
      { name: 'date', label: '売却日', type: 'date', value: S.today },
      { name: 'fee', label: '販売手数料（円・空なら設定の率で計算）', type: 'number' },
      { name: 'shipping', label: '送料（円・空なら設定の値）', type: 'number' },
      { name: 'other', label: 'その他経費（円）', type: 'number', value: 0 }], '記録する');
    if (v) await act(async () => take(await api('POST', `/api/trades/${h.id}/sell`, v)), '売却を記録しました。');
  },
  async unsell(el) { await act(async () => take(await api('POST', `/api/trades/${el.dataset.id}/unsell`)), '保有中に戻しました。'); },
  async deltrade(el) {
    const ok = await ask('この仕入れの記録を消しますか', [], '消す', '消すと元に戻せません。');
    if (ok) await act(async () => take(await api('DELETE', `/api/trades/${el.dataset.id}`)), '消しました。');
  },
  async calc() {
    const t = $('#cTarget').value;
    const r = await act(() => api('POST', '/api/calc', { buy: $('#cBuy').value, sell: $('#cSell').value, channel: $('#cCh').value, shipping: $('#cShip').value, other: $('#cOther').value, targetRoi: t === '' ? '' : Number(t) / 100 }));
    if (r) { calcResult = r; const ch = $('#cCh').value; render(); $('#cCh').value = ch; }
  },
  async saveconf() {
    const num = (id) => Number($('#' + id).value);
    const body = { principal: num('fPrincipal'), goal: num('fGoal'), targetRoi: num('fTarget') / 100, turnDays: num('fTurn'), maxPerCardPct: num('fCap') / 100, reservePct: num('fReserve') / 100, bufferPct: num('fBuffer') / 100, soldWindowDays: num('fWin'), freshDays: num('fFresh'), channels: {} };
    for (const k of Object.keys(S.settings.channels)) body.channels[k] = { feeRate: num('fFee_' + k) / 100, shipping: num('fShip_' + k) };
    await act(async () => take(await api('POST', '/api/settings', body)), '設定を保存しました。');
  },
  async sample() { await act(async () => take(await api('POST', '/api/sample/load')), 'サンプルを入れました（紫の印）。'); },
  async clearsample() { await act(async () => take(await api('POST', '/api/sample/clear')), 'サンプルを消しました。'); },
  async export() {
    const r = await act(() => api('GET', '/api/export'));
    if (!r) return;
    const name = `card-hikae-${S.today}.json`;
    const json = JSON.stringify(r, null, 2);
    // iPhone・iPad では「共有」から ファイルに保存 を選べる。
    try {
      const file = new File([json], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  },
  import() { $('#importFile').value = ''; $('#importFile').click(); },
};

document.addEventListener('click', (ev) => {
  const tabBtn = ev.target.closest('#tabs button');
  if (tabBtn) { tab = tabBtn.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const segBtn = ev.target.closest('[data-seg]');
  if (segBtn) { F[segBtn.dataset.seg] = segBtn.dataset.val; render(); return; }
  const btn = ev.target.closest('[data-act]');
  if (btn && actions[btn.dataset.act]) actions[btn.dataset.act](btn);
});
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return;
  if (ev.target.id === 'fq') actions.filter();
  if (ev.target.id === 'sQ') actions.search();
});
document.addEventListener('change', async (ev) => {
  if (ev.target.id === 'importFile' && ev.target.files[0]) {
    let body;
    try { body = JSON.parse(await ev.target.files[0].text()); } catch { say('このファイルは読めませんでした。', true); return; }
    const n = (k) => (Array.isArray(body && body[k]) ? body[k].length : 0);
    const ok = await ask('控えから戻しますか', [], '戻す', `控えの中身: 候補 ${n('cards')}件・価格 ${n('prices')}件・売買 ${n('trades')}件（${esc(String((body && body.exported_at) || '').slice(0, 10))}）。<b>今この端末にある記録は、控えの中身に置き換わります。</b>`);
    if (ok) await act(async () => take(await api('POST', '/api/import', body)), '控えから戻しました。');
    return;
  }
  if (ev.target.id === 'sGame') { search.game = ev.target.value; search.group = ''; search.result = null; render(); if (!search.groups[search.game]) actions.groups(); }
});

(async function start() {
  const want = location.hash.slice(1);
  if (['home', 'cands', 'calc', 'hold', 'hist', 'conf'].includes(want)) tab = want;
  try { S = await api('GET', '/api/state'); render(); } catch (e) { $('#view').innerHTML = `<div class="alertbox">${esc(e.message)}</div>`; }
})();
