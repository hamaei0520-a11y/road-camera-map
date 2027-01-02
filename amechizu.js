'use strict';
// 下の地図。国土地理院の淡色地図の画像を、その場で塗り直す（2Dと3Dの両方で使う）。
// ・すべての画面：等高線を薄くする（chizuContour）
// ・すべての画面：細い道を、細い2本線で描き直す。道ではない線は薄くし、送電線は消す（chizuLanes。道かどうかは michi.js のデータで見分ける）
// ・雨雲の画面：等高線を消し、道路・鉄道・地名を濃くする（chizuRain）
// ・雨雲以外の画面：道路・鉄道・建物を濃く、国道・高速道路を鮮やかにする（chizuTone）。田畑や林の記号は薄くする（chizuSigns）
const CHIZU_KEEP = (zoom) => (zoom >= 16 ? 0.12 : 0.2); // 雨雲以外の画面で残す、等高線の濃さ（0なら全部消える）。大きく拡大すると線が太くなるので、さらに薄くする
const CHIZU_SIZE = 256;
const CHIZU_FINE = [12, 15, 16]; // 1段細かい縮尺の画像が、同じ絵柄のまま2倍の細かさになっている縮尺。細かい画面では、そちらを縮めて使う
const CHIZU_WAIT = 1500; // 道路のデータを待つ時間（ミリ秒）。過ぎたら先に地図を出し、届いてから描き直す
const CHIZU_RETRY = 2; // 接続が切れて地図の一部が抜けることがあるので、取り直す回数
// 雨雲以外の画面の濃さ。[元の濃さ, 変えたあとの濃さ] を並べたもの（白が0、黒が255）。間はなめらかにつなぐ。
// 濃さをなめらかに変えるだけなので、線のふちの中間の色が残り、ギザギザにならない（点ごとに「線かどうか」を決めて塗ると、ギザギザになる）
const TONE = {
  far: [[0, 0], [15, 18], [35, 54], [85, 116], [115, 160], [255, 255]], // 13まで：家並み15、道路35、地名85、鉄道115
  near: [[0, 0], [12, 12], [45, 54], [155, 188], [255, 255]], // 14から：建物45、道路のふちと細い道155。12までは、薄くした等高線があるので変えない
};
const TONE_RAIL = 0.1; // 14からの鉄道を、道路よりさらに濃くする割合
const TONE_ROAD = { orange: [1, 1.34, 1.36], green: [1.26, 1.1, 1.22] }; // 国道（橙）と高速道路（緑）の、色の強さ（赤・緑・青の順。1なら元のまま）
const SIGN_KEEP = 0.25; // 田・畑・果樹園・竹林・広葉樹林・針葉樹林・荒地などの記号の濃さ。1なら元のまま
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
    const to = back.map((v, c) => ((s[i] > 0.01 ? v[i] / s[i] : 255) + (ink[c] - 255) * a * keep) * dark);
    const up = Math.max(1, px[p] / to[0]); // 線を取って、元より暗くなることはない
    for (let c = 0; c < 3; c++) px[p + c] = to[c] * up;
  }
}

// 雨雲の画面の塗り方（等高線と細い道を消したあとの画像に使う）
function chizuRain(px, size, zoom, isRail) {
  const n = size * size;
  const near = zoom >= 14;
  const sign = new Uint8Array(n); // 国道番号の印（川とは少し違う、決まった青）
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    if (r === 38 && g === 104 && b === 255) sign[i] = 1;
  }
  const edge = new Uint8Array(n); // 色の付いた道路と、そのすぐとなり
  if (!near) {
    for (let i = 0, p = 0; i < n; i++, p += 4) if (px[p] - px[p + 2] >= 50 || px[p + 1] - px[p] >= 50) edge[i] = 1;
    chizuGrow(edge, size, 1);
  }
  let dark = null;
  let small = null;
  if (near) {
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
      if (zoom > 15 && isRail?.(i % size, (i / size) | 0)) for (let c = 0; c < 3; c++) px[p + c] = 255 - (255 - px[p + c]) * 1.29; // 鉄道は濃くする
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

const chizuRamp = (v, a, b) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); }; // a から b にかけて、0から1へなめらかに変わる
const chizuTable = Object.fromEntries(Object.entries(TONE).map(([name, list]) => [name, Float32Array.from({ length: 256 }, (_, d) => {
  const k = Math.max(1, list.findIndex(([from]) => from >= d));
  const [[a, b], [c, e]] = [list[k - 1], list[k]];
  return b + (e - b) * (d - a) / (c - a);
})]));
// 雨雲以外の画面の塗り方。等高線を薄くしたあとの画像に使う。lines は道路のデータ（鉄道の場所を知るため。なければ、鉄道も道路と同じ濃さになる）
function chizuTone(px, size, zoom, lines) {
  const table = chizuTable[zoom >= 14 ? 'near' : 'far'];
  let rail = null; // 鉄道の上は4、離れるほど小さく、0まで
  for (const { kind, pts } of lines ?? []) {
    if (kind !== 'rail') continue;
    rail ??= [3, 2, 1, 0].map((far) => ({ far, mark: new Uint8Array(size * size) }));
    for (const { far, mark } of rail) chizuStamp(mark, size, pts, { 14: 1.5, 15: 2, 16: 2.8, 17: 5, 18: 6 }[zoom] + far);
  }
  let side = null; // 13まで：国道・高速道路と、そのすぐとなり。ふちの灰色が途切れているので、濃くすると黒い点々になる
  if (zoom < 14) {
    side = new Float32Array(size * size);
    for (let i = 0, p = 0; i < size * size; i++, p += 4) if (px[p + 2] < 226 || px[p] < 226) side[i] = chizuRamp(Math.max(px[p] - px[p + 2], px[p + 1] - px[p]), 30, 60);
    side = chizuSum(side, size, 1);
  }
  for (let i = 0, p = 0; i < size * size; i++, p += 4) {
    const r = px[p], g = px[p + 1], b = px[p + 2];
    if (r + g + b > 762) continue;
    const top = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const d = 255 - top;
    let to = table[d];
    if (rail && d > 45) to = Math.min(255, to * (1 + TONE_RAIL * (rail[0].mark[i] + rail[1].mark[i] + rail[2].mark[i] + rail[3].mark[i]) / 4 * chizuRamp(d, 45, 120)));
    to -= d;
    if (side?.[i]) to *= 1 - Math.min(1, side[i]) * (1 - chizuRamp(d, 95, 112)); // 鉄道（115）は、国道のそばでも濃くする
    if (r - b <= 34 && g - r <= 20) { px[p] = r - to; px[p + 1] = g - to; px[p + 2] = b - to; continue; } // 灰色と青（ほとんどの点）
    // 薄くした等高線は色が弱い（橙の強さ28まで）ので、ここでは変わらない。国道の強さは105
    const orange = r >= g && g > b ? chizuRamp(r - b, 34, 80) * chizuRamp(top, 215, 250) : 0;
    const green = g > r && g > b ? chizuRamp(g - r, 20, 70) * chizuRamp(top, 170, 210) : 0;
    const gray = g > r ? 1 - chizuRamp(g - r, 20, 70) : 1; // 緑の駅名などは濃くしない
    const [by, a] = orange ? [TONE_ROAD.orange, orange] : [TONE_ROAD.green, green];
    for (let c = 0; c < 3; c++) {
      const v = px[p + c];
      px[p + c] = v - to * gray - (255 - v) * (by[c] - 1) * a;
    }
  }
}
// 田畑や林の記号を薄くする。場所は道路のデータにある（kind: 'sign'）。墓地・学校・神社などの記号は入っていない
function chizuSigns(px, size, zoom, lines) {
  if (zoom === 13) { chizuSmall(px, size); return; }
  const half = { 14: 6, 15: 7, 16: 9, 17: 16 }[zoom];
  if (!half || !lines) return;
  const pale = (p, keep) => { for (let c = p; c < p + 3; c++) px[c] = 255 - (255 - px[c]) * keep; };
  const w = half * 2 + 1;
  const thin = zoom === 14 ? 25 : 52; // これより薄いかたまりは、記号とみなさない（14は線が細く、記号も薄い）
  for (const { kind, pts: [[cx, cy]] } of lines) {
    if (kind !== 'sign') continue;
    const [x0, y0] = [Math.floor(cx) - half, Math.floor(cy) - half];
    const dark = new Int16Array(w * w); // 灰色の点の濃さ。灰色でない所と、画像の外は0
    for (let j = 0; j < w; j++) {
      for (let i = 0; i < w; i++) {
        const [x, y] = [x0 + i, y0 + j];
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const p = (y * size + x) * 4;
        const r = px[p], g = px[p + 1], b = px[p + 2];
        if (b > 235 && b - r > 3 && Math.abs(g - r) < 3 + (255 - r) * 0.08) pale(p, SIGN_KEEP); // 田の記号だけの青。川の青は、緑が赤より強い
        else if (Math.max(r, g, b) - Math.min(r, g, b) < 14) dark[j * w + i] = 255 - Math.max(r, g, b);
      }
    }
    // つながった点が、記号の大きさの中に収まっているものだけ。はみ出すのは、道路や等高線など。建物とつながっているときは、建物より濃い点だけで見る
    const done = new Uint8Array(w * w);
    for (const least of [3, 52]) {
      const seen = new Uint8Array(w * w);
      for (let s = 0; s < w * w; s++) {
        if (seen[s] || done[s] || dark[s] <= least) continue;
        const list = [s];
        let most = 0, out = false, house = 0;
        seen[s] = 1;
        for (let k = 0; k < list.length; k++) {
          const q = list[k], i = q % w;
          most = Math.max(most, dark[q]);
          if (dark[q] === 45) house++; // 建物の灰色
          if (!i || i === w - 1 || q < w || q >= w * w - w) { out = true; continue; }
          for (let dy = -w; dy <= w; dy += w) for (let e = q + dy - 1; e <= q + dy + 1; e++) if (!seen[e] && !done[e] && dark[e] > least) { seen[e] = 1; list.push(e); }
        }
        if (out || most > 170 || most < thin || house > 2) continue; // 170より濃いのは文字
        const fade = (q) => { done[q] = 1; pale(((y0 + Math.floor(q / w)) * size + x0 + q % w) * 4, SIGN_KEEP); };
        list.forEach(fade);
        if (least > 3) for (const q of list) for (const e of [q - 1, q + 1, q - w, q + w]) if (!done[e] && dark[e] > 3 && dark[e] < 45) fade(e); // ふちのぼけた点
      }
    }
  }
}
// 13の画像の記号は、薄い灰色の、ぽつんとある小さなかたまり（この縮尺では道路のデータを読んでいない）
function chizuSmall(px, size) {
  const n = size * size;
  const on = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) { // 1：灰色の点、8：川などの青、9：国道・高速道路
    const top = Math.max(px[p], px[p + 1], px[p + 2]), low = Math.min(px[p], px[p + 1], px[p + 2]);
    on[i] = top - low > 24 ? (px[p + 2] === top ? 8 : 9) : px[p] < 236 && top - low < 4 ? 1 : 0;
  }
  for (let s = 0; s < n; s++) {
    if (on[s] !== 1) continue;
    const list = [s];
    let [x0, x1, y0, y1, low, color] = [size, 0, size, 0, 255, false];
    on[s] = 2;
    for (let k = 0; k < list.length; k++) {
      const q = list[k], x = q % size, y = (q - x) / size;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      low = Math.min(low, px[q * 4]);
      for (let b = Math.max(0, y - 1); b <= Math.min(size - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(size - 1, x + 1); a++) {
        const e = b * size + a;
        if (on[e] === 1) { on[e] = 2; list.push(e); } else if (on[e] === 9) color = true;
      }
    }
    if (color || x1 - x0 > 6 || y1 - y0 > 6 || low < 195) continue; // 色に接するものは国道のふちの切れ端、大きいものは道路や線、濃いものは文字
    const pale = (q) => { for (let c = q * 4; c < q * 4 + 3; c++) px[c] = 255 - (255 - px[c]) * SIGN_KEEP; };
    for (const q of list) { // 記号と、そのふちのぼけた点
      pale(q);
      for (const e of [q % size ? q - 1 : -1, q % size < size - 1 ? q + 1 : -1, q - size, q + size]) if (e >= 0 && e < n && !on[e]) { on[e] = 3; pale(e); }
    }
  }
}

