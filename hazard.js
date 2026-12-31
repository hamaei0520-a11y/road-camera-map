'use strict';
// 「ハザードマップ等」の画面で重ねる、洪水・内水、土砂災害、道路防災情報、航空写真。app.js から使う。
// 洪水・内水、土砂災害は「ハザードマップポータルサイト」のオープンデータを、そのつど読み込む。
// 道路防災情報は douro.js（近畿地方整備局のデータを加工したもの）を使う。

const HAZARD_TILES = {
  flood: ['01_flood_l2_shinsuishin_data', '02_naisui_data'],
  dosha: ['05_jisuberikeikaikuiki', '05_dosekiryukeikaikuiki', '05_kyukeishakeikaikuiki'],
};
// 下の地図が読めるように、少し透かす。航空写真のときは、建物や道が見分けられるように、もっと透かす
const HAZARD_OPACITY = 0.7;
const HAZARD_OPACITY_PHOTO = 0.4;
const DOURO_PAGE = 'https://www.kkr.mlit.go.jp/road/doro_bosaijoho_webmap/';

// 区域のない所は、画像そのものがない（404）。通信の失敗と見分けて、「区域なし」と誤解させないようにする
const HazardLayer = L.GridLayer.extend({
  options: {
    pane: 'hazard', maxNativeZoom: 17, maxZoom: 20, updateWhenIdle: false, updateWhenZooming: false, keepBuffer: 1, // 指で動かしている間も、次の画像を読む
    attribution: '<a href="https://disaportal.gsi.go.jp/" target="_blank" rel="noopener">ハザードマップポータルサイト</a>',
  },
  initialize(name, opacity, onStatus) {
    L.setOptions(this, { opacity });
    this._name = name;
    this.on('load', onStatus);
    this.on('tileunload', (e) => e.tile.stop.abort());
  },
  createTile(at, done) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = BLANK; // 画像のない img には、ブラウザが薄い枠を描いてしまう
    img.stop = new AbortController();
    this._read(img, `https://disaportaldata.gsi.go.jp/raster/${this._name}/${at.z}/${at.x}/${at.y}.png`)
      .then(() => done(null, img), (e) => { img.failed = !img.stop.signal.aborted; done(e, img); });
    return img;
  },
  async _read(img, url) {
    const { signal } = img.stop;
    let res;
    for (let i = 0; !res; i++) {
      try {
        const got = await fetch(url, { signal });
        if (got.status === 404) return;
        if (!got.ok) throw new Error(`HTTP ${got.status}`);
        res = await got.blob();
      } catch (e) {
        if (signal.aborted || i >= 1) throw e;
        await new Promise((next) => { setTimeout(next, 1200); }); // 一度だけ、少し待ってやり直す
      }
    }
    img.src = URL.createObjectURL(res);
    try { await img.decode(); } finally { URL.revokeObjectURL(img.src); }
  },
  failed() { return Object.values(this._tiles || {}).some((t) => t.current && t.el.failed); },
});

// 航空写真。画面のすぐ外側（SAKIYOMI の幅）も先に読み、動かしたときに欠けて見えないようにする
const SAKIYOMI = 100; // px
function photoLayer(opacity) {
  const layer = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', {
    pane: 'photo', maxZoom: 20, maxNativeZoom: 18, opacity, updateWhenIdle: false,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>',
  });
  layer.lack = () => Object.values(layer._tiles || {}).some((t) => t.current && t.el.lack); // いま出している中に、読めなかった写真があるか
  const area = layer._getTiledPixelBounds;
  layer._getTiledPixelBounds = function (center) {
    const b = area.call(this, center);
    if (!this.ready) return b; // 開いたときは、見える所だけを急いで読む
    return L.bounds(b.min.subtract([SAKIYOMI, SAKIYOMI]), b.max.add([SAKIYOMI, SAKIYOMI]));
  };
  return layer;
}

// 事前通行規制区間（赤い線）と、道路の冠水想定箇所（黄色い三角）
function douroLayer(onKisei, onKansui) {
  const group = L.layerGroup([], { attribution: '道路防災情報：近畿地方整備局のデータを加工' });
  const line = (item, options) => L.polyline(item.lines, { pane: 'douro', bubblingMouseEvents: false, ...options });
  for (const item of KISEI) line(item, { color: '#fff', weight: 8, opacity: 0.9, interactive: false }).addTo(group);
  for (const item of KISEI) line(item, { color: '#ee272f', weight: 4.5, interactive: false }).addTo(group);
  for (const item of KISEI) line(item, { weight: 24, opacity: 0 }).on('click', () => onKisei(item)).addTo(group); // 指で押しやすくする
  for (const item of KANSUI) {
    L.marker([item.lat, item.lng], {
      icon: L.divIcon({ className: 'kansui', iconSize: [30, 30], html: KANSUI_ICON }), zIndexOffset: -1000,
      title: `冠水想定箇所 ${item.name || item.road}`, alt: `冠水想定箇所 ${item.name || item.road}`,
    }).on('click', () => onKansui(item)).addTo(group);
  }
  return group;
}
const KANSUI_ICON = '<svg viewBox="0 0 24 24"><path d="M12 3L22.5 21H1.5z" fill="#ffd43b" stroke="#222" stroke-width="1.8" stroke-linejoin="round"/><path d="M6.5 17.5c1.8-1.8 3.600-1.8 5.5 0s3.700 1.8 5.5 0M12 8.5v5" fill="none" stroke="#222" stroke-width="1.8" stroke-linecap="round"/></svg>';

// 色の意味（色と区切りは「重ねるハザードマップ」の凡例と同じ）
const DEPTH_LEGEND = [['#dc7adc', '20m以上'], ['#f285c9', '10〜20m'], ['#ff9191', '5〜10m'], ['#ffb7b7', '3〜5m'], ['#ffd8c0', '0.5〜3m'], ['#f8e1a6', '0.5〜1m'], ['#f7f5a9', '0.5m未満'], ['#ffffb3', '0.3m未満']];
const DOSHA_LEGEND = [['がけ崩れ', '#fae600', '#fa2800'], ['土石流', '#e6c832', '#a50021'], ['地すべり', '#ff9900', '#b40028']];
