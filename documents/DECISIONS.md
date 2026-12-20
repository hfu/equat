# DECISIONS

作業中に決めたことと理由。新しいものを上に足す。

## 2026-12-20 段階2

### D8. MapLibre への接続
- `maplibre-gl-equaltiles`(MIT、yuiseki)は **npm に未公開**(404)。コミット `24e2fcc` に固定し、`scripts/fetch-plugin.sh` で
  `.cache/`(git 管理外)に取得する。git 依存にすると `files: ["build"]` のせいで src が入らず、ビルド物も無いため使えなかった。
- 読み取りの差し替え口は `EqualTilesArchive` の `readTile` と `index`。ただし **`Protocol` のコンストラクタと `bundles` の個別設定からは除かれている**。
  そこで `new Protocol({ workers: 0 })` ＋ `protocol.add(new EqualTilesArchive(name, { index, readTile }))` を使う。**プラグインの変更は不要**だったので、
  yuiseki さんへの提案の下書きは作っていない。
- `readTile` は「タイル圧縮を外したバイト列」を期待する(`readRaw` の説明、pmtiles.js の `getZxy` と同じ)ので、`getTile(..., {decompress:true})` を渡す。
- 制約: `workers: 0` はタイル生成をメインスレッドで行う。関数を Worker に渡せないため。Worker 側で reader を作る方式は、プラグインの変更が要る
  (`createWorkerHandler` の `makeBackend` に口はある)。重い束で困ったら下書きを `documents/notes/` に置く。今回の小さな束では問題なし。
- `packages/maplibre` はプラグインを import しない(構造的な型だけ)。`equatArchiveOptions(archive)` と `addEquatBundle(protocol, EqualTilesArchive, name, archive)` の2つだけ。
- maplibre-gl 6 は ESM のみで、worker ファイルを自分の隣から探す。esbuild で束ねると Worker が見つからないので、`docs/vendor/` にそのままコピーして外部 import にした。
- プラグインのソースは demo.js に束ねる(MIT)。`docs/THIRD_PARTY_NOTICES.md` にライセンス全文を入れる(`scripts/build-docs.mjs` が作る)。
- デモのデータ: face 10 は南太平洋(Tahiti 付近、経度 -149.3、緯度 -17.7 に order 12 のタイルがある)。そこを初期表示にした。
- `scripts/serve.mjs`: HTTP Range に対応した静的サーバ(python の http.server は Range 非対応で、pmtiles が失敗する)。

### D9. 段階2の合格確認
- ブラウザ(Claude のブラウザペイン)で左=12ファイル形式、右=.equat を同じ位置に表示し、キャンバスのピクセルを比較(`compare()`)。
  - Mercator z9.5: 1,381,744 画素中、差のある画素 0(地物の画素 359,707)
  - globe z5.5: 差 0(地物 3,497)/ globe z9.5: 差 0(地物 359,796)
- コンソールのエラーなし。
- 限界: 1 つの面(face 10)・1 つの場所・Chromium 系のブラウザ1つだけで確認。

### D10. pack / unpack / verify を一時ファイルの逐次処理に書き直した(hfu の指示 2026-12-20)
- dwg7 は資源の限られた環境を重視する。全タイルをメモリに持つ段階1の実装を置き換えた。
- **確認したこと**(ソースを読んだ): go-pmtiles の `convert.go` は、タイルデータを一時ファイルに書き、重複排除は 128 bit ハッシュの
  メモリ上の map、エントリもメモリ上の配列。tippecanoe の `pmtiles_file.cpp` も、タイルデータは `.tmp`、ハッシュ→オフセットはメモリ上の
  unordered_map、エントリはメモリ上。どちらも**ソートや重複排除の索引までは外部化していない**(元のデータ側で順序が揃っているため)。
  equat は元(面ごとの PMTiles)が TileID 順でないので、外部ソートが要る。
- 設計(実装済み):
  - `extsort.ts`: 固定長レコードの外部ソート(メモリ上のチャンクをソートして run ファイルに書き、k 路マージ)。
  - `tilepack.ts`: 24 バイトのタイル記録(id, src, length, offset)の TileID 順ファイルから、(1) SHA-256 の先頭16バイトと位置をソートして
    重複を見つける、(2) タイルを順に一時ファイルへ書き、重複は最初のものの位置(16バイトの位置表を後から読む)を使う、
    (3) ディレクトリは連続する run をまとめながら逐次作る。エントリが 32,768 件までなら従来どおりメモリ内で作り、超えたらリーフを逐次書き出す
    (リーフの大きさは max(4096, 推定エントリ数/1000)。ルートが収まらなければリーフを2つずつ併合)。
  - pack: 全面のタイルを外部ソート → 順序ファイル → `packTiles`。unpack: 1回の走査で面ごとのソーターに入れ、面ごとに PMTiles 順に並べて書く
    (重複排除は同じ equat 内の位置で判定)。verify: 内容数の数え上げと manifest の比較も外部ソート。
  - reader: 全リーフを歩く `entries()`/`tiles()` はキャッシュを使わない。キャッシュは約 10 万エントリで上限。
- 試験: 一時ファイルが残らないこと(失敗時も)、リーフの逐次生成・併合、重複排除の有無、V8 のヒープを 32 MiB に制限した
  child process で 196,608 タイル(3面、重複多数)の pack・unpack・verify が通ること。
