'use strict';
// 地図をタップした場所の写真を、場所と日時を入れた1枚の画像にして、共有画面（LINEなど）へ渡す。
// 写真はこの端末の中だけで処理し、どこにも保存・送信しない。

// 住所検索（国土地理院）が返す市区町村コードと名前
const MUNI = Object.fromEntries(`27100大阪市 27102大阪市都島区 27103大阪市福島区 27104大阪市此花区 27106大阪市西区 27107大阪市港区 27108大阪市大正区 27109大阪市天王寺区 27111大阪市浪速区 27113大阪市西淀川区 27114大阪市東淀川区 27115大阪市東成区 27116大阪市生野区 27117大阪市旭区 27118大阪市城東区 27119大阪市阿倍野区 27120大阪市住吉区 27121大阪市東住吉区 27122大阪市西成区 27123大阪市淀川区 27124大阪市鶴見区 27125大阪市住之江区 27126大阪市平野区 27127大阪市北区 27128大阪市中央区
27140堺市 27141堺市堺区 27142堺市中区 27143堺市東区 27144堺市西区 27145堺市南区 27146堺市北区 27147堺市美原区 27202岸和田市 27203豊中市 27204池田市 27205吹田市 27206泉大津市 27207高槻市 27208貝塚市 27209守口市 27210枚方市 27211茨木市 27212八尾市 27213泉佐野市 27214富田林市 27215寝屋川市 27216河内長野市 27217松原市 27218大東市 27219和泉市 27220箕面市 27221柏原市 27222羽曳野市 27223門真市 27224摂津市 27225高石市 27226藤井寺市 27227東大阪市 27228泉南市 27229四條畷市 27230交野市 27231大阪狭山市 27232阪南市 27301島本町 27321豊能町 27322能勢町 27341忠岡町 27361熊取町 27362田尻町 27366岬町 27381太子町 27382河南町 27383千早赤阪村
29201奈良市 29202大和高田市 29203大和郡山市 29204天理市 29205橿原市 29206桜井市 29207五條市 29208御所市 29209生駒市 29210香芝市 29211葛城市 29212宇陀市 29322山添村 29342平群町 29343三郷町 29344斑鳩町 29345安堵町 29361川西町 29362三宅町 29363田原本町 29385曽爾村 29386御杖村 29401高取町 29402明日香村 29424上牧町 29425王寺町 29426広陵町 29427河合町 29441吉野町 29442大淀町 29443下市町 29444黒滝村 29446天川村 29447野迫川村 29449十津川村 29450下北山村 29451上北山村 29452川上村 29453東吉野村
30201和歌山市 30202海南市 30203橋本市 30204有田市 30205御坊市 30206田辺市 30207新宮市 30208紀の川市 30209岩出市 30304紀美野町 30341かつらぎ町 30343九度山町 30344高野町 30361湯浅町 30362広川町 30366有田川町 30381美浜町 30382日高町 30383由良町 30390印南町 30391みなべ町 30392日高川町 30401白浜町 30404上富田町 30406すさみ町 30421那智勝浦町 30422太地町 30424古座川町 30427北山村 30428串本町`
  .split(/\s+/).map((x) => [x.slice(0, 5), x.slice(5)]));

const POST_ZOOM = 15; // 場所を選ぶときの、画面の地図の拡大率
const LOCATE_ZOOM = 17; // 現在地へ移動するときの拡大率。すでにこれより拡大していれば、そのまま動かす
// 送る画像に入れる2枚の地図。scale は、地名が読めるように引き伸ばす倍率
const IMAGE_MAPS = { near: { zoom: 18, scale: 1.5 }, wide: { zoom: 16, scale: 1.45 } };
const post = { pin: null, at: null, place: null, view: null, token: 0, url: null, memo: null };

// ---------- 場所の名前 ----------
const coordText = (p) => `北緯${p.lat.toFixed(4)} 東経${p.lng.toFixed(4)}`;

// 住居表示の「〇番」の一覧（国土交通省 街区レベル位置参照情報）がある市。banchi/市区町村コード.json を、使うときに読む
// 「〇番地」の地区は、多くの番地が同じ1点に登録されていて選べないので、町名までにする
const BANCHI_CITIES = ['27216', '27219'];
const BANCHI_MAX = 100; // これより遠いものは出さない（m）
const FILE_WAIT = 4000; // サイト内の住所データを、これだけ待っても読めなければ国土地理院で調べる（ミリ秒）
const placeFiles = new Map();
function loadPlaceFile(path, signal) {
  if (!placeFiles.has(path)) {
    const job = fetch(path, { signal }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
    job.catch(() => placeFiles.delete(path)); // 失敗したら、次のときに読み直す
    placeFiles.set(path, job);
  }
  return placeFiles.get(path);
}

// 同じ町の中で、いちばん近い代表地点の番。近くになければ空
async function banchiOf(code, town, p, signal) {
  if (!town || !BANCHI_CITIES.includes(code)) return '';
  try {
    const list = (await loadPlaceFile(`banchi/${code}.json`, signal))[town] || [];
    let best = { d: Infinity };
    for (let i = 0; i < list.length; i += 3) {
      const d = map.distance(p, [34 + list[i + 1] / 1e5, 135 + list[i + 2] / 1e5]);
      if (d < best.d) best = { d, no: list[i] };
    }
    return best.d <= BANCHI_MAX ? `${best.no}番付近` : '';
  } catch (e) {
    console.error(e); // 分からないときは、町名までにする
    return '';
  }
}

// 点が、町の境界の内側にあるか。rings は [緯度, 経度, 緯度, 経度, …]（34度・135度からの差の10万倍）の輪の並び
function insideTown(y, x, rings) {
  let inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      if ((r[i] > y) !== (r[j] > y) && x < (r[j + 1] - r[i + 1]) * (y - r[i]) / (r[j] - r[i]) + r[i + 1]) inside = !inside;
    }
  }
  return inside;
}

