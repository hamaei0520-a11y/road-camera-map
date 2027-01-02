'use strict';
// 下の地図。国土地理院の淡色地図の画像を、その場で塗り直す（2Dと3Dの両方で使う）。
// ・すべての画面：等高線を薄くする（chizuContour）
// ・すべての画面：細い道を、細い2本線で描き直す（chizuLanes）
// ・雨雲の画面：等高線を消し、道路・鉄道・地名を濃くする（chizuRain）
const CHIZU_KEEP = (zoom) => (zoom >= 16 ? 0.12 : 0.2); // 雨雲以外の画面で残す、等高線の濃さ（0なら全部消える）。大きく拡大すると線が太くなるので、さらに薄くする
const CHIZU_SIZE = 256;
const CHIZU_SCALE = window.devicePixelRatio > 1 ? 2 : 1; // 細かい画面（スマホなど）では、細い道を縦横2倍の細かさで描く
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

// 細い道（元の地図では1本の太い線）を、細い2本線で描き直す。縮尺15〜17だけ（18は元から2本線、14までは線が細すぎて2本にできない）
// thin・rail: 線の太さの境目（これより細いのは大きい道路のふち、太いのは鉄道）、wide: 描く太さ、rim: ふちの太さ、ink: ふちの色
const LANE = {
  15: { r: 1, thin: 1.03, rail: 1.58, wide: 2.5, rim: 0.6, ink: 120 },
  16: { r: 2, thin: 1.95, wide: 3.9, rim: 0.85, ink: 100 },
  17: { r: 4, thin: 4.03, rail: 5.5, wide: 5.2, rim: 1.1, ink: 100 },
};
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

// 線を1本ずつに分け、細い道（lane）・大きい道路のふち（rim）・鉄道（rail）・枝（spur）に分ける
function chizuFind(px, size, zoom, next8) {
  const o = LANE[zoom];
  const pad = LANE_PAD;
  const w = size + pad * 2;
  const n = w * w;
  const v = new Uint8Array(n);
  const gray = new Uint8Array(n);
  const text = new Uint8Array(n);
  const water = new Uint8Array(n); // 海や池の水面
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
  return { o, w, pad, v, gray, text, by, cov, chains, at, has, inside, n };
}
// 細い道を px から消し、描き直すための線を返す。next8(dx, dy) は、となりの画像の中身
function chizuLanes(px, size, zoom, next8 = () => null) {
  const f = LANE[zoom] && chizuFind(px, size, zoom, next8);
  if (!f) return null;
  const { o, w, pad, v, gray, text, by, cov, chains, at, has, inside, n } = f;
  const lanes = chains.filter((c) => c.kind === 'lane' || (c.kind === 'spur' && (has(c.pts[0], 'lane') || has(c.pts.at(-1), 'lane'))));
  const rail = new Uint8Array(n);
  for (const c of chains) if (c.kind === 'rail') for (const i of c.pts) rail[i] = 1;
  const solid = new Uint8Array(n);
  for (let i = 0; i < n; i++) solid[i] = cov[i] >= 0.35 ? 1 : 0;
  chizuGrow(rail, w, zoom - 13, solid);
  const isRail = (x, y) => rail[(y + pad) * w + x + pad];
  if (!lanes.length) return { isRail };
  // 元の線を消す。となりの大きい道路のふちは残す
  const mark = new Uint8Array(n);
  const keep = new Uint8Array(n);
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) ink[i] = cov[i] > 0.03 ? 1 : 0;
  for (const c of lanes) for (const i of c.pts) mark[i] = 1;
  for (const c of chains) if (c.kind === 'rim' || c.kind === 'rail') for (const i of c.pts) { keep[i] = 1; mark[i] = 0; }
  chizuGrow(keep, w, 1);
  chizuGrow(mark, w, zoom - 13, ink);
  const under = mark.slice();
  chizuGrow(under, w, 2);
  const ground = (i) => { // 線の下の色。まわりの明るい点の平均
    let sum = 0, many = 0;
    for (let d = -3; d <= 3; d++) for (let j = i + d * w - 3; j <= i + d * w + 3; j++) if (v[j] >= 200) { sum += v[j]; many++; }
    return many ? sum / many : 255;
  };
  const over = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y + pad) * w + x + pad;
      const p = (y * size + x) * 4;
      if (under[i] && by[i]) { // 文字は、道の上に描き直す
        if (text[i]) over.push(p, px[p], px[p + 1], px[p + 2], 255);
        else if (gray[i] && v[i] < 240) over.push(p, 0, 0, 0, 255 - v[i]);
      }
      if (mark[i] && !keep[i]) px[p] = px[p + 1] = px[p + 2] = ground(i);
    }
  }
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
  return { dark, white, over, isRail, ...o };
}
// 細い道を描く。濃い線の上に、少し細い白い線を重ねて2本線にする
function chizuDraw(g, lane, size, scale) {
  const stroke = (list, width, color) => {
    g.beginPath();
    for (const p of list) p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.lineWidth = width; g.strokeStyle = color; g.stroke();
  };
  g.save();
  g.scale(scale, scale);
  g.lineCap = g.lineJoin = 'round';
  stroke(lane.dark, lane.wide, `rgb(${lane.ink},${lane.ink},${lane.ink})`);
  stroke(lane.white, lane.wide - lane.rim * 2, '#fff');
  if (lane.over.length) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const t = new ImageData(size, size);
    for (let k = 0; k < lane.over.length; k += 5) for (let c = 0; c < 4; c++) t.data[lane.over[k] + c] = lane.over[k + 1 + c];
    c.getContext('2d').putImageData(t, 0, 0);
    g.drawImage(c, 0, 0);
  }
  g.restore();
}

