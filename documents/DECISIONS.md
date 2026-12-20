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

### D10. 方針: pack / unpack / verify のメモリ(hfu の指示 2026-12-20)
- dwg7 は資源の限られた環境を重視する。全タイルをメモリに持つ現在の pack(段階1)は、数千万タイルの束に向かない。
  段階4で全体束を扱う前に、**一時ファイルを使う逐次処理**に直す(段階2の後)。
- 案: `(id, face, offset, length)` を固定長レコードで一時ファイルに書き、外部ソートで TileID 順にする。重複排除は切り詰めたハッシュの
  ソート済み一時ファイル、ディレクトリとリーフは逐次書き出し、unpack もタイルを逐次書き込みにする。
- hfu の指摘: tippecanoe(felt/tippecanoe)や go-pmtiles が同様にしている。**実装前にソースを読んで確かめ、設計に反映する**(今は記憶と推測のみ。未確認)。
- 目標: 3,100万タイル級でも、メモリ使用量が束の大きさにほぼよらないこと(上限を決めて試験する)。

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
- pack はタイル一覧をメモリに持つ(unpack・verify も)。段階1では小さな束のみが対象。**D10 で外部ソート方式に直す方針を決めた。**
- 同じ内容のタイルは SHA-256 で判定して1つだけ保存(面をまたぐ重複も含む)。連続する TileID で同じ内容なら run にまとめる。
- 元の PMTiles 側のヒルベルト順から equat の Z 順へ並べ替えるため、エントリ数は 5,777 → 5,809 と少し増えた(同じタイル数 8,991、内容数 5,544)。段階4で比較する。
- npm の名前空間 `@equat/*` は未確認・未公開。全パッケージ `"private": true`。

### D7. 保留(段階1では扱わない)
- `packages/maplibre/`、bake、docs/ のデモは段階1の合格まで着手しない(依頼どおり)。
- MIME タイプ、MOC のキー名、Ortho Earth の扱いは未決のまま(依頼 8 章)。
