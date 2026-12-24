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

describe("assignToCells", () => {
  // Clipper rounds with every vertex it is given, so it must only be given what is near the cell
  it("cuts a cell the same whether or not the feature goes on far away from it", () => {
    const hp = new Healpix("authalic", "GRS80");
    // thin slivers around the right edge of one cell of order 10, and triangles of the same feature some cells away
    const near: LL[][] = [
      [[141.7799741, 43.30843771], [141.79353077, 43.32041248], [141.7935341, 43.32043679]],
      [[141.78772538, 43.29401861], [141.7882443, 43.28306392], [141.78822559, 43.28308824]],
      [[141.78157157, 43.30851066], [141.77200045, 43.29411587], [141.77197841, 43.29411587]]
    ];
    const far: LL[][] = [
      [[141.89593484, 43.39240726], [141.89827631, 43.3951053], [141.89381209, 43.39516607]],
      [[141.88093382, 43.37981602], [141.882507, 43.38351082], [141.87840859, 43.38309758]],
      [[141.88216419, 43.42117274], [141.88383238, 43.42474541], [141.88073212, 43.42303199]]
    ];
    const npix = hp.nestOf(10, 1, 600, 450);
    const cell = (coords: LL[][]) => assignToCells(hp, { type: "polygon", coords }, 10, 4096, { faceCrossing: 0 }).filter((p) => p.npix === npix).map((p) => p.parts);
    const alone = cell(near);
    expect(alone).toHaveLength(1);
    expect(cell([...near, ...far])).toEqual(alone);
  });
});
