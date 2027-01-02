'use strict';
// 場所の検索。施設の名前、住所（〇丁目〇番〇号）、地番から探し、地図をそこへ動かす。
// データは kensaku/ の5つで、.claude/tools/kensaku/ で作る。検索のボタンを押したときに読む。
//   shisetsu.json＝施設（jusho＝住所の番号、daitai＝おおよその位置のもの）　machi.json＝町の目次　banchi.bin＝番地の位置（探す町の分だけ読む）　yomi.json＝漢字の読み
//   ban.json＝番地の一覧に抜けている「番」の位置と、住所の分かっている施設
// 探す言葉は、このサイトの中で調べる。見つからないときだけ、国土地理院の住所検索に送る。

// ---------- 言葉をそろえる ----------
const FIND_OLD = Object.fromEntries('槙槇 髙高 﨑崎 碕崎 澤沢 邊辺 邉辺 國国 學学 會会 濱浜 龍竜 瀧滝 嶋島 嶌島 舘館 廣広 櫻桜 齋斎 斉斎 萬万 壽寿 圓円 鐵鉄 實実 曾曽 觀観 藏蔵 眞真 惠恵 榮栄 淺浅 條条 鹽塩 佛仏 豐豊 靜静 戶戸 縣県 區区 驛駅 縄縄 籠篭 峯峰 埼崎 嶽岳 菴庵 栁柳 桒桑 冨富 隆隆 莊荘 狹狭 彌弥 瀨瀬 德徳 雞鶏 麵麺'.split(' ').map((x) => [x[0], x[1]]));
const FIND_SMALL = Object.fromEntries([...'ぁぃぅぇぉっゃゅょゎゐゑをゔぢづ'].map((c, i) => [c, 'あいうえおつやゆよわいえおぶじず'[i]]));
const FIND_CLEAR = Object.fromEntries([...'がぎぐげござじずぜぞだでどばびぶべぼぱぴぷぺぽ'].map((c, i) => [c, 'かきくけこさしすせそたてとはひふへほはひふへほ'[i]]));
const KANJI = '一-鿿々〇';
// 表記の違いをなくす：全角・半角、カタカナ・ひらがな、小さい字、「ー」、記号、古い漢字。
// 「緑ケ丘」「緑ヶ丘」「緑が丘」のような、漢字の間の ケ・ヶ・が は、同じ字として扱う
function findFold(s) {
  return String(s).normalize('NFKC').toLowerCase()
    .replace(/./gu, (c) => FIND_OLD[c] || c)
    .replace(new RegExp(`([${KANJI}ぁ-ん])[ケヶヵガけが](?=[${KANJI}])`, 'g'), '$1が')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[ゕゖ]/g, 'が')
    .replace(/[ぁぃぅぇぉっゃゅょゎゐゑをゔぢづ]/g, (c) => FIND_SMALL[c])
    .replace(/[^\p{L}\p{N}々〇]|[ー゛゜]/gu, '')
    .replace(/高等学校/g, '高校').replace(/珈琲/g, 'こひ').replace(/倶楽部/g, 'くらぶ');
}
// 読みを比べるときは、濁点もなくす（kanji.py の fold と同じ）
const findSound = (s) => findFold(s).replace(/[ぁ-ん]/g, (c) => FIND_CLEAR[c] || c);

// 店などの略称・通称。左の書き方を、右の名前に直して探す
const FIND_NAMES = `ファミマ|ファミリマ=ファミリーマート マクド|マック|マクナル=マクドナルド セブンイレブン|セブイレ|セブン|7-11|711=セブンイレブン スタバ=スターバックス ケンタッキー|ケンタ|kfc=ケンタッキー
 ミスド=ミスタードーナツ モスバーガー|モス=モスバーガー サイゼリヤ|サイゼリア|サイゼ=サイゼリヤ ココイチ|ココ壱番屋|ココ壱|coco壱番屋|coco壱=coco壱番屋 びくドン|びくドン=びっくりドンキー ドンキホーテ|ドンキ|メガドンキ=ドンキホーテ
 ヤマダデンキ|ヤマダ電機|ヤマダ電気|ヤマダ電器=ヤマダデンキ ケーズデンキ|ケーズ電気|ケーズ電機|ケーズ電器|ケーズ=ケーズデンキ ジョーシン|上新電機|上新=ジョーシン マツモトキヨシ|マツキヨ=マツモトキヨシ
 エネオス|eneos=エネオス アポロステーション|apollostation|出光=出光 業務スーパー|業スー=業務スーパー 吉野家|吉牛=吉野家 丸亀製麺|丸亀=丸亀製麺 餃子の王将|餃王=餃子の王将 ららぽーと|ららぽ=ららぽーと セカンドストリート|セカスト=セカンドストリート
 ブックオフ|bookoff=ブックオフ ハードオフ|hardoff=ハードオフ ツタヤ|tsutaya=ツタヤ ゲオ|geo=ゲオ ユニクロ|uniqlo=ユニクロ ジーユー|gu=ジーユー コープ|coop|生協=コープ 農協=ja 三井住友銀行|smbc=三井住友銀行 三菱ufj銀行|ufj=三菱ufj銀行 ゆうちょ銀行|ゆうちょ=郵便局
 コメダコーヒー|コメダ=コメダ スシロー|すしろー=スシロー しゃぶしゃぶ葉|しゃぶ葉=しゃぶ葉 ロイヤルホームセンター|ロイホ=ロイヤルホームセンター コインランドリー|ランドリー=ランドリー ニトリ|nitori=ニトリ コストコ|costco=コストコ 桃山学院大学|桃山学院|桃大=桃山学院大学
 スーパーセンターオークワ|オークワ=オークワ 上下水道局|水道局=水道局 運転免許試験場|免許試験場|免許センター=免許試験場 市民病院=市民病院 国立病院=国立病院`
  .split(/\s+/).filter(Boolean).map((x) => { const [from, to] = x.split('='); return [from.split('|').map(findFold).sort((a, b) => b.length - a.length), findFold(to)]; });
const FIND_NAME_RE = new RegExp(FIND_NAMES.flatMap(([from]) => from).sort((a, b) => b.length - a.length).join('|'), 'g');
const FIND_NAME_TO = new Map(FIND_NAMES.flatMap(([from, to]) => from.map((f) => [f, to])));
// 短い略称は、ほかの言葉の一部にもなる（「まつく」など）ので、言葉の始めか終わりにあるときだけ直す
const findNames = (f) => f.replace(FIND_NAME_RE, (m, at) => (m.length > 3 || at === 0 || at + m.length === f.length || FIND_NAME_TO.get(m).startsWith(m) ? FIND_NAME_TO.get(m) : m));

const FIND_CITY = { 6: '河内長野市', 9: '和泉市' };
const FIND_ORG = /^(大阪府立|[一-鿿]{2,3}市立|市立|府立|県立|市営|公立|独立行政法人国立病院機構|(医療|社会|社会福祉|学校|宗教|財団|社団)法人[一-鿿]{0,4}会?|株式会社|有限会社|\(株\)|(株)|㈱|(有)|㈲|道の駅)[\s　]*/;
const findCore = (s) => {
  let t = s.normalize('NFKC');
  for (let i = 0; i < 3; i++) { const u = t.replace(FIND_ORG, ''); if (u === t || u.length < 2) break; t = u; }
  return t.replace(/[\s　]*(株式会社|有限会社|\(株\))$/, '');
};

