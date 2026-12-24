/**
 * Cell assignment: geometry in lon/lat -> pieces in the extent grid of each HEALPix cell it touches.
 *
 * The feature is cut in face coordinates (where cell edges are straight lines), after its edges are
 * densified in lon/lat: no segment is longer than about 1/4 of a cell, and none is further than half a unit of the
 * extent grid from the curve that the edge is in face coordinates. A feature that reaches over a face edge is cut
 * once for every face it may touch.
 *
 * Longitudes are read as they are, on a flat map: an edge from -180 to 180 goes round the world, and a feature over the
 * antimeridian has longitudes beyond 180.
 */
import ClipperLib from "clipper-lib";
import { FACE_LON, type Healpix } from "./healpix.js";
import { atX, atY, clipRingToBox, type Pt } from "./geom.js";

export type LL = [number, number];
export interface LLGeom { type: "polygon" | "line" | "point"; coords: LL[][] }
export interface CellPiece { npix: number; type: "polygon" | "line" | "point"; parts: [number, number][][] }
/** faceCrossing: features that reach over the edge of a face */
export interface AssignStats { faceCrossing: number }

const normLon = (lon: number) => (((lon + 180) % 360) + 360) % 360 - 180;

export function densify(part: LL[], closed: boolean, maxStepDeg: number): LL[] {
  const out: LL[] = [];
  const n = part.length;
  const lim = closed ? n : n - 1;
  for (let i = 0; i < lim; i++) {
    const a = part[i]!, b = part[(i + 1) % n]!;
    out.push(a);
    const dLon = b[0] - a[0], dLat = b[1] - a[1];
    const steps = Math.ceil(Math.hypot(dLon, dLat) / maxStepDeg);
    for (let k = 1; k < steps; k++) out.push([a[0] + (dLon * k) / steps, a[1] + (dLat * k) / steps]);
  }
  if (!closed && n) out.push(part[n - 1]!);
  return out;
}

/** Largest distance allowed between a straight segment and the true curve, in units of the extent grid (under half a unit). */
const BEND_TOL = 0.4;
/**
 * Away from |z| = 2/3, a segment of L degrees is at most BEND * L^2 face widths from its curve: the second derivative of the
 * projection is below about 1.9 per rad^2, also outside the face, and 1.9 * (pi/180)^2 / 8 = 7.2e-5.
 */
const BEND = 8e-5;

/** A face and the longitude of its centre on the flat map (FACE_LON plus full turns). */
export interface Frame { face: number; lon0: number }

export function frameAt(hp: Healpix, [lon, lat]: LL, face = hp.lonLatToXYF(lon, lat).face): Frame {
  return { face, lon0: FACE_LON[face]! + 360 * Math.round((lon - FACE_LON[face]!) / 360) };
}

/** The frames that the box of a feature touches, without `first`. A face is 90 degrees wide. */
function otherFrames(hp: Healpix, coords: LL[][], first: Frame): Frame[] {
  let w = Infinity, e = -Infinity, s = Infinity, n = -Infinity;
  for (const part of coords) for (const [lon, lat] of part) { w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat); }
  const z0 = hp.zOf(s), z1 = hp.zOf(n), out: Frame[] = [];
  for (let face = 0; face < 12; face++) {
    if (face < 4 ? z1 < 0 : face < 8 ? z1 < -2 / 3 || z0 > 2 / 3 : z0 > 0) continue;
    for (let k = Math.ceil((w - 45 - FACE_LON[face]!) / 360); FACE_LON[face]! + 360 * k <= e + 45; k++) {
      const lon0 = FACE_LON[face]! + 360 * k;
      if (face !== first.face || lon0 !== first.lon0) out.push({ face, lon0 });
    }
  }
  return out;
}

function distToSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/**
 * Face coordinates of a part, with points added where its edges bend. The points of an edge depend on its two ends only,
 * so the same edge gives the same points whatever else was read. `units` is the width of the face in the extent grid.
 */
