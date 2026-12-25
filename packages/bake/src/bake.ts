/**
 * bake: Web Mercator vector tiles (PMTiles or z/x/y, MVT or MLT) -> one .equat file of MLT tiles.
 *
 * Order = source zoom - zOffset (default 2). Per order ("job"):
 *   1. the target cells for the boxes; the source tiles they touch, plus a ring of one tile
 *   2. every source copy of a feature is clipped to the core of its own tile
 *   3. pieces cut at tile boundaries are stitched (exact matches only)
 *   4. features go to cells in face coordinates and are quantized to the extent grid
 *   5. each cell becomes one MLT tile; empty cells are not written unless asked
 */
import { closeSync, openSync, readSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { Compression, TileType } from "pmtiles";
import { MAX_ORDER, faceIxIyToTileId } from "@equat/core";
import { ExternalSorter, BufWriter, getU64, tileRecord, TILE_REC, writeEquat, sha256 } from "@equat/writer";
import { Healpix, cellBlocksInBbox, cellsInBbox, type BBox, type Ellipsoid } from "./healpix.js";
import { area2, clipLineToBox, clipRingToBox, orientRings, prepRing, dedupePts, type Pt } from "./geom.js";
import { countSeamEdges, newStitchStats, stitchLines, stitchPolygons, type StitchStats } from "./stitch.js";
import { canonFeatures, canonPolygon, canonProps } from "./canon.js";
import { tilesForWhole } from "./whole.js";
import { assignToCells, assignWhole, type LLGeom, type LL } from "./assign.js";
import { encodeCell, type OutFeature, type OutLayer, type PropValue } from "./encode.js";
import { decodeSourceTile, usualExtent } from "./decode.js";
import { TileFetcher, openSource, type SourceFormat, type TileSource } from "./source.js";

export const MAX_TILE_BYTES = 512 * 1024;

export interface BakeOptions {
  /** PMTiles path or URL, or a template like https://host/{z}/{x}/{y} */
  source: string;
  sourceFormat?: SourceFormat;
  /** use this instead of opening `source` (tests) */
  sourceOverride?: TileSource;
  output: string;
  bboxes: BBox[];
  orders: number[];
  /** source zoom = order + zOffset. Default 2 */
  zOffset?: number;
  /** highest source zoom to read: source zoom = min(order + zOffset, maxZ). No limit by default */
  maxZ?: number;
  /** split each order into chunks of the cells under one ancestor cell of this order, so one chunk is held in memory at a time. Orders at or below it are one chunk. Default: no split */
  splitOrder?: number;
  /** split each order into chunks that read at most about this many source tiles (cells are taken in nested order; a cell alone may exceed it). Replaces splitOrder */
  chunkTiles?: number;
  /** with chunkTiles: a chunk whose fetched source tiles hold more than this many bytes (decompressed) is cut in two cells halves and read again. Decoded features cost memory in proportion to these bytes */
  chunkBytes?: number;
  /** extent of the output tiles. Default 4096 */
  extent?: number;
  /** always authalic (ET SPEC 2); anything else is an error */
  lat?: "authalic";
  ellipsoid?: Ellipsoid;
  concurrency?: number;
  cacheDir?: string;
  tmpDir?: string;
  memory?: number;
  /** write tiles with no features for target cells that have none */
  writeEmpty?: boolean;
  statsPath?: string;
  /** polygon layer whose vertices are sampled for the error figures at the finest order. Default BldA, else the biggest polygon layer */
  errorLayer?: string;
  /** polygon layers whose features are never cut: each goes whole to the cell of its centroid (ET SPEC 5). Default BldA, building, buildings */
  wholeLayers?: string[];
  name?: string;
  description?: string;
  attribution?: string;
  log?: (s: string) => void;
}

const lonToTileX = (lon: number, z: number) => Math.min(2 ** z - 1, Math.max(0, Math.floor(((lon + 180) / 360) * 2 ** z)));
const latToTileY = (lat: number, z: number) => {
  const r = (Math.max(-85.0511287798, Math.min(85.0511287798, lat)) * Math.PI) / 180;
  return Math.min(2 ** z - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z)));
};

