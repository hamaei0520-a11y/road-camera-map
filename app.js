'use strict';

const CONFIG = window.CONFIG || {};
const $ = (id) => document.getElementById(id);
const JMA = 'https://www.jma.go.jp/bosai/';
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const REFRESH_MS = 5 * 60 * 1000;
const IDLE_MS = 30 * 60 * 1000; // これだけ操作がなければ、渋滞・規制の自動更新を休む（無料枠の節約）

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, '0');
const getJson = async (url) => {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};
// 気象庁の時刻（UTCの14桁）をDateにする
const parseJma = (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12)));
const hm = (d) => `${d.getHours()}:${pad(d.getMinutes())}`;
const mdhm = (d) => `${d.getMonth() + 1}/${d.getDate()} ${hm(d)}`;

// ---------- 保存（使えない環境でも動くようにする） ----------
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できなくても続ける */ } },
};

// ---------- 地図 ----------
const map = L.map('map', { zoomControl: false, minZoom: 6, maxZoom: 18 }).setView(CONFIG.center, CONFIG.zoom);
map.attributionControl.setPrefix('');
map.createPane('weather').style.zIndex = 350;
map.createPane('traffic').style.zIndex = 360;
map.createPane('photo').style.zIndex = 210;
map.createPane('hazard').style.cssText = 'z-index: 300; pointer-events: none;';
map.createPane('douro').style.zIndex = 352;
map.createPane('chiban').style.cssText = 'z-index: 355; pointer-events: none;';

const GSI = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>';
const PALE = { maxZoom: 20, maxNativeZoom: 18, updateWhenIdle: false }; // 指で動かしている間も、次の画像を読む
const bases = typeof ChizuLayer === 'function' ? { // 等高線を薄くした地図と、雨雲の画面の地図（amechizu.js）
  pale: new ChizuLayer({ ...PALE, rain: false, attribution: `${GSI}（加工）` }),
  ame: new ChizuLayer({ ...PALE, rain: true, attribution: `${GSI}（加工）` }),
} : { pale: L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', { ...PALE, attribution: GSI }) };
let currentBase = null;
let googleReady = false;

function setBase(name) {
  const next = bases[name];
  if (currentBase === next) return;
  if (currentBase) map.removeLayer(currentBase);
  next.addTo(map);
  if (next.bringToBack) next.bringToBack();
  currentBase = next;
}
// 航空写真で完全に隠れている間は、下の地図を外す（見えない画像を読まないようにして、表示を速くする）
function syncBase() {
  const photo = state.mode === 'hazard' && hazardLayers.photo;
  const hidden = photo && photo.ready && !photo.lack?.() && hazard.clear === 0;
  if (!currentBase || hidden === !map.hasLayer(currentBase)) return;
  if (hidden) { map.removeLayer(currentBase); return; }
  currentBase.addTo(map);
  if (currentBase.bringToBack) currentBase.bringToBack();
}

// 気象庁の雨雲・積雪タイルは偶数の拡大率（4・6・8・10）だけに中身がある
const EvenZoomLayer = L.TileLayer.extend({
  _clampZoom(zoom) { return Math.max(4, Math.min(10, Math.floor(zoom / 2) * 2)); },
});

// ---------- Googleの渋滞情報（APIキーがあるときだけ） ----------
let googleNote = '';

// キーの誤りや1日の上限で使えないときは、国土地理院の地図に切り替えて続ける
function stopGoogle() {
  if (googleNote) return;
  googleNote = 'いまは渋滞を地図に重ねられません（1日の上限に達した可能性があります）。下のボタンから見られます。';
  googleReady = false;
  if (state.mode === 'road') selectMode('road');
  delete bases.google;
}

function loadGoogle() {
  if (!CONFIG.googleMapsApiKey || CONFIG.tomtomApiKey) return; // 2社の交通情報は同時に使わない
  window.gm_authFailure = stopGoogle;
  window.onGoogleReady = () => {
    if (googleNote) return;
    bases.google = L.gridLayer.googleMutant({ type: 'roadmap', maxZoom: 18 });
    bases.google.addGoogleLayer('TrafficLayer');
    googleReady = true;
    if (state.mode === 'road') selectMode('road');
    // 上限超過などのエラー表示が出ていないか、しばらく見張る
    let checks = 0;
    const timer = setInterval(() => {
      if (document.querySelector('.gm-err-container')) stopGoogle();
      if (googleNote || ++checks >= 15) clearInterval(timer);
    }, 1000);
  };
  const s = document.createElement('script');
  s.src = 'https://maps.googleapis.com/maps/api/js?' + new URLSearchParams({
    key: CONFIG.googleMapsApiKey, callback: 'onGoogleReady', language: 'ja', region: 'JP', loading: 'async',
  });
  s.async = true;
  s.onerror = stopGoogle;
  document.head.append(s);
}

// ---------- TomTomの渋滞・事故・規制（APIキーがあるときだけ） ----------
const trafficOn = store.get('traffic', { flow: true, incident: true });
const trafficLayers = {};
// キーは公開サイトからしか使えない。手元の確認用画面で問い合わせると、断られた分がTomTomの使用量の画面にエラーとして残るため、問い合わせない
let trafficNote = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)
  ? '手元の確認用画面では、渋滞・事故・規制を読み込みません。公開サイトで確かめてください。' : '';
let trafficStatus = 0;

function showIncident(kinds, p, maybe) {
  const time = (t) => (t && !Number.isNaN(Date.parse(t)) ? mdhm(new Date(t)) : '');
  const from = time(p.start_time);
  const to = time(p.end_time);
  const rows = [
    ['内容', [...new Set(kinds.map((k) => k.text || INCIDENTS[k.id][1]))].join('、')],
    ['期間', from || to ? `${from || '不明'} 〜 ${to || '終了時刻は未定'}` : ''],
    ['遅れ', p.delay >= 60 ? `約${Math.round(p.delay / 60)}分` : ''],
    ['ID', CHECK_CLOSURES ? p.id || '取得できません' : ''],
    ['確度', CHECK_CLOSURES ? p.probability_of_occurrence || '不明' : ''],
  ].filter((x) => x[1]);
  openSheet(maybe ? '通行止めの可能性（推定）' : INCIDENTS[kinds[0].id][1], `${maybe ? '<p class="alert old">車の流れからの推定です。実際には通行できる場合や、すでに解除されている場合があります。</p>' : ''}<dl class="info">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <p class="note">情報が古い可能性があります。通る前にJARTICでも確かめてください。</p>
    <div class="btns"><a class="btn main" href="${esc(jarticUrl())}" target="_blank" rel="noopener">JARTICの規制図で確かめる</a></div>`);
}

function stopTraffic(status) {
  if (trafficNote || ![401, 403, 429].includes(status)) return; // 一時的な失敗は次の更新に任せる
  trafficStatus = status;
  trafficNote = status === 429
    ? '渋滞・事故・規制は、無料で使える回数の上限に達したため表示できません。下のボタンから見られます。'
    : '渋滞・事故・規制を表示できません（APIキーの設定を確認してください）。';
  updateTraffic();
  if (state.mode === 'road') renderSub();
}

function updateTraffic(reload = false) {
  const key = CONFIG.tomtomApiKey;
  for (const id of ['flow', 'incident']) {
    const want = Boolean(key) && !trafficNote && state.mode === 'road' && trafficOn[id] !== false;
    if (trafficLayers[id] && (!want || reload)) {
      map.removeLayer(trafficLayers[id]);
      delete trafficLayers[id];
    }
    if (want && !trafficLayers[id]) {
      trafficLayers[id] = (id === 'flow' ? flowLayer(key, stopTraffic) : new IncidentLayer(key, showIncident, stopTraffic))
        .on('loading load', showTrafficStatus).addTo(map);
    }
  }
  showTrafficStatus();
}

// 渋滞・規制を取った時刻と、取れなかったときの知らせを、下の欄に出す
let trafficTime = 0; // 最後にすべて取れた時刻
let trafficPaused = false;
function showTrafficStatus() {
  const box = $('trafficStatus');
  const list = Object.entries(trafficLayers).map(([id, layer]) => ({ id, ...layer.status() }));
  if (!list.length) {
    if (box) box.hidden = true;
    return;
  }
  const names = (items) => (items.length > 1 ? '渋滞・規制' : items[0].id === 'flow' ? '渋滞' : '事故・規制');
  const failed = list.filter((x) => x.failed);
  const loading = list.some((x) => x.loading);
  if (!failed.length && !loading) trafficTime = Math.min(...list.map((x) => x.time));
  if (!box) return;
  const at = trafficTime ? hm(new Date(trafficTime)) : '';
  const paused = trafficPaused ? '更新を休んでいます。画面に触れると再開します。' : '';
  box.hidden = false;
  box.classList.toggle('bad', failed.length > 0);
  box.classList.toggle('rest', trafficPaused && !failed.length);
  if (failed.length) {
    const part = failed.every((x) => x.all) ? '' : 'の一部';
    box.innerHTML = `<span><b>${names(failed)}${part}を取得できませんでした。</b>${
      failed.some((x) => x.id === 'incident') ? '通行止めがないとは限りません。' : ''}${paused}</span>
      <button class="btn" type="button" data-reload>再読み込み</button>`;
  } else {
    box.innerHTML = `<span>${names(list)}：${at ? `<b>${at}</b> に取得` : '取得しています…'}${
      paused ? `<br><b>${paused}</b>` : at && loading ? '（更新中…）' : ''}</span>`;
  }
}
// 地図を動かすと対象の範囲が変わる（タイルの入れ替えが済んでから調べる）
map.on('moveend', () => setTimeout(showTrafficStatus));

