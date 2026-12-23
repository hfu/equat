import { describe, expect, it } from "vitest";
import { Healpix } from "../packages/bake/src/healpix.js";
import { assignToCells, type LL } from "../packages/bake/src/assign.js";

const hp = new Healpix("authalic");
const order = 11;
const cell = hp.cellOf(order, hp.lonLatToNest(141.35, 43.06, order));
const [lon, lat] = hp.xyfToLonLat(cell.face, (cell.ix + 0.5) / 2 ** order, (cell.iy + 0.5) / 2 ** order) as [number, number];
const sq = (dx: number, h: number): LL[] => [[lon + dx - h, lat - h], [lon + dx + h, lat - h], [lon + dx + h, lat + h], [lon + dx - h, lat + h]];
const rev = (r: LL[]): LL[] => [...r].reverse();
const signs = (coords: LL[][]) =>
  assignToCells(hp, { type: "polygon", coords }, order, 4096, { faceCrossing: 0 }).map((p) =>
    p.parts.map((r) => Math.sign(r.reduce((a, q, i) => { const w = r[(i + 1) % r.length]!; return a + q[0] * w[1] - w[0] * q[1]; }, 0))));

describe("a multipolygon inside one cell", () => {
  // two squares, the second with a hole: every outer ring stays an outer ring, the hole stays a hole
  const coords = [sq(-0.002, 0.0004), sq(0.002, 0.0006), rev(sq(0.002, 0.0002))];
  it("keeps the role of each ring", () => {
    expect(signs(coords)).toEqual([[1, 1, -1]]);
  });
  it("does so whichever way round the outer rings are wound", () => {
    expect(signs(coords.map(rev))).toEqual([[1, 1, -1]]);
  });
});
