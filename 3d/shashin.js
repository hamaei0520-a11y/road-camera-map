'use strict';
// 3D表示でも、本体の「写真を送る画面」（post.js）をそのまま使うためのつなぎ。
// post.js が使う本体の地図（Leaflet）と詳細画面の働きを、3Dの地図（map3d）に置きかえて用意する。

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, '0');
const hm = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
const mdhm = (d) => `${d.getMonth() + 1}/${d.getDate()} ${hm(d)}`;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const CAMERAS = [...ROAD_CAMS, ...VIDEO_CAMS, ...RIVER_CAMS];

// ---------- 詳細画面（app.js と同じ働き） ----------
let lastFocus;
let onSheetEnd; // 後片付け（引数は、閉じたとき true、別の画面に替わるとき false）
function endSheet(closed) {
  const end = onSheetEnd;
  onSheetEnd = null;
  end?.(closed);
}
function openSheet(title, html) {
  endSheet(false);
  if ($('sheet').hidden) lastFocus = document.activeElement;
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  $('sheetBody').scrollTop = 0;
  $('sheet').hidden = $('shade').hidden = false;
  $('sheetClose').focus({ preventScroll: true });
}
function closeSheet() {
  endSheet(true);
  $('sheet').hidden = $('shade').hidden = true;
  $('sheetBody').innerHTML = '';
  lastFocus?.focus?.({ preventScroll: true });
}
$('sheetClose').addEventListener('click', closeSheet);
$('shade').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });

// ---------- 地図の計算（拡大率は、本体の地図の数え方） ----------
const latLngOf = (a, b) => (Array.isArray(a) ? { lat: a[0], lng: a[1] } : b === undefined ? { lat: a.lat, lng: a.lng } : { lat: a, lng: b });
const pointOf = (x, y) => ({ x, y, add: ([dx, dy]) => pointOf(x + dx, y + dy) });
const RAD = Math.PI / 180;
const taps = [];
const cancels = [];
const map = {
  distance(a, b) {
    const [p, q] = [latLngOf(a), latLngOf(b)];
    const h = Math.sin((q.lat - p.lat) * RAD / 2) ** 2 + Math.cos(p.lat * RAD) * Math.cos(q.lat * RAD) * Math.sin((q.lng - p.lng) * RAD / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  },
  project(at, zoom) {
    const { lat, lng } = latLngOf(at);
    const size = 256 * 2 ** zoom;
    return pointOf((lng + 180) / 360 * size, (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * size);
  },
  unproject({ x, y }, zoom) {
    const size = 256 * 2 ** zoom;
    return { lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / size))) / RAD, lng: x / size * 360 - 180 };
  },
  getCenter: () => latLngOf(map3d.getCenter()),
  getZoom: () => map3d.getZoom() + 1,
  setView({ lat, lng }, zoom) { map3d.easeTo({ center: [lng, lat], zoom: zoom - 1, duration: 400 }); },
  removeLayer: (pin) => pin.remove(),
  on: (names, work) => { (names === 'click' ? taps : cancels).push(work); },
  // シートと上のボタンの間に、選んだ場所を出す。向きと傾きは変えない
  showAbove({ lat, lng }, least) {
    const top = $('items').getBoundingClientRect().bottom;
    const middle = (top + Math.max(top, $('sheet').getBoundingClientRect().top)) / 2;
    const offset = [0, middle - map3d.getContainer().clientHeight / 2];
    map3d.easeTo({ center: [lng, lat], zoom: Math.max(map3d.getZoom(), least - 1), offset, duration: 400 });
  },
};
L.latLng = latLngOf;
L.divIcon = (options) => options;
L.marker = (at, { icon }) => {
  const box = Object.assign(document.createElement('div'), { className: icon.className, innerHTML: icon.html });
  const pin = pin3d(box);
  pin.set([at.lng, at.lat]);
  return {
    addTo() { pin.add(); return this; },
    setLatLng(p) { pin.set([p.lng, p.lat]); return this; },
    remove: pin.remove,
  };
};
// 3d.js から呼ぶ。場所があれば写真の画面を開くか、場所を選び直す。場所がなければ（地図が動いたとき）取りやめる
window.photoTap = (latlng) => { for (const work of latlng ? taps : cancels) work({ latlng }); };