// JARTICの地図を、いま見ている場所で開く（JARTICの地図は拡大率12まで）
const jarticUrl = () => {
  const c = map.getCenter();
  return 'https://www.jartic.or.jp/?' + new URLSearchParams({ lon: c.lng.toFixed(5), lat: c.lat.toFixed(5), z: 12 });
};

const googleTrafficUrl = () => {
  const c = map.getCenter();
  return 'https://www.google.com/maps/@?' + new URLSearchParams({
    api: 1, map_action: 'map', center: `${c.lat.toFixed(5)},${c.lng.toFixed(5)}`, zoom: Math.round(map.getZoom()), layer: 'traffic',
  });
};

// Yahoo!の災害マップ（災害投稿情報）を、いま見ている範囲で開く。
// Yahoo!の地図は、同じ広さを表す拡大率の数字が、このサイトより1小さい
const yahooMapUrl = () => {
  const c = map.getCenter();
  return 'https://weather-report.yahoo.co.jp/map/?' + new URLSearchParams({
    lat: c.lat.toFixed(5), lon: c.lng.toFixed(5), z: Math.round(map.getZoom()) - 1,
    popup: 'on', dosha: 'on', flood: 'on', hazard: 'off', evac: 'on', p_all: 'on', p_report_type: 'flood_disaster',
  });
};

// ---------- 地図の種類 ----------
const legend = (items) => `<div class="legend">${items.map(([c, t]) => `<span style="--c:${c}">${t}</span>`).join('')}</div>`;
const RAIN_LEGEND = [['#A0D2FF', '1mm'], ['#218CFF', '5'], ['#0041FF', '10'], ['#FAF500', '20'], ['#FF9900', '30'], ['#FF2800', '50'], ['#B40068', '80〜']];
const SNOW_LEGEND = [['#A0D2FF', '5cm未満'], ['#218CFF', '5〜'], ['#0041FF', '20〜'], ['#FAF500', '50〜'], ['#FF9900', '100〜']];
const FLOW_LEGEND = [['#2AE57B', '順調'], ['#FFC105', 'やや混雑'], ['#FB2D09', '渋滞'], ['#AD0000', 'ほぼ停止']];
const jmaTile = (kind, f, element) => new EvenZoomLayer(
  `${JMA}jmatile/data/${kind}/${f.basetime}/none/${f.validtime}/surf/${element}/{z}/{x}/{y}.png`,
  { pane: 'weather', opacity: 0.7, errorTileUrl: BLANK, attribution: '気象庁' });
const byTime = (a, b) => a.validtime.localeCompare(b.validtime);

const MODES = {
  road: { label: '道路', base: () => (googleReady ? 'google' : 'pale') },

  rain: {
    label: '雨雲', base: () => (bases.ame ? 'ame' : 'pale'), play: true, legend: () => RAIN_LEGEND, unit: '1時間あたりの雨の強さ',
    variants: [{ id: 'hrpns', label: '雨雲' }],
    async frames() {
      const [now, next] = await Promise.all([1, 2].map((n) => getJson(`${JMA}jmatile/data/nowc/targetTimes_N${n}.json`)));
      const past = now.filter((f) => f.elements.includes('hrpns')).sort(byTime).slice(-13);
      const future = next.filter((f) => f.elements.includes('hrpns')).sort(byTime);
      const list = [...past, ...future].map((f, i) => ({
        ...f, forecast: i >= past.length, label: `${hm(parseJma(f.validtime))} ${i < past.length ? '実況' : '予報'}`,
      }));
      return { list, start: past.length - 1 };
    },
    layer: (f, v) => jmaTile('nowc', f, v),
  },

  snow: {
    label: '積雪', base: () => 'pale', legend: (v) => v === 'snowd' && SNOW_LEGEND, unit: '気象庁の解析値（約5km単位。道路の積雪とは異なる場合があります）',
    variants: [{ id: 'snowd', label: '積雪の深さ' }, { id: 'snowf24h', label: '24時間降雪' }],
    async frames(v) {
      const all = await getJson(`${JMA}jmatile/data/snow/targetTimes.json`);
      const latest = all.map((f) => f.basetime).sort().pop();
      const has = all.filter((f) => f.elements.includes(v)).sort(byTime);
      const past = has.filter((f) => f.basetime === f.validtime).slice(-24);
      const future = has.filter((f) => f.basetime === latest && f.validtime > latest);
      const list = [...past, ...future].map((f, i) => ({
        ...f, forecast: i >= past.length, label: `${mdhm(parseJma(f.validtime))} ${i < past.length ? '解析' : '予報'}`,
      }));
      return { list, start: past.length - 1 };
    },
    layer: (f, v) => jmaTile('snow', f, v),
  },
};
// chiban.js や hazard.js を読めなかったときは、その項目を出さない（ほかの機能は使える）
const hasChiban = typeof ChibanLayer === 'function';
const hasHazard = typeof HazardLayer === 'function' && typeof KISEI !== 'undefined';
if (hasChiban || hasHazard) MODES.hazard = { label: 'ハザードマップ等', base: () => 'pale' };

// 「ハザードマップ等」で重ねるもの。選んだ内容は保存し、次に開いたときも引き継ぐ
const HAZARD_ITEMS = {
  ...(hasHazard && {
    flood: ['洪水・内水', '想定最大規模', '<path d="M2 8c3-3 5-3 8 0s5 3 8 0l4-2M2 14c3-3 5-3 8 0s5 3 8 0l4-2M2 20c3-3 5-3 8 0s5 3 8 0l4-2"/>'],
    dosha: ['土砂災害', '警戒区域', '<path d="M2 20L9 5l4 8M12 20h10M11 13l3 3M16 12h.01M19 16h.01M15 19.5h.01"/>'],
    road: ['道路防災情報', '規制・冠水', '<path d="M8 3L4 21M16 3l4 18M12 4v3M12 11v3M12 18v3"/>'],
  }),
  ...(hasChiban && { chiban: ['地番図', '河内長野市のみ', '<path d="M3 4h18v16H3zM3 11h10M13 4v16M13 14h8"/>'] }),
  ...(hasHazard && { photo: ['航空写真', '濃さを調整', '<path d="M3 6h4l2-2h6l2 2h4v14H3z"/><circle cx="12" cy="13" r="4"/>'] }),
};
const savedHazard = store.get('hazard', {});
// 航空写真を最初から出す前（v のない保存）に、写真なしで保存された端末では、写真だけ新しい初期状態にする
if (!savedHazard.v && !savedHazard.photo) { delete savedHazard.photo; delete savedHazard.clear; }
const hazard = { flood: true, dosha: true, road: true, chiban: true, photo: true, clear: 0, ...savedHazard, v: 2 }; // clear：航空写真の透過率（%）
const hazardLayers = {};

function updateHazard() {
  const on = state.mode === 'hazard';
  const wanted = {};
  const opacity = hasHazard && (hazard.photo ? HAZARD_OPACITY_PHOTO : HAZARD_OPACITY);
  if (on && hasHazard) {
    for (const [id, names] of Object.entries(HAZARD_TILES)) {
      if (hazard[id]) for (const name of names) wanted[name] = () => new HazardLayer(name, opacity, renderHazardSub);
    }
    if (hazard.photo) {
      wanted.photo = () => photoLayer(1 - hazard.clear / 100)
        .on('load', (e) => { e.target.ready = true; syncBase(); }) // 写真がそろうまでは、下の地図を見せておく
        .on('tileerror', (e) => { e.tile.lack = true; syncBase(); }); // 写真のない所では、下の地図を出す
    }
    if (hazard.road) wanted.road = () => douroLayer(openKisei, openKansui);
  }
  for (const id of Object.keys(hazardLayers)) {
    if (wanted[id]) continue;
    map.removeLayer(hazardLayers[id]);
    delete hazardLayers[id];
  }
  for (const [id, make] of Object.entries(wanted)) {
    if (!hazardLayers[id]) hazardLayers[id] = make().addTo(map);
    else if (hazardLayers[id] instanceof HazardLayer) hazardLayers[id].setOpacity(opacity);
  }
  syncBase();
  // この画面では、道路・動画・地点情報・河川の印をいつも全部出す。ほかの画面に戻ると、前の選び方に戻る
  for (const id of Object.keys(TYPES)) {
    if (on || visible[id] !== false) groups[id].addTo(map); else map.removeLayer(groups[id]);
  }
}

