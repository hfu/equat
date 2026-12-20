import fs from "node:fs/promises";
import path from "node:path";
import { tileIdToFaceIxIy } from "@equat/core";
import { open } from "@equat/reader";
import { PmtilesFile } from "./pmtilesFace.js";
import { ManifestRow, parseManifest, rowKey, rowToLine, sha256 } from "./util.js";

/** Hash of every addressed tile (stored bytes), in TileID order. */
export async function manifestOf(input: string): Promise<ManifestRow[]> {
  const ar = await open(input);
  const rows: ManifestRow[] = [];
  const cache = new Map<number, string>();
  for await (const t of ar.tiles()) {
    const k = t.offset; // one offset = one stored content
    let h = cache.get(k);
    if (h === undefined) {
      h = sha256((await ar.getTileById(t.tileId))!);
      cache.set(k, h);
    }
    rows.push({ face: t.face, order: t.order, ix: t.ix, iy: t.iy, sha256: h, bytes: t.length });
  }
  await ar.close();
  return rows;
}
export const manifestText = (rows: ManifestRow[]): string => "# face\torder\tix\tiy\tsha256\tbytes\n" + rows.map(rowToLine).join("\n") + "\n";

/** Hash list of the tiles in a 12-file bundle directory. */
export async function manifestOfDir(dir: string): Promise<ManifestRow[]> {
  const rows: ManifestRow[] = [];
  for (let f = 0; f < 12; f++) {
    const p = path.join(dir, `face${f}.pmtiles`);
    if (!(await fs.stat(p).then(() => true, () => false))) continue;
    const file = await PmtilesFile.open(p);
    for (const t of await file.tiles()) {
      const b = await file.tileBytes(t);
      rows.push({ face: f, order: t.z, ix: t.x, iy: t.y, sha256: sha256(b), bytes: b.length });
    }
    await file.close();
  }
  return rows.sort((a, b) => (a.face - b.face) || (a.order - b.order) || (a.ix - b.ix) || (a.iy - b.iy));
}

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  tiles: number;
}

export function compareManifests(actual: ManifestRow[], expected: ManifestRow[], problems: string[]): void {
  const exp = new Map(expected.map((r) => [rowKey(r), r]));
  for (const r of actual) {
    const e = exp.get(rowKey(r));
    if (!e) problems.push(`extra tile ${rowKey(r)}`);
    else if (e.sha256 !== r.sha256 || e.bytes !== r.bytes) problems.push(`tile ${rowKey(r)} differs`);
    exp.delete(rowKey(r));
  }
  for (const k of exp.keys()) problems.push(`missing tile ${k}`);
}

/** Structure checks, plus optional comparison with a 12-file directory or a manifest file. */
export async function verify(input: string, opts: { against?: string; manifest?: string } = {}): Promise<VerifyResult> {
  const problems: string[] = [];
  const ar = await open(input);
  const h = ar.header;
  problems.push(...ar.warnings.map((w) => `warning: ${w}`));
  let last = -1, entries = 0, tiles = 0, faceMask = 0, minOrder = 99, maxOrder = 0;
  const offsets = new Set<string>();
  for await (const e of ar.entries()) {
    entries++;
    if (e.tileId <= last) problems.push(`entry ${e.tileId} is not after ${last}`);
    if (e.runLength < 1) problems.push(`entry ${e.tileId} has runLength 0 in a leaf`);
    if (e.offset + e.length > h.dataLength) problems.push(`entry ${e.tileId} reaches past the tile data`);
    last = e.tileId + e.runLength - 1;
    offsets.add(`${e.offset}:${e.length}`);
    tiles += e.runLength;
    for (const id of [e.tileId, last]) {
      const c = tileIdToFaceIxIy(id);
      faceMask |= 1 << c.face;
      minOrder = Math.min(minOrder, c.order);
      maxOrder = Math.max(maxOrder, c.order);
    }
  }
  if (tiles !== h.numAddressedTiles) problems.push(`header says ${h.numAddressedTiles} addressed tiles, found ${tiles}`);
  if (entries !== h.numTileEntries) problems.push(`header says ${h.numTileEntries} entries, found ${entries}`);
  if (offsets.size !== h.numTileContents) problems.push(`header says ${h.numTileContents} contents, found ${offsets.size}`);
  if (faceMask !== h.faceMask) problems.push(`face mask ${h.faceMask} does not match tiles (${faceMask})`);
  if (tiles && (minOrder !== h.minOrder || maxOrder !== h.maxOrder)) problems.push(`order range ${h.minOrder}..${h.maxOrder} does not match tiles (${minOrder}..${maxOrder})`);
  if (opts.against || opts.manifest) {
    const actual = await manifestOf(input);
    const expected = opts.against ? await manifestOfDir(opts.against) : parseManifest(await fs.readFile(opts.manifest!, "utf8"));
    compareManifests(actual, expected, problems);
  }
  await ar.close();
  return { ok: !problems.some((p) => !p.startsWith("warning:")), problems, tiles };
}
