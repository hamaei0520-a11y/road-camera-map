// 下の地図（国土地理院）にまだ載っていない公園。淡い緑で塗り、名前を出す。2Dと3Dの両方で使う
// 下の地図に載ったら、その公園の分を消す
// 足すとき：{ name: '名前', sub: '愛称など', areas: [{ label: [名前を出す緯度, 経度], from: 名前を出し始める拡大率, ring: [[緯度, 経度], …] }] }
// 位置の出典：河内長野市オープンデータ「地番図データ（2026年1月1日時点）」（CC BY 4.0）を加工。公園の範囲は、市の位置図と見比べて決めた
const KOUEN = [
  {
    name: '南花台中央公園', sub: 'SAKAS南花台', // 2027年1月オープン
    areas: [
      { // 道路の西側（南花台三丁目2127番2）
        label: [34.42755, 135.55370], from: 15,
        ring: [[34.428296, 135.555014], [34.428259, 135.555036], [34.42817, 135.554986], [34.42799, 135.554891], [34.427672, 135.55474], [34.4273, 135.554589], [34.427011, 135.55449], [34.42698, 135.554427], [34.427315, 135.552797], [34.427349, 135.552774], [34.427568, 135.552847], [34.427996, 135.553009], [34.428277, 135.553132], [34.428509, 135.553243], [34.428829, 135.553413], [34.428843, 135.553456]],
      },
      { // 道路の東側（南花台三丁目2134番6。北東の角の、こども園の土地は含まない）
        label: [34.42745, 135.55534], from: 17,
        ring: [[34.42821, 135.555256], [34.428151, 135.555431], [34.42786, 135.555283], [34.427611, 135.555997], [34.42741, 135.555898], [34.427206, 135.555808], [34.427, 135.555727], [34.426762, 135.555646], [34.426738, 135.555607], [34.426926, 135.554683], [34.426963, 135.554654], [34.427199, 135.554735], [34.427406, 135.554813], [34.427611, 135.554899], [34.427964, 135.555068], [34.428195, 135.555193], [34.428213, 135.555248]],
      },
    ],
  },
];
const KOUEN_FILL = '#8fd694';
const KOUEN_LINE = '#3f9d57';
const KOUEN_TEXT = '#176b34';

// 2Dの地図に出す（3Dは 3d/3d.js で出す）
if (typeof L !== 'undefined' && typeof map !== 'undefined' && map.createPane) {
  map.createPane('kouen').style.cssText = 'z-index: 290; pointer-events: none;'; // 航空写真より上、ハザードの色・雨雲・渋滞より下
  const names = KOUEN.flatMap(({ name, sub, areas }) => areas.map(({ label, from, ring }) => {
    L.polygon(ring, { pane: 'kouen', interactive: false, color: KOUEN_LINE, weight: 1.5, opacity: 0.9, fillColor: KOUEN_FILL, fillOpacity: 0.5 }).addTo(map);
    return { from, mark: L.marker(label, { pane: 'chiban', interactive: false, keyboard: false, icon: L.divIcon({ className: 'kouen', iconSize: [0, 0], html: `<span>${name}<small>${sub}</small></span>` }) }) };
  }));
  const showNames = () => names.forEach(({ from, mark }) => { if (map.getZoom() >= from) mark.addTo(map); else mark.remove(); });
  map.on('zoomend', showNames);
  showNames();
}
