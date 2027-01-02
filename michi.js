'use strict';
// 道路のデータ（国土地理院最適化ベクトルタイル）。地図の画像のどの線が道かを見分けるために使う（amechizu.js から呼ぶ）。
// 1つの大きなファイル（PMTiles形式）から、要る所だけを読む。3か月ごとに新しくなる。
// 読めないときは null を返し、地図は画像だけで見分けて描く。
const MICHI_URL = 'https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles';
const MICHI_ZOOM = { 14: 14, 15: 15, 16: 15, 17: 16, 18: 16 }; // 地図の画像の縮尺と、使うデータの縮尺（データは16まで。14には細い道が少ないので、15では15を使う）
const michi = { head: null, leaf: new Map(), tile: new Map(), tag: null, rest: 0 }; // rest：この時刻までは読みに行かない

// 通信が切れることがあるので、5回まで試す。それでも読めないときは、1分休む
async function michiRange(from, length) {
  for (let i = 0; ; i++) {
    try { return await michiFetch(from, length); } catch (e) {
      if (i >= 4) michi.rest = Date.now() + 60000;
      if (i >= 4 || e.fixed) throw e;
      await new Promise((ok) => { setTimeout(ok, 300 * 2 ** i); });
    }
  }
}
async function michiFetch(from, length) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 15000);
  try {
    const res = await fetch(MICHI_URL, { headers: { Range: `bytes=${from}-${from + length - 1}` }, signal: stop.signal });
    if (res.status !== 206) { stop.abort(); throw new Error(`道路のデータを読めません（${res.status}）`); } // ファイル全体（とても大きい）が届き始めても、受け取らない
    const tag = res.headers.get('etag');
    if (michi.tag && tag && tag !== michi.tag) { // 見ている間に新しいデータに替わった。目次から読み直す
      michi.head = michi.tag = null;
      michi.leaf.clear();
      throw Object.assign(new Error('道路のデータが新しくなりました'), { fixed: true });
    }
    michi.tag ??= tag;
    return await res.arrayBuffer();
  } finally { clearTimeout(timer); }
}
const michiOpen = async (buf) => new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

// 可変長の整数を読む
function michiInt(b, s) {
  let value = 0;
  for (let unit = 1, c = 128; c & 128; unit *= 128) { c = b[s.p++]; value += (c & 127) * unit; }
  return value;
}
// 目次
function michiIndex(b) {
  const s = { p: 0 };
  const list = Array.from({ length: michiInt(b, s) }, () => ({}));
  let id = 0;
  for (const e of list) e.id = id += michiInt(b, s);
  for (const e of list) e.run = michiInt(b, s);
  for (const e of list) e.size = michiInt(b, s);
  list.forEach((e, i) => { const v = michiInt(b, s); e.at = v ? v - 1 : list[i - 1].at + list[i - 1].size; });
  return list;
}
async function michiHead() {
  const buf = await michiRange(0, 16384);
  const v = new DataView(buf);
  const at = (i) => Number(v.getBigUint64(i, true));
  if (v.getUint8(7) !== 3 || v.getUint8(97) !== 2 || v.getUint8(98) !== 2) throw new Error('道路のデータの形が変わりました');
  return { root: michiIndex(await michiOpen(buf.slice(at(8), at(8) + at(16)))), leaf: at(40), data: at(56) };
}
// 一度読んだものは取っておく。失敗したものは残さない
function michiKeep(map, key, work, most) {
  if (!map.has(key)) {
    const job = work();
    map.set(key, job);
    job.catch(() => { if (map.get(key) === job) map.delete(key); });
    if (map.size > most) map.delete(map.keys().next().value);
  }
  return map.get(key);
}
// 目次の番号（ヒルベルト曲線の順）
function michiId(z, x, y) {
  let id = (4 ** z - 1) / 3;
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const rx = x & s ? 1 : 0;
    const ry = y & s ? 1 : 0;
    id += s * s * ((3 * rx) ^ ry);
    x &= s - 1; y &= s - 1;
    if (!ry) { if (rx) { x = s - 1 - x; y = s - 1 - y; } [x, y] = [y, x]; }
  }
  return id;
}

