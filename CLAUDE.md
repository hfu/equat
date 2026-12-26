# CLAUDE.md: hfu/equat 作業規則

## 目的と立場
- EqualTiles(Kenji Yoshida さんの仕様)の1束を、PMTiles v3 の構造を受け継ぐ単一ファイル `.equat` にまとめる**提案のための実験**。
  README の冒頭にそう書く。独立仕様のようには書かない。誇張や他プロジェクトの批判を書かない。
- このリポジトリの**外**(他人の repo の issue/PR/コメント、SNS、メール、npm 公開、データのアップロード)には、hfu が宛先と内容を指示・確認したものだけを出す。
  迷うときは下書きを `documents/notes/` に置き、hfu に判断を任せる。認証情報(`source-coop login` など)には触れない。
- 仕様の本文と食い違ったら EqualTiles SPEC を優先し、`documents/DECISIONS.md` に書く。

## 規約
- 仕様が正本: `documents/SPEC.md` を先に直し、コードは仕様に従う。
- 言語: README と SPEC は英語(Simple English)。DECISIONS と notes は日本語可。TypeScript のみ。
- ライセンス: CC0-1.0(コードも文書も)。`fixtures/` のデータは ODbL のまま(`fixtures/ATTRIBUTION.md`)。
  - EqualTiles SPEC(CC BY 4.0)の文章は写さない。章番号つきで参照する。
  - EqualTiles の `lib/healpix.ts`(MIT)、healpy / HEALPix C++(GPL)のコードは写さない。式は論文と SPEC から自分で書く。
  - bvmapet の tools/ から移す場合は、他者のコード(ortho-earth 等)が無いことを確認し、元のファイルとコミットを DECISIONS に記録する。
  - 他人のコードを写しそうになったら止まって DECISIONS に書き、hfu に聞く。
- 名前に「PMTiles」を入れない。謝辞は README と SPEC に置く。
- git の author は `18297+hfu@users.noreply.github.com`。ブランチで作業し PR を出す。**レビューとマージはエージェントが行う**(2026-12-24 の hfu の決定、D19。自分の PR でよい)。
  - マージ前: 差分を読み直し、試験を通す(失敗していればマージしない)。確かめたことと確かめていないことを PR に書く。秘密情報が無いことは push の前に確かめる。
  - マージ後: `main` と公開ページを確かめる。壊れていたら revert か修正の PR を出してマージし、誤りを記録する。hfu に短く報告する。
  - 外部の人の PR と、他の人・組織のリポジトリは対象外。公開データや本番に影響する PR は、別の文脈にもレビューさせることを勧める(必須ではない)。
  - データの公開・差し替え・削除、履歴の書き換えと force push、権限・設定・費用の変更は、これまでどおり hfu の承認が要る。
- npm 公開、GitHub Pages の有効化、リリース作成は hfu の確認後。
- 大きなデータは入れない(fixtures は数 MB)。
- 計画は主張として扱い、動く前に実際の状態を確かめる。迷ったら DECISIONS に選択肢を書いて hfu に聞く。

## 構成
`packages/core`(ヘッダ・TileID・ディレクトリ)、`packages/writer`(CLI)、`packages/reader`、`fixtures/`、`test/`、`documents/`。
`packages/bake`(bake と bake-verify)、`packages/maplibre`(薄い接続層)、`demo/`(デモのソース)、`docs/`(ビルド済みデモ。`npm run docs` で作る)。

## 開発
```bash
npm install && npm run build && npm test
```
試験は vitest(`@equat/*` は `vitest.config.ts` の alias で src を直接読む)。CLI は `npm run build` 後に `packages/writer/dist/cli.js`。

## 進み具合
- [x] 段階1: 仕様 0.1 草案、core、writer(pack/unpack/verify/show)、reader、fixtures(2026-12-20)
  - 合格条件 1(往復でタイル一致)、2(reader が pmtiles.js と同じバイト列)、3(TileID の境目)、4(PMTiles reader が Wrong magic number)を試験で確認。
  - 未了の小項目: bounds の自動計算(D3)、リーフ境界を面に合わせる(D4)
- [x] 段階2: MapLibre GL JS での表示(2026-12-20)。`packages/maplibre/`、`docs/` のデモ(`npm run docs`、`node scripts/serve.mjs docs`)。
  Mercator と globe で .equat と12ファイル形式のキャンバスが画素単位で一致(D9)。GitHub Pages は未有効化(hfu の確認待ち)。
- [x] 段階2.5(hfu 指示): pack/unpack/verify を一時ファイルによる逐次処理にした(D10)。tippecanoe・go-pmtiles のソースを確認済み。
  RSS は旧版より小さいが一定ではない(4.2M タイルで 238 MB)。3,100万タイル級は未測定。
- [x] 段階3(2026-12-20): Web Mercator からの bake(`packages/bake/`、`equat bake` / `equat bake-verify`)。出力は MLT(hfu 指示)。
  札幌 order 11–14 で全セル書き込み・検証合格。seam 辺 37,053 → 1,800、頂点誤差 平均 0.0265 m / p99 0.072 m(bvmapet 評価: 37,746 → 1,785、0.026 / 0.071)。数は完全一致ではない(D11)。
- [x] 段階4(2026-12-20): 測定と提案の準備。`documents/notes/stage4-measurements.md`、`proposal-to-kenji.md`(下書き、送るのは hfu)。D12。
  ディレクトリは本体の 0.26%、Z 順は Hilbert より +0.6%、初回表示の差は触る面が多いほど大きい。利点は取り回しで、大きさや速さではない。
- [x] 札幌デモ(2026-12-20): `docs/sapporo.html`。D13(プラグインは `lat` を無視するので、デモは geodetic で焼いた)。
- 方針(hfu): まず最小限のデモを作り、最適化はそれから。`.equat` の置き場は Source Cooperative(アップロードは hfu のログイン後にエージェントが、実行前に確認して)。
- [x] authalic 対応(2026-12-20): ビルド時にプラグインの写しへパッチ(D14)。サイトの見た目は dorayaki に合わせる。`.equat` は Source Cooperative から読む。`docs/data/` の写しとフォールバックは 2026-12-20 に削除した(hfu 指示)。
- [x] EqualTiles SPEC `e20f792` への追従(2026-12-20): プラグインを `f78f77f` に更新(自前パッチは削除)、`lat` / `ellipsoid` の不正値はエラー、建物は切らずに重心のタイルへ(D15)。
- [x] yotei のフィードバック(2026-12-23): Chromium の HTTP 読み出し、pack の bounds、SPEC の文言(D16)。まとめ読みと worker 対応は後で。
- [x] 全国 bake の準備、`parts` への対応(2026-12-24): D17〜D21。
- [x] EqualTiles SPEC `5a8ebc6` との相互運用(2026-12-25〜): 照合は `documents/INTEROP.md`、計画は `documents/notes/interop-plan-2026-12-25.md`(D22)。文書、I1(D23)、I4〜I10(D24)は済み。I2 も済み(D25)。I11 は今の形を保つと決定。I3 も済み(D27)。I12 は `equat check`(D28)。I13 も済み(D29)。計画の項目はすべて終わった。
- [x] EqualTiles SPEC `e67760c` への追従(2026-12-25): `lat` は `authalic` だけ。`check` に `hpxd` と `trees`(D32)。
- [x] EqualTiles SPEC `0d4c923` への追従(2026-12-27): `check` に `levels.step` と `overview`(D34)。
