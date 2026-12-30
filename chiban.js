'use strict';
// 地番図（河内長野市のオープンデータを加工したもの。CC BY 4.0）を、地図に重ねて出す。写真の場所の地番も、ここで調べる。
// データは chiban/27216.json（目次）と chiban/27216_日付.bin（区画の形と地番）。.claude/tools/chiban/chiban_build.py で作る。
// .bin は約5MBあるので、見ている所だけを読む。

const CHIBAN_ZOOM = 16; // 区画の線を出し始める拡大率
const CHIBAN_LABEL_ZOOM = 17; // 地番の文字を出し始める拡大率
const CHIBAN_MAX_ZOOM = 20; // 地番図のときだけ、ここまで拡大できる（ほかは18まで）
const CHIBAN_LINE = '#ff3d9a'; // 線：明るいピンク
const CHIBAN_TEXT = '#d6006f'; // 文字：濃いめのピンク（白いふちを付ける）
const CHIBAN_GO_ZOOM = 18; // 「拡大する」を押したときの拡大率（線も地番も出る）
const CHIBAN_STAY = 60; // 「拡大する」を押したとき、この距離までに土地があれば、動かずにその場で拡大する（m）
const CHIBAN_INSIDE = 40; // 市の外から移るとき、市の端からこの距離だけ内側を画面の真ん中にする（m）
const CHIBAN_TOWN = 150; // 市の外から移った先の、この距離までに市街地がなければ（山や田畑、大きな土地）、いちばん近い市街地まで入る（m）
const CHIBAN_NEAR = 20; // 道路など番号のない所では、この距離までにある、いちばん近い土地の地番に「付近」を付けて出す（m）
const CHIBAN_COS = Math.cos(34.43 * Math.PI / 180); // 経度の1度が、緯度の1度の何倍か
const CHIBAN_KEEP = 400; // 覚えておく区切りの数。これを超えたら、古いものから忘れる

// ---------- データを読む ----------
let chibanIndex = null; // 目次
let chibanWhole = null; // 一部だけを読めないサーバーのときは、全体を1度だけ読んで使う
const chibanCells = new Map(); // 区切りの番号 → 読んでいる途中（Promise）
const chibanReady = new Map(); // 区切りの番号 → 区画の一覧

function loadChibanIndex() {
  chibanIndex ||= fetch('chiban/27216.json').then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }).catch((e) => { chibanIndex = null; throw e; }); // 次のときに読み直す
  return chibanIndex;
}

// 目次の from〜to 番目の区切りを、まとめて読む
async function fetchChiban(index, from, to) {
  const start = index.cells[from][0];
  const end = index.cells[to][0] + index.cells[to][1];
  if (chibanWhole) return new Uint8Array(await chibanWhole, start, end - start);
  const res = await fetch(`chiban/${index.file}`, { headers: { Range: `bytes=${start}-${end - 1}` } });
  if (res.status === 206) return new Uint8Array(await res.arrayBuffer());
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  chibanWhole ||= res.arrayBuffer().catch((e) => { chibanWhole = null; throw e; });
  return new Uint8Array(await chibanWhole, start, end - start);
}

