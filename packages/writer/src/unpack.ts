import fs from "node:fs/promises";
import path from "node:path";
import { Compression, tileIdToZxy, zxyToTileId } from "pmtiles";
import { open } from "@equat/reader";
import { ExternalSorter, BufWriter, getU64, readRecords } from "./extsort.js";
import { TILE_REC, tileRecord } from "./tilepack.js";
import { writePmtilesFile } from "./pmtilesWrite.js";
import { isVector } from "./pack.js";

export interface UnpackOptions {
  input: string;
  outputDir: string;
  /** Where temp files go. Default: inside the output directory. */
  tmpDir?: string;
  /** Memory for sorting, in bytes. Default 64 MiB */
  memory?: number;
  maxRootBytes?: number;
  leafSize?: number;
  inMemoryEntries?: number;
  log?: (s: string) => void;
}

/**
 * .equat -> index.json + face{f}.pmtiles. Tile bytes are copied as stored (never recompressed).
 * Memory use is bounded: tiles of each face are sorted by PMTiles tile id with an external sort.
 */
export async function unpack(opts: UnpackOptions): Promise<{ faces: number[]; tiles: number }> {
  const log = opts.log ?? (() => {});
  const memory = Math.max(1 << 20, Math.floor((opts.memory ?? 64 << 20) / 12));
  const ar = await open(opts.input);
  for (const w of ar.warnings) log(`warning: ${w}`);
  const h = ar.header;
  const meta = ar.getMetadata();
  const eq = meta.equaltiles ?? {};
  const vector = isVector(meta, h.tileType);
  // files made before the section was kept: the vector form, or what the catalog says about other tiles
  const section = eq.healpix ?? {
    scheme: "healpix-face", z: "Norder", x: "ix", y: "iy",
    ...(vector ? { extent: eq.extent ?? 4096, tileY: eq.tileY ?? "up" }
      : Object.fromEntries(["kind", "encoding", "width"].filter((k) => meta[k] !== undefined).map((k) => [k, meta[k]])))
  };
  const about = { ...(eq.archive ?? meta) };
  about.attribution ??= meta.attribution;
  await fs.mkdir(opts.outputDir, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(opts.tmpDir ?? opts.outputDir, ".equat-tmp-"));
  const facesOut: { face: number; file: string; tiles: number; bytes: number }[] = [];
  let total = 0;
  try {
    // 1. one walk over the directories feeds one sorter per face
    const sorters = new Map<number, ExternalSorter>();
    const counts = new Map<number, number>();
    for await (const t of ar.tiles()) {
      let s = sorters.get(t.face);
      if (!s) { s = new ExternalSorter({ dir: tmp, recSize: TILE_REC, keySize: 8, memory }); sorters.set(t.face, s); }
      await s.add(tileRecord(zxyToTileId(t.order, t.ix, t.iy), 0, h.dataOffset + t.offset, t.length));
      counts.set(t.face, (counts.get(t.face) ?? 0) + 1);
      total++;
    }
    // 2. each face: sorted list -> face{f}.pmtiles
    for (const face of [...sorters.keys()].sort((a, b) => a - b)) {
      const orderFile = path.join(tmp, `order${face}.bin`);
      const ow = new BufWriter(await fs.open(orderFile, "w"));
      let minZ = 99, maxZ = 0, n = 0;
      for await (const r of sorters.get(face)!.finish()) {
        await ow.write(r);
        n++;
      }
      await ow.flush();
      await ow.fh.close();
      // order range of this face
      for await (const r of readRecords(orderFile, TILE_REC, n)) {
        const z = tileIdToZxy(getU64(r, 0))[0];
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      const fm: Record<string, any> = {};
      for (const k of ["name", "type", "description", "attribution", "version"]) if (about[k] !== undefined) fm[k] = about[k];
      if (meta.format !== undefined) fm.format = meta.format;
      fm.minzoom = minZ; fm.maxzoom = maxZ;
      if (meta.vector_layers) fm.vector_layers = meta.vector_layers;
      fm.healpix = { scheme: section.scheme, face, ...section };
      fm.compression = h.tileCompression === Compression.Gzip ? "gzip" : h.tileCompression === Compression.None ? "none" : String(h.tileCompression);
      const file = `face${face}.pmtiles`;
      const r = await writePmtilesFile({
        output: path.join(opts.outputDir, file), orderFile, count: n, dir: tmp, memory,
        read: async (_src, offset, length) => new Uint8Array((await ar.source.getBytes(offset, length)).data),
        dedupe: "location", metadata: fm, tileType: h.tileType, tileCompression: h.tileCompression,
        minZoom: minZ, maxZoom: maxZ,
        bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat], center: [minZ, h.centerLon, h.centerLat],
        maxRootBytes: opts.maxRootBytes, leafSize: opts.leafSize, inMemoryEntries: opts.inMemoryEntries
      });
      await fs.rm(orderFile);
      facesOut.push({ face, file, tiles: r.tiles, bytes: r.bytes });
      log(`wrote ${file}: ${r.tiles} tiles`);
    }
  } finally {
    await ar.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
  const index: Record<string, any> = ar.getIndex();
  if (vector) index.extent ??= eq.extent ?? 4096;
  index.faces = facesOut;
  index.tiles = facesOut.reduce((a, f) => a + f.tiles, 0);
  index.bytes = facesOut.reduce((a, f) => a + f.bytes, 0);
  await fs.writeFile(path.join(opts.outputDir, "index.json"), JSON.stringify(index, null, 2) + "\n");
  return { faces: facesOut.map((f) => f.face), tiles: total };
}
