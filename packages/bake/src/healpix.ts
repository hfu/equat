/**
 * HEALPix NESTED math for EqualTiles, written from the projection of Gorski et al. 2005
 * and ET SPEC sections 2-4 (no code copied).
 *
 * The HEALPix plane is measured in units of 45 degrees: u = x_h / (pi/4), v = y_h / (pi/4).
 * Equatorial belt (|z| <= 2/3):  u = lon / 45,  v = 1.5 z.
 * Polar caps (|z| > 2/3):        v = sign(z) * (2 - sqrt(3 (1 - |z|))) = sign(z) * sigma,
 *                                u = u_c + (lon - lon_c) / 45 * (2 - sigma).
 * The 12 base faces are diamonds |u - u_c| + |v - v_c| <= 1 with centres
 *   north faces 0-3: v_c = 1,  u_c = 1, 3, 5, 7   (lon 45, 135, -135, -45)
 *   equatorial 4-7:  v_c = 0,  u_c = 0, 2, 4, 6   (lon 0, 90, 180, -90)
 *   south faces 8-11: v_c = -1, u_c = 1, 3, 5, 7
 * Face coordinates (ET SPEC 3): x = (du + dv + 1) / 2, y = (dv - du + 1) / 2, with (du, dv) relative to the centre.
 * z is sin of the authalic latitude (ET SPEC 2). "geodetic" uses the latitude as it is: for files made before that rule,
 * and to compare with healpy, which works on a sphere. No bundle is made with it.
 */
import { deinterleave, interleave } from "@equat/core";

export type LatitudeType = "authalic" | "geodetic";
export type Ellipsoid = "WGS84" | "GRS80";

const E2: Record<Ellipsoid, number> = { WGS84: 0.00669437999014, GRS80: 0.00669438002290 };
const D2R = Math.PI / 180;

/** Face centre longitude (degrees). Faces 0-3 and 8-11 sit between the equatorial faces 4-7. */
export const FACE_LON = [45, 135, -135, -45, 0, 90, 180, -90, 45, 135, -135, -45];
const FACE_V = [1, 1, 1, 1, 0, 0, 0, 0, -1, -1, -1, -1];
const normLon = (lon: number): number => {
  const l = (((lon + 180) % 360) + 360) % 360 - 180;
  return l === 180 ? -180 : l;
};

export interface XYF {
  face: number;
  x: number;
  y: number;
}

export class Healpix {
  private readonly e2: number;
  private readonly e: number;
  private readonly qp: number;
  private readonly foldN: number;

  constructor(public readonly lat: LatitudeType = "authalic", public readonly ellipsoid: Ellipsoid = "WGS84") {
    if (lat !== "authalic" && lat !== "geodetic") throw new Error(`unknown lat "${lat}": use authalic or geodetic`);
    if (!Object.hasOwn(E2, ellipsoid)) throw new Error(`unknown ellipsoid "${ellipsoid}": use WGS84 or GRS80`);
    this.e2 = E2[ellipsoid];
    this.e = Math.sqrt(this.e2);
    this.qp = this.q(Math.PI / 2);
    this.foldN = this.latOf(2 / 3);
  }

  private q(phi: number): number {
    const s = Math.sin(phi), e = this.e;
    return (1 - this.e2) * (s / (1 - this.e2 * s * s) + Math.atanh(e * s) / e);
  }

  /** z = sin(latitude used by the grid) for a geodetic latitude in degrees. */
  zOf(latDeg: number): number {
    if (this.lat === "geodetic") return Math.sin(latDeg * D2R);
    if (latDeg >= 90) return 1;
    if (latDeg <= -90) return -1;
    return this.q(latDeg * D2R) / this.qp;
  }

  /** Inverse of zOf: geodetic latitude in degrees. */
  latOf(z: number): number {
    z = Math.max(-1, Math.min(1, z));
    if (this.lat === "geodetic") return Math.asin(z) / D2R;
    if (Math.abs(z) === 1) return z * 90;
    const target = z * this.qp, e2 = this.e2;
    let phi = Math.asin(z);
    for (let i = 0; i < 12; i++) {
      const s = Math.sin(phi), c = Math.cos(phi), w = 1 - e2 * s * s;
      const dq = (2 * (1 - e2) * c) / (w * w);
      const step = (this.q(phi) - target) / dq;
      phi -= step;
      if (Math.abs(step) < 1e-15) break;
    }
    return phi / D2R;
  }

  /** Geodetic latitude where the formula of a face changes (|z| = 2/3) and a line gets a corner; null for the equatorial faces. */
  foldLat(face: number): number | null {
    return face < 4 ? this.foldN : face < 8 ? null : -this.foldN;
  }