// 線の種類。road：3m未満の道、mid：3m以上5.5m未満の道、wide：5.5m以上の道、hole：トンネル、path：道ではない線（徒歩道・敷地の境・トンネルの中のふち）、wire：送電線、edge：広い道路のふち、rail：鉄道、sign：田畑や林の記号（点）
function michiKind(layer, code, width) {
  if (layer === 'RdCL') {
    if (code === 2721 || code === 2723) return 'path';
    if (code === 2704) return 'hole';
    if (![2701, 2702, 2703, 2711, 2713].includes(code)) return null;
    return width === '3m未満' ? 'road' : /^3m/.test(width) ? 'mid' : 'wide';
  }
  if (layer === 'RdEdg') return code === 2204 ? 'path' : code === 2201 || code === 2203 ? 'edge' : null; // 2204はトンネルの中
  if (layer === 'RailCL' || layer === 'RailTrCL') return 'rail';
  if (layer === 'PwrTrnsmL') return 'wire';
  if (layer === 'Anno') return code >= 6311 && code < 6400 ? 'sign' : null; // 6301は墓地なので、入れない
  return layer === 'SpcfArea' && code === 6101 ? 'path' : null;
}
// 中身（Mapbox Vector Tile 形式）から、要る線だけを取り出す。点は 0〜1（はみ出しあり）
function michiLines(b) {
  const s = { p: 0 };
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (r) => new TextDecoder().decode(b.subarray(r[0], r[1]));
  const each = (end, take) => {
    while (s.p < end) {
      const key = michiInt(b, s);
      const type = key & 7;
      if (type === 0) take(key >> 3, michiInt(b, s));
      else if (type === 2) { const size = michiInt(b, s); const from = s.p; s.p += size; take(key >> 3, [from, from + size]); }
      else if (type === 5) { take(key >> 3, view.getFloat32(s.p, true)); s.p += 4; }
      else if (type === 1) { take(key >> 3, view.getFloat64(s.p, true)); s.p += 8; }
      else throw new Error('道路のデータを読み取れません');
    }
  };
  const open = (r, take) => { const back = s.p; s.p = r[0]; each(r[1], take); s.p = back; };
  const ints = (r) => { const back = s.p; const out = []; for (s.p = r[0]; s.p < r[1];) out.push(michiInt(b, s)); s.p = back; return out; };
  const signed = (n) => (n & 1 ? -(n + 1) / 2 : n / 2);
  const out = [];
  each(b.length, (no, layer) => {
    if (no !== 3) return;
    let name = '', extent = 4096;
    const keys = [], values = [], items = [];
    open(layer, (n, r) => {
      if (n === 1) name = text(r);
      else if (n === 2) items.push(r);
      else if (n === 3) keys.push(text(r));
      else if (n === 4) values.push(r);
      else if (n === 5) extent = r;
    });
    if (!/^(RdCL|RdEdg|RailCL|RailTrCL|SpcfArea|PwrTrnsmL|Anno)$/.test(name)) return;
    const value = values.map((r) => { let v = null; open(r, (n, x) => { v = n === 1 ? text(x) : x; }); return v; });
    for (const item of items) {
      let tags = [], shape = [], type = 0;
      open(item, (n, r) => { if (n === 2) tags = ints(r); else if (n === 3) type = r; else if (n === 4) shape = ints(r); });
      const of = (key) => { for (let i = 0; i < tags.length; i += 2) if (keys[tags[i]] === key) return value[tags[i + 1]]; return null; };
      const kind = type === (name === 'Anno' ? 1 : 2) && michiKind(name, of('vt_code'), of('vt_rnkwidth'));
      if (!kind) continue;
      for (let i = 0, x = 0, y = 0, pts; i < shape.length;) {
        const order = shape[i++];
        for (let k = order >> 3; k > 0; k--) {
          x += signed(shape[i++]); y += signed(shape[i++]);
          if ((order & 7) === 1) out.push({ kind, pts: pts = [] });
          pts.push([x / extent, y / extent]);
        }
      }
    }
  });
  return out.filter((l) => l.pts.length > 1 || l.kind === 'sign');
}
async function michiTile(z, x, y) {
  const id = michiId(z, x, y);
  const find = (list) => { let [a, b] = [0, list.length]; while (a < b) { const m = (a + b) >> 1; if (list[m].id <= id) a = m + 1; else b = m; } return list[a - 1]; };
  if (!michi.head) { michi.head = michiHead(); michi.head.catch(() => { michi.head = null; }); }
  const head = await michi.head;
  let e = find(head.root);
  for (let k = 0; e && !e.run && k < 3; k++) {
    const { at, size } = e;
    e = find(await michiKeep(michi.leaf, at, async () => michiIndex(await michiOpen(await michiRange(head.leaf + at, size))), 60));
  }
  if (!e || id >= e.id + e.run) return []; // 海の上など
  return michiLines(await michiOpen(await michiRange(head.data + e.at, e.size)));
}
// 地図の画像1枚分の線。点は画像の中の位置（1枚 = 256）。読めないときは null
async function michiFor(zoom, x, y) {
  const z = MICHI_ZOOM[zoom];
  if (!z || typeof DecompressionStream !== 'function') return null;
  const k = 2 ** (zoom - z);
  const [X, Y] = [Math.floor(x / k), Math.floor(y / k)];
  let lines = null;
  for (let i = 0; !lines; i++) {
    if (Date.now() < michi.rest && !michi.tile.has(`${z}/${X}/${Y}`)) return null;
    try { lines = await michiKeep(michi.tile, `${z}/${X}/${Y}`, () => michiTile(z, X, Y), 150); } catch (e) {
      if (i || Date.now() < michi.rest) { console.warn(e); return null; }
    }
  }
  const at = ([a, b]) => [(a * k - (x - X * k)) * 256, (b * k - (y - Y * k)) * 256];
  return lines.map(({ kind, pts }) => ({ kind, pts: pts.map(at) }))
    .filter(({ pts }) => [0, 1].every((c) => pts.some((p) => p[c] > -20) && pts.some((p) => p[c] < 276)));
}