/** How many times a chunk may read further tiles for one whole feature (each time one tile further). */
const MAX_WHOLE_ROUNDS = 64;

/** The `made` time. SOURCE_DATE_EPOCH (seconds) fixes it, so that the same bake gives the same file. */
const madeAt = () => new Date(process.env.SOURCE_DATE_EPOCH ? Number(process.env.SOURCE_DATE_EPOCH) * 1000 : Date.now()).toISOString();

const M_LAT = 111132.92, M_LON0 = 111319.49;
function ptSegM(p: LL, a: LL, b: LL): number {
  const c = Math.cos((p[1] * Math.PI) / 180);
  const px = p[0] * M_LON0 * c, py = p[1] * M_LAT, ax = a[0] * M_LON0 * c, ay = a[1] * M_LAT, bx = b[0] * M_LON0 * c, by = b[1] * M_LAT;
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(ax + t * dx - px, ay + t * dy - py);
}
function distToGeomM(p: LL, g: LLGeom): number {
  let best = Infinity;
  for (const part of g.coords) {
    for (let i = 0; i + 1 < part.length; i++) best = Math.min(best, ptSegM(p, part[i]!, part[i + 1]!));
    if (g.type === "polygon" && part.length > 2) best = Math.min(best, ptSegM(p, part[part.length - 1]!, part[0]!));
    if (g.type === "point") for (const q of part) best = Math.min(best, ptSegM(p, q, q));
  }
  return best;
}

const propsKey = (p: Record<string, PropValue>) => JSON.stringify(Object.entries(p).sort(([a], [b]) => (a < b ? -1 : 1)));
const pct = (a: number[], p: number) => a[Math.min(a.length - 1, Math.floor(p * a.length))]!;

interface Kept { layer: string; kind: "point" | "line" | "polygon"; parts: Pt[][]; props: Record<string, PropValue>; id?: number }

