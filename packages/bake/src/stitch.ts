/**
 * Joining the pieces of a feature that a source tile boundary cut.
 *
 * Every source copy of a feature is first clipped to the core of its own tile. Pieces that met at a tile
 * boundary share edges on that boundary, with opposite directions. Polygons: those edges cancel, and the
 * rest is walked into rings again. Lines: pieces join where exactly two pieces end on a boundary at the
 * same point. Points: copies are dropped. Nothing joins unless it matches exactly.
 */
import { area2, dedupePts, pointInRing, ptKey, ringBbox, type Pt } from "./geom.js";

export interface StitchStats {
  cancelledSeamEdges: number;
  bridgeCancelled: number;
  failedGroups: number;
  failedFragments: number;
  orphanHoles: number;
  joinedPolygons: number;
  lineMerges: number;
  joinedLines: number;
  dedupedLineParts: number;
  unmatchedLineEnds: number;
  dedupedPoints: number;
  /** seam edges left over inside the fetched range */
  uncancelledSeamInternal: number;
  /** seam edges left over on the outer edge of the fetched range (cannot match, nothing was fetched there) */
  uncancelledSeamRangeEdge: number;
  failedSamples: { layer: string; props: unknown; fragments: number; reason: string }[];
}

export const newStitchStats = (): StitchStats => ({
  cancelledSeamEdges: 0, bridgeCancelled: 0, failedGroups: 0, failedFragments: 0, orphanHoles: 0,
  joinedPolygons: 0, lineMerges: 0, joinedLines: 0, dedupedLineParts: 0, unmatchedLineEnds: 0,
  dedupedPoints: 0, uncancelledSeamInternal: 0, uncancelledSeamRangeEdge: 0, failedSamples: []
});

export interface StitchCtx {
  /** source tile extent: boundaries lie at multiples of it */
  extent: number;
  /** [x0, y0, x1, y1] of the fetched range in global coordinates */
  range: [number, number, number, number];
  layer: string;
}

export interface PolyFragment { rings: Pt[][]; id?: number }
export interface PolyOut { rings: Pt[][]; fragCount: number; id?: number }

/** The lowest id among joined pieces: it does not depend on the order in which the pieces came. */
const lowestId = (ids: (number | undefined)[]): number | undefined =>
  ids.reduce<number | undefined>((a, b) => (b === undefined ? a : a === undefined || b < a ? b : a), undefined);

const isSeam = (a: Pt, b: Pt, e: number): boolean =>
  (a[0] === b[0] && a[0] % e === 0) || (a[1] === b[1] && a[1] % e === 0);

export function countSeamEdges(rings: Pt[][], e: number): number {
  let n = 0;
  for (const r of rings) for (let i = 0; i < r.length; i++) if (isSeam(r[i]!, r[(i + 1) % r.length]!, e)) n++;
  return n;
}

interface Edge { a: Pt; b: Pt; frag: number; dead: boolean }

