'use strict';
// 雨雲の画面の地図。国土地理院の淡色地図の画像を、その場で塗り直す。
// 等高線・小川・地図記号を薄くし、道路・鉄道・地名を濃くして、雨雲の下でも場所が分かるようにする。
// 道路と等高線は同じ橙色だが、道路は太く、等高線は細いので、まわりの点も橙色かどうかで見分ける。
const AME_COLOR = { sea: [190, 210, 255], river: [226, 234, 252], road: [240, 150, 30], highway: [20, 160, 90] };
const AME_RETRY = 3; // 接続が切れて地図の一部が抜けることがあるので、取り直す回数

// 3×3（r=1）や5×5（r=2）の平均
function ameBlur(src, size, r) {
  const mid = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const k = 1 / (2 * r + 1);
  const last = size - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0, at = y * size; x < size; x++) {
      let sum = 0;
      for (let d = -r; d <= r; d++) sum += src[at + Math.max(0, Math.min(last, x + d))];
      mid[at + x] = sum * k;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let d = -r; d <= r; d++) {
      const from = Math.max(0, Math.min(last, y + d)) * size;
      for (let x = 0, at = y * size; x < size; x++) out[at + x] += mid[from + x] * k;
    }
  }
  return out;
}
const ameStep = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

function ameRepaint(px, size, zoom) {
  const skip = zoom >= 14 ? 0.42 : 0.14; // これより薄い灰色は消す。大きく拡大したときは、建物が混み合うので、建物の色まで消す
  const n = size * size;
  const [warm, green, blue] = [0, 1, 2].map(() => new Float32Array(n));
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const [r, g, b] = [px[p], px[p + 1], px[p + 2]];
    if (r >= g) warm[i] = Math.max(0, Math.min(1, (r - b) / 105));
    green[i] = Math.max(0, Math.min(1, (g - Math.max(r, b)) / 50));
    blue[i] = Math.max(0, Math.min(1, (b - r) / 65));
  }
  const [roads, highways, seas] = [ameBlur(warm, size, 1), ameBlur(green, size, 1), ameBlur(blue, size, 2)];
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const sea = ameStep(0.55, 0.8, seas[i]);
    const road = ameStep(0.44, 0.66, roads[i]);
    const highway = ameStep(0.2, 0.5, highways[i]);
    // 灰色の線と文字（鉄道、細い道路、地名）を濃くする。ごく薄い灰色（家並みや記号）は消える
    const gray = Math.max(0, Math.min(1, ((255 - Math.max(px[p], px[p + 1], px[p + 2])) / 115 * (1 - green[i]) - skip) * 1.25));
    for (let c = 0; c < 3; c++) {
      let v = 255 + (AME_COLOR.sea[c] - 255) * sea;
      v += (AME_COLOR.river[c] - v) * blue[i] * (1 - sea);
      v += (AME_COLOR.road[c] - v) * road;
      v += (AME_COLOR.highway[c] - v) * highway;
      px[p + c] = v * (1 - gray * 0.75);
    }
  }
}

const AmeChizuLayer = L.GridLayer.extend({
  createTile({ x, y, z }, done) {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const load = (i) => {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // 画像の色を読み取るために要る
      img.onload = () => {
        const g = canvas.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        try {
          const data = g.getImageData(0, 0, size, size);
          ameRepaint(data.data, size, z);
          g.putImageData(data, 0, 0);
        } catch (e) {
          console.error(e); // 塗り直せないときは、元の地図のまま出す
        }
        done(null, canvas);
      };
      img.onerror = () => {
        if (i < AME_RETRY) setTimeout(() => { if (canvas.gone) return; load(i + 1); }, 400 * (i + 1));
        else done(new Error('地図の画像を読み込めません'), canvas);
      };
      // 最初は、ほかの画面で読んだ画像の控えを使う（通信を増やさない）。使えないときは「?ame」を付けて読み直す
      img.src = `https://cyberjapandata.gsi.go.jp/xyz/pale/${z}/${x}/${y}.png${i ? `?ame${i}` : ''}`;
    };
    load(0);
    return canvas;
  },
}).addInitHook(function () {
  this.on('tileunload', (e) => { e.tile.gone = true; }); // 範囲の外に出た画像は、取り直さない
});
