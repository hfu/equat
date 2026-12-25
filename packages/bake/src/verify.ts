/**
 * Checks of a baked .equat file. The file is read with the reader package (not the code that wrote it)
 * and every tile is decoded with @maplibre/mlt.
 *  - header, metadata keys, tile type
 *  - the directory: the orders of header and metadata agree, every order has tiles, the tile count is the header's
 *  - every target cell of the boxes is present (or absent only when empty cells are allowed), decodes, and is under 512 KB raw
 *  - stats.json: seam edges, failed stitch groups, oversize tiles, vertex error of the finest order
 */
import fs from "node:fs/promises";
import { decodeTile } from "@maplibre/mlt";
import { open, LATITUDE } from "@equat/reader";
import { tileIdToFaceIxIy } from "@equat/core";
import { Healpix, cellBlocksInBbox, cellsInBbox, type BBox } from "./healpix.js";
import { MAX_TILE_BYTES } from "./bake.js";

export interface BakeVerifyResult { ok: boolean; lines: string[] }

export async function verifyBake(file: string, opt: { bboxes?: BBox[]; allowEmpty?: boolean; statsPath?: string } = {}): Promise<BakeVerifyResult> {
  const lines: string[] = [];
  let failures = 0;
  const check = (name: string, pass: boolean, detail: string) => { lines.push(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`); if (!pass) failures++; };
  const ar = await open(file);
  try {
    const h = ar.header;
    const meta: any = await ar.getMetadata();
    check("header", h.tileType === 6 && h.minOrder <= h.maxOrder, `tileType=${h.tileType} orders ${h.minOrder}..${h.maxOrder} tiles=${h.numAddressedTiles} faceMask=${h.faceMask.toString(2)}`);
    // An older file on the geodetic latitude fails, but its cells are still looked at, on its own grid
    check("latitude", meta.lat === LATITUDE, `${meta.lat ?? "missing"}${meta.lat === LATITUDE ? "" : ', not "authalic": not an EqualTiles bundle'}`);
    let hp: Healpix;
    try { hp = new Healpix(meta.lat ?? "geodetic", meta.ellipsoid ?? "WGS84"); } catch (e) {
      check("grid", false, (e as Error).message);
      lines.push(`${failures} check(s) FAILED`);
      return { ok: false, lines };
    }
    check("metadata", meta.format === "mlt" && !!meta.equaltiles && Number.isInteger(meta.extent) && !!meta.coverage, `format=${meta.format} lat=${meta.lat} extent=${meta.extent} coverage=${JSON.stringify(meta.coverage?.bboxes)}`);
    check("orders", (meta.minOrder === undefined || meta.minOrder === h.minOrder) && (meta.maxOrder === undefined || meta.maxOrder === h.maxOrder),
      `header ${h.minOrder}..${h.maxOrder}, metadata ${meta.minOrder}..${meta.maxOrder}`);
    const perOrder = new Map<number, number>();
    let total = 0;
    for await (const e of ar.entries()) for (let r = 0; r < e.runLength; r++) {
      const { order } = tileIdToFaceIxIy(e.tileId + r);
      perOrder.set(order, (perOrder.get(order) ?? 0) + 1);
      total++;
    }
    const noTiles: number[] = [];
    for (let order = h.minOrder; order <= h.maxOrder; order++) if (!perOrder.get(order)) noTiles.push(order);
    const outside = [...perOrder.keys()].filter((o) => o < h.minOrder || o > h.maxOrder);
    check("order-tiles", !noTiles.length && !outside.length,
      `tiles per order ${[...perOrder].sort((a, b) => a[0] - b[0]).map(([o, n]) => `${o}:${n}`).join(" ")}${noTiles.length ? `, none at order ${noTiles.join(",")}` : ""}${outside.length ? `, outside the header's orders: ${outside.join(",")}` : ""}`);
    check("tile-count", total === h.numAddressedTiles && (meta.tiles === undefined || meta.tiles === total), `directory ${total}, header ${h.numAddressedTiles}, metadata ${meta.tiles}`);
    let inCells = 0;
    const bboxes: BBox[] | undefined = opt.bboxes ?? meta.coverage?.bboxes;
    const allowEmpty = opt.allowEmpty ?? !meta.coverage?.emptyCellsWritten;
    if (bboxes) {
      for (let order = h.minOrder; order <= h.maxOrder; order++) {
        // one box is streamed in blocks (no Set of all cells); several boxes may overlap, so they are merged
        const blocks: Iterable<number[]> = bboxes.length === 1 ? cellBlocksInBbox(hp, bboxes[0]!, order) : (() => { const all = new Set<number>(); for (const b of bboxes) for (const c of cellsInBbox(hp, b, order)) all.add(c); return [[...all]]; })();
        let nCells = 0;
        let present = 0, maxRaw = 0, features = 0, bad = 0;
        const layers = new Set<string>();
        for (const block of blocks) {
          nCells += block.length;
          for (const npix of block) {
            const { face, ix, iy } = hp.cellOf(order, npix);
            const t = await ar.getTile(face, order, ix, iy, { decompress: true });
            if (!t) continue;
            present++;
            maxRaw = Math.max(maxRaw, t.byteLength);
            try {
              for (const ft of decodeTile(new Uint8Array(t))) { layers.add(ft.name); features += ft.getFeatures().length; }
            } catch { bad++; }
          }
        }
        inCells += present;
        check(`order${order}-cells`, (allowEmpty ? true : present === nCells) && maxRaw < MAX_TILE_BYTES && bad === 0,
          `${present}/${nCells} cells present (${nCells - present} empty${allowEmpty ? ", allowed" : ""}), undecodable ${bad}, max raw ${maxRaw} B, ${features} features, layers ${[...layers].sort().join(",")}`);
      }
    }
    // with the file's own boxes, every tile must be one of the cells looked at above
    if (bboxes && !opt.bboxes) check("tiles-in-coverage", inCells === total, `${inCells} of ${total} tiles are cells of the coverage boxes`);
    const sp = opt.statsPath;
    if (sp) {
      const stats = JSON.parse(await fs.readFile(sp, "utf8"));
      for (const [order, job] of Object.entries<any>(stats.jobs ?? {})) {
        check(`stats-order${order}`, job.over512KB === 0 && job.cutErrors === 0,
          `target ${job.targetCells}, baked ${job.bakedTiles}, empty ${job.emptyCells}, max ${job.sizeRaw?.max} B, seam edges ${job.seamEdgesBefore} -> ${job.seamEdgesAfter}, failed stitch groups ${job.stitch.failedGroups}, orphan holes ${job.stitch.orphanHoles}, face-crossing features ${job.faceCrossingFeatures}`);
      }
      const ve = stats.vertexErrorM;
      // 1.55 units of the grid at the finest order, where the error is measured: 0.15 m at order 14
      const unitM = (6371007 * Math.sqrt(Math.PI / 3)) / 2 ** h.maxOrder / (meta.extent ?? 4096), limit = 1.55 * unitM;
      if (ve) check("stats-vertex-error", ve.p99 < limit, `limit ${limit.toFixed(3)} m, layer ${stats.errorLayer}, n=${ve.samples}: mean=${ve.mean.toFixed(3)} m p99=${ve.p99.toFixed(3)} m max=${ve.max.toFixed(2)} m, over 0.5 m: ${ve.over0_5m}`);
    }
  } finally { await ar.close(); }
  lines.push(failures ? `${failures} check(s) FAILED` : "all checks passed");
  return { ok: failures === 0, lines };
}