const reopen = (href, text) => `<a class="btn main" href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;
const facts = (rows) => `<dl class="info">${rows.filter((x) => x[1]).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
function openKisei(item) {
  openSheet('事前通行規制区間', `${facts([
    ['路線', item.road], ['区間', item.from === item.to ? item.from : `${item.from} 〜 ${item.to}`], ['基準', item.rule], ['観測所', item.at]])}
    <p class="alert old">雨がこの基準に達すると、通行止めになる区間です。いま通行止めという意味ではありません。</p>
    <div class="btns">${reopen(jarticUrl(), 'いまの規制をJARTICで見る')}<a class="btn" href="${DOURO_PAGE}attachment/${item.id}.pdf" target="_blank" rel="noopener">説明票（PDF）</a></div>
    <p class="note">令和元年12月時点の情報です。基準や区間は変わっている場合があります。出典：「道路防災情報Webマップ」（近畿地方整備局）を加工して作成</p>`);
}
function openKansui(item) {
  openSheet('道路の冠水想定箇所', `${facts([['場所', item.name], ['路線', item.road], ['市町村', item.city]])}
    <p class="alert old">まわりより低く、大雨のときに水がたまるおそれがある所です。いま冠水しているという意味ではありません。</p>
    <div class="btns"><a class="btn" href="${DOURO_PAGE}attachment/${item.id}.pdf" target="_blank" rel="noopener">説明票（PDF）</a></div>
    <p class="note">令和元年6月時点の情報です。出典：「道路防災情報Webマップ」（近畿地方整備局）を加工して作成</p>`);
}

// 「重ねるハザードマップ」を、いま見ている場所で開く
const hazardUrl = () => {
  const c = map.getCenter();
  const layers = ['dosha_keikai_jisuberi', 'dosha_keikai_dosekiryu', 'dosha_keikai_kyukeisha', 'tameike_raster', 'naisui_raster', 'flood_list_l2', 'jizenkisei_00_multi', 'kansui_multi'];
  return 'https://disaportal.gsi.go.jp/maps/index.html?' + new URLSearchParams({
    ll: `${c.lat.toFixed(6)},${c.lng.toFixed(6)}`, z: Math.min(17, Math.round(map.getZoom())), base: 'pale',
    ls: layers.map((x) => `${x},0.8`).join('|'), disp: '1'.repeat(layers.length),
  });
};
function openHazardLegend() {
  const box = (c) => `<i style="background:${c}"></i>`;
  openSheet('色の意味', `<h3>洪水・内水（想定される水の深さ）</h3>
    <ul class="colors">${DEPTH_LEGEND.map(([c, t]) => `<li>${box(c)}${t}</li>`).join('')}</ul>
    <p class="note">想定しうる最大の大雨のときの深さです。内水は、下水道や水路からあふれる水のことです。内水のデータは、このあたりでは堺市などの分だけです。河内長野市と和泉市の分はほとんど載っていないので、色がなくても安全とは限りません。</p>
    <h3>土砂災害</h3>
    <table class="colors"><tr><th></th><th>警戒区域</th><th>特別警戒区域</th></tr>
      ${DOSHA_LEGEND.map(([t, a, b]) => `<tr><th>${t}</th><td>${box(a)}</td><td>${box(b)}</td></tr>`).join('')}</table>
    <h3>道路防災情報</h3>
    <ul class="colors wide"><li><i class="line"></i>事前通行規制区間（大雨で通行止めになる区間）</li><li><i class="mark">${KANSUI_ICON}</i>冠水想定箇所（大雨で水がたまるおそれのある所）</li></ul>
    <p class="note">線や三角をタップすると、くわしい内容が出ます。このサイトの道路防災情報は、河内長野市・和泉市とその周辺の分だけです。</p>
    <div class="btns">${reopen(hazardUrl(), '重ねるハザードマップを開く')}</div>
    <p class="note">地図を重ねると少し色が変わって見えます。最新で正確な内容は、各市のハザードマップで確かめてください。不動産取引の重要事項説明には使えません。</p>`);
}

// 「表示項目選択」の中身。「ハザードマップ等」では重ねる地図、ほかの画面では地図の印を選ぶ
const menuItem = (attr, on, [name, note, icon], color) =>
  `<button type="button" ${attr} aria-pressed="${on}"${color ? ` style="--c:${color}"` : ''}><svg viewBox="0 0 24 24">${icon}</svg>${name}<small>${note}</small></button>`;
function renderHazardMenu() {
  const isHazard = state.mode === 'hazard';
  const items = isHazard
    ? Object.entries(HAZARD_ITEMS).map(([id, item]) => menuItem(`data-item="${id}"`, Boolean(hazard[id]), item))
    : [...Object.entries(TYPES).map(([id, t]) => menuItem(`data-type="${id}"`, visible[id] !== false, [t.short, t.note, ICONS[id]], t.color)),
      ...(typeof news === 'object' ? [menuItem('data-news', news.on, ['地域ニュース', news.failed ? '取得できません' : '開店・催し等', NEWS_ICON], 'var(--news)')] : [])]; // news.js を読めないときは出さない
  $('hazardMenu').innerHTML = `<div class="items">${items.join('')}</div>
    <div class="btns">${isHazard && hasHazard ? '<button class="btn" type="button" data-legend>色の意味</button>' : ''}<button class="btn" type="button" data-close>閉じる</button></div>`;
}
function showHazardMenu(open) {
  if (open) renderHazardMenu();
  $('hazardMenu').hidden = !open;
  $('filters').querySelector('[data-menu]')?.setAttribute('aria-expanded', open);
}
$('hazardMenu').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const id = t.dataset.item;
  if (id) {
    hazard[id] = !hazard[id];
    t.setAttribute('aria-pressed', hazard[id]);
    store.set('hazard', hazard);
    updateHazard();
    updateChiban();
    renderHazardSub();
  } else if (t.dataset.type) {
    const type = t.dataset.type;
    visible[type] = visible[type] === false;
    t.setAttribute('aria-pressed', visible[type]);
    if (visible[type]) groups[type].addTo(map); else map.removeLayer(groups[type]);
    store.set('visible', visible);
  } else if ('news' in t.dataset) toggleNews();
  else if ('legend' in t.dataset) openHazardLegend();
  else {
    showHazardMenu(false);
    $('filters').querySelector('[data-menu]')?.focus({ preventScroll: true });
  }
});

// 下の欄：読み込みの失敗、地番図の案内、航空写真の透過率
const slimRow = (text, button = '') => `<div class="row slim"><span class="grow">${text}</span>${button}</div>`;
function renderHazardSub() {
  if (state.mode !== 'hazard') return;
  const failed = Object.values(hazardLayers).some((x) => x.failed?.());
  const rows = (failed ? slimRow('<b>ハザード情報の一部を取得できませんでした。</b>色がなくても安全とは限りません。', '<button class="btn" type="button" data-hazard-retry>再読み込み</button>') : '')
    + (chibanLayer ? chibanSub() : '');
  const slider = Boolean(hazardLayers.photo);
  // つまみを動かしている途中で作り直すと、指が外れてしまうので、案内の部分だけを入れ替える
  if (!$('hazardRows') || Boolean($('clear')) !== slider) {
    $('sub').innerHTML = `<div id="hazardRows"></div>${slider ? `<div class="row slim"><label for="clear">航空写真の透過率</label>
      <input type="range" id="clear" min="0" max="100" value="${hazard.clear}" style="--clear: ${hazard.clear / 100}"><output id="clearText" for="clear">${hazard.clear}%</output></div>` : ''}`;
  }
  $('hazardRows').innerHTML = rows;
  if (!rows && !slider) $('sub').innerHTML = '';
}

let chibanLayer = null;
let chibanStatus = '';
function updateChiban() {
  const zoom = state.mode === 'hazard' && hasChiban ? CHIBAN_MAX_ZOOM : 18; // 地番を消しても、この画面では大きく拡大できるままにする
  if (map.getMaxZoom() !== zoom) map.setMaxZoom(zoom);
  const want = state.mode === 'hazard' && hasChiban && hazard.chiban;
  if (want === Boolean(chibanLayer)) return;
  if (want) {
    chibanStatus = '';
    chibanLayer = new ChibanLayer((status) => {
      if (status === chibanStatus) return;
      chibanStatus = status;
      renderHazardSub();
    }).addTo(map);
  } else {
    map.removeLayer(chibanLayer);
    chibanLayer = null;
  }
}
const OPEN_DATA = 'https://www.city.kawachinagano.lg.jp/soshiki/25/3461.html'; // 河内長野市オープンデータ（地番図と、検索の施設の一部の提供元）
const CC_BY = 'https://creativecommons.org/licenses/by/4.0/deed.ja'; // 上のデータのライセンス
// 線と地番が出るまで拡大する。河内長野市の外を見ているときは、いちばん近い市内へ移る
async function zoomChiban(button) {
  const layer = chibanLayer;
  const from = map.getCenter();
  button.disabled = true;
  let to;
  try {
    to = await nearestChiban(from);
  } catch (e) {
    console.error(e);
  }
  if (layer !== chibanLayer) return; // 待つ間に、別の種類へ切り替えられた
  if (button.isConnected) button.disabled = false;
  if (!map.getCenter().equals(from)) return; // 待つ間に、地図を動かした
  if (to) map.setView(to, Math.max(map.getZoom(), CHIBAN_GO_ZOOM));
  else {
    chibanStatus = 'error';
    renderHazardSub();
  }
}
const IZUMI_CHIBAN = 'https://www.city.osaka-izumi.lg.jp/kakukano/soumubu/zeimusitu/gyoumu/sisanzei/1427702120889.html';
function chibanSub() {
  const row = slimRow;
  if (chibanStatus === 'far') return row('拡大すると地番図が出ます（河内長野市のみ）', '<button class="btn" type="button" data-chiban="zoom">拡大する</button>');
  if (chibanStatus === 'line') return row('もう少し拡大すると、地番図の番号が出ます', '<button class="btn" type="button" data-chiban="zoom">拡大する</button>');
  if (chibanStatus === 'loading') return row('地番図を読み込んでいます…');
  if (chibanStatus === 'error') return row('地番図を取得できませんでした。通信状況を確認してください。', '<button class="btn" type="button" data-chiban="retry">再読み込み</button>');
  if (chibanStatus === 'none') return row('地番図があるのは河内長野市だけです', '<button class="btn" type="button" data-chiban="zoom">最寄りの市内へ</button>');
  return row('地番図は2026年1月1日時点の参考図です。土地の境界や権利を示すものではありません。<button class="cite" type="button" data-credits>出典</button>');
}