// 2市の町の境界（kyokai/市区町村コード.json。2020年国勢調査）で町名を決める。2市の外や、データを読めないときは null
// 和泉市の尾井町（信太山の一帯）は、調査用の境界が小野町なども含むため、データから除いてある（国土地理院で調べる）
async function addressFromFile(p) {
  const signal = AbortSignal.timeout(FILE_WAIT);
  const y = (p.lat - 34) * 1e5;
  const x = (p.lng - 135) * 1e5;
  const found = await Promise.all(BANCHI_CITIES.map(async (code) => {
    try {
      const town = (await loadPlaceFile(`kyokai/${code}.json`, signal)).find(([, ...rings]) => insideTown(y, x, rings))?.[0];
      if (!town) return null;
      const banchi = await banchiOf(code, town, p, signal);
      return { text: MUNI[code] + town + banchi, banchi: Boolean(banchi), kyokai: true };
    } catch (e) {
      console.error(e);
      return null;
    }
  }));
  return found.find(Boolean) || null;
}

// サイト内のデータを先に使う（速く、座標を外に送らない）。決まらないときだけ、国土地理院で調べる
async function addressOf(p) {
  return await addressFromFile(p) || await addressFromGsi(p) || { text: '', failed: true };
}

// 国土地理院の住所検索で調べる。検索が使えなければ null
async function addressFromGsi(p) {
  const url = 'https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?'
    + new URLSearchParams({ lat: p.lat.toFixed(6), lon: p.lng.toFixed(6) });
  const signal = AbortSignal.timeout(8000);
  // 接続が切れることがあるので、全体で8秒以内なら4回まで試す
  for (let i = 0; i < 4 && !signal.aborted; i++) {
    if (i) await wait(400);
    try {
      const r = (await (await fetch(url, { signal })).json()).results;
      const city = r && MUNI[String(r.muniCd).padStart(5, '0')];
      if (!city) return { text: '' };
      const town = /^[-－−]?$/.test(r.lv01Nm || '') ? '' : r.lv01Nm;
      const banchi = await banchiOf(String(r.muniCd).padStart(5, '0'), town, p, signal);
      return { text: city + town + banchi, banchi: Boolean(banchi) };
    } catch { /* もう一度試す */ }
  }
  return null;
}

