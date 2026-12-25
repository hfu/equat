import fs from "node:fs/promises";
import path from "node:path";
import { Compression, TileType, zxyToTileId } from "pmtiles";
import { writePmtilesFile, tileRecord, TILE_REC } from "@equat/writer";

/**
 * Writes a synthetic 12-file-form bundle: `faces` faces, every tile of `order`, content = 16 bytes derived
 * from (id mod distinct), so many tiles are identical. Returns the tile count.
 */
export async function makeSyntheticBundle(dir: string, opts: { faces: number[]; order: number; distinct: number }): Promise<number> {
  await fs.mkdir(dir, { recursive: true });
  const n = 4 ** opts.order;
  const base = zxyToTileId(opts.order, 0, 0);
  const tmp = await fs.mkdtemp(path.join(dir, ".gen-"));
  let total = 0;
  for (const face of opts.faces) {
    const orderFile = path.join(tmp, `o${face}.bin`);
    const fh = await fs.open(orderFile, "w");
    const chunk = Buffer.alloc(TILE_REC * 65536);
    for (let i = 0; i < n; i += 65536) {
      const m = Math.min(65536, n - i);
      for (let j = 0; j < m; j++) tileRecord(base + i + j, 0, (base + i + j + face) % opts.distinct, 16).copy(chunk, j * TILE_REC);
      await fh.write(chunk, 0, m * TILE_REC);
    }
    await fh.close();
    await writePmtilesFile({
      output: path.join(dir, `face${face}.pmtiles`), orderFile, count: n, dir: tmp, memory: 4 << 20,
      // the "offset" of a record is the content number; the bytes come from it
      read: async (_s, off) => { const b = Buffer.alloc(16); b.writeUInt32BE(off, 0); b.write("synthetic-tile!!", 4, 12); return b; },
      dedupe: "content",
      metadata: { name: `synthetic face ${face}`, format: "mvt", healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", extent: 4096, tileY: "up" } },
      tileType: TileType.Mvt, tileCompression: Compression.None, minZoom: opts.order, maxZoom: opts.order,
      bounds: [-180, -90, 180, 90], center: [opts.order, 0, 0]
    });
    total += n;
  }
  await fs.rm(tmp, { recursive: true });
  await fs.writeFile(path.join(dir, "index.json"), JSON.stringify({ lat: "authalic",
    made: "2026-12-20T00:00:00.000Z", source: "synthetic", attribution: "synthetic (CC0)", layers: ["x"], format: "mvt",
    minOrder: opts.order, maxOrder: opts.order, extent: 4096,
    faces: opts.faces.map((f) => ({ face: f, file: `face${f}.pmtiles` }))
  }));
  return total;
}
