# EqualTiles への issue(2026-12-25 投稿済み)

投稿先: https://github.com/kenjiyoshidahome2026-bit/equaltiles/issues/10。hfu の確認後、この文面のまま投稿した。
裏付け: SPEC `5a8ebc6`(2026-12-25 時点の最新)と、同じ日に Hugging Face で読んだ `index.json`。

## 題名

SPEC を読んでいて気づいた点(6 件、ご参考まで)

## 本文

equat(EqualTiles の束を 1 つのファイルにまとめる実験)を改善していた際に、SPEC(`5a8ebc6`)と公開中の束を見比べて、次の点に気づきました。急ぎのものはありません。ご参考まで。

**表記の違い**

1. 月の楕円体の名前が、2 章と 7 章では `"MOON"`、公開中の `equaltiles-moon-color` と `equaltiles-moon-dem` の `index.json` では `"Moon"` です。

**SPEC に書かれていないこと**

2. 6 章の `healpix` 節の例はベクタの形(`extent`、`tileY`)だけです。公開中の画像と標高のファイルでは、代わりに `width`、`col`、`row`、`kind` などが入っています。
3. `equaltiles-dem` の `index.json` にある `attributionFile` は、7 章に説明がありません。

**読み方に迷ったところ**

4. 5 章の「辺が曲がるところに点を足す」は、どこまで近づければよいかの目安がありません。equat では 0.5 単位(4096 が 1 タイル)以内にしました。
5. `parts` のある束で、分割していない面の `minOrder` 以上のタイルは、`face{f}.pmtiles` に残してよいのでしょうか。6 章は大きい面だけを分けるように、7 章は `minOrder` 以上をすべて part から読むように読めました。また、`faces[].tiles` と `bytes` が part の分を含むかも分かりませんでした。
6. 離れた外形を複数持つ建物(MultiPolygon)は、全体で 1 つの代表点を持つのでしょうか。それとも外形ごとに別の建物として扱うのでしょうか。

equat 側は、どちらに決まっても合わせられます。