// 細い道（元の地図では1本の太い線）を、細い2本線で描き直す。縮尺15〜17だけ（18は元から2本線、14までは線が細すぎて2本にできない）
// thin・rail: 線の太さの境目（これより細いのは大きい道路のふち、太いのは鉄道）、wide: 描く太さ、rim: ふちの太さ、ink: ふちの色、sure: 道路のデータの所に、太い線があるとみなす濃さ
const LANE = {
  15: { sure: 0.5, r: 1, thin: 1.03, rail: 1.58, wide: 2.5, rim: 0.6, ink: 120 },
  16: { sure: 0.6, r: 2, thin: 1.95, wide: 3.9, rim: 0.85, ink: 100 },
  17: { sure: 0.7, r: 4, thin: 4.03, rail: 5.5, wide: 5.2, rim: 1.1, ink: 100 },
};
const LANE_PALE = { rain: 0.4, other: 0.33 }; // 道ではない線（徒歩道の破線、敷地の境、トンネルの口など）の濃さ。1なら元のまま。雨雲以外は、あとで全体を濃くする（chizuTone）分だけ、先に薄くしておく
const LANE_PAD = 14; // 継ぎ目で線がずれないように、となりの画像の中身も、この幅だけ見る。まだ届いていなければ、端の点をくり返す

// 線を、太さ1の中心線にする（Zhang-Suen の方法）
function chizuThin(m, w) {
  let list = [];
  for (let i = 0; i < m.length; i++) if (m[i]) list.push(i);
  for (let go = true; go;) {
    go = false;
    for (let s = 0; s < 2; s++) {
      const cut = [];
      for (const i of list) {
        const a = m[i - w], b = m[i - w + 1], c = m[i + 1], d = m[i + w + 1], e = m[i + w], f = m[i + w - 1], g = m[i - 1], h = m[i - w - 1];
        const k = a + b + c + d + e + f + g + h;
        if (k < 2 || k > 6) continue;
        if ((a < b) + (b < c) + (c < d) + (d < e) + (e < f) + (f < g) + (g < h) + (h < a) !== 1) continue;
        if (s ? (a & c & g) | (a & e & g) : (a & c & e) | (c & e & g)) continue;
        cut.push(i);
      }
      if (!cut.length) continue;
      go = true;
      for (const i of cut) m[i] = 0;
      list = list.filter((i) => m[i]);
    }
  }
  return list;
}

// 中心線を、交わる所で切って、1本ずつの点の列にする
function chizuChains(m, w, list) {
  const around = (i) => {
    const out = [];
    const [u, d, l, r] = [m[i - w], m[i + w], m[i - 1], m[i + 1]];
    if (u) out.push(i - w);
    if (d) out.push(i + w);
    if (l) out.push(i - 1);
    if (r) out.push(i + 1);
    if (!u && !l && m[i - w - 1]) out.push(i - w - 1);
    if (!u && !r && m[i - w + 1]) out.push(i - w + 1);
    if (!d && !l && m[i + w - 1]) out.push(i + w - 1);
    if (!d && !r && m[i + w + 1]) out.push(i + w + 1);
    return out;
  };
  const next = new Map(list.map((i) => [i, around(i)]));
  const done = new Set();
  const chains = [];
  const walk = (from, to) => {
    const pts = [from, to];
    done.add(from * 65536 * 4 + to);
    for (let [a, b] = [from, to]; next.get(b).length === 2 && b !== from;) {
      const c = next.get(b)[0] === a ? next.get(b)[1] : next.get(b)[0];
      pts.push(c);
      [a, b] = [b, c];
    }
    done.add(pts.at(-1) * 65536 * 4 + pts.at(-2));
    chains.push({ pts });
  };
  for (const [i, l] of next) if (l.length !== 2) for (const j of l) if (!done.has(i * 65536 * 4 + j)) walk(i, j);
  const seen = new Set(chains.flatMap((c) => c.pts));
  for (const [i, l] of next) { // 輪になった線
    if (seen.has(i) || l.length !== 2) continue;
    walk(i, l[0]);
    for (const j of chains.at(-1).pts) seen.add(j);
  }
  return { chains, next };
}

