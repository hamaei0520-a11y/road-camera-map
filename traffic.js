'use strict';
// 渋滞・事故・規制を地図に重ねる（TomTom Orbis Traffic）。app.js から使う。

const TOMTOM = 'https://api.tomtom.com/maps/orbis/';
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// 事故・規制の種類（番号はTomTomの icon_category）。6は渋滞で、道路の色で示すため除く
const INCIDENTS = {
  0: ['情', '交通情報', '#5c6770'], 1: ['事', '事故', '#c92a2a'], 2: ['霧', '霧', '#5c6770'], 3: ['危', '危険な状況', '#c92a2a'],
  4: ['雨', '雨', '#1864ab'], 5: ['凍', '路面凍結', '#1864ab'], 7: ['線', '車線規制', '#b35900'], 8: ['止', '通行止め', '#111111'],
  9: ['工', '工事', '#b35900'], 10: ['風', '強風', '#5c6770'], 11: ['水', '冠水', '#1864ab'], 14: ['故', '故障車', '#c92a2a'],
};
// 複数の種類が付いているときに、重いものを代表にする順番
const INCIDENT_ORDER = [8, 1, 11, 5, 3, 14, 7, 9, 10, 2, 4, 0];

// ---------- ベクタータイル（Mapbox Vector Tile形式）の読み取り ----------
function decodeTile(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const text = new TextDecoder();

  // start から end までの項目を1つずつ取り出す
  function* fields(start, end) {
    let p = start;
    const varint = () => {
      let value = 0;
      let scale = 1;
      let b;
      do { b = bytes[p++]; value += (b & 127) * scale; scale *= 128; } while (b > 127 && p < end);
      return value;
    };
    while (p < end) {
      const tag = varint();
      const no = Math.floor(tag / 8);
      const type = tag & 7;
      if (type === 0) yield { no, value: varint() };
      else if (type === 1) { yield { no, value: view.getFloat64(p, true) }; p += 8; }
      else if (type === 5) { yield { no, value: view.getFloat32(p, true) }; p += 4; }
      else if (type === 2) { const n = varint(); yield { no, start: p, end: p + n }; p += n; }
      else throw new Error('タイルの形式を読み取れません');
    }
  }
  const string = (f) => text.decode(bytes.subarray(f.start, f.end));
  const numbers = (f) => {
    const out = [];
    let p = f.start;
    while (p < f.end) {
      let value = 0;
      let scale = 1;
      let b;
      do { b = bytes[p++]; value += (b & 127) * scale; scale *= 128; } while (b > 127);
      out.push(value);
    }
    return out;
  };
  const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

  function lines(codes) {
    const out = [];
    let x = 0;
    let y = 0;
    for (let i = 0; i < codes.length;) {
      const command = codes[i] & 7;
      let count = codes[i++] >> 3;
      if (command === 7) continue;
      while (count-- > 0) {
        x += zigzag(codes[i++]);
        y += zigzag(codes[i++]);
        if (command === 1) out.push([]);
        out[out.length - 1].push([x, y]);
      }
    }
    return out;
  }

  const features = [];
  for (const layer of fields(0, bytes.length)) {
    if (layer.no !== 3) continue;
    const keys = [];
    const values = [];
    const raw = [];
    let extent = 4096;
    for (const f of fields(layer.start, layer.end)) {
      if (f.no === 2) raw.push(f);
      else if (f.no === 3) keys.push(string(f));
      else if (f.no === 4) {
        let value = null;
        for (const v of fields(f.start, f.end)) {
          value = v.no === 1 ? string(v) : v.no === 6 ? zigzag(v.value) : v.no === 7 ? Boolean(v.value) : v.value;
        }
        values.push(value);
      } else if (f.no === 5) extent = f.value;
    }
    for (const r of raw) {
      const feature = { type: 0, extent, props: {}, lines: [] };
      for (const f of fields(r.start, r.end)) {
        if (f.no === 2) {
          const tags = numbers(f);
          for (let i = 0; i + 1 < tags.length; i += 2) feature.props[keys[tags[i]]] = values[tags[i + 1]];
        } else if (f.no === 3) feature.type = f.value;
        else if (f.no === 4) feature.lines = lines(numbers(f));
      }
      features.push(feature);
    }
  }
  return features;
}

// その事故・規制に付いている種類と説明を、代表が先頭になるように並べる
function incidentKinds(props) {
  const list = [];
  for (let i = 0; props[`icon_category_${i}`] != null; i++) {
    const id = Number(props[`icon_category_${i}`]);
    if (INCIDENTS[id]) list.push({ id, text: props[`description_${i}`] || '' });
  }
  return list.sort((a, b) => INCIDENT_ORDER.indexOf(a.id) - INCIDENT_ORDER.indexOf(b.id));
}

