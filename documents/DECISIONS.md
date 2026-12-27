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
- `fixtures/osm-mlt-tahiti/bundle/index.json` は元の index.json から **face10 の項目だけを残した**もの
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

### D11. 段階3: bake(Web Mercator → .equat)
- **出力は MLT**(hfu の指示 2026-12-20。当初の指示の「MVT 2.1 で符号化」から変更)。`@maplibre/mlt` の `encodeTile`(素直な符号化)で書き、
  tileType = MLT、タイルは gzip で保存、メタデータの `format` は `"mlt"`。外輪は面積が正、穴は負(数式は x 右 / y 上)。
  デコード済みの fixture(OSM MLT)でも外輪は正で一致を見た。MVT のエンコーダは書かない(ソースは MVT/MLT の両方を読める)。
- **bvmapet の `tools/` は読んだだけで、写していない**。`bake.mjs` / `cellassign.mjs` / `mvt-encode.mjs` / `verify.mjs` の著者は
  git 上すべて hfu(`4afb5b9`、`23ec7ae` ほか)で、他人のコードは見つからなかった。ただし `tools/` は `src/hpx-source/healpix.js` を読み込み、
  その先頭に「ortho-earth の GPL 配布物を借りていた過去がある」と書かれているため、**移植は見送り**、書かれている手順(順序・名前・統計の項目)に従って
  `packages/bake/` に書き直した。HEALPix は論文と SPEC から自分で書いた(`healpix.ts`)。bvmapet の `healpix.js` は試験の**参照値**としてだけ使った
  (測地緯度モードで 20,000 点のセル番号が一致。リポジトリには入れていない)。
- **緯度**: 既定は現行 SPEC どおり**直交(authalic)**で `lat` を書く。bvmapet は測地(geodetic)なので、基準値との比較では `--lat geodetic` を使った。
- **取得**: `bake <source>`。source は PMTiles(ファイル/URL)または `{z}/{x}/{y}` の URL。取得は並列 6 本、User-Agent は汎用名(個人情報なし)。
  空応答は覚え、`--cache` でディスクにも残す。祖先が空なら子孫は取りに行かない。ジョブ(order)ごとにソースの extent を実測する(koicha は z13–15 が 8192、z16 が 4096)。
- **接合**: 核での切り取りは Sutherland–Hodgman(整数の丸め)。交点は端点を決まった順に並べて計算するので、隣のタイルが逆向きに見ても同じ点になる。
  ポリゴンは境界上の辺を頂点で割ってから逆向きの辺を打ち消し、残りの辺を歩いてリングに戻す(面積は BigInt で一致を確認)。
  外輪/穴は向き(面積の符号)で決める。**接合に失敗した群は断片のまま出し**、`stitch.failedGroups` に数える(地物を失うより割れ目を残す方を選んだ)。
  線は境界上で端点がちょうど 2 つ重なるときだけ繋ぐ。点は重複を除く。
- **セル割り当て**: 面座標で切る(Clipper、辺は経緯度でセルの 1/4 以下に細分)。面をまたぐ地物は**最初の頂点の面だけ**に載せ、はみ出しは捨てる。
  数は `faceCrossingFeatures` に出す(札幌では 0)。
- **空セルは書かない**(`--write-empty` で書く)。範囲はメタデータの `coverage.bboxes` と `coverage.emptyCellsWritten`、ヘッダの bounds に入れる。
- **検証**: `equat bake-verify`(reader で別経路に読み、全セルの存在・MLT の復号・512 KB 未満・stats の seam 辺と頂点誤差を確認)。
- **札幌駅周辺の基準試験**(bbox `141.28925,43.02363,141.41235,43.11357`、order 11–14、`https://stars.optgeo.org/bvmap-koicha`、`--lat geodetic`):
  | order | 対象セル | 書いたタイル | seam 辺 前 → 後 | 接合失敗群 |
  |---|---:|---:|---|---:|
  | 11 | 20 | 20 | 1,601 → 174 | 0 |
  | 12 | 57 | 57 | 2,510 → 230 | 0 |
  | 13 | 189 | 189 | 22,430 → 1,571 | 1(WA の 2 断片) |
  | 14 | 707 | 707 | 37,053 → 1,800 | 0 |
  - bvmapet の評価(evaluation.md)は order 14 で **37,746 → 1,785**、頂点誤差(標本 67,187 点)は平均 0.026 m・p99 0.071 m。
    こちらは seam 辺 37,053 → 1,800、頂点誤差(標本 67,150 点)は平均 0.0265 m・p99 0.072 m。**水準は同じだが、数は完全には一致しない**
    (seam 辺は前で −693、後で +15)。原因は未特定。ソースが取得時期で違う可能性と、丸めの実装差(交点を端点の順序で決める等)が考えられる。
    「残りは取得範囲の外周と丸め不一致」という点は同じで、内訳は order 14 で範囲外周 974 + 内部 826。
  - 頂点誤差の最大は 3.3 m(0.5 m 超が 39 点)。bvmapet の最大値は未確認。原因は未調査。
  - 最大タイルは order 11 の 324,484 B(上限 524,288 B の 62%)。実行時間は約 57 秒(キャッシュ空・並列 6)。出力 15.9 MB(リポジトリには入れない)。
  - 統計は `documents/notes/sapporo-bake-stats.json`。
- **プラグインでの表示確認**: maplibre-gl-equaltiles の `mercatorTile()` が焼いたファイルから MVT を作り、AdmArea/Anno/BldA/RdCL/RailCL/Cntr/WA を返すことを確認した。
  地図に描いた目視確認は未実施。
- **未了/限界**: ソースタイルとデコード結果を order ごとに全部メモリに持つ(広い範囲の bake は段階4で外部ファイル化を検討)。
  bbox は日付変更線をまたげない。極付近のセル探索は未試験。