// 灰色の線の濃さ（cov）などを調べる。まわりに LANE_PAD の幅を足した大きさ（w×w）で返す
function chizuInk(px, size, next8) {
  const pad = LANE_PAD;
  const w = size + pad * 2;
  const n = w * w;
  const v = new Uint8Array(n);
  const gray = new Uint8Array(n);
  const text = new Uint8Array(n);
  const water = new Uint8Array(n); // 海や池の水面
  const blue = new Uint8Array(n); // 川・池・青い記号
  const sign = new Uint8Array(n); // 国道番号の印
  const color = new Uint8Array(n); // 国道・県道・高速道路の色
  const part = (c) => (c < pad ? -1 : c >= pad + size ? 1 : 0);
  const side = [-1, 0, 1].map((dy) => [-1, 0, 1].map((dx) => (dx || dy ? next8(dx, dy) : px)));
  const clip = (c) => Math.max(0, Math.min(size - 1, c));
  for (let y = 0, i = 0; y < w; y++) {
    const dy = part(y);
    for (let x = 0; x < w; x++, i++) {
      const dx = part(x);
      const src = side[dy + 1][dx + 1];
      const p = src ? ((y - pad - dy * size) * size + x - pad - dx * size) * 4 : (clip(y - pad) * size + clip(x - pad)) * 4;
      const t = src ?? px;
      const a = t[p], b = t[p + 1], c = t[p + 2];
      const top = a > b ? (a > c ? a : c) : (b > c ? b : c);
      const low = a < b ? (a < c ? a : c) : (b < c ? b : c);
      v[i] = top;
      if (a > 180 && c - a > 55 && c - a < 75) water[i] = 1;
      if (c - a > 25) blue[i] = 1;
      if (a === 38 && b === 104 && c === 255) sign[i] = 1;
      if ((a >= 240 && a - c >= 50) || (b - a > 40 && b > c && b > 170)) color[i] = 1;
      if (top - low < Math.max(8, top - 100)) gray[i] = 1; // 川などと重なってぼけた点も、線とみなす
      if (top < 70 || (low < 60 && top < 150)) text[i] = 1; // 黒い文字と、駅名などの濃い緑の文字
    }
  }
  // 線の濃さ（0〜1）。まわりの明るさ（白か建物の灰色）と比べる
  const by = chizuGrow(text.slice(), w, 1); // 文字と、そのとなり
  const cov = new Float32Array(n);
  const ske = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const c = v[i];
    if (!gray[i] || text[i] || c > 245 || c === 210 || (by[i] && Math.abs(c - 100) > 6)) continue;
    const x = i % w;
    if (!x || x === w - 1 || i < w || i >= n - w) continue;
    let sum = 0, many = 0;
    for (let d = -w; d <= w; d += w) for (let j = i + d - 1; j <= i + d + 1; j++) if (v[j] >= 200) { sum += v[j]; many++; }
    const bg = many ? sum / many : 255;
    if (c >= bg) continue;
    cov[i] = Math.min(1, (bg - c) / (bg - 100));
    if (cov[i] >= 0.5) ske[i] = 1;
  }
  if (sign.includes(1)) {
    const many = chizuSum(sign, w, 2);
    for (let i = 0; i < n; i++) sign[i] = sign[i] && many[i] >= 10 ? 1 : 0;
    chizuGrow(sign, w, 7);
  }
  return { pad, w, n, v, gray, text, water, blue, sign, color, by, cov, ske, side };
}
// 線を1本ずつに分け、細い道（lane）・大きい道路のふち（rim）・鉄道（rail）・枝（spur）に分ける
function chizuFind(ink, size, zoom) {
  const o = LANE[zoom];
  const { pad, w, n, water, cov, ske, side } = ink;
  const { chains: whole, next } = chizuChains(ske, w, chizuThin(ske, w));
  const sum = chizuSum(cov, w, o.r);
  chizuGrow(water, w, Math.min(4, o.r + 1));
  const core = zoom === 16 ? chizuSum(cov, w, 1) : null; // 16では太さの差が小さいので、鉄道の中ほど（まわりがすべて塗られている）で見分ける
  const [L0, R0, T0, B0] = [side[1][0], side[1][2], side[0][1], side[2][1]].map((t) => (t ? 1e3 : 0));
  const inside = (i) => { const x = i % w - pad, y = Math.floor(i / w) - pad; return Math.min(x + L0, y + T0, size - 1 - x + R0, size - 1 - y + B0); }; // となりが届いていない側の端からの距離
  const end = (i) => { const x = i % w, y = Math.floor(i / w); return Math.min(x, y, w - 1 - x, w - 1 - y) < (core ? 4 : 2); }; // 16では、鉄道の端が少し短く見つかる
  const joint = (i) => next.get(i).length > 2;
  const fatAt = (p, k) => { // 線の太さ。斜めの線は長く入るので、その分を割り引く
    const a = p[Math.max(0, k - 3)], b = p[Math.min(p.length - 1, k + 3)];
    const dx = Math.abs(a % w - b % w), dy = Math.abs(Math.floor(a / w) - Math.floor(b / w));
    return sum[p[k]] / (2 * o.r + 1) * (Math.max(dx, dy) / Math.hypot(dx, dy) || 1);
  };
  // 大きい道路のふちと細い道が、角で1本につながっていることがある。太さが変わる所で分ける
  const chains = [];
  for (const { pts: p } of whole) {
    const wides = p.map((_, k) => fatAt(p, k));
    const f = wides.map((c) => (c >= o.thin ? 1 : 0));
    const mid = (a, b) => wides.slice(a, b).sort((x, y) => x - y)[(b - a) >> 1];
    const runs = [];
    for (let k = 0; k < p.length; k++) {
      let many = 0;
      for (let d = -3; d <= 3; d++) many += f[Math.max(0, Math.min(p.length - 1, k + d))];
      const v1 = many >= 4 ? 1 : 0;
      if (runs.length && runs.at(-1).v === v1) runs.at(-1).end = k; else runs.push({ v: v1, start: k, end: k });
    }
    let from = 0;
    for (let k = 1; k < runs.length; k++) {
      const at = runs[k].start;
      if (at - from < o.wide * 1.5 || p.length - at < o.wide * 1.5 || runs[k].end - at < 5) continue;
      const [u, t] = [mid(from, at), mid(at, runs[k].end + 1)];
      if (Math.max(u, t) < Math.min(u, t) * 1.5) continue; // わずかな差なら、同じ線
      chains.push({ pts: p.slice(from, at + 1) });
      from = at;
    }
    chains.push({ pts: p.slice(from) });
  }
  for (const c of chains) {
    const p = c.pts;
    c.out = p.some((i) => inside(i) < 0) || end(p[0]) || end(p.at(-1));
    const use = [];
    let solid = 0;
    const cut = Math.min(o.r + 1, Math.max(0, (p.length - 3) >> 1)); // 交わる所の近くは太く見えるので、はぶく
    for (let k = joint(p[0]) ? cut : 0; k < p.length - (joint(p.at(-1)) ? cut : 0); k++) {
      if (inside(p[k]) < o.r) continue;
      if (core && Math.max(core[p[k]], core[p[k] - 1], core[p[k] + 1], core[p[k] - w], core[p[k] + w]) >= 8.64) solid++;
      use.push(fatAt(p, k));
    }
    use.sort((a, b) => a - b);
    c.solid = solid / (use.length || 1);
    c.fat = use.length ? use[use.length >> 1] : 0;
    c.kind = !use.length ? null : c.fat < o.thin ? 'rim' : (core ? c.solid < 0.5 : c.fat < o.rail) ? 'lane' : 'rail';
    if ((c.kind === 'rail' || c.kind === 'lane') && p.filter((i) => water[i]).length > p.length * 0.4) c.kind = 'rim'; // 水面のふちの線は、池の土手
    const loose = !c.out && (next.get(p[0]).length === 1 || next.get(p.at(-1)).length === 1);
    if (p.length <= o.wide && (loose || next.get(p[0]).length > 1)) c.kind = loose ? 'spur' : null; // 短いものは、つながる先を見て決める
    else if (c.kind === 'lane' && !c.out && ((p.length < (zoom === 15 ? 14 : 9) && next.get(p[0]).length === 1 && next.get(p.at(-1)).length === 1) || (zoom === 15 && p.length < 11 && c.fat < o.thin * 1.1))) c.kind = 'rim'; // 離れて短いものは、記号など。太さが境目に近くて短いものは、大きい道路のふち
  }
  const at = new Map();
  for (const c of chains) for (const i of [c.pts[0], c.pts.at(-1)]) at.set(i, [...(at.get(i) ?? []), c]);
  const has = (i, kind) => at.get(i).some((c) => c.kind === kind);
  for (let k = 0; k < 3; k++) {
    for (const c of chains) {
      if (c.kind) continue;
      const [a, b] = [c.pts[0], c.pts.at(-1)];
      if (has(a, 'lane') && has(b, 'lane')) c.next = 'lane';
      else if (k === 2) c.next = 'rim';
    }
    for (const c of chains) if (c.next) { c.kind = c.next; c.next = null; }
  }
  for (const c of chains) { // 鉄道の途中の短い部分は、細く見えても鉄道
    const [a, b] = [c.pts[0], c.pts.at(-1)];
    if (c.kind !== 'lane' || c.pts.length > o.wide * 4 || a === b) continue;
    const [x, y] = [has(a, 'rail'), has(b, 'rail')];
    if (x && y) c.kind = 'rail';
    else if (c.pts.length < o.wide * 3 && ((x && at.get(b).length === 1) || (y && at.get(a).length === 1))) c.kind = 'rim'; // 鉄道から出た短いひげ
  }
  const seen = new Set();
  for (const c of chains) { // 鉄道は長く続く。短いまとまりは、細い道の角や交わる所が太く見えているだけ
    if (c.kind !== 'rail' || seen.has(c)) continue;
    const set = [c];
    seen.add(c);
    for (let k = 0; k < set.length; k++) { // 間の短い線は、またいで数える
      for (const i of [set[k].pts[0], set[k].pts.at(-1)]) for (const d of at.get(i)) if (!seen.has(d) && (d.kind === 'rail' || d.pts.length <= o.wide * 1.5 || ((core ? d.solid > 0.2 : d.fat > o.rail * 0.9) && d.pts.length <= o.wide * 4))) { seen.add(d); set.push(d); }
    }
    const rail = set.filter((d) => d.kind === 'rail');
    const thick = core ? rail.reduce((a, d) => a + (d.fat > 4 ? d.pts.length : 0), 0) : 0; // 16で特に太いのは、JRの白黒の線
    if (thick > o.wide * 5 || rail.some((d) => d.out) || rail.reduce((a, d) => a + d.pts.length, 0) > o.wide * 12) {
      for (const d of set) if (d.kind === 'lane') d.kind = 'rail';
      continue;
    }
    if (!set.some((d) => has(d.pts[0], 'lane') || has(d.pts.at(-1), 'lane'))) continue;
    for (const d of rail) d.kind = d.pts.length <= o.wide * 2.5 && (at.get(d.pts[0]).length === 1 || at.get(d.pts.at(-1)).length === 1) ? 'spur' : 'lane';
  }
  return { o, chains, has, inside };
}
// 線のまわり r までに、印を付ける
function chizuStamp(mark, w, pts, r, value = 1) {
  for (let k = 0; k < pts.length; k++) {
    const [ax, ay] = pts[Math.max(0, k - 1)];
    const [bx, by] = pts[k];
    const many = Math.ceil(Math.hypot(bx - ax, by - ay) / 0.7) || 1;
    for (let s = 1; s <= many; s++) {
      const x = ax + (bx - ax) * s / many, y = ay + (by - ay) * s / many;
      if (x < -r || y < -r || x > w + r || y > w + r) continue;
      for (let j = Math.max(0, Math.floor(y - r)); j <= Math.min(w - 1, y + r); j++) {
        for (let i = Math.max(0, Math.floor(x - r)); i <= Math.min(w - 1, x + r); i++) if ((i + 0.5 - x) ** 2 + (j + 0.5 - y) ** 2 <= r * r) mark[j * w + i] = value;
      }
    }
  }
}
// 道路のデータの線のうち、地図の画像で太い1本の線になっている所だけを返す（大きい道路は、画像でも2本線なので要らない）
// 大きい道の中。ここには細い道を描かない
// 色の付いた道は、中の線とふちの線まで。白い道（5.5m以上）は、中心線から、ふちの線に当たるまで
function chizuBig({ w, n, pad, color, cov }, zoom, lines) {
  const big = color.slice();
  const not = new Uint8Array(n);
  const gap = zoom - 13;
  chizuGrow(big, w, gap); // 中の線のすき間を埋めてから、ふちの線の分だけ残して戻す
  for (let i = 0; i < n; i++) not[i] = big[i] ? 0 : 1;
  chizuGrow(not, w, gap - (zoom > 16 ? 2 : 1));
  for (let i = 0; i < n; i++) big[i] = not[i] ? 0 : 1;
  const near = new Uint8Array(n);
  const core = new Uint8Array(n);
  for (const { kind, pts } of lines) {
    if (kind !== 'wide') continue;
    const line = pts.map(([x, y]) => [x + pad, y + pad]);
    chizuStamp(near, w, line, { 15: 5, 16: 9, 17: 16 }[zoom]);
    chizuStamp(core, w, line, 0.8);
  }
  const list = [];
  for (let i = 0; i < n; i++) if (core[i] && cov[i] < 0.35) { list.push(i); near[i] = 0; big[i] = 1; }
  for (let k = 0; k < list.length; k++) {
    const i = list[k], x = i % w;
    for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (near[j] && cov[j] < 0.35) { near[j] = 0; big[j] = 1; list.push(j); }
  }
  return big;
}
function chizuRoads(ink, zoom, lines, rail, big) {
  const { w, n, pad, v, blue, sign, by } = ink;
  const cov = ink.cov.slice();
  for (let i = 0; i < n; i++) if (blue[i] && !by[i]) cov[i] = Math.max(cov[i], Math.min(1, (255 - v[i]) / 130));
  const o = LANE[zoom];
  const half = o.wide / 2;
  const reach = zoom === 17 ? [-1, 0, 1] : [-0.5, 0, 0.5];
  const at = (x, y) => { // となり4点から求めた、線の濃さ
    const fx = x - 0.5, fy = y - 0.5, i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j, p = j * w + i;
    return (cov[p] * (1 - a) + cov[p + 1] * a) * (1 - b) + (cov[p + w] * (1 - a) + cov[p + w + 1] * a) * b;
  };
  const tries = (kind) => (zoom > 15 ? [0, -1, 1] : kind === 'mid' ? [0] : [0, -0.5, 0.5, -1, 1]); // 15では、3m以上の道のふちを、1本の線と見まちがえないようにする
  const dark = [], white = [];
  for (const { kind, pts } of lines) {
    if (kind !== 'road' && kind !== 'mid') continue; // 5.5m以上の道路は、どの縮尺でも2本線
    const line = [];
    for (let k = 1; k < pts.length; k++) { // 1点ずつに刻む
      const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
      const many = Math.ceil(Math.hypot(bx - ax, by - ay));
      for (let s = k > 1 ? 1 : 0; s <= many; s++) line.push([ax + (bx - ax) * s / (many || 1) + pad, ay + (by - ay) * s / (many || 1) + pad]);
    }
    // 1：太い線がある、0と-2：ない、-3：画像の外（となりの画像が描く）、-1：川や文字と重なって分からない。川と重なった所は、暗さだけで見る
    const on = line.map(([x, y], k) => {
      if (x < pad || y < pad || x >= w - pad || y >= w - pad) return -3;
      const i = Math.floor(y) * w + Math.floor(x);
      if (sign[i] || rail[i] || big[i]) return -2; // 国道番号の印や鉄道、大きい道の上には描かない
      const a = line[Math.max(0, k - 2)], b = line[Math.min(line.length - 1, k + 2)];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [nx, ny] = [-(b[1] - a[1]) / d, (b[0] - a[0]) / d];
      let best = 0;
      for (const s of tries(kind)) best = Math.max(best, reach.reduce((t, r) => t + at(x + nx * (s + r), y + ny * (s + r)), 0) / 3);
      if (best > o.sure) return 1;
      return [i, i - 1, i + 1, i - w, i + w].some((j) => blue[j] || by[j]) ? -1 : 0;
    });
    for (let k = 0, from = 0; k <= on.length; k++) { // 長く分からない所は、ないとみなす
      if (on[k] === -1) continue;
      if (k - from > 24) on.fill(0, from, k);
      from = k + 1;
    }
    const runs = [];
    const yes = (v) => v > 0 || v === -1 || v === -3;
    on.forEach((v, k) => { if (yes(v)) { if (k && yes(on[k - 1])) runs.at(-1)[1] = k; else runs.push([k, k]); } });
    for (let k = 1; k < runs.length; k++) if (runs[k][0] - runs[k - 1][1] < 8 && !on.slice(runs[k - 1][1], runs[k][0]).includes(-2)) { runs[k - 1][1] = runs[k][1]; runs.splice(k--, 1); }
    for (const [a, b] of runs) {
      let sure = 0, seen = 0;
      for (let k = a; k <= b; k++) { if (on[k] !== -3) seen++; if (on[k] === 1) sure++; }
      const whole = !a && b === line.length - 1;
      if (sure < Math.max(seen < b - a + 1 ? 1 : 3, seen * 0.45) || (!whole && b - a < half + 2)) continue; // 大きい道路のふちを横切っただけの所は、はぶく
      let [c, d] = [a, b];
      if (a) c += Math.round(half + 1); // 大きい道路につながる端。ふちの線は、その手前で止める
      if (b < line.length - 1) d -= Math.round(half + 1);
      const move = (k) => [line[k][0] - pad, line[k][1] - pad];
      const slice = (from, to) => Array.from({ length: to - from + 1 }, (_, k) => move(from + k));
      white.push(slice(a, b));
      if (d > c) dark.push(slice(c, d));
    }
  }
  return { dark, white };
}
// 送電線（細い直線。18の画像にはない）と、鉄塔の小さな点に、消す印を付ける
// mark は描き直す細い道の点（鉄塔の点とつながっていても、別のものとして扱う）。rim は幅のある道のまわり
function chizuWires({ w, n, cov }, gone, wires, zoom, mark, rim) {
  const r = { 14: 1.9, 15: 1.3, 16: 1.3, 17: 1.8 }[zoom];
  const near = new Uint8Array(n);
  for (const pts of wires) {
    chizuStamp(gone, w, pts, r);
    chizuStamp(near, w, pts, { 14: 5, 15: 6, 16: 8, 17: 13 }[zoom]);
  }
  // 鉄塔の点は、送電線のそばにある、縦横とも小さなかたまり
  const most = { 14: 4, 15: 5, 16: 6, 17: 9 }[zoom];
  const seen = new Uint8Array(n);
  const spots = [];
  for (let i = 0; i < n; i++) {
    if (!near[i] || seen[i] || gone[i] || mark[i] || cov[i] <= 0.03) continue;
    const list = [i];
    let [x0, x1, y1] = [i % w, i % w, 0];
    const y0 = Math.floor(i / w);
    seen[i] = 1;
    for (let k = 0; k < list.length; k++) {
      const x = list[k] % w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y1 = Math.max(y1, Math.floor(list[k] / w));
      if (!x || x === w - 1) continue;
      for (let dy = -w; dy <= w; dy += w) for (let j = list[k] + dy - 1; j <= list[k] + dy + 1; j++) if (cov[j] > 0.03 && !gone[j] && !mark[j] && !seen[j]) { seen[j] = 1; list.push(j); }
    }
    if (x1 - x0 < most && y1 - y0 < most) spots.push(...list);
  }
  for (const i of spots) gone[i] = 2;
  // 道路のふちなどと交わる所は、そちらが切れないように残す
  const line = (x, y) => { const i = (y | 0) * w + (x | 0); return x >= 0 && y >= 0 && x < w && y < w && cov[i] > 0.4 && gone[i] !== 2; };
  const over = [];
  for (const pts of wires) {
    for (let k = 1; k < pts.length; k++) {
      const [[ax, ay], [bx, by]] = [pts[k - 1], pts[k]];
      const d = Math.hypot(bx - ax, by - ay) || 1;
      const [nx, ny] = [-(by - ay) / d, (bx - ax) / d];
      const turns = []; // 送電線に対して斜めの向き。送電線から同じだけ離れた点を見る
      for (let t = 30; t <= 150; t += 15) {
        const c = 1 / Math.tan(t * Math.PI / 180);
        turns.push(ny * c + nx, -nx * c + ny);
      }
      for (let s = 0; s <= d; s += 0.5) {
        const x = ax + (bx - ax) * s / d, y = ay + (by - ay) * s / d;
        if (x < 0 || y < 0 || x >= w || y >= w || !rim[(y | 0) * w + (x | 0)]) continue;
        for (let t = 0; t < turns.length; t += 2) {
          const p = turns[t], q = turns[t + 1], a = r + 1, b = r + 1.8;
          if ((line(x + p * a, y + q * a) || line(x + p * b, y + q * b)) && (line(x - p * a, y - q * a) || line(x - p * b, y - q * b))) { over.push([x, y]); break; }
        }
      }
    }
  }
  for (const p of over) chizuStamp(gone, w, [p], r, 0);
  for (const i of spots) gone[i] = 1;
}
// 15のトンネルの口（小さな弓形の線）に、薄くする印を付ける
function chizuHoles({ w, pad }, pale, wide, lines) {
  const ends = new Map();
  for (const { kind, pts } of lines) {
    if (kind !== 'hole') continue;
    for (const [a, b] of [[pts[0], pts[1]], [pts.at(-1), pts.at(-2)]]) {
      const key = a.map(Math.round).join();
      ends.set(key, ends.has(key) ? null : [a, b]); // 2回出てくるのは、途中のつなぎ目
    }
  }
  for (const end of ends.values()) {
    if (!end) continue;
    const [[x, y], [tx, ty]] = end;
    const d = Math.hypot(tx - x, ty - y) || 1;
    for (let j = Math.floor(y - 5); j <= y + 5; j++) {
      for (let i = Math.floor(x - 5); i <= x + 5; i++) {
        const [dx, dy] = [i + 0.5 - x, j + 0.5 - y];
        if (i < -pad || j < -pad || i >= w - pad || j >= w - pad || dx * dx + dy * dy > 25) continue;
        const k = (j + pad) * w + i + pad;
        if ((dx * (tx - x) + dy * (ty - y)) / d > -0.5) { pale[k] = 1; wide[k] = 0; }
      }
    }
  }
}
// 画像の線だけから見つけた細い道の、描く形
function chizuTrace(ink, found, lanes) {
  const { w, pad, cov } = ink;
  const { o, has, inside } = found;
  const spot = (i) => {
    let a = 0, sx = 0, sy = 0;
    const h = o.r > 2 ? 2 : 1;
    for (let dy = -h; dy <= h; dy++) for (let dx = -h; dx <= h; dx++) { const c = cov[i + dy * w + dx] || 0; a += c; sx += c * dx; sy += c * dy; }
    return a ? [i % w + 0.5 + sx / a, Math.floor(i / w) + 0.5 + sy / a] : [i % w + 0.5, Math.floor(i / w) + 0.5];
  };
  const dark = [];
  const white = [];
  for (const c of lanes) {
    if (c.kind === 'spur') continue;
    let p = c.pts.map(spot);
    const open = [c.pts[0], c.pts.at(-1)].map((i) => has(i, 'rim') || has(i, 'rail')); // 大きい道路につながる端
    // 画像の外に出る端は、中の線をまっすぐ延ばす（となりの画像の線と、向きがそろう）
    for (const end of [0, 1]) {
      const pts = end ? c.pts : c.pts.slice().reverse();
      if (end === 0) p.reverse();
      if (inside(pts.at(-1)) < 0) {
        let k = pts.length;
        while (k > 0 && inside(pts[k - 1]) < 2) k--;
        if (k >= 4) {
          const a = p[Math.max(0, k - 8)], b = p[k - 1];
          const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          p.length = k;
          for (let s = 1; s <= 12; s++) p.push([b[0] + (b[0] - a[0]) / d * s, b[1] + (b[1] - a[1]) / d * s]);
          if (end) c.pts = c.pts.slice(0, k); else c.pts = c.pts.slice(c.pts.length - k);
        }
      }
      if (end === 0) p.reverse();
    }
    for (let k = 0; k < 6; k++) p = p.map((q, i) => (i && i < p.length - 1 ? [(q[0] * 2 + p[i - 1][0] + p[i + 1][0]) / 4, (q[1] * 2 + p[i - 1][1] + p[i + 1][1]) / 4] : q));
    p = p.map(([x, y]) => [x - pad, y - pad]);
    white.push(p);
    // ふちの線は、大きい道路の手前で止める
    let [a, b] = [0, p.length - 1];
    const half = o.wide / 2;
    if (open[0]) while (a < b && Math.hypot(p[a][0] - p[0][0], p[a][1] - p[0][1]) < half) a++;
    if (open[1]) while (b > a && Math.hypot(p[b][0] - p.at(-1)[0], p[b][1] - p.at(-1)[1]) < half) b--;
    if (b > a) dark.push(p.slice(a, b + 1));
  }
  return { dark, white };
}
// 細い道を px から消し、描き直すための線を返す。道ではない線は薄くする。
// next8(dx, dy) は、となりの画像の中身（データがあるときは使わない）。lines は道路のデータ（michi.js）。データがないときは、線の太さだけで見分ける
function chizuLanes(px, size, zoom, next8 = () => null, lines = null, paleness = LANE_PALE.rain) {
  const o = LANE[zoom];
  if (!o && !lines?.some((l) => l.kind === (zoom === 18 ? 'path' : 'wire'))) return null;
  const ink = chizuInk(px, size, lines ? () => null : next8);
  const { w, pad, v, gray, text, by, cov, n } = ink;
  const shift = (pts) => pts.map(([x, y]) => [x + pad, y + pad]);
  const wet = new Uint8Array(n); // 少しでも線がかかっている点
  for (let i = 0; i < n; i++) wet[i] = cov[i] > 0.03 ? 1 : 0;
  const mark = new Uint8Array(n); // 消す点
  const keep = new Uint8Array(n); // 触らない点（大きい道路のふち、鉄道）
  const pale = new Uint8Array(n); // 薄くする点
  const gone = new Uint8Array(n); // 送電線
  const wide = new Uint8Array(n); // 15で、3m以上の道のふちがある所（ふちのデータは15にはない）
  const draw = { dark: [], white: [] };
  let cover = null; // 描き直す道がかかる所
  let big = null; // 大きい道の中
  let isRail;
  if (lines) {
    const r = { 15: 1.6, 16: 2.2, 17: 3.2, 18: 2.5 }[zoom];
    for (const l of lines) {
      if (l.kind === 'path' && r) chizuStamp(pale, w, shift(l.pts), r);
      else if (l.kind === 'hole' && r) chizuStamp(pale, w, shift(l.pts), { 15: 3.5, 16: 6, 17: 11, 18: 20 }[zoom]); // トンネルの中のふち
      else if (l.kind === 'edge') chizuStamp(keep, w, shift(l.pts), zoom > 16 ? 1.6 : 1.1);
      else if (zoom === 15 && (l.kind === 'mid' || l.kind === 'wide')) chizuStamp(wide, w, shift(l.pts), l.kind === 'mid' ? 3 : 4.5);
    }
    if (zoom === 15) chizuHoles(ink, pale, wide, lines);
  }
  if (o) {
    const found = chizuFind(ink, size, zoom);
    const { chains, has, inside } = found;
    const rail = new Uint8Array(n);
    let lanes = chains.filter((c) => c.kind === 'lane' || (c.kind === 'spur' && (has(c.pts[0], 'lane') || has(c.pts.at(-1), 'lane'))));
    if (lines) {
      for (const l of lines) if (l.kind === 'rail') chizuStamp(rail, w, shift(l.pts), zoom > 15 ? 2.2 : 1.5);
      big = chizuBig(ink, zoom, lines);
      Object.assign(draw, chizuRoads(ink, zoom, lines, rail, big));
      const road = new Uint8Array(n); // データで道と分かった線のまわり
      for (const p of draw.white) chizuStamp(road, w, shift(p), o.wide / 2 + 1.5);
      cover = road;
      const side = chizuGrow(big.slice(), w, zoom > 16 ? 3 : 2); // 大きい道と、そのふちの線。薄くしない
      for (const c of chains) { // データにない線は、道とみなさない
        if (c.kind !== 'lane' && c.kind !== 'rail') continue;
        const use = c.pts.filter((i) => inside(i) > -4);
        const many = use.filter((i) => road[i] || rail[i]).length;
        if (many < use.length / 2 && c.pts.length < 12 && !c.out && [c.pts[0], c.pts.at(-1)].some((i) => has(i, 'rim'))) continue; // 果樹園などの記号の一部
        c.kind = many >= use.length / 2 ? 'road' : 'other';
        if (c.kind === 'other') for (const i of c.pts) if (!road[i] && !rail[i] && !wide[i] && !side[i]) pale[i] = 2;
      }
      const other = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (pale[i] === 2) other[i] = 1;
      chizuGrow(other, w, zoom - 14, wet);
      for (let i = 0; i < n; i++) {
        if (other[i] && !side[i]) { pale[i] = 1; keep[i] = 0; }
        if (road[i] && !big[i] && !by[i] && v[i] < 246 && v[i] !== 210) mark[i] = 1;
        if (road[i] || rail[i]) pale[i] = 0;
      }
      lanes = [];
    } else {
      for (const c of chains) if (c.kind === 'rail') for (const i of c.pts) rail[i] = 1;
      for (const c of lanes) for (const i of c.pts) mark[i] = 1;
    }
    const solid = new Uint8Array(n);
    for (let i = 0; i < n; i++) solid[i] = cov[i] >= 0.35 ? 1 : 0;
    chizuGrow(rail, w, zoom - 13, solid);
    isRail = (x, y) => rail[(y + pad) * w + x + pad];
    for (const c of chains) {
      if (c.kind !== 'rim' && c.kind !== 'rail') continue;
      if (!lines) for (const i of c.pts) { keep[i] = 1; mark[i] = 0; }
      else if (c.pts.filter((i) => pale[i]).length < c.pts.length * 0.4) for (const i of c.pts) if (!mark[i]) keep[i] = 1;
    }
    if (!lines) {
      chizuGrow(keep, w, 1);
      chizuGrow(mark, w, zoom - 13, wet);
      Object.assign(draw, chizuTrace(ink, found, lanes));
    }
  }
  const wires = lines && zoom < 18 ? lines.filter((l) => l.kind === 'wire').map((l) => shift(l.pts)) : [];
  if (wires.length) {
    const rim = new Uint8Array(n);
    const [mid, big] = { 14: [3, 4], 15: [3.5, 5.5], 16: [5, 9], 17: [0, 0] }[zoom];
    for (const l of lines) {
      if (l.kind === 'edge') chizuStamp(rim, w, shift(l.pts), 2.5);
      else if (big && (l.kind === 'wide' || l.kind === 'mid')) chizuStamp(rim, w, shift(l.pts), l.kind === 'wide' ? big : mid);
      else if (zoom === 14 && l.kind === 'road') chizuStamp(rim, w, shift(l.pts), 2);
    }
    chizuWires(ink, gone, wires, zoom, mark, rim);
  }
  const under = (i) => { if (cover) return cover[i]; for (let dy = -2; dy <= 2; dy++) for (let j = i + dy * w - 2; j <= i + dy * w + 2; j++) if (mark[j]) return true; return false; };
  const org = px.slice();
  const tone = [0, 0, 0];
  const ground = (x, y, most) => { // 線の下の色。まわりの明るい点の平均。川などの青は、ほかにないときだけ使う（most なら、多い方を使う）
    let n0 = 0, r0 = 0, g0 = 0, b0 = 0, n1 = 0, r1 = 0, g1 = 0, b1 = 0;
    const x0 = Math.max(0, x - 3), x1 = Math.min(size - 1, x + 3), y1 = Math.min(size - 1, y + 3);
    for (let b = Math.max(0, y - 3); b <= y1; b++) {
      for (let a = x0, q = (b * size + x0) * 4, k = (b + pad) * w + x0 + pad; a <= x1; a++, q += 4, k++) {
        if (v[k] < 200) continue;
        if (org[q + 2] - org[q] > 25) { n1++; r1 += org[q]; g1 += org[q + 1]; b1 += org[q + 2]; } else { n0++; r0 += org[q]; g0 += org[q + 1]; b0 += org[q + 2]; }
      }
    }
    if (most ? n0 >= n1 && n0 : n0) { tone[0] = r0 / n0; tone[1] = g0 / n0; tone[2] = b0 / n0; } else if (n1) { tone[0] = r1 / n1; tone[1] = g1 / n1; tone[2] = b1 / n1; } else tone.fill(255);
    return tone;
  };
  for (let i = 0; i < n; i++) if (gone[i] && (text[i] || (by[i] && Math.abs(v[i] - 100) > 12))) gone[i] = 0; // 送電線と重なっている文字は残す
  const over = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y + pad) * w + x + pad;
      const p = (y * size + x) * 4;
      if (by[i] && o && under(i)) { // 文字は、道の上に描き直す
        if (text[i]) over.push(p, px[p], px[p + 1], px[p + 2], 255);
        else if (gray[i] && v[i] < 240 && !(cover && cov[i] > 0.5)) over.push(p, 0, 0, 0, 255 - v[i]);
      }
      if (!(gone[i] && gray[i] && v[i] < 254) && (keep[i] || !(mark[i] || (pale[i] && wet[i])))) continue;
      const to = ground(x, y, gone[i]);
      for (let c = 0; c < 3; c++) px[p + c] = mark[i] || gone[i] ? to[c] : to[c] + (px[p + c] - to[c]) * paleness;
    }
  }
  const hole = []; // 2本線がかかる所のうち、大きい道の中。ここには重ねない
  if (big) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const i = (y + pad) * w + x + pad; if (big[i] && cover[i]) hole.push(y * size + x); }
  return draw.white.length ? { ...draw, over, hole, isRail, ...o } : { isRail };
}
// 細い道を描く。濃い線の上に、少し細い白い線を重ねて2本線にする
function chizuDraw(g, lane, size, scale) {
  const stroke = (list, width, color) => {
    g.beginPath();
    for (const p of list) p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.lineWidth = width; g.strokeStyle = color; g.stroke();
  };
  const to = Math.round(size * scale);
  const board = g;
  if (lane.hole.length) g = chizuCanvas(to).getContext('2d'); // 別の紙に描いて、大きい道の所を消してから重ねる
  g.save();
  g.scale(scale, scale);
  g.lineCap = g.lineJoin = 'round';
  const rim = scale < 1 ? Math.max(lane.rim, 0.75 / scale) : lane.rim; // 縮めて使うときに、線が薄れたり、2本の間がつぶれたりしないようにする
  const wide = scale < 1 ? Math.max(lane.wide, rim * 2 + 1.6 / scale) : lane.wide;
  stroke(lane.dark, wide, `rgb(${lane.ink},${lane.ink},${lane.ink})`);
  stroke(lane.white, wide - rim * 2, '#fff');
  g.restore();
  if (lane.hole.length) {
    const h = new Uint8ClampedArray(size * size * 4);
    for (const i of lane.hole) h[i * 4 + 3] = 255;
    const c = chizuCanvas(size);
    c.getContext('2d').putImageData(new ImageData(h, size, size), 0, 0);
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(c, 0, 0, to, to);
    board.drawImage(g.canvas, 0, 0);
    g = board;
  }
  if (!lane.over.length) return;
  const t = new Uint8ClampedArray(size * size * 4); // 道の上に描き直す文字
  for (let k = 0; k < lane.over.length; k += 5) for (let c = 0; c < 4; c++) t[lane.over[k] + c] = lane.over[k + 1 + c];
  const c = chizuCanvas(to);
  c.getContext('2d').putImageData(new ImageData(chizuResize(t, size, to, true), to, to), 0, 0);
  g.drawImage(c, 0, 0);
}

