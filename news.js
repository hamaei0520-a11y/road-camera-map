'use strict';
// 地域ニュース（開店・閉店・催し・セール）を、地図に印で出す。
// 中身は news.json（news/atsumeru.py が毎日作る）。載せるのは名前・場所・日付などの事実だけで、記事の文章や写真は使わない。
// くわしい内容は、情報元の記事を開いて読んでもらう。

const NEWS_KINDS = { open: '開', close: '閉', event: '催', sale: '売' }; // 印の文字
const newsMark = (x) => (x.kind === 'close' && x.label[0] === '休' ? '休' : x.label === '改装' ? '改' : NEWS_KINDS[x.kind]); // 休業・休止・休館は「休」、改装は「改」
const NEWS_ICON = '<path d="M3 5h14v14H5a2 2 0 0 1-2-2zM17 9h4v8a2 2 0 0 1-4 0M6.5 9h7M6.5 12.5h7M6.5 16h4"/>';
const NEWS_SAME = 30; // この距離までの印は、1つにまとめる（m）
const NEWS_OLD = 3; // 集めてからこの日数を過ぎたら、更新が止まっていることを知らせる
const news = { old: false, on: store.get('news', false) === true, group: null, job: null, failed: false, made: '', nowhere: [] };

const newsDay = (s) => {
  const d = new Date(`${s}T00:00`);
  return `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日（${'日月火水木金土'[d.getDay()]}）`;
};
const newsToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function newsWhen(x) {
  if (x.kind === 'open' || x.kind === 'close') {
    if (x.start && (!x.end || x.start === x.end)) return [`${x.label}の日`, `${newsDay(x.start)}${x.end ? '' : ' から'}`];
    return x.end ? [`${x.label}の期間`, `${x.start ? `${newsDay(x.start)} 〜 ` : ''}${newsDay(x.end)}${x.start ? '' : ' まで'}`] : ['', ''];
  }
  if (x.start && x.end) return ['開催日', x.start === x.end ? newsDay(x.start) : `${newsDay(x.start)} 〜 ${newsDay(x.end)}`];
  if (x.end) return ['開催日', `${newsDay(x.end)} まで`];
  return ['開催日', x.start ? `${newsDay(x.start)} から` : ''];
}

function newsCard(x) {
  const site = x.src.startsWith('号外NET') ? '号外NET' : x.src;
  const rows = [
    newsWhen(x),
    ['場所', x.place && x.place !== x.name ? x.place : ''],
    ['住所', x.address],
    ['営業時間', x.hours],
    ['定休日', x.closed],
    ['情報元', `${x.src}${x.pub ? `（${newsDay(x.pub)}の記事）` : ''}`],
  ];
  return `<a class="news" href="${esc(x.url)}" target="_blank" rel="noopener">
    <h3><i>${esc(x.label)}</i>${esc(x.name)}</h3>${facts(rows)}
    ${x.rough ? '<p class="note">番地の正しい位置が分からないため、地図に印を出していません。</p>' : ''}
    <span class="btn main">${esc(site)}${site === '号外NET' ? 'の記事' : ''}を見る</span></a>`;
}
function openNews(list) {
  openSheet(list.length > 1 ? `地域ニュース（${list.length}件）` : '地域ニュース', `${list.map(newsCard).join('')}
    ${news.nowhere.length ? `<details><summary class="link">地図に印を出せないニュース（${news.nowhere.length}件）</summary>${news.nowhere.map(newsCard).join('')}</details>` : ''}
    ${news.old ? `<p class="alert old">${esc(news.made)}から、情報の更新が止まっています。</p>` : ''}
    <p class="note">${esc(news.made)}に自動で集めた情報です。まちがいや、その後の変更があるかもしれません。出かける前に、情報元のページで確かめてください。</p>`);
}

// 地点情報の「i」と同じ大きさの、ピンクの丸。広域では小さい点になる
const newsIcon = (list) => L.divIcon({
  className: 'pin newspin', iconSize: [40, 40], html: `<b style="--c:var(--news)"><span>${newsMark(list[0])}</span></b>`,
});

async function loadNews() {
  const data = await getJson('news.json');
  const today = newsToday();
  const spots = [];
  news.nowhere = []; // 番地の正しい位置が分からないもの。違う場所に印を出さないように、一覧だけに出す
  for (const x of data.items) {
    if (!NEWS_KINDS[x.kind] || x.until < today || !/^https:\/\//.test(x.url)) continue;
    if (x.rough) { news.nowhere.push(x); continue; }
    const near = spots.find((s) => map.distance(s[0], x) <= NEWS_SAME);
    if (near) near.push(x); else spots.push([x]);
  }
  const order = ['close', 'open', 'sale', 'event']; // 同じ場所に重なるときは、店の情報を先に出す（印の文字も、先頭のものになる）
  for (const list of spots) list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  news.made = newsDay(data.made.slice(0, 10));
  news.old = Date.now() - Date.parse(data.made) > NEWS_OLD * 24 * 60 * 60 * 1000;
  return L.layerGroup(spots.map((list) => {
    const title = list.length > 1 ? `地域ニュース ${list.length}件` : `${list[0].label} ${list[0].name}`;
    return L.marker(list[0], { icon: newsIcon(list), title, alt: title, zIndexOffset: 50 }).on('click', () => openNews(list));
  }));
}

// いまの画面と選び方に合わせて、印を出し入れする（「ハザードマップ等」では出さない）
async function updateNews() {
  const want = () => news.on && state.mode !== 'hazard';
  if (want() && !news.group) {
    news.job ||= loadNews().then((group) => { news.group = group; news.failed = false; }, (e) => { console.error(e); news.failed = true; })
      .finally(() => { news.job = null; });
    await news.job;
    if (news.failed) news.on = false; // もう一度押すと、読み直す
    showNewsState();
  }
  if (!news.group) return;
  if (want()) news.group.addTo(map); else map.removeLayer(news.group);
}

// 「表示項目選択」の中の「地域ニュース」（app.js の renderHazardMenu で出す）
function showNewsState() {
  if (!$('hazardMenu').hidden) renderHazardMenu();
}
function toggleNews() {
  news.on = !news.on;
  news.failed = false;
  store.set('news', news.on);
  $('hazardMenu').querySelector('[data-news]')?.setAttribute('aria-pressed', news.on);
  updateNews();
}
updateNews();