### D12. 段階4: 測定と提案の下書き
- 測定は `documents/notes/stage4-measurements.md`、生データは `documents/notes/measurements/`、スクリプトは `scripts/measure-*.mjs`。
  対象は Kenji さんの `equaltiles-osm-mlt`(31,127,447 タイル、約 20 GB)。**ヘッダとディレクトリだけを Range で取得**(合計 約 53 MB、スクラッチ領域に保存、リポジトリには入れない)。
  取ったタイル本体は、面をまたぐ重複の確認用に各面 3 個の 74〜142 B のみ。
- 結果: ディレクトリは 52.76 MB(12 ファイル)→ 51.51 MB(.equat・Z 順)で、タイル本体(20.0 GB)の 0.26%。
  Z 順は Hilbert より +0.6%。この束では run がほとんど効かない(エントリはタイル数の 99% 超)。
  初回表示のリクエストは、触る面が多いほど .equat が少ない(世界 order 4 で 1,504 → 1,482)。1 面だけなら 0〜1 回の差。直列の段数は同じ。待ち時間は未測定。
- 結論として、.equat の利点は大きさや速さではなく**取り回し(1 ファイル、index.json との食い違いがない)**と見るのが正確。提案文もそう書いた。誇張しない。
- 面をまたぐ重複排除、実際の待ち時間、リーフの局所性の細かい比較、他の束(海が多い・order が深い)は未測定。
- 提案文の下書きは `documents/notes/proposal-to-kenji.md`(英語)。**送るのは hfu**。外部には何も出していない。
- 再構築ツールのため `@equat/writer` から `DirBuilder` を公開した(内部用。API として約束はしない)。

### D13. 札幌のデモと、プラグインの緯度の扱い
- `docs/sapporo.html`: 札幌駅周辺の bake 結果(`fixtures/sapporo/sapporo-station.equat`、133 タイル、2.2 MB、order 11–14、MLT)を 1 枚の地図で表示する。
  `npm run docs` で作る。レイヤーは WA・RvrCL・StrctArea・BldA・RailCL・RdCL だけの最小のスタイル(目視で道路・建物・線路・川が正しい位置に出ることを確認)。
- **発見**: 固定したコミット(24e2fcc)の maplibre-gl-equaltiles は `lat` を見ず、**測地緯度として扱う**(ソースに authalic の処理がない)。
  authalic で焼いたファイルをそのプラグインで引くと、約 14 km ずれたセルを引いて**空白になる**(最初のデモがそうなった)。
  そのためデモ用の札幌は `--lat geodetic` で焼き、メタデータにも `lat: "geodetic"` と書いている(嘘は書かない)。
  Kenji さんの fixture(authalic)は、12 ファイル形式と .equat の両方を同じプラグインで描くので画素は一致するが、**地理的には最大 約 14 km ずれて描かれている可能性が高い**(未検証)。
  現行 SPEC は authalic が既定なので、プラグイン側の対応を待つか、プラグインへの変更案を `documents/notes/` に下書きする(直接 issue/PR は出さない)。
- 出典の表記を `fixtures/ATTRIBUTION.md` に追加。元の国土地理院タイルの利用条件は、再配布の前に hfu が確認する。
- **公開先(hfu の方針、2026-12-20)**: `.equat` ファイルは Source Cooperative に置く。hfu が `source-coop login` をし、アップロードはエージェントが行う分担。
  ログインと認証情報にはエージェントは触れない。アップロードの直前に「何を・どこへ」を示して確認を取ってから実行する(外部への操作のため)。
  hfu は `smartmaps/foil4gr1` に上げる方針も述べたが、それが何か(リポジトリか、Source Cooperative のプロダクトか)は**未確認**。確認するまで何も上げない。
  別のセッション(dorayaki)も同時に上げているとのことなので、同じ場所への重ね書きにならないよう、実行前に宛先を確認する。
- **アップロード済み(2026-12-20、hfu の承認後)**: `fixtures/sapporo/sapporo-station.equat`(2,178,967 B、`lat: "geodetic"`)を
  `s3://smartmaps/foil4gr1/equat/sapporo/geodetic-2026-12-20.equat`に置いた(2026-12-25 に削除、D32)。
  宛先は事前に一覧で空を確認。出所明示(国土地理院タイル由来の再配布条件)はメタデータの `attribution` に入っている。キー名は `lat` に統一(dorayaki の `latitude` は別表記)。

## D14 デモに authalic 対応を足す(2026-12-20)
- **方式**: プラグイン(maplibre-gl-equaltiles, commit 24e2fcc)の `.cache/` は変えない。`scripts/build-docs.mjs` の esbuild プラグインが、ビルド時にソースの**写し**へ小さなパッチを当て、
  緯度と z の変換(`vendor/healpix.ts` の `hpxLatToZ` / `hpxZToLat`、`projected.ts` の z→Mercator の 2 か所)を `demo/authalic.ts` に通す。各パッチは「ちょうど 1 回一致」を確かめ、外れたらビルドが失敗する(プラグインを更新した時に気づける)。
  `lat` は `setGridLatitude(archive.latitude)` で与える(欠けていれば geodetic)。ページ内で 1 つだけ(A と G を同じページで混ぜない)。
- **dorayaki 方式との違い**: 境界の関数 `lonLatToXYF` / `xyfToLonLat` を包むだけでは足りなかった。プラグインは z を `sin(測地緯度)` とみなして Mercator へ直接変換する経路(`faceToMercator`、`projectTile` 内の展開済みコード)を持つため、
  そこも直さないと authalic の札幌は 0 地物のままだった(試した結果)。変換は自作の `Healpix`(`packages/bake/src/healpix.ts`)を使う。
- **確認**: authalic の札幌(`--lat authalic`、132 タイル)がブラウザで描かれる(地物 1,035、位置は geodetic 版と同じ範囲)。Tahiti(Kenji さんの fixture、authalic)も `lat` を反映して描き、12 ファイルと .equat の画素は一致(差 0)。`test/authalic.test.ts` を追加。
  プラグインは頂点ごとに `latOf`(反復)を呼ぶので authalic は遅くなりうる(最小のデモを優先して未最適化)。