const state = { mode: 'road', variant: null, frames: [], index: 0, start: 0, layer: null, token: 0, loaded: 0 };

function renderModes() {
  $('modes').innerHTML = Object.entries(MODES)
    .map(([id, m]) => `<button type="button" data-mode="${id}" aria-pressed="${id === state.mode}">${m.label}</button>`).join('');
}

function clearWeather() {
  if (state.layer) map.removeLayer(state.layer);
  state.layer = null;
}

async function selectMode(id, variant, toLatest = false) {
  const mode = MODES[id];
  const token = ++state.token;
  const keepTime = !toLatest && id === state.mode && variant && state.frames[state.index]?.label;
  stopPlay();
  state.mode = id;
  $('bottom').dataset.mode = $('map').dataset.mode = id; // 下の欄の背景と、雨雲のときの地図の色を変える（style.css）
  state.variant = variant || mode.variants?.[0].id || null;
  renderModes();
  setBase(mode.base());
  updateTraffic();
  updateHazard();
  updateChiban();
  renderFilters();
  if (typeof updateNews === 'function') updateNews(); // news.js は、この後で読み込む
  if (!mode.frames) {
    clearWeather();
    renderSub();
    return;
  }
  $('sub').innerHTML = '<p class="note" style="margin:0">最新のデータを読み込んでいます…</p>';
  try {
    const { list, start } = await mode.frames(state.variant);
    if (token !== state.token) return; // 読み込み中に別の種類へ切り替えられた
    if (!list.length) throw new Error('データなし');
    state.frames = list;
    state.start = start;
    state.loaded = Date.now();
    const same = keepTime ? list.findIndex((f) => f.label === keepTime) : -1;
    state.index = same >= 0 ? same : start;
    renderSub();
    showFrame();
  } catch (e) {
    if (token !== state.token) return;
    console.error(e);
    clearWeather();
    $('sub').innerHTML = '<div class="row"><span>データを取得できませんでした。通信状況を確認してください。</span><button class="btn" type="button" data-retry>再読み込み</button></div>';
  }
}

// 前後の時刻へ動かすボタンと、再生・停止のボタンのマーク（再生と見分けられるよう、気象庁のページと同じ形にする）
const STEP_ICONS = {
  prev: '<svg viewBox="0 0 24 24"><path d="M5 5h3v14H5zM19.5 5v14L9 12z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M16 5h3v14h-3zM4.5 5v14L15 12z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>',
};
function renderSub() {
  const mode = MODES[state.mode];
  if (state.mode === 'road') {
    const links = `<a class="btn two" data-jartic href="${esc(jarticUrl())}" target="_blank" rel="noopener">規制図<small>JARTIC</small></a>
      <a class="btn two" data-yahoo href="${esc(yahooMapUrl())}" target="_blank" rel="noopener">災害投稿情報<small>Yahoo!</small></a>`;
    if (CONFIG.tomtomApiKey && !trafficNote) {
      const toggle = (id, text) => `<button type="button" data-overlay="${id}" aria-pressed="${trafficOn[id] !== false}">${text}</button>`;
      $('sub').innerHTML = `<div class="row" id="trafficStatus" role="status" hidden></div>
        <div class="row"><div class="seg">${toggle('flow', '渋滞')}${toggle('incident', '事故・規制')}</div>${links}</div>
        ${trafficOn.flow !== false ? `<div class="row">${legend(FLOW_LEGEND)}</div>` : ''}`;
      showTrafficStatus();
      return;
    }
    const note = trafficNote || googleNote;
    const google = googleReady ? '' : `<a class="btn main" data-traffic href="${esc(googleTrafficUrl())}" target="_blank" rel="noopener">渋滞・事故（Googleマップ）</a>`;
    $('sub').innerHTML = `${note ? `<div class="row note">${esc(note)}</div>` : ''}${google ? `<div class="row">${google}</div>` : ''}<div class="row">${links}</div>`;
    return;
  }
  if (!mode.frames) { renderHazardSub(); return; }
  const colors = mode.legend?.(state.variant);
  const seg = mode.variants.length > 1
    ? `<div class="seg">${mode.variants.map((v) => `<button type="button" data-variant="${esc(v.id)}" aria-pressed="${v.id === state.variant}">${esc(v.label)}</button>`).join('')}</div>` : '';
  $('sub').innerHTML = `
    <div class="row">${seg || `<span class="note">${esc(mode.unit)}</span>`}<span class="when" id="when"></span></div>
    <div class="row"><button class="step" type="button" data-step="-1" aria-label="前の時刻">${STEP_ICONS.prev}</button>
      <input type="range" id="time" min="0" max="${state.frames.length - 1}" value="${state.index}" aria-label="時刻">
      <button class="step" type="button" data-step="1" aria-label="次の時刻">${STEP_ICONS.next}</button>${
        mode.play ? `<button class="step play" type="button" data-play aria-label="再生">${STEP_ICONS.play}</button>` : ''}</div>
    ${colors ? `<div class="row">${legend(colors)}</div>` : ''}
    ${seg ? `<div class="row note">${esc(mode.unit)}</div>` : ''}`;
}

// 時刻を出す。予報のときは、時刻とスライダーを緑色にして、実況（解析）と見分けられるようにする
function showWhen(n) {
  const f = state.frames[n];
  $('when').textContent = f.label;
  $('time').style.setProperty('--pos', n / Math.max(1, state.frames.length - 1));
  $('sub').classList.toggle('yohou', f.forecast);
}

function showFrame() {
  const f = state.frames[state.index];
  showWhen(state.index);
  const old = state.layer;
  const next = MODES[state.mode].layer(f, state.variant);
  state.layer = next;
  // 新しい画像がそろってから古い画像を消し、ちらつきを防ぐ
  const drop = () => { if (old) map.removeLayer(old); };
  next.once('load', drop);
  setTimeout(drop, 2500);
  next.addTo(map);
}

function stepTo(i) {
  const n = Math.max(0, Math.min(state.frames.length - 1, i));
  if (n === state.index) return;
  state.index = n;
  $('time').value = n;
  showFrame();
}

// ---------- 雨雲の再生 ----------
const PLAY_MS = 1000; // 1コマの長さ。気象庁のページ（0.5秒）では速すぎるため、半分の速さにする
const PLAY_END_MS = 2000; // 最後のコマで止めておく長さ（気象庁のページと同じ）
const PLAY_WAIT_MS = 5000; // 次の画像がそろうのを待つ長さの上限
const player = { on: false, timer: 0, next: null };

function showPlayButton() {
  const b = $('sub').querySelector('[data-play]');
  if (!b) return;
  b.innerHTML = player.on ? STEP_ICONS.stop : STEP_ICONS.play;
  b.setAttribute('aria-label', player.on ? '停止' : '再生');
}
function stopPlay() {
  if (!player.on) return;
  player.on = false;
  clearTimeout(player.timer);
  if (player.next) map.removeLayer(player.next);
  player.next = null;
  showPlayButton();
}
function startPlay() {
  player.on = true;
  showPlayButton();
  playNext(0);
}
// 次の画像を見えない状態で先に読んでおき、時間が来て、画像もそろってから入れ替える
async function playNext(wait) {
  const token = state.token;
  const begin = Date.now();
  const i = (state.index + 1) % state.frames.length;
  const alive = () => player.on && token === state.token;
  // 最初に戻るとき、一覧が古くなっていれば取り直す
  if (i === 0 && Date.now() - state.loaded > REFRESH_MS) {
    try {
      const { list, start } = await MODES[state.mode].frames(state.variant);
      if (!alive()) return;
      if (list.length) {
        Object.assign(state, { frames: list, start, loaded: Date.now() });
        $('time').max = list.length - 1;
      }
    } catch (e) {
      console.error(e); // 取れないときは、前の一覧のまま続ける
      if (!alive()) return;
    }
  }
  const layer = player.next = MODES[state.mode].layer(state.frames[i], state.variant);
  const { opacity } = layer.options;
  layer.setOpacity(0).addTo(map);
  const swap = () => {
    if (!alive()) return;
    const spent = Date.now() - begin;
    if (document.hidden || (layer.isLoading() && spent < wait + PLAY_WAIT_MS)) { player.timer = setTimeout(swap, 100); return; }
    layer.setOpacity(opacity);
    if (state.layer) map.removeLayer(state.layer);
    state.layer = layer;
    player.next = null;
    state.index = i;
    $('time').value = i;
    showWhen(i);
    playNext(i === state.frames.length - 1 ? PLAY_END_MS : PLAY_MS);
  };
  player.timer = setTimeout(swap, Math.max(0, wait - (Date.now() - begin)));
}