// 目印からの方角と距離。目印は meyasu.js から選び、近くになければ（2市の外など）地点・カメラを使う
const NEAR_LIMIT = 3000; // これより遠い目印は使わない（m）
const NEAR_BESIDE = 100; // これより近い目印があれば、その中から選び「〇〇 付近」と出す（m）
const NEAR_SAME = 200; // いちばん近い目印との差がこれ以内なら「距離があまり変わらない」とみなし、組の番号が小さいほうを使う（m）
// meyasu.js を読めなかったときも、写真の機能は止めない（地点・カメラを目印に使う）
const MARKS = Object.entries(typeof LANDMARKS === 'undefined' ? {} : LANDMARKS).flatMap(([rank, list]) => list.map(([name, lat, lng, road]) => ({ rank: Number(rank), name, lat, lng, road })));
const GAIKAN_WIDTH = 30; // 国道170号（大阪外環状線）の中心の線からこの距離までを「道の上」とみなす（m）。道幅と、現在地のずれの分
const OFF_ROAD_RANK = 4; // "外環" と書いた所を、道の上にいないときに扱う組（いちばん後）
function onGaikan(p) {
  const east = 111320 * Math.cos(p.lat * Math.PI / 180);
  const far = ([lat, lng], [lat2, lng2]) => { // 選んだ場所から、線の1区切りまでの距離
    const x = (lng - p.lng) * east;
    const y = (lat - p.lat) * 110950;
    const dx = (lng2 - lng) * east;
    const dy = (lat2 - lat) * 110950;
    const t = Math.max(0, Math.min(1, -(x * dx + y * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x + t * dx, y + t * dy);
  };
  return (typeof GAIKAN === 'undefined' ? [] : GAIKAN).some((line) => line.some((a, i) => i && far(line[i - 1], a) <= GAIKAN_WIDTH));
}
function nearMark(p) {
  const near = (list) => list.map((c) => ({ c, d: map.distance(p, [c.lat, c.lng]) })).filter((x) => x.d <= NEAR_LIMIT).sort((a, b) => a.d - b.d);
  const marks = near(MARKS);
  if (!marks.length) return near([...SPOTS, ...CAMERAS].filter((c) => c.lat != null))[0];
  const onRoad = onGaikan(p);
  const rank = ({ c }) => (c.road && !onRoad ? OFF_ROAD_RANK : c.rank);
  const beside = marks.filter((x) => x.d < NEAR_BESIDE);
  return (beside.length ? beside : marks.filter((x) => x.d <= marks[0].d + NEAR_SAME)).sort((a, b) => rank(a) - rank(b) || a.d - b.d)[0];
}
function landmarkOf(p) {
  const near = nearMark(p);
  if (!near) return '';
  const name = near.c.name.replace(/（.*?）|から.*方面$/g, ''); // カメラの向きや補足は省く
  if (near.d < NEAR_BESIDE) return `${name} 付近`;
  const dx = (p.lng - near.c.lng) * Math.cos(p.lat * Math.PI / 180);
  const dir = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][(Math.round(Math.atan2(dx, p.lat - near.c.lat) / (Math.PI / 4)) + 8) % 8];
  const dist = near.d < 950 ? `${Math.round(near.d / 50) * 50}m` : `${(near.d / 1000).toFixed(1)}km`;
  return `${name}から${dir}へ約${dist}`;
}

// ---------- 1. 場所を決める ----------
function clearPin() {
  post.token++;
  if (post.pin) map.removeLayer(post.pin);
  post.pin = null;
}
function endPost(closed) {
  clearPin();
  if (post.url) URL.revokeObjectURL(post.url);
  post.url = null;
  if (closed && post.view) map.setView(post.view.center, post.view.zoom); // 閉じたら、元の見え方に戻す
  post.view = null;
  if (closed) { tileCache.clear(); post.memo = null; }
}

function setPlace(latlng) {
  const token = ++post.token;
  const at = { lat: latlng.lat, lng: latlng.lng };
  post.at = at;
  if (post.pin) post.pin.setLatLng(at);
  else {
    post.pin = L.marker(at, {
      interactive: false, zIndexOffset: 1000,
      icon: L.divIcon({ className: 'postpin', iconSize: [36, 46], iconAnchor: [18, 45], html: '<svg viewBox="0 0 36 46"><path d="M18 45C10 32 2 26 2 17a16 16 0 0 1 32 0c0 9-8 15-16 28z"/><circle cx="18" cy="17" r="6"/></svg>' }),
    }).addTo(map);
  }
  $('postName').textContent = '住所を調べています…';
  showNear(landmarkOf(at));
  const show = (place) => {
    if (token !== post.token || !$('postName')) return;
    $('postName').textContent = place.title;
    showNear(place.landmark + (place.failed ? '（住所検索が応答しないため、住所は出せません）' : ''));
  };
  post.place = placeOf(at, show).then((place) => { show(place); return place; });
}

// 画像と画面に出す、場所の名前。住所が分からないときは、目印と座標で示す
async function placeOf(at, onAddress) {
  const landmark = landmarkOf(at);
  // 地番は、chiban.js を読めないときや、データのない所（河内長野市の外）では空になる
  const lotJob = typeof chibanOf === 'function' ? chibanOf(at) : '';
  const { text: address, banchi, kyokai, failed } = await addressOf(at);
  const place = (lot) => {
    const add = (text) => [text, lot && `（地番：${lot.replace(/付近$/, '')}付近撮影）`].filter(Boolean).join('　');
    return address ? { title: address, landmark: add(landmark), banchi, kyokai, chiban: Boolean(lot) }
      : { title: landmark || coordText(at), landmark: add(landmark && coordText(at)), failed, chiban: Boolean(lot) };
  };
  onAddress?.(place('')); // 地番を待たずに、先に住所を出す
  return place(await lotJob);
}
// 画面では、1行に入らないときに「（地番：…）」の前で改行する
function showNear(text) {
  $('postNear').innerHTML = esc(text).replace(/　(（地番：[^）]*）)/, '　<span>$1</span>');
}

function openPost(latlng) {
  const view = post.view || { center: map.getCenter(), zoom: map.getZoom() };
  openSheet('', `
    <p class="lead post"><strong id="postName"></strong><span id="postNear"></span></p>
    <p class="guide">場所がずれているときは、<span>地図をタップし直してください。</span><button class="link" type="button" id="postHere">現在地に移動</button></p>
    <div class="btns">
      <label class="btn main">写真を撮る<input type="file" accept="image/*" capture="environment" data-shoot></label>
      <label class="btn main">写真を選ぶ<input type="file" accept="image/jpeg,image/png,image/webp"></label>
    </div>`);
  $('sheetTitle').innerHTML = '<span class="plain">撮影した写真を確認した後に、送付先等を選択します。まだどこにも投稿されません。</span>';
  $('shade').hidden = true; // 場所を直せるように、地図を操作できるままにする
  post.view = view;
  onSheetEnd = endPost;
  preparePostFont();
  setPlace(latlng);
  showAboveSheet(latlng);
}

// シートに隠れない位置に、選んだ場所を出す
function showAboveSheet(latlng, least = POST_ZOOM) {
  if (map.showAbove) { map.showAbove(latlng, least); return; } // 3D表示のとき
  const zoom = Math.max(map.getZoom(), least);
  const size = map.getSize();
  const middle = ($('filters').getBoundingClientRect().bottom + $('sheet').getBoundingClientRect().top) / 2;
  map.setView(map.unproject(map.project(latlng, zoom).add([0, size.y / 2 - middle]), zoom), zoom);
}

// 2回タップでの拡大と区別するため、少し待ってから開く
let tapTimer;
map.on('click', (e) => {
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    if (post.pin) setPlace(e.latlng);
    else if ($('sheet').hidden) openPost(e.latlng);
  }, 280);
});
map.on('dblclick zoomstart movestart', () => clearTimeout(tapTimer));

