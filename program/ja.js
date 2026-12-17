'use strict';
// 日本語のカード名を、名簿（英語）で探せる言葉に置き換える。
// ポケモンの名前は辞書ファイル（build-catalog.js が PokeAPI から作る）。ワンピースは主なキャラだけ手で持つ。
const ONEPIECE = {
  ルフィ: 'Luffy', ゾロ: 'Zoro', ナミ: 'Nami', ウソップ: 'Usopp', サンジ: 'Sanji', チョッパー: 'Chopper', ロビン: 'Robin', フランキー: 'Franky', ブルック: 'Brook', ジンベエ: 'Jinbe',
  エース: 'Ace', サボ: 'Sabo', ロー: 'Law', キッド: 'Kid', キラー: 'Killer', シャンクス: 'Shanks', 白ひげ: 'Newgate', ニューゲート: 'Newgate', カイドウ: 'Kaido', ビッグマム: 'Linlin', リンリン: 'Linlin',
  黒ひげ: 'Teach', ティーチ: 'Teach', ハンコック: 'Hancock', ミホーク: 'Mihawk', クロコダイル: 'Crocodile', ドフラミンゴ: 'Doflamingo', ヤマト: 'Yamato', ウタ: 'Uta', ビビ: 'Vivi', キャロット: 'Carrot',
  ルッチ: 'Lucci', おでん: 'Oden', マルコ: 'Marco', バギー: 'Buggy', スモーカー: 'Smoker', コビー: 'Koby', ガープ: 'Garp', センゴク: 'Sengoku', 黄猿: 'Borsalino', ボルサリーノ: 'Borsalino',
  赤犬: 'Sakazuki', サカズキ: 'Sakazuki', 青キジ: 'Kuzan', クザン: 'Kuzan', カタクリ: 'Katakuri', ペローナ: 'Perona', レイジュ: 'Reiju', ロジャー: 'Roger', レイリー: 'Rayleigh', くま: 'Kuma',
  ボニー: 'Bonney', エネル: 'Enel', ベガパンク: 'Vegapunk', レベッカ: 'Rebecca', しらほし: 'Shirahoshi', ベポ: 'Bepo', たしぎ: 'Tashigi', ゼフ: 'Zeff', 日和: 'Hiyori', お玉: 'Tama',
  キング: 'King', クイーン: 'Queen', ジャック: 'Jack', イゾウ: 'Izo', ペル: 'Pell', コアラ: 'Koala', ドラゴン: 'Dragon', イワンコフ: 'Ivankov', モリア: 'Moria', マゼラン: 'Magellan',
  パラレル: 'Parallel', コミパラ: 'Manga', スペシャル: 'SP', 宝箱: 'Treasure',
};

const kata = (s) => s.replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

// 返事: q = 置き換えた後の探す言葉、unknown = 辞書に無かった日本語、changed = 置き換えた組
function translate(text, dict) {
  const src = String(text || '').normalize('NFKC');
  const keys = Object.keys(dict || {}).sort((a, b) => b.length - a.length);
  const kdict = {};
  for (const k of keys) kdict[kata(k)] = dict[k];
  const kkeys = Object.keys(kdict).sort((a, b) => b.length - a.length);
  const out = [], unknown = [], changed = [];
  for (const tok of src.split(/\s+/).filter(Boolean)) {
    if (!/[^\x00-\x7F]/.test(tok)) { out.push(tok); continue; }
    const t = kata(tok);
    let i = 0, ascii = '', other = '';
    const flush = () => {
      if (ascii) { out.push(ascii); ascii = ''; }
      if (other) { out.push(other); unknown.push(other); other = ''; }
    };
    while (i < t.length) {
      const hit = kkeys.find((k) => t.startsWith(k, i));
      if (hit) { flush(); out.push(kdict[hit]); changed.push([tok.slice(i, i + hit.length), kdict[hit]]); i += hit.length; continue; }
      const ch = t[i];
      if (/[\x00-\x7F]/.test(ch)) { if (other) flush(); ascii += ch; } else { if (ascii) flush(); other += tok[i]; }
      i++;
    }
    flush();
  }
  return { q: out.join(' '), unknown, changed };
}

module.exports = { translate, ONEPIECE };
