# 下書き: cosmotiler への報告(長い辺と authalic 緯度)

- 宛先: `yuiseki/cosmotiler`。hfu の確認後に投稿済み: https://github.com/yuiseki/cosmotiler/issues/5 (2026-12-25)
- 対象: main `1ac40e9`(2026-12-25)。
- 確かめ方: `core/{body,hpx,projection}.rs` と `vector/project.rs` だけを取り出してコンパイルし、GRS80 で測った(cosmotiler 全体は、手元の Rust が古くビルドできなかった)。直し方の数値は、手元の写しを変えて測った。
- 確かめていないこと: 書き出したタイルでの見え方、cosmotiler 自身の試験、処理時間への影響。

---

**Title:** With `--latitude authalic`, points added to long edges follow a line that is straight in authalic latitude, not geodetic

Thank you for cosmotiler. While checking its projection for EqualTiles, I found that points agree very well with another implementation: for 200,000 random points on GRS80, the face is always the same and the position differs by less than 0.001 mm.

There is one small difference for long edges.

### What happens

`HealpixAuthalic::project_line` converts the vertices to authalic latitude first, then `project::project_line` adds points where the edge bends. So the midpoints are taken in authalic latitude. An edge that is straight in geodetic longitude/latitude should have its midpoints taken in geodetic latitude, and each of them converted. `project_polygon` converts the rings in the same way.

### Example

Edge `[140, 35]` to `[150, 45]`. The midpoint should be `[145, 40]`. The point used now is at latitude 40.001918, about 210 m to the north.

### Size of the effect

3,000 random edges per length, between latitudes 70°S and 70°N. "Stray" is the largest distance from the true edge to the line written. `TOL` is 0.097 m.

| Edge length | Now: worst stray | Midpoints in geodetic latitude: worst stray |
|---|---|---|
| 1 km | 0.06 m | 0.06 m |
| 10 km | 0.10 m | 0.10 m |
| 30 km | 0.18 m | 0.10 m |
| 100 km | 1.05 m | 0.10 m |
| 1,000 km | 103 m | 0.94 m |

Buildings and roads are not affected in practice. It can matter for long straight boundaries, boxes and grid lines.

### Possible change

Keep the vertices in geodetic latitude, and give `project_line` the projection's own `to_face`, so that every added point is converted. The number of points stays almost the same (43.6 and 43.5 per edge at 100 km).

### Two smaller notes

- The 0.94 m left at 1,000 km seems to come from testing only the middle of an edge: an S-shaped bend can pass there. In a separate test on edges straight in authalic latitude, also testing at 1/4 and 3/4 brought the worst case from 0.96 m to 0.10 m, with almost the same number of points.
- `TOL` is a quarter of a unit at order 12, so it is one unit at order 14 and two units at order 15. This may be intended.

I measured the projection code only, not finished tiles. I can send a pull request if this is useful.