- **測定**(合成束、macOS、`/usr/bin/time -l`、最大 RSS。旧=段階1の実装):

  | タイル数 | 旧 RSS | 新 RSS | 旧 時間 | 新 時間 |
  |---|---|---|---|---|
  | 1,048,576 | 318 MB | 149 MB | 19 s | 28 s |
  | 4,194,304 | 836 MB | 238 MB | 69 s | 114 s |

  - 1タイルあたりの増え方は旧が約 167 B、新が約 29 B。**一定にはなっていない**(原因は未特定。V8 が回収を急がない分も含むと思うが未確認。
    32 MiB ヒープの試験は通っているので、JS オブジェクトが溜まっているわけではない)。
  - 新しいほうが約 1.5 倍遅い(ソートと2回読みのため)。
  - 1M タイルでは出力が旧版とバイト単位で同一。4M ではリーフの大きさの決め方が違うため、ファイルは一致しない(タイルは同じ)。
  - 3,100万タイル級の実測はまだない。

## 2026-12-20 段階1

### D1. 仕様の食い違い: 緯度の種類のキー名は `lat`(`latitude` ではない)
- 依頼プロンプトは `latitude` / `ellipsoid` を想定していたが、現行の EqualTiles SPEC(取得: 2026-12-20)の
  §2・§7 は index.json に **`lat`**(`"authalic"` / `"geodetic"`、無ければ geodetic)と `ellipsoid` を定めている。
  実データ(Hugging Face の index.json)も `"lat": "authalic"` を持つ。
- プロンプトの「SPEC を優先」に従い、キー名は `lat` と `ellipsoid` にした。
- プロンプトは SPEC §2 を「WGS84 の測地緯度」としていたが、現行 SPEC は **正積緯度(authalic)を基準**にしている
  (2026-12-08 以前の束だけが測地緯度)。equat は緯度を計算しないので影響はないが、記録しておく。
- 「書かれていなければ geodetic」は SPEC §7 と同じ。

### D2. メタデータの形
- index.json のキーはそのままメタデータの最上位に置く(未知のキーも保存。例: `levels`)。
- `equaltiles` 節 = `{spec:"0.1", extent, tileY:"up"}`。面ごとの `healpix` 節は持たず、unpack で面ごとに作り直す。
- `faces/tiles/bytes` は参考値としてそのまま保存。unpack の index.json では実際の値で作り直す。
- 面ファイルのメタデータのうち `name/type/description/attribution/version` を引き継ぎ、`vector_layers` は
  面をまたいで id ごとに統合(fields の和、minzoom の最小、maxzoom の最大)。`minzoom/maxzoom` は
  Order の意味になるが、`minOrder/maxOrder` があるので equat には入れない。
- 往復で保証するのはタイルのバイト列だけ(面ファイルのメタデータの細部は保証しない)。

### D3. ヘッダの境界(bounds)
- 範囲の計算には HEALPix の逆変換(面座標 → 経緯度、正積緯度 → 測地緯度)が要る。これは段階3(bake)で
  自前実装する予定なので、段階1の pack は既定で全球 (-180,-90,180,90) を書く。`--bbox` で指定可能。
  中心 Norder は MinOrder、中心位置は bounds の中央。面マスクが「どの面にデータがあるか」を正しく示す。
- 元の face ファイルのヘッダの bbox は並びが不正(minLon 180, maxLon -90 など)だったので、引き継がない。

### D4. 面をまたぐリーフ境界
- 推奨事項(深い Norder でリーフ境界を面の境界に合わせる)は v1 の参照実装ではまだやっていない。
  リーフの大きさは PMTiles 同様に「ルートが 16,240 バイトに収まるまで 4096 から 1.2 倍ずつ」増やす。
  段階4の測定で、効果を確かめてから決める。

### D5. fixture
- 取得元: https://huggingface.co/datasets/KenjiYoshida/equaltiles-osm-mlt の `face10.pmtiles`(3,133,070 バイト、
  8,991 タイル、Norder 4–12)と `index.json`。2026-12-20 に取得。
- `fixtures/osm-mlt-face10/bundle/index.json` は元の index.json から **face10 の項目だけを残した**もの
  (faces を1件、tiles/bytes をそれに合わせて修正)。それ以外のキーは元のまま。
- データは © OpenStreetMap contributors(ODbL)。`fixtures/ATTRIBUTION.md` に書いた。コードと文書の CC0 は fixtures のデータには及ばない。
- `tiles.tsv` は元の face10.pmtiles から equat と独立に作った全タイルの SHA-256 一覧(`manifestOfDir`)。

### D6. 実装メモ
- `pmtiles` の `getZxy` はタイルを**解凍して返す**(4.5.0 で確認)。そのため reader の `getTile` は既定で保存バイト列を返し、
  `{decompress: true}` で解凍後を返す。試験では両方を元ファイルと比べている。
- `bytesToHeader` は先頭の7バイトを検査せず `specVersion` を読むだけで、equat の先頭127バイトをそのまま読める
  (試験 `core.test.ts` で固定。pmtiles を更新したときにここで気づける)。
- `deserializeDirectory` は pmtiles が公開していないので PMTiles 付録 A.2 から自分で書いた(`readVarint`/`findTile` は pmtiles を使用)。
- (段階1の時点では pack がタイル一覧をメモリに持っていた。D10 で書き直した。)
- 同じ内容のタイルは SHA-256 で判定して1つだけ保存(面をまたぐ重複も含む)。連続する TileID で同じ内容なら run にまとめる。
- 元の PMTiles 側のヒルベルト順から equat の Z 順へ並べ替えるため、エントリ数は 5,777 → 5,809 と少し増えた(同じタイル数 8,991、内容数 5,544)。段階4で比較する。
- npm の名前空間 `@equat/*` は未確認・未公開。全パッケージ `"private": true`。

### D7. 保留(段階1では扱わない)
- `packages/maplibre/`、bake、docs/ のデモは段階1の合格まで着手しない(依頼どおり)。
- MIME タイプ、MOC のキー名、Ortho Earth の扱いは未決のまま(依頼 8 章)。