- **hfu の指示(2026-12-20)**: (1) サイトの見た目は dwg7/dorayaki の `docs/` に合わせる。`demo/site.css` に色と文字だけを写した(コードは写さない)。
  (2) `.equat` は段階的に Source Cooperative から読む。札幌ページは既定で Source Cooperative(CORS と Range は確認済み)から読み、取れなければ `docs/data/` の写しにもどる。
  `docs/data/` の `.equat` は**移行期間の後に削除**する。**2026-12-27 以降に削除**(hfu 指示: 1 週間後)。Tahiti の fixture は移行の対象外にするか、Source Cooperative に上げてからにする(hfu に確認中)。Tahiti の fixture は Source Cooperative にまだ無いので、上げるかどうかを hfu に確認してから切り替える。
- キー名は `lat` で統一(dorayaki の `latitude` とは別。reader は別名を受けない)。
- **fixture の名前(hfu 指示、2026-12-20)**: `.equat` は面を内蔵する形式なので、`face10` を名前に入れると混乱する。`osm-mlt-face10` を `osm-mlt-tahiti` に改名した(ディレクトリも)。
  12 ファイル形式の `bundle/face10.pmtiles` は、面ごとのファイルなので名前のまま。
- **アップロード済み(2026-12-20、hfu の承認後)**: `fixtures/osm-mlt-tahiti/osm-mlt-tahiti.equat`(3,129,350 B、`lat: "authalic"`、出所は OSM ODbL をメタデータの `attribution` に記載)を
  `s3://smartmaps/foil4gr1/equat/tahiti/osm-mlt-tahiti.equat`(https://data.source.coop/smartmaps/foil4gr1/equat/tahiti/osm-mlt-tahiti.equat)に置いた。宛先は事前に空を確認。Tahiti デモの右側(.equat)はここから読む(取れなければ `docs/data/` の写し)。
- **アップロード済み(2026-12-20、hfu の承認後)**: authalic 版の札幌(2,102,481 B、132 タイル、`lat: "authalic"`、bake-verify 合格)を
  `s3://smartmaps/foil4gr1/equat/sapporo/authalic-2026-12-20.equat`(https://data.source.coop/smartmaps/foil4gr1/equat/sapporo/authalic-2026-12-20.equat)に置いた。宛先は事前に存在しないことを確認。
  geodetic 版(`geodetic-2026-12-20.equat`)と範囲・order は同じ。A と G は混ぜない(名前と `lat` の両方で区別)。デモは `?file=<URL>` でこれを開ける(札幌ページは既定では geodetic 版)。**追記**: geodetic 版は 2026-12-25 に削除した(D32)。
- **`docs/data/` の `.equat` を削除(2026-12-20、hfu 指示)**: 予定(2026-12-27 以降)を前倒しした。公開先の 2 ファイルが写しとバイト単位で同じことを確かめてから、
  写しと、写しにもどるフォールバックを外した。Source Cooperative が取れないとき、デモは読み込みエラーを表示する。`fixtures/` の `.equat` は試験で使うので残す。

## D15 EqualTiles SPEC `e20f792` への追従(2026-12-20、hfu 指示)
- **ellipsoid**: キー名・値・既定・式は equat と一致しており、形式の変更は無い。`documents/SPEC.md` に参照コミットを明記した。WGS84 と GRS80 の差は SPEC によれば地上 0.07 mm 以下で、焼き直しの理由にならない。
- **プラグイン**: maplibre-gl-equaltiles を `24e2fcc` → `f78f77f` に更新。`index.json` の `lat` / `ellipsoid` を束ごとに読むので、D14 の自前パッチ(`demo/authalic.ts` と esbuild プラグイン、試験)は削除した。D14 の「ページ内で 1 種類だけ」の制限も無くなった。
  D13 の「Kenji さんの fixture が約 14 km ずれて描かれる可能性」は、この更新で解消する。
- **入力値**: `Healpix` は未知の `lat` / `ellipsoid` を例外にする(以前は打ち間違いが authalic 扱いになり、そのままメタデータに入った)。`bake-verify` は未知の値を FAIL にする(欠けていれば geodetic のまま)。
- **建物(SPEC 第 5 章)**: 以前の bake は建物もセル境界で切っていて、SPEC に合っていなかった。`--whole-layers`(既定 `BldA,building,buildings`)のポリゴンは、縫い合わせの後、外周(と穴)ごとに**面積重心**のセルへ丸ごと入れる。
  座標は 0..extent の外に出る(負の値も MLT を往復することを試験で確認)。面をまたぐ建物も、重心の面の座標で丸ごと持つ(切り落とさない)。
  重心は経緯度の平面で計算する。札幌では頂点誤差の最大が 2.34 m → 0.08 m(p99 は 0.072 → 0.071 m)。
- **表示側**: 切らない建物は隣のタイルに張り出すので、プラグインに `wholeFeatures: true` を与える。プラグインの余白はタイル幅の 6 % なので、それより大きく張り出す建物は、本拠のタイルが視野から遠いと欠けることがある(未測定)。
- **fixture**: `fixtures/sapporo/` を authalic・建物を切らない版に焼き直した。Source Cooperative の札幌 2 ファイル(2026-12-20 に公開)は、建物を切った版のまま。新版を上げるかは hfu の承認待ち。
- **アップロード済み(2026-12-20、hfu 指示)**: 建物を切らない版の札幌(`fixtures/sapporo/sapporo-station.equat`、2,059,766 B、`lat: "authalic"`)を
  `s3://smartmaps/foil4gr1/equat/sapporo/authalic-whole-2026-12-20.equat` に置いた。宛先の名前が空いていることを確認し、上げた後にバイト一致を確かめた。札幌ページの既定をこのファイルに切り替えた。
  以前の 2 ファイル(建物を切った版)は残している。

## D16 dwg7/yotei からのフィードバック(2026-12-23)
yotei で標高(hpxd)を .equat にして公開した経験の 6 点。コードで確かめて、次のようにした。yotei のコードは写していない。
1. **HTTP 読み出しの遅さ(対応)**: pmtiles の `FetchSource` は `cache: "no-store"` を Windows の Chromium にしか付けない。`httpSource` を reader に置き、OS を問わず Chromium に付ける(`open(url)` が使う。`open(source)` で差し替えもできる)。
   実測(この mac、data.source.coop): 同時の Range 30 本は 5.1〜7.3 秒 → 0.65〜1.6 秒(各 3 回)。札幌ページの 7 リクエストは 3.8 秒 → 1.25 秒(各 1 回)。Chromium では再訪時も HTTP キャッシュを使わなくなる。
2. **まとめ読み(SPEC に注記のみ)**: 先読みや束ね読みの API は、最小のデモを優先する方針により後で。yotei の実測(30→16 リクエストなど)は未再現。
3. **pack の bounds(対応)**: `--bbox` が無ければ index.json の `bounds`、次に face ヘッダの和、どちらも使えなければ全球(警告を出す)。値は範囲と大小を検査する(日付変更線をまたぐ値は使わない)。
   Kenji さんの fixture の face ヘッダは並びが不正(D3)なので、全球のままになる。タイルからの自動計算は未了。
4. **`layers` 必須の文言(SPEC を修正)**: 層はベクトルの束だけ。標高・ラスタの束は省く。
5. **hpxd の祖先(SPEC に注記)**: 親からの差分で持つ形式は、復号に祖先が要る。
6. **worker 内で .equat を開く経路(保留)**: `readTile` が関数なので今は `workers: 0` が必須。大きいデータでの影響は測っていない。
- **yotei での確認(2026-12-23、yotei の報告。equat 側では再現していない)**: equat `08b47a1` に更新し、yotei の独自の Source(`demo/source.ts`)を削除して問題なし。
  公開データで新旧を交互に各 5 回測った初回表示の中央値は同等(羊蹄 約 3.1 秒、チキウ 約 2.2 秒、シリパ 約 2.4 秒)。`--bbox` なしの pack でも bounds がデータの範囲になった。
  項目 2 の訂正: 祖先の並行取得は効いていなかった(プラグインがもともと並行に取る)。リクエスト数はまとめ読みがないぶん多いまま(30・27・24 対 19・6・10)だが、時間の差は出なかった。
  まとめ読みの API は当面作らない。

## D17 全国 bake の条件と、PR #14〜#16 の記録(2026-12-24)

mix セッションが bvmap の全国 bake を予定している。レビューと北海道の試行で出た点を、hfu の了承を得て直した。

### #14〜#16 の記録(これまで未記載)
- **分割**: `--split-order P`(order P のセルごと、#14)、`--chunk-tiles N [--chunk-bytes MiB]`(ソースタイル数とバイト数の予算、#15)。
  単一の bbox はセルをブロックごとに列挙し、全セルの Set を作らない(#15)。複数 bbox は Set のまま。`--max-z` はソース zoom の上限(#14)。
- **既定の出力が変わった**: タイル内とレイヤ一覧のレイヤを名前順にした(#14、#15)。メタデータの `source` の文言も変わった。作成済みのファイルは不変。
- **#16**: multipolygon の 2 つ目以降の外輪が穴になる不具合を直した。`packages/core/src` に混ざっていたコンパイル済み JS を削除した。
  #16 より前に焼いたファイルは、この 2 点の影響を受けうるので焼き直す(公開済みの札幌と Source Cooperative のファイルは未対応)。

### 今回の変更
1. **端の建物**(ET SPEC 第 5 章「建物は切らない」): 建物が読んでいないタイルへ続くとき、その先のタイルを足して、閉じるまで読む。
   対象は、外接矩形がこの分割のセルのタイルに重なるものだけ(重心は外接矩形の中にあるので、誤った重複は出ない)。
   足したタイルからは whole レイヤのポリゴンだけを使うので、ほかのレイヤは変わらない。上限は 64 回。`wholeAtRangeEdge` は上限に達して残った数(通常 0)で、
   独立した検査ではない。足したタイル数は `jobs[order].fetch.wholeExtraTiles`。
   残る穴: 外形がセルのタイルに外接矩形ごと掛からないのに重心がそこに落ちる形(タイルを囲むような形)。
2. **順序の正規化**: 接合後のリングの始点と順番、セル内の地物の順序(型、属性、id、座標)、属性とメタデータの `fields` のキー順。
   接合した地物の id は小さいほうを取る。gzip の OS バイトは 255。`made` は `SOURCE_DATE_EPOCH` があればそれを使う。
   同じ入力・同じオプション・同じ版・`SOURCE_DATE_EPOCH` なら、ファイルは一致する。**出力の地物順は変わる**(描画の重なり順、ラベルの優先順に影響しうる)。
3. **接合**: 3 点未満のリング(行って戻るだけのとげ)は捨てて続ける。以前は群全体を断片のまま出していた。
4. **欠落を黙って起こさない**: 祖先が空なら子孫を読まない枝刈りをやめた(D11 から変更。結果が `--orders` に依存し、実在するタイルを落としうる)。
   代わりに、ないタイルへの要求が増える。ソースの zoom 範囲外はエラー。範囲を持たない URL テンプレートでは、1 枚もタイルがない order をエラーにする。
   `bake-verify` は、header と metadata の order の不一致、タイルのない order、タイル数の不一致、(既定の bbox では)対象セル外のタイルで失敗する。
5. **壊れた出力を残さない**: `assemble` は `<出力>.partial-…` に書いて fsync し、rename する。`pack`、`unpack`、`bake` に共通。
   プロセスが強制終了された場合は `.partial-…` が残りうる(最終パスは壊れない)。

### 同じ属性のポリゴンの接合(mix の指摘 A): 当面は既知の限界とする
接合は属性だけで群を作るので、別々のポリゴンがソースタイル境界で接していても一つになり、どこまで読んだかで形が変わる。
札幌(order 11〜14、993 タイル)で、分割の有無で違ったタイルは 348・858 枚(#16 の版)から 22・46 枚に減った。残りはすべて `AdmArea` で、
塗られる面積は同じかほぼ同じ、頂点や地物の数が違う。出力の上で同じ属性を union しても 19・39 枚が残ったので、直すなら頂点の作り方から要る。
分割を変えた 2 回の一致を公開の条件にするかは、hfu の判断。
(訂正: 残りの一部はこの接合ではなく、セルへの切り出しが原因だった。D18。)

### 再開(D10 との関係): 未実装
bake に限り、明示指定のときだけ一時ファイルを残して再開する案は妥当と考えるが、今回は入れていない。既定は失敗時も消すまま。

### 測定(札幌、各 1〜2 回。一般化はできない)
分割なしで約 20 秒 → 24〜27 秒。`--chunk-tiles 60` で約 41 秒 → 47〜56 秒。最大 RSS は同じ程度(1.0〜1.6 GB)。

## D18 セルに切る前に、周辺へ切り詰める(2026-12-24、hfu 指示)

mix の北海道の焼き直し(D17 の版)で、分割を変えると `WA` の形が違うタイルが残った(131 枚、最大 34.5 単位)。
- **原因**: Clipper に地物全体を渡していた。整数の丸めが入力の全頂点に左右されるため、離れた場所のリングがあるかどうかで、セル内の細い突起の残り方が変わる。
  `WA` は川などが何百ものリングを持つ 1 つの地物につながるので、読んだ範囲の影響を受ける(丸めの内部の挙動は追っていない)。
- **対応**: セルの縁から extent/4 広げた矩形に、各リングを先に切り詰めて(`geom.ts` の Sutherland–Hodgman)、Clipper に渡す。
  矩形の外にあるリングは渡さず、内側に収まるリングはそのまま渡す。建物(`assignWhole`)と線は対象外。
- **出力は変わる**(札幌の 993 タイル中 22 枚)。塗られる面積はほぼ同じ。これより前に焼いたファイルと混ぜて比べない。
- **確認**(出典は国土地理院 `optimal_bvmap-v1.pmtiles`、order と範囲は各例の周辺だけ): mix の例 1/10/604/451、1/10/596/452、1/9/306/225 は、読む範囲を変えても一致。
  札幌で分割を変えて違うタイルは 22・46 枚から 13・39 枚に減った(残りは `AdmArea`)。`bake-verify` は合格。
- 北海道と全国では未測定。

## D19 PR のレビューとマージはエージェントが行う(2026-12-24、hfu の決定)

「マージでチェックして確実に」から「早く間違って早く直す」へ。hfu の決定は cafebabe の連絡(cafebabe D22)で伝わり、equat のセッションで hfu が適用を指示した。
規則は `CLAUDE.md` の「規約」に書いた。線引き(対象外と、承認が要るもの)は cafebabe の D22 に合わせた。
これより前の記録にある「マージは hfu」は、当時の規則。npm 公開、GitHub Pages の有効化、リリース作成、このリポジトリの外への送信は、これまでどおり hfu の確認が要る。

## D20 `parts` のある束を読む(2026-12-24、issue #19)

EqualTiles SPEC `5a8ebc6`(kenjiyoshidahome2026-bit/equaltiles PR #9)で、大きい面は細かい order を `face{f}-{P}-{ix}-{iy}.pmtiles` に分けられるようになった。
それまでの `pack` は面ファイルだけを読み、分割ファイルのタイルを**エラー無しで落としていた**。
- **読み方**: 正本はカタログ。一覧の部品が無い、名前が規約と違う、二重に載る、部品に別の場所のタイルがある、分割した面の面ファイルに `minOrder` 以上がある、
  部品や全体の `tiles` が数と違う、はすべてエラー。一覧に無い部品ファイルは警告して読まない。
- **`.equat` に配置を持ち込まない**: `parts` は書かない(配置が無くなった後も残ると、読み手が無いファイルを指す)。`getIndex()` と `unpack` は古いファイルの `parts` も出さない。
  `parts` のある束の `faces[]` は面ファイルだけの数なので書かず、読み手がヘッダの面マスクから作る。`parts` の無い束の出力は変わらない(Tahiti で `main` と一致)。
- **曖昧な点**(issue #19 に記録): 6 章は大きい面だけが分けるとし、7 章は `minOrder` 以上をすべて部品から読むとする。分割していない面の面ファイルにある
  `minOrder` 以上のタイルは、落とさないように取り込んで警告する。`faces[].tiles` が部品を含むかも書かれていない。
- **開くファイルの数**: 部品は多くなり得るので、同時に 64 まで(`maxOpenFiles`)。
- issue の「`--bbox` の絞り込み」について: `pack --bbox` はヘッダの範囲を指定するだけで、タイルは絞らない。変えていない。
- 確認: 試験 18 件(直す前は全件失敗)。Tahiti の面を 100 部品に分けた束で、8,991 タイルが元の束と一致。50 GB 級や部品が数千の束は未測定。

## D21 極端に大きい extent の層は 4096 に換算する(2026-12-24、mix の依頼)

全国の bake が order 5 で止まった。地理院 `optimal_bvmap-v1.pmtiles` の z8/224/113(沖ノ鳥島付近)だけ、`Anno`・`WA`・`WStrA` の extent が 16777216(他の z8 は 4096)。
- **対応**: extent が 65536 を超える層は、読むときに 4096 に換算する(点は切り捨て、線と面は丸め)。警告を出し、stats の `rescaledExtent` に残す。
- **層ごとに決める理由**: 「その読み込みの共通値に合わせる」だと、どのタイルを一緒に読んだか(チャンクの切り方)で結果が変わり得る。
- **失うもの**: 4096 の格子で面積 1 に満たない面は潰れ得る。このタイルの `WStrA` の小さな面 6 個は、order 5 の出力で 3 個になる。order 6 以上はこのタイルを読まない。
- 65536 以下で値が混ざる場合は、これまでどおりエラー。
  GSI の z4–7 の 16384 は変えない。extent がすべて 65536 以下のソースの出力は変わらない。
- 確認: 失敗していた条件で bake と `bake-verify` が通る。周辺の order 4–7 は分割を変えても同じファイル。全国は未実行。異常が 1 枚だけという走査は mix のもので、equat では確かめていない。

## D22 EqualTiles SPEC との照合表を持つ(2026-12-25、hfu 指示)

EqualTiles SPEC `5a8ebc6` と条文ごとに照合し、`documents/INTEROP.md` に「できている・一部・できていない」と根拠を書いた。直す計画は `documents/notes/interop-plan-2026-12-25.md`。
- `documents/SPEC.md` の参照を `e20f792` から `5a8ebc6` に上げた。足したのは、EqualTiles SPEC から決まることだけ: `kind`、6 つの楕円体、天体を混ぜないこと、`extent` はベクタ専用、
  カタログのキーは `parts`(と、そのときの `faces`)以外すべて写すこと、往復で保つもの。ヘッダと TileID は変えていない。
- **SPEC.md がコードより先に進んでいる。** 正本は仕様なので、差は INTEROP.md に書いて残す。新しいキー(`equaltiles.healpix` など)は、実装の PR で SPEC.md に書く。
- 照合で見つけた主なずれ: 北緯 41.94 度(HEALPix の折れ目)をまたぐ長い辺が、北海道南部の実データで最大 31 単位ずれる(I1)。標高と画像の束を `unpack` すると `extent` が付き、`healpix` 節の一部が消える(I4・I5)。
- 公開カタログ 12 個、healpy の参照値 1,884 個、札幌の出力で確かめた。範囲と限界は INTEROP.md と計画書に書いた。

## D23 辺のずれが半単位に収まるまで点を足す(2026-12-25、I1)

経緯度でまっすぐな辺は、面の座標では曲がる。緯度 ±41.94 度(|z| = 2/3)では角になる。固定長(セルの 1/4)の分割に加えて、次の規則で点を足す(`assign.ts` の `project`)。
- 折れ目をまたぐ辺は、折れ目での弦からのずれが 0.4 単位を超えるときだけ、そこに点を置く。
- それ以外は、1/4・1/2・3/4 の 3 点のどれかが 0.4 単位を超える間、二分する(赤道をまたぐ辺は S 字で、中点だけではずれが見えない)。
- 点は辺の両端だけで決まる。短い辺は長さの上限式(`BEND`)で調べずに済ませる。order 9 以上では、折れ目をまたがない限り出力は変わらない。
- 許容値を 0.4 にしたのは、3 点の間に残るずれを含めて 0.5 単位以下にするため。試験は order 0〜14、authalic と geodetic。
- 実データ(D22 と同じ行): 最大 31.0 → 0.4 単位、1 単位超の辺は 662 → 0。札幌(order 11〜14、993 タイル)は前とバイト単位で同じ。
  上ノ国付近の箱(order 8・11・12、59 タイル)は 13 タイルが変わり、分割を変えても一致した。
- 面の境をまたぐ地物があれば、`bake` は警告をログに出す(I3 の修正までの間)。

## D24 カタログと `healpix` 節を往復で保ち、描いてはいけない束を断る(2026-12-25、I4〜I10)

- `extent` はベクタの束(`kind` が無く、MVT か MLT)だけに書く。`healpix` 節は `face` を除いて `equaltiles.healpix` に、面ファイルの `name` などは `equaltiles.archive` に残し、`unpack` が書き戻す。版は 1 のまま(キーの追加だけ)。
- 計画では「節が面ごとに違えばエラー」としたが、`scheme`・`z`・`x`・`y` の違いだけをエラーにし、他のキーは落として警告する。SPEC に書かれていないキーの違いで、正しい束を断らないため。
- `pack` は `healpix` 節の無いアーカイブを断る(以前は受け取った)。`minOrder`・`maxOrder` は実際の値を書いて警告。`attributionFile` は警告、`attribution` も無ければエラー。
- 読み手に `kind`、`body`、`usable` を足した。楕円体は 6 つを大文字小文字を区別せずに認める。値は書き換えない。
- `addEquatBundle` は、知らない `kind`・`lat`・`ellipsoid`、地球以外の天体、前と違う緯度の種類で例外を出す(以前は警告を返すだけ)。
- 古い `.equat` はそのまま読める。Tahiti の fixture は古い形のまま残し、メタデータ以外がバイト単位で同じことを試験する。

## D25 縁の切り口を、両隣で同じ値にそろえる(2026-12-25、I2)

- Clipper はセルごとに違う点を渡され(D18)、切り口を自分で丸めるので、隣同士で 1 単位ずれることがあった。元の辺とセルの縁の交点を 1 度だけ計算し、切った後の縁の点が 1 単位以内にあれば、その値に置き換える。
- 札幌(order 11〜14): 1 単位のずれ 2 → 0 件。残る 6 件は、隣に面積の無い小片しかない場所。変わったのは 993 タイル中 19(すべて `WA`)。乱数の図形では食い違いが 50 → 0。
- 分割を変えたときに違うタイルの数は変わらない(chunk 40 タイル: 54 → 54、split order 9: 13 → 13)。
- **訂正**: 先に不採用とした試作(hfu/equat#26 の説明と当時の計画書)で「13 → 54 枚に増えた」と書いたのは、設定の違う比較による誤り。

## D26 建物の層名と属性は元のまま(2026-12-25、hfu の決定、I11)

`bake` は `BldA` などの層名と属性を保つ。EqualTiles SPEC の `buildings` 層と `ground` への変換は、使う予定ができてから考える。

## D27 面の境をまたぐ地物を、触れる面すべてに書く(2026-12-25、I3)

- 最初の頂点の面に収まらない地物だけ、経緯度の範囲が触れる他の面でも切る。面の外では同じ式を延長し、外側は必ず正方形の外に写るので、境で先に切る必要は無かった(計画では先に切るとしていた)。
- 経度は平らな地図の値としてそのまま読む。-180 から 180 への辺は地球を一周する(以前は長さ 0 とみなしていた)。180 度をまたぐ地物は、180 を超える経度で渡す。
- 試験: 面の角と辺、180 度、両極、メルカトル全域の箱で、書いた面積が楕円体上の面積と一致(order 2・4 で 0.1% 以内、order 0 で 0.5% 以内)。線は長さで確認。
- 境の両側の切り口は、面ごとに別に丸めるので 1 単位ずれ得る。国内には面の境が無い。札幌は 993 タイルすべて前と同じ。
- `faceCrossingFeatures` は件数として残し、I1 で足した警告は外した。

## D28 `equat check`: EqualTiles SPEC の規則を調べる(2026-12-25、I12)

- 12 ファイル形式と `.equat` の両方で、カタログ(7 章)、`healpix` 節(6 章)、ベクタのタイルの図形(5 章: 復号、`extent`、外周の向き、範囲、隣との切り口)を調べる。何も書き換えない。
- 図形は、既定で約 2,000 枚を等間隔に選んで見る(`--max-tiles`)。画像・標高・surfels のタイルの中身は見ない。
- 切り口は、相手の無いものが 5% を超えたときだけ不合格。線の端のように正しい理由で相手が無いことがあり、公開中の Tahiti の束で 1.2%、札幌で 0.1%。細かい比較は数字で見る。
- healpy との照合は `scripts/check-healpy.mjs`。参照値(EqualTiles の試験データ、MIT)は写さず、実行時に読む。

## D29 プラグインを `3d470bd` に更新(2026-12-25、I13)

- maplibre-gl-equaltiles を `f78f77f` → `3d470bd` に。置き場は yuiseki → dwg7、ライセンスは MIT → Unlicense。ソースの差は `stitch.ts` だけ。
- デモを作り直した(D24 の読み手と接続層も入る)。Tahiti は Mercator と globe で `.equat` と 12 ファイル形式が全画素一致(1,328,600 画素)。札幌は公開中の版と、描かれた建物・道路・水域の数が同じ。

## D30 頂点誤差の測り方を直す(2026-12-25、mix の指摘)

`--error-layer` を省いた全国 bake で、`WA`(切る層)の誤差が p99 201.9 m と出て `bake-verify` が不合格になった(mix の測定)。タイルの誤りではなく、数え方の誤り。
- 誤差は輪郭線までの距離なので、切ったときに多角形の内側に入るセルの角を数えてはいけない。切る層では角だけを除く。縁の切り口は輪郭線の上にあるので、測り続ける。
- 自動で選ぶ層は、多角形のある層に限る。最初のチャンクに無ければ、次のチャンクで選ぶ。
- 合格の基準は 0.15 m 固定(order 14 用)から、最も細かい order の 1.55 単位に変えた(order 14 で 0.15 m、order 12 で 0.60 m)。
- タイルは変わらない。焼き直しは要らない。

## D31 手元のファイルはスレッドプールを使わずに読む(2026-12-25、mix の報告)

mix の全国 bake(macOS、Node 26.15.1)は、出力と stats を書いた後、2 回とも終了しなかった。
- 記録では、main が `process.exit` の中で worker の終了を待ち、4 本のうち 3 本の worker が眠ったままだった。終わるときは、起きた worker が次の worker を起こす。1 本が終わった後に残りが起きなければ、この形になる。
- libuv の issue 5280(未解決)に、macOS では待機を数百万回以上繰り返すと worker が起きなくなるという報告と再現がある。全国 bake は、出力の書き込みと読み直しだけで約 860 万回プールを使っていた。よく合うが、手元では再現しておらず、これが原因だとは確定していない。bake の途中で止まることもありうる。
- 直し方: 読み元の手元の PMTiles、その展開、`tiles.bin` の読み書きを同期にする。札幌の小さな bake で、プールの仕事は約 2,970 件から 35 件になった。出力は 1 バイトも変わらず、時間もほぼ同じ。
- URL から読むときと `--cache`、`pack` や `bake-verify` は変えていない。
- 直す前の版で終わらないときは、`stats -> ...` の行の後ならプロセスを止めてよい。出力は書き終わり、一時ファイルも消えている。

所要時間が 4 時間 27 分から 7 時間 25 分になった件は、コードの差ではないと見ている。同じ引数の札幌では旧版と新版の時間が同じで(3 回ずつ)、全国ではコードを変えていない読み込みも約 1.7 倍だった。1 回目は夜、2 回目は昼で、`nice` 付き。

## D32 EqualTiles SPEC `e67760c` への追従(2026-12-25、hfu の承認)

- **緯度**: `lat` は常に `authalic` になり、`geodetic` や `lat` の無い束は EqualTiles ではないとされた。
  - 作る側(`pack`、`bake`)はエラーにする。`bake` の `--lat` は `authalic` だけを受け取る。
  - 読む側は警告し、`usable` を false にする。`addEquatBundle` は例外を出す。`check` と `bake-verify` は不合格にする。
  - 以前に作った `geodetic` の `.equat` は、`show`・`verify`・`unpack` で中身を確かめて取り出せる(警告つき)。データを失わせないため。`unpack` した束をもう一度 `pack` することはできない。
  - `lat` が無い古いファイルの `latitude` は、これまでどおり `geodetic` と答える(当時の意味のまま)。
  - 緯度の種類が 2 つある場合の検査は、起こり得なくなったので外した。
  - `Healpix` クラスの `geodetic` は残す。古いファイルの検査と、球面で計算する healpy との照合に使う。
- **影響**: Hugging Face の 12 束のカタログはすべて `authalic`。Source Cooperative の札幌の `geodetic` 版(`geodetic-2026-12-20.equat`、2,178,967 バイト、MD5 `3f046115dde089d6af20c95056a47431`)は、hfu の承認で 2026-12-25 に削除した。
  同じ中身が git の `9845d5f` の `fixtures/sapporo/sapporo-station.equat` に残っているので、戻せる。公開ページにこのファイルへのリンクは見つかっていない。
  他のプロジェクトの geodetic の束は、カードやリンクを先に外すよう各担当に知らせた。束を消すかどうかは hfu が決める。
- **`hpxd`**: 標高タイルの形式が HPXD.md で定まった。タイルはそのまま写すので `pack`・`unpack` の変更は不要。`check` に、持つ order、タイルの先頭(版・幅・`gap`)、祖先タイルの有無の検査を足した。標高の値は復号しない。
- **`trees`**: 建物の束に入る点の層。`bake` は作らない(D26 と同じ考え方)。`check` は、点であることと `ground` の値の数を見る。
- EqualTiles の新しいビューアは、`index.json` の無い束(Sentinel-2)で `index-face0.json` のような面ごとのカタログを読む。SPEC には書かれていないので、equat は対応しない。

## D33 G(geodetic)の束を無くす順序と、新しい生産の方針(2026-12-25、hfu の決定)

- G の束は `.equat` も 12 ファイル形式も無くす。順序は、(1) 代わりの A を中身で確かめ、無ければ作る、(2) `equat check` に合格、(3) hfu の確認を得て公開、(4) 読み元を A に差し替える、(5) 公開サイトで成功を見る、(6) 写しを取って G を消す。
- 新しい生産は、なるべく cosmotiler を使い、難しければ `equat bake` を使う。**どちらでも、公開前に `equat check` の合格を必須とする。** `equat check` は equat のアイデンティティを担保する機能と位置づける。
  - cosmotiler の README(2026-12-25)では、ベクタの入力は OSM と GeoJSON。既にある Web Mercator のベクタタイルからは `equat bake` を使う。
- 状況(Source Cooperative `foil4gr1/` の 18 件。写しは hfu の Mac にあり、照合済み):

| G の束 | 代わりの A | 状況 |
|---|---|---|
| `mix/bvmap-sapporo-1`〜`4` | `bvmap-sapporo-6.equat` | 削除済み |
| `mix/etak-tallinn-1` | `etak-tallinn-3.equat` | 削除済み |
| `mix/overture-tallinn-1`、`2` | `overture-tallinn-4.equat` | 削除済み |
| `dorayaki/nyc-midtown-equaltiles` | `nyc-midtown-equat-2026-12-23/nyc-midtown.equat` | 削除済み |
| `mix/bvmap-sapporo-5`、`etak-tallinn-2`、`overture-tallinn-3`、`mtk-helsinki-1`(各 2 形式) | `bvmap-sapporo-6`、`etak-tallinn-3`、`overture-tallinn-4`、`mtk-helsinki-2` と `4` | 削除済み |
| `mix/etak-tallinn-compare-1`、`overture-tallinn-compare-1` | `etak-tallinn-3`、`overture-tallinn-4` | 削除済み |
| stars の `equaltiles-hokkaido-face1.mltv1`、`equaltiles-syowa-face8` | `foil4gr1/bvmapet/authalic-2026-12-25/` の `hokkaido`、`syowa` | 削除済み |

- 2026-12-25 22:50 ごろ: mix の公開ページ(dwg7/mix#126)が A だけを読み、正しく描くことをブラウザで見てから、残りの 10 件(25 オブジェクト)を消した。消したキーはすべて 404、`foil4gr1/` に G は残っていない。
- 2026-12-26: stars の 2 件も消した。これで、把握している G の束はすべて無くなった。
  - G であることは座標で確かめた。新しい A と同じ注記の位置を比べると、G として読めば中央値 0.1 m、A として読めば北海道 14.2 km、昭和基地 9.5 km ずれる。
  - 新しい A は `equat check` に合格(昭和基地は全 70 タイル、北海道は 1,194,715 のうち 1,500 タイルの中身と、全タイルの数と order)。
  - bvmapet の公開ページ(libre と ortho、4 地域)が A を描くのを見て(hfu/bvmapet#3)、古いカタログを外した(hfu/bvmapet#4)後に消した。
  - 控えは hfu の Mac にあり、stars の記録と SHA-256 が一致。stars の報告では、slate にもある。

## D34 order を飛ばした束の検査と、EqualTiles SPEC `0d4c923` への追従(2026-12-27、hfu の指示)

- ET SPEC `e67760c` → `0d4c923` の変更を照合した。形式の変更は `overview`(後から作った粗い order の宣言)だけ。ほかは参照実装の説明と、樹木の表示の文言。HPXD.md は実装の説明だけ。
- `equat check` に加えたもの:
  - `levels`: `levels.step` があるとき、宣言した order とタイルのある order が一致するか。余分(読まれない)、不足(空白になる)、正の整数でない `step` は不合格。
  - `levels.step` が無くて途中の order にタイルが無いときは、注意にとどめる。ET SPEC に規則が無く、元データに無いだけのこともあるため。
  - `overview` と `overview-tiles`: 挙げた order にタイルがあり、`from` より粗く、ポリゴンだけを持つか。
  - `faces[].tiles` と実際の数の違いは注意にとどめる(参考値なので)。
- `levels` は ET SPEC にまだ無い。公開カタログの使い方に従い、SPEC 5 章にそう断って書いた。EqualTiles への追記の提案は、hfu の判断で今はしない(2026-12-25)。
- 実データ: 公開の OSM 束の面 10(8,999 タイル)と地名の面 6(6,383 タイル)、タヒチで合格。OSM の `faces[].tiles` は、後付けの order 0 と 2 の分(面ごとに 8〜17 枚)だけ少ない。全体の `tiles` は正しい。
- `bake` は今までどおり全 order を作る。飛ばす機能は、ビューア(`dwg7/maplibre-gl-equaltiles` の PR 11)が対応してから考える。

## D35 プラグインを `e950501` に更新(2026-12-27)

- maplibre-gl-equaltiles を `3d470bd` → `e950501` に。`levels.step` のある束は持っている order だけを読む(dwg7 の PR 11)。極に頂点のある線とポリゴンの修正(PR 12)。ライセンスは Unlicense のまま。
- D34 の「`bake` で order を飛ばすのはビューアの対応後」の前提は満たされた。`bake` の機能追加は、頼まれたときに行う。