// 1つの区切りを、区画の一覧にする。位置は、34度・135度からの差の100万倍
function parseChiban(buf, at, [, , y0, x0], towns) {
  let p = at;
  const num = () => {
    let n = 0;
    for (let k = 1; ; k *= 128) {
      const b = buf[p++];
      n += (b & 127) * k;
      if (b < 128) return n;
    }
  };
  const diff = () => { const n = num(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  const list = [];
  for (let left = num(); left > 0; left--) {
    const lot = { town: towns[buf[p++]], no: '', angle: 0, from: null, rings: [] };
    let hasLine = false;
    if (lot.town) {
      const n = buf[p++];
      lot.no = String.fromCharCode(...buf.subarray(p, p + n));
      p += n;
      const v = num();
      hasLine = v % 2 === 1;
      lot.angle = Math.floor(v / 2);
    }
    lot.y = y0 + diff(); // 文字の位置
    lot.x = x0 + diff();
    if (hasLine) lot.from = [lot.y + diff(), lot.x + diff()]; // 引出線の、区画の側の端
    let [y, x] = [lot.y, lot.x];
    let [top, bottom, west, east] = [-Infinity, Infinity, Infinity, -Infinity];
    for (let r = num(); r > 0; r--) {
      const ring = new Int32Array(num() * 2);
      for (let i = 0; i < ring.length; i += 2) {
        ring[i] = y += diff();
        ring[i + 1] = x += diff();
        if (y > top) top = y;
        if (y < bottom) bottom = y;
        if (x < west) west = x;
        if (x > east) east = x;
      }
      lot.rings.push(ring);
    }
    Object.assign(lot, { top, bottom, west, east });
    list.push(lot);
  }
  return list;
}

// 南北 y0〜y1、東西 x0〜x1 にかかる区切りの番号
const chibanCellsIn = (index, y0, x0, y1, x1) => index.cells.reduce((ids, c, i) => {
  if (c[2] <= y1 && c[4] >= y0 && c[3] <= x1 && c[5] >= x0) ids.push(i);
  return ids;
}, []);

// 区切りを読む。隣り合うものは1回にまとめる
function loadChibanCells(index, ids) {
  const need = ids.filter((i) => !chibanCells.has(i));
  for (let a = 0; a < need.length;) {
    let b = a;
    while (need[b + 1] === need[b] + 1) b++;
    const [from, to] = [need[a], need[b]];
    const job = fetchChiban(index, from, to);
    for (let i = from; i <= to; i++) {
      const one = job.then((buf) => {
        const list = parseChiban(buf, index.cells[i][0] - index.cells[from][0], index.cells[i], index.towns);
        chibanReady.set(i, list);
        return list;
      });
      one.catch(() => chibanCells.delete(i)); // 失敗したら、次のときに読み直す
      chibanCells.set(i, one);
    }
    a = b + 1;
  }
  const jobs = ids.map((i) => chibanCells.get(i));
  const using = new Set(ids);
  for (const i of [...chibanReady.keys()]) {
    if (chibanCells.size <= CHIBAN_KEEP) break;
    if (using.has(i)) continue;
    chibanReady.delete(i);
    chibanCells.delete(i);
  }
  return Promise.all(jobs);
}

// ---------- 場所の地番 ----------
function insideLot(lot, y, x) {
  if (y > lot.top || y < lot.bottom || x < lot.west || x > lot.east) return false;
  let inside = false;
  for (const r of lot.rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      if ((r[i] > y) !== (r[j] > y) && x < (r[j + 1] - r[i + 1]) * (y - r[i]) / (r[j] - r[i]) + r[i + 1]) inside = !inside;
    }
  }
  return inside;
}
// 区画の辺のうち、いちばん近い所。d は距離（m）、dy・dx はそこまでの差
function lotEdge(lot, y, x) {
  let best = { d: Infinity };
  for (const r of lot.rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const [ay, ax] = [r[j] - y, (r[j + 1] - x) * CHIBAN_COS];
      const [dy, dx] = [r[i] - r[j], (r[i + 1] - r[j + 1]) * CHIBAN_COS];
      const t = Math.max(0, Math.min(1, -(ay * dy + ax * dx) / (dy * dy + dx * dx || 1)));
      const d = Math.hypot(ay + t * dy, ax + t * dx) * 0.111;
      if (d < best.d) best = { d, dy: ay + t * dy, dx: (ax + t * dx) / CHIBAN_COS };
    }
  }
  return best;
}
// 「加賀田2200-123」のような地番。番号のない道路などでは、近くの土地の地番に「付近」を付ける。分からなければ空
async function chibanOf(p, limit = 5000) {
  const y = (p.lat - 34) * 1e6;
  const x = (p.lng - 135) * 1e6;
  const search = async () => {
    const index = await loadChibanIndex();
    const pad = CHIBAN_NEAR * 12;
    const lots = (await loadChibanCells(index, chibanCellsIn(index, y - pad, x - pad, y + pad, x + pad))).flat().filter((lot) => lot.no);
    const size = (lot) => (lot.top - lot.bottom) * (lot.east - lot.west);
    const hit = lots.filter((lot) => insideLot(lot, y, x)).sort((a, b) => size(a) - size(b))[0];
    if (hit) return hit.town + hit.no;
    const near = lots.filter((lot) => y < lot.top + pad && y > lot.bottom - pad && x > lot.west - pad && x < lot.east + pad)
      .map((lot) => ({ lot, d: lotEdge(lot, y, x).d })).sort((a, b) => a.d - b.d)[0];
    return near?.d <= CHIBAN_NEAR ? `${near.lot.town}${near.lot.no}付近` : '';
  };
  try {
    return await Promise.race([search(), new Promise((resolve) => { setTimeout(resolve, limit, ''); })]);
  } catch (e) {
    console.error(e); // 地番が分からなくても、写真の機能は止めない
    return '';
  }
}