export function stitchPolygons(frags: PolyFragment[], st: StitchStats, ctx: StitchCtx, props: unknown): PolyOut[] {
  const e = ctx.extent;
  const out: PolyOut[] = [];
  const boundary: PolyFragment[] = [];
  for (const f of frags) {
    if (countSeamEdges(f.rings, e) > 0) boundary.push(f);
    else out.push({ rings: f.rings, fragCount: 1, id: f.id });
  }
  if (!boundary.length) return out;

  // vertices on each boundary line: a long seam edge of one piece is split at them, so it can meet the short
  // edges of the neighbour
  const onV = new Map<number, Set<number>>(), onH = new Map<number, Set<number>>();
  for (const f of boundary) for (const r of f.rings) for (const [x, y] of r) {
    if (x % e === 0) { if (!onV.has(x)) onV.set(x, new Set()); onV.get(x)!.add(y); }
    if (y % e === 0) { if (!onH.has(y)) onH.set(y, new Set()); onH.get(y)!.add(x); }
  }
  const split = (a: Pt, b: Pt): Pt[] => {
    const pts: Pt[] = [a];
    if (isSeam(a, b, e)) {
      if (a[0] === b[0]) {
        const lo = Math.min(a[1], b[1]), hi = Math.max(a[1], b[1]);
        const ys = [...(onV.get(a[0]) ?? [])].filter((y) => y > lo && y < hi).sort((p, q) => p - q);
        if (a[1] > b[1]) ys.reverse();
        for (const y of ys) pts.push([a[0], y]);
      } else {
        const lo = Math.min(a[0], b[0]), hi = Math.max(a[0], b[0]);
        const xs = [...(onH.get(a[1]) ?? [])].filter((x) => x > lo && x < hi).sort((p, q) => p - q);
        if (a[0] > b[0]) xs.reverse();
        for (const x of xs) pts.push([x, a[1]]);
      }
    }
    pts.push(b);
    return pts;
  };

  // Cancel opposite seam edges. Edges from one piece that cancel each other are the "bridges" Sutherland-Hodgman
  // leaves along the clip line; edges from two pieces that cancel tie the pieces together.
  const parent = boundary.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const edges: Edge[] = [];
  const open = new Map<string, Edge[]>();
  const fragArea = boundary.map(() => 0n);
  boundary.forEach((f, fi) => {
    for (const ring of f.rings) {
      fragArea[fi]! += area2(ring);
      for (let i = 0; i < ring.length; i++) {
        const pts = split(ring[i]!, ring[(i + 1) % ring.length]!);
        for (let k = 0; k + 1 < pts.length; k++) {
          const ed: Edge = { a: pts[k]!, b: pts[k + 1]!, frag: fi, dead: false };
          edges.push(ed);
          if (!isSeam(ed.a, ed.b, e)) continue;
          const rev = open.get(`${ed.b[0]},${ed.b[1]},${ed.a[0]},${ed.a[1]}`);
          const partner = rev?.pop();
          if (partner) {
            partner.dead = ed.dead = true;
            if (partner.frag === fi) st.bridgeCancelled++;
            else { st.cancelledSeamEdges++; union(fi, partner.frag); }
          } else {
            const k2 = `${ed.a[0]},${ed.a[1]},${ed.b[0]},${ed.b[1]}`;
            if (!open.has(k2)) open.set(k2, []);
            open.get(k2)!.push(ed);
          }
        }
      }
    }
  });
  const live = edges.filter((x) => !x.dead);
  const [rx0, ry0, rx1, ry1] = ctx.range;
  for (const ed of live) {
    if (!isSeam(ed.a, ed.b, e)) continue;
    const onRange = ed.a[0] === ed.b[0] ? ed.a[0] === rx0 || ed.a[0] === rx1 : ed.a[1] === ry0 || ed.a[1] === ry1;
    if (onRange) st.uncancelledSeamRangeEdge++; else st.uncancelledSeamInternal++;
  }

  const comps = new Map<number, { frags: number[]; edges: Edge[] }>();
  boundary.forEach((_, fi) => {
    const r = find(fi);
    if (!comps.has(r)) comps.set(r, { frags: [], edges: [] });
    comps.get(r)!.frags.push(fi);
  });
  for (const ed of live) comps.get(find(ed.frag))!.edges.push(ed);

  for (const comp of comps.values()) {
    const fail = (reason: string) => {
      st.failedGroups++;
      st.failedFragments += comp.frags.length;
      if (st.failedSamples.length < 8) st.failedSamples.push({ layer: ctx.layer, props, fragments: comp.frags.length, reason });
      // keep the pieces as they are: losing a feature is worse than leaving a seam, and the stats say how often
      for (const fi of comp.frags) out.push({ rings: boundary[fi]!.rings, fragCount: 1, id: boundary[fi]!.id });
    };
    const ce = comp.edges;
    const adj = new Map<string, number[]>();
    ce.forEach((ed, i) => {
      const k = ptKey(ed.a[0], ed.a[1]);
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k)!.push(i);
    });
    const ang = ce.map((ed) => Math.atan2(ed.b[1] - ed.a[1], ed.b[0] - ed.a[0]));
    const used = ce.map(() => false);
    const rings: { pts: Pt[]; frags: Set<number> }[] = [];
    let bad: string | null = null;
    for (let s = 0; s < ce.length && !bad; s++) {
      if (used[s]) continue;
      const start = ce[s]!.a;
      const pts: Pt[] = [start];
      const fs = new Set<number>();
      let cur = s;
      for (;;) {
        used[cur] = true;
        const ed = ce[cur]!;
        fs.add(ed.frag);
        pts.push(ed.b);
        if (ed.b[0] === start[0] && ed.b[1] === start[1]) break;
        const nexts = (adj.get(ptKey(ed.b[0], ed.b[1])) ?? []).filter((i) => !used[i]);
        if (!nexts.length) { bad = "walk"; break; }
        if (nexts.length === 1) { cur = nexts[0]!; continue; }
        // several ways out (rings touching at a point): turn clockwise from the way back, which keeps each ring tight
        const back = Math.atan2(ed.a[1] - ed.b[1], ed.a[0] - ed.b[0]);
        let best = nexts[0]!, bestD = Infinity;
        for (const i of nexts) {
          let d = back - ang[i]!;
          while (d <= 0) d += 2 * Math.PI;
          while (d > 2 * Math.PI) d -= 2 * Math.PI;
          if (d < bestD) { bestD = d; best = i; }
        }
        cur = best;
      }
      if (!bad) {
        pts.pop();
        // a ring of fewer than 3 points has no area (a spike that goes and comes back): leave it out and go on,
        // so one bad source ring does not keep the whole joined group in pieces
        if (pts.length >= 3) rings.push({ pts, frags: fs });
      }
    }
    if (!bad) {
      let before = 0n, after = 0n;
      for (const fi of comp.frags) before += fragArea[fi]!;
      for (const r of rings) after += area2(r.pts);
      if (before !== after) bad = "area";
    }
    if (bad) { fail(bad); continue; }

    // rings -> polygons: positive area = outer, negative = hole (inside the smallest outer that holds it)
    const outers = rings.filter((r) => area2(r.pts) > 0n);
    const holes = rings.filter((r) => area2(r.pts) < 0n);
    const feats = outers.map((o) => ({ rings: [o.pts], frags: new Set(o.frags) }));
    const boxes = outers.map((o) => ringBbox(o.pts));
    for (const h of holes) {
      const [hx0, hy0, hx1, hy1] = ringBbox(h.pts);
      let best = -1, bestArea = Infinity;
      for (let i = 0; i < outers.length; i++) {
        const [ox0, oy0, ox1, oy1] = boxes[i]!;
        if (ox0 > hx0 || oy0 > hy0 || ox1 < hx1 || oy1 < hy1) continue;
        if (!h.pts.some(([x, y]) => pointInRing(x, y, outers[i]!.pts))) continue;
        const a = (ox1 - ox0) * (oy1 - oy0);
        if (a < bestArea) { bestArea = a; best = i; }
      }
      if (best < 0) { st.orphanHoles++; continue; }
      feats[best]!.rings.push(h.pts);
      for (const f of h.frags) feats[best]!.frags.add(f);
    }
    for (const f of feats) {
      if (f.frags.size >= 2) st.joinedPolygons++;
      out.push({ rings: f.rings, fragCount: f.frags.size, id: lowestId([...f.frags].map((i) => boundary[i]!.id)) });
    }
  }
  return out;
}

