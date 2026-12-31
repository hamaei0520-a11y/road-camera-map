// 建物。国土交通省 PLATEAU の3D建物データ（LOD1）から外形と高さを取り出し、屋根と壁の色を付けたものを、見ている所の近くだけ読む。
// データは tatemono/ の目次（.json）と .bin。河内長野市・和泉市と堺市は別のファイルで、堺市の分は、その近くを見るときだけ読む。作り直し方は .claude/tools/tatemono/（使い方は build.mjs の先頭）
const FOLDER = new URL('./tatemono/', import.meta.url);
const KEEP = 120; // 覚えておく区切りの数
export const stats = window.bldg3d = { reads: 0, bytes: 0, buildings: 0 };

// box は、その市の建物がある範囲（南、北、西、東の端）。範囲の近くを見るまで読まない
const SETS = [{ url: 'index.json?2' }, { url: 'sakai.json?1', box: [34.4275, 34.6075, 135.4015, 135.5885] }];
const loadIndex = (set) => set.index ||= fetch(new URL(set.url, FOLDER)).then((res) => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}).catch((e) => { set.index = null; throw e; });

// 一部だけを読めないサーバー（手元の確認用など）では、全体を1度だけ読んで（set.whole）使う
async function fetchPart(set, file, start, end) {
  if (set.whole) return new Uint8Array(await set.whole, start, end - start);
  const res = await fetch(new URL(file, FOLDER), { headers: { Range: `bytes=${start}-${end - 1}` } });
  stats.reads++;
  if (res.status === 206) { stats.bytes += end - start; return new Uint8Array(await res.arrayBuffer()); }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  set.whole ||= res.arrayBuffer().catch((e) => { set.whole = null; throw e; });
  return new Uint8Array(await set.whole, start, end - start);
}

function parse(buf, at, [, , cy, cx], { cell: [h, w], walls }) {
  let p = at;
  const num = () => { let n = 0; for (let k = 1; ; k *= 128) { const b = buf[p++]; n += (b & 127) * k; if (b < 128) return n; } };
  const diff = () => { const n = num(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  let [y, x] = [cy * h, cx * w];
  return Array.from({ length: num() }, () => {
    const high = num() / 10;
    const [roof, wall] = [buf[p] << 8 | buf[p + 1], buf[p + 2]];
    p += 3;
    const coordinates = Array.from({ length: num() }, () => {
      const ring = Array.from({ length: num() }, () => { y += diff(); x += diff(); return [135 + x / 1e6, 34 + y / 1e6]; });
      return [...ring, ring[0]];
    });
    return { type: 'Feature', properties: { h: high, roof: `rgb(${Math.round((roof >> 11) * 255 / 31)},${Math.round((roof >> 5 & 63) * 255 / 63)},${Math.round((roof & 31) * 255 / 31)})`, wall: walls[wall] }, geometry: { type: 'Polygon', coordinates } };
  });
}

const ready = new Map(); // 区切り（目次の中の1行） → 建物の一覧（読んでいる途中は Promise）
// 真ん中から far（度）以内の区切りを読み、onPart に建物の一覧を渡す
export async function buildingsNear(lng, lat, far, onPart) {
  const [y, x, r, cos] = [(lat - 34) * 1e6, (lng - 135) * 1e6, far * 1e6, Math.cos(lat * Math.PI / 180)];
  const gap = (a, v, b) => Math.max(a - v, 0, v - b);
  const sets = SETS.filter(({ box: b }) => !b || Math.hypot(gap(b[0], lat, b[1]), gap(b[2], lng, b[3]) * cos) < far);
  const got = await Promise.allSettled(sets.map(async (set) => {
    const index = await loadIndex(set);
    const { cell, cells } = index;
    const ids = cells.reduce((list, c, i) => {
      if (Math.hypot(gap(c[2] * cell[0], y, (c[2] + 1) * cell[0]), gap(c[3] * cell[1], x, (c[3] + 1) * cell[1]) * cos) < r) list.push(i);
      return list;
    }, []);
    return { set, index, ids };
  }));
  const parts = got.filter((g) => g.value).map((g) => g.value); // 1つの市の目次が読めなくても、ほかの市の建物は出す
  const use = parts.flatMap(({ index, ids }) => ids.map((i) => index.cells[i]));
  const show = () => onPart(use.flatMap((c) => (Array.isArray(ready.get(c)) ? ready.get(c) : [])));
  if (use.some((c) => Array.isArray(ready.get(c)))) show(); // 読んである分を先に出す
  const waiting = use.some((c) => !Array.isArray(ready.get(c))); // 前の呼び出しが読んでいる途中のものも含む
  for (const { set, index, ids } of parts) {
    const { file, cells } = index;
    const need = ids.filter((i) => !ready.has(cells[i]));
    for (let a = 0; a < need.length;) { // 隣り合う区切りは1回にまとめて読む
      let b = a;
      while (need[b + 1] === need[b] + 1) b++;
      const [from, to] = [need[a], need[b]];
      const start = cells[from][0];
      const job = fetchPart(set, file, start, cells[to][0] + cells[to][1]);
      for (let i = from; i <= to; i++) {
        const c = cells[i];
        const one = job.then((buf) => { const list = parse(buf, c[0] - start, c, index); stats.buildings += list.length; ready.set(c, list); return list; });
        one.catch(() => ready.delete(c)); // 失敗したら、次のときに読み直す
        ready.set(c, one);
      }
      a = b + 1;
    }
  }
  await Promise.all(use.map((c) => ready.get(c)));
  const using = new Set(use);
  for (const c of ready.keys()) { if (ready.size <= KEEP) break; if (!using.has(c)) ready.delete(c); }
  if (waiting) show();
  const bad = got.find((g) => g.reason);
  if (bad) throw bad.reason;
}