$('modes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (!b) return;
  selectMode(b.dataset.mode);
  peekWarnings();
});
$('sub').addEventListener('click', (e) => {
  const t = e.target.closest('button, a');
  if (!t) return;
  if (t.dataset.variant) selectMode(state.mode, t.dataset.variant);
  else if (t.dataset.step) { stopPlay(); stepTo(state.index + Number(t.dataset.step)); }
  else if ('play' in t.dataset) { if (player.on) stopPlay(); else startPlay(); }
  else if ('retry' in t.dataset) selectMode(state.mode, state.variant);
  else if ('reload' in t.dataset) reloadTraffic();
  else if (t.dataset.chiban === 'zoom') zoomChiban(t);
  else if (t.dataset.chiban === 'retry') chibanLayer?.retry();
  else if ('credits' in t.dataset) { openInfo(); $('credits').scrollIntoView(); } // 「i」の画面の出典を開く
  else if ('hazardRetry' in t.dataset) {
    for (const layer of Object.values(hazardLayers)) if (layer.failed?.()) layer.redraw();
    renderHazardSub();
  }
  else if (t.dataset.overlay) {
    trafficOn[t.dataset.overlay] = trafficOn[t.dataset.overlay] === false;
    store.set('traffic', trafficOn);
    updateTraffic();
    renderSub();
  } else if ('traffic' in t.dataset) t.href = googleTrafficUrl(); // いま見ている場所で開く
  else if ('jartic' in t.dataset) askOutside(e, t, jarticUrl(), '日本道路交通情報センター（JARTIC）', '道路交通情報');
  else if ('yahoo' in t.dataset) askOutside(e, t, yahooMapUrl(), 'Yahoo!天気・災害', '災害マップ（みんなの投稿）');
});
let timeTimer;
let clearTimer;
$('sub').addEventListener('input', (e) => {
  if (e.target.id === 'clear') {
    hazard.clear = Number(e.target.value);
    $('clearText').textContent = `${hazard.clear}%`;
    e.target.style.setProperty('--clear', hazard.clear / 100);
    hazardLayers.photo?.setOpacity(1 - hazard.clear / 100);
    syncBase();
    clearTimeout(clearTimer);
    clearTimer = setTimeout(() => store.set('hazard', hazard), 300);
  }
  if (e.target.id !== 'time') return;
  stopPlay();
  const n = Number(e.target.value);
  showWhen(n);
  clearTimeout(timeTimer);
  timeTimer = setTimeout(() => stepTo(n), 150);
});

// ---------- 地図の印 ----------
const ICONS = {
  road: '<svg viewBox="0 0 24 24"><path d="M2 8h12v9H2zM14 11l7-3v9l-7-3"/></svg>',
  video: '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z" fill="#fff"/></svg>',
  river: '<svg viewBox="0 0 24 24"><path d="M2 9c3-3 5-3 8 0s5 3 8 0l4-2M2 17c3-3 5-3 8 0s5 3 8 0l4-2"/></svg>',
  spot: '<svg viewBox="0 0 24 24"><path d="M12 11v8"/><path d="M12 5.2v.1" stroke-width="4"/></svg>',
};
const TYPES = {
  road: { label: '道路カメラ', short: '道路', note: 'カメラ', color: 'var(--road)', items: ROAD_CAMS, z: 300 },
  video: { label: '動画配信', short: '動画', note: '配信', color: 'var(--video)', items: VIDEO_CAMS, z: 200 },
  spot: { label: '地点情報', short: '地点情報', note: '気温など', color: 'var(--spot)', items: SPOTS, z: 100 },
  river: { label: '河川カメラ', short: '河川', note: 'カメラ', color: 'var(--river)', items: RIVER_CAMS, z: 0 },
};
const groups = {};
const spotWeather = new Map();
const visible = store.get('visible', { road: true, video: true, spot: true, river: true });

function pinIcon(item) {
  const w = spotWeather.get(item.id);
  const temp = w && w.temp != null ? `<em class="${w.temp <= 0 ? 'cold' : ''}">${Math.round(w.temp * 10) / 10}℃</em>` : '';
  return L.divIcon({
    className: `pin ${item.type}`, iconSize: [40, 40],
    html: `<b style="--c:${TYPES[item.type].color}">${ICONS[item.type]}</b>${temp}`,
  });
}

for (const [type, t] of Object.entries(TYPES)) {
  groups[type] = L.layerGroup();
  for (const item of t.items) {
    if (item.lat == null) continue; // 設置場所が非公開のものは一覧だけに出す
    item.marker = L.marker([item.lat, item.lng], { icon: pinIcon(item), title: item.name, alt: `${t.label} ${item.name}`, zIndexOffset: t.z })
      .on('click', () => openItem(item)).addTo(groups[type]);
  }
  if (visible[type] !== false) groups[type].addTo(map);
}
// 広域では印を小さい点にする。河川カメラなどが点になった次の縮尺から、道路カメラと動画配信も点にする（style.css）
const updateFar = () => {
  $('map').classList.toggle('far', map.getZoom() < 12);
  $('map').classList.toggle('farther', map.getZoom() < 11);
};
map.on('zoomend', updateFar);
updateFar();

// 3D表示の前に、通信量の注意を出す。この日数のうちに3D表示を見た人には出さない（見た日時は 3d/3d.js が端末に残す）
const SKIP_3D_DAYS = 7;
function ask3d(go) {
  const ago = Date.now() - store.get('seen3d', 0);
  if (ago >= 0 && ago < SKIP_3D_DAYS * 24 * 60 * 60 * 1000) { go(); return; }
  const box = document.createElement('dialog');
  if (!box.showModal) { go(); return; } // 古いブラウザでは、案内を出さずに開く
  box.className = 'kakunin';
  box.setAttribute('aria-label', '3D表示の注意事項');
  // URLは、押して開くと通信量がかかるので、リンクにせず文字だけにする
  box.innerHTML = `<p>3Dマップは、国土交通省「PLATEAU」の建物データについて可能な限り通信量が少なくなるよう、外形と高さだけを取り出したものに加工しています。</p>
    <p>それでも通常の2D表示よりも多くの通信量が生じますが、3D表示画面を開いてもよろしいでしょうか？</p>
    <p class="ref">【参考】河内長野駅前の3D画面を、10分間動かしながら表示した場合の通信量の目安：<b>約0.05GB</b><br>不安な場合は、自宅など通信制限のない場所で開いてください。<br>なお、下記URLをコピー（長押し）してメール等で送付することにより、パソコン等でも閲覧することが可能です。<span class="url">https://hamaei0520-a11y.github.io/road-camera-map/3d/</span></p>
    <div class="btns"><button type="button" class="btn main" value="ok">OK</button><button type="button" class="btn" value="">やめておく</button></div>`;
  box.addEventListener('click', ({ target }) => {
    if (target.tagName !== 'BUTTON') return;
    box.close();
    box.remove();
    if (target.value) go();
  });
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
  box.scrollTop = 0; // 小さい画面でも、文章の始めから見せる
}

// 外部サイトへ移る前の確認。OKで別のタブに開く。地図は動かさないので、どちらを押しても元の画面のまま
function askOutside(e, link, url, site, page) {
  link.href = url; // いま見ている場所で開く
  const box = document.createElement('dialog');
  if (!box.showModal) return; // 古いブラウザでは、確認を出さずにそのまま開く
  e.preventDefault();
  box.className = 'kakunin';
  box.setAttribute('aria-labelledby', 'askTitle');
  box.innerHTML = `<h2 id="askTitle">外部サイトに移動します</h2>
    <p class="ref"><strong>${esc(site)}</strong><br>${esc(page)}</p>
    <p>別の画面（タブ）で開きます。<br>よろしいですか？</p>
    <div class="btns"><a class="btn main" href="${esc(url)}" target="_blank" rel="noopener" data-ok>OK</a><button type="button" class="btn" data-no>キャンセル</button></div>`;
  box.addEventListener('click', ({ target }) => {
    if (target.closest('[data-no], [data-ok]')) setTimeout(() => box.close()); // リンクが開いてから閉じる
  });
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
}

// 地図が広く見えるよう、上のボタンは「表示項目選択」の1つにまとめる
function renderFilters() {
  const kind = state.mode === 'hazard' ? 'hazard' : 'pins';
  if ($('filters').dataset.kind === kind) return; // 同じ中身のままなら、開いているメニューを閉じない
  $('filters').dataset.kind = kind;
  $('filters').innerHTML = `<button type="button" data-menu aria-expanded="false" aria-controls="hazardMenu">表示項目選択</button>${kind === 'hazard' ? '<a class="mizu" href="3d/" data-3d>3D表示へ</a>' : ''}`;
  showHazardMenu(false);
}
$('filters').addEventListener('click', (e) => {
  if (e.target.closest('[data-menu]')) { showHazardMenu($('hazardMenu').hidden); return; }
  const to3d = e.target.closest('[data-3d]');
  if (to3d) { // 見ている場所を渡す。「#」の後ろは、サーバーには送られない
    e.preventDefault();
    const { lat, lng } = map.getCenter();
    const at = `#lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&z=${map.getZoom()}`;
    ask3d(() => {
      history.replaceState(null, '', at); // ブラウザの「戻る」でも、同じ場所に戻れるようにする
      location.href = `3d/${at}`;
    });
  }
});

