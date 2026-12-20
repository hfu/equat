import * as maplibregl from "maplibre-gl";
import type * as ML from "maplibre-gl";
import { Protocol } from "../.cache/maplibre-gl-equaltiles/src/protocol.ts";
import { EqualTilesArchive } from "../.cache/maplibre-gl-equaltiles/src/archive.ts";
import { open } from "@equat/reader";
import { addEquatBundle } from "@equat/maplibre";
import { setGridLatitude } from "./authalic.ts";

const here = (p: string) => new URL(p, location.href).href;
const info = document.getElementById("info")!;

// Sapporo station. Layer names are those of bvmap-koicha.
const style: ML.StyleSpecification = {
  version: 8,
  projection: { type: (new URLSearchParams(location.search).get("projection") ?? "mercator") as "mercator" | "globe" },
  sources: { b: { type: "vector", url: "equaltiles://sapporo" } },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#f4f1ea" } },
    { id: "wa", type: "fill", source: "b", "source-layer": "WA", paint: { "fill-color": "#a9cbe0" } },
    { id: "rvr", type: "line", source: "b", "source-layer": "RvrCL", paint: { "line-color": "#7fb2d6", "line-width": 1.5 } },
    { id: "strct", type: "fill", source: "b", "source-layer": "StrctArea", paint: { "fill-color": "#e3dfd4" } },
    { id: "bld", type: "fill", source: "b", "source-layer": "BldA", paint: { "fill-color": "#c9c3b4", "fill-outline-color": "#a39d8e" } },
    { id: "rail", type: "line", source: "b", "source-layer": "RailCL", paint: { "line-color": "#555", "line-width": 1.5, "line-dasharray": [3, 2] } },
    { id: "rd", type: "line", source: "b", "source-layer": "RdCL", paint: { "line-color": "#e08a2e", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 17, 3] } }
  ]
};

async function main() {
  const protocol = new Protocol({ workers: 0, prefetch: false });
  maplibregl.addProtocol("equaltiles", protocol.tile);
  // Data is read from Source Cooperative (CORS and Range work there). The copy under docs/data/ is a fallback
  // for the migration period. `?file=` takes a file name under data/ or a full URL.
  const SOURCE_COOP = "https://data.source.coop/smartmaps/foil4gr1/equat/sapporo/geodetic-2026-12-20.equat";
  const wanted = new URLSearchParams(location.search).get("file");
  const url = wanted ? (/^https?:/.test(wanted) ? wanted : here(`data/${wanted}`)) : SOURCE_COOP;
  let archive;
  try { archive = await open(url); } catch (e) {
    if (wanted) throw e;
    console.warn("Source Cooperative not reachable, using the local copy", e);
    archive = await open(here("data/sapporo-station.equat"));
  }
  // The plugin assumes geodetic; this switches its latitude <-> z steps to the file's `lat` (see authalic.ts).
  setGridLatitude(archive.latitude as "authalic" | "geodetic" | undefined);
  const warnings = addEquatBundle(protocol, EqualTilesArchive, "sapporo", archive);
  const m: any = archive.getMetadata();
  const h = archive.header;
  info.textContent = `${m.name} (from ${new URL(url, location.href).host}): ${h.numAddressedTiles} tiles, orders ${h.minOrder}..${h.maxOrder}, latitude ${archive.latitude}, ${m.format}` + (warnings.length ? `, WARNINGS: ${warnings.join("; ")}` : "");
  const map = new maplibregl.Map({ container: "map", style, center: [141.3507, 43.0687], zoom: 15.2, attributionControl: { compact: true, customAttribution: "国土地理院最適化ベクトルタイルを加工した bvmap-koicha(dwg7)" } });
  document.getElementById("projection")!.addEventListener("change", (e) => map.setProjection({ type: (e.target as HTMLSelectElement).value as "mercator" | "globe" }));
  (window as any).map = map;
  (window as any).ready = true;
}
main().catch((e) => { info.textContent = `error: ${e.message ?? e}`; console.error(e); });
