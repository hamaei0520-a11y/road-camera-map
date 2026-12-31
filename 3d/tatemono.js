// 建物。国土交通省 PLATEAU の3D建物データ（LOD1）から外形と高さを取り出し、屋根と壁の色を付けたものを、見ている所の近くだけ読む。
// データは tatemono/index.json（目次）と .bin。作り直し方は .claude/tools/tatemono/（使い方は build.mjs の先頭）
const FOLDER = new URL('./tatemono/', import.meta.url);
const KEEP = 120; // 覚えておく区切りの数
export const stats = window.bldg3d = { reads: 0, bytes: 0, buildings: 0 };

let index = null;
const loadIndex = () => index ||= fetch(new URL('index.json?2', FOLDER)).then((res) => {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}).catch((e) => { index = null; throw e; });

let whole = null; // 一部だけを読めないサーバー（手元の確認用など）では、全体を1度だけ読んで使う
async function fetchPart(file, start, end) {
  if (whole) return new Uint8Array(await whole, start, end - start);
  const res = await fetch(new URL(file, FOLDER), { headers: { Range: `bytes=${start}-${end - 1}` } });
  stats.reads++;
  if (res.status === 206) { stats.bytes += end - start; return new Uint8Array(await res.arrayBuffer()); }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  whole ||= res.arrayBuffer().catch((e) => { whole = null; throw e; });
  return new Uint8Array(await whole, start, end - start);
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

const ready = new Map(); // 区切りの番号 → 建物の一覧（読んでいる途中は Promise）
// 真ん中から far（度）以内の区切りを読み、onPart に建物の一覧を渡す
export async function buildingsNear(lng, lat, far, onPart) {
  const index = await loadIndex();
  const { file, cell, cells } = index;
  const [y, x, r, cos] = [(lat - 34) * 1e6, (lng - 135) * 1e6, far * 1e6, Math.cos(lat * Math.PI / 180)];
  const gap = (a, v, b) => Math.max(a - v, 0, v - b);
  const use = cells.reduce((ids, c, i) => {
    if (Math.hypot(gap(c[2] * cell[0], y, (c[2] + 1) * cell[0]), gap(c[3] * cell[1], x, (c[3] + 1) * cell[1]) * cos) < r) ids.push(i);
    return ids;
  }, []);
  const show = () => onPart(use.flatMap((i) => (Array.isArray(ready.get(i)) ? ready.get(i) : [])));
  if (use.some((i) => Array.isArray(ready.get(i)))) show(); // 読んである分を先に出す
  const waiting = use.some((i) => !Array.isArray(ready.get(i))); // 前の呼び出しが読んでいる途中のものも含む
  const need = use.filter((i) => !ready.has(i));
  for (let a = 0; a < need.length;) { // 隣り合う区切りは1回にまとめて読む
    let b = a;
    while (need[b + 1] === need[b] + 1) b++;
    const [from, to] = [need[a], need[b]];
    const start = cells[from][0];
    const job = fetchPart(file, start, cells[to][0] + cells[to][1]);
    for (let i = from; i <= to; i++) {
      const one = job.then((buf) => { const list = parse(buf, cells[i][0] - start, cells[i], index); stats.buildings += list.length; ready.set(i, list); return list; });
      one.catch(() => ready.delete(i)); // 失敗したら、次のときに読み直す
      ready.set(i, one);
    }
    a = b + 1;
  }
  await Promise.all(use.map((i) => ready.get(i)));
  const using = new Set(use);
  for (const i of ready.keys()) { if (ready.size <= KEEP) break; if (!using.has(i)) ready.delete(i); }
  if (waiting) show();
}