  /**
   * Face coordinates of a point in the frame of `face`. Inside the face they are in [0,1);
   * outside they extend the same formulas past the square (used to cut features that reach over a cell edge).
   */
  toFaceXY(face: number, lon: number, lat: number): [number, number] {
    return this.frameXY(face, normLon(lon - FACE_LON[face]!), lat);
  }

  /** The same, from the longitude relative to the face centre, which may be beyond 180 degrees: a long feature has no jump. */
  frameXY(face: number, dl: number, lat: number): [number, number] {
    const z = this.zOf(lat);
    let s: number, d: number;
    if (face < 4) {
      if (z <= 2 / 3) { s = 1.5 * z; d = dl / 45; }
      else { s = 2 - Math.sqrt(3 * (1 - z)); d = (dl / 45) * (2 - s); }
    } else if (face < 8) {
      s = 1 + 1.5 * z; d = dl / 45;
    } else if (z >= -2 / 3) { s = 2 + 1.5 * z; d = dl / 45; }
    else { s = Math.sqrt(3 * (1 + z)); d = (dl / 45) * s; }
    return [(s + d) / 2, (s - d) / 2];
  }

  /** The face that contains the point (half-open squares, so each point has exactly one face). */
  lonLatToXYF(lon: number, lat: number): XYF {
    const l = normLon(lon);
    const north = this.zOf(lat) > 0;
    const mod4 = (n: number) => ((n % 4) + 4) % 4;
    const cand = [4 + mod4(Math.round(l / 90)), (north ? 0 : 8) + mod4(Math.floor(l / 90))];
    for (let f = 0; f < 12; f++) cand.push(f);
    let best = cand[0]!, bestViol = Infinity, bx = 0, by = 0;
    for (const f of cand) {
      const [x, y] = this.toFaceXY(f, l, lat);
      if (x >= 0 && x < 1 && y >= 0 && y < 1) return { face: f, x, y };
      const viol = Math.max(-x, x - 1, -y, y - 1);
      if (viol < bestViol) { bestViol = viol; best = f; bx = x; by = y; }
    }
    // Only reached on rounding at an edge: clamp into the nearest face.
    return { face: best, x: Math.min(Math.max(bx, 0), 1 - 1e-12), y: Math.min(Math.max(by, 0), 1 - 1e-12) };
  }

  /** Face coordinates -> [lon, lat] in degrees (lat is geodetic). */
  xyfToLonLat(face: number, x: number, y: number, out: number[] = [0, 0]): number[] {
    const s = x + y, d = x - y;
    let z: number, lon: number;
    if (face < 4) {
      if (s <= 1) { z = (2 / 3) * s; lon = FACE_LON[face]! + 45 * d; }
      else { z = 1 - ((2 - s) * (2 - s)) / 3; lon = s >= 2 ? FACE_LON[face]! : FACE_LON[face]! + (45 * d) / (2 - s); }
    } else if (face < 8) {
      z = (2 / 3) * (s - 1); lon = FACE_LON[face]! + 45 * d;
    } else if (s >= 1) { z = (2 / 3) * (s - 2); lon = FACE_LON[face]! + 45 * d; }
    else { z = -1 + (s * s) / 3; lon = s <= 0 ? FACE_LON[face]! : FACE_LON[face]! + (45 * d) / s; }
    out[0] = Math.abs(z) >= 1 ? 0 : normLon(lon);
    out[1] = this.latOf(z);
    return out;
  }

  nestOf(order: number, face: number, ix: number, iy: number): number {
    return face * 4 ** order + interleave(ix, iy);
  }

  cellOf(order: number, npix: number): { face: number; ix: number; iy: number } {
    const per = 4 ** order;
    const face = Math.floor(npix / per);
    const [ix, iy] = deinterleave(npix - face * per);
    return { face, ix, iy };
  }

  lonLatToNest(lon: number, lat: number, order: number): number {
    const { face, x, y } = this.lonLatToXYF(lon, lat);
    const n = 2 ** order;
    return this.nestOf(order, face, Math.min(n - 1, Math.floor(x * n)), Math.min(n - 1, Math.floor(y * n)));
  }

