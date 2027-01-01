// 「ハザードマップ等」を3Dで見る試験版。起伏は国土地理院の標高タイル（10m間隔）。本体の「3D表示へ」から開く。
const LIB = 'https://unpkg.com/maplibre-gl@6.23.1/dist';
const { Map: Map3D, NavigationControl, GeolocateControl, ScaleControl, AttributionControl, Popup, Marker, addProtocol, setWorkerUrl } = await import(`${LIB}/maplibre-gl.mjs`);
// 別のサイトにある部品は、そのままでは裏で動かせないので、読み込むだけの小さなファイルを挟む
setWorkerUrl(URL.createObjectURL(new Blob([`import '${LIB}/maplibre-gl-worker.mjs';`], { type: 'text/javascript' })));

const { buildingsNear } = await import('./tatemono.js?4');

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const count = window.count3d = { n: 0, bytes: 0, failed: new Set() }; // 読み込みの回数と量（確認用）

// ---------- 画像を読む ----------
// 404（その場所に画像がない）は null。通信の失敗は、少し待って2回までやり直す
async function read(url, signal) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      count.n++;
      count.bytes += buf.byteLength;
      return buf;
    } catch (e) {
      if (signal.aborted || i >= 2) throw e;
      await new Promise((next) => { setTimeout(next, 700 * (i + 1)); });
    }
  }
}
const canvasOf = (size) => { const c = document.createElement('canvas'); c.width = c.height = size; return c; };
const pngOf = (c) => new Promise((ok) => { c.toBlob((b) => ok(b.arrayBuffer()), 'image/png'); });
const clearTile = await pngOf(canvasOf(1));
const trouble = (kind, bad) => {
  bad ? count.failed.add(kind) : count.failed.delete(kind);
  $('trouble').hidden = !count.failed.size;
  $('trouble').textContent = `${[...count.failed].join('、')}の一部を取得できませんでした。${count.failed.has('ハザード情報') ? '色がなくても安全とは限りません。' : ''}`;
};
const watch = (kind, work) => async ({ url }, stop) => {
  try { return { data: await work(url.replace(/^\w+:\/\//, 'https://'), stop.signal) }; } catch (e) {
    if (!stop.signal.aborted) trouble(kind, true);
    throw e;
  }
};
addProtocol('hazard', watch('ハザード情報', async (url, signal) => (await read(url, signal)) ?? clearTile.slice(0)));
addProtocol('photo', watch('地図の画像', async (url, signal) => (await read(url, signal)) ?? clearTile.slice(0)));
// 標高タイルを、地図の部品が読める書き方に直す。海などの「値なし」は0mにする
addProtocol('dem', watch('標高', async (url, signal) => {
  const c = canvasOf(256);
  const g = c.getContext('2d', { willReadFrequently: true });
  const buf = await read(url, signal);
  if (buf) g.drawImage(await createImageBitmap(new Blob([buf]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }), 0, 0);
  const d = g.getImageData(0, 0, 256, 256);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = d.data[i] * 65536 + d.data[i + 1] * 256 + d.data[i + 2];
    const h = !buf || v === 8388608 ? 0 : (v < 8388608 ? v : v - 16777216) * 0.01;
    const n = Math.round((h + 32768) * 256);
    d.data[i] = n >> 16; d.data[i + 1] = (n >> 8) & 255; d.data[i + 2] = n & 255; d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  return pngOf(c);
}));

// ---------- 地図 ----------
const GSI = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>';
const raster = (tiles, maxzoom, attribution, minzoom = 5) => ({ type: 'raster', tiles: [tiles], tileSize: 256, minzoom, maxzoom, attribution });
const empty = { type: 'FeatureCollection', features: [] };
const names = Object.values(HAZARD_TILES).flat();
const road = (list) => ({
  type: 'FeatureCollection',
  features: list.map((item, i) => ({
    type: 'Feature', properties: { i },
    geometry: item.lines ? { type: 'MultiLineString', coordinates: item.lines.map((l) => l.map(([y, x]) => [x, y])) } : { type: 'Point', coordinates: [item.lng, item.lat] },
  })),
});
// 下の地図にまだ載っていない公園（kouen.js）。読めなかったときは、出さないだけにする
const parks = typeof KOUEN === 'undefined' ? [] : KOUEN.flatMap(({ name, sub, areas }) => areas.map((a) => ({ ...a, text: `${name}\n${sub}`, ring: [...a.ring, a.ring[0]].map(([y, x]) => [x, y]) })));
const parkData = (geometry) => ({ type: 'FeatureCollection', features: parks.map((a) => ({ type: 'Feature', properties: { text: a.text, from: a.from - 1 }, geometry: geometry(a) })) }); // 3Dの拡大率は、2Dより1小さい
const parkColor = (name) => (parks.length ? { fill: KOUEN_FILL, line: KOUEN_LINE, text: KOUEN_TEXT }[name] : '#000');
// 公園になる前の建物（取り壊した団地）。建物のデータが古いので、公園の中にあるものは出さない
const inPark = ({ geometry: { coordinates: [ring] } }) => {
  const [x, y] = [0, 1].map((k) => ring.slice(1).reduce((sum, p) => sum + p[k], 0) / (ring.length - 1));
  return parks.some((a) => a.ring.reduce((inside, [x1, y1], i) => {
    const [x2, y2] = a.ring[i && i - 1];
    return (y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1 ? !inside : inside;
  }, false));
};
const EKIMAE = 'lat=34.4512&lng=135.5731&z=17'; // 場所の指定がないとき（URLだけで開いたとき）は、建物が見える河内長野駅前から始める
const from = new URLSearchParams(location.hash.slice(1) || location.search.slice(1) || EKIMAE); // #lat=&lng=&z= で、見る場所を受け取る。z は本体の地図の拡大率（3Dの地図より1大きい）
const AREA = [[135.2, 34.2], [135.85, 34.65]]; // 3Dで見られる範囲（西南の端と東北の端）
const [lng0, lat0] = [Number(from.get('lng')), Number(from.get('lat'))];
const inArea = lng0 > AREA[0][0] && lng0 < AREA[1][0] && lat0 > AREA[0][1] && lat0 < AREA[1][1]; // 範囲の外から来たときは、河内長野市を開く
const map = window.map3d = new Map3D({
  container: 'map', center: inArea ? [lng0, lat0] : [135.565, 34.405], zoom: (inArea && Number(from.get('z')) - 1) || 13.3,
  pitch: 62, maxPitch: 80, minZoom: 10, maxZoom: 18.5, maxBounds: AREA,
  pixelRatio: Math.min(2, devicePixelRatio || 1), attributionControl: false,
  style: {
    version: 8,
    sources: {
      pale: raster('photo://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', 18, GSI),
      photo: raster('photo://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', 18, GSI),
      dem: { type: 'raster-dem', tiles: ['dem://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png'], tileSize: 256, minzoom: 8, maxzoom: 14, encoding: 'terrarium' },
      ...Object.fromEntries(names.map((n) => [n, raster(`hazard://disaportaldata.gsi.go.jp/raster/${n}/{z}/{x}/{y}.png`, 17, '<a href="https://disaportal.gsi.go.jp/" target="_blank" rel="noopener">ハザードマップポータルサイト</a>')])),
      kisei: { type: 'geojson', data: road(KISEI), attribution: '道路防災情報：近畿地方整備局のデータを加工' },
      kansui: { type: 'geojson', data: road(KANSUI) },
      kouen: { type: 'geojson', data: parkData((a) => ({ type: 'Polygon', coordinates: [a.ring] })) },
      kouenNa: { type: 'geojson', data: parkData((a) => ({ type: 'Point', coordinates: [a.label[1], a.label[0]] })) },
      lots: { type: 'geojson', data: empty, attribution: '地番図：河内長野市オープンデータを加工。2026年1月1日時点の参考図のため、土地の境界や権利を示すものではありません' },
      lotNos: { type: 'geojson', data: empty },
      tatemono: { type: 'geojson', data: empty, attribution: '建物：<a href="https://www.mlit.go.jp/plateau/" target="_blank" rel="noopener">国土交通省 PLATEAU</a>（河内長野市2025年度・和泉市2023年度・堺市2024年度）を加工。屋根の色は国土地理院の航空写真を加工、壁の色は推定' },
    },
    layers: [
      { id: 'pale', type: 'raster', source: 'pale', layout: { visibility: 'none' } },
      { id: 'photo', type: 'raster', source: 'photo' },
      { id: 'kouen', type: 'fill', source: 'kouen', paint: { 'fill-color': parkColor('fill'), 'fill-opacity': 0.5 } },
      { id: 'kouenLine', type: 'line', source: 'kouen', paint: { 'line-color': parkColor('line'), 'line-width': 1.5, 'line-opacity': 0.9 } },
      ...names.map((n) => ({ id: n, type: 'raster', source: n, paint: { 'raster-opacity': HAZARD_OPACITY_PHOTO, 'raster-fade-duration': 0 } })),
      { id: 'lots', type: 'line', source: 'lots', minzoom: 14.5, paint: { 'line-color': CHIBAN_LINE, 'line-width': ['interpolate', ['linear'], ['zoom'], 14.5, 0.6, 18, 2] } },
      { id: 'kiseiEdge', type: 'line', source: 'kisei', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 8 } },
      { id: 'kisei', type: 'line', source: 'kisei', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ee272f', 'line-width': 4.5 } },
      { id: 'tatemono', type: 'fill-extrusion', source: 'tatemono', minzoom: 14.5, paint: { 'fill-extrusion-color': ['get', 'wall'], 'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-vertical-gradient': false } },
      { id: 'yane', type: 'fill-extrusion', source: 'tatemono', minzoom: 14.5, paint: { 'fill-extrusion-color': ['get', 'roof'], 'fill-extrusion-base': ['get', 'h'], 'fill-extrusion-height': ['+', ['get', 'h'], 0.4] } }, // 屋根：建物の上に薄い板を載せる
      { id: 'kouenNa', type: 'symbol', source: 'kouenNa', filter: ['>=', ['zoom'], ['get', 'from']], layout: { 'text-field': ['get', 'text'], 'text-size': 12, 'text-font': ['Bold', 'Helvetica Neue', 'Segoe UI', 'Roboto', 'sans-serif'], 'text-allow-overlap': true }, paint: { 'text-color': parkColor('text'), 'text-halo-color': '#fff', 'text-halo-width': 1.6 } },
      { id: 'lotNos', type: 'symbol', source: 'lotNos', minzoom: 17, layout: { 'text-field': ['get', 'no'], 'text-size': 10.5, 'text-font': ['Light', 'Helvetica Neue', 'Segoe UI', 'Roboto', 'sans-serif'], 'symbol-sort-key': ['get', 'order'], 'text-padding': 5 }, paint: { 'text-color': CHIBAN_TEXT, 'text-halo-color': '#fff', 'text-halo-width': 0.9 } },
      { id: 'kansui', type: 'symbol', source: 'kansui', layout: { 'icon-image': 'kansui', 'icon-allow-overlap': true } },
    ],
    terrain: { source: 'dem', exaggeration: 1 },
    light: { anchor: 'viewport', color: '#fff', intensity: 0.22, position: [1.15, 210, 30] }, // 影を弱めて、壁を実際の色に近づける
    sky: { 'sky-color': '#7db7e8', 'horizon-color': '#e6f1f8', 'fog-color': '#e6f1f8', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 },
  },
  locale: { 'NavigationControl.ZoomIn': '拡大', 'NavigationControl.ZoomOut': '縮小', 'NavigationControl.ResetBearing': '北を上に戻す', 'GeolocateControl.FindMyLocation': '現在地', 'GeolocateControl.LocationNotAvailable': '現在地が分かりません' },
});
map.addControl(new NavigationControl({ showCompass: false }));
map.addControl(new NavigationControl({ showZoom: false })); // 方角だけを離して置く
map.addControl(new GeolocateControl({ fitBoundsOptions: { maxZoom: 16 } }));
map.addControl(new ScaleControl({ maxWidth: 90 }), 'bottom-left');
map.addControl(new AttributionControl({ compact: true, customAttribution: GSI }));

const icon = new Image(60, 60);
icon.onload = () => { if (!map.hasImage('kansui')) map.addImage('kansui', icon, { pixelRatio: 2 }); };
icon.src = `data:image/svg+xml,${encodeURIComponent(KANSUI_ICON.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" '))}`;

// ---------- 地番図：画面の真ん中の近くだけを読む（斜めから見ると、遠くまで画面に入るため） ----------
// 前に出した所からあまり動いていなければ、作り直さない（作り直しは重く、回転や傾きを変えただけでも画面が止まるため）
const shown = {};
const already = (kind, { lat, lng }, far) => {
  const s = shown[kind];
  return s && Math.hypot(lat - s.lat, (lng - s.lng) * CHIBAN_COS) < s.far * 0.25 && far < s.far * 1.2 && far > s.far * 0.6;
};
let lotToken = 0;
async function updateLots() {
  const token = ++lotToken;
  const zoom = map.getZoom();
  if (zoom < 14.5 && (on.chiban || on.tatemono)) return note('拡大すると地番図（河内長野市のみ）と建物が出ます。');
  if (!on.chiban) return note('');
  const { lat, lng } = map.getCenter();
  const far = Math.min(1500, 700 * 2 ** (16 - zoom)) / 0.111;
  if (already('lots', { lat, lng }, far / 1e6)) return note(shown.lots.text);
  const [y, x] = [(lat - 34) * 1e6, (lng - 135) * 1e6];
  try {
    const index = await loadChibanIndex();
    const ids = chibanCellsIn(index, y - far, x - far / CHIBAN_COS, y + far, x + far / CHIBAN_COS);
    const lots = (await loadChibanCells(index, ids)).flat();
    if (token !== lotToken) return;
    const at = (py, px) => [135 + px / 1e6, 34 + py / 1e6];
    const near = lots.filter((l) => l.bottom < y + far && l.top > y - far && l.west < x + far / CHIBAN_COS && l.east > x - far / CHIBAN_COS);
    const lines = near.map((l) => ({ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: l.rings.map((r) => {
      const p = [];
      for (let i = 0; i < r.length; i += 2) p.push(at(r[i], r[i + 1]));
      p.push(p[0]);
      return p;
    }) } }));
    const nos = near.filter((l) => l.no).map((l) => ({ type: 'Feature', properties: { no: l.no, order: -Math.max(l.top - l.bottom, l.east - l.west) }, geometry: { type: 'Point', coordinates: at(...(l.from || [l.y, l.x])) } }));
    map.getSource('lots').setData({ type: 'FeatureCollection', features: lines });
    map.getSource('lotNos').setData({ type: 'FeatureCollection', features: nos });
    shown.lots = { lat, lng, far: far / 1e6, text: lots.length ? '' : '地番図があるのは河内長野市だけです。' };
    note(shown.lots.text);
  } catch (e) {
    console.error(e);
    if (token === lotToken) note('地番図を取得できませんでした。通信状況を確認してください。');
  }
}
// ---------- 建物：画面の真ん中の近くだけを読む ----------
let bldgToken = 0;
async function updateBuildings() {
  const token = ++bldgToken;
  const zoom = map.getZoom();
  const { lng, lat } = map.getCenter();
  const far = Math.min(1200, 700 * 2 ** (16 - zoom)) / 111000;
  if (!on.tatemono || zoom < 14.5 || already('tatemono', { lat, lng }, far)) return busy(false);
  busy(true);
  try {
    await buildingsNear(lng, lat, far, (features) => {
      if (token === bldgToken) map.getSource('tatemono').setData({ type: 'FeatureCollection', features: features.filter((f) => !inPark(f)) });
    });
    if (token === bldgToken) shown.tatemono = { lat, lng, far };
    trouble('建物', false);
  } catch (e) { console.error(e); trouble('建物', true); }
  if (token === bldgToken) whenDrawn(() => { if (token === bldgToken) busy(false); });
}
// 読み込みに時間がかかるときだけ、地図の中ほどに知らせを出す
const busyBox = Object.assign(document.createElement('div'), { id: 'busy', hidden: true, textContent: '建物を読み込んでいます…' });
busyBox.setAttribute('role', 'status');
map.getContainer().append(busyBox);
let busyTimer;
function busy(yes) {
  clearTimeout(busyTimer);
  if (yes) busyTimer = setTimeout(() => { busyBox.hidden = false; }, 400);
  else busyBox.hidden = true;
}
function whenDrawn(done) { // 建物が地図に載るまで待つ
  if (map.isSourceLoaded('tatemono')) { done(); return; }
  const look = (e) => {
    if (e.sourceId !== 'tatemono' || !map.isSourceLoaded('tatemono')) return;
    map.off('sourcedata', look);
    done();
  };
  map.on('sourcedata', look);
}
// 開いたときは、量の少ない建物を先に読み、その後で地番図を読む（待つのは長くても5秒）
let first = true;
async function update() {
  const work = updateBuildings();
  if (first) {
    await Promise.race([work, new Promise((next) => { setTimeout(next, 5000); })]);
    first = false;
  }
  updateLots();
}

const HOWTO = matchMedia('(pointer: coarse)').matches ? '1本指で移動、2本指で回転・拡大、2本指の上下で傾き。' : '左ドラッグで移動、右ドラッグで回転・傾き、ホイールで拡大。';
const note = (text) => { $('note').textContent = HOWTO + text; }; // 操作の説明はいつも出し、知らせがあれば後に続ける

// ---------- ボタン ----------
const ITEMS = { flood: '洪水・内水', dosha: '土砂災害', road: '道路防災情報', chiban: '地番図', tatemono: '建物', photo: '航空写真' };
const on = { flood: true, dosha: true, road: true, chiban: true, tatemono: true, photo: true };
const LAYERS = { ...HAZARD_TILES, road: ['kisei', 'kiseiEdge', 'kansui'], chiban: ['lots', 'lotNos'], tatemono: ['tatemono', 'yane'], photo: ['photo'] };
$('items').innerHTML = Object.entries(ITEMS).map(([id, name]) => `<button type="button" data-item="${id}" aria-pressed="true">${name}</button>`).join('');
$('back').onclick = () => {
  const { lat, lng } = map.getCenter();
  $('back').href = `./#lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&z=${Math.round(map.getZoom() + 1)}`;
};
$('items').onclick = (e) => {
  const id = e.target.dataset.item;
  if (!id) return;
  on[id] = !on[id];
  e.target.setAttribute('aria-pressed', on[id]);
  for (const l of LAYERS[id]) map.setLayoutProperty(l, 'visibility', on[id] ? 'visible' : 'none');
  if (id === 'photo') {
    map.setLayoutProperty('pale', 'visibility', on.photo ? 'none' : 'visible');
    for (const n of names) map.setPaintProperty(n, 'raster-opacity', on.photo ? HAZARD_OPACITY_PHOTO : HAZARD_OPACITY);
  }
  if (id === 'chiban') updateLots();
  if (id === 'tatemono') { updateLots(); updateBuildings(); }
};
$('bar').onclick = ({ target: t }) => {
  if (t.dataset.high) {
    map.setTerrain({ source: 'dem', exaggeration: Number(t.dataset.high) });
    for (const b of $('bar').querySelectorAll('[data-high]')) b.setAttribute('aria-pressed', b === t);
  }
};
// ---------- 地図のタップ ----------
const METER = 1 / 111000; // 緯度の1mぶん
const COS = Math.cos(34.45 * Math.PI / 180);
const insideOf = ({ geometry: g }, x, y) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flat().reduce((yes, r) => r.reduce((now, [ax, ay], i) => {
  const [bx, by] = r[(i || r.length) - 1];
  return (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !now : now;
}, yes), false);
// いま見ている目の位置と向き。focus は、目から画面までの距離（px）
function eyeNow() {
  const { lat, lng } = map.getCenter();
  const focus = map.getContainer().clientHeight / 2 / Math.tan(map.getVerticalFieldOfView() * Math.PI / 360);
  const far = focus * 40075017 * Math.cos(lat * Math.PI / 180) / 512 / 2 ** map.getZoom();
  const [tilt, turn] = [map.getPitch() * Math.PI / 180, map.getBearing() * Math.PI / 180];
  return { focus, tilt, turn, lat: lat - far * Math.sin(tilt) * Math.cos(turn) * METER, lng: lng - far * Math.sin(tilt) * Math.sin(turn) * METER / COS, high: map.getCenterElevation() + far * Math.cos(tilt) };
}
// タップした場所。建物に当たったときは、その建物の中の場所にする（そのままでは、建物の後ろの地面になるため）。空なら null
function tapped({ point, lngLat }) {
  const back = map.project(lngLat);
  if (Math.hypot(back.x - point.x, back.y - point.y) > 20) return null;
  const { lat, lng } = lngLat;
  const hit = on.tatemono && map.queryRenderedFeatures(point, { layers: ['yane', 'tatemono'] })[0];
  if (!hit) return { lat, lng };
  // 目の位置から地面へ向かう線の上を、屋根の高さから地面まで下り、最初に建物の中に入る所を探す
  const eye = eyeNow();
  const ring = hit.geometry.coordinates.flat(hit.geometry.type === 'Polygon' ? 0 : 1)[0];
  const [mx, my] = ring.reduce(([x, y], p) => [x + p[0] / ring.length, y + p[1] / ring.length], [0, 0]);
  const ground = map.queryTerrainElevation(lngLat) ?? 0;
  const foot = map.queryTerrainElevation([mx, my]) ?? ground;
  for (let h = hit.properties.h + 0.4; h > -3; h -= 0.4) {
    const t = Math.max(0, (foot + h - ground) / (eye.high - ground));
    const [x, y] = [lng + (eye.lng - lng) * t, lat + (eye.lat - lat) * t];
    if (insideOf(hit, x, y)) return { lat: y, lng: x };
  }
  return { lat: my, lng: mx }; // 見つからなければ、建物の真ん中
}
// 選んだ場所の印。建物の中なら、手前の建物とまぎれないように、屋上に立てる
window.pin3d = (element) => {
  const pin = new Marker({ element, anchor: 'bottom', opacityWhenCovered: '1' });
  let high = 0;
  const lift = () => {
    const { lat, lng } = pin.getLngLat();
    const eye = eyeNow();
    const ground = map.queryTerrainElevation([lng, lat]) ?? 0;
    const flat = (Math.sin(eye.turn) * (lng - eye.lng) * COS + Math.cos(eye.turn) * (lat - eye.lat)) / METER; // 目から見た奥行き（m）
    const yAt = (z) => -eye.focus * (flat * Math.cos(eye.tilt) + (z - eye.high) * Math.sin(eye.tilt)) / (flat * Math.sin(eye.tilt) - (z - eye.high) * Math.cos(eye.tilt));
    pin.setOffset([0, high && on.tatemono ? yAt(ground + high) - yAt(ground) : 0]);
  };
  const look = () => {
    const { lat, lng } = pin.getLngLat();
    high = Math.max(0, ...map.querySourceFeatures('tatemono').filter((f) => insideOf(f, lng, lat)).map((f) => f.properties.h));
    lift();
  };
  return {
    set(at) { pin.setLngLat(at); look(); },
    add() { pin.addTo(map); map.on('move', lift); map.on('idle', look); },
    remove() { pin.remove(); map.off('move', lift); map.off('idle', look); },
  };
};
for (const name of ['dblclick', 'zoomstart', 'movestart']) map.on(name, () => window.photoTap?.(null));
let popup;
map.on('click', (e) => {
  const picking = !$('sheet').hidden; // 写真の場所を選んでいるときは、説明を出さずに場所を選び直す
  const box = [[e.point.x - 12, e.point.y - 12], [e.point.x + 12, e.point.y + 12]];
  const hit = map.queryRenderedFeatures(box, { layers: ['kansui', 'kisei'] })[0];
  if (picking || !hit) {
    if (popup?.isOpen()) return; // 説明を閉じるだけにする
    const at = tapped(e);
    if (at) window.photoTap?.(at);
    return;
  }
  const item = (hit.layer.id === 'kisei' ? KISEI : KANSUI)[hit.properties.i];
  popup = new Popup({ maxWidth: '260px' }).setLngLat(e.lngLat).setHTML(hit.layer.id === 'kisei'
    ? `<b>大雨で通行止めになる区間</b>${esc(item.road)}<br>${esc(item.from)}〜${esc(item.to)}<br>基準：${esc(item.rule)}<br>いま通行止めという意味ではありません。`
    : `<b>冠水想定箇所</b>${esc(item.name)}<br>${esc(item.road)}`).addTo(map);
});
map.once('load', () => { try { localStorage.setItem('seen3d', Date.now()); } catch { /* 残せなくても続ける */ } }); // 最近見た人には、本体で通信量の注意を出さない
note('');
map.once('style.load', update); // 航空写真などがそろうのを待たずに始める
map.on('moveend', update);
map.once('idle', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')); // 出典は「i」を押すと出る
map.on('error', (e) => console.error('地図のエラー', e.error?.message || e));
