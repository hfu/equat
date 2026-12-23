/**
 * Checks of a baked .equat file. The file is read with the reader package (not the code that wrote it)
 * and every tile is decoded with @maplibre/mlt.
 *  - header, metadata keys, tile type
 *  - every target cell of the boxes is present (or absent only when empty cells are allowed), decodes, and is under 512 KB raw
 *  - stats.json: seam edges, failed stitch groups, oversize tiles, vertex error of the finest order
 */
import fs from "node:fs/promises";
import { decodeTile } from "@maplibre/mlt";
import { open } from "@equat/reader";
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
    // missing lat means geodetic; any other unknown value would place the cells wrongly
    let hp: Healpix;
    try { hp = new Healpix(meta.lat ?? "geodetic", meta.ellipsoid ?? "WGS84"); } catch (e) {
      check("latitude", false, (e as Error).message);
      lines.push(`${failures} check(s) FAILED`);
      return { ok: false, lines };
    }
    check("metadata", meta.format === "mlt" && !!meta.equaltiles && Number.isInteger(meta.extent) && !!meta.coverage, `format=${meta.format} lat=${meta.lat} extent=${meta.extent} coverage=${JSON.stringify(meta.coverage?.bboxes)}`);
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
        check(`order${order}-cells`, (allowEmpty ? true : present === nCells) && maxRaw < MAX_TILE_BYTES && bad === 0,
          `${present}/${nCells} cells present (${nCells - present} empty${allowEmpty ? ", allowed" : ""}), undecodable ${bad}, max raw ${maxRaw} B, ${features} features, layers ${[...layers].sort().join(",")}`);
      }
    }
    const sp = opt.statsPath;
    if (sp) {
      const stats = JSON.parse(await fs.readFile(sp, "utf8"));
      for (const [order, job] of Object.entries<any>(stats.jobs ?? {})) {
        check(`stats-order${order}`, job.over512KB === 0 && job.cutErrors === 0,
          `target ${job.targetCells}, baked ${job.bakedTiles}, empty ${job.emptyCells}, max ${job.sizeRaw?.max} B, seam edges ${job.seamEdgesBefore} -> ${job.seamEdgesAfter}, failed stitch groups ${job.stitch.failedGroups}, orphan holes ${job.stitch.orphanHoles}, face-crossing features ${job.faceCrossingFeatures}`);
      }
      const ve = stats.vertexErrorM;
      if (ve) check("stats-vertex-error", ve.p99 < 0.15, `layer ${stats.errorLayer}, n=${ve.samples}: mean=${ve.mean.toFixed(3)} m p99=${ve.p99.toFixed(3)} m max=${ve.max.toFixed(2)} m, over 0.5 m: ${ve.over0_5m}`);
    }
  } finally { await ar.close(); }
  lines.push(failures ? `${failures} check(s) FAILED` : "all checks passed");
  return { ok: failures === 0, lines };
}