// ---------- データを読む ----------
const FIND_DIR = 'kensaku/';
const finder = { job: null, items: [], kinds: [], towns: [], kanji: null, words: null, area: null, chunks: new Map(), whole: null };
const findJson = async (path) => {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};
// 1つの施設を、探しやすい形にする
function findItem(name, yomi, kind, place, y, x, alias = [], rings = []) {
  const full = findNames(findFold(name));
  const keys = [...new Set([findNames(findFold(findCore(name))), full, ...alias.map((a) => findNames(findFold(a)))])];
  // 「〇〇 △△店」の〇〇だけで探したときも、同じ名前とみなす
  const chain = / .*(店|SS|号館?)$/.test(name) ? findNames(findFold(name.split(' ')[0])) : '';
  const sound = findSound(yomi || name);
  const short = sound.replace(/^(おおさかふりつ|かわちなかのしりつ|いすみしりつ|しりつ|ふりつ)/, ''); // 「市立」などを除いた読み
  const stem = kind.label === '学校' ? short.replace(/(しよう|ちゆう|しようちゆう|こうとう)かつこう$|かくえん$/, '') : '';
  return { name, keys, chain, stem, sounds: [...new Set([sound, short, ...alias.map(findSound)])], kind, place, lat: 34 + y / 1e5, lng: 135 + x / 1e5, y, x, rings };
}
async function loadFinder() {
  finder.job ||= (async () => {
    const [shop, machi, yomi, ban, ...area] = await Promise.all([findJson(`${FIND_DIR}shisetsu.json`), findJson(`${FIND_DIR}machi.json`), findJson(`${FIND_DIR}yomi.json`), findJson(`${FIND_DIR}ban.json`),
      ...['27216', '27219'].map((c) => findJson(`kyokai/${c}.json`))]);
    finder.kinds = shop.kinds.map(([label, words, weight]) => ({ label, weight, words: words.split(' ').filter(Boolean).map(findFold) }));
    const about = new Set(shop.daitai); // おおよその位置しか分からない施設
    finder.items = shop.items.map(([name, y, k, p, lat, lng, alias, ...rings], i) => {
      const place = shop.places[p];
      const inCity = FIND_CITY[place[0]];
      const item = findItem(name, y, finder.kinds[k], { city: inCity || '', text: inCity ? place.slice(1) : place }, lat, lng, alias, rings);
      item.jusho = shop.jusho?.[i] || ''; // 「1-1 〇〇ビル2階」のような、町名のあとの住所
      item.about = about.has(i);
      return item;
    });
    finder.ban = ban.ban;
    finder.owners = new Map(Object.entries(ban.nushi).map(([k, name]) => [k, finder.items.find((it) => it.name === name)]).filter(([, it]) => it));
    finder.machi = machi;
    finder.towns = machi.towns.map(([city, name, y, at, size, y0, x0]) => {
      const m = name.match(/^(.*?)([一二三四五六七八九十]+)丁目$/);
      const base = m ? m[1] : name;
      return { city, name, base, chome: m ? findNumber(m[2]) : 0, key: findFold(base), sound: findSound(y), at, size, y0, x0 };
    });
    finder.kanji = new Map();
    for (const [y, list] of Object.entries(yomi.kanji)) {
      for (const k of list) {
        if (!finder.kanji.has(k)) finder.kanji.set(k, new Set());
        finder.kanji.get(k).add(y);
        if (y.length > 1 && /[くちつき]$/.test(y)) finder.kanji.get(k).add(`${y.slice(0, -1)}つ`); // 「がく」→「がっ」
      }
    }
    finder.words = Object.entries(yomi.words).map(([w, y]) => [findFold(w), y]);
    finder.area = new Map();
    [6, 9].forEach((city, i) => { for (const [t, ...rings] of area[i]) { const k = city + t.replaceAll('ヶ', 'ケ'); finder.area.set(k, [...(finder.area.get(k) || []), ...rings]); } }); // 飛び地のある町は、2つ以上に分かれている
    finder.extra = findExtra();
  })();
  finder.job.catch(() => { finder.job = null; }); // 次のときに読み直す
  return finder.job;
}
// 写真の目印の一覧（meyasu.js）の、仲間内での呼び方と、地点・カメラの名前でも探せるようにする
const FIND_EXTRA_ALIAS = { '南花台小・中': ['南花台小学校', '南花台中学校'], 南松尾はつが野学園: ['南松尾中学校', '南松尾小学校', 'はつが野中学校', 'はつが野小学校', 'はつが野学園'] };
function findExtra() {
  const marks = typeof MARKS === 'undefined' ? [] : MARKS;
  const label = (n, rank) => (/バス停$/.test(n) ? ['バス停', 0] : /交差点$/.test(n) ? ['交差点', 0] : /駅$/.test(n) ? ['駅', 2] : /橋$/.test(n) ? ['橋', 0] : /(学校|小|中|学園)$/.test(n) ? ['学校', 2] : ['目印', rank < 4 ? 1 : 0]);
  const at = (p) => [Math.round((p.lat - 34) * 1e5), Math.round((p.lng - 135) * 1e5)];
  const make = (name, p, [text, weight], alias) => {
    const kind = finder.kinds.find((k) => k.label === text) || { label: text, weight, words: [] };
    return findItem(name, '', { ...kind, weight }, null, ...at(p), alias);
  };
  const long = (n) => n.replace(/小$/, '小学校').replace(/中$/, '中学校').replace(/小跡地$/, '小学校跡地');
  const cams = typeof CAMERAS === 'undefined' ? [] : [...SPOTS.map((s) => [s, '地点']), ...CAMERAS.map((c) => [c, 'カメラ'])].filter(([c]) => c.lat != null);
  return [...marks.map((m) => make(m.name, m, label(m.name, m.rank), [...(FIND_EXTRA_ALIAS[m.name] || []), long(m.name)])),
    ...cams.map(([c, text]) => make(c.name, c, [text, 0]))];
}
// 地域ニュースの店なども探せるようにする
async function findNews() {
  try {
    const data = await findJson('news.json');
    const today = typeof newsToday === 'function' ? newsToday() : ''; // 載せる期間を過ぎたものは、地図と同じく出さない
    return data.items.filter((x) => x.until >= today && !x.rough && x.lat && x.kind !== 'close').map((x) => findItem(x.name, '', { label: x.kind === 'open' ? `地域ニュース（${x.label}）` : '地域ニュース', weight: 1, words: [] }, null, Math.round((x.lat - 34) * 1e5), Math.round((x.lng - 135) * 1e5), x.place && x.place !== x.name ? [x.place] : []));
  } catch { return []; } // なくても、ほかの検索はできる
}
// いまの場所の町名
function findPlace(item) {
  if (item.place) return item.place;
  for (const [key, rings] of finder.area) if (findInside(item.y, item.x, rings)) return (item.place = { city: FIND_CITY[key[0]], text: key.slice(1) });
  return (item.place = { city: '', text: '' });
}
function findInside(y, x, rings) {
  let inside = false;
  for (const r of rings) for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if ((r[i] > y) !== (r[j] > y) && x < (r[j + 1] - r[i + 1]) * (y - r[i]) / (r[j] - r[i]) + r[i + 1]) inside = !inside;
  return inside;
}
// 施設の形（中心からの差の並び）を、[緯度, 経度, …]（10万倍）の輪にする
const findRings = (item) => item.rings.map((f) => { let [y, x] = [item.y, item.x]; return f.map((v, i) => (i % 2 ? (x += v) : (y += v))); });

