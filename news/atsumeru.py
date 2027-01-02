"""地域ニュース（開店・閉店・催し・セール）を集めて、地図用の一覧（news.json）を作る。
毎日、GitHubの自動実行（.github/workflows/news.yml）が動かす。手元で動かしてもよい。

載せる期間：開店は開店の日から30日。閉店・休業・催し・セールは、終わる日（閉店の日、休業の最終日など）まで。
　日付は、見出しと記事の本文から読み取る。読み取れないものは、記事の日から短い間だけ載せる

使い方： python -I news/atsumeru.py [--list]
  --list を付けると、集めたものと、載せなかったものの一覧を出す（公開される自動実行の記録に記事の見出しを残さないため、ふだんは件数だけ）
情報源：号外NET（和泉市版、富田林市・河内長野市版）の新着配信と記事ページ、河内長野市・和泉市の催しの一覧。

守ること
- 載せるのは、種類・店や催しの名前・場所・日付・情報元の名前・記事のアドレスだけ。記事の見出し、文章、写真は news.json に入れない
- 場所は、番地か施設の名前まで確かに分かったものだけを載せる。町名までしか分からないものは載せない
- 番地の正しい位置が分からないもの（rough）は、地図に印を出さず、一覧の中だけに出す
- 印の場所が違うとき、分からないときは、news/ichi.json に正しい位置を書く（ほかの方法より先に使う）
- 相手のサイトに負担をかけないよう、同じサイトは1件ずつ、間をあけて読む。一度読んだ記事は控え（news/cache.json。公開しない）を使う
"""
import concurrent.futures, datetime, gzip, html, json, math, pathlib, re, sys, threading, time, unicodedata, urllib.parse, urllib.request
import xml.etree.ElementTree as ET

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / 'news.json'
CACHE = HERE / 'cache.json'
JST = datetime.timezone(datetime.timedelta(hours=9))
NOW = datetime.datetime.now(JST)
TODAY = NOW.date()
PAGES = 4        # 新着配信を何ページ分読むか（1ページ10件）
KEEP_OPEN = 30   # 開店の情報を、開店の日から何日載せるか。終わりの日が分からない催し・休業も、始まりの日からこの日数だけ載せる
KEEP_NODATE = 14 # 日付が読み取れない閉店・休業・催し・セールを、記事の日から何日載せるか
READER = 1       # 記事の本文から日付を読む決まりの番号。読み方（body_days など）を直したら1つ上げる（控えを使わずに読み直す）
LONG = 100       # 市の催しのうち、これより長く続くもの（年間の講座など）は載せない（日）
WAIT = 0.7       # 同じサイトを続けて読むときの間（秒）
CITY = {'河内長野市': '27216', '和泉市': '27219', '富田林市': '27214'}

cache = json.loads(CACHE.read_text('utf-8')) if CACHE.exists() else {}
cache.setdefault('page', {}); cache.setdefault('gsi', {})
log = []
used = set()      # 今回使った控え。使わなかったものは、最後に捨てる
unsure = set()    # 住所検索につながらず、場所を決められなかった記事
in_feed = set()   # いま新着配信に載っている記事

lock = threading.Lock()
def save_cache():
    with lock: CACHE.write_text(json.dumps({k: dict(v) for k, v in cache.items()}, ensure_ascii=False), 'utf-8')

