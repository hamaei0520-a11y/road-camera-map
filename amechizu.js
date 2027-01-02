'use strict';
// 下の地図。国土地理院の淡色地図の画像を、その場で塗り直す（2Dと3Dの両方で使う）。
// ・すべての画面：等高線を薄くする（chizuContour）
// ・雨雲の画面：等高線を消し、道路・鉄道・地名を濃くする（chizuRain）。細い道は、細い2本線にする
const CHIZU_KEEP = (zoom) => (zoom >= 16 ? 0.12 : 0.2); // 雨雲以外の画面で残す、等高線の濃さ（0なら全部消える）。大きく拡大すると線が太くなるので、さらに薄くする
const CHIZU_RETRY = 3; // 接続が切れて地図の一部が抜けることがあるので、取り直す回数
const RAIN_COLOR = { river: [214, 226, 252], road: [240, 150, 30], highway: [20, 160, 90] };

// まわり (2r+1)×(2r+1) の点の合計
function chizuSum(src, size, r) {
  const mid = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const last = size - 1;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    let sum = 0;
    for (let d = -r; d <= r; d++) sum += src[row + Math.max(0, d)];
    for (let x = 0; x < size; x++) {
      mid[row + x] = sum;
      sum += src[row + Math.min(last, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  const sums = new Float32Array(size);
  for (let d = -r; d <= r; d++) for (let x = 0, row = Math.max(0, d) * size; x < size; x++) sums[x] += mid[row + x];
  for (let y = 0; y < size; y++) {
    const [row, add, cut] = [y * size, Math.min(last, y + r + 1) * size, Math.max(0, y - r) * size];
    for (let x = 0; x < size; x++) {
      out[row + x] = sums[x];
      sums[x] += mid[add + x] - mid[cut + x];
    }
  }
  return out;
}

// 印の付いた点のまわりへ、印を広げる。on があるときは、on の点だけをたどる
function chizuGrow(mark, size, steps, on) {
  let edge = [];
  for (let i = 0; i < mark.length; i++) if (mark[i]) edge.push(i);
  for (let k = 0; k < steps && edge.length; k++) {
    const next = [];
    for (const i of edge) {
      const x = i % size;
      for (let dy = -size; dy <= size; dy += size) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy + dx;
          if (j < 0 || j >= mark.length || x + dx < 0 || x + dx >= size || mark[j] || (on && !on[j])) continue;
          mark[j] = 1;
          next.push(j);
        }
      }
    }
    edge = next;
  }
  return mark;
}

// つながった印のうち、小さいものを消す。画像の端にかかるものは、隣に続くかもしれないので残す
function chizuDrop(mark, size, least, keep) {
  const seen = new Uint8Array(mark.length);
  for (let i = 0; i < mark.length; i++) {
    if (!mark[i] || seen[i]) continue;
    const list = [i];
    let edge = false; // keep の印がある、かたまりも残す
    seen[i] = 1;
    for (let k = 0; k < list.length; k++) {
      const x = list[k] % size;
      const y = (list[k] - x) / size;
      if (keep?.[list[k]]) edge = true;
      if (!x || !y || x === size - 1 || y === size - 1) { edge = true; continue; }
      for (let dy = -size; dy <= size; dy += size) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = list[k] + dy + dx;
          if (mark[j] && !seen[j]) { seen[j] = 1; list.push(j); }
        }
      }
    }
    if (!edge && list.length < least) for (const j of list) mark[j] = 0;
  }
}