// 「現在地に移動」のボタン。撮影の前と後の画面で使う
function locate(button, move) {
  const token = post.token;
  const show = (text) => { if (button.isConnected) button.textContent = text; };
  if (!navigator.geolocation) { show('現在地を使えません'); return; }
  show('現在地を調べています…');
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    if (!button.isConnected) return; // 待つ間に閉じた
    if (token !== post.token) { show('現在地に移動'); return; } // 待つ間に選び直した
    move(L.latLng(coords.latitude, coords.longitude));
    show(`現在地に移動（誤差 約${Math.round(coords.accuracy)}m）`);
  }, (err) => show(err.code === 1 ? '位置情報が許可されていません' : '現在地を取得できませんでした（もう一度）'),
  { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 });
}
$('sheetBody').addEventListener('click', (e) => {
  if (e.target.id === 'postHere') locate(e.target, (p) => { setPlace(p); showAboveSheet(p, LOCATE_ZOOM); });
});

// ---------- 2. 写真の撮影日時 ----------
// JPEGのExifから撮影日時（DateTimeOriginal）を読む。なければ null
async function shotTime(file) {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.getUint16(0) !== 0xFFD8) return null;
    for (let p = 2; p + 4 < v.byteLength;) {
      const marker = v.getUint16(p);
      if (marker === 0xFFE1 && v.getUint32(p + 4) === 0x45786966) return exifTime(v, p + 10);
      if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) return null;
      p += 2 + v.getUint16(p + 2);
    }
  } catch { /* 読めない写真は、日時不明として扱う */ }
  return null;
}
function exifTime(v, base) {
  const le = v.getUint16(base) === 0x4949;
  const find = (dir, tag) => {
    const n = v.getUint16(base + dir, le);
    for (let i = 0; i < n; i++) {
      const at = base + dir + 2 + i * 12;
      if (v.getUint16(at, le) === tag) return v.getUint32(at + 8, le);
    }
    return 0;
  };
  const sub = find(v.getUint32(base + 4, le), 0x8769);
  const at = sub && find(sub, 0x9003);
  if (!at) return null;
  let s = '';
  for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(base + at + i));
  const m = s.match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d)/);
  const d = m && new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]);
  return d && +m[1] > 1990 ? d : null;
}

// ---------- 3. 場所と日時を入れた画像を作る ----------
const loadImage = (src, cors) => new Promise((resolve, reject) => {
  const img = new Image();
  if (cors) img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('画像を読み込めません'));
  img.src = src;
});

// 送る画像の配色と書体
const POST_COLOR = { memo: '#fdf3ed', back: '#e6ecea', text: '#1d4248', sub: '#4a686b', pin: '#c2553a' };
const postFont = (weight, size) => `${weight} ${size}px "Zen Kaku Gothic New", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`;
// 書体（Google Fonts、無料）は、写真の画面を開いたときに読む。読めないときは、端末の書体で描く
function preparePostFont() {
  preparePostFont.job ||= new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Zen+Kaku+Gothic+New:wght@400;500;700&display=swap';
    link.onload = resolve;
    link.onerror = () => { link.remove(); preparePostFont.job = null; resolve(); }; // 次のときに読み直す
    document.head.append(link);
  });
  return preparePostFont.job;
}
async function loadPostFont(text, weights = [400, 500, 700]) {
  const job = preparePostFont().then(() => Promise.all(weights.map((w) => document.fonts.load(postFont(w, 40), text))));
  await Promise.race([job.catch(() => null), wait(5000)]);
}

// 接続が切れて地図の一部が抜けることがあるので、4回まで試す
async function fetchTile(zoom, tx, ty) {
  for (let i = 0; ; i++) {
    try {
      const img = await loadImage(`https://cyberjapandata.gsi.go.jp/xyz/pale/${zoom}/${tx}/${ty}.png?post${i || ''}`, true);
      if (typeof chizuPaint !== 'function') return img;
      return chizuPaint(img, zoom, { lines: typeof michiSoon === 'function' ? await michiSoon(3000, zoom, tx, ty) : null }); // 等高線を薄くし、細い道を2本線にする（amechizu.js、michi.js）
    } catch (e) {
      if (i >= 3) throw e;
      await wait(400 * (i + 1));
    }
  }
}
// 場所を直すたびに読み直さないように、写真の画面を閉じるまで取っておく
const tileCache = new Map();
function loadTile(zoom, tx, ty) {
  const key = `${zoom}/${tx}/${ty}`;
  if (!tileCache.has(key)) {
    const job = fetchTile(zoom, tx, ty);
    job.catch(() => tileCache.delete(key));
    tileCache.set(key, job);
  }
  return tileCache.get(key);
}

