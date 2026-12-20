/**
 * Output tiles are MapLibre Tiles (MLT), written with the encoder of @maplibre/mlt (plain encoding).
 * Geometry is in the cell's extent grid, face coordinates, y up. Polygon outer rings have positive area,
 * holes negative (shoelace, numeric x right / y up).
 */
import { encodeTile } from "@maplibre/mlt";
import type { Layer } from "@maplibre/mlt";

export type PropValue = string | number | boolean;
export interface OutFeature {
  type: "point" | "line" | "polygon";
  parts: [number, number][][];
  props: Record<string, PropValue>;
  id?: number;
}
export interface OutLayer { name: string; extent: number; features: OutFeature[] }

const area = (r: [number, number][]): number => {
  let a = 0;
  for (let i = 0; i < r.length; i++) { const p = r[i]!, q = r[(i + 1) % r.length]!; a += p[0] * q[1] - q[0] * p[1]; }
  return a;
};

function geometry(f: OutFeature) {
  if (f.type === "point") {
    const pts = f.parts.flat();
    return pts.length === 1 ? { type: "Point" as const, coordinates: pts[0]! } : { type: "MultiPoint" as const, coordinates: pts };
  }
  if (f.type === "line") {
    return f.parts.length === 1 ? { type: "LineString" as const, coordinates: f.parts[0]! } : { type: "MultiLineString" as const, coordinates: f.parts };
  }
  // an outer ring (positive area) starts a polygon, the holes after it belong to it
  const polys: [number, number][][][] = [];
  for (const r of f.parts) {
    if (area(r) > 0 || !polys.length) polys.push([r]);
    else polys[polys.length - 1]!.push(r);
  }
  return polys.length === 1 ? { type: "Polygon" as const, coordinates: polys[0]! } : { type: "MultiPolygon" as const, coordinates: polys };
}

export function encodeCell(layers: OutLayer[]): Uint8Array {
  const out: Layer[] = layers.map((l) => ({
    name: l.name, extent: l.extent,
    features: l.features.map((f) => ({ id: f.id, geometry: geometry(f), properties: f.props }))
  }));
  return encodeTile(out);
}