// 画像の中身を読み取り、等高線を薄くする。色を読み取れないときは null
function chizuRead(img, zoom, rain) {
  const c = document.createElement('canvas');
  c.width = c.height = CHIZU_SIZE;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  try {
    const { data } = g.getImageData(0, 0, CHIZU_SIZE, CHIZU_SIZE);
    chizuContour(data, CHIZU_SIZE, zoom, rain ? 0 : CHIZU_KEEP(zoom));
    return data;
  } catch (e) {
    console.error(e);
    return null;
  }
}
// canvas に描く。scale は、なめらかに見せるための細かさ（2なら縦横2倍の点で描く）
function chizuShow(canvas, px, zoom, rain, scale, next8) {
  const size = CHIZU_SIZE;
  const data = new ImageData(px.slice(), size, size);
  const lane = chizuLanes(data.data, size, zoom, next8);
  if (rain) chizuRain(data.data, size, zoom, lane?.isRail);
  const big = lane?.dark ? scale : 1;
  const base = big > 1 ? document.createElement('canvas') : canvas;
  base.width = base.height = size;
  base.getContext('2d').putImageData(data, 0, 0);
  if (!lane?.dark) return;
  if (big > 1) canvas.width = canvas.height = size * big;
  const g = canvas.getContext('2d');
  if (big > 1) g.drawImage(base, 0, 0, size * big, size * big);
  chizuDraw(g, lane, size, big);
}
// 画像を1枚だけ塗り直した canvas を返す。色を読み取れないときは、元の地図のまま返す
function chizuPaint(img, zoom, rain = false, canvas = document.createElement('canvas'), scale = 2, next8) {
  const px = chizuRead(img, zoom, rain);
  if (px) {
    chizuShow(canvas, px, zoom, rain, scale, next8);
    if (LANE[zoom]) canvas.chizu = px; // となりの画像と線をつなぐときに使う
  } else {
    canvas.width = canvas.height = CHIZU_SIZE;
    canvas.getContext('2d').drawImage(img, 0, 0);
  }
  return canvas;
}

// 2Dの地図の層。rain が true なら雨雲の画面の塗り方（3Dの画面では使わない）
const ChizuLayer = L.GridLayer.extend({
  createTile(coords, done) {
    const { x, y, z } = coords;
    const canvas = document.createElement('canvas');
    const load = (i) => {
      const img = new Image();
      if (i < CHIZU_RETRY) img.crossOrigin = 'anonymous'; // 画像の色を読み取るために要る。最後の1回は付けずに、元の地図だけでも出す
      img.onload = () => {
        if (canvas.gone) return;
        chizuPaint(img, z, this.options.rain, canvas, CHIZU_SCALE, this._around(coords));
        done(null, canvas);
        if (canvas.chizu) this._join(coords);
      };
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
  _near({ x, y, z }, dx, dy) { return this._tiles[`${x + dx}:${y + dy}:${z}`]; },
  _around(coords) { return (dx, dy) => this._near(coords, dx, dy)?.el.chizu; },
  // あとから届いた画像のまわりは、継ぎ目の線がつながるように描き直す。まとめて、1枚ずつ
  _join(coords) {
    this._stale ??= new Set();
    for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) { const t = this._near(coords, dx, dy); if ((dx || dy) && t?.el.chizu) this._stale.add(t); }
    clearTimeout(this._joining);
    const next = () => {
      const [t] = this._stale;
      if (!t) return;
      this._stale.delete(t);
      if (!t.el.gone) chizuShow(t.el, t.el.chizu, t.coords.z, this.options.rain, CHIZU_SCALE, this._around(t.coords));
      this._joining = setTimeout(next, 0);
    };
    this._joining = setTimeout(next, 150);
  },
});
ChizuLayer.addInitHook?.(function () {
  this.on('tileunload', (e) => { e.tile.gone = true; e.tile.chizu = null; }); // 範囲の外に出た画像は、取り直さない
});