// 等高線を薄くする。keep は残す濃さ
function chizuContour(px, size, zoom, keep) {
  if (zoom < 11) return; // 等高線は11から
  const n = size * size;
  const near = zoom >= 14;
  const line = new Float32Array(n); // 等高線や国道の、色の濃さ（0〜1）
  const road = new Uint8Array(n); // 国道。ここは触らない
  const seed = new Uint8Array(n);
  let found = false;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    if (r < g || g < b || r - b < 4) continue;
    found = true;
    line[i] = Math.min(1, (r - b) / (near ? 140 : 105));
    if (near) road[i] = r >= 248 && r - b >= 50 ? 1 : 0; // 14から：等高線は茶色、国道は薄い橙色
    else if ((r <= 250 && r - b >= 12) || (r === 254 && g === 230 && b === 184)) seed[i] = 1;
  }
  if (!found) return;
  if (near) chizuGrow(road, size, 2); // 国道のふちは等高線と似た色になるので、まわりも触らない
  else {
    // 13まで：等高線と国道は同じ色。国道にだけ細い灰色のふちがあり、トンネルは決まった色（254,230,184）なので、それが続く所を国道とみなす
    const many = chizuSum(seed, size, 4);
    const wide = chizuSum(line, size, 1);
    const core = new Uint8Array(n); // 3点以上の太さで塗られた所。等高線にはない
    for (let i = 0; i < n; i++) {
      core[i] = wide[i] > (zoom === 13 ? 8.6 : 7) ? 1 : 0; // 13には、2点の太さの等高線がある
      if (core[i] || (seed[i] && many[i] >= 5)) road[i] = 1;
      wide[i] = wide[i] > 7 ? 1 : 0;
    }
    chizuGrow(road, size, 1, line);
    chizuGrow(road, size, 4, wide); // 太い国道の中ほどまで広げる。細い等高線には広げない
    chizuDrop(road, size, 30, core); // 文字や川と等高線が重なった所の、小さなかたまりは国道ではない
  }

  // 等高線の下にあった色を、まわりの点から決める。文字や道路の黒い線は、なるべく広げない
  const [w, wr, wg, wb] = [0, 1, 2, 3].map(() => new Float32Array(n));
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (line[i]) continue;
    w[i] = px[p] + px[p + 1] + px[p + 2] > 600 ? 1 : 0.02;
    wr[i] = px[p] * w[i]; wg[i] = px[p + 1] * w[i]; wb[i] = px[p + 2] * w[i];
  }
  const [s, ...back] = [w, wr, wg, wb].map((v) => chizuSum(v, size, 3));
  const ink = near ? [200, 160, 60] : [255, 220, 150];
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (!line[i] || road[i]) continue;
    const a = line[i];
    const dark = Math.min(1, px[p] / (255 + (ink[0] - 255) * a)); // 等高線だけの色より暗い分は、重なっている文字や線
    for (let c = 0; c < 3; c++) {
      const under = s[i] > 0.01 ? back[c][i] / s[i] : 255;
      px[p + c] = (under + (ink[c] - 255) * a * keep) * dark;
    }
  }
}

