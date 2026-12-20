import * as maplibregl from "maplibre-gl";
import type * as ML from "maplibre-gl";
type Map = ML.Map;
import { Protocol } from "../.cache/maplibre-gl-equaltiles/src/protocol.ts";
import { EqualTilesArchive } from "../.cache/maplibre-gl-equaltiles/src/archive.ts";
import { open } from "@equat/reader";
import { addEquatBundle } from "@equat/maplibre";
import { setGridLatitude } from "./authalic.ts";

const $ = (id: string) => document.getElementById(id)!;
const here = (p: string) => new URL(p, location.href).href;

// Tahiti: face 10 of the OSM bundle has data there.
const VIEW = { center: [-149.45, -17.65] as [number, number], zoom: 9.5 };

function style(source: string): ML.StyleSpecification {
  return {
    version: 8,
    projection: { type: (new URLSearchParams(location.search).get("projection") ?? "mercator") as "mercator" | "globe" },
    sources: { osm: { type: "vector", url: `equaltiles://${source}` } },
    layers: [
      { id: "ocean", type: "background", paint: { "background-color": "#a9cbe0" } },
      { id: "earth", type: "fill", source: "osm", "source-layer": "earth", paint: { "fill-color": "#f2efe6" } },
      { id: "landuse", type: "fill", source: "osm", "source-layer": "landuse", paint: { "fill-color": "#cfe3b4", "fill-opacity": 0.8 } },
      { id: "water", type: "fill", source: "osm", "source-layer": "water", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#7fb2d6" } },
      { id: "roads", type: "line", source: "osm", "source-layer": "roads", paint: { "line-color": "#e08a2e", "line-width": 1.2 } }
    ]
  };
}

async function main() {
  const protocol = new Protocol({ workers: 0, prefetch: false });
  maplibregl.addProtocol("equaltiles", protocol.tile);

  // Right: one .equat file. Left: the 12-file form (index.json + face10.pmtiles).
  // The .equat is read from Source Cooperative; the copy in docs/data/ is the fallback for the migration period (D14).
  let archive;
  try { archive = await open("https://data.source.coop/smartmaps/foil4gr1/equat/tahiti/osm-mlt-tahiti.equat"); } catch (e) {
    console.warn("Source Cooperative not reachable, using the local copy", e);
    archive = await open(here("data/osm-mlt-tahiti.equat"));
  }
  setGridLatitude(archive.latitude as "authalic" | "geodetic" | undefined); // both panes use the file's `lat`
  const warnings = addEquatBundle(protocol, EqualTilesArchive, "equat-demo", archive);
  const bundleUrl = here("data/bundle");

  const opts = { ...VIEW, attributionControl: { compact: true } as const, canvasContextAttributes: { preserveDrawingBuffer: true } };
  const left = new maplibregl.Map({ container: "left", style: style(bundleUrl), ...opts });
  const right = new maplibregl.Map({ container: "right", style: style("equat-demo"), ...opts });

  let lock = false;
  const follow = (from: Map, to: Map) => from.on("move", () => {
    if (lock) return;
    lock = true;
    to.jumpTo({ center: from.getCenter(), zoom: from.getZoom(), bearing: from.getBearing(), pitch: from.getPitch() });
    lock = false;
  });
  follow(left, right);
  follow(right, left);

  const h = archive.header;
  $("info").textContent =
    `.equat: ${h.numAddressedTiles} tiles, ${h.numTileContents} stored, faces mask ${h.faceMask.toString(2)}, ` +
    `orders ${h.minOrder}..${h.maxOrder}, latitude ${archive.latitude}` + (warnings.length ? `, WARNINGS: ${warnings.join("; ")}` : "");

  $("projection").addEventListener("change", (e) => {
    const type = (e.target as HTMLSelectElement).value as "mercator" | "globe";
    left.setProjection({ type });
    right.setProjection({ type });
  });

  /** Mean absolute difference (0..255) of the two canvases, after both maps are idle. */
  const idle = (m: Map) => new Promise<void>((r) => (m.loaded() && !m.isMoving() ? r() : m.once("idle", () => r())));
  (window as any).compare = async () => {
    await Promise.all([idle(left), idle(right)]);
    await new Promise((r) => setTimeout(r, 300));
    await Promise.all([idle(left), idle(right)]);
    const grab = (m: Map) => {
      const c = m.getCanvas(), t = document.createElement("canvas");
      t.width = c.width; t.height = c.height;
      const g = t.getContext("2d")!;
      g.drawImage(c, 0, 0);
      return g.getImageData(0, 0, t.width, t.height).data;
    };
    const a = grab(left), b = grab(right);
    let sum = 0, diff = 0, nonBackground = 0;
    for (let i = 0; i < a.length; i += 4) {
      const d = Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
      sum += d / 3;
      if (d) diff++;
      if (a[i] !== 0xa9 || a[i + 1] !== 0xcb) nonBackground++;
    }
    const px = a.length / 4;
    const r = { pixels: px, meanAbsDiff: sum / px, differingPixels: diff, nonBackgroundPixels: nonBackground };
    $("result").textContent = JSON.stringify(r);
    return r;
  };
  (window as any).maps = { left, right };
  (window as any).ready = true;
}

main().catch((e) => { $("info").textContent = `error: ${e.message ?? e}`; console.error(e); });