// ---------- 古い通行止めの見分け ----------
// TomTomは、車の流れから推定した通行止め（probable）を、解除された後も終了時刻なしで配信し続けることがある
const HIDE_HOURS = 24; // これより古い推定の通行止めは、表示しない
// URLに ?check=1 を付けて開いたときだけ、消している通行止めも灰色で出し、IDを確かめられるようにする
const CHECK_CLOSURES = new URLSearchParams(location.search).has('check');
// IDは、使うときだけ取り寄せる
const NEED_ID = CHECK_CLOSURES || (window.CLEARED_CLOSURES || []).some((c) => c.id);

// 通行止めの扱いを返す（'show'：表示、'maybe'：推定として灰色で表示、'hide'：表示しない）。points は [緯度, 経度] の一覧
function closureState(props, points) {
  const start = Date.parse(props.start_time);
  const hidden = CHECK_CLOSURES ? 'maybe' : 'hide';
  // 解除を確認したもの（data.js）。ID が合う1件だけを消す。確認した時刻より後に始まった通行止めは表示する
  const cleared = (window.CLEARED_CLOSURES || []).some(({ id, box, checked }) => {
    if (id) return id === props.id && !(start > Date.parse(checked));
    const [south, west, north, east] = box;
    return start <= Date.parse(checked) && points.some(([lat, lng]) => lat >= south && lat <= north && lng >= west && lng <= east);
  });
  if (cleared) return hidden;
  if (props.end_time || props.probability_of_occurrence !== 'probable') return 'show';
  return Date.now() - start >= HIDE_HOURS * 3600000 ? hidden : 'maybe';
}

// ---------- TomTomのベクタータイルを読み込んで描く層（共通部分） ----------
const TomTomLayer = L.GridLayer.extend({
  options: { updateWhenIdle: true, keepBuffer: 1, pane: 'traffic', attribution: '© TomTom' },

  initialize(key, onError, options) {
    L.setOptions(this, options);
    this._key = key;
    this._onError = onError;
    this.on('tileunload', (e) => e.tile.abort?.abort());
  },
  createTile(coords, done) {
    const canvas = document.createElement('canvas');
    const size = this.options.tileSize;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = canvas.height = size * ratio;
    canvas.abort = new AbortController();
    // 返事が来ないまま待ち続けないよう、20秒で失敗とみなす
    const timer = setTimeout(() => canvas.abort.abort(), 20000);
    // 512pxのタイルは、1段小さい拡大率のものを使う
    const z = coords.z - (size === 512 ? 1 : 0);
    const url = `${TOMTOM}traffic/tile/${this._path}/${z}/${coords.x}/${coords.y}.pbf?`
      + new URLSearchParams({ apiVersion: 1, key: this._key, ...this._query });
    const load = () => fetch(url, { signal: canvas.abort.signal });
    load().then(async (first) => {
      // 429は1秒あたりの回数制限でも返るので、少し待って1回だけやり直す
      const r = first.status === 429 ? await wait(1000 + Math.random() * 1500).then(load) : first;
      if (!r.ok) {
        this._onError(r.status);
        throw new Error(`HTTP ${r.status}`);
      }
      const g = canvas.getContext('2d');
      g.scale(ratio, ratio);
      g.lineJoin = g.lineCap = 'round';
      this._draw(g, canvas, coords, decodeTile(await r.arrayBuffer()));
      done(null, canvas);
    }).catch((e) => {
      canvas.failed = true;
      done(e, canvas); // 範囲の外に出て取りやめたタイルは、すでに一覧にないので数えない
    }).finally(() => clearTimeout(timer));
    return canvas;
  },
  // いまの範囲のタイルの状況（time：いちばん古いタイルを取った時刻）
  status() {
    const tiles = Object.values(this._tiles || {}).filter((t) => t.current);
    const failed = tiles.filter((t) => t.el.failed).length;
    return {
      loading: !tiles.length || tiles.some((t) => !t.loaded),
      failed,
      all: failed === tiles.length,
      time: Math.min(...tiles.map((t) => +t.loaded || Infinity)),
    };
  },
});
const strokeLines = (g, lines, color, width) => {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  for (const line of lines) line.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
};