// 雨雲の画面の塗り方
function chizuRain(px, size, zoom) {
  chizuContour(px, size, zoom, 0);
  const n = size * size;
  const near = zoom >= 14;
  const solid = new Uint8Array(n); // 道路や鉄道の線の灰色（100前後）
  const sign = new Uint8Array(n); // 国道番号の印（川とは少し違う、決まった青）
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    if (r >= 92 && r <= 125 && Math.abs(r - b) < 4 && Math.abs(r - g) < 4) solid[i] = 1;
    if (r === 38 && g === 104 && b === 255) sign[i] = 1;
  }
  const edge = new Uint8Array(n); // 色の付いた道路と、そのすぐとなり
  if (!near) {
    for (let i = 0, p = 0; i < n; i++, p += 4) if (px[p] - px[p + 2] >= 50 || px[p + 1] - px[p] >= 50) edge[i] = 1;
    chizuGrow(edge, size, 1);
  }
  let rail = null;
  let thin = null;
  let wide = null;
  let dark = null;
  let small = null;
  if (near) {
    // 鉄道は太く（16で4点、17で7点）、細い道は細い（16で2点、17で4点）。塗りつぶしの太さで見分ける
    const [r, need] = zoom >= 17 ? [2, 25] : [1, 9];
    if (zoom === 16 || zoom === 17) {
      const core = chizuSum(solid, size, r);
      const mark = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (core[i] === need) mark[i] = 1;
      const many = chizuSum(mark, size, 6);
      rail = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (mark[i] && many[i] >= (zoom >= 17 ? 26 : 16)) rail[i] = 1; // 続いていないものは、道の交わる所
      chizuGrow(rail, size, r + 1, solid);
      chizuDrop(rail, size, zoom === 17 ? 220 : 60);
    }
    if (zoom === 17) { // 太さは、まわりの平均で決める（1点ずつ決めると、線が途切れて見える）
      thin = chizuSum(solid, size, 1).map((v) => (v === 9 ? 1 : 0));
      const area = chizuSum(solid, size, 2).map((v, i) => v * thin[i]);
      const count = chizuSum(thin, size, 5);
      wide = chizuSum(area, size, 5).map((v, i) => v / (count[i] || 1));
    }
    const core = chizuSum(sign, size, 2);
    for (let i = 0; i < n; i++) sign[i] = sign[i] && core[i] >= 10 ? 1 : 0;
    chizuGrow(sign, size, 7);
  } else if (zoom === 13) {
    dark = new Uint8Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) dark[i] = px[p] < 215 && Math.abs(px[p] - px[p + 2]) < 4 ? 1 : 0;
    small = chizuSum(dark, size, 7);
  }
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    let to = null;
    let a = 0;
    if (b - r > 20 && b >= g) { // 川と記号は薄くする。海や池（190,210,255）はそのまま
      if (!(near && sign[i])) { to = RAIN_COLOR.river; a = Math.max(0, Math.min(1, (b - r - 65) / 60)); }
    } else if (r - b >= 12 && r >= g && g >= b) { to = RAIN_COLOR.road; a = Math.min(1, (r - b) / 105); }
    else if (g - r > 12 && g > b && g > 170) { to = RAIN_COLOR.highway; a = Math.min(1, (g - r) / 90); }
    if (to) {
      for (let c = 0; c < 3; c++) px[p + c] += (to[c] - px[p + c]) * a;
      continue;
    }
    if (near) {
      if (rail?.[i]) px[p] = px[p + 1] = px[p + 2] = 55;
      else if (thin?.[i] && wide[i] >= 18.5) px[p] = px[p + 1] = px[p + 2] = 255; // 細い道は、中を白くして2本線にする
    } else if (dark?.[i] && small[i] <= 18) { // 田や畑などの、ぽつんとある小さな記号は薄くする
      for (let c = 0; c < 3; c++) px[p + c] = 255 - (255 - px[p + c]) * 0.5;
    } else if (edge[i] && Math.max(r, g, b) >= 160) { // 道路の細いふちは濃くしない（濃くすると、黒い点々になる）
      continue;
    } else { // 13まで：鉄道、道路、地名を濃くする。家並みの薄い灰色はそのまま
      const k = 1 - 0.75 * Math.max(0, Math.min(1, ((255 - Math.max(r, g, b)) / 115 - 0.14) * 1.25));
      for (let c = 0; c < 3; c++) px[p + c] *= k;
    }
  }
}

// 画像を塗り直した canvas を返す。色を読み取れないときは、元の地図のまま返す
function chizuPaint(img, zoom, paint, canvas = document.createElement('canvas')) {
  const size = canvas.width = canvas.height = 256;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  try {
    const data = g.getImageData(0, 0, size, size);
    paint(data.data, size, zoom);
    g.putImageData(data, 0, 0);
  } catch (e) {
    console.error(e);
  }
  return canvas;
}
const chizuUsual = (px, size, zoom) => chizuContour(px, size, zoom, CHIZU_KEEP(zoom));

// 2Dの地図の層。paint に塗り方を渡す（3Dの画面では使わない）
const ChizuLayer = L.GridLayer.extend({
  createTile({ x, y, z }, done) {
    const canvas = document.createElement('canvas');
    const load = (i) => {
      const img = new Image();
      if (i < CHIZU_RETRY) img.crossOrigin = 'anonymous'; // 画像の色を読み取るために要る。最後の1回は付けずに、元の地図だけでも出す
      img.onload = () => { chizuPaint(img, z, this.options.paint, canvas); done(null, canvas); };
      img.onerror = () => {
        if (i < CHIZU_RETRY) setTimeout(() => { if (!canvas.gone) load(i + 1); }, 400 * (i + 1));
        else done(new Error('地図の画像を読み込めません'), canvas);
      };
      // 取り直すときは「?ame」を付けて、色を読み取れない控えを使わないようにする
      img.src = `https://cyberjapandata.gsi.go.jp/xyz/pale/${z}/${x}/${y}.png${i ? `?ame${i}` : ''}`;
    };
    load(0);
    return canvas;
  },
});
ChizuLayer.addInitHook?.(function () {
  this.on('tileunload', (e) => { e.tile.gone = true; }); // 範囲の外に出た画像は、取り直さない
});