export function project(hp: Healpix, { face, lon0 }: Frame, part: LL[], closed: boolean, maxStepDeg: number, units: number): [number, number][] {
  const fold = hp.foldLat(face), tol = BEND_TOL / units;
  const at = (p: LL) => hp.frameXY(face, p[0] - lon0, p[1]);
  const out: [number, number][] = [];
  // adds what is needed between a and b (not the ends)
  const bend = (a: LL, A: [number, number], b: LL, B: [number, number], depth: number): void => {
    const dLon = b[0] - a[0], dLat = b[1] - a[1];
    const over = fold !== null && (a[1] - fold) * (b[1] - fold) < 0;
    if (!over && (dLon * dLon + dLat * dLat) * BEND <= tol) return;
    if (depth > 12) return; // never met: 22.5 degrees need 5 halvings
    const mid = (t: number): LL => [a[0] + dLon * t, a[1] + dLat * t];
    const split = (m: LL, M: [number, number]) => { bend(a, A, m, M, depth + 1); out.push(M); bend(m, M, b, B, depth + 1); };
    if (over) {
      const m: LL = [a[0] + (dLon * (fold - a[1])) / dLat, fold], M = at(m);
      if (distToSegment(M, A, B) > tol) return split(m, M);
    }
    // three points: an edge over the equator is S-shaped and meets its chord in the middle
    const m = mid(0.5), M = at(m);
    if (distToSegment(M, A, B) > tol || distToSegment(at(mid(0.25)), A, B) > tol || distToSegment(at(mid(0.75)), A, B) > tol) split(m, M);
  };
  const pts = densify(part, closed, maxStepDeg);
  const XY = pts.map(at);
  for (let i = 0; i < pts.length; i++) {
    out.push(XY[i]!);
    const j = i + 1 < pts.length ? i + 1 : closed ? 0 : -1;
    if (j >= 0) bend(pts[i]!, XY[i]!, pts[j]!, XY[j]!, 0);
  }
  return out;
}

/** Liang-Barsky chains on float coordinates. */
function clipLineF(pts: [number, number][], x0: number, y0: number, x1: number, y1: number): [number, number][][] {
  const pieces: [number, number][][] = [];
  let cur: [number, number][] = [];
  const flush = () => { if (cur.length >= 2) pieces.push(cur); cur = []; };
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i]!, [bx, by] = pts[i + 1]!;
    const dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1;
    const clip = (p: number, q: number) => {
      if (p === 0) return q >= 0;
      const t = q / p;
      if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
      return true;
    };
    if (clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay)) {
      const p1: [number, number] = [ax + t1 * dx, ay + t1 * dy];
      if (cur.length && t0 === 0) cur.push(p1);
      else { flush(); cur = [[ax + t0 * dx, ay + t0 * dy], p1]; }
      if (t1 < 1) flush();
    } else flush();
  }
  flush();
  return pieces;
}

function quantize(part: [number, number][], ix: number, iy: number, n: number, extent: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [x, y] of part) {
    const qx = Math.round((x * n - ix) * extent), qy = Math.round((y * n - iy) * extent);
    const last = out[out.length - 1];
    if (!last || last[0] !== qx || last[1] !== qy) out.push([qx, qy]);
  }
  return out;
}

const signed2 = (r: [number, number][]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) { const p = r[i]!, q = r[(i + 1) % r.length]!; a += p[0] * q[1] - q[0] * p[1]; }
  return a;
};

/**
 * Where the edges of the rings meet the cell edges, by axis and grid line. Clipper rounds its own cut points, and what it is
 * given differs from cell to cell (see `near`), so two neighbours can end one unit apart. Both then take the point from here.
 */
class CellEdgePoints {
  private lines = new Map<string, number[]>();
  private sorted = new Set<string>();
  constructor(paths: { X: number; Y: number }[][], extent: number) {
    for (const path of paths) for (let i = 0; i < path.length; i++) {
      const p = path[i]!, q = path[(i + 1) % path.length]!, a: Pt = [p.X, p.Y], b: Pt = [q.X, q.Y];
      for (const [k, at] of [[0, atX], [1, atY]] as const) {
        const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]);
        if (a[k] % extent === 0) this.add(k, a[k], a[1 - k]!);
        for (let g = (Math.floor(lo / extent) + 1) * extent; g < hi; g += extent) this.add(k, g, at(a, b, g)[1 - k]!);
      }
    }
  }
  private add(k: number, g: number, v: number): void {
    const key = `${k}/${g}`, l = this.lines.get(key);
    if (l) l.push(v); else this.lines.set(key, [v]);
  }
  /** The nearest such point on the line, if it is at most one unit away; else `v`. */
  snap(k: number, g: number, v: number): number {
    const key = `${k}/${g}`, l = this.lines.get(key);
    if (!l) return v;
    if (!this.sorted.has(key)) { l.sort((a, b) => a - b); this.sorted.add(key); }
    let lo = 0, hi = l.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (l[m]! < v) lo = m + 1; else hi = m; }
    if (l[lo] === v) return v;
    if (l[lo - 1] === v - 1) return v - 1;
    return l[lo] === v + 1 ? v + 1 : v;
  }
}