// ---------- 読みで比べる ----------
// 探す言葉の読み方の組み合わせのどれかが、読み y の from 文字目から続いているか。続いていれば、終わりの位置の一覧を返す
function findReader(query) {
  const q = findSound(query);
  const steps = [...q].map((c, i) => {
    const list = finder.words.filter(([w]) => q.startsWith(w, i)).map(([w, y]) => [w.length, y]);
    for (const y of finder.kanji.get(c) || (/[一-鿿]/.test(c) ? [] : [c])) list.push([1, y]);
    return list;
  });
  return (y, from) => {
    let at = new Map([[0, new Set([from])]]);
    for (let i = 0; i < steps.length; i++) {
      for (const p of at.get(i) || []) for (const [n, s] of steps[i]) if (y.startsWith(s, p)) { if (!at.has(i + n)) at.set(i + n, new Set()); at.get(i + n).add(p + s.length); }
    }
    return [...(at.get(steps.length) || [])];
  };
}

// ---------- 施設を探す ----------
const FIND_GROUPS = { '100均': ['だいそ', 'せりあ', 'きやんどう', 'わつつ'], '100円しよつぷ': ['だいそ', 'せりあ', 'きやんどう', 'わつつ'] };
const FIND_SCHOOL = { 小: '小学校', 中: '中学校', 高: '高校', 大: '大学', 幼: '幼稚園', 保: '保育', 短大: '短期大学', 小学: '小学校', 中学: '中学校' };
const findSub = (q, s) => { // 略した言葉（文字の順に含まれるか）。離れ具合を返す。含まれなければ -1
  let p = -1; let first = -1;
  for (const c of q) { p = s.indexOf(c, p + 1); if (p < 0) return -1; if (first < 0) first = p; }
  return first * 2 + (p - first + 1 - q.length);
};
function findNear1(a, b) { // 1文字だけ違う（抜け・余りも含む）
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1);
}
// 「高向 ファミマ」「南花台のコンビニ」のように、名前・町名・種類の言葉を組み合わせたもの。全部使えたら、使った数を返す
function findCover(q, names, others, left = 3, named = false) {
  if (!q || /^(店|てん|前|まえ|近く|ちかく|付近|周辺)$/.test(q)) return named ? 3 - left : 0;
  if (!left) return 0;
  const s = /^[のにあ]/.test(q) && left < 3 ? q.replace(/^(の|にある|にあ)/, '') : q;
  for (let n = s.length; n >= 2; n--) {
    const part = s.slice(0, n);
    const isName = names.some((k) => k.includes(part));
    if (isName || others.some((k) => k.includes(part))) { const r = findCover(s.slice(n), names, others, left - 1, named || isName); if (r) return r; }
  }
  return 0;
}
function findFacilities(text, extra) {
  const q = findNames(findFold(text));
  if (!q) return [];
  const raw = findFold(text);
  const tokens = text.normalize('NFKC').trim().split(/\s+/).map((t) => findNames(findFold(t))).filter(Boolean);
  const reader = findReader(text);
  const qs = findSound(text);
  if (/^\d+$/.test(q)) return []; // 番号だけでは、場所が分からない
  const station = /駅$/.test(q) && q.length > 2 ? q.slice(0, -1) : '';
  const school = q.match(/^(.+?)(短大|小学|中学|[小中高大幼保])$/);
  const schoolKey = school && [school[1], FIND_SCHOOL[school[2]]];
  const schoolReader = schoolKey && findReader(schoolKey[0]); // 「牧尾中」→「まきお」の中学校
  const group = FIND_GROUPS[q];
  const category = Boolean(group) || finder.kinds.some((k) => k.words.includes(q));
  const short = /^[a-z]{2,3}$/.test(q) ? new RegExp(`(^|[^a-z])${q}($|[^a-z])`) : null; // 「JA」「au」など。別の単語の一部（MUJA の ja）には当てない
  const score = (it) => {
    let best = 0;
    if (group ? it.keys.some((k) => group.some((g) => k.startsWith(g))) : category && it.kind.words.includes(q)) best = 98;
    const isStation = it.kind.label === '駅';
    for (const k of it.keys) {
      if (k === q || k === raw) return 100;
      if (isStation && (k === `${q}駅` || (station && k.replace(/町?駅$/, '') === station))) return 98; // 「和泉中央」「三日市駅」
      if (it.chain === q) best = Math.max(best, 99);
      if (short && !short.test(k)) { if (k.startsWith(q)) best = Math.max(best, 70); continue; }
      if (k.startsWith(q)) best = Math.max(best, /^(駅|駅前|店|本館|前)$/.test(k.slice(q.length)) ? 90 : 84);
      else if (q.length > 1 && k.includes(q)) best = Math.max(best, k.endsWith(q) ? (it.kind.weight === 2 ? 86 : 80) : 76);
      if (schoolKey && k.includes(schoolKey[1])) {
        const head = k.slice(0, k.indexOf(schoolKey[1]));
        if (head === schoolKey[0]) return /跡/.test(k) ? 88 : 100;
        if (head.startsWith(schoolKey[0])) best = Math.max(best, 94);
        else if (head.endsWith(schoolKey[0])) best = Math.max(best, 90);
        else { const g = findSub(schoolKey[0], head); if (g >= 0) best = Math.max(best, 86 - Math.min(g, 9)); }
      }
    }
    if (best >= 76) return best;
    const others = [findFold(it.place?.text || ''), findFold(it.place?.city || ''), ...it.kind.words];
    if (tokens.length > 1) {
      const hit = tokens.filter((t) => it.keys.some((k) => k.includes(t))).length;
      if (tokens.every((t) => it.keys.some((k) => k.includes(t)) || others.some((k) => k.includes(t)))) best = Math.max(best, 78 + hit);
    }
    if (best < 74 && q.length >= 4) { const n = findCover(q, [...it.keys, ...it.kind.words], others); if (n) best = Math.max(best, 77 - n); }
    if (best < 70 && q.length > 1 && !short) for (const k of it.keys) { const g = findSub(q, k); if (g >= 0) best = Math.max(best, 72 - Math.min(g * 2, 30) - (k.endsWith(q.at(-1)) ? 0 : 3)); }
    // 読みが同じ（漢字の書き間違い、ひらがなで入れたとき）
    if (schoolReader && it.stem && it.keys.some((k) => k.includes(schoolKey[1])) && schoolReader(it.stem, 0).includes(it.stem.length)) best = Math.max(best, 96);
    for (const s of it.sounds) {
      const end = reader(s, 0);
      if (end.includes(s.length)) best = Math.max(best, 92);
      else if (end.length) best = Math.max(best, qs.length > 1 ? 80 : 60);
      else if (best < 66 && qs.length > 2) for (let i = 1; i < s.length - 2; i++) { const e = reader(s, i); if (e.some((x) => x - i >= 4)) { best = Math.max(best, e.includes(s.length) ? 74 : 66); break; } }
    }
    if (best < 60 && q.length >= 4 && it.keys.some((k) => findNear1(q, k))) best = 62;
    if (best < 60 && qs.length >= 5 && it.sounds.some((s) => findNear1(qs, s))) best = 60;
    return best;
  };
  const list = [];
  for (const it of [...finder.items, ...finder.extra, ...extra]) {
    let n = score(it);
    if (n < 45) continue;
    const place = findPlace(it);
    if (!category) n += it.kind.weight === 0 && !it.kind.words.some((w) => q.includes(w)) ? -14 : it.kind.weight === 2 && n < 98 ? 2 : 0;
    if (!place.city) n -= 10;
    if (n >= 45) list.push({ it, score: n });
  }
  list.sort((a, b) => b.score - a.score || b.it.rings.length - a.it.rings.length);
  // 同じ場所の、同じものを指す名前を1つにする
  const kept = [];
  for (const a of list) {
    const same = kept.find((b) => {
      const d = findMeters(a.it, b.it);
      if (d > 1500) return false;
      const [k, l] = [a.it.keys, b.it.keys];
      if (k.some((x) => l.includes(x))) return d < 250 || (d < 450 && a.it.kind.label === b.it.kind.label) || findInside(a.it.y, a.it.x, findRings(b.it)) || findInside(b.it.y, b.it.x, findRings(a.it));
      if (a.it.jusho && b.it.jusho) return false; // 住所の分かっている施設どうしは、名前が似ていても別のもの（〇〇病院と〇〇病院訪問看護など）
      return d < 130 && k.some((x) => l.some((y) => x.length > 1 && y.length > 1 && (x.includes(y) || y.includes(x) || ([a, b].some((v) => v.it.kind.label === '目印') && (findSub(x, y) >= 0 || findSub(y, x) >= 0)))));
    });
    if (!same) { kept.push(a); continue; }
    if (same.it.kind.label === '目印' && a.it.kind.label !== '目印' && a.score >= same.score - 1) same.it = a.it; // 種類の分かるほうを残す
    else if (!same.it.name.includes(' ') && a.it.chain && a.it.name.startsWith(`${same.it.name} `)) same.it = a.it;
  }
  return kept;
}
const findMeters = (a, b) => Math.hypot((a.y - b.y) * 1.109, (a.x - b.x) * 0.918);

