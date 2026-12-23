# equat リポジトリ総合レビュー(2026-12-24)

対象: `main` `2457393` と open の PR #15(`c2247ed`)。レビュー時点では修正していない。
その後(同日): #15 はマージされた(`9901502`)。A の 1 と 2 は、このメモを足す PR で直す。ほかは未対応。
「再現」は手元で実行して確かめたもの、「コード」は読んで分かったもの(未実行)。

## 全体

- `main`: build・typecheck 通過、試験 42 件合格。
- 公開サイト: 3 ページは開く。Tahiti の 2 画面比較は画素差 0。札幌は 985 地物を描画。Source Cooperative の 4 ファイルは HTTP 200。
- 一方で、試験と `bake-verify` が検出しない不具合がある(下の 1〜4)。
- CI がない(`.github/` なし)。試験は手元でしか走らない。

## A. データの正しさに関わるもの(先に直す)

### 1. bake: MultiPolygon の 2 つ目以降の外周が穴になる(再現)
- 条件: ソースタイルの境界に触れない MultiPolygon が、切る層(建物以外)にあり、1 つの出力セルに収まる。
- 原因: `packages/bake/src/assign.ts` の 1 セル内の近道が「`i === 0` が外周、残りは穴」と決めている。`stitch.ts` は境界に触れない地物を全リングのまま渡す。
- 再現: 離れた 2 つの正方形を 1 地物にした合成ソースを bake すると、出力は `outer, HOLE`。
- 公開中の札幌ファイル(fixtures と同じ)の WA(order 11)に、外周の外にある穴が 1 件ある。同じ原因かは未確認。
- 影響: 穴になった部分は正しく描かれない。`bake-verify` は通る。**mix の北海道・全国の bake にも当たる**(`assign.ts` は #15 でも同じ)。
- 直し方の案: `assignWhole` と同じく、巻き方向で外周と穴を分ける。合成の試験を足す。

### 2. `packages/core/src/` にコンパイル済み JS がコミットされている(再現)
- `*.js`、`*.js.map`、`*.d.ts` が 18 個(最初のコミット `334f224` から)。
- vitest と docs のビルド(esbuild)は、`.ts` ではなくこの `.js` を読む。
- 再現: `tileid.ts` の `orderBase` を必ず例外にしても、core の試験 11 件が通る。`.js` を消すと 4 件失敗する。
- 現在の中身は `dist` と一致するので、今の出力に差はない。`core` の `.ts` を直しても、試験と公開デモに反映されない。
- 直し方: 18 個を削除し、`.gitignore` に足す。

### 3. reader: 1 つの中断が、同じ leaf を待つ別の読み出しも失敗させる(再現)
- `EquatArchive.leaf()` が、最初の呼び出し元の `signal` で読んだ Promise を共有する。
- leaf ディレクトリのあるファイルで 2 件を同時に読み、1 件だけ中断すると、中断していない側も `AbortError` になる。
- MapLibre はタイルをよく中断する。現在の公開デモのファイルは leaf がないので当たらない。

### 4. `pack --bbox` の値が黙って捨てられる、または壊れる(再現)
- 負の経度で始まる `--bbox -149.6,…` は無視され、全世界になる(`writer/src/cli.ts` の引数解析)。
- `--bbox 1,2,3` はエラーにならず、bbox が `1,2,3,0` になる。

## B. 上流への追従

EqualTiles SPEC は `e20f792` の後、`7d22130`(2026-12-23)まで進んでいる。

| 上流の変更 | equat の現状 |
|---|---|
| `kind`(省略はベクタ、`raster-dem`、`raster`、`surfels`)。知らない `kind` は読み飛ばす | reader と maplibre の橋渡しは `kind` を見ない(コード) |
| `extent` は MVT/MLT だけ | `pack` は常に `equaltiles.extent` を書き、`unpack` は `index.json` に `extent: 4096` を足す(再現: surfels) |
| `ellipsoid` に `MOON`、`MERCURY`、`VENUS`、`MARS`。別の天体を混ぜて読まない | reader は「unknown ellipsoid」と警告する(再現)。SPEC §5 は WGS84/GRS80 のみ |

プラグインは `2d8c7ed` まで進み、`stitchFeatures` の修正と CC0 への移行がある。固定している `f78f77f`(MIT)で困る点はない。

## C. PR #15(mix)

- 試験 43 件合格、typecheck 通過、マージ可能。セルを区切って列挙する修正は、読んだ限り妥当。
- `AGENTS.md` の「分割しても bytes が一致する」は、PR 本文の実測(北海道で 214,978 タイルが相違)と合わない。直してからがよい。
- 端の建物は数えるだけで直していない。私の 2.5 km の例では、`--chunk-tiles 9`(極端に小さい設定)で 40 通りすべて二重書き。件数は 0 でなく、検出はしている。
- 件数は少なく出る可能性がある(コード): 端の判定が、読んだタイルの集合ではなく、それを囲む矩形を使う。
- 本文の「tiles stay cached」は不正確。分け直すときに `fetcher.release()` がメモリのキャッシュを消す。
- 不具合 1 は #15 の範囲外。

## D. 小さいもの

- `docs/THIRD_PARTY_NOTICES.md` に、同梱している `fflate` と `@mapbox/point-geometry` がない(再現: esbuild の metafile)。`sapporo.js` への言及もない。
- `verify` は、開けないファイルで一時ディレクトリを残す(再現)。
- `writer` の出力は直接書くので、失敗すると半端なファイルが残る。`unpack` 先の古い `face{f}.pmtiles` は、次の `pack` に混ざる(コード)。
- `npm audit`: vitest 系に 3 件(critical 2)。開発時の依存だけ。直すには vitest 5 への更新。
- 文書の古さ: README(「stage 1」の見出し、公開デモの URL がない、依存は pmtiles だけと読める)、AGENTS(D1〜D13)、DECISIONS と CLAUDE.md の進み具合に #14 がない、`notes/proposal-to-kenji.md` は SPEC 更新前、`notes/bake-split-pr-draft.md` は役目を終えた。
- リモートの `claude/equat-package-spec-01efb6` は main に取り込み済みで、消せる。

## E. 確かめていないこと

- 公開の札幌ページは、隠れた画面では 8〜20 秒待っても描画されないことが 4 回あった。描画を回すと約 2 秒で出たので背景ページの停止と考えるが、実ブラウザでは未確認。
- 全国規模の bake、都心の order 11 は測っていない(#15 の本文は mix の測定)。
- 壊れたファイルへの耐性(巨大な件数のディレクトリ、展開爆弾)は、reader に上限がないことをコードで見ただけ。

## おすすめの順番

1. 不具合 1 を直す(mix の全国 bake の公開前に)。
2. 不具合 2 を直す(数分で済み、以後の試験が本当の `.ts` を見る)。
3. CI を足す(build・typecheck・test)。
4. 不具合 3、4。
5. 上流 SPEC への追従(`documents/SPEC.md` を先に直す)。
6. 文書とライセンス表記。