  /** Corners and edge points of a cell as [lon, lat], counter-clockwise from the south corner, `steps` points per edge. */
  boundary(order: number, npix: number, steps = 1): [number, number][] {
    const { face, ix, iy } = this.cellOf(order, npix);
    const n = 2 ** order;
    const pts: [number, number][] = [];
    const at = (x: number, y: number) => { const p = this.xyfToLonLat(face, x / n, y / n); pts.push([p[0]!, p[1]!]); };
    for (let k = 0; k < steps; k++) at(ix + k / steps, iy);
    for (let k = 0; k < steps; k++) at(ix + 1, iy + k / steps);
    for (let k = 0; k < steps; k++) at(ix + 1 - k / steps, iy + 1);
    for (let k = 0; k < steps; k++) at(ix, iy + 1 - k / steps);
    return pts;
  }

  /** lon/lat of the point (qx, qy) in a cell's extent grid. */
  tilePointLonLat(order: number, npix: number, qx: number, qy: number, extent: number): number[] {
    const { face, ix, iy } = this.cellOf(order, npix);
    const n = 2 ** order;
    return this.xyfToLonLat(face, (ix + qx / extent) / n, (iy + qy / extent) / n);
  }
}

export type BBox = [number, number, number, number];

/**
 * Cells of `order` that touch a lon/lat box (the box must not cross the antimeridian).
 * Candidates come from points of the box and its edge; a cell is kept when its outline and the box meet.
 */
export function cellsInBbox(hp: Healpix, [w, s, e, n]: BBox, order: number): number[] {
  const cellDeg = 90 / 2 ** order;
  const dLat = cellDeg * 0.25;
  const midLat = Math.min(89, Math.max(-89, (s + n) / 2));
  const dLon = (cellDeg * 0.25) / Math.max(0.05, Math.cos(midLat * D2R));
  const cand = new Set<number>();
  const edge = new Set<number>();
  for (let lat = s; lat <= n + 1e-12; lat += dLat) for (let lon = w; lon <= e + 1e-12; lon += dLon) cand.add(hp.lonLatToNest(lon, Math.min(lat, n), order));
  for (let lon = w; lon <= e + 1e-12; lon += dLon / 4) { edge.add(hp.lonLatToNest(Math.min(lon, e), s, order)); edge.add(hp.lonLatToNest(Math.min(lon, e), n, order)); }
  for (let lat = s; lat <= n + 1e-12; lat += dLat / 4) { edge.add(hp.lonLatToNest(w, Math.min(lat, n), order)); edge.add(hp.lonLatToNest(e, Math.min(lat, n), order)); }
  for (const c of edge) cand.add(c);
  return [...cand].sort((a, b) => a - b);
}

/**
 * The same cells as `cellsInBbox`, in blocks of rows of the sampling grid, so that no Set has to hold all cells of a big box
 * (a Set stops at about 16.7 million entries). Every cell is in exactly one block; the cells of a block are sorted.
 * `rowsPerBlock` is at least 8 (a cell is 4 sample rows high, so a cell can only show up in two blocks next to each other).
 */
export function* cellBlocksInBbox(hp: Healpix, [w, s, e, n]: BBox, order: number, rowsPerBlock?: number): Generator<number[]> {
  const cellDeg = 90 / 2 ** order;
  const dLat = cellDeg * 0.25;
  const midLat = Math.min(89, Math.max(-89, (s + n) / 2));
  const dLon = (cellDeg * 0.25) / Math.max(0.05, Math.cos(midLat * D2R));
  const nLon = Math.floor((e - w) / dLon + 1e-9) + 1;
  const rows = Math.max(8, rowsPerBlock ?? Math.floor(4_000_000 / Math.max(1, nLon)));
  const edge = new Set<number>();
  for (let lon = w; lon <= e + 1e-12; lon += dLon / 4) { edge.add(hp.lonLatToNest(Math.min(lon, e), s, order)); edge.add(hp.lonLatToNest(Math.min(lon, e), n, order)); }
  for (let lat = s; lat <= n + 1e-12; lat += dLat / 4) { edge.add(hp.lonLatToNest(w, Math.min(lat, n), order)); edge.add(hp.lonLatToNest(e, Math.min(lat, n), order)); }
  let prev = new Set<number>();
  let first = true;
  for (let lat = s; lat <= n + 1e-12; ) {
    const cur = new Set<number>();
    for (let r = 0; r < rows && lat <= n + 1e-12; r++, lat += dLat) for (let lon = w; lon <= e + 1e-12; lon += dLon) cur.add(hp.lonLatToNest(lon, Math.min(lat, n), order));
    const out: number[] = [];
    // the cells of the box edge come out once, in the first block, whether or not that block has them
    for (const c of cur) if (!prev.has(c) && (first || !edge.has(c))) out.push(c);
    if (first) { for (const c of edge) if (!cur.has(c)) out.push(c); first = false; }
    prev = cur;
    if (out.length) yield out.sort((a, b) => a - b);
  }
}