// p がデータのない所（河内長野市の外）なら、いちばん近い市内の場所を返す。市内なら p のまま
// そこが山や田畑などなら、代わりに、いちばん近い市街地（目次の urban。住居表示の街区か、宅地の並ぶ所）を返す
async function nearestChiban(p) {
  const y = (p.lat - 34) * 1e6;
  const x = (p.lng - 135) * 1e6;
  const index = await loadChibanIndex();
  const gap = (a, v, b) => Math.max(a - v, 0, v - b);
  const cells = index.cells.map((c, i) => ({ i, d: Math.hypot(gap(c[2], y, c[4]), gap(c[3], x, c[5]) * CHIBAN_COS) * 0.111 })).sort((a, b) => a.d - b.d);
  let best = { d: Infinity };
  // 近い区切りから4つずつ調べる。残りの区切りが、見つけた土地より遠ければ終わり
  for (let n = 0; n < cells.length && cells[n].d < best.d; n += 4) {
    for (const lot of (await loadChibanCells(index, cells.slice(n, n + 4).map((c) => c.i).sort((a, b) => a - b))).flat()) {
      if (insideLot(lot, y, x)) return p;
      const edge = lotEdge(lot, y, x);
      if (edge.d < best.d) best = edge;
    }
  }
  if (best.d <= CHIBAN_STAY) return p;
  const far = 1 + CHIBAN_INSIDE / best.d;
  const edge = [y + best.dy * far, x + best.dx * far];
  const gapTo = ([ay, ax], [by, bx]) => Math.hypot(ay - by, (ax - bx) * CHIBAN_COS) * 0.111;
  const towns = (index.urban || []).map(([uy, ux]) => [uy * 100, ux * 100]);
  const nearest = (from) => towns.reduce((a, b) => (gapTo(from, b) < gapTo(from, a) ? b : a), towns[0]);
  const inTown = !towns.length || gapTo(edge, nearest(edge)) <= CHIBAN_TOWN;
  const [ty, tx] = inTown ? edge : nearest([y, x]);
  return { lat: 34 + ty / 1e6, lng: 135 + tx / 1e6 };
}