// 選んだ場所を中心にした地図を、box の位置に描く
async function drawMiniMap(ctx, box, at, credits) {
  const { x, y, w, h, zoom, scale } = box;
  const c = map.project(at, zoom);
  const size = 256 * scale;
  const left = c.x - w / 2 / scale;
  const top = c.y - h / 2 / scale;
  const jobs = [];
  for (let tx = Math.floor(left / 256); tx * 256 < left + w / scale; tx++) {
    for (let ty = Math.floor(top / 256); ty * 256 < top + h / scale; ty++) {
      jobs.push(loadTile(zoom, tx, ty).then((img) => ({ img, tx, ty })));
    }
  }
  const timeout = new Promise((resolve) => { setTimeout(resolve, 8000, 'timeout'); });
  const tiles = (await Promise.all(jobs.map((j) => Promise.race([j.catch(() => null), timeout])))).filter((t) => t?.img);
  // 細い道が、画像の継ぎ目でもつながるように描き直す
  for (const { img, tx, ty } of tiles) if (img.chizu) chizuShow(img, img.chizu, zoom, false, 2, (dx, dy) => tiles.find((t) => t.tx === tx + dx && t.ty === ty + dy)?.img.chizu, img.michi);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#e8ecef';
  ctx.fillRect(x, y, w, h);
  for (const { img, tx, ty } of tiles) ctx.drawImage(img, x + (tx * 256 - left) * scale, y + (ty * 256 - top) * scale, size + 1, size + 1);
  if (!tiles.length) {
    ctx.fillStyle = '#5a6877';
    ctx.font = postFont(500, 36);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('地図を取得できません', x + w / 2, y + h / 2, w - 20);
    ctx.restore();
    return;
  }
  const r = 27; // 印
  const px = x + w / 2;
  const py = y + h / 2;
  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px - r * 0.8, py - r * 1.6);
  ctx.arc(px, py - r * 2.1, r, Math.PI * 0.85, Math.PI * 0.15);
  ctx.closePath();
  ctx.fillStyle = POST_COLOR.pin;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = r * 0.28;
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px, py - r * 2.1, r * 0.38, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  if (credits.length) {
    // 半角カナは「Zen Kaku Gothic New」に濁点つきの字がないので、全角の字を半分ほどの幅に細めて描く。戻り値は幅
    const writeCredit = (text, left, top, n, draw) => text.split(/([\uFF66-\uFF9F]+)/).reduce((at, part, i) => {
      ctx.font = postFont(400, n);
      const full = i % 2 ? part.normalize('NFKC') : part;
      const wide = ctx.measureText(full).width * (i % 2 ? 0.58 : 1);
      if (draw && part) ctx.fillText(full, at, top, wide);
      return at + wide;
    }, left);
    let cw, letter;
    for (let n = 22; n >= 16; n -= 1) { // 地図の幅に収まる大きさにする
      letter = n;
      cw = Math.max(...credits.map((t) => writeCredit(t, 0, 0, n, false))) + 20;
      if (cw <= w) break;
    }
    const ch = credits.length * 28 + 4;
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(x, y + h - ch, cw, ch);
    ctx.fillStyle = '#333';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    credits.forEach((t, i) => writeCredit(t, x + 10, y + h - ch + 16 + i * 28, letter, true));
  }
  ctx.restore();
}

// 地図は、コメントを1字入れるたびに描き直さないように、場所を直すまで取っておく（shot.maps）
function miniMapOf(shot, box, at, credits) {
  const key = [box.zoom, box.w, box.h, at.lat, at.lng].join();
  if (!shot.maps.has(key)) {
    const canvas = document.createElement('canvas');
    canvas.width = box.w;
    canvas.height = box.h;
    shot.maps.set(key, drawMiniMap(canvas.getContext('2d'), { ...box, x: 0, y: 0 }, at, credits).then(() => canvas));
  }
  return shot.maps.get(key);
}