// ---------- 事故・規制の層 ----------
// 512pxのタイルを使い、読み込み回数を減らす
const IncidentLayer = TomTomLayer.extend({
  options: { tileSize: 512 },
  _path: 'incidents',
  _query: {
    language: 'ja-JP', categoryFilter: Object.keys(INCIDENTS).join(','),
    tags: `${NEED_ID ? 'id,' : ''}icon_category,magnitude_of_delay,road_category,description,delay,start_time,end_time,probability_of_occurrence`,
  },

  initialize(key, onOpen, onError) {
    TomTomLayer.prototype.initialize.call(this, key, onError);
    this._onOpen = onOpen;
    this._marks = L.layerGroup();
    this.on('tileunload', (e) => {
      for (const m of e.tile.marks || []) this._marks.removeLayer(m);
    });
  },
  onAdd(target) {
    this._marks.addTo(target);
    target.on('zoomend', this._syncMarks, this);
    L.GridLayer.prototype.onAdd.call(this, target);
  },
  onRemove(target) {
    L.GridLayer.prototype.onRemove.call(this, target);
    target.off('zoomend', this._syncMarks, this);
    this._marks.clearLayers();
    this._marks.remove();
  },
  // 拡大・縮小の直後は前の拡大率のタイルも残るので、印はいまの拡大率のものだけにする
  _syncMarks() {
    const zoom = Math.round(this._map.getZoom());
    for (const { coords, el } of Object.values(this._tiles)) {
      for (const m of el.marks || []) this._marks[coords.z === zoom ? 'addLayer' : 'removeLayer'](m);
    }
  },
  _draw(g, canvas, coords, features) {
    const size = this.options.tileSize;
    canvas.marks = [];
    for (const f of features) {
      const k = size / f.extent;
      const toLatLng = ([x, y]) => this._map.unproject([coords.x * size + x * k, coords.y * size + y * k], coords.z);
      let kinds = incidentKinds(f.props);
      let maybe = false;
      if (kinds[0]?.id === 8) {
        const state = closureState(f.props, f.lines.flat().map(toLatLng).map((p) => [p.lat, p.lng]));
        if (state === 'hide') kinds = kinds.filter((x) => x.id !== 8);
        maybe = state === 'maybe';
      }
      if (!kinds.length) continue;
      const [mark, title, normal] = INCIDENTS[kinds[0].id];
      const color = maybe ? '#7a8690' : normal;
      if (f.type === 2) {
        const lines = f.lines.map((line) => line.map(([x, y]) => [x * k, y * k]));
        strokeLines(g, lines, '#fff', 7);
        if (maybe) g.setLineDash([6, 7]);
        strokeLines(g, lines, color, 4);
        g.setLineDash([]);
      } else if (f.type === 1) {
        for (const [p] of f.lines) {
          // タイルの外にはみ出した点は、隣のタイルが受け持つ
          if (p[0] < 0 || p[1] < 0 || p[0] >= f.extent || p[1] >= f.extent) continue;
          const name = maybe ? `${title}の可能性（推定）` : title;
          canvas.marks.push(L.marker(toLatLng(p), {
            icon: L.divIcon({ className: 'incident', iconSize: [36, 36], html: `<b style="--c:${color}">${mark}</b>` }),
            title: name, alt: name, zIndexOffset: maybe ? 300 : 400,
          }).on('click', () => this._onOpen(kinds, f.props, maybe)));
        }
      }
    }
    if (!canvas.abort.signal.aborted) this._syncMarks();
  },
});

// ---------- 渋滞の層 ----------
// 画像のタイルには古い通行止めの線が焼き込まれて消せないため、データから線を描く。
// 通行止めの区間はここでは描かず、事故・規制の層に任せる
const FLOW_COLORS = [ // [流れの速さ（ふだんとの比）の下限, 線の色, ふちの色]
  [0.75, '#2AE57B', '#309850'], [0.35, '#FFC105', '#FB6A00'], [0.15, '#FB2D09', '#B80800'], [0, '#AD0000', '#500000'],
];
// 線を進行方向の左へずらし、上りと下りを並べて見せる
function shiftLeft(line, d) {
  return line.map(([x, y], i) => {
    const [ax, ay] = line[Math.max(0, i - 1)];
    const [bx, by] = line[Math.min(line.length - 1, i + 1)];
    const n = Math.hypot(bx - ax, by - ay) || 1;
    return [x + ((by - ay) / n) * d, y - ((bx - ax) / n) * d];
  });
}
const FlowLayer = TomTomLayer.extend({
  options: { tileSize: 256, minZoom: 6, maxZoom: 18 },
  _path: 'flow',
  _query: { tags: 'road_category,relative_speed,road_closure' },

  _draw(g, canvas, coords, features) {
    const roads = features.filter((f) => f.type === 2 && !f.props.road_closure && f.props.relative_speed != null)
      .sort((a, b) => b.props.relative_speed - a.props.relative_speed) // 混んでいる道路を上に重ねる
      .map((f) => {
        const k = this.options.tileSize / f.extent;
        const main = /^(motorway|trunk|primary)$/.test(f.props.road_category);
        const width = (main ? 1.6 : 1.1) + Math.max(0, coords.z - 11) * 0.25;
        const lines = f.lines.map((line) => shiftLeft(line.map(([x, y]) => [x * k, y * k]), width * 0.75));
        return { lines, width, color: FLOW_COLORS.find(([min]) => f.props.relative_speed >= min) };
      });
    for (const r of roads) {
      strokeLines(g, r.lines, r.color[2], r.width + 1);
      strokeLines(g, r.lines, r.color[1], r.width);
    }
  },
});
const flowLayer = (key, onError) => new FlowLayer(key, onError).on('add', ({ target }) => {
  // 広い範囲では道路が密集するので、線を薄くして地図とカメラの印を見やすくする
  const at = target._map;
  const fade = () => target.setOpacity(at.getZoom() < 12 ? 0.55 : 0.75);
  fade();
  at.on('zoomend', fade);
  target.once('remove', () => at.off('zoomend', fade));
});