def get(url, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (chiiki-news-map)'})
            with urllib.request.urlopen(req, timeout=15) as r:
                return r.read().decode('utf-8', 'replace')
        except OSError:
            if i == tries - 1: raise
            time.sleep(1 + i)

def text_of(s):
    s = re.sub(r'(?s)<(script|style)\b.*?</\1>', '', s)
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', s))).strip()

norm = lambda s: unicodedata.normalize('NFKC', s or '')
plain = lambda s: re.sub(r'[\s・\-‐－ー,、。「」『』]', '', re.sub(r'[（(].*?[）)]', '', norm(s))).replace('ヶ', 'ケ').replace('が丘', 'ケ丘').upper()

# ---------- 場所を調べる ----------
LANDMARKS = {}
for name, lat, lng in re.findall(r'\["([^"]+)", ([\d.]+), ([\d.]+)', (ROOT / 'meyasu.js').read_text('utf-8')):
    if not name.endswith(('バス停', '交差点', '駅')) and len(name) >= 3:
        LANDMARKS.setdefault(plain(name), (name, float(lat), float(lng)))
# 目印の一覧と、記事での呼び名が違う施設
ALIAS = {'東尾メック寺ケ池公園': '寺ケ池公園', '大阪府立花の文化園': '花の文化園', '河内長野市立ふるさと歴史学習館': 'ふるさと歴史学習館',
         'モアいずみ研修室': '和泉シティプラザ', 'モアいずみ': '和泉シティプラザ', '人権文化センター': 'ゆうゆうプラザ'}

ALIAS = {plain(a): plain(b) for a, b in ALIAS.items()}
PLACES = {**LANDMARKS, **{a: LANDMARKS[b] for a, b in ALIAS.items() if b in LANDMARKS}}

BANCHI = {c: json.loads((ROOT / f'banchi/{c}.json').read_text('utf-8')) for c in ('27216', '27219')}
JUSHO = json.loads(gzip.decompress((HERE / 'jusho.json.gz').read_bytes())) # 住居表示の「○番○号」の位置（.claude/tools/jusho_build.py で作る）
IZUMI = json.loads(gzip.decompress((HERE / 'chiban_izumi.json.gz').read_bytes())) # 和泉市の番地の位置（.claude/tools/izumi_chiban/ で作る。町の名前の「ケ」はそろえてある）
TOWNS = {c: json.loads((ROOT / f'kyokai/{c}.json').read_text('utf-8')) for c in ('27216', '27219')}

def load_lots():
    """河内長野市の地番 → 位置（chiban.js の parseChiban と同じ読み方）"""
    index = json.loads((ROOT / 'chiban/27216.json').read_text('utf-8'))
    buf = (ROOT / 'chiban' / index['file']).read_bytes()
    lots = {}
    for start, _size, y0, x0, *_ in index['cells']:
        p = start
        def num():
            nonlocal p
            n = shift = 0
            while True:
                b = buf[p]; p += 1
                n |= (b & 127) << shift; shift += 7
                if b < 128: return n
        def diff():
            n = num(); return -(n + 1) // 2 if n % 2 else n // 2
        for _ in range(num()):
            town = index['towns'][buf[p]]; p += 1
            no, line = '', False
            if town:
                n = buf[p]; no = buf[p + 1:p + 1 + n].decode('latin-1'); p += 1 + n
                line = num() % 2 == 1
            y, x = y0 + diff(), x0 + diff()
            if line: diff(); diff()
            for _ in range(num()):
                for _ in range(num()): diff(); diff()
            if town: lots.setdefault((town, no), (34 + y / 1e6, 135 + x / 1e6))
    return lots
LOTS = load_lots()

def metres(a, b):
    return math.hypot((a[0] - b[0]) * 110900, (a[1] - b[1]) * 91900)

KAN = '〇一二三四五六七八九'
def split_address(address):
    """「大阪府河内長野市清見台4丁目18-2」→ (市, 町, [4, 18, 2])"""
    s = re.sub(r'\s', '', norm(address))
    s = re.sub(r'[‐－ー−–—](?=\d)', '-', s)
    m = re.match(r'(?:大阪府)?(河内長野市|和泉市|富田林市)([^\d]+)(\d+(?:(?:丁目|番地の?|番|号|-|の)\d*)*)?', s)
    if not m: return None
    return m[1], m[2].replace('ヶ丘', 'ケ丘'), [int(n) for n in re.findall(r'\d+', m[3] or '')]

def fixed(address, name):
    """news/ichi.json に、手で書いた位置があれば返す。住所か名前が同じもの"""
    for key, spot in json.loads((HERE / 'ichi.json').read_text('utf-8'))['位置'].items():
        a = split_address(key)
        if (a and a[2] and a == split_address(address or '')) or (not (a and a[2]) and plain(key) == plain(name or '') != ''):
            return (*spot, '手で書いた位置')
    return None

class NoAnswer(Exception): pass # 住所検索につながらない

def gsi(query):
    used.add(query)
    if query not in cache['gsi']:
        url = 'https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + urllib.parse.quote(query)
        try: found = json.loads(get(url, 8)) # この検索は、接続がよく切れる
        except OSError as e: raise NoAnswer(query) from e
        cache['gsi'][query] = [[norm(x['properties']['title']), *x['geometry']['coordinates'][::-1]] for x in found[:5]]
        time.sleep(0.4)
    return cache['gsi'][query]

def by_address(address):
    """番地まで分かったときだけ (緯度, 経度, 調べ方) を返す"""
    a = split_address(address)
    if not a or not a[2]: return None
    city, town, nums = a
    code = CITY[city]
    same = lambda t: t.replace('ヶ', 'ケ').replace('が丘', 'ケ丘')
    chome = f'{town}{KAN[nums[0]]}丁目' if nums[0] < 10 and len(nums) > 1 else None
    names = [(t, nums[1:]) for t in [chome] if t] + [(town, nums)]
    for t, rest in names:
        for key, spots in JUSHO.get(code, {}).items():
            if same(key) != same(t): continue
            for n in range(len(rest), 1, -1): # 「4-3-82」の後に部屋番号などが続くときは、号までで調べる
                p = spots.get('-'.join(map(str, rest[:n])))
                if p: return (34 + p[0] / 1e5, 135 + p[1] / 1e5, '住居表示')
    for t, rest in names:
        for key, row in BANCHI.get(code, {}).items():
            if same(key) != same(t): continue
            spots = [(34 + row[i + 1] / 1e5, 135 + row[i + 2] / 1e5) for i in range(0, len(row), 3) if row[i] == rest[0]]
            if spots and max(metres(spots[0], s) for s in spots) < 150:
                return (*spots[0], '街区')
    if code == '27216':
        for t, rest in names:
            for n in range(len(rest), 0, -1):
                for (key, no), spot in LOTS.items():
                    if no == '-'.join(map(str, rest[:n])) and same(key) == same(t): return (*spot, '地番')
                if n > 1: # 分筆された土地：同じ親番の土地が近くにまとまっていれば、そのひとつ
                    near = [s for (key, no), s in LOTS.items() if same(key) == same(t) and no.split('-')[0] == str(rest[0])]
                    if near and max(metres(near[0], s) for s in near) < 120: return (*near[0], '地番（親番）')
    if code == '27219':
        for t, rest in names:
            spots = IZUMI.get(same(t).replace('槙', '槇'), {})
            for n in range(len(rest), 0, -1): # 枝番までで見つからなければ、親番の位置を使う
                p = spots.get('-'.join(map(str, rest[:n])))
                if p: return (34 + p[0] / 1e5, 135 + p[1] / 1e5, '和泉市の番地')
    for t, rest in names:
        for title, lat, lng in gsi(f'大阪府{city}{t}{"-".join(map(str, rest))}'):
            tail = same(title).replace('大阪府' + city + same(t), '')
            if tail != same(title) and re.match(rf'{rest[0]}(番|\D|$)', tail):
                # 「○番地」は、近くのいくつかの番地が同じ1点にまとめられているので、おおよその位置として扱う
                return (lat, lng, ('おおよそ ' if re.match(rf'{rest[0]}番地', tail) else '') + '国土地理院 ' + title)
    return None

def is_town(tag):
    t = plain(tag)
    return t in map(plain, CITY) or t.endswith(('町', '台', '野', '丘')) or any(plain(k).startswith(t) for c in BANCHI.values() for k in c)

def by_name(name):
    key = plain(name); key = ALIAS.get(key, key)
    return LANDMARKS.get(key)

def in_title(title):
    """見出しに「○○で」「○○に」のように出てくる施設。「○○横」「○○から」などの道案内は使わない"""
    t = plain(title)
    best = None
    for key, mark in LANDMARKS.items():
        i = t.find(key)
        if i >= 0 and len(key) >= 4 and re.match(r'(で|に(?!近)|の(?!近|横|前|隣|向)|にて|$)', t[i + len(key):]) and (not best or len(key) > len(best[0])): best = (key, mark)
    return best and best[1]

def short(s):
    """営業時間・定休日の欄から、注記を除いた短い事実だけを取り出す。長いものは使わない"""
    s = re.split(r'[※。]', norm(s))[0].strip()
    return s if len(s) <= 40 else ''

# ---------- 日付 ----------
def dates_in(title, published):
    t = norm(title)
    def day(y, m, d):
        try:
            if y: return datetime.date(int(y), int(m), int(d))
            c = [datetime.date(published.year + k, int(m), int(d)) for k in (-1, 0, 1)]
            return min((x for x in c), key=lambda x: abs((x - published).days - 60))
        except ValueError: return None
    found = [(m.start(), m.end(), day(m[1], m[2] or m[4], m[3] or m[5]))
             for m in re.finditer(r'(?:(\d{4})年)?(?:(\d{1,2})月(\d{1,2})日|(?<![\d/])(\d{1,2})/(\d{1,2})(?![\d/]))', t)]
    found = [f for f in found if f[2]]
    if not found: return None, None
    _, end, first = found[0]
    after = re.sub(r'^\s*\([^)]*\)', '', t[end:])
    if len(found) > 1 and re.fullmatch(r'\s*(\([^)]*\))?\s*(~|〜|～|から|・|、|-)\s*', t[end:found[1][0]]): return first, found[1][2]
    m = re.match(r'\s*[~〜～・](\d{1,2})(?![\d/月])', after)
    if m:
        try: return first, first.replace(day=int(m[1]))
        except ValueError: pass
    m = re.match(r'\s*から(\d+)日間', after)
    if m: return first, first + datetime.timedelta(int(m[1]) - 1)
    if re.match(r'\s*まで', after): return None, first
    if re.match(r'\s*(から|に始ま|より)', after): return first, None
    return first, first

def open_day(title, published):
    """見出しにある開店の日。日付のすぐ後ろに「オープン」と書いてあるときだけ使う（同じ見出しの、別の店の日付を拾わないため）"""
    for m in re.finditer(r'(?:\d{4}年)?(?:\d{1,2}月\d{1,2}日|(?<![\d/])\d{1,2}/\d{1,2}(?![\d/]))([^。、]{0,14}?)(?:オープン|開店)', norm(title)):
        if not re.search('も|プレ|リニューアル', m[1]): return dates_in(m[0], published)[0] or dates_in(m[0], published)[1]
    return None

# ---------- 記事の本文の日付 ----------
# 本文は日付を読むためだけに使い、どこにも残さない（控えに残すのは、読み取った日付だけ）
OPEN = 'オープン|OPEN|開店|開業|誕生|開設'
REST = '休業|休止|休館|休診|休園'
NOT = '(?!セール|[をが]発表|のお知らせ)' # 「閉店セール」「閉店を発表」の日付は、閉店の日ではない
END = '閉店|閉館|閉園|営業を?終了|営業終了'
def body_of(page):
    """記事の本文を、文ごとに分けて返す。関連記事の紹介、写真の説明、店舗情報の欄は除く"""
    m = re.search(r'(?s)class="singleBox01"[^>]*>(.*?)(?:<!-- 店舗情報 -->|class="shop-info|<iframe[^>]*google|$)', page)
    if not m: return []
    s = re.sub(r'(?s)<(script|style)\b.*?</\1>|<div class="blog-card">.*?</div>\s*</div>\s*</div>|<p [^>]*wp-caption-text.*?</p>', '', m[1])
    s = norm(html.unescape(re.sub(r'<[^>]+>', '', re.sub(r'</(?:p|h\d|li|div|t[dr])>|<br\s*/?>', '\n', s))))
    return [x.strip() for x in re.split(r'(?<=。)|\n', s) if x.strip()]

def last_day(y, m): return (datetime.date(y, m, 1) + datetime.timedelta(32)).replace(day=1) - datetime.timedelta(1)

def mark_days(s, published):
    """文の中の日付を「◆」に置きかえ、(置きかえた文, 日付の一覧) を返す。「20日から22日まで」の22日のように、月のない日付は前の日付から補う"""
    s = re.sub(r'\((?:[月火水木金土日](?:曜日?)?)?・?(?:祝日?|休)?\)', '', s).replace('〜', '~').replace('～', '~').replace('◆', '')
    days = []
    def one(m):
        era, year, mo, d = m[2], m[1], m[3] or m[5], m[4] or m[6] or m[7]
        try:
            if m[7]: # 日だけ
                if not days: return m[0]
                day = days[-1].replace(day=int(d))
                if day < days[-1]: day = (days[-1].replace(day=1) + datetime.timedelta(32)).replace(day=int(d))
            elif year or era in ('昨年', '今年', '来年'):
                day = datetime.date(int(year) if year else published.year + {'昨年': -1, '今年': 0, '来年': 1}[era], int(mo), int(d))
            else: # 年のない日付は、記事の日に近い年とみる（先の日付が多いので、少し先寄りに）
                day = min((datetime.date(published.year + k, int(mo), int(d)) for k in (-1, 0, 1)), key=lambda x: abs((x - published).days - 60))
        except ValueError: return m[0]
        days.append(day)
        return '◆'
    return re.sub(r'(?:(\d{4})年|(昨年|今年|来年|翌年)の?)?\s*(?:(\d{1,2})月(\d{1,2})日|(?<![\d/])(\d{1,2})/(\d{1,2})(?![\d/]))|(?<![\d月/.,])(\d{1,2})日(?!間|連続|目|前|後|以内|ほど|程)', one, s), days

def rough_days(s, word, published):
    """「10月末で閉店」「1月下旬オープン」のような、おおよその日付。記事の日から大きく離れたもの（別の店の昔の話）は使わない"""
    for m in re.finditer(r'(\d{1,2})月(上旬|中旬|下旬|末)?(?:(?!\d+月)[^。◆]){0,20}?(?:' + word + ')', s):
        if not 1 <= int(m[1]) <= 12: continue
        y = min((published.year + k for k in (-1, 0, 1)), key=lambda y: abs((datetime.date(y, int(m[1]), 15) - published).days - 60))
        day = datetime.date(y, int(m[1]), {'上旬': 10, '中旬': 20}.get(m[2], last_day(y, int(m[1])).day))
        if day >= published - datetime.timedelta(31): yield day

def body_days(kind, label, lines, published):
    """本文から (始まりの日, 終わりの日, おおよその日) を読み取る。読み取れないものは None
    開店：開店の日（店がいくつもあるときは、いちばん遅い日）。閉店：最後の営業日（同じく、いちばん遅い日）。休業：休みの始まりと終わり"""
    marked = [mark_days(s, published) for s in lines]
    def hits(pattern): # パターンに合う部分の中にある日付を、一覧で返す
        for s, days in marked:
            for m in re.finditer(pattern, s):
                i = s[:m.start()].count('◆')
                yield m, days[i:i + m[0].count('◆')]
    rough = lambda word: max((d for s, _ in marked for d in rough_days(s, word, published)), default=None)
    if kind == 'open':
        found, pre = [], []
        for m, days in hits(rf'◆([^。◆]{{0,70}}?)(?:{OPEN})(?!記念|セール|特典|キャンペーン|ラッシュ|時間)'):
            if re.search('まで|閉店|跡地に?あった', m[1]): continue
            (pre if re.search('プレ$', m[1]) or (label == '開店' and m[1].endswith('リニューアル')) else found).append(days[0])
        day = max(found or pre, default=None)
        return day, day, None if day else rough(OPEN)
    if kind == 'close' and label == '閉店':
        ends = [d[0] for _, d in hits(rf'◆[^。◆]{{0,40}}?(?:{END}){NOT}|◆をもって[^。◆]{{0,30}}?終了|◆[^。◆]{{0,12}}?(?:最終営業日|最後の営業)') if not re.search('から|まで', _[0])]
        ends += [d[-1] for _, d in hits(r'(?:最終営業日|営業最終日|閉店日)[^。◆]{0,12}◆')]
        day = max(ends, default=None)
        return day, day, None if day else rough(END)
    if kind == 'close':
        span = [(d[0], d[1]) for _, d in hits(rf'◆(?:から|~|-)◆(?:まで)?[^。◆]{{0,40}}?(?:{REST})|(?:{REST})[^。◆]{{0,15}}◆(?:から|~|-)◆')]
        start = [a for a, _ in span] + [d[0] for _, d in hits(rf'◆(?:から|より)[^。◆]{{0,40}}?(?:{REST})')]
        end = [b for _, b in span] + [d[0] for _, d in hits(rf'◆まで[^。◆]{{0,25}}?(?:{REST})|(?:{REST})[^。◆]{{0,15}}◆まで')]
        last = [d[0] for _, d in hits(rf'◆(?:の営業)?(?:をもって|をもちまして|で|を最後に)[^。◆]{{0,30}}?(?:{REST}){NOT}')]
        if not end: end = [d[0] - datetime.timedelta(1) for _, d in hits(r'◆(?:から|に|より)[^。◆]{0,12}?再開')] # 再開の前の日まで
        if end: return min((a for a in start if a <= max(end)), default=None), max(end), None
        if last: return max(last), max(last), None
        return min(start, default=None), None, None if start else rough(REST)
    # 催し・セール：期間が書いてある文を先に探し、なければ、1日だけの日付を使う。申し込みの期間などは除く
    marked = [(s, d) for s, d in marked if not re.search('応募|申し?込|予約|募集|締切|締め切り|受付|昨年|前回', s)]
    spans = [(m[0], days) for m, days in hits(r'◆(?:(?:から|まで|[~・、と\-]){1,3}◆)+|◆まで') if days[0] <= days[-1]]
    for _, days in sorted(spans, key=lambda x: not re.search('から|まで|~', x[0])): # 「◆から◆まで」を、「◆・◆」より先に使う
        return (days[0] if len(days) > 1 else None), days[-1], None
    for m, days in hits(r'◆[^。◆]*?(?:開催|開かれ|行われ|行い|登場|スタート|始ま|実施|オープン)'):
        return days[0], None if re.match('◆(?:から|より)', m[0]) else days[0], None
    return None, None, None

# ---------- 号外NET ----------
def kind_of(title, tags):
    t = norm(title) + ' ' + ' '.join(tags[1:])
    if tags[0] == '開店/閉店':
        rest = re.search('休業|休止|休館', t)
        if rest: return 'close', rest[0]
        if re.search('改装|リニューアル', t): return 'open', '改装'
        o, c = re.search('オープン|OPEN|開店|誕生', t), re.search('閉店|営業終了', t)
        if c and not (o and o.start() < c.start()): return 'close', '閉店'
        if o: return 'open', '開店'
        return None
    if re.search('セール|売り尽くし|大売り出し|バーゲン', norm(title)): return 'sale', 'セール'
    if tags[0] == 'イベント': return 'event', '催し'
    return None

def goguy(host, label):
    items = []
    for page in range(1, PAGES + 1):
        for it in ET.fromstring(get(f'https://{host}/feed/?paged={page}')).iter('item'):
            title, url = it.findtext('title'), it.findtext('link')
            tags = [c.text or '' for c in it.findall('category')] or ['']
            pub = datetime.datetime.strptime(it.findtext('pubDate'), '%a, %d %b %Y %H:%M:%S %z').astimezone(JST).date()
            in_feed.add(url)
            kind = kind_of(title, tags)
            if not kind: continue
            if 'まとめ' in title or re.search('振り返|ランキング', title): log.append(('まとめ記事', title)); continue
            start, end = dates_in(title, pub)
            if kind[0] == 'open': start = end = open_day(title, pub)
            if kind[0] == 'close': start = end = None # 閉店・休業は、見出しと本文を合わせて読む
            if end and until(dict(kind=kind[0], start=start, end=end, pub=pub)) < TODAY: continue # 終わったものは、記事を開かない
            used.add(url)
            if cache['page'].get(url, {}).get('reader') != READER:
                d = get(url)
                lines = body_of(d)
                head = [norm(title)] if kind[0] == 'close' else []
                if not lines: log.append(('本文が読めない', title))
                days = [x and x.isoformat() for x in body_days(*kind, head + lines, pub)]
                info = {k: text_of(v) for k, v in re.findall(r'(?s)<dt>\s*(\S+?)\s*</dt>\s*<dd>(.*?)</dd>', d)}
                name = re.search(r'(?s)class="shop-info-name"[^>]*>(.*?)</div>', d)
                q = re.search(r'google\.com/maps/embed/v1/place\?[^"]*?q=([^"&]+)', html.unescape(d))
                cache['page'][url] = {'name': text_of(name[1]) if name else '', 'address': info.get('住所', ''),
                                      'q': urllib.parse.unquote_plus(q[1]) if q else '',
                                      'hours': info.get('営業時間', ''), 'closed': info.get('定休日', ''), 'station': info.get('最寄り駅', ''),
                                      'days': days, 'reader': READER}
                save_cache()
                time.sleep(WAIT)
            page_info = cache['page'][url]
            b_start, b_end, about = (x and datetime.date.fromisoformat(x) for x in page_info['days'])
            if not end and (b_end or not start): start, end = b_start or start, b_end
            if until(dict(kind=kind[0], start=start, end=end, about=about, pub=pub)) < TODAY: continue
            quoted = [x for x in re.findall(r'「([^「」]{2,40})」', norm(title))]
            place = page_info['name'] or norm(page_info['q']).split(',')[0]
            if (split_address(place) or [0, 0, 0])[2]: place = ''  # 施設名でなく、番地が入っていた
            address = page_info['address'] or (norm(page_info['q']).split(',')[-1] if page_info['q'] else '')
            if kind[0] in ('event', 'sale'):
                name = next((x for x in quoted if plain(x) != plain(place)), '') or (tags[-1] if len(tags) > 1 else '')
            else: name = place or (quoted[0] if quoted else '')
            # 見出しに「」の名前がない催しは、町名・市名・会場でない札（タグ）を名前にする
            if kind[0] in ('event', 'sale') and (not name or plain(name) == plain(place)):
                name = next((x for x in tags[1:] if plain(x) != plain(place) and not by_name(x) and not is_town(x)), '')
            # 大きな施設の中の店の話を、施設そのものの閉店・開店と読み違えないようにする
            if kind[0] in ('open', 'close'):
                big = in_title(re.sub(r'【.*?】', '', title))
                if big and plain(big[0]) in plain(name):
                    name = big[0] + ('（一部）' if plain(big[0]) + 'の' in plain(title) else 'の中の店舗')
            mark = by_name(place) or next((m for m in map(by_name, quoted) if m), None)
            try: spot = fixed(address, name) or ((mark[1], mark[2], '目印 ' + mark[0]) if mark else by_address(address) if address else None)
            except NoAnswer: unsure.add(url); log.append(('住所検索につながらない（次の回に調べ直す）', title)); continue
            if not spot:
                mark = in_title(re.sub(r'【.*?】', '', title))
                if mark: spot = (mark[1], mark[2], '見出しの目印 ' + mark[0])
            if mark and not place: place = mark[0]
            if not name: log.append(('名前が不明', title)); continue
            if not spot: log.append((f'場所が不明（{address or "住所なし"}）', title)); continue
            items.append(dict(kind=kind[0], label=kind[1], name=norm(name), place=norm(place), address=re.sub(r'^大阪府', '', norm(address)) if split_address(address) else '',
                              lat=spot[0], lng=spot[1], how=spot[2], start=start, end=end, about=about, pub=pub, src=label, url=url, title=title,
                              hours=short(page_info.get('hours')), closed=short(page_info.get('closed'))))
    return items

# ---------- 市の催し ----------
def city_event(name, url, start, end, src):
    """名前か、ページの「場所」欄に、目印の一覧にある施設が出てくるものだけを使う"""
    if re.search('募集|終了しました|実施しました|レポート|中止|説明会|審議会|意見', name): return None
    mark = None
    for part in re.findall(r'[（(「]([^（）()「」]+)[）)」]', norm(name)): mark = mark or by_name(part)
    mark = mark or in_title(name)
    if not mark and '/zinkenbunka/' in (url or ''): mark = by_name('人権文化センター') # 人権文化センターの催しのページは、会場名を省いている
    if not mark and url:
        used.add(url)
        if url not in cache['page']:
            try: t = norm(text_of(get(url)))
            except OSError: return None
            m = re.search(r'(?:開催場所|会場|場所|ところ|と こ ろ)\s*[:：】]?\s*(.{2,60})', t)
            cache['page'][url] = {'where': m[1][:30] if m else ''}
            time.sleep(WAIT)
        where = plain(cache['page'][url].get('where', ''))
        found = [(where.find(k), -len(k), v) for k, v in PLACES.items() if len(k) >= 4 and 0 <= where.find(k) < 14]
        if found: mark = min(found)[2]
    if not mark: log.append(('市の催し：場所が不明', name)); return None
    name = re.sub(r'^(\s*【[^】]*】|\s*[\d月日・]+開催\s+)+', '', norm(name)).strip()
    name = re.sub(r'(を開催します!?|[:/]\s*' + re.escape(norm(mark[0])) + r'|\(' + re.escape(norm(mark[0])) + r'\))$', '', name).strip()
    return dict(kind='event', label='催し', name=name, place=mark[0], address='', lat=mark[1], lng=mark[2], how='目印 ' + mark[0],
                start=start, end=end, pub=None, src=src, url=url, title=name)

def izumi():
    out = []
    for x in json.loads(get('https://www.city.osaka-izumi.lg.jp/calendar.json')):
        days = [(datetime.date.fromisoformat(a), datetime.date.fromisoformat(b)) for a, b in x['date_list']]
        coming = [d for d in days if d[1] >= TODAY]
        if not coming or (coming[0][1] - coming[0][0]).days > LONG: continue
        out.append(city_event(x['page_name'], x['url'], *min(coming), '和泉市ホームページ'))
    return [x for x in out if x]

def kawachinagano():
    out, seen = [], set()
    base = 'https://www.city.kawachinagano.lg.jp'
    nxt = (TODAY.replace(day=1) + datetime.timedelta(32)).replace(day=1)
    for i, first in enumerate((TODAY.replace(day=1), nxt)):
        if i: time.sleep(WAIT)
        page = get(f'{base}/calendar/t/calendar{first:%Y%m}.html')
        for row in re.findall(r'(?s)<tr[^>]*>(.*?)</tr>', page):
            span = re.search(r'(\d+)月(\d+)日～(\d+)月(\d+)日', row)
            one = re.match(r'\s*<t[dh][^>]*>(?:<[^>]+>)*\s*(\d+)日', row)
            for href, name in re.findall(r'(?s)<a href="([^"]+)">(.*?)</a>', row)[:1]:
                if href.endswith('/'): continue # 担当課へのリンク
                name = text_of(name); url = urllib.parse.urljoin(base, href)
                if span:
                    a, b, c, d = map(int, span.groups())
                    end = datetime.date(first.year, c, d)
                    if end < first: end = end.replace(year=end.year + 1)
                    start = datetime.date(end.year if (a, b) <= (c, d) else end.year - 1, a, b)
                elif one: start = end = first.replace(day=int(one[1]))
                else: continue
                if end < TODAY or (end - start).days > LONG or (url, start) in seen: continue
                seen.add((url, start))
                out.append(city_event(name, url, start, end, '河内長野市ホームページ'))
    return [x for x in out if x]

# ---------- まとめる ----------
JOBS = {'号外NET 和泉市': lambda: goguy('izumi.goguynet.jp', '号外NET 和泉市'),
        '号外NET 富田林市・河内長野市': lambda: goguy('tondabayashi-kawachinagano.goguynet.jp', '号外NET 富田林市・河内長野市'),
        '和泉市': izumi, '河内長野市': kawachinagano}
def until(x):
    """いつまで載せるか（この日までは載せ、次の日から載せない）"""
    if x['kind'] == 'open': return (x['start'] or x.get('about') or x['pub']) + datetime.timedelta(KEEP_OPEN)
    if x['end']: return x['end'] # 閉店・休業・催し・セールは、終わる日まで
    if x['start']: return x['start'] + datetime.timedelta(KEEP_OPEN)
    return x.get('about') or x['pub'] + datetime.timedelta(KEEP_NODATE)

def main():
    every, failed = [], []
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for name, job in {n: pool.submit(f) for n, f in JOBS.items()}.items():
            try: every += job.result()
            except Exception as e: failed.append(name); print('読めなかった情報源：', name, repr(e))
    if len(failed) == len(JOBS): sys.exit('どの情報源も読めなかったので、前の一覧をそのまま残します')
    # 読めなかった情報源と、場所を調べられなかった記事は、前の内容を残す。古くなって新着配信から外れた記事も、終わる日までは残す
    old = json.loads(OUT.read_text('utf-8'))['items'] if OUT.exists() else []
    keep = [x for x in old if x['until'] >= TODAY.isoformat() and (x['src'].startswith(tuple(failed)) or x['url'] in unsure or (x['src'].startswith('号外NET') and x['url'] not in in_feed))]
    if not failed: # 使わなくなった控えを捨てる
        for part in cache.values():
            for k in [k for k in part if k not in used]: del part[k]
    save_cache()
    live = []
    for x in every: # 同じ場所の同じ催しは、先に読んだほう（号外NET）だけにする
        twin = lambda o: metres((o['lat'], o['lng']), (x['lat'], x['lng'])) < 300 and o['src'] != x['src'] and (plain(o['name']) in plain(x['name']) or plain(x['name']) in plain(o['name']))
        again = lambda o: o['url'] == x['url'] and o['start'] <= x['start'] <= (o['end'] or o['start']) if o['start'] and x['start'] else False
        if until(x) >= TODAY and not any(twin(o) for o in live + keep) and not any(again(o) for o in live): live.append(x)
    iso = lambda d: d.isoformat() if d else None
    items = [{k: v for k, v in dict(id=x['url'].rstrip('/').split('//')[1], kind=x['kind'], label=x['label'], name=x['name'], place=x['place'], address=x['address'],
              lat=round(x['lat'], 5), lng=round(x['lng'], 5), start=iso(x['start']), end=iso(x['end']), pub=iso(x['pub']), until=iso(until(x)), hours=x.get('hours'), closed=x.get('closed'), rough=x['how'].startswith('おおよそ'), src=x['src'], url=x['url']).items() if v}
             for x in live] + keep
    items.sort(key=lambda x: (x.get('start') or x.get('pub') or '', x['id']))
    if not items: sys.exit('1件も集まらなかったので、前の一覧をそのまま残します')
    OUT.write_text(json.dumps({'made': NOW.isoformat(timespec='minutes'), 'items': items}, ensure_ascii=False, separators=(',', ':')), 'utf-8', newline='\n')
    if '--list' in sys.argv:
        for x in every:
            print('○' if x in live else '重複・期限切れ', x['label'], x['name'][:30], '｜', x['place'][:22], '｜', x['address'][:28], '｜', x['how'], '｜', x['start'], x['end'], '｜', x['src'][:6], '｜', x['title'][:46])
        print('--- 載せないもの'); [print('×', *r) for r in log]
    print(f'載せる {len(items)}件 ／ 読めた {len(every)}件 ／ 場所などが不明 {len(log)}件 ／ 前の内容を残した {len(keep)}件')

if __name__ == '__main__': main()