function assignPolygon(hp: Healpix, g: LLGeom, order: number, extent: number, step: number, st: AssignStats): CellPiece[] {
  const start = g.coords.find((r) => r.length >= 3);
  if (!start) return [];
  const first = frameAt(hp, start[0]!);
  const { pieces, over } = polygonOnFace(hp, g, first, order, extent, step);
  if (!over) return pieces;
  st.faceCrossing++;
  // a polygon may touch one face in two places of the flat map (a turn apart)
  return joinPieces([pieces, ...otherFrames(hp, g.coords, first).map((f) => polygonOnFace(hp, g, f, order, extent, step).pieces)].flat());
}

function joinPieces(pieces: CellPiece[]): CellPiece[] {
  const by = new Map<number, CellPiece>();
  for (const p of pieces) { const q = by.get(p.npix); if (q) q.parts.push(...p.parts); else by.set(p.npix, p); }
  return [...by.values()];
}

/** The part of a polygon on one face. `over`: it goes on outside the face. */
function polygonOnFace(hp: Healpix, g: LLGeom, frame: Frame, order: number, extent: number, step: number): { pieces: CellPiece[]; over: boolean } {
  const n = 2 ** order, face = frame.face;
  const scale = n * extent;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const paths: { X: number; Y: number }[][] = [];
  for (const ring of g.coords) {
    if (ring.length < 3) continue;
    paths.push(project(hp, frame, ring, true, step, scale).map(([x, y]) => {
      const X = Math.round(x * scale), Y = Math.round(y * scale);
      if (X < minX) minX = X; if (X > maxX) maxX = X; if (Y < minY) minY = Y; if (Y > maxY) maxY = Y;
      return { X, Y };
    }));
  }
  // outer or hole is told by the winding: the largest ring is an outer one, rings wound like it are outer too
  const areas = g.coords.filter((r) => r.length >= 3).map((r) => ringMoments(r).a);
  const outerSign = Math.sign(areas.reduce((m, a) => (Math.abs(a) > Math.abs(m) ? a : m), 0));
  const outer = areas.map((a) => Math.sign(a) === outerSign);
  const over = minX < 0 || minY < 0 || maxX > scale || maxY > scale;
  const ix0 = Math.max(0, Math.floor(minX / extent)), iy0 = Math.max(0, Math.floor(minY / extent));
  const ix1 = Math.min(n, Math.ceil(maxX / extent)), iy1 = Math.min(n, Math.ceil(maxY / extent));
  const results: CellPiece[] = [];
  const { Clipper, ClipType, PolyFillType, PolyTree, PolyType } = ClipperLib;
  const inOneCell = ix1 - ix0 <= 1 && iy1 - iy0 <= 1;
  // Clipper rounds with every vertex it is given: a ring far away would change thin slivers inside the cell. So it
  // is only given what is near the cell, and the same cell comes out however much of the feature was read.
  const boxed = paths.map((path) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { X, Y } of path) { if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
    return { path, x0, y0, x1, y1 };
  });
  const margin = extent / 4;
  let edgePoints: CellEdgePoints | undefined;
  const near = (x0: number, y0: number, x1: number, y1: number) => {
    const out: { X: number; Y: number }[][] = [];
    for (const b of boxed) {
      if (b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1) continue;
      if (b.x0 >= x0 && b.x1 <= x1 && b.y0 >= y0 && b.y1 <= y1) { out.push(b.path); continue; }
      const cut = clipRingToBox(b.path.map(({ X, Y }): Pt => [X, Y]), x0, y0, x1, y1);
      if (cut) out.push(cut.map(([X, Y]) => ({ X, Y })));
    }
    return out;
  };
  for (let ix = ix0; ix < ix1; ix++) for (let iy = iy0; iy < iy1; iy++) {
    const x0 = ix * extent, y0 = iy * extent;
    let rings: [number, number][][];
    if (inOneCell && minX >= x0 && maxX <= x0 + extent && minY >= y0 && maxY <= y0 + extent) {
      // a feature may have several outer rings (a multipolygon), each followed by its holes
      rings = [];
      let outerKept = false;
      for (const [i, p] of paths.entries()) {
        const r: [number, number][] = [];
        for (const { X, Y } of p) {
          const l = r[r.length - 1];
          if (!l || l[0] !== X - x0 || l[1] !== Y - y0) r.push([X - x0, Y - y0]);
        }
        if (r.length > 1 && r[0]![0] === r[r.length - 1]![0] && r[0]![1] === r[r.length - 1]![1]) r.pop();
        const ok = r.length >= 3 && signed2(r) !== 0;
        if (outer[i]) outerKept = ok;
        // the holes of an outer ring that collapsed go with it, so they do not move to the ring before it
        if (ok && outerKept) rings.push((signed2(r) > 0) === outer[i] ? r : r.reverse());
      }
    } else {
      const rect = [{ X: x0, Y: y0 }, { X: x0 + extent, Y: y0 }, { X: x0 + extent, Y: y0 + extent }, { X: x0, Y: y0 + extent }];
      const c = new Clipper(Clipper.ioStrictlySimple);
      const subject = near(x0 - margin, y0 - margin, x0 + extent + margin, y0 + extent + margin);
      if (!subject.length || !c.AddPaths(subject, PolyType.ptSubject, true)) continue;
      c.AddPath(rect, PolyType.ptClip, true);
      const tree = new PolyTree();
      c.Execute(ClipType.ctIntersection, tree, PolyFillType.pftEvenOdd, PolyFillType.pftNonZero);
      rings = [];
      for (const { outer, holes } of ClipperLib.JS.PolyTreeToExPolygons(tree) as { outer: { X: number; Y: number }[]; holes: { X: number; Y: number }[][] }[]) {
        for (const [i, path] of [outer, ...holes].entries()) {
          edgePoints ??= new CellEdgePoints(paths, extent);
          const r: [number, number][] = [];
          for (let { X, Y } of path) {
            const onX = (X - x0) % extent === 0, onY = (Y - y0) % extent === 0;
            if (onX && !onY) Y = edgePoints.snap(0, X, Y); else if (onY && !onX) X = edgePoints.snap(1, Y, X);
            const l = r[r.length - 1];
            if (!l || l[0] !== X - x0 || l[1] !== Y - y0) r.push([X - x0, Y - y0]);
          }
          if (r.length > 1 && r[0]![0] === r[r.length - 1]![0] && r[0]![1] === r[r.length - 1]![1]) r.pop();
          if (r.length < 3) { if (i === 0) break; continue; }
          rings.push(r);
          // outer rings positive, holes negative, as the first ring of each group says
          if ((signed2(r) > 0) !== (i === 0)) r.reverse();
        }
      }
    }
    const kept = rings.filter((r) => r.length >= 3 && signed2(r) !== 0);
    if (kept.length) results.push({ npix: hp.nestOf(order, face, ix, iy), type: "polygon", parts: kept });
  }
  return { pieces: results, over };
}

