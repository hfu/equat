/** Decoding source tiles (MVT or MLT) into plain features with local integer coordinates. */
import { PbfReader } from "pbf";
import { VectorTile } from "@mapbox/vector-tile";
import { decodeTile } from "@maplibre/mlt";
import type { SourceFormat } from "./source.js";
import type { PropValue } from "./encode.js";

export interface SrcFeature {
  id?: number;
  kind: "point" | "line" | "polygon";
  /** points: one part with all points; lines: one part per line; polygons: one part per ring */
  parts: [number, number][][];
  props: Record<string, PropValue>;
}
export interface SrcLayer { name: string; extent: number; features: SrcFeature[] }

export function cleanProps(props: Record<string, unknown> | undefined): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  for (const [k, v] of Object.entries(props ?? {})) {
    if (typeof v === "string" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "bigint") out[k] = Number(v);
  }
  return out;
}

const KIND_MVT = ["", "point", "line", "polygon"] as const;
const KIND_MLT = ["point", "line", "polygon", "point", "line", "polygon"] as const;

export function decodeSourceTile(bytes: Uint8Array, format: SourceFormat): SrcLayer[] {
  const layers: SrcLayer[] = [];
  if (format === "mvt") {
    const vt = new VectorTile(new PbfReader(bytes));
    for (const [name, layer] of Object.entries(vt.layers)) {
      const features: SrcFeature[] = [];
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i);
        const kind = KIND_MVT[f.type];
        if (!kind) continue;
        const parts = f.loadGeometry().map((ring) => ring.map((p) => [p.x, p.y] as [number, number]));
        features.push({ id: typeof f.id === "number" ? f.id : undefined, kind, parts: kind === "point" ? [parts.flat()] : parts, props: cleanProps(f.properties) });
      }
      layers.push({ name, extent: layer.extent, features });
    }
  } else {
    for (const t of decodeTile(bytes)) {
      const features: SrcFeature[] = [];
      for (const f of t.getFeatures()) {
        const kind = KIND_MLT[f.geometry.type];
        if (!kind) continue;
        const parts = f.geometry.coordinates.map((ring) => ring.map((p) => [p.x, p.y] as [number, number]));
        features.push({ id: typeof f.id === "number" ? f.id : undefined, kind, parts: kind === "point" ? [parts.flat()] : parts, props: cleanProps(f.properties) });
      }
      layers.push({ name: t.name, extent: t.extent, features });
    }
  }
  return layers;
}
