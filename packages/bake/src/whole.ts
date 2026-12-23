/**
 * Whole features (buildings) are never cut, but the source tiles cut them. A chunk reads the tiles of its cells
 * and one tile around, so a long footprint can go on into tiles that were not read; its centroid, and so its
 * cell, would then be wrong. This finds the further tiles to read.
 */
import { countSeamEdges, newStitchStats, stitchPolygons, type PolyFragment } from "./stitch.js";
import { ringBbox } from "./geom.js";

/**
 * @param groups pieces in global coordinates, one array per layer and property set
 * @param E source tile extent
 * @param n tiles across the world at the source zoom
 * @param core "x/y" of the tiles that hold the cells of this chunk (without the ring around them)
 * @param asked "x/y" of every tile already asked for, empty ones too
 * @returns the tiles to read next, and how many features reach into a tile that was not read
 */
export function tilesForWhole(groups: Iterable<PolyFragment[]>, E: number, n: number, core: ReadonlySet<string>, asked: ReadonlySet<string>): { tiles: Set<string>; features: number } {
  const tiles = new Set<string>();
  let features = 0;
  for (const frags of groups) {
    const cut = frags.filter((f) => countSeamEdges(f.rings, E) > 0);
    if (!cut.length) continue;
    for (const s of stitchPolygons(cut, newStitchStats(), { extent: E, range: [0, 0, 0, 0], layer: "" }, {})) {
      const missing: string[] = [];
      const need = (x: number, y: number) => {
        if (x >= 0 && y >= 0 && x < n && y < n && !asked.has(`${x}/${y}`)) missing.push(`${x}/${y}`);
      };
      for (const r of s.rings) for (let i = 0; i < r.length; i++) {
        const [ax, ay] = r[i]!, [bx, by] = r[(i + 1) % r.length]!;
        if (ax === bx && ay !== by && ax % E === 0) {
          const y = Math.floor((ay + by) / 2 / E);
          need(ax / E - 1, y); need(ax / E, y);
        } else if (ay === by && ax !== bx && ay % E === 0) {
          const x = Math.floor((ax + bx) / 2 / E);
          need(x, ay / E - 1); need(x, ay / E);
        }
      }
      if (!missing.length) continue;
      // only a feature whose centroid can lie in a cell of this chunk matters: the centroid is inside the bbox
      let inCore = false;
      for (const r of s.rings) {
        const [x0, y0, x1, y1] = ringBbox(r);
        for (let x = Math.floor(x0 / E); x <= Math.floor(x1 / E) && !inCore; x++)
          for (let y = Math.floor(y0 / E); y <= Math.floor(y1 / E) && !inCore; y++) inCore = core.has(`${x}/${y}`);
        if (inCore) break;
      }
      if (!inCore) continue;
      features++;
      for (const k of missing) tiles.add(k);
    }
  }
  return { tiles, features };
}