const MEMO_MAX = 120; // コメントの文字数の上限
const MEMO_ROWS = 5; // コメントの行数の目安。これに収まるように、字を少し小さくする
const NO_HEAD = /^[、。，．・：；？！゛゜ヽヾゝゞ々ー～…）」』】〕〉》”’ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.:;?!)\]}%]/; // 行の頭に置かない字
const NO_TAIL = /[（「『【〔〈《“‘([{]$/; // 行の終わりに置かない字

// 幅に収まるように、行に分ける。英数字は途中で切らない
function wrapText(ctx, text, max) {
  const over = (list) => ctx.measureText(list.join('')).width > max;
  return text.split('\n').flatMap((part) => {
    const rows = [];
    let row = [];
    for (const word of part.match(/[!-~]+|./gu) || []) {
      for (const c of over([word]) ? [...word] : [word]) {
        if (row.length && over([...row, c])) {
          let cut = row.length;
          while (cut && row.length - cut < 4 && (NO_HEAD.test(row[cut] ?? c) || NO_TAIL.test(row[cut - 1]))) cut -= 1;
          if (!cut || row.length - cut > 3) cut = row.length; // 「ーーーー」のような続きは、そのまま切る
          rows.push(row.slice(0, cut).join(''));
          row = row.slice(cut);
        }
        row.push(c);
      }
    }
    return [...rows, row.join('')];
  });
}
// コメントの行と字の大きさを決める。改行が多すぎるときは、最後の行に続けて入れる
function layoutMemo(ctx, memo, max) {
  const lines = memo.replace(/^\s*\n|\s+$/g, '').split('\n');
  const text = [...lines.slice(0, MEMO_ROWS - 1), lines.slice(MEMO_ROWS - 1).join('　')].join('\n').trimEnd();
  if (!text) return { rows: [], size: 0, h: 0 };
  for (let size = 44; ; size -= 2) {
    ctx.font = postFont(500, size);
    const rows = wrapText(ctx, text, max);
    if (rows.length <= MEMO_ROWS || size <= 36) return { rows, size, h: Math.round(rows.length * size * 1.42 + 52) };
  }
}

const IMAGE_W = 1440; // 送る画像の幅
const PHOTO_PART = 0.625; // 縦長の写真のときの、写真の幅の割合
const WIDE = 1.15; // 縦横の比がこれより大きい写真を、横長として扱う

// 場所を直すたびに使うので、写真を画像に入れる大きさまで縮めて持っておく
function shrinkPhoto(img) {
  const { naturalWidth: w, naturalHeight: h } = img;
  const ratio = Math.min(1, (w / h > WIDE ? IMAGE_W : IMAGE_W * PHOTO_PART) / w, IMAGE_W * 1.5 / h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// 縦長や正方形の写真：左に写真、右に地図2枚（上が詳細図、下が広域図）、下に文字。
// 横長の写真：上から 写真・文字・地図2枚（左が詳細図、右が広域図）。
// 文字の欄は、左に住所と場所、右に撮影の時刻と日付。写真を大きく見せるため、低くする
// コメントがあるときは、いちばん下に欄を足す。memo は { date：撮影日時を出すか, on：コメントを出すか, text }
async function buildImage(shot, place, at, memo) {
  const { photo } = shot;
  const timeText = memo.date ? shot.timeText : '';
  const W = IMAGE_W;
  const MAX_H = W * 1.5; // これより縦長だと、LINEのトーク画面で下が切れるおそれがある
  const GAP = 6; // 2枚の地図の間
  const PAD = 48; // 文字の左右の余白
  const PAD_Y = 34; // 文字の上下の余白
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const known = timeText.match(/^(\S+日) (\S+) 撮影$/); // 撮影日時が不明のときは、1行で出す
  const [date, time] = known ? [`${known[1]} 撮影`, known[2]] : [timeText, ''];
  const memoText = memo.on ? memo.text : '';
  if (memoText.trim()) await loadPostFont(memoText, [500]);
  await loadPostFont(place.title + place.landmark + timeText + '地図：国土地理院番街区レベル位置参照情報国土交通省町名勢調査の境界データ（、）を加工e-StatCODH河内長野市オープンデータ「」図参照');

  const width = (font, text) => { ctx.font = font; return ctx.measureText(text).width; };
  const room = W - PAD * 2 - (date && 60) - Math.max(width(postFont(500, 30), date), width(postFont(500, 44), time));
  const fit = (text, weight, size, min) => { // 幅に収まる文字の大きさ
    let n = size;
    while (n > min && width(postFont(weight, n), text) > room) n -= 1;
    return n;
  };
  const big = fit(place.title, 700, 62, 36);
  let rows = place.landmark ? [place.landmark] : [];
  let small = rows.length ? fit(rows[0], 500, 38, 26) : 0;
  if (small < 32 && place.chiban) { // 1行では字が小さくなりすぎるときだけ、地番を次の行に送る
    rows = place.landmark.split(/　(?=（地番：)/);
    small = Math.min(...rows.map((t) => fit(t, 500, 38, 26)));
  }
  const textH = Math.round(PAD_Y * 2 + Math.max(big * 1.16 + (small && 12 + small * (1.16 + (rows.length - 1) * 1.35)), time ? 98 : 0));
  const note = layoutMemo(ctx, memoText, W - PAD * 2);

  const wide = photo.width / photo.height > WIDE;
  // 横長の写真のときの、地図の高さ。コメントで縦に長くなりすぎるときは、写真より先に地図を低くする
  const mapH = wide ? Math.max(460, Math.min(640, Math.floor(MAX_H - textH - note.h - photo.height * W / photo.width))) : 0;
  const ratio = Math.min((wide ? W : W * PHOTO_PART) / photo.width, (MAX_H - textH - note.h - mapH) / photo.height);
  const pw = Math.round(photo.width * ratio);
  const ph = Math.round(photo.height * ratio);
  const half = Math.round((W - GAP) / 2);
  const nearH = Math.round(ph * 0.4);
  const maps = wide // 地図の位置と大きさ
    ? [{ ...IMAGE_MAPS.near, x: 0, y: ph + textH, w: half, h: mapH },
      { ...IMAGE_MAPS.wide, x: half + GAP, y: ph + textH, w: W - half - GAP, h: mapH }]
    : [{ ...IMAGE_MAPS.near, x: pw, y: 0, w: W - pw, h: nearH },
      { ...IMAGE_MAPS.wide, x: pw, y: nearH + GAP, w: W - pw, h: ph - nearH - GAP }];
  canvas.width = W;
  canvas.height = ph + textH + mapH + note.h;
  ctx.fillStyle = POST_COLOR.back;
  ctx.fillRect(0, 0, W, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, wide ? (W - pw) / 2 : 0, 0, pw, ph);
  ctx.fillStyle = '#fff'; // 2枚の地図の間の線
  if (wide) ctx.fillRect(half, ph + textH, GAP, mapH);
  else ctx.fillRect(pw, nearH, W - pw, GAP);
  const drawn = await Promise.all([
    miniMapOf(shot, maps[0], at, []),
    miniMapOf(shot, maps[1], at, ['地図：国土地理院（加工）', ...(place.kyokai ? ['町名：国勢調査の境界データ（e-Stat、CODH）を加工'] : []), ...(place.banchi ? ['番：街区レベル位置参照情報 国土交通省'] : []), ...(place.chiban ? ['地番：河内長野市ｵｰﾌﾟﾝﾃﾞｰﾀ「地番図ﾃﾞｰﾀ」を参照'] : [])]),
  ]);
  drawn.forEach((c, i) => ctx.drawImage(c, maps[i].x, maps[i].y));

  const middle = ph + textH / 2;
  const write = (text, x, y, font, color, max) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, max);
  };
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  write(place.title, PAD, small ? ph + PAD_Y + big * 0.58 : middle, postFont(700, big), POST_COLOR.text, room);
  rows.forEach((t, i) => write(t, PAD, ph + textH - PAD_Y - small * (0.58 + (rows.length - 1 - i) * 1.35), postFont(500, small), POST_COLOR.sub, room));
  ctx.textAlign = 'right';
  if (time) write(time, W - PAD, middle - 26, postFont(500, 44), POST_COLOR.text);
  write(date, W - PAD, time ? middle + 28 : middle, postFont(500, 30), POST_COLOR.sub);
  if (note.h) {
    const top = canvas.height - note.h;
    ctx.fillStyle = POST_COLOR.memo;
    ctx.fillRect(0, top, W, note.h);
    ctx.textAlign = 'left';
    note.rows.forEach((t, i) => write(t, PAD, top + 26 + note.size * 1.42 * (i + 0.5), postFont(500, note.size), POST_COLOR.text));
  }
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画像を作れません'))), 'image/jpeg', 0.88);
  });
  canvas.width = canvas.height = 0; // スマホのメモリーを空ける
  return { blob, maps };
}

// ---------- 4. 確認して共有する ----------
const ymdhm = (d) => `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm(d)}`;

async function usePhoto(file, justShot) {
  const { at, view } = post;
  const placeJob = post.place;
  openSheet('画像を作っています…', '<p class="note">場所と日時を写真に入れています。</p>');
  post.view = view;
  onSheetEnd = endPost;
  const token = ++post.token;
  const src = URL.createObjectURL(file);
  try {
    const [img, place, exif] = await Promise.all([loadImage(src), placeJob, shotTime(file)]);
    const now = new Date();
    const taken = exif || (justShot ? now : null);
    const stamp = taken || now;
    const shot = {
      photo: shrinkPhoto(img), taken, now, maps: new Map(),
      timeText: taken ? `${ymdhm(taken)} 撮影` : `撮影日時不明（${mdhm(now)} 送信）`,
      name: `photo_${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.jpg`,
    };
    post.memo ||= { date: true, on: false, text: '' }; // 「選び直す」で撮り直しても、入力したコメントは残す
    const made = await buildImage(shot, place, at, post.memo);
    if (token !== post.token) return; // 作っている間に閉じられた
    showResult(shot, made, place, at, view);
  } catch (e) {
    if (token !== post.token) return;
    console.error(e);
    openSheet('写真を読み込めませんでした', `<p>別の写真を選ぶか、撮り直してください。</p>
      <div class="btns"><button class="btn main" type="button" data-repost>場所の画面に戻る</button></div>`);
    keepPost(view);
  } finally {
    URL.revokeObjectURL(src);
  }
}

function keepPost(view) {
  post.view = view;
  onSheetEnd = endPost;
}

const SHARE_NOTE = 'LINE以外にも、LoGoチャットやメールで送付先を選ぶことができます。';

function showResult(shot, made, place, at, view) {
  const { taken, now } = shot;
  const { memo } = post;
  const toFile = (blob) => new File([blob], shot.name, { type: 'image/jpeg' });
  let file = toFile(made.blob);
  const canShare = Boolean(navigator.canShare?.({ files: [file] }));
  const days = taken ? Math.floor((now - taken) / 86400000) : 0;
  const warn = !taken ? 'この写真には撮影日時の記録がありません。いつの写真か、LINEで書き添えてください。'
    : days >= 1 ? `この写真は${days}日前に撮影されたものです。` : '';
  openSheet('', `
    <div class="shot made"><div class="pic"><img id="madeImg" alt=""><i id="madeTap" hidden></i><span id="madeBusy" role="status"></span></div></div>
    ${warn ? `<p class="alert old">${esc(warn)}</p>` : ''}
    ${canShare ? '' : '<p class="alert">この端末のブラウザからは直接送れません。画像を保存して、LINEで送ってください。</p>'}
    <div class="btns">${canShare ? '<button class="btn main" type="button" id="postShare">送付先を選択</button>' : ''}<a class="btn ${canShare ? '' : 'main'}" id="madeSave" download="${esc(shot.name)}">画像を保存</a>
      <button class="btn" type="button" data-repost>選び直す</button></div>
    <div class="memo">
      <div><label><input type="checkbox" id="memoDate" ${memo.date ? 'checked' : ''}>撮影日時を表示（印字）する</label></div>
      <div><label><input type="checkbox" id="memoOn" ${memo.on ? 'checked' : ''}>コメントを挿入する</label></div>
      <div id="memoBox" ${memo.on ? '' : 'hidden'}><textarea id="memoText" rows="5" maxlength="${MEMO_MAX}" aria-label="コメント" placeholder="入力を確定すると、上の画像に入ります">${esc(memo.text)}</textarea>
        <div class="end"><p class="note" id="memoCount"></p><button class="btn" type="button" id="memoDone">入力を確定</button></div></div>
    </div>
    <p class="note send" id="postNote">${canShare ? SHARE_NOTE : ''}</p>`);
  $('sheetTitle').innerHTML = '<span class="ask">場所がずれているときは地図の部分をタップしてください。</span><button class="link" type="button" id="madeHere">現在地に移動</button>';
  keepPost(view);
  const [img, tap, busy, share, save, note, here] = ['madeImg', 'madeTap', 'madeBusy', 'postShare', 'madeSave', 'postNote', 'madeHere'].map($);

  const [memoDate, memoOn, memoBox, memoText, memoCount] = ['memoDate', 'memoOn', 'memoBox', 'memoText', 'memoCount'].map($);

  // できた画像を画面に出し、送れる・保存できるようにする
  const show = () => {
    const old = post.url;
    post.url = URL.createObjectURL(file);
    img.onload = () => {
      tap.hidden = true;
      if (old) URL.revokeObjectURL(old);
      if (document.activeElement === memoText) memoBox.scrollIntoView({ block: 'nearest' }); // 画像が伸びて、入力欄が下に隠れたとき
    };
    img.src = save.href = post.url;
    img.alt = `${place.title}の写真。${memo.date ? '場所と日時' : '場所'}、地図2枚${memo.on && memo.text.trim() ? '、コメント' : ''}入り`;
    if (share) share.disabled = false;
    busy.textContent = '';
  };
  show();

  // 場所（post.at）、撮影日時、コメントの変更に合わせて、画像を作り直す。終わるまでは前の画像を送れないようにする
  let job = 0;
  let unsaved = false; // まだ画像に入れていないコメントがあるか
  const remake = async () => {
    const mine = ++job;
    unsaved = false;
    const { token, at: next } = post;
    const late = () => mine !== job || token !== post.token; // 待つ間に、閉じた・もう一度直した
    if (share) share.disabled = true;
    save.removeAttribute('href');
    if (next !== at) busy.textContent = '場所を直しています…';
    note.textContent = canShare ? SHARE_NOTE : '';
    try {
      const nextPlace = next === at ? place : await post.place;
      if (late()) return;
      const nextMade = await buildImage(shot, nextPlace, next, memo);
      if (late()) return;
      [at, place, made, file] = [next, nextPlace, nextMade, toFile(nextMade.blob)];
    } catch (e) {
      if (late()) return;
      console.error(e);
      if (next === at) { // 前の画像は、いまの選択やコメントと違うので、送れないままにする
        busy.textContent = '画像を作れませんでした';
        return;
      }
      post.at = at; // 直す前の場所に戻す
      await remake();
      if (token === post.token) note.textContent = '場所を直せませんでした。もう一度、地図をタップしてください。';
      return;
    }
    show();
  };
  const move = (latlng) => {
    post.token++;
    post.at = { lat: latlng.lat, lng: latlng.lng };
    post.place = placeOf(post.at);
    shot.maps = new Map();
    remake();
  };

  const count = () => { memoCount.textContent = `${memoText.value.length}／${MEMO_MAX}字${memoText.value.trimEnd().split('\n').length > MEMO_ROWS ? `（改行は${MEMO_ROWS}行までです。続きは${MEMO_ROWS}行目に入ります）` : ''}`; };
  count();
  memoDate.addEventListener('change', () => { memo.date = memoDate.checked; remake(); });
  memoOn.addEventListener('change', () => {
    memo.on = memoOn.checked;
    memoBox.hidden = !memo.on;
    if (memo.on) { memoText.focus(); memoBox.scrollIntoView({ block: 'nearest' }); }
    if (unsaved || memo.text.trim()) remake();
  });
  // 1字ごとに画像を作り直すと、スマホで画面がちらつくので、入力を終えたとき（欄から離れたとき）にまとめて入れる
  const enter = () => { if (unsaved) remake(); };
  memoText.addEventListener('input', () => {
    memo.text = memoText.value;
    count();
    if (!unsaved) { // 画像に入れるまでは、コメントが古いままの画像を送れないようにする
      unsaved = true;
      job++;
      if (share) share.disabled = true;
      save.removeAttribute('href');
    }
    if (document.activeElement !== memoText) enter(); // 欄から離れた後に、変換が決まったとき
  });
  memoText.addEventListener('blur', enter);
  $('memoDone').addEventListener('click', () => {
    memoText.blur();
    enter();
    $('sheetBody').scrollTop = 0; // できた画像を見せる
  });
  // 変換を取り消す Esc で、画面が閉じないようにする
  memoText.addEventListener('keydown', (e) => { if (e.isComposing || e.keyCode === 229) e.stopPropagation(); });

  img.addEventListener('click', (e) => {
    const k = IMAGE_W / img.clientWidth;
    const [x, y] = [e.offsetX * k, e.offsetY * k];
    const m = made.maps.find((b) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h);
    if (!m) return; // 写真や文字の所
    tap.style.left = `${e.offsetX}px`;
    tap.style.top = `${e.offsetY}px`;
    tap.hidden = false;
    here.textContent = '現在地に移動';
    move(map.unproject(map.project(at, m.zoom).add([(x - m.x - m.w / 2) / m.scale, (y - m.y - m.h / 2) / m.scale]), m.zoom));
  });
  here.addEventListener('click', () => locate(here, move));
  share?.addEventListener('click', async () => {
    try {
      // 文章も一緒に渡すと写真を受け取れないアプリがあるため、画像だけを渡す
      await navigator.share({ files: [file] });
      note.textContent = '共有画面に渡しました。送れたかどうかは、LINEのトーク画面で確かめてください。';
    } catch (e) {
      if (e.name === 'AbortError') return; // 送り先を選ばずに閉じた
      console.error(e);
      note.textContent = '共有画面を開けませんでした。「画像を保存」してから、LINEで送ってください。';
    }
  });
}

// Androidでは、キーボードをしまっても入力欄から離れたことにならないので、画面の高さが戻ったら離れたことにする
let lowest = Infinity; // 入力中の、いちばん低い画面の高さ
window.visualViewport?.addEventListener('resize', () => {
  const box = $('memoText');
  if (!box || document.activeElement !== box) { lowest = Infinity; return; }
  lowest = Math.min(lowest, visualViewport.height * visualViewport.scale);
  if (visualViewport.height * visualViewport.scale > lowest + 150) box.blur();
});

$('sheetBody').addEventListener('change', (e) => {
  const file = e.target.type === 'file' && e.target.files[0];
  if (file) usePhoto(file, 'shoot' in e.target.dataset);
});
$('sheetBody').addEventListener('click', (e) => {
  if (e.target.closest('[data-repost]')) openPost(L.latLng(post.at));
});
