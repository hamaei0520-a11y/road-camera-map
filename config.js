// サイトの設定
window.CONFIG = {
  // TomTomのAPIキー。入れると、道路の地図に渋滞・事故・規制が重なる（無料・カード登録なし）。
  // 取得方法は「使い方.md」を参照。
  tomtomApiKey: 'WK66ufAgoKyiGRkXQa89fRMFG6ynCy51',

  // GoogleマップのAPIキー（TomTomの代わりにGoogleの渋滞情報を使いたいときだけ。請求先の登録が必要）
  googleMapsApiKey: '',

  // 最初に表示する位置（河内長野市と和泉市の中間。堺市から紀見峠あたりまで入る）と拡大率
  center: [34.472, 135.500],
  zoom: 11,
};