// ---------- 画面の点の細かさに合わせて、くっきり描く ----------
// 画像を引き伸ばすのは1回だけにする。何度も伸び縮みさせると、ぼやける
const chizuCanvas = (size) => {
  if (typeof document === 'undefined') return new OffscreenCanvas(size, size);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
};
// 画面の点の細かさ（パソコンの表示倍率125%なら1.25、スマホは2〜3）
const chizuDense = () => Math.max(0.5, Math.min(3, globalThis.devicePixelRatio || 1));
// 大きさを from から to に変えるときに、どの点をどれだけ混ぜるか。線の切れを保つ方法（3次補間）
const chizuMix = new Map();
function chizuWeights(from, to) {
  const key = `${from}/${to}`;
  if (chizuMix.has(key)) return chizuMix.get(key);
  const step = from / to;
  const s = Math.max(1, step);
  const many = Math.ceil(s * 4) + 1;
  const at = new Int32Array(to * many);
  const rate = new Float32Array(to * many);
  const A = -0.6;
  const curve = (t) => (t < 1 ? ((A + 2) * t - (A + 3)) * t * t + 1 : t < 2 ? ((A * t - 5 * A) * t + 8 * A) * t - 4 * A : 0);
  for (let i = 0; i < to; i++) {
    const c = (i + 0.5) * step - 0.5;
    const first = Math.ceil(c - s * 2);
    let sum = 0;
    for (let k = 0; k < many; k++) { sum += rate[i * many + k] = curve(Math.abs(first + k - c) / s); at[i * many + k] = Math.max(0, Math.min(from - 1, first + k)); }
    for (let k = 0; k < many; k++) rate[i * many + k] /= sum;
  }
  const mix = { many, at, rate };
  chizuMix.set(key, mix);
  return mix;
}
// clear が true なら、透けている所のある画像
function chizuResize(src, from, to, clear = false) {
  if (from === to) return src;
  const { many, at, rate } = chizuWeights(from, to);
  const mid = new Float32Array(to * from * 4);
  for (let y = 0; y < from; y++) {
    for (let x = 0, q = y * to * 4; x < to; x++, q += 4) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = x * many, e = k + many; k < e; k++) {
        const p = (y * from + at[k]) * 4;
        const w = clear ? rate[k] * src[p + 3] / 255 : rate[k];
        r += src[p] * w; g += src[p + 1] * w; b += src[p + 2] * w; a += w;
      }
      mid[q] = r; mid[q + 1] = g; mid[q + 2] = b; mid[q + 3] = a * 255;
    }
  }
  const out = new Uint8ClampedArray(to * to * 4);
  const row = new Float32Array(to * 4);
  for (let y = 0; y < to; y++) {
    row.fill(0);
    for (let k = y * many, e = k + many; k < e; k++) {
      const w = rate[k];
      if (!w) continue;
      for (let i = 0, p = at[k] * to * 4; i < row.length; i++) row[i] += mid[p + i] * w;
    }
    if (clear) for (let i = 0; i < row.length; i += 4) if (row[i + 3] > 0) for (let c = 0; c < 3; c++) row[i + c] *= 255 / row[i + 3];
    out.set(row, y * to * 4);
  }
  return out;
}

