/**
 * A fixed order for what bake writes. The order of stitched features, the vertex a ring starts at and the order
 * of rings all depend on which source tiles were read, so without this the same input baked in other chunks
 * gives other bytes.
 */
import { area2, type Pt } from "./geom.js";
import type { OutFeature, PropValue } from "./encode.js";

function cmpSeq(a: Pt[], b: Pt[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = a[i]![0] - b[i]![0] || a[i]![1] - b[i]![1];
    if (c) return c;
  }
  return a.length - b.length;
}

const cmp = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);

function cmpParts(a: Pt[][], b: Pt[][]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = cmpSeq(a[i]!, b[i]!);
    if (c) return c;
  }
  return a.length - b.length;
}

/** The rotation of a ring that sorts first. The winding stays. */
export function canonRing(r: Pt[]): Pt[] {
  let best = r;
  let min = r[0]!;
  for (const p of r) if (p[0] < min[0] || (p[0] === min[0] && p[1] < min[1])) min = p;
  let found = false;
  // a ring may touch itself at its lowest point, so compare every rotation that starts there
  for (let i = 0; i < r.length; i++) {
    if (r[i]![0] !== min[0] || r[i]![1] !== min[1]) continue;
    const rot = i ? r.slice(i).concat(r.slice(0, i)) : r;
    if (!found || cmpSeq(rot, best) < 0) { best = rot; found = true; }
  }
  return best;
}

/** Outer rings (positive area) each followed by their holes: holes are sorted, then the polygons. */
export function canonPolygon(rings: Pt[][]): Pt[][] {
  if (rings.length === 1) return [canonRing(rings[0]!)];
  const polys: Pt[][][] = [];
  for (const r of rings) {
    if (area2(r) > 0n || !polys.length) polys.push([canonRing(r)]);
    else polys[polys.length - 1]!.push(canonRing(r));
  }
  const sorted = polys.map(([outer, ...holes]) => [outer!, ...holes.sort(cmpSeq)]);
  sorted.sort((a, b) => cmpSeq(a[0]!, b[0]!) || cmpSeq(a.flat(), b.flat()));
  return sorted.flat();
}

/** Properties with their keys in order: the encoder makes columns in the order it meets the keys. */
export function canonProps(p: Record<string, PropValue>): Record<string, PropValue> {
  return Object.fromEntries(Object.entries(p).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The features of one layer of one cell, in order of type, properties, id and geometry. Properties must already
 * have their keys in order (canonProps).
 */
export function canonFeatures(features: OutFeature[]): OutFeature[] {
  const names = new Map<object, string>();
  const keyed = features.map((f) => {
    const parts = f.type === "polygon" ? canonPolygon(f.parts) : f.type === "line" && f.parts.length > 1 ? [...f.parts].sort(cmpSeq) : f.parts;
    let props = names.get(f.props);
    if (props === undefined) names.set(f.props, (props = JSON.stringify(f.props)));
    return { g: { ...f, parts }, props };
  });
  keyed.sort((a, b) => cmp(a.g.type, b.g.type) || cmp(a.props, b.props) || cmp(a.g.id ?? -1, b.g.id ?? -1) || cmpParts(a.g.parts, b.g.parts));
  return keyed.map((k) => k.g);
}