// ---------- 住所・地番を探す ----------
const FIND_NUM = '〇一二三四五六七八九';
function findNumber(s) { // 「二十三」「二三」→ 23
  if (/^\d+$/.test(s)) return Number(s);
  if (!/[十百]/.test(s)) return Number([...s].map((c) => FIND_NUM.indexOf(c)).join(''));
  let [sum, n] = [0, 0];
  for (const c of s) { if (c === '百' || c === '十') { sum += (n || 1) * (c === '百' ? 100 : 10); n = 0; } else n = FIND_NUM.indexOf(c); }
  return sum + n;
}
// 「原町一丁目1番1号」「原町1-1-1」などを、町名・丁目・番号に分ける
function findSplit(text) {
  let s = text.normalize('NFKC').replace(/\s+/g, '').replace(/^〒?\d{3}-?\d{4}(?=\D)/, '').replace(/^(日本)?(大阪府)?/, '');
  const city = s.match(/^(河内長野市|和泉市)(?=.)/)?.[1];
  if (city) s = s.slice(city.length);
  s = s.replace(/^大?字/, '').replace(/(付近|周辺|あたり|辺り)$/, '').replace(/([\d〇一二三四五六七八九十百目番地号甲乙丙丁])([ー―‐‑–—−－〜~]+)/g, (_, c, m) => c + '-'.repeat(m.length));
  const N = '[\\d〇一二三四五六七八九十百]+';
  const m = s.match(new RegExp(`^(.+?)((?:${N}|丁目|丁|番地|番|号|地|の|ノ|之|-|[甲乙丙])*)$`));
  if (!m) return null;
  let [, head, tail] = m;
  if (tail && !new RegExp(N).test(tail)) { head += tail; tail = ''; }
  const flags = { banchi: /番地|地番/.test(tail), go: /号|番\d/.test(tail), ban: /番$/.test(tail) };
  tail = tail.replace(new RegExp(N, 'g'), (x) => findNumber(x));
  const chome = tail.match(/^(\d+)丁目?/);
  if (chome) tail = tail.slice(chome[0].length);
  const rest = tail.replace(/番地|[番号地のノ之]/g, '-').replace(/([甲乙丙])/g, '-$1-').replace(/^-+|-+$/g, '');
  return { city: city && (city === '和泉市' ? 9 : 6), head, chome: chome ? Number(chome[1]) : 0, rest: /番地|[番号地のノ之甲乙丙]/.test(tail) ? rest.replace(/-{2,}/g, '-') : rest, flags };
}
async function findChunk(town) {
  if (!finder.chunks.has(town.at)) {
    const job = (async () => {
      const url = FIND_DIR + finder.machi.file;
      let buf = finder.whole && new Uint8Array(await finder.whole, town.at, town.size);
      if (!buf) {
        const res = await fetch(url, { headers: { Range: `bytes=${town.at}-${town.at + town.size - 1}` } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (res.status === 206) buf = new Uint8Array(await res.arrayBuffer());
        else { finder.whole ||= res.arrayBuffer(); buf = new Uint8Array(await finder.whole, town.at, town.size); } // 一部だけを返せないサーバー
      }
      const parse = (part) => {
        const map = new Map(); let main = '';
        for (const row of part ? part.split(';') : []) {
          const [n, dy, dx, cells] = row.split(',');
          const no = n[0] === '-' ? main + n : n;
          main = no.split('-')[0];
          map.set(no, { y: town.y0 + Number(dy), x: town.x0 + Number(dx), cells: cells ? cells.split('.').map(Number) : null });
        }
        return map;
      };
      const [j, c] = new TextDecoder().decode(buf).split('|');
      return { j: parse(j), c: parse(c) };
    })();
    job.catch(() => finder.chunks.delete(town.at));
    finder.chunks.set(town.at, job);
  }
  return finder.chunks.get(town.at);
}
const findTight = (s) => s.replace(/-+/g, '-');
// 町の名前から、町（〇丁目を含む）を探す。sound は、読みで探したかどうか
function findTowns(head, city) {
  const h = findFold(head);
  const cut = (k) => (k.length > 2 ? k.replace(/町$/, '') : k);
  const inCity = finder.towns.filter((t) => !city || t.city === city);
  let list = inCity.filter((t) => t.key === h);
  if (!list.length) list = inCity.filter((t) => cut(t.key) === cut(h) && h.length > 1);
  // 「緑ケ丘」で「緑ケ丘北町・中町・南町」、「片添」で「東片添町」なども出せるようにする
  const family = h.length < 2 ? [] : inCity.filter((t) => !list.includes(t) && (t.key.startsWith(cut(h)) && /^町?[東西南北中]町?$/.test(t.key.slice(cut(h).length)) || t.key.endsWith(h) && /^[東西南北中]$/.test(t.key.slice(0, -h.length)) || cut(t.key).endsWith(cut(h)) && /^[東西南北中]$/.test(cut(t.key).slice(0, -cut(h).length))));
  if (list.length || family.length) return { list, family, sound: false };
  if (h.length < 2) return null;
  const reader = findReader(head);
  const near = (t) => { const e = reader(t.sound, 0); return e.includes(t.sound.length) || e.includes(t.sound.replace(/(ちょう|ちよう|まち)$/, '').length); };
  list = inCity.filter(near);
  return list.length ? { list, family: [], sound: true } : null;
}
const findTownRings = (t) => finder.area.get(t.city + t.name) || null;
async function findTownArea(towns, title, note = '') {
  const rings = []; const points = [];
  for (const t of towns) {
    const r = findTownRings(t);
    if (r) rings.push(r); else { const d = await findChunk(t); points.push(...d.j.values(), ...d.c.values()); }
  }
  return { title, sub: FIND_CITY[towns[0].city], area: { rings, points }, note };
}
// 「番」の位置だけが分かっているとき（ban.json）の、まわりを囲む丸
function findCircles([radius, ...at]) {
  const rings = [];
  for (let i = 0; i < at.length; i += 2) {
    const ring = [];
    for (let k = 0; k < 24; k++) { const w = k * Math.PI / 12; ring.push(at[i] + Math.sin(w) * radius / 1.109, at[i + 1] + Math.cos(w) * radius / 0.918); }
    rings.push(ring);
  }
  return rings;
}
// 住所の結果を返す。{ hits: [いちばんの結果], others: [ほかの読み方] }。町が見つからなければ null
async function findAddress(text) {
  const a = findSplit(text);
  if (!a) return null;
  const found = findTowns(a.head, a.city);
  if (!found) return null;
  const groups = [...found.list.reduce((m, t) => m.set(t.city + t.base, [...(m.get(t.city + t.base) || []), t]), new Map()).values()];
  const hits = []; // own＝書いたとおりの町（と丁目）で見つかったもの（市の番号）　kin＝名前の近い町のもの（市の番号）
  const later = [];
  const kin = [...found.family.reduce((m, t) => m.set(t.city, [...(m.get(t.city) || []), t]), new Map()).values()]; // 市ごとの、名前の近い町
  if (!a.rest && !a.chome) {
    for (const towns of kin) hits.push({ score: groups.some((g) => g[0].city === towns[0].city) ? 60 : 95, make: () => findTownArea(towns, a.head + `（${[...new Set(towns.map((t) => t.base))].join('・')}）`) });
  } else if (kin.length && a.rest) groups.push(...kin.map((towns) => Object.assign([...towns], { kin: towns[0].city })));
  for (const group of groups) {
    const chomes = group.filter((t) => t.chome);
    const plain = group.filter((t) => !t.chome);
    const nums = a.rest ? a.rest.split('-') : [];
    const ways = []; // [町の一覧, 番号]
    if (group.kin) ways.push([group, a.chome ? `${a.chome}-${a.rest}` : a.rest, true]);
    else if (a.chome) ways.push([chomes.filter((t) => t.chome === a.chome), a.rest]);
    else if (!a.rest) ways.push([group, '']);
    else {
      const t = chomes.filter((x) => String(x.chome) === nums[0]);
      if (t.length) ways.push([t, a.rest.replace(/^\d+-*/, '')]);
      if (plain.length) ways.push([plain, a.rest]);
      if (chomes.length && Number(nums[0]) > 0) ways.push([chomes.filter((x) => !t.includes(x)).concat(t), a.rest, true]);
    }
    const { kin } = group;
    for (const [towns, rest, wide] of ways) {
      if (!towns.length) continue;
      const base = towns.length > 1 ? towns[0].base : towns[0].name;
      if (!rest) { hits.push({ score: found.sound ? 85 : 95, make: () => findTownArea(towns, base) }); continue; }
      const tight = findTight(rest);
      const less = wide ? (kin ? 2 : 25) : 0;
      for (const t of towns) {
        const d = await findChunk(t);
        const under = (map, no) => [...map].filter(([n]) => findTight(n).startsWith(`${no}-`));
        const one = (no, p, score, how, more) => hits.push({ score: score - less, kin, at: p, make: () => ({ title: `${t.name}${no}`, sub: `${FIND_CITY[t.city]}・${how}`, lat: 34 + p.y / 1e5, lng: 135 + p.x / 1e5, y: p.y, x: p.x, lot: how === '地番' && p.cells ? { town: t.name, no: [no], cells: p.cells } : null, ...more }) });
        const many = (no, list, score, how, more) => hits.push({ score: score - less, kin, at: list[0][1], make: () => ({
          title: `${t.name}${no}${how === '住所' ? '番' : ''}`, sub: `${FIND_CITY[t.city]}・${how === '住所' ? 'この番の全体' : `この地番で始まる土地 ${list.length}か所`}`,
          area: { rings: [], points: list.map(([, p]) => p), lot: how === '地番' && list[0][1].cells ? { town: t.name, no: list.map(([n]) => n), cells: [...new Set(list.flatMap(([, p]) => p.cells))] } : null }, ...more,
        }) });
        // 番の全体。番地の一覧にないときは、番の位置の一覧（ban.json）を使う。どちらにもなければ false
        const block = (no, score, more) => {
          const list = under(d.j, no);
          const at = finder.ban[t.city + t.name]?.[no];
          if (list.length) many(no, list, score, '住所', more);
          else if (at) hits.push({ score: score - less, kin, at: { y: at[1], x: at[2] }, make: () => ({ title: `${t.name}${no}番`, sub: `${FIND_CITY[t.city]}・この番のあたり`, area: { rings: [findCircles(at)], points: [] }, ...more }) });
          return Boolean(list.length || at);
        };
        const before = hits.length;
        const own = finder.owners.get(t.city + t.name + tight);
        if (own) one(tight, own, 101, '住所', { own });
        if (d.j.has(tight)) one(tight, d.j.get(tight), a.flags.banchi ? 94 : 100, '住所');
        const exact = d.c.has(rest) ? rest : d.c.has(tight) ? tight : null;
        if (exact) one(exact, d.c.get(exact), a.flags.go ? 90 : 98, '地番');
        const loose = exact ? [] : [...d.c].filter(([n]) => findTight(n) === tight); // 「111---1」など
        if (loose.length === 1) one(loose[0][0], loose[0][1], 97, '地番'); else if (loose.length) many(rest, loose, 97, '地番');
        if (!tight.includes('-')) block(tight, a.flags.banchi ? 82 : a.flags.ban ? 99 : 88); // 「〇番」と書いてあれば、地番より先
        if (!a.flags.go || !tight.includes('-')) { const list = under(d.c, tight); if (list.length) many(rest, list, exact || loose.length ? 80 : 87, '地番'); }
        if (!wide) for (const x of hits.slice(before)) x.own = t.city;
        if (hits.length > before) continue;
        // 番号が見つからないときは、後ろの番号を1つずつ外して、分かるところまで絞る（12-4 → 12番）
        const narrow = (score) => {
          const parts = tight.split('-');
          for (let n = parts.length - 1; n > 0; n--) {
            const no = parts.slice(0, n).join('-');
            const more = (what) => ({ note: `「${rest}」は見つからなかったため、${t.name}${no}${what}を表示しています。` });
            const byHouse = () => { if (d.j.has(no)) { one(no, d.j.get(no), score, '住所', more('')); return true; } return n === 1 && block(no, score, more('番のあたり')); };
            const byLot = () => {
              if (d.c.has(no)) { one(no, d.c.get(no), score, '地番', more('')); return true; }
              const list = under(d.c, no);
              if (list.length) many(no, list, score, '地番', more('で始まる土地'));
              return list.length > 0;
            };
            if (a.flags.banchi ? byLot() || byHouse() : byHouse() || byLot()) return true;
          }
          return false;
        };
        if (kin) later.push(() => narrow(42)); // 名前の近い町は、ほかに何も見つからないときだけ
        else if (!wide && !narrow(t.chome || !chomes.some((x) => String(x.chome) === nums[0]) ? 78 : 60)) hits.push({ score: 30, make: () => findTownArea(towns, base, `「${rest}」は見つからなかったため、${base}の全体を表示しています。`) });
      }
    }
    if (!group.kin && !hits.length && a.rest) hits.push({ score: 25, make: () => findTownArea(group, group[0].base, `「${a.rest}」は見つからなかったため、${group[0].base}の全体を表示しています。`) });
    if (!group.kin && a.chome && !chomes.some((t) => t.chome === a.chome)) hits.push({ score: 20, make: () => findTownArea(group, group[0].base, `${a.chome}丁目は見つからなかったため、${group[0].base}の全体を表示しています。`) });
  }
  if (!hits.some((x) => x.score >= 30)) later.forEach((run) => run());
  // 書いたとおりの町にあるときは、名前の近い町（木戸 → 木戸西町）を後ろにする。別の市の町は、どちらのことか分からないので並べる
  const best = hits.filter((x) => x.own).sort((x, y) => y.score - x.score)[0];
  if (best) {
    for (const x of hits) if (x.kin && (a.chome || x.kin === best.own)) x.score = Math.min(x.score, best.score - 5);
    best.score = Math.max(best.score, ...hits.filter((x) => x.kin).map((x) => x.score));
  }
  hits.sort((x, y) => y.score - x.score);
  if (!hits.length) return null;
  const top = hits.filter((x) => x.score > 30);
  const use = top.length ? top : hits.slice(0, 1);
  // 同じ場所を指すもの（住所と地番が同じ土地など）は、1つにする
  const list = [];
  for (const x of use) if (!x.at || !list.some((y) => y.at && x.score >= 96 && findMeters(x.at, y.at) < 60)) list.push(x);
  return { sound: found.sound, hasNumber: Boolean(a.rest || a.chome), list: await Promise.all(list.slice(0, 12).map(async (x) => ({ score: x.score, kin: x.kin, ...await x.make() }))) };
}
// 住所の場所にある施設（原町一丁目1-1 なら、河内長野市役所）。建物の中か、すぐそばの、おもな施設
const FIND_OWNER_NEAR = 45; // 建物の形がない施設は、この距離まで（m）
function findOwner(r) {
  if (r.own) return r.own; // 住所の分かっている施設（tsuika.json）
  if (!r.y) return null;
  const size = (it) => { const v = findRings(it).flat(); const [ys, xs] = [v.filter((_, i) => !(i % 2)), v.filter((_, i) => i % 2)]; return Math.max(Math.max(...ys) - Math.min(...ys), Math.max(...xs) - Math.min(...xs)); };
  const near = finder.items.filter((it) => findMeters(it, r) < 400);
  const inside = near.filter((it) => it.rings.length && !/公園|住宅地|土地|池・自然|工場・施設/.test(it.kind.label) && findInside(r.y, r.x, findRings(it)))
    .map((it) => ({ it, n: size(it) })).filter((x) => x.n < 300).sort((a, b) => a.n - b.n)[0]?.it;
  return inside || near.filter((it) => /役所|警察|消防|病院|郵便局|図書館|ホール/.test(it.kind.label) && findMeters(it, r) <= FIND_OWNER_NEAR).sort((a, b) => findMeters(a, r) - findMeters(b, r))[0] || null;
}

// 住所の番号が同じ施設（同じ建物に入っている店など）。住居表示と地番の番号の取り違えを防ぐため、近くにあるものだけ
const FIND_SAME_ADDRESS = 150; // m
function findTenants(r) {
  if (r.y == null) return [];
  const flat = (t) => t.replaceAll('ヶ', 'ケ');
  return finder.items.filter((it) => it.jusho && r.sub.startsWith(it.place.city) && flat(it.place.text + it.jusho.split(' ')[0]) === flat(r.title) && findMeters(it, r) <= FIND_SAME_ADDRESS);
}

// ---------- 全体の検索 ----------
const FIND_BOX = [34.1, 135.2, 34.65, 135.8]; // 国土地理院の検索結果のうち、使う範囲（南、西、北、東）
const FIND_MAX = 50; // 候補が多いときは、いま見ている所に近い順に、ここまで
async function findGsi(text) {
  const signal = AbortSignal.timeout(8000);
  let found;
  for (let i = 0; !found; i++) { // 接続が切れることがあるので、全体で8秒以内なら4回まで試す
    try { found = await (await fetch(`https://msearch.gsi.go.jp/address-search/AddressSearch?${new URLSearchParams({ q: text })}`, { signal })).json(); } catch (e) {
      if (i >= 3 || signal.aborted) throw e;
      await new Promise((ok) => { setTimeout(ok, 400); });
    }
  }
  const list = found.map((x) => ({ title: x.properties.title.replace(/^大阪府/, ''), lat: x.geometry.coordinates[1], lng: x.geometry.coordinates[0] }))
    .filter((x) => x.lat > FIND_BOX[0] && x.lat < FIND_BOX[2] && x.lng > FIND_BOX[1] && x.lng < FIND_BOX[3]);
  return list.filter((x, i) => list.findIndex((y) => y.title === x.title) === i).slice(0, 20).map((x) => ({ ...x, sub: '国土地理院の住所検索', y: (x.lat - 34) * 1e5, x: (x.lng - 135) * 1e5 }));
}
const findResult = (it) => ({ title: it.name, sub: [it.place.city + it.place.text + (it.jusho || ''), it.kind.label, it.about ? 'おおよその位置' : ''].filter(Boolean).join('・'), lat: it.lat, lng: it.lng, y: it.y, x: it.x, rings: it.rings.length ? findRings(it) : null });

// center：いま見ている所（近い順に並べるため）。返すもの：{ list: 候補, others: ほかの候補, note: 知らせ }
async function findAll(text, center) {
  await loadFinder();
  const f = findFold(text);
  if (!f) return { list: [], others: [], note: '' };
  const city = { 河内長野市: 6, 河内長野: 6, 和泉市: 9 }[f] || (f === findFold('かわちながの') || f === findFold('かわちながのし') ? 6 : f === findFold('いずみし') ? 9 : 0);
  if (city) return { list: [{ title: FIND_CITY[city], sub: '市の全体', area: { rings: [...finder.area].filter(([k]) => k[0] === String(city)).map(([, r]) => r), points: [], whole: true } }], others: [], note: '' };
  const address = await findAddress(text);
  if (address?.hasNumber && !address.sound || address?.hasNumber && address.list[0].score > 90) {
    const [top, ...rest] = address.list;
    const same = rest.filter((x) => x.score === top.score || ((x.kin || top.kin) && x.score >= top.score - 2)); // 同じ書き方の住所が、2つ以上ある
    const inside = []; // この住所にある施設
    const list = [top, ...same].map((x) => {
      const tenants = findTenants(x);
      const own = findOwner(x) || (tenants.length === 1 ? tenants[0] : tenants.find((it) => it.kind.label === 'ショッピングセンター')); // 店がたくさんあるときは、建物の全体
      inside.push(...tenants.filter((it) => it !== own));
      return own ? { ...x, title: own.name, sub: x.title, rings: findRings(own) } : x;
    });
    const note = inside.length ? `この住所の施設が、${list[0].title === top.title ? '' : 'ほかに'}${inside.length}件あります。「ほかの候補を見る」で${inside.length > FIND_MAX ? `${FIND_MAX}件まで` : ''}選べます。` : '';
    return { list, others: [...inside.slice(0, FIND_MAX).map(findResult), ...rest.filter((x) => !same.includes(x))], note: top.note || (list.length === 1 ? note : '') };
  }
  const near = (x) => (center ? findMeters(x.it, center) : 0);
  const all = findFacilities(text, await findNews());
  const best = all[0]?.score || 0;
  if (address && !address.sound && best < 101) { // 町の名前
    const others = all.filter((x) => x.score >= 70).sort((a, b) => b.score - a.score || near(a) - near(b)).slice(0, 20).map((x) => findResult(x.it));
    const exact = all.filter((x) => x.score >= 100).map((x) => findResult(x.it));
    const areas = address.list.filter((x) => x.score >= address.list[0].score - 10);
    return { list: [...areas, ...exact.slice(0, 3)], others: [...address.list.filter((x) => !areas.includes(x)), ...others].filter((x) => !exact.slice(0, 3).some((y) => y.title === x.title)), note: '' };
  }
  if (address && best < 84) return { list: address.list, others: all.slice(0, 10).map((x) => findResult(x.it)), note: address.list[0].note || '' };
  if (best >= 55) {
    const line = best >= 98 ? 98 : best - 8;
    const hit = all.filter((x) => x.score >= line);
    const inside = hit.filter((x) => x.it.place.city);
    const list = (inside.length ? inside : hit).sort((a, b) => near(a) - near(b));
    const rest = all.filter((x) => !list.includes(x) && x.score >= best - 25);
    return { list: list.slice(0, FIND_MAX).map((x) => findResult(x.it)), others: rest.slice(0, 20).map((x) => findResult(x.it)), note: list.length > FIND_MAX ? `${list.length}件のうち、いま見ている所に近い${FIND_MAX}件です。` : '' };
  }
  if (/^\d+$/.test(f)) return { list: [], others: [], note: '番号だけでは探せません。「原町1-1-1」のように、町の名前から入れてください。' };
  const weak = all.slice(0, 5).map((x) => findResult(x.it));
  const gsi = await findGsi(text).catch((e) => { console.error(e); return []; });
  if (gsi.length) return { list: gsi, others: weak, note: '' };
  return { list: weak, others: [], note: weak.length ? 'ぴったりの場所が見つからないため、近い名前の候補を出しています。' : '' };
}

// ---------- 画面 ----------
const FIND_BLINK = 3300; // 点滅する時間（ミリ秒）。style.css の find-blink の長さ×回数と合わせる
const FIND_RED = '#e01e37';
const find = { box: null, layer: null, pins: null, list: [], others: [], token: 0, timer: 0, at: null };
map.createPane('find').style.cssText = 'z-index: 450; pointer-events: none;';

find.box = document.createElement('form');
find.box.id = 'find';
find.box.hidden = true;
find.box.setAttribute('role', 'search');
find.box.innerHTML = `<div class="bar"><input id="findText" type="search" placeholder="施設名・住所・地番" aria-label="施設名・住所・地番" enterkeyhint="search" autocomplete="off" maxlength="60">
  <button class="btn main" type="submit">検索</button><button id="findClose" type="button" aria-label="検索を閉じる">×</button></div>
  <div id="findNote" role="status"></div><ol id="findList"></ol>`;
document.body.append(find.box);
$('btnFind').hidden = false;

// 検索の欄を開いたときの説明。検索すると、結果や候補に置き換わる
const FIND_HELP = '<small>施設の名称、住所、地番にて検索してください。<br>例：「千代中」「原町1-1-1」等（ただし地番は河内長野市、和泉市のみ検索可。）</small>';
function clearFind() { // 地図に出したものを消す
  clearTimeout(find.timer);
  for (const k of ['layer', 'pins']) { if (find[k]) map.removeLayer(find[k]); find[k] = null; }
  find.at = null;
}
function closeFind() {
  find.token++;
  clearFind();
  $('findText').blur();
  find.box.hidden = true;
  $('findNote').textContent = '';
  $('findList').textContent = '';
}
$('btnFind').addEventListener('click', () => {
  if (!$('sheet').hidden) closeSheet();
  showHazardMenu(false);
  find.box.hidden = false;
  if (!$('findNote').textContent && !$('findList').childElementCount) $('findNote').innerHTML = FIND_HELP;
  $('findText').focus();
  $('findText').select();
  loadFinder().catch(() => {}); // 言葉を入れている間に読んでおく
});
$('findClose').addEventListener('click', () => { closeFind(); $('btnFind').focus({ preventScroll: true }); });
find.box.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing) closeFind(); });