// 地図の画像の大きさを変える。縮めるときは、細い線が薄れないように濃い方を重く見る。べた塗りの色は変わらない
// そのあと、ぼやけた輪郭を締める。まわりの点より濃くも薄くもしないので、線のふちに白い影は出ない
const CHIZU_SHARP = 1.2;
function chizuFit(src, from, to) {
  if (from === to) return src;
  let big;
  if (to < from) {
    const d = new Float32Array(src.length);
    for (let i = 0; i < d.length; i++) d[i] = (255 - src[i]) ** 2 / 255;
    big = chizuResize(d, from, to);
    for (let i = 0; i < big.length; i++) big[i] = i % 4 === 3 ? 255 : 255 - Math.sqrt(big[i] * 255);
  } else big = chizuResize(src, from, to);
  const out = new Uint8ClampedArray(big);
  const w = to * 4;
  const far = Math.max(1, Math.round(to / from / 2));
  for (let y = far; y < to - far; y++) {
    for (let x = far; x < to - far; x++) {
      const p = y * w + x * 4;
      for (let c = p; c < p + 3; c++) {
        const v = big[c], a = big[c - far * 4], b = big[c + far * 4], e = big[c - far * w], f = big[c + far * w];
        const lo = Math.min(v, a, b, e, f);
        const hi = Math.max(v, a, b, e, f);
        if (hi - lo < 6) continue;
        out[c] = Math.max(lo, Math.min(hi, v + (v - (a + b + e + f) / 4) * CHIZU_SHARP));
      }
    }
  }
  return out;
}

