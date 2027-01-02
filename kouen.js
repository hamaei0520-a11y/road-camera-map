// 下の地図（国土地理院）にまだ名前が載っていない施設。学校や市役所の名前と同じように、いちばん拡大したときだけ名前を出す。2Dと3Dの両方で使う
// 下の地図に名前が載ったら、その1行を消す。検索で出る範囲は kensaku/shisetsu.json にある
const KOUEN = [
  ['南花台中央公園', 34.42755, 135.5537], // 2027年1月オープン
];

// 2Dの地図に出す（3Dは 3d/3d.js で出す）
if (typeof L !== 'undefined' && typeof map !== 'undefined' && map.createPane) {
  map.createPane('kouen').style.cssText = 'z-index: 205; pointer-events: none;'; // 下の地図のすぐ上。航空写真を重ねると、地図の文字と同じように隠れる
  const names = L.layerGroup(KOUEN.map(([name, lat, lng]) => L.marker([lat, lng], { pane: 'kouen', interactive: false, keyboard: false, icon: L.divIcon({ className: 'kouen', iconSize: [0, 0], html: `<span>${name}</span>` }) })));
  const maps = { pale: bases.pale, ...(bases.ame && { ame: bases.ame }) }; // 国土地理院の地図（雨雲の画面は別の層）
  const showNames = () => { if (map.getZoom() >= 18 && Object.values(maps).some((m) => map.hasLayer(m))) names.addTo(map); else names.remove(); }; // 18は、下の地図に学校などの名前が出る拡大率
  map.on('zoomend', showNames);
  for (const m of Object.values(maps)) m.on('add remove', showNames);
  showNames();
}