export async function bake(o: BakeOptions): Promise<any> {
  const log = o.log ?? (() => {});
  const extent = o.extent ?? 4096;
  const zOff = o.zOffset ?? 2;
  if (o.lat !== undefined && o.lat !== "authalic") throw new Error(`lat "${o.lat}" is not EqualTiles: every bundle is on the authalic latitude (ET SPEC 2)`);
  const hp = new Healpix("authalic", o.ellipsoid ?? "WGS84");
  const wholeLayers = new Set(o.wholeLayers ?? ["BldA", "building", "buildings"]);
  const orders = [...new Set(o.orders)].sort((a, b) => a - b);
  if (!orders.length || orders.some((x) => !Number.isInteger(x) || x < 0 || x > MAX_ORDER)) throw new Error("bad orders");
  const src = o.sourceOverride ?? (await openSource(o.source, o.sourceFormat));
  if (!src.format) throw new Error("source format unknown: pass sourceFormat");
  const srcFormat = src.format;
  const fetcher = new TileFetcher(src, o.concurrency ?? 6, o.cacheDir);
  if (o.cacheDir) await fs.mkdir(o.cacheDir, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(o.tmpDir ?? path.dirname(path.resolve(o.output)), ".equat-bake-"));
  const stats: any = { equatBake: 1, source: o.source, sourceFormat: srcFormat, lat: hp.lat, ellipsoid: hp.ellipsoid, extent, wholeLayers: [...wholeLayers], jobs: {}, layersUnion: [] as string[], notes: [] as string[], limits: [] };
  const fieldTypes: Record<string, Record<string, string>> = {};
  /** "z/x/y layer extent" of the source layers that were scaled to 4096 */
  const rescaled = new Set<string>();
  const dataFh = await fs.open(path.join(tmp, "tiles.bin"), "w");
  const dataOut = new BufWriter(dataFh);
  let dataOpen = true;
  try {
    let dataOff = 0;
    const sorter = new ExternalSorter({ dir: tmp, recSize: TILE_REC, keySize: 8, memory: Math.max(1 << 20, Math.floor((o.memory ?? 64 << 20) / 2)) });
    let tileCount = 0, rawBytes = 0, faceMask = 0;
    const perFace = new Map<number, number>();
    const srcZ = (order: number) => Math.min(order + zOff, o.maxZ ?? 99);
    // fail before any work if the source says it does not have a zoom that is needed
    for (const order of orders) {
      const z = srcZ(order);
      if ((src.minZoom !== undefined && z < src.minZoom) || (src.maxZoom !== undefined && z > src.maxZoom))
        throw new Error(`order ${order} needs source zoom ${z}, but the source has zoom ${src.minZoom}..${src.maxZoom} (see --max-z, --z-offset, --orders)`);
    }

    for (const order of orders) {
      const z = srcZ(order);
      const t0 = Date.now();
      // cells in blocks: a single box is streamed (no Set of all cells); several boxes may overlap, so they are merged in one block
      const cellBlocks = (): Iterable<number[]> => {
        if (o.bboxes.length === 1) return cellBlocksInBbox(hp, o.bboxes[0]!, order);
        const all = new Set<number>();
        for (const b of o.bboxes) for (const c of cellsInBbox(hp, b, order)) all.add(c);
        return [[...all].sort((a, b) => a - b)];
      };
      // source tiles that a cell needs: those it touches, and `ring` tiles around
      const cellTileKeys = (npix: number, ring = 1): string[] => {
        let w = 1e9, s = 1e9, e = -1e9, n = -1e9;
        for (const [lon, lat] of hp.boundary(order, npix, 4)) { w = Math.min(w, lon); e = Math.max(e, lon); s = Math.min(s, lat); n = Math.max(n, lat); }
        const tx0 = Math.max(0, lonToTileX(w, z) - ring), tx1 = Math.min(2 ** z - 1, lonToTileX(e, z) + ring);
        const ty0 = Math.max(0, latToTileY(n, z) - ring), ty1 = Math.min(2 ** z - 1, latToTileY(s, z) + ring);
        const keys: string[] = [];
        for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++) keys.push(`${x}/${y}`);
        return keys;
      };
      const buildChunks = (sortedCells: number[]): number[][] => {
      const chunks: number[][] = [];
      if (o.chunkTiles !== undefined) {
        // by a budget of source tiles: cells in nested order (neighbours are close), a new chunk when the union of their tiles passes the budget
        let cur: number[] = [], union = new Set<string>();
        for (const c of sortedCells) {
          const keys = cellTileKeys(c);
          let add = 0; for (const k of keys) if (!union.has(k)) add++;
          if (cur.length && union.size + add > o.chunkTiles) { chunks.push(cur); cur = []; union = new Set(); }
          cur.push(c); for (const k of keys) union.add(k);
        }
        if (cur.length) chunks.push(cur);
      } else {
        // by ancestor: cells under one ancestor of splitOrder (nested numbering: ancestor = npix >> 2 * (order - splitOrder))
        const chunkMap = new Map<number, number[]>();
        const sh2 = o.splitOrder !== undefined && order > o.splitOrder ? 2 * (order - o.splitOrder) : 0;
        for (const c of sortedCells) { const a = sh2 === 0 ? 0 : Math.floor(c / 2 ** sh2); let g = chunkMap.get(a); if (!g) chunkMap.set(a, (g = [])); g.push(c); }
        chunks.push(...chunkMap.values());
      }
      return chunks;
      };
      const chunkJobs: any[] = [];
      const sizes: { npix: number; raw: number; gz: number }[] = [];
      const verr: number[] = [];
      const worst: any[] = [];
      let errLayer = o.errorLayer;
      let jobTiles = 0, jobBytes = 0, emptyWritten = 0;
      const finest = order === orders[orders.length - 1];
      const layerOrder: string[] = [];
      let chunkNo = 0, totalCells = 0;
      for (const blockCells of cellBlocks()) {
      totalCells += blockCells.length;
      const chunks = buildChunks(blockCells);
      while (chunks.length) {
      const chunk = chunks.shift()!;
      const cellSet = new Set<number>(chunk);
      chunkNo++;
      const f0 = { ...fetcher.stats };
      const c0 = Date.now();

      // 1. source tiles for the cells, plus one tile around
      const cand = new Set<string>();
      for (const npix of cellSet) for (const k of cellTileKeys(npix)) cand.add(k);
      // every candidate tile is asked for: skipping the descendants of a missing coarser tile would lose tiles that
      // exist, and which ones would depend on the orders of the run
      const list = [...cand].map((k) => k.split("/").map(Number) as [number, number]);
      log(`order ${order} (z${z})${chunkNo > 1 || chunks.length ? ` chunk ${chunkNo}` : ""}: cells ${cellSet.size}, fetch ${list.length} tiles`);
      const gotRaw = await fetcher.many(list.map(([x, y]) => [z, x, y]));
      let rawBytesIn = 0; for (const v of gotRaw.values()) rawBytesIn += v.length;
      if (o.chunkBytes !== undefined && rawBytesIn > o.chunkBytes && chunk.length > 1) {
        const half = chunk.length >> 1;
        log(`  chunk of ${chunk.length} cells reads ${(rawBytesIn / 1e6).toFixed(1)} MB (limit ${(o.chunkBytes / 1e6).toFixed(1)} MB): cut in two`);
        chunks.unshift(chunk.slice(0, half), chunk.slice(half));
        fetcher.release();
        chunkNo--;
        continue;
      }
      const fetchMs = Date.now() - c0;

      // 2. decode, measure the source extent, clip to cores
      const exts = new Set<number>();
      const kept: Kept[] = [];
      let copies = 0, bufferOnly = 0, nonEmptyTiles = 0, E = 4096;
      // wholeOnly: the further tiles read for a building add only whole features, so no other layer depends on them
      const addTiles = (got: Map<string, Uint8Array>, wholeOnly: boolean) => {
        const tiles = [...got].map(([k, v]) => ({ x: Number(k.split("/")[1]), y: Number(k.split("/")[2]), bytes: v })).sort((a, b) => a.x - b.x || a.y - b.y);
        nonEmptyTiles += tiles.length;
        const decoded = tiles.map((t) => ({
          t, layers: decodeSourceTile(t.bytes, srcFormat).map((l) => {
            const u = usualExtent(l), id = `${z}/${t.x}/${t.y} ${l.name} ${l.extent}`;
            if (u !== l && !rescaled.has(id)) {
              rescaled.add(id);
              if (rescaled.size <= 20) log(`  warning: ${id}: extent scaled to 4096`);
            }
            return u;
          })
        }));
        for (const d of decoded) for (const l of d.layers) exts.add(l.extent);
        if (exts.size > 1) throw new Error(`source extent is not the same everywhere at z${z}: ${[...exts]}`);
        if (exts.size) E = [...exts][0]!;
        for (const { t, layers } of decoded) {
          const cx0 = t.x * E, cy0 = t.y * E, cx1 = cx0 + E, cy1 = cy0 + E;
          for (const l of layers) {
            if (wholeOnly && !wholeLayers.has(l.name)) continue;
            if (!layerOrder.includes(l.name)) layerOrder.push(l.name);
            const ft = (fieldTypes[l.name] ??= {});
            for (const f of l.features) {
              if (wholeOnly && f.kind !== "polygon") continue;
              copies++;
              for (const [k, v] of Object.entries(f.props)) if (!(k in ft)) ft[k] = typeof v === "number" ? "Number" : typeof v === "boolean" ? "Boolean" : "String";
              const parts = f.parts.map((p) => p.map(([x, y]) => [cx0 + x, cy0 + y] as Pt));
              if (f.kind === "point") {
                const inside = parts.flat().filter(([x, y]) => x >= cx0 && x < cx1 && y >= cy0 && y < cy1);
                if (inside.length) kept.push({ layer: l.name, kind: "point", parts: inside.map((p) => [p]), props: f.props, id: f.id }); else bufferOnly++;
              } else if (f.kind === "polygon") {
                const rings = orientRings(parts.map(prepRing).filter((r) => r.length >= 3));
                const cut = rings.map((r) => clipRingToBox(r, cx0, cy0, cx1, cy1)).filter((r): r is Pt[] => !!r);
                if (cut.length) kept.push({ layer: l.name, kind: "polygon", parts: cut, props: f.props, id: f.id }); else bufferOnly++;
              } else {
                const pieces = parts.flatMap((p) => { const q = dedupePts(p); return q.length >= 2 ? clipLineToBox(q, cx0, cy0, cx1, cy1) : []; });
                if (pieces.length) kept.push({ layer: l.name, kind: "line", parts: pieces, props: f.props, id: f.id }); else bufferOnly++;
              }
            }
          }
        }
      };
      addTiles(gotRaw, false);

      // a building that goes on into tiles that were not read: read them too, until it is complete
      let wholeAtRangeEdge = 0, wholeExtraTiles = 0;
      if (wholeLayers.size) {
        const core = new Set<string>();
        for (const npix of cellSet) for (const k of cellTileKeys(npix, 0)) core.add(k);
        const asked = new Set(cand);
        for (let round = 0; ; round++) {
          const groups = new Map<string, { rings: Pt[][] }[]>();
          for (const k of kept) {
            if (k.kind !== "polygon" || !wholeLayers.has(k.layer)) continue;
            const g = `${k.layer}\n${propsKey(k.props)}`;
            let a = groups.get(g); if (!a) groups.set(g, (a = []));
            a.push({ rings: k.parts });
          }
          const more = tilesForWhole(groups.values(), E, 2 ** z, core, asked);
          if (!more.tiles.size) break;
          if (round === MAX_WHOLE_ROUNDS) { wholeAtRangeEdge = more.features; break; }
          for (const k of more.tiles) asked.add(k);
          const extra = [...more.tiles].map((k) => k.split("/").map(Number) as [number, number]);
          const got = await fetcher.many(extra.map(([x, y]) => [z, x, y]));
          list.push(...extra);
          wholeExtraTiles += got.size;
          for (const v of got.values()) rawBytesIn += v.length;
          addTiles(got, true);
        }
        if (wholeExtraTiles) log(`  read ${wholeExtraTiles} further tiles to complete whole features`);
        if (wholeAtRangeEdge) log(`  ${wholeAtRangeEdge} whole feature(s) still go on into tiles that were not read`);
      }

      let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
      for (const [x, y] of list) { if (x < rx0) rx0 = x; if (x > rx1) rx1 = x; if (y < ry0) ry0 = y; if (y > ry1) ry1 = y; }
      const range: [number, number, number, number] = list.length ? [rx0 * E, ry0 * E, (rx1 + 1) * E, (ry1 + 1) * E] : [0, 0, 0, 0];
      log(`  ${nonEmptyTiles} tiles (${(rawBytesIn / 1e6).toFixed(1)} MB), extent ${E}, ${copies} feature copies, ${kept.length} core pieces`);

      // 3. stitch per layer and property set, then to lon/lat
      const st: StitchStats = newStitchStats();
      const toLL = ([gx, gy]: Pt): LL => {
        const n = 2 ** z * E;
        return [(gx / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * (gy / n)))) * 180) / Math.PI];
      };
      const feats: { layer: string; geom: LLGeom; props: Record<string, PropValue>; id?: number }[] = [];
      let seamBefore = 0, seamAfter = 0;
      const layerStats: Record<string, any> = {};
      const byLayer = new Map<string, Kept[]>();
      for (const k of kept) { if (!byLayer.has(k.layer)) byLayer.set(k.layer, []); byLayer.get(k.layer)!.push(k); }
      for (const [layer, items] of byLayer) {
        const ctx = { extent: E, range, layer };
        const ls = (layerStats[layer] ??= { polyFragments: 0, seamBefore: 0, seamAfter: 0, joinedPolygons: 0, lineParts: 0, joinedLines: 0 });
        const groups = (kind: string) => {
          const m = new Map<string, Kept[]>();
          for (const k of items) if (k.kind === kind) { const g = propsKey(k.props); if (!m.has(g)) m.set(g, []); m.get(g)!.push(k); }
          return m;
        };
        for (const g of groups("polygon").values()) {
          const props = canonProps(g[0]!.props);
          const frags = g.map((k) => ({ rings: k.parts, id: k.id }));
          ls.polyFragments += frags.length;
          for (const f of frags) { const n = countSeamEdges(f.rings, E); seamBefore += n; ls.seamBefore += n; }
          const j0 = st.joinedPolygons;
          for (const s of stitchPolygons(frags, st, ctx, g[0]!.props)) {
            const n = countSeamEdges(s.rings, E); seamAfter += n; ls.seamAfter += n;
            // the same start and ring order whatever was read, before anything is computed from the rings
            feats.push({ layer, geom: { type: "polygon", coords: canonPolygon(s.rings).map((r) => r.map(toLL)) }, props, id: s.id });
          }
          ls.joinedPolygons += st.joinedPolygons - j0;
        }
        for (const g of groups("line").values()) {
          const props = canonProps(g[0]!.props);
          const j0 = st.joinedLines;
          ls.lineParts += g.reduce((a, k) => a + k.parts.length, 0);
          for (const s of stitchLines(g.flatMap((k) => k.parts.map((p) => ({ pts: p, id: k.id }))), st, ctx))
            feats.push({ layer, geom: { type: "line", coords: [s.pts.map(toLL)] }, props, id: s.id });
          ls.joinedLines += st.joinedLines - j0;
        }
        const seen = new Set<string>();
        for (const k of items) {
          if (k.kind !== "point") continue;
          const key = `${propsKey(k.props)}\n${JSON.stringify(k.parts)}`;
          if (seen.has(key)) { st.dedupedPoints++; continue; }
          seen.add(key);
          feats.push({ layer, geom: { type: "point", coords: k.parts.map((p) => p.map(toLL)) }, props: canonProps(k.props), id: k.id });
        }
      }
      log(`  stitched ${feats.length} features; seam edges ${seamBefore} -> ${seamAfter}; failed groups ${st.failedGroups}; orphan holes ${st.orphanHoles}`);

      // 4. cells
      if (finest && !errLayer) {
        errLayer = byLayer.has("BldA") ? "BldA" : [...byLayer].map(([l, it]) => [l, it.filter((k) => k.kind === "polygon").length] as const).filter(([, c]) => c).sort((a, b) => b[1] - a[1])[0]?.[0];
      }
      const perCell = new Map<number, Map<string, OutFeature[]>>();
      const ast = { faceCrossing: 0 };
      let cutErrors = 0, errSeen = 0, wholeFeatures = 0;
      for (const f of feats) {
        let pieces;
        const whole = f.geom.type === "polygon" && wholeLayers.has(f.layer);
        try { pieces = whole ? assignWhole(hp, f.geom, order, extent) : assignToCells(hp, f.geom, order, extent, ast); } catch { cutErrors++; continue; }
        if (whole) wholeFeatures += pieces.filter((p) => cellSet.has(p.npix)).length;
        const sample = finest && f.layer === errLayer && f.geom.type === "polygon" && ++errSeen % 20 === 0;
        for (const p of pieces) {
          if (!cellSet.has(p.npix)) continue;
          let m = perCell.get(p.npix); if (!m) perCell.set(p.npix, (m = new Map()));
          let arr = m.get(f.layer); if (!arr) m.set(f.layer, (arr = []));
          arr.push({ type: p.type, parts: p.parts, props: f.props, id: f.id });
          if (sample) for (const part of p.parts) for (const [qx, qy] of part) {
            // cutting a polygon puts the corners of the cell into it: they are not on its outline, so they have no error
            if (!whole && (qx === 0 || qx === extent) && (qy === 0 || qy === extent)) continue;
            const ll = hp.tilePointLonLat(order, p.npix, qx, qy, extent);
            const d = distToGeomM([ll[0]!, ll[1]!], f.geom);
            verr.push(d);
            if (d > 0.5) worst.push({ errM: d, lon: ll[0], lat: ll[1], npix: p.npix });
          }
        }
      }

      // 5. write tiles
      for (const npix of [...cellSet].sort((a, b) => a - b)) {
        const m = perCell.get(npix);
        const has = !!m && [...m.values()].some((v) => v.length);
        if (!has && !o.writeEmpty) continue;
        const layers: OutLayer[] = [...layerOrder].sort().filter((l) => m?.has(l)).map((l) => ({ name: l, extent, features: canonFeatures(m!.get(l)!) }));
        const raw = encodeCell(layers);
        if (!has) emptyWritten++;
        const gz = gzipSync(raw, { level: 6 });
        gz[9] = 255; // the OS byte of the gzip header differs by platform (as in the writer)
        const { face, ix, iy } = hp.cellOf(order, npix);
        await dataOut.write(gz);
        await sorter.add(tileRecord(faceIxIyToTileId(face, order, ix, iy), 0, dataOff, gz.length));
        dataOff += gz.length;
        sizes.push({ npix, raw: raw.length, gz: gz.length });
        faceMask |= 1 << face;
        perFace.set(face, (perFace.get(face) ?? 0) + 1);
        jobTiles++; jobBytes += raw.length; tileCount++; rawBytes += raw.length;
      }
      chunkJobs.push({
        sourceZoom: z, sourceExtent: E,
        fetch: { candidateTiles: cand.size, requestedTiles: list.length, nonEmptyTiles, wholeExtraTiles, requests: fetcher.stats.requests - f0.requests, cacheHits: fetcher.stats.cacheHits - f0.cacheHits, emptyResponses: fetcher.stats.empty - f0.empty, networkBytes: fetcher.stats.bytes - f0.bytes, ms: fetchMs },
        jobMs: Date.now() - c0,
        sourceFeatures: feats.length, cutErrors, faceCrossingFeatures: ast.faceCrossing, wholeFeatures,
        decodedCopies: copies, coreFragments: kept.length, bufferOnlyCopies: bufferOnly, wholeAtRangeEdge,
        seamEdgesBefore: seamBefore, seamEdgesAfter: seamAfter, stitch: st, layerStats
      });
      fetcher.release();
      }
      }
      const sumInto = (dst: any, src: any): any => {
        if (dst === undefined) return JSON.parse(JSON.stringify(src));
        if (typeof src === "number") return dst + src;
        if (Array.isArray(src)) return [...dst, ...src].slice(0, 5);
        if (src && typeof src === "object") { for (const k of Object.keys(src)) dst[k] = sumInto(dst[k], src[k]); return dst; }
        return dst;
      };
      let merged: any = {};
      for (const cj of chunkJobs) merged = sumInto(merged, cj);
      // a template source does not say its zoom range: an order with no source tile at all is not taken as empty ground
      if (!merged.fetch?.nonEmptyTiles) throw new Error(`order ${order}: the source gave no tile at zoom ${z} for the boxes`);
      merged.sourceZoom = z; merged.sourceExtent = chunkJobs[0]?.sourceExtent ?? extent;
      const rawArr = sizes.map((s) => s.raw).sort((a, b) => a - b), gzArr = sizes.map((s) => s.gz).sort((a, b) => a - b);
      verr.sort((a, b) => a - b);
      stats.jobs[order] = {
        ...merged,
        jobMs: Date.now() - t0,
        chunks: chunkNo,
        targetCells: totalCells, bakedTiles: jobTiles, emptyCells: totalCells - (jobTiles - emptyWritten), emptyTilesWritten: emptyWritten,
        sizeRaw: rawArr.length ? { min: rawArr[0], median: pct(rawArr, 0.5), p90: pct(rawArr, 0.9), p99: pct(rawArr, 0.99), max: rawArr[rawArr.length - 1], total: jobBytes } : null,
        sizeGzip: gzArr.length ? { median: pct(gzArr, 0.5), max: gzArr[gzArr.length - 1], total: gzArr.reduce((a, b) => a + b, 0) } : null,
        over512KB: rawArr.filter((v) => v >= MAX_TILE_BYTES).length,
        layers: layerOrder
      };
      if (finest) {
        stats.errorLayer = errLayer ?? null;
        stats.vertexErrorM = verr.length ? { samples: verr.length, mean: verr.reduce((a, b) => a + b, 0) / verr.length, p50: pct(verr, 0.5), p95: pct(verr, 0.95), p99: pct(verr, 0.99), max: verr[verr.length - 1], over0_5m: verr.filter((v) => v > 0.5).length, worst: worst.sort((a, b) => b.errM - a.errM).slice(0, 5) } : null;
      }
      for (const l of layerOrder) if (!stats.layersUnion.includes(l)) stats.layersUnion.push(l);
      stats.layersUnion.sort();
      log(`  baked ${jobTiles} tiles (${(jobBytes / 1e6).toFixed(2)} MB raw), empty cells ${stats.jobs[order].emptyCells}, max ${rawArr[rawArr.length - 1] ?? 0} B`);
    }
    await dataOut.flush();
    await dataFh.close();
    dataOpen = false;
    stats.rescaledExtent = [...rescaled].sort();
    stats.limits.push("A feature that crosses a face edge is cut once for each face (counted in faceCrossingFeatures). The cuts on both sides of the edge are rounded on their own.");
    stats.limits.push("A stitch group that fails keeps its pieces as they are (stitch.failedGroups).");
    if (!tileCount) throw new Error("no tiles were baked");

    // sorted records -> order file, as pack does
    const orderFile = path.join(tmp, "order.bin");
    const ow = new BufWriter(await fs.open(orderFile, "w"));
    let count = 0, firstId = -1, lastId = -1;
    for await (const r of sorter.finish()) {
      const id = getU64(r, 0);
      if (count === 0) firstId = id;
      lastId = id; count++;
      await ow.write(r);
    }
    await ow.flush(); await ow.fh.close();
    const { tileIdToFaceIxIy } = await import("@equat/core");
    const dataRead = openSync(path.join(tmp, "tiles.bin"), "r");
    const env: BBox = [Math.min(...o.bboxes.map((b) => b[0])), Math.min(...o.bboxes.map((b) => b[1])), Math.max(...o.bboxes.map((b) => b[2])), Math.max(...o.bboxes.map((b) => b[3]))];
    const meta = {
      name: o.name ?? "equat bake",
      description: o.description ?? `Baked from ${o.source} at Order = source zoom - ${zOff}${o.maxZ !== undefined ? ` (source zoom at most ${o.maxZ})` : ""}. Pieces cut at source tile boundaries are stitched before cells are assigned.`,
      ...(o.attribution ? { attribution: o.attribution } : {}),
      made: madeAt(),
      source: `${src.describe} (${srcFormat}), orders ${orders.join("/")}, source zoom = Order + ${zOff}${o.maxZ !== undefined ? `, at most ${o.maxZ}` : ""}`,
      layers: stats.layersUnion,
      format: "mlt", minOrder: orders[0], maxOrder: orders[orders.length - 1], extent,
      lat: hp.lat, ellipsoid: hp.ellipsoid,
      coverage: { bboxes: o.bboxes, emptyCellsWritten: !!o.writeEmpty },
      faces: [...perFace].sort((a, b) => a[0] - b[0]).map(([face, tiles]) => ({ face, file: `face${face}.pmtiles`, tiles })),
      tiles: tileCount, bytes: rawBytes,
      vector_layers: stats.layersUnion.map((id: string) => ({ id, fields: fieldTypes[id] ?? {}, minzoom: orders[0], maxzoom: orders[orders.length - 1] })).map((l) => ({ ...l, fields: canonProps(l.fields) }))
    };
    try {
      const res = await writeEquat({
        orderFile, count, dir: tmp, memory: o.memory ?? 64 << 20, faceMask, tileType: TileType.Mlt, tileCompression: Compression.Gzip,
        minOrder: tileIdToFaceIxIy(firstId).order, maxOrder: tileIdToFaceIxIy(lastId).order,
        read: async (_s, off, len) => { const b = new Uint8Array(len); readSync(dataRead, b, 0, len, off); return b; },
        meta, output: o.output, bbox: env, log
      });
      stats.output = { file: o.output, ...res };
    } finally { closeSync(dataRead); }
    const sp = o.statsPath ?? path.join(path.dirname(path.resolve(o.output)), "stats.json");
    await fs.writeFile(sp, JSON.stringify(stats, null, 2));
    log(`stats -> ${sp}`);
    void sha256; void area2; void os;
    return stats;
  } finally {
    if (dataOpen) await dataFh.close(); // the bake failed
    await src.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