// 国土地理院の画像1枚の中身。等高線は薄くしてある。少しの間、取っておく
const chizuKept = new Map();
function chizuPixels(z, x, y, rain) {
  const key = `${z}/${x}/${y}/${rain}`;
  if (chizuKept.has(key)) return chizuKept.get(key);
  const job = (async () => {
    for (let i = 0; ; i++) {
      try {
        // 取り直すときは「?ame」を付けて、色を読み取れない控えを使わないようにする
        const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/pale/${z}/${x}/${y}.png${i ? `?ame${i}` : ''}`);
        if (!res.ok) throw Object.assign(new Error(`地図の画像を読み込めません（${res.status}）`), { none: res.status === 404 });
        const img = await createImageBitmap(await res.blob());
        const c = chizuCanvas(CHIZU_SIZE);
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        img.close?.();
        const { data } = g.getImageData(0, 0, CHIZU_SIZE, CHIZU_SIZE);
        chizuContour(data, CHIZU_SIZE, z, rain ? 0 : CHIZU_KEEP(z));
        return data;
      } catch (e) {
        if (i >= CHIZU_RETRY || e.none) throw e;
        await new Promise((ok) => { setTimeout(ok, 400 * (i + 1)); });
      }
    }
  })();
  chizuKept.set(key, job);
  job.catch(() => { if (chizuKept.get(key) === job) chizuKept.delete(key); });
  if (chizuKept.size > 48) chizuKept.delete(chizuKept.keys().next().value);
  return job;
}
// 地図1枚分を描いた canvas を返す。道路のデータが遅いときは、先に early へ渡し、届いてから描き直す
// stop が true を返したら（画面の外に出たら）、途中でやめて null を返す
async function chizuMake({ z, x, y, rain, dense }, early, stop = () => false) {
  const k = dense >= 1.2 && CHIZU_FINE.includes(z) ? 2 : 1;
  const Z = z + k - 1;
  const size = CHIZU_SIZE;
  const part = Math.round(size / k * dense);
  const list = Array.from({ length: k * k }, (_, i) => ({ i: i % k, j: Math.floor(i / k), X: x * k + i % k, Y: y * k + Math.floor(i / k) }));
  const roads = Promise.all(list.map(({ X, Y }) => (Z >= 14 && typeof michiFor === 'function' ? michiFor(Z, X, Y).catch(() => null) : null)));
  const px = await Promise.all(list.map(({ X, Y }) => chizuPixels(Z, X, Y, rain)));
  const draw = (lines, near) => {
    const all = new Uint8ClampedArray((size * k) ** 2 * 4);
    const lanes = list.map(({ i, j, X, Y }, n) => {
      const data = px[n].slice();
      const road = lines?.[n] ?? null;
      if (!rain) chizuSigns(data, size, Z, road);
      const lane = chizuLanes(data, size, Z, (dx, dy) => near?.get(`${X + dx}/${Y + dy}`), road, rain ? LANE_PALE.rain : LANE_PALE.other);
      if (rain) chizuRain(data, size, Z, lane?.isRail);
      else {
        chizuTone(data, size, Z, road);
        if (lane?.ink) lane.ink = 255 - Math.round(chizuTable.near[255 - lane.ink]); // 描き直す細い道も、同じだけ濃くする
      }
      for (let row = 0; row < size; row++) all.set(data.subarray(row * size * 4, (row + 1) * size * 4), ((j * size + row) * size * k + i * size) * 4);
      return lane;
    });
    const canvas = chizuCanvas(part * k);
    const g = canvas.getContext('2d');
    g.putImageData(new ImageData(chizuFit(all, size * k, part * k), part * k, part * k), 0, 0);
    lanes.forEach((lane, n) => {
      if (!lane?.dark) return;
      g.save();
      g.beginPath();
      g.rect(list[n].i * part, list[n].j * part, part, part);
      g.clip();
      g.translate(list[n].i * part, list[n].j * part);
      chizuDraw(g, lane, size, part / size);
      g.restore();
    });
    return canvas;
  };
  let lines = await Promise.race([roads, new Promise((ok) => { setTimeout(ok, early ? CHIZU_WAIT : 3000); })]);
  if (stop()) return null;
  if (!lines && early) {
    early(draw());
    lines = await roads;
    if (stop()) return null;
  }
  let near = null;
  if (LANE[Z] && !lines?.every(Boolean)) { // データがないときは、画像の線だけで見分ける。継ぎ目がつながるように、となりの画像も読む
    near = new Map();
    await Promise.all(list.flatMap(({ X, Y }) => [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map(async (dx) => {
      const data = await chizuPixels(Z, X + dx, Y + dy, rain).catch(() => null);
      if (data) near.set(`${X + dx}/${Y + dy}`, data);
    }))));
    if (stop()) return null;
  }
  return draw(lines, near);
}

// ---------- 裏で描く ----------
// 計算で画面の動きが止まらないように、このファイル自身を裏（Worker）でも動かして、そちらで描く。できないブラウザでは、表で描く
const chizuCrew = { list: null, no: 0, jobs: new Map() };
function chizuDismiss() { // 裏で描けなかった。頼んでいた分も、表で描く
  for (const w of chizuCrew.list) w.terminate();
  chizuCrew.list = [];
  const jobs = [...chizuCrew.jobs.values()];
  chizuCrew.jobs.clear();
  for (const j of jobs) chizuMake(j.job, j.early, () => j.gone).then(j.ok, j.ng);
}
function chizuHire() {
  const src = (name) => document.querySelector(`script[src*="${name}"]`)?.src ?? '';
  try {
    if (typeof OffscreenCanvas !== 'function') return [];
    return Array.from({ length: Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1)) }, () => {
      const w = new Worker(src('amechizu.js'), { name: src('michi.js') });
      w.onerror = () => { if (chizuCrew.list.length) chizuDismiss(); };
      w.onmessage = ({ data: { no, image, state, error } }) => {
        if (state === 'cannot') { if (chizuCrew.list.length) chizuDismiss(); return; }
        const j = chizuCrew.jobs.get(no);
        if (!j) { image?.close(); return; }
        if (state === 'early') { j.early?.(image); return; }
        chizuCrew.jobs.delete(no);
        if (error) j.ng(new Error(error)); else j.ok(image);
      };
      return w;
    });
  } catch (e) { console.warn(e); return []; }
}
// 地図1枚分を描いて返す。job は { z, x, y, rain, dense }。返した work.stop() で取りやめる
function chizuTile(job, early) {
  chizuCrew.list ??= chizuHire();
  const no = ++chizuCrew.no;
  const j = { job, early, gone: false };
  const work = new Promise((ok, ng) => { Object.assign(j, { ok, ng }); });
  const { list } = chizuCrew;
  const w = list.length ? list[(job.x + job.y) % list.length] : null;
  if (w) {
    chizuCrew.jobs.set(no, j);
    w.postMessage({ no, job, early: !!early });
  } else chizuMake(job, early, () => j.gone).then(j.ok, j.ng);
  work.stop = () => {
    j.gone = true;
    if (chizuCrew.jobs.delete(no)) { w.postMessage({ no, stop: true }); j.ok(null); }
  };
  return work;
}
if (typeof document === 'undefined') { // 裏で動いているとき
  if (self.name) importScripts(self.name); // michi.js
  const stopped = new Set();
  const live = new Set();
  try { if (!new OffscreenCanvas(1, 1).getContext('2d')) throw 0; } catch { postMessage({ state: 'cannot' }); }
  onmessage = async ({ data: { no, job, early, stop } }) => {
    if (stop) { if (live.has(no)) stopped.add(no); return; }
    live.add(no);
    const send = (canvas, state) => { const image = canvas.transferToImageBitmap(); postMessage({ no, state, image }, [image]); };
    try {
      const canvas = await chizuMake(job, early ? (c) => send(c, 'early') : null, () => stopped.has(no));
      if (canvas) send(canvas);
    } catch (e) { postMessage({ no, error: String(e?.message ?? e) }); }
    live.delete(no); stopped.delete(no);
  };
}

// 2Dの地図の層。rain が true なら雨雲の画面の塗り方（3Dの画面では使わない）
const ChizuLayer = typeof L === 'undefined' ? null : L.GridLayer.extend({
  createTile(coords, done) {
    const { x, y, z } = coords;
    const canvas = document.createElement('canvas');
    const put = (image) => {
      if (!image || canvas.gone) return;
      canvas.width = image.width; canvas.height = image.height;
      canvas.getContext('2d').drawImage(image, 0, 0);
      image.close?.();
      if (!canvas.done) { canvas.done = true; done(null, canvas); }
    };
    canvas.draw = () => {
      const dense = chizuDense();
      if (canvas.dense === dense) return;
      canvas.dense = dense;
      canvas.work?.stop();
      canvas.work = chizuTile({ x, y, z, rain: !!this.options.rain, dense }, canvas.done ? null : put);
      canvas.work.then(put).catch(() => { // 色を読み取れないときなどは、元の地図のまま出す
        if (canvas.gone || canvas.done) return;
        const img = new Image();
        img.onload = () => put(img);
        img.onerror = () => done(new Error('地図の画像を読み込めません'), canvas);
        img.src = `https://cyberjapandata.gsi.go.jp/xyz/pale/${z}/${x}/${y}.png?moto`;
      });
    };
    canvas.draw();
    return canvas;
  },
  // 画面の点の細かさが変わったら、今の絵を出したまま描き直す
  _refine() { for (const t of Object.values(this._tiles ?? {})) t.el.draw?.(); },
});
ChizuLayer?.addInitHook?.(function () {
  this.on('tileunload', (e) => { e.tile.gone = true; e.tile.work?.stop(); }); // 範囲の外に出た画像は、取り直さない
  // ブラウザの拡大・縮小などのとき
  const watch = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener?.('change', () => { if (this._map) this._refine(); watch(); }, { once: true });
  watch();
});