/** Area and area-weighted centroid of one ring, relative to its first vertex (keeps precision at small sizes). */
function ringMoments(r: LL[]): { a: number; x: number; y: number } {
  const [ox, oy] = r[0]!;
  let a = 0, x = 0, y = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i]!, q = r[(i + 1) % r.length]!;
    const px = p[0] - ox, py = p[1] - oy, qx = q[0] - ox, qy = q[1] - oy;
    const c = px * qy - qx * py;
    a += c; x += (px + qx) * c; y += (py + qy) * c;
  }
  return { a, x, y };
}

/**
 * Buildings are never cut (ET SPEC 5): each outer ring with its holes goes whole to the one cell that holds the
 * area-weighted centroid of its footprint. Coordinates may then lie outside 0..extent.
 */
export function assignWhole(hp: Healpix, g: LLGeom, order: number, extent: number): CellPiece[] {
  const n = 2 ** order, step = 90 / n / 4;
  // group rings: a ring wound like the first one starts a new polygon, the other way is a hole of the current one
  const polys: LL[][][] = [];
  let outerSign = 0;
  for (const ring of g.coords) {
    if (ring.length < 3) continue;
    const sign = Math.sign(ringMoments(ring).a);
    if (!sign) continue;
    if (!outerSign) outerSign = sign;
    if (sign === outerSign) polys.push([ring]); else polys[polys.length - 1]?.push(ring);
  }
  const res: CellPiece[] = [];
  for (const rings of polys) {
    const [ox, oy] = rings[0]![0]!;
    let a = 0, x = 0, y = 0;
    for (const r of rings) {
      const m = ringMoments(r), [rx, ry] = r[0]!;
      // move the ring's moments to the common origin
      a += m.a; x += m.x + 3 * m.a * (rx - ox); y += m.y + 3 * m.a * (ry - oy);
    }
    if (!a) continue;
    const centre: LL = [ox + x / (3 * a), oy + y / (3 * a)];
    const c = hp.lonLatToXYF(normLon(centre[0]), centre[1]), frame = frameAt(hp, centre, c.face);
    const ix = Math.min(n - 1, Math.floor(c.x * n)), iy = Math.min(n - 1, Math.floor(c.y * n));
    const parts: [number, number][][] = [];
    for (const [i, ring] of rings.entries()) {
      const q = quantize(project(hp, frame, ring, true, step, n * extent), ix, iy, n, extent);
      if (q.length > 1 && q[0]![0] === q[q.length - 1]![0] && q[0]![1] === q[q.length - 1]![1]) q.pop();
      if (q.length < 3 || signed2(q) === 0) { if (i === 0) break; continue; }
      parts.push((signed2(q) > 0) === (i === 0) ? q : q.reverse());
    }
    if (parts.length) res.push({ npix: hp.nestOf(order, c.face, ix, iy), type: "polygon", parts });
  }
  return res;
}