// ---------- 地図に重ねる ----------
const ChibanLayer = L.Layer.extend({
  options: { pane: 'chiban', attribution: '地番図：河内長野市オープンデータを加工' },

  initialize(onStatus) { this._onStatus = onStatus; },
  onAdd(at) {
    this._canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated', this.getPane());
    this._token = 0;
    at.on({ moveend: this._update, zoomanim: this._zoomTo, zoom: this._zoomNow }, this);
    this._update();
  },
  onRemove(at) {
    this._token++;
    at.off({ moveend: this._update, zoomanim: this._zoomTo, zoom: this._zoomNow }, this);
    this._canvas.remove();
    this._canvas = null;
  },
  retry() { this._update(); },

  // 拡大・縮小の動きに合わせて、描いてある絵を伸び縮みさせる
  _move(zoom, center) {
    if (!this._corner) return;
    L.DomUtil.setTransform(this._canvas, this._map._latLngToNewLayerPoint(this._corner, zoom, center), this._map.getZoomScale(zoom, this._drawn));
  },
  _zoomTo(e) { this._move(e.zoom, e.center); },
  _zoomNow() { this._move(this._map.getZoom(), this._map.getCenter()); },

  async _update() {
    const token = ++this._token;
    const zoom = this._map.getZoom();
    if (zoom < CHIBAN_ZOOM) {
      this._canvas.width = this._canvas.height = 0;
      this._corner = null;
      this._onStatus('far');
      return;
    }
    const b = this._map.getBounds().pad(0.2);
    try {
      const index = await loadChibanIndex();
      if (token !== this._token) return;
      const ids = chibanCellsIn(index, (b.getSouth() - 34) * 1e6, (b.getWest() - 135) * 1e6, (b.getNorth() - 34) * 1e6, (b.getEast() - 135) * 1e6);
      const waiting = ids.some((i) => !chibanReady.has(i));
      this._draw(ids); // 読んである分を先に出す
      const done = zoom < CHIBAN_LABEL_ZOOM ? 'line' : 'ok';
      this._onStatus(waiting ? 'loading' : ids.length ? done : 'none');
      if (!waiting) return;
      await loadChibanCells(index, ids);
      if (token !== this._token) return;
      this._draw(ids);
      this._onStatus(done);
    } catch (e) {
      if (token !== this._token) return;
      console.error(e);
      this._onStatus('error');
    }
  },

  _draw(ids) {
    const at = this._map;
    const zoom = at.getZoom();
    const view = at.getSize();
    const pad = view.multiplyBy(0.2).round();
    const size = view.add(pad.multiplyBy(2));
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const corner = at.containerPointToLayerPoint([-pad.x, -pad.y]);
    this._corner = at.layerPointToLatLng(corner);
    this._drawn = zoom;
    const c = this._canvas;
    c.width = size.x * ratio;
    c.height = size.y * ratio;
    c.style.width = `${size.x}px`;
    c.style.height = `${size.y}px`;
    L.DomUtil.setTransform(c, corner, 1);
    const g = c.getContext('2d');
    g.scale(ratio, ratio);

    // 画面の範囲は狭いので、緯度・経度から画面の位置へは、比例の計算で足りる
    const mid = at.getCenter();
    const o = at.latLngToLayerPoint(mid).subtract(corner);
    const kx = 256 * 2 ** zoom / 360 / 1e6;
    const ky = kx / Math.cos(mid.lat * Math.PI / 180);
    const [my, mx] = [(mid.lat - 34) * 1e6, (mid.lng - 135) * 1e6];
    const X = (x) => o.x + (x - mx) * kx;
    const Y = (y) => o.y - (y - my) * ky;
    const lots = ids.flatMap((i) => chibanReady.get(i) || [])
      .filter((lot) => X(lot.east) > 0 && X(lot.west) < size.x && Y(lot.bottom) > 0 && Y(lot.top) < size.y);

    g.strokeStyle = CHIBAN_LINE;
    g.lineJoin = 'round';
    g.lineWidth = zoom < 17 ? 0.7 : zoom < 18 ? 1.1 : zoom < 19 ? 1.4 : 1.8;
    for (let n = 0; n < lots.length; n += 100) { // 一度に全部を描くと遅いので、100区画ずつ描く
      g.beginPath();
      for (const lot of lots.slice(n, n + 100)) {
        for (const r of lot.rings) {
          g.moveTo(X(r[1]), Y(r[0]));
          for (let i = 2; i < r.length; i += 2) g.lineTo(X(r[i + 1]), Y(r[i]));
          g.closePath();
        }
      }
      g.stroke();
    }
    if (zoom >= CHIBAN_LABEL_ZOOM) this._label(g, lots, zoom, X, Y, size);
  },

  // 地番の文字。重なるときは、大きい区画のものだけを出す（拡大するほど、多く出る）
  _label(g, lots, zoom, X, Y, size) {
    const px = zoom < 18 ? 11 : zoom < 19 ? 12 : zoom < 20 ? 13 : 14;
    g.font = `700 ${px}px "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", "Meiryo", sans-serif`;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    const used = new Map(); // 文字を置いた所。32px四方ごとに分けて、重なりを早く調べる
    const place = (box) => {
      const keys = [];
      for (let i = Math.floor(box[0] / 32); i <= box[2] / 32; i++) for (let j = Math.floor(box[1] / 32); j <= box[3] / 32; j++) keys.push(`${i},${j}`);
      if (keys.some((k) => used.get(k)?.some((u) => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1]))) return false;
      for (const k of keys) used.has(k) ? used.get(k).push(box) : used.set(k, [box]);
      return true;
    };
    const long = (lot) => Math.max(X(lot.east) - X(lot.west), Y(lot.bottom) - Y(lot.top));
    const rows = lots.filter((lot) => lot.no && (lot.from ? zoom >= 19 : long(lot) > 16)).map((lot) => ({ lot, n: long(lot) })).sort((a, b) => b.n - a.n);
    for (const { lot } of rows) {
      const [x, y] = [X(lot.x), Y(lot.y)];
      if (x < 0 || y < 0 || x > size.x || y > size.y) continue;
      const w = g.measureText(lot.no).width;
      const turn = lot.from ? 0 : -lot.angle * Math.PI / 180;
      const [hw, hh] = [(Math.abs(Math.cos(turn)) * w + Math.abs(Math.sin(turn)) * px) / 2 + 1, (Math.abs(Math.sin(turn)) * w + Math.abs(Math.cos(turn)) * px) / 2 + 1];
      const side = lot.from ? (x >= X(lot.from[1]) ? 1 : -1) * (hw + 2) : 0; // 引出線があるときは、線の先に文字を置く
      if (!place([x + side - hw, y - hh, x + side + hw, y + hh])) continue;
      if (lot.from) {
        g.beginPath();
        g.moveTo(X(lot.from[1]), Y(lot.from[0]));
        g.lineTo(x, y);
        g.strokeStyle = CHIBAN_TEXT;
        g.lineWidth = 1;
        g.stroke();
      }
      g.save();
      g.translate(x + side, y);
      g.rotate(turn);
      g.textAlign = 'center';
      g.strokeStyle = 'rgba(255,255,255,.92)';
      g.lineWidth = 3.5;
      g.strokeText(lot.no, 0, 0);
      g.fillStyle = CHIBAN_TEXT;
      g.fillText(lot.no, 0, 0);
      g.restore();
    }
  },
});