// ---------- 詳細画面 ----------
let sheetTimer;
let lastFocus;
let onSheetEnd; // いまの詳細画面が終わるときの後片付け（引数は、閉じたとき true、別の画面に替わるとき false）
function endSheet(closed) {
  clearInterval(sheetTimer);
  const end = onSheetEnd;
  onSheetEnd = null;
  end?.(closed);
}
function openSheet(title, html) {
  endSheet(false);
  if ($('sheet').hidden) lastFocus = document.activeElement;
  $('sheetTitle').textContent = title;
  $('sheetBody').innerHTML = html;
  $('sheet').hidden = $('shade').hidden = false;
  $('sheetBody').scrollTop = 0; // 画面を出した後でないと、前に見ていた位置が残る
  $('sheetClose').focus({ preventScroll: true });
}
function closeSheet() {
  endSheet(true);
  $('sheet').hidden = $('shade').hidden = true;
  $('sheetBody').innerHTML = ''; // 動画の再生も止まる
  lastFocus?.focus?.({ preventScroll: true });
}
$('sheetClose').addEventListener('click', closeSheet);
$('shade').addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });

const RIVER_PAGE = 'https://www.osaka-kasen-portal.net/suibou/public/ja/gis.html';
const pageOf = (c) => c.page || RIVER_PAGE;
const sourceOf = (c) => c.src || '大阪府河川防災情報';

function openItem(item) {
  if (item.type === 'spot') openSpot(item); else openCamera(item);
}

let onVideoError;
window.addEventListener('message', (e) => {
  if (e.origin !== 'https://www.youtube.com' || typeof e.data !== 'string') return;
  try {
    if (JSON.parse(e.data).event === 'onError') onVideoError?.(e.source);
  } catch { /* YouTube以外の形式の通知は無視する */ }
});

// カメラの映像（動画・静止画・外部リンク）を box の中に大きく出す
function showCamera(box, c) {
  clearInterval(sheetTimer);
  const page = `<a class="btn" href="${esc(pageOf(c))}" target="_blank" rel="noopener">配信元を開く</a>`;
  if (c.yt) {
    const fail = (text) => {
      box.innerHTML = `<div class="shot"><p>${text}</p></div>
        <div class="btns"><a class="btn main" href="${esc(c.page)}" target="_blank" rel="noopener">YouTubeで見る</a></div>`;
    };
    // YouTubeは、ファイルを直接開いた画面（http以外）での再生を認めていない（エラー153）
    if (!location.protocol.startsWith('http')) {
      fail('ファイルを直接開いているため、動画を再生できません。<br>サイトのURL（http〜）から開くと、ここで再生されます。');
      return;
    }
    box.innerHTML = `<div class="shot"><iframe src="https://www.youtube.com/embed/${esc(c.yt)}?autoplay=1&mute=1&playsinline=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}"
      title="${esc(c.name)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>
      <div class="btns">${page}</div>`;
    const frame = box.querySelector('iframe');
    frame.addEventListener('load', () => frame.contentWindow.postMessage('{"event":"listening","id":1}', 'https://www.youtube.com'));
    onVideoError = (source) => {
      if (source === frame.contentWindow) fail('いまは動画を再生できません。<br>配信が止まっているか、設定が変わった可能性があります。');
    };
    return;
  }
  box.innerHTML = `<div class="shot"><p>画像を読み込んでいます…</p></div><div class="note"></div>
    <div class="btns"><button class="btn main" type="button">最新の画像にする</button>${page}</div>`;
  const shot = box.querySelector('.shot');
  const time = box.querySelector('.note');
  const load = () => {
    const img = new Image();
    img.alt = `${c.name}の現在の画像`;
    img.onload = () => {
      if (!shot.isConnected) return;
      shot.replaceChildren(img);
      time.textContent = `${hm(new Date())} に取得。撮影時刻は画像内の表示を確認してください（5分ごとに自動更新）`;
    };
    img.onerror = () => {
      if (!shot.isConnected) return;
      shot.innerHTML = '<p>画像を取得できませんでした。<br>配信元が休止しているか、通信が不安定な可能性があります。</p>';
      time.textContent = '';
    };
    img.src = `${c.img}?t=${Date.now()}`;
  };
  load();
  box.querySelector('button').addEventListener('click', load);
  sheetTimer = setInterval(load, REFRESH_MS);
}

function openCamera(c) {
  openSheet(c.name, `<div class="note">${esc(c.place)}　配信：${esc(sourceOf(c))}</div><div id="view"></div>
    ${c.lat == null ? '' : `<h3>近くのカメラ</h3>${listHtml(nearest(c, 4, c.id))}`}`);
  showCamera($('view'), c);
}

function openSpot(s) {
  const terms = s.q.split(' OR ');
  const xq = `(${terms.map((t) => `(${t})`).join(' OR ')}) filter:images`;
  const xUrl = 'https://x.com/search?' + new URLSearchParams({ q: xq, f: 'live' });
  const yUrl = 'https://search.yahoo.co.jp/realtime/search?' + new URLSearchParams({ p: terms[0], ei: 'UTF-8' });
  const w = spotWeather.get(s.id);
  const v = (n, unit) => (n == null ? '−' : `${Math.round(n * 10) / 10}${unit}`);
  const snow = snowAt(s);
  const facts = `<div class="facts"><div>いまの気温<strong>${v(w?.temp, '℃')}</strong></div>
      <div>12時間以内の最低<strong>${v(w?.min, '℃')}</strong></div><div>積雪<strong>${esc(snow || '−')}</strong></div></div>
    ${w?.min != null && w.min <= 0 ? '<div class="alert">12時間以内に0℃以下になる見込みです。路面の凍結に注意してください。</div>' : ''}
    <p class="note">${w ? `気温：標高約${Math.round(w.elevation)}m地点の数値予報による推定です（Open-Meteo）。実測ではありません。` : '気温の推定値を取得できていません。'}<br>
      ${snow ? `積雪：${mdhm(snowTime)}の気象庁の解析値です。約5km四方の平均で、道路の積雪とは異なります。` : '積雪の情報を取得できていません。'}</p>`;
  openSheet(`${s.name}（${s.place}）`, `<p class="lead">この地点にカメラはありません。いまの気温や近隣等の情報を表示します。</p>
    <h3>この地点の気温と積雪</h3>${facts}
    <h3>投稿された写真を見る</h3>
    <div class="btns"><a class="btn main" href="${esc(yUrl)}" target="_blank" rel="noopener">Yahoo!リアルタイム検索</a>
      <a class="btn" href="${esc(xUrl)}" target="_blank" rel="noopener">X（写真・新着順）</a></div>
    <p class="note">「${esc(terms.join('」「'))}」を含む新しい投稿を開きます。Xの表示にはログインが必要です。投稿の場所や日時は、必ず本文で確かめてください。</p>
    <h3>近くのカメラ（別の場所の映像です）</h3>${listHtml(nearest(s, 5))}`);
}

// ---------- カメラの一覧 ----------
const CAMERAS = [...ROAD_CAMS, ...VIDEO_CAMS, ...RIVER_CAMS];
const nearest = (from, n, exceptId) => CAMERAS.filter((c) => c.id !== exceptId && c.lat != null)
  .map((c) => ({ c, d: map.distance([from.lat, from.lng], [c.lat, c.lng]) }))
  .sort((a, b) => a.d - b.d).slice(0, n);
const listHtml = (rows) => rows.map(({ c, d }) => {
  const src = c.yt ? `https://i.ytimg.com/vi/${c.yt}/mqdefault_live.jpg` : c.img && `${c.thumb || c.img}?t=${Math.floor(Date.now() / REFRESH_MS)}`;
  return `<button class="item" type="button" data-cam="${esc(c.id)}">
    ${src ? `<img class="th" src="${esc(src)}" alt="" loading="lazy">` : '<span class="th">動画</span>'}
    <span>${esc(c.name)}<small>${TYPES[c.type].label}・${esc(c.place)}${d == null ? '' : `・${(d / 1000).toFixed(1)}km`}</small></span></button>`;
}).join('');
$('sheetBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cam]');
  if (!b) return;
  const cam = CAMERAS.find((c) => c.id === b.dataset.cam);
  if (cam.lat != null) map.setView([cam.lat, cam.lng], Math.max(map.getZoom(), 13));
  openCamera(cam);
});
const LIST_TYPES = ['road', 'video', 'river'];
function openList(type) {
  const rows = [...nearest(map.getCenter(), CAMERAS.length), ...CAMERAS.filter((c) => c.lat == null).map((c) => ({ c }))].filter((x) => x.c.type === type);
  const byRoad = new Map(); // 道路カメラの名前は「路線名 地点名」
  for (const x of rows) {
    const road = type === 'road' ? x.c.name.split(' ')[0] : '';
    byRoad.set(road, [...(byRoad.get(road) || []), x]);
  }
  openSheet('カメラ一覧', `<div class="tabs">${LIST_TYPES.map((t) =>
    `<button type="button" data-list="${t}" aria-pressed="${t === type}">${TYPES[t].short}（${TYPES[t].items.length}）</button>`).join('')}</div>
    <p class="note">地図の中心から近い順です。タップすると大きく表示します。</p>
    ${[...byRoad].map(([road, list]) => `${road ? `<h3>${esc(road)}</h3>` : ''}<div class="grid">${listHtml(list)}</div>`).join('')}`);
}
$('sheetBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-list]');
  if (b) openList(b.dataset.list);
});
$('sheetBody').addEventListener('click', (e) => { if (e.target.closest('[data-open-list]')) openList('road'); }); // 「i」の画面の中のボタン

