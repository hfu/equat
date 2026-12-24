import { describe, expect, it } from "vitest";
import { Healpix } from "../packages/bake/src/healpix.js";
import { assignToCells, assignWhole, frameAt, project, type LL } from "../packages/bake/src/assign.js";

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

describe("edges bend with the grid", () => {
  // largest distance of points of the true lon/lat edge from the projected part, in units of the extent grid
  const off = (hp: Healpix, face: number, a: LL, b: LL, order: number) => {
    const units = 2 ** order * 4096;
    const P = project(hp, frameAt(hp, a, face), [a, b], false, 90 / 2 ** order / 4, units);
    let max = 0;
    for (let i = 0; i <= 200; i++) {
      const p = hp.toFaceXY(face, a[0] + ((b[0] - a[0]) * i) / 200, a[1] + ((b[1] - a[1]) * i) / 200);
      let d = Infinity;
      for (let k = 0; k + 1 < P.length; k++) {
        const [x, y] = P[k]!, dx = P[k + 1]![0] - x, dy = P[k + 1]![1] - y, l = dx * dx + dy * dy;
        const t = l ? Math.max(0, Math.min(1, ((p[0] - x) * dx + (p[1] - y) * dy) / l)) : 0;
        d = Math.min(d, Math.hypot(p[0] - x - t * dx, p[1] - y - t * dy));
      }
      max = Math.max(max, d);
    }
    return max * units;
  };
  for (const lat of ["authalic", "geodetic"] as const) it(`stays within half a unit at every order (${lat})`, () => {
    const hp = new Healpix(lat, "GRS80"), fold = hp.foldLat(1)!;
    let max = 0;
    for (let order = 0; order <= 14; order++) {
      const L = 90 / 2 ** order / 4;
      // face, a point on it: the fold north and south, the cap, the belt, the equator
      for (const [face, lon, la] of [[1, 141, fold], [9, 141, -fold], [1, 124, fold], [1, 130, 70], [1, 141, 25], [5, 92, 0]] as const)
        for (const [dx, dy] of [[0, 1], [1, 0], [0.7, 0.7], [0.7, -0.7]] as const) for (const s of [0.2, 0.5]) for (const len of [0.99, 2.7]) {
          if (order < 2 && len > 1) continue;
          const l = L * len, a: LL = [lon - dx * l * s, la - dy * l * s], b: LL = [a[0] + dx * l, a[1] + dy * l];
          if (Math.max(Math.abs(a[1]), Math.abs(b[1])) > 89.9) continue;
          max = Math.max(max, off(hp, face, a, b, order));
        }
    }
    expect(max).toBeLessThanOrEqual(0.5);
  });
  it("puts a point on the fold in lines, polygons and whole buildings", () => {
    const order = 13, fold = hp.foldLat(1)!, L = 0.002;
    const ring: LL[] = [[141, fold - L], [141.001, fold - L], [141.001, fold + L], [141, fold + L]];
    const parts = (ps: { npix: number; parts: [number, number][][] }[]) => ps.flatMap((p) => { const c = hp.cellOf(order, p.npix); return p.parts.flat().map(([x, y]) => [c.ix * 4096 + x, c.iy * 4096 + y]); });
    const f = hp.toFaceXY(1, 141, fold).map((v) => v * 2 ** order * 4096) as [number, number];
    const near = (pts: number[][]) => Math.min(...pts.map(([x, y]) => Math.hypot(x! - f[0], y! - f[1])));
    const st = { faceCrossing: 0 };
    expect(near(parts(assignToCells(hp, { type: "line", coords: [[ring[0]!, ring[3]!]] }, order, 4096, st)))).toBeLessThan(1);
    expect(near(parts(assignToCells(hp, { type: "polygon", coords: [ring] }, order, 4096, st)))).toBeLessThan(1);
    expect(near(parts(assignWhole(hp, { type: "polygon", coords: [ring] }, order, 4096)))).toBeLessThan(1);
  });
  it("adds nothing where the edges are straight enough", () => {
    const ring = sq(0, 0.001);
    expect(project(hp, frameAt(hp, ring[0]!, 1), ring, true, 90 / 2 ** 14 / 4, 2 ** 14 * 4096)).toHaveLength(ring.reduce((n, a, i) => { const b = ring[(i + 1) % 4]!; return n + Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (90 / 2 ** 14 / 4)); }, 0));
  });
});