export interface LinePart { pts: Pt[]; id?: number }
export interface LineOut { pts: Pt[]; fragCount: number; id?: number }

export function stitchLines(partsIn: LinePart[], st: StitchStats, ctx: StitchCtx): LineOut[] {
  const e = ctx.extent;
  const seen = new Set<string>();
  const parts: { pts: Pt[]; fragCount: number; used: boolean; closed: boolean; id?: number }[] = [];
  for (const p of partsIn) {
    const k1 = JSON.stringify(p.pts), k2 = JSON.stringify([...p.pts].reverse());
    if (seen.has(k1) || seen.has(k2)) { st.dedupedLineParts++; continue; }
    seen.add(k1);
    parts.push({ pts: p.pts, fragCount: 1, used: false, closed: false, id: p.id });
  }
  const onBoundary = (p: Pt) => p[0] % e === 0 || p[1] % e === 0;
  const ends = new Map<string, { idx: number; end: 0 | 1 }[]>();
  parts.forEach((p, idx) => {
    if (p.pts.length < 2) return;
    const first = p.pts[0]!, last = p.pts[p.pts.length - 1]!;
    if (first[0] === last[0] && first[1] === last[1]) { p.closed = true; return; }
    ([[first, 0], [last, 1]] as [Pt, 0 | 1][]).forEach(([pt, end]) => {
      const k = ptKey(pt[0], pt[1]);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k)!.push({ idx, end });
    });
  });
  for (const [k, list] of ends) {
    const [x, y] = k.split(",").map(Number) as [number, number];
    if ((x % e === 0 || y % e === 0) && list.length === 1) st.unmatchedLineEnds++;
  }
  const partner = (ref: { idx: number; end: 0 | 1 }) => {
    const p = parts[ref.idx]!;
    const pt = ref.end === 0 ? p.pts[0]! : p.pts[p.pts.length - 1]!;
    if (!onBoundary(pt)) return null;
    const list = ends.get(ptKey(pt[0], pt[1])) ?? [];
    if (list.length !== 2) return null;
    const other = list.find((x) => x.idx !== ref.idx);
    return other && !parts[other.idx]!.used ? other : null;
  };
  const out: LineOut[] = [];
  parts.forEach((p, idx) => {
    if (p.used) return;
    p.used = true;
    if (p.closed || p.pts.length < 2) { out.push({ pts: p.pts, fragCount: 1, id: p.id }); return; }
    let chain = p.pts, n = 1, id = p.id;
    let tail: { idx: number; end: 0 | 1 } = { idx, end: 1 }, head: { idx: number; end: 0 | 1 } = { idx, end: 0 };
    for (let o = partner(tail); o; o = partner(tail)) {
      const q = parts[o.idx]!;
      q.used = true;
      chain = chain.concat((o.end === 0 ? q.pts : [...q.pts].reverse()).slice(1));
      n++; st.lineMerges++;
      id = lowestId([id, q.id]);
      tail = { idx: o.idx, end: (1 - o.end) as 0 | 1 };
    }
    for (let o = partner(head); o; o = partner(head)) {
      const q = parts[o.idx]!;
      q.used = true;
      chain = (o.end === 1 ? q.pts : [...q.pts].reverse()).slice(0, -1).concat(chain);
      n++; st.lineMerges++;
      id = lowestId([id, q.id]);
      head = { idx: o.idx, end: (1 - o.end) as 0 | 1 };
    }
    if (n >= 2) st.joinedLines++;
    out.push({ pts: dedupePts(chain), fragCount: n, id });
  });
  return out;
}