// ---------- 関連リンク ----------
const LINKS = [
  ['JARTIC 日本道路交通情報センター（大阪）', 'https://www.jartic.or.jp/?lon=135.545&lat=34.415&z=12', '渋滞・通行止め・事故・規制'],
  ['Yahoo!道路交通情報 大阪府', 'https://roadway.yahoo.co.jp/traffic/pref/27/list', '高速道路の事故・渋滞'],
  ['Yahoo!道路交通情報 和歌山県', 'https://roadway.yahoo.co.jp/traffic/pref/30/list', '高速道路の事故・渋滞'],
  ['国土交通省 道路情報提供システム', 'https://www.road-info-prvs.mlit.go.jp/roadinfo/pc/', '国道の規制・通行止め'],
  ['和歌山県 道路規制情報', 'https://wakayamaken.geocloud.jp/mp/7', '国道371号・480号の和歌山県側'],
  ['NEXCO西日本 アイハイウェイ', 'https://ihighway.jp/pcsite/', '阪和道・南阪奈道路など'],
  ['気象庁 警報・注意報（大阪府）', $('warn').href, '画面の上の欄が隠れた後に確かめるとき'],
  ['河内長野市オープンデータ', OPEN_DATA, 'このサイトの地番図、地番、場所の検索の施設に使っているデータ'],
  ['和泉市 地番参考図', IZUMI_CHIBAN, '河内長野市の利用規約と異なる利用条件が設定されており、地番図の地図表示等は当該利用条件に抵触する恐れがあるため実施していません'],
  ['重ねるハザードマップ（国土交通省・国土地理院）', 'https://disaportal.gsi.go.jp/', '洪水・土砂災害など。ため池の浸水想定はこちらで見られます'],
  ['道路防災情報Webマップ（近畿地方整備局）', 'https://www.kkr.mlit.go.jp/road/doro_bosaijoho_webmap/main/index.html', '大雨で通行止めになる区間、冠水想定箇所'],
  ['大阪府 河川防災情報', RIVER_PAGE, '水位・雨量・避難情報'],
  ['大阪府 土砂災害の防災情報', 'https://www.osaka-dosya-portal.net/Map/Index?lang=ja', '土砂災害の危険度'],
  ['和泉市 河川カメラ', 'http://153.142.34.140/BO-SAI/camera/', '暗号化されていない（http）ページです'],
];
function openInfo() {
  openSheet('操作説明・カメラ一覧・出典等', `<section class="howto"><h3>写真を送るには</h3>
    <p>地図の印のない所をタップするか、右上の現在地のボタン（${$('btnLocate').innerHTML.trim()}）を押して、「写真を撮る」か「写真を選ぶ」をタップすると、地図等が追加された写真画像が作成されます。</p>
    <p>その後、LINEやLoGoチャットなどで送信先を指定すると、作成された画像を送付できます。</p>
    <p>なお、撮影した写真が勝手に保存されたり投稿されることはありません。</p></section>
    <div class="btns"><button class="btn" type="button" data-open-list>カメラ一覧を見る</button></div>
    <h3>関連リンク</h3>
    <ul class="links">${LINKS.map(([n, u, d]) =>
    `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}<small>${esc(d)}</small></a></li>`).join('')}</ul>
    <h3>渋滞・規制の時刻</h3>
    <p class="note">「14:05 に取得」は、このサイトが情報を受け取った時刻です。道路の状況を調べた時刻ではありません。開いている間は5分ごとに更新し、30分ほど操作がないと更新を休みます。</p>
    <h3 id="credits">出典</h3>
    <p class="note"><b>河内長野市のオープンデータ</b><br>このサイトは、以下の著作物を改変して利用しています。<br>
      ・「地番図データ(shapeファイル等)20260101時点」、河内長野市：地番図、写真の地番、地番の検索、南花台中央公園の範囲<br>
      ・「観光施設一覧」「公衆トイレ一覧」「公衆無線LANアクセスポイント一覧」「避難場所・避難所一覧」「AED設置箇所一覧」「市立小中学校一覧」「放課後児童会一覧」「赤ちゃんの駅一覧」「公共施設一覧」、河内長野市：場所の検索の施設<br>
      提供元：<a href="${OPEN_DATA}" target="_blank" rel="noopener">河内長野市オープンデータ</a><br>
      ライセンス：<a href="${CC_BY}" target="_blank" rel="noopener">クリエイティブ・コモンズ・ライセンス 表示 4.0 国際</a><br>
      形式の変換、必要な項目の抜き出しなどの加工は、このサイトが行ったもので、河内長野市が作成したものではありません。地番図は参考図のため、土地の境界や権利を示すものではありません。</p>
    <p class="note"><b>そのほか</b><br>地図、航空写真、住所：${GSI}（地図は、地理院タイルの等高線を薄くする、細い道を描き直す、送電線を消すなどの加工をしています。道の見分けには「国土地理院最適化ベクトルタイル」を使っています）／洪水・内水、土砂災害：<a href="https://disaportal.gsi.go.jp/" target="_blank" rel="noopener">「ハザードマップポータルサイト」</a>（土砂災害は「国土数値情報（令和７年度土砂災害警戒区域）」をもとに国土地理院が加工したもの）／道路防災情報：<a href="https://www.kkr.mlit.go.jp/road/doro_bosaijoho_webmap/main/index.html" target="_blank" rel="noopener">「道路防災情報Webマップ」（近畿地方整備局）</a>を加工して作成／写真の住所の「〇番」：街区レベル位置参照情報 国土交通省（加工して表示。目安のため、隣の番になることがあります）／地域ニュースと場所の検索の、住居表示の位置：<a href="https://www.digital.go.jp/policies/base_registry_address" target="_blank" rel="noopener">「アドレス・ベース・レジストリ」（デジタル庁）</a>を加工して作成／地域ニュースと場所の検索の、和泉市の番地の位置：<a href="https://www.city.osaka-izumi.lg.jp/kakukano/soumubu/zeimusitu/gyoumu/sisanzei/1427702120889.html" target="_blank" rel="noopener">和泉市「地番参考図（令和8年1月1日時点）」</a>から番地の位置を読み取って作成。おおよその位置で、権利関係の確認には使えません／河内長野市と和泉市の町名：<a href="https://geoshape.ex.nii.ac.jp/ka/" target="_blank" rel="noopener">『国勢調査町丁・字等別境界データセット』（CODH作成）</a>「令和2年国勢調査町丁・字等別境界データ」（e-Stat）を加工、doi:10.20676/00000450（CC BY 4.0。さらに点を減らし、町名の表記をそろえています。実際の境界と異なることがあります）／写真の目印と、場所の検索の施設：<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>（ODbL）、河内長野市と和泉市のホームページ、街区レベル位置参照情報を加工／場所の検索の施設のうち、病院・薬局・介護・福祉・店舗など（2026年12月に集めて加工）：<a href="https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryou/newpage_43373.html" target="_blank" rel="noopener">厚生労働省「医療情報ネット」</a>、<a href="https://kouseikyoku.mhlw.go.jp/kinki/" target="_blank" rel="noopener">近畿厚生局「保険医療機関・保険薬局の一覧」</a>、<a href="https://www.mhlw.go.jp/stf/kaigo-kouhyou_opendata.html" target="_blank" rel="noopener">厚生労働省「介護サービス情報公表システム」</a>、<a href="https://www.wam.go.jp/" target="_blank" rel="noopener">WAM NET「障害福祉サービス等情報」</a>の各オープンデータ、<a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noopener">Overture Maps Foundation</a>（Meta、Microsoft、Foursquare、AllThePlaces）、各施設と地域ニュースの公開情報。閉店や移転で、実際と異なることがあります／警報、雨雲、積雪：気象庁（地点の積雪は解析積雪深を加工して表示）／渋滞、事故、規制：TomTom／推定気温：Open-Meteo（CC BY 4.0）／道路カメラ：国土交通省 近畿地方整備局／河川カメラ：大阪府河川防災情報／動画：河内長野市、高野町</p>
    <p class="note">渋滞・事故・規制の表示には、<a href="https://www.tomtom.com/en_gb/thirdpartyproductterms/" target="_blank" rel="noopener">TomTomの利用条件（英語）</a>が適用されます。表示を使うと、この条件に同意したものとみなします。</p>
    <p class="note">各機関の公開情報をまとめて表示する非公式のサイトです。機器の故障や通信の遅れで、実際と異なる場合があります。運転中は操作しないでください。</p>`);
}
$('btnInfo').addEventListener('click', openInfo);

// ---------- 現在地 ----------
let me;
$('btnLocate').addEventListener('click', () => {
  if (post.pin) { $('postHere').click(); return; } // 写真の画面を開いているときは、その場所を現在地に変える
  if (!navigator.geolocation) { toast('この端末では現在地を使えません。'); return; }
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    const p = [coords.latitude, coords.longitude];
    if (me) me.setLatLng(p);
    else me = L.marker(p, { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [16, 16] }), interactive: false }).addTo(map);
    if (!$('sheet').hidden) return; // 待つ間に開いた画面を、消さないようにする
    map.setView(p, Math.max(map.getZoom(), LOCATE_ZOOM), { animate: false }); // 写真の画面を閉じると、この見え方に戻る
    openPost(L.latLng(p));
    $('postHere').textContent = `現在地に移動（誤差 約${Math.round(coords.accuracy)}m）`;
  }, (err) => {
    if (!$('sheet').hidden) return;
    toast(err.code === 1 ? '位置情報の利用が許可されていません。ブラウザの設定で許可してください。' : '現在地を取得できませんでした。');
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 });
});

function toast(message) {
  openSheet('お知らせ', `<p>${esc(message)}</p>`);
}