// 検索の欄と下の欄に隠れない所に、範囲の全体が入るようにする。狭い場所は、現在地のボタンと同じ拡大率まで
function fitFind(bounds) {
  const run = () => {
    map.invalidateSize({ pan: false, animate: false }); // 画面の大きさが変わった直後でも、正しい大きさで合わせる
    const top = find.box.hidden ? $('filters').getBoundingClientRect().bottom : find.box.getBoundingClientRect().bottom;
    const [w, h] = [innerWidth, innerHeight];
    const low = h - $('bottom').getBoundingClientRect().top;
    const roomy = h - top - low > 160; // 横向きなど、すき間が狭いときは、余白を小さくする
    map.fitBounds(bounds, { paddingTopLeft: [w < 500 ? 22 : 60, top + (roomy ? 26 : 6)], paddingBottomRight: [w < 500 ? 58 : 70, low + (roomy ? 26 : 6)], maxZoom: LOCATE_ZOOM, animate: false });
  };
  run();
  // キーボードがしまわれて画面の高さが変わったら、合わせ直す
  const until = Date.now() + 1200;
  const again = () => { if (find.at === bounds && Date.now() < until) run(); else map.off('resize', again); };
  find.at = bounds;
  map.off('resize').on('resize', again);
}

const findLatLngs = (ring) => { const out = []; for (let i = 0; i < ring.length; i += 2) out.push([34 + ring[i] / 1e5, 135 + ring[i + 1] / 1e5]); return out; };
// 土地の形（chiban.js のデータ）。読めなければ空
async function findLots({ town, no, cells }) {
  if (typeof loadChibanIndex !== 'function') return [];
  try {
    const want = new Set(no);
    const index = await loadChibanIndex();
    return (await loadChibanCells(index, [...cells].sort((a, b) => a - b))).flat().filter((l) => l.town === town && want.has(l.no)).flatMap((l) => l.rings.map((r) => [...r].map((v) => v / 10)));
  } catch (e) { console.error(e); return []; }
}
// 形や点の集まりの、外側を囲む線。いったん小さい画像に塗り、そのふちをたどる。pad は、外へ広げる幅（m）
function findOutline(rings, points, pad) {
  const all = [...rings.flatMap((r) => findPairs(r)), ...points.map((p) => [p.y, p.x])];
  let [s, n, w, e] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [y, x] of all) { s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x); }
  const [ky, kx] = [1.109, 0.918]; // 10万分の1度が何mか
  const room = pad + 40;
  const [H, W] = [(n - s) * ky + room * 2, (e - w) * kx + room * 2];
  const cell = Math.max(0.6, Math.max(H, W) / 640); // 1マスの大きさ（m）
  const c = document.createElement('canvas');
  [c.width, c.height] = [Math.ceil(W / cell) + 2, Math.ceil(H / cell) + 2];
  const g = c.getContext('2d', { willReadFrequently: true });
  const X = (x) => ((x - w) * kx + room) / cell + 1;
  const Y = (y) => ((n - y) * ky + room) / cell + 1;
  g.lineJoin = g.lineCap = 'round';
  g.lineWidth = Math.max(3, pad * 2 / cell);
  for (const r of rings) {
    g.beginPath();
    findPairs(r).forEach(([y, x], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
    g.closePath(); g.fill('evenodd'); g.stroke();
  }
  if (points.length) { // 点は、それぞれ丸く塗り、近いものどうしをつなぐ
    const near = points.length > 700 ? 0 : 60;
    g.lineWidth = 34 / cell;
    points.forEach((p, i) => {
      g.beginPath(); g.arc(X(p.x), Y(p.y), 18 / cell, 0, 7); g.fill();
      if (near) for (const q of points.slice(i + 1)) if (Math.abs(p.y - q.y) < 60 && findMeters(p, q) < near) { g.beginPath(); g.moveTo(X(p.x), Y(p.y)); g.lineTo(X(q.x), Y(q.y)); g.stroke(); }
    });
  }
  const px = g.getImageData(0, 0, c.width, c.height).data;
  const on = (i, j) => i >= 0 && j >= 0 && i < c.width && j < c.height && px[(j * c.width + i) * 4 + 3] > 127;
  // マスのふちを、塗った側を右に見て1周する（右回りの輪だけが外側）
  const next = new Map();
  const add = (a, b, x, y) => { const k = a * 1e4 + b; if (!next.has(k)) next.set(k, []); next.get(k).push([x, y]); };
  for (let j = 0; j < c.height; j++) for (let i = 0; i < c.width; i++) {
    if (!on(i, j)) continue;
    if (!on(i, j - 1)) add(i, j, i + 1, j);
    if (!on(i + 1, j)) add(i + 1, j, i + 1, j + 1);
    if (!on(i, j + 1)) add(i + 1, j + 1, i, j + 1);
    if (!on(i - 1, j)) add(i, j + 1, i, j);
  }
  const loops = [];
  for (const [k, list] of next) {
    while (list.length) {
      const loop = [];
      let at = [Math.floor(k / 1e4), k % 1e4];
      for (let to = list.pop(); to; to = next.get(at[0] * 1e4 + at[1])?.pop()) { loop.push(L.point(at)); at = to; }
      let area = 0;
      loop.forEach((p, i) => { const q = loop[(i + 1) % loop.length]; area += p.x * q.y - q.x * p.y; });
      if (area > 60) loops.push(L.LineUtil.simplify([...loop, loop[0]], 1.3));
    }
  }
  return loops.map((loop) => loop.map((p) => [34 + (n - ((p.y - 1) * cell - room) / ky) / 1e5, 135 + (w + ((p.x - 1) * cell - room) / kx) / 1e5]));
}
const findPairs = (r) => { const out = []; for (let i = 0; i < r.length; i += 2) out.push([r[i], r[i + 1]]); return out; };

// 結果を、地図に出す形にする
async function findShape(r) {
  if (r.area) {
    const lots = r.area.lot ? await findLots(r.area.lot) : [];
    const rings = [...r.area.rings.flat(), ...lots];
    const lines = findOutline(rings, lots.length ? [] : r.area.points, r.area.rings.length ? 0 : lots.length ? 5 : 14);
    return { lines, bounds: L.latLngBounds(lines.flat()) };
  }
  const rings = r.rings || (r.lot ? await findLots(r.lot) : []);
  const polys = rings.map(findLatLngs);
  return { polys, bounds: polys.length ? L.latLngBounds(polys.flat()) : L.latLng(r.lat, r.lng).toBounds(20) };
}
// その場所へ動かして、点滅させる
async function showFind(r, note = '') {
  const token = ++find.token;
  clearFind();
  const many = find.list.length > 1;
  $('findList').textContent = '';
  const back = many ? `<button class="btn" type="button" data-find="back">候補の一覧に戻る（${find.list.length}件）</button>`
    : find.others.length ? `<button class="btn" type="button" data-find="others">ほかの候補を見る（${find.others.length}件）</button>` : '';
  $('findNote').innerHTML = `<b>${esc(r.title)}</b><small>${esc(r.sub)}</small>${note ? `<span>${esc(note)}</span>` : ''}${back ? `<div class="btns">${back}</div>` : ''}`;
  const shape = await findShape(r);
  if (token !== find.token) return;
  fitFind(shape.bounds);
  const pane = 'find';
  const layers = [];
  for (const line of shape.lines || []) { // 広い範囲は、赤い点線で囲う
    layers.push(L.polyline(line, { pane, className: 'find-blink', color: '#fff', weight: 8, opacity: 0.85, interactive: false }),
      L.polyline(line, { pane, className: 'find-blink', color: FIND_RED, weight: 5, dashArray: '1 9', lineCap: 'round', interactive: false }));
  }
  if (shape.polys?.length) layers.push(L.polygon(shape.polys.map((p) => [p]), { pane, className: 'find-blink', color: FIND_RED, weight: 3, fillColor: FIND_RED, fillOpacity: 0.38, interactive: false }));
  const size = shape.polys?.length ? map.latLngToLayerPoint(shape.bounds.getSouthEast()).distanceTo(map.latLngToLayerPoint(shape.bounds.getNorthWest())) : 0;
  if (!shape.lines && size < 34) { // 点だけの場所と、小さい土地は、丸い印も出す
    layers.push(L.marker(shape.bounds.getCenter(), { interactive: false, zIndexOffset: 3000, icon: L.divIcon({ className: 'findspot find-blink', iconSize: [36, 36], html: '<b></b>' }) }));
  }
  find.layer = L.layerGroup(layers).addTo(map);
  find.timer = setTimeout(() => {
    if (find.layer) map.removeLayer(find.layer);
    find.layer = null;
    if (!note && !back && document.activeElement !== $('findText')) closeFind(); // ほかに見せるものがなければ、検索の欄もしまう
  }, FIND_BLINK);
}
// 候補を、番号つきの印と一覧で出す
function showFindList(list, title) {
  find.token++;
  clearFind();
  find.list = list;
  $('findNote').innerHTML = `<b>${esc(title)}</b><small>地図の番号か、下の一覧をタップしてください。</small>`;
  $('findList').innerHTML = list.map((r, i) => `<li><button type="button" data-pick="${i}"><i>${i + 1}</i><span>${esc(r.title)}<small>${esc(r.sub)}</small></span></button></li>`).join('');
  $('findList').scrollTop = 0;
  const spot = (r) => {
    if (r.lat != null) return [r.lat, r.lng];
    const b = L.latLngBounds([...r.area.rings.flat().flatMap(findLatLngs), ...r.area.points.map((p) => [34 + p.y / 1e5, 135 + p.x / 1e5])]);
    return b.getCenter();
  };
  const spots = list.map((r) => L.latLng(spot(r)));
  find.pins = L.layerGroup(spots.map((p, i) => L.marker(p, {
    zIndexOffset: 2000 - i, title: list[i].title, alt: `候補${i + 1} ${list[i].title}`,
    icon: L.divIcon({ className: 'findpin', iconSize: [40, 40], html: `<b>${i + 1}</b>${list.length <= 8 ? `<em>${esc(list[i].title)}</em>` : ''}` }),
  }).on('click', () => showFind(list[i])))).addTo(map);
  fitFind(L.latLngBounds(spots));
}
find.box.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.pick) showFind(find.list[b.dataset.pick]);
  else if (b.dataset.find === 'back') showFindList(find.list, `候補 ${find.list.length}件`);
  else if (b.dataset.find === 'others') { const list = find.others; find.others = []; showFindList(list, `ほかの候補 ${list.length}件`); }
});
find.box.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('findText').value.trim();
  if (!text) { $('findText').focus(); return; }
  const token = ++find.token;
  $('findText').blur(); // キーボードをしまう
  clearFind();
  $('findList').textContent = '';
  $('findNote').textContent = '探しています…';
  await new Promise((ok) => { setTimeout(ok, 30); }); // 「探しています…」を先に出す
  let r;
  try {
    const c = map.getCenter();
    r = await findAll(text, { y: (c.lat - 34) * 1e5, x: (c.lng - 135) * 1e5 });
  } catch (err) {
    console.error(err);
    if (token === find.token) $('findNote').textContent = '検索のデータを読み込めませんでした。通信状況を確認して、もう一度「検索」を押してください。';
    return;
  }
  if (token !== find.token) return;
  [find.list, find.others] = [r.list, r.others];
  if (r.list.length === 1) showFind(r.list[0], r.note);
  else if (r.list.length) { showFindList(r.list, `候補 ${r.list.length}件`); if (r.note) $('findNote').insertAdjacentHTML('beforeend', `<span>${esc(r.note)}</span>`); }
  else {
    const c = map.getCenter();
    $('findNote').innerHTML = `<b>「${esc(text)}」は見つかりませんでした。</b><small>${esc(r.note || '別の書き方や、短い言葉でも試してください。')}</small>
      <div class="btns"><a class="btn" href="https://www.google.com/maps/search/${encodeURIComponent(text)}/@${c.lat.toFixed(5)},${c.lng.toFixed(5)},14z" target="_blank" rel="noopener">Googleマップで探す</a></div>`;
  }
});
// 検索の欄を出している間に地図をタップしたときは、写真の画面を開かない。候補を選んでいる途中でなければ、欄をしまう
map.on('click', () => {
  if (find.box.hidden) return;
  clearTimeout(tapTimer);
  if (find.pins || $('findList').childElementCount) $('findText').blur(); else closeFind();
});