export function assignToCells(hp: Healpix, g: LLGeom, order: number, extent: number, st: AssignStats): CellPiece[] {
  const n = 2 ** order;
  const step = 90 / n / 4;
  if (g.type === "polygon") return assignPolygon(hp, g, order, extent, step, st);
  const res = new Map<number, [number, number][][]>();
  const add = (npix: number, part: [number, number][]) => {
    if (!res.has(npix)) res.set(npix, []);
    res.get(npix)!.push(part);
  };
  if (g.type === "point") {
    for (const part of g.coords) for (const [lon, lat] of part) {
      const { face, x, y } = hp.lonLatToXYF(lon, lat);
      const ix = Math.min(n - 1, Math.floor(x * n)), iy = Math.min(n - 1, Math.floor(y * n));
      const q = quantize([[x, y]], ix, iy, n, extent);
      if (q.length) add(hp.nestOf(order, face, ix, iy), q);
    }
  } else {
    for (const part of g.coords) {
      if (part.length < 2) continue;
      const first = frameAt(hp, part[0]!);
      const onFace = (frame: Frame): boolean => {
        const xy = project(hp, frame, part, false, step, n * extent);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const [x, y] of xy) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
        const ix0 = Math.max(0, Math.floor(minX * n)), ix1 = Math.min(n - 1, Math.floor(maxX * n));
        const iy0 = Math.max(0, Math.floor(minY * n)), iy1 = Math.min(n - 1, Math.floor(maxY * n));
        for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) {
          for (const piece of clipLineF(xy, ix / n, iy / n, (ix + 1) / n, (iy + 1) / n)) {
            const q = quantize(piece, ix, iy, n, extent);
            if (q.length >= 2) add(hp.nestOf(order, frame.face, ix, iy), q);
          }
        }
        return minX < 0 || minY < 0 || maxX >= 1 || maxY >= 1;
      };
      if (onFace(first)) {
        st.faceCrossing++;
        for (const f of otherFrames(hp, [part], first)) onFace(f);
      }
    }
  }
  return [...res].map(([npix, parts]) => ({ npix, type: g.type, parts }));
}
