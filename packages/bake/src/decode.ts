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

/** A finer grid than this is not a normal tile grid. GSI's z8/224/113 alone says 2^24 where the rest of z8 says 4096. */
export const MAX_SOURCE_EXTENT = 65536;

/**
 * Brings a layer with such an extent to 4096. It depends on the layer alone, not on which other tiles were read,
 * so chunks do not matter. Points are rounded down, so that a point inside the tile stays inside it.
 */
export function usualExtent(l: SrcLayer): SrcLayer {
  if (l.extent <= MAX_SOURCE_EXTENT) return l;
  const k = 4096 / l.extent;
  const features = l.features.map((f) => {
    const round = f.kind === "point" ? Math.floor : Math.round;
    return { ...f, parts: f.parts.map((p) => p.map(([x, y]) => [round(x * k), round(y * k)] as [number, number])) };
  });
  return { name: l.name, extent: 4096, features };
}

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