// ---------- 警報・注意報（気象庁） ----------
const WARN = {
  33: ['大雨特別警報', 5], 43: ['大雨危険警報', 4], '03': ['大雨警報', 3], 10: ['大雨注意報', 2],
  39: ['土砂災害特別警報', 5], 49: ['土砂災害危険警報', 4], '09': ['土砂災害警報', 3], 29: ['土砂災害注意報', 2],
  38: ['高潮特別警報', 5], 48: ['高潮危険警報', 4], '08': ['高潮警報', 3], 19: ['高潮注意報', 2],
  35: ['暴風特別警報', 5], '05': ['暴風警報', 3], 15: ['強風注意報', 2],
  32: ['暴風雪特別警報', 5], '02': ['暴風雪警報', 3], 13: ['風雪注意報', 2],
  36: ['大雪特別警報', 5], '06': ['大雪警報', 3], 12: ['大雪注意報', 2],
  37: ['波浪特別警報', 5], '07': ['波浪警報', 3], 16: ['波浪注意報', 2],
  14: ['雷注意報', 2], 17: ['融雪注意報', 2], 20: ['濃霧注意報', 2], 21: ['乾燥注意報', 2], 22: ['なだれ注意報', 2],
  23: ['低温注意報', 2], 24: ['霜注意報', 2], 25: ['着氷注意報', 2], 26: ['着雪注意報', 2],
};
const CITIES = [['2721600', '河内長野市'], ['2721900', '和泉市']];

// 警報の欄は、内容を出してから数秒たつと上へ隠し、地図を広く見せる（ほかのボタンは動かさない）。
// 下の「道路」「雨雲」「積雪」を押したとき、しばらくぶりに画面へ戻ったとき、内容が変わったとき（新しい警報など）は、もう一度出す
const WARN_SHOW_MS = 4000;
let warnText = '';
let warnTimer;
// 長い文でも下のボタンを押し下げないように、欄をボタンの手前まで広げ、それでも入らなければ字を小さくする
function fitWarnings() {
  const el = $('warn');
  const fits = () => el.scrollHeight <= el.clientHeight;
  el.classList.remove('long');
  el.style.fontSize = '';
  if (fits()) return;
  el.classList.add('long');
  for (let size = 13; size >= 9 && !fits(); size -= 1) el.style.fontSize = `${size}px`;
}
window.addEventListener('resize', fitWarnings);
function peekWarnings() {
  if (!warnText) return; // まだ確認中のときは、出したままにする
  document.body.classList.remove('warn-off');
  clearTimeout(warnTimer);
  warnTimer = setTimeout(() => document.body.classList.add('warn-off'), WARN_SHOW_MS);
}
function showWarnings(text, level) {
  if (text === warnText) return;
  warnText = text;
  $('warn').className = level ? `lv${level}` : '';
  $('warn').textContent = text;
  fitWarnings();
  peekWarnings();
}

async function loadWarnings() {
  try {
    const data = await getJson(`${JMA}warning/data/r8/270000.json`);
    let level = 0;
    const texts = CITIES.map(([code]) => {
      const names = [];
      for (const part of data) {
        const area = part.warning?.class20Items?.find((a) => a.areaCode === code);
        for (const k of area?.kinds || []) {
          if (!k.code || k.status === '解除') continue;
          const [name, lv] = WARN[k.code] || [`警報・注意報（コード${k.code}）`, 2];
          names.push([name, lv]);
          level = Math.max(level, lv);
        }
      }
      return names.sort((a, b) => b[1] - a[1]).map((n) => n[0]).join('・') || '発表なし';
    });
    showWarnings(texts[0] === texts[1]
      ? `${CITIES.map((c) => c[1]).join('・')}：${texts[0] === '発表なし' ? '警報・注意報なし' : texts[0]}`
      : CITIES.map((c, i) => `${c[1]}：${texts[i]}`).join('　'), level);
  } catch (e) {
    console.error(e);
    showWarnings('警報・注意報を取得できません（タップで気象庁へ）', 0);
  }
}

// ---------- 峠などの推定気温（Open-Meteo） ----------
async function loadSpotWeather() {
  try {
    const list = await getJson('https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
      latitude: SPOTS.map((s) => s.lat).join(','), longitude: SPOTS.map((s) => s.lng).join(','),
      current: 'temperature_2m', hourly: 'temperature_2m', forecast_hours: 12, timezone: 'Asia/Tokyo',
    }));
    SPOTS.forEach((s, i) => {
      const d = list[i];
      const temps = d.hourly.temperature_2m.filter((t) => t != null);
      spotWeather.set(s.id, {
        temp: d.current.temperature_2m, min: temps.length ? Math.min(...temps) : null,
        elevation: d.elevation,
      });
      s.marker.setIcon(pinIcon(s));
    });
  } catch (e) {
    console.error(e); // 取れないときは気温の表示を省く
  }
}

// ---------- 峠などの積雪（気象庁の解析積雪深。1時間ごとに更新） ----------
// 積雪の地図と同じ画像から、地点の場所の色を読み取って幅に直す
const SNOW_DEPTH = [['#A0D2FF', '5cm未満'], ['#218CFF', '5〜20cm'], ['#0041FF', '20〜50cm'], ['#FAF500', '50〜100cm'], ['#FF9900', '100cm以上']]
  .map(([c, text]) => ({ rgb: [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), text }));
const SNOW_ZOOM = 10;
const SNOW_OLD_MS = 3 * 60 * 60 * 1000; // これより古い値は、いまの積雪として出さない
let spotSnow = new Map();
let snowTime = null;

const snowAt = (s) => (snowTime && Date.now() - snowTime < SNOW_OLD_MS ? spotSnow.get(s.id) : null);

function snowText([r, g, b, a]) {
  if (a === 0) return 'なし';
  // 凡例にない色は null（「なし」とは出さない）
  return SNOW_DEPTH.find(({ rgb }) => Math.max(Math.abs(rgb[0] - r), Math.abs(rgb[1] - g), Math.abs(rgb[2] - b)) <= 8)?.text ?? null;
}

async function loadSpotSnow() {
  try {
    const all = await getJson(`${JMA}jmatile/data/snow/targetTimes.json`);
    const f = all.filter((x) => x.elements.includes('snowd') && x.basetime === x.validtime).sort(byTime).pop();
    if (!f) throw new Error('積雪のデータなし');
    const time = parseJma(f.validtime);
    if (snowTime && +time === +snowTime) return; // 同じ時刻の画像は読み直さない
    const tiles = new Map();
    const found = await Promise.all(SPOTS.map(async (s) => {
      const p = map.project([s.lat, s.lng], SNOW_ZOOM).floor();
      const key = `${SNOW_ZOOM}/${p.x >> 8}/${p.y >> 8}`;
      if (!tiles.has(key)) {
        // 末尾の ?spot は、積雪の地図が残した画像（色を読み取れない）と区別するため
        tiles.set(key, readTile(`${JMA}jmatile/data/snow/${f.basetime}/none/${f.validtime}/surf/snowd/${key}.png?spot`));
      }
      const ctx = await tiles.get(key);
      return [s.id, snowText(ctx.getImageData(p.x & 255, p.y & 255, 1, 1).data)];
    }));
    spotSnow = new Map(found);
    snowTime = time;
  } catch (e) {
    console.error(e); // 取れないときは、前の値を時刻つきで残す（古くなれば「−」になる）
  }
}

async function readTile(url) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return ctx;
}

// ---------- 起動と自動更新 ----------
let lastRefresh = Date.now();
let lastTouch = Date.now();
function reloadTraffic() {
  if (trafficStatus === 429) { // 上限が戻っているかもしれないので、もう一度試す
    trafficNote = '';
    trafficStatus = 0;
  }
  updateTraffic(true);
  if (state.mode === 'road') renderSub();
}
function refresh() {
  lastRefresh = Date.now();
  loadWarnings();
  loadSpotWeather();
  loadSpotSnow();
  trafficPaused = Date.now() - lastTouch >= IDLE_MS;
  if (trafficPaused) showTrafficStatus();
  else reloadTraffic();
  // 時刻を選んで見ている最中や、再生中は、勝手に最新へ戻さない
  if (MODES[state.mode].frames && !player.on && state.index === state.start) selectMode(state.mode, state.variant, true);
}
setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
function touched() {
  lastTouch = Date.now();
  if (!trafficPaused) return;
  trafficPaused = false;
  // すぐ描き直すと、押そうとした印やボタンが消えてしまうので、少し待つ
  setTimeout(reloadTraffic, 500);
}
for (const type of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(type, touched, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (Date.now() - lastRefresh > REFRESH_MS) {
    lastTouch = Date.now(); // 画面に戻ってきたので、操作があったとみなす
    refresh();
    peekWarnings();
  } else touched();
});

// 3D表示から戻ったときは、「ハザードマップ等」で同じ場所を開く
const from3d = new URLSearchParams(location.hash.slice(1));
const [backLat, backLng, backZoom] = ['lat', 'lng', 'z'].map((k) => Number(from3d.get(k)));
const isBack = Boolean(MODES.hazard && backLat && backLng && backZoom);
renderFilters();
selectMode(isBack ? 'hazard' : 'road');
if (isBack) {
  map.setView([backLat, backLng], Math.min(backZoom, map.getMaxZoom()), { animate: false });
  history.replaceState(null, '', location.pathname + location.search); // 次に開いたときは、いつもの画面から始める
}
loadGoogle();
loadWarnings();
loadSpotWeather();
loadSpotSnow();