describe("cells next to each other are cut at the same points", () => {
  const E = 4096, order = 10, n = 2 ** order;
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const [cx, cy] = [600, 450];
  const ll = (x: number, y: number): LL => hp.xyfToLonLat(1, (cx + x) / n, (cy + y) / n) as [number, number];
  // points on the cell edges, as "axis/line/place" in the grid of the whole face; `ends` are where a cut starts or stops
  const look = (pieces: ReturnType<typeof assignToCells>, closed: boolean, own: Set<string>) => {
    const at = new Map<string, Set<string>>(), ends: [string, string][] = [];
    for (const p of pieces) {
      const { ix, iy } = hp.cellOf(order, p.npix), cell = `${ix}/${iy}`;
      const put = (key: string) => { if (!at.has(key)) at.set(key, new Set()); at.get(key)!.add(cell); };
      for (const r of p.parts) r.forEach((v, i) => {
        for (const k of [0, 1] as const) {
          if (v[k] !== 0 && v[k] !== E) continue;
          const g = [ix * E + v[0], iy * E + v[1]] as const, key = `${k}/${g[k]}/${g[1 - k]}`;
          put(key);
          const a = r[closed ? (i + r.length - 1) % r.length : i - 1], b = r[closed ? (i + 1) % r.length : i + 1];
          const other = k ? `${ix}/${iy + (v[1] ? 1 : -1)}` : `${ix + (v[0] ? 1 : -1)}/${iy}`;
          // not cuts: a corner of the cell (a sliver without area may lie there), and an end of the line itself
          if (v[1 - k] === 0 || v[1 - k] === E || own.has(g.join("/"))) continue;
          if (closed ? (a![k] === v[k]) !== (b![k] === v[k]) : !a || !b) ends.push([key, other]);
        }
      });
    }
    return { all: ends.length, missing: ends.filter(([key, other]) => !at.get(key)!.has(other)).length };
  };
  for (const type of ["polygon", "line"] as const) it(`${type}s`, () => {
    let all = 0, missing = 0;
    for (let i = 0; i < 400; i++) {
      // around the middle of 3 x 3 cells, with points some cells away, so that rings are also cut near each cell (D18)
      const k = 3 + Math.floor(rnd() * 6), ring: LL[] = [];
      for (let j = 0; j < k; j++) { const t = (2 * Math.PI * (j + 0.2 + 0.6 * rnd())) / k, d = 0.3 + 2.5 * rnd(); ring.push(ll(0.5 + d * Math.cos(t), 0.5 + d * Math.sin(t))); }
      const own = new Set(type === "line" ? [ring[0]!, ring[k - 1]!].map((q) => hp.toFaceXY(1, ...q).map((c) => Math.round(c * n * E)).join("/")) : []);
      const r = look(assignToCells(hp, { type, coords: [ring] }, order, E, { faceCrossing: 0 }), type === "polygon", own);
      all += r.all; missing += r.missing;
    }
    expect(all).toBeGreaterThan(5000);
    expect(missing).toBe(0);
  });
});

describe("features over the edge of a face", () => {
  const E = 4096;
  const area = (r: [number, number][]) => r.reduce((a, q, i) => { const w = r[(i + 1) % r.length]!; return a + q[0] * w[1] - w[0] * q[1]; }, 0) / 2;
  const box = (w: number, s: number, e: number, n: number): LL[] => [[w, s], [e, s], [e, n], [w, n]];
  // faces have the same area on the authalic grid, so what is written must add up to the area on the ellipsoid
  const check = ([w, s, e, n]: [number, number, number, number], order: number) => {
    const st = { faceCrossing: 0 };
    const pieces = assignToCells(hp, { type: "polygon", coords: [box(w, s, e, n)] }, order, E, st);
    const units = (2 ** order * E) ** 2;
    const got = pieces.reduce((a, p) => a + p.parts.reduce((b, r) => b + area(r), 0), 0) / units;
    const want = ((e - w) / 360) * ((hp.zOf(n) - hp.zOf(s)) / 2) * 12;
    return { got, want, faces: new Set(pieces.map((p) => hp.cellOf(order, p.npix).face)).size, cells: new Set(pieces.map((p) => p.npix)).size === pieces.length, st };
  };
  const f = hp.foldLat(0)!;
  const boxes: [string, [number, number, number, number], number][] = [
    // around the corners of the faces, and across the middle of their edges
    ...[-180, -90, 0, 90].flatMap((l) => [f, -f].map((la): [string, [number, number, number, number], number] => [`corner ${l}/${la > 0 ? "N" : "S"}`, [l - 3, la - 3, l + 3, la + 3], 3])),
    ...[-135, -45, 45, 135].map((l): [string, [number, number, number, number], number] => [`corner ${l}/0`, [l - 3, -3, l + 3, 3], 4]),
    ...[-180, -90, 0, 90].flatMap((l) => [70, -70].map((la): [string, [number, number, number, number], number] => [`cap ${l}/${la}`, [l - 4, la - 4, l + 4, la + 4], 2])),
    ["over the antimeridian, beyond 180", [170, 10, 200, 60], 3],
    ["a ring round the pole", [-180, 80, 180, 85.05], 4],
    ["to the pole", [-180, 60, 180, 90], 4],
    ["the whole Mercator square", [-180, -85.05, 180, 85.05], 12]
  ];
  for (const [name, b, faces] of boxes) it(`polygon: ${name}`, () => {
    for (const order of [0, 2, 4]) {
      const r = check(b, order);
      expect(Math.abs(r.got / r.want - 1)).toBeLessThan(order ? 1e-3 : 5e-3);
      expect(r.faces).toBe(faces);
      expect(r.cells).toBe(true);
      expect(r.st.faceCrossing).toBe(1);
    }
  });
  it("lines keep their whole length", () => {
    const order = 5, u = 2 ** order * E;
    for (const [a, b] of [[[80, 50], [100, 55]], [[-10, 35], [12, 48]], [[-180, 20], [180, 20]], [[175, -60], [190, -30]], [[40, -8], [50, 9]]] as [LL, LL][]) {
      let want = 0, got = 0;
      // the length in face coordinates, step by step, each step on the face of its middle
      for (let i = 0; i < 20000; i++) {
        const at = (t: number): LL => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const p = at(i / 20000), q = at((i + 1) / 20000), m = at((i + 0.5) / 20000), face = hp.lonLatToXYF(...m).face;
        const P = hp.toFaceXY(face, ...p), Q = hp.toFaceXY(face, ...q);
        want += Math.hypot(P[0] - Q[0], P[1] - Q[1]) * u;
      }
      const st = { faceCrossing: 0 };
      for (const p of assignToCells(hp, { type: "line", coords: [[a, b]] }, order, E, st)) for (const r of p.parts) for (let i = 1; i < r.length; i++) got += Math.hypot(r[i]![0] - r[i - 1]![0], r[i]![1] - r[i - 1]![1]);
      expect(Math.abs(got / want - 1)).toBeLessThan(1e-3);
      expect(st.faceCrossing).toBe(1);
    }
  });
});
