/** Integer geometry helpers. Coordinates are "global" integers: tile index * extent + local coordinate. */
export type Pt = [number, number];

export const ptKey = (x: number, y: number): string => `${x},${y}`;

/** Twice the signed area (shoelace, numeric x right / y up). BigInt: products of 2^29 values pass 2^53. */
export function area2(ring: Pt[]): bigint {
  let a = 0n;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
    a += BigInt(p[0]) * BigInt(q[1]) - BigInt(q[0]) * BigInt(p[1]);
  }
  return a;
}

export function dedupePts(part: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of part) {
    const q = out[out.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
  }
  return out;
}

/** Drops repeated points and the closing point of a ring. */
export function prepRing(ring: Pt[]): Pt[] {
  let r = dedupePts(ring);
  if (r.length > 1 && r[0]![0] === r[r.length - 1]![0] && r[0]![1] === r[r.length - 1]![1]) r = r.slice(0, -1);
  return r;
}

export function ringBbox(ring: Pt[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

function onSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): boolean {
  return (px - ax) * (by - ay) - (py - ay) * (bx - ax) === 0 &&
    px >= Math.min(ax, bx) && px <= Math.max(ax, bx) && py >= Math.min(ay, by) && py <= Math.max(ay, by);
}

/** Point in ring, boundary counts as inside. */
export function pointInRing(px: number, py: number, ring: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (onSegment(px, py, xi, yi, xj, yj)) return true;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function onBoundary(px: number, py: number, ring: Pt[]): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (onSegment(px, py, ring[i]![0], ring[i]![1], ring[j]![0], ring[j]![1])) return true;
  }
  return false;
}

/** Is ring `a` inside ring `b`? Decided by the first vertex of `a` that is not on the boundary of `b`. */
export function ringInside(a: Pt[], b: Pt[]): boolean {
  for (const [x, y] of a) if (!onBoundary(x, y, b)) return pointInRing(x, y, b);
  return false;
}

/**
 * Orients the rings of one polygon feature: outer rings get positive area, holes negative.
 * The role of a ring is the parity of the number of other rings that contain it.
 */
export function orientRings(rings: Pt[][]): Pt[][] {
  const boxes = rings.map(ringBbox);
  return rings.map((r, i) => {
    let depth = 0;
    for (let j = 0; j < rings.length; j++) {
      if (i === j) continue;
      const bi = boxes[i]!, bj = boxes[j]!;
      if (bj[0] > bi[0] || bj[1] > bi[1] || bj[2] < bi[2] || bj[3] < bi[3]) continue;
      if (ringInside(r, rings[j]!)) depth++;
    }
    const a = area2(r);
    const wantPositive = depth % 2 === 0;
    return (a > 0n) === wantPositive ? r : [...r].reverse();
  });
}

// Intersections are computed from the segment end points in a fixed order (lowest x, then y, first), so a
// segment seen from two neighbouring tiles, in either direction, gets the same rounded point.
function ordered(a: Pt, b: Pt): [Pt, Pt] {
  return a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a];
}
export function atX(a: Pt, b: Pt, x: number): Pt {
  const [p, q] = ordered(a, b);
  return [x, Math.round(p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]))];
}
export function atY(a: Pt, b: Pt, y: number): Pt {
  const [p, q] = ordered(a, b);
  return [Math.round(p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0])), y];
}

/** Sutherland-Hodgman on the box [x0,x1] x [y0,y1] (edges inclusive). Returns null if nothing with area is left. */
export function clipRingToBox(ring: Pt[], x0: number, y0: number, x1: number, y1: number): Pt[] | null {
  const planes: { inside: (p: Pt) => boolean; cut: (a: Pt, b: Pt) => Pt }[] = [
    { inside: (p) => p[0] >= x0, cut: (a, b) => atX(a, b, x0) },
    { inside: (p) => p[0] <= x1, cut: (a, b) => atX(a, b, x1) },
    { inside: (p) => p[1] >= y0, cut: (a, b) => atY(a, b, y0) },
    { inside: (p) => p[1] <= y1, cut: (a, b) => atY(a, b, y1) }
  ];
  let pts = ring;
  for (const pl of planes) {
    if (!pts.length) break;
    const out: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const ain = pl.inside(a), bin = pl.inside(b);
      if (ain) out.push(a);
      if (ain !== bin) out.push(pl.cut(a, b));
    }
    pts = out;
  }
  pts = prepRing(pts);
  if (pts.length < 3 || area2(pts) === 0n) return null;
  return pts;
}

/** Liang-Barsky per segment; pieces that continue each other are joined. */
export function clipLineToBox(pts: Pt[], x0: number, y0: number, x1: number, y1: number): Pt[][] {
  const pieces: Pt[][] = [];
  let cur: Pt[] | null = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const reversed = !(ordered(a, b)[0] === a);
    const [p, q] = ordered(a, b);
    const dx = q[0] - p[0], dy = q[1] - p[1];
    let t0 = 0, t1 = 1, ok = true;
    for (const [pp, qq] of [[-dx, p[0] - x0], [dx, x1 - p[0]], [-dy, p[1] - y0], [dy, y1 - p[1]]] as const) {
      if (pp === 0) { if (qq < 0) { ok = false; break; } continue; }
      const t = qq / pp;
      if (pp < 0) { if (t > t1) { ok = false; break; } if (t > t0) t0 = t; }
      else { if (t < t0) { ok = false; break; } if (t < t1) t1 = t; }
    }
    if (!ok) { cur = null; continue; }
    // a clipped end is on the box edge: round the coordinate that is not fixed by the edge
    let c0: Pt = [Math.round(p[0] + t0 * dx), Math.round(p[1] + t0 * dy)];
    let c1: Pt = [Math.round(p[0] + t1 * dx), Math.round(p[1] + t1 * dy)];
    if (t0 === 0) c0 = p;
    if (t1 === 1) c1 = q;
    if (reversed) [c0, c1] = [c1, c0];
    const startsHere = reversed ? t1 === 1 : t0 === 0;
    const endsHere = reversed ? t0 === 0 : t1 === 1;
    if (c0[0] === c1[0] && c0[1] === c1[1]) { if (!endsHere) cur = null; continue; }
    if (cur && startsHere) cur.push(c1);
    else { cur = [c0, c1]; pieces.push(cur); }
    if (!endsHere) cur = null;
  }
  return pieces.map(dedupePts).filter((p) => p.length >= 2);
}
