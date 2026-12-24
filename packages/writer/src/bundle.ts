/**
 * The 12-file form of a bundle: which archives it has and which tiles each may hold (ET SPEC sections 6 and 7).
 * The catalog is the authority for parts, so anything that would lose a tile without a word is an error here.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { PmtilesFile } from "./pmtilesFace.js";
import type { FaceTile } from "./pmtilesFace.js";

/** face{f}.pmtiles, or a part of a face. */
export interface BundleArchive {
  name: string;
  path: string;
  face: number;
  part?: { ix: number; iy: number; tiles?: number };
}

export interface Bundle {
  /** index.json, or {} when there is none and it is not required */
  index: Record<string, any>;
  /** face archives by face, then parts by face, ix, iy: the order does not depend on the catalog */
  archives: BundleArchive[];
  parts?: { order: number; minOrder: number };
  /** faces that have parts */
  split: Set<number>;
  warnings: string[];
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const isCount = (v: unknown, below = Infinity): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < below;

export async function listBundle(dir: string, opts: { requireIndex?: boolean } = {}): Promise<Bundle> {
  const indexPath = path.join(dir, "index.json");
  const index: Record<string, any> = opts.requireIndex || (await exists(indexPath)) ? JSON.parse(await fs.readFile(indexPath, "utf8")) : {};
  const bundle: Bundle = { index, archives: [], split: new Set(), warnings: [] };

  const listed: number[] = (index.faces ?? []).map((f: any) => f.face);
  for (let face = 0; face < 12; face++) {
    const name = `face${face}.pmtiles`, p = path.join(dir, name);
    if (await exists(p)) bundle.archives.push({ name, path: p, face });
    else if (listed.includes(face)) throw new Error(`index.json lists face ${face} but ${p} does not exist`);
  }

  const names = new Set<string>();
  if (index.parts !== undefined) {
    const { order, minOrder, files } = index.parts ?? {};
    if (!isCount(order, 31) || !isCount(minOrder) || minOrder < order || !Array.isArray(files)) {
      throw new Error("index.json: parts needs integers order and minOrder (not below order) and a list of files");
    }
    bundle.parts = { order, minOrder };
    const parts: BundleArchive[] = [];
    for (const e of files) {
      if (!isCount(e?.face, 12) || !isCount(e.ix, 2 ** order) || !isCount(e.iy, 2 ** order) || (e.tiles !== undefined && !isCount(e.tiles))) {
        throw new Error(`index.json: parts has a bad entry: ${JSON.stringify(e)}`);
      }
      const name = `face${e.face}-${order}-${e.ix}-${e.iy}.pmtiles`;
      if (e.file !== name) throw new Error(`index.json: parts: ${e.file} should be ${name}`);
      if (names.has(name)) throw new Error(`index.json: parts: ${name} is listed twice`);
      names.add(name);
      parts.push({ name, path: path.join(dir, name), face: e.face, part: { ix: e.ix, iy: e.iy, tiles: e.tiles } });
    }
    parts.sort((a, b) => a.face - b.face || a.part!.ix - b.part!.ix || a.part!.iy - b.part!.iy);
    for (const a of parts) {
      if (!(await exists(a.path))) throw new Error(`index.json lists ${a.name} but ${a.path} does not exist`);
      bundle.split.add(a.face);
      bundle.archives.push(a);
    }
  }
  for (const name of (await fs.readdir(dir)).sort()) {
    if (/^face\d+-\d+-\d+-\d+\.pmtiles$/.test(name) && !names.has(name)) {
      bundle.warnings.push(`warning: ${name} is not listed in index.json parts and is not read`);
    }
  }
  return bundle;
}

/** Throws when a tile is not where the catalog says it is read from. */
export function checkTile(b: Bundle, a: BundleArchive, t: FaceTile): void {
  if (!b.parts) return;
  const { order, minOrder } = b.parts;
  const tile = `tile ${a.face}/${t.z}/${t.x}/${t.y}`;
  if (a.part) {
    const up = 2 ** (t.z - order);
    if (t.z < minOrder || Math.floor(t.x / up) !== a.part.ix || Math.floor(t.y / up) !== a.part.iy) {
      throw new Error(`${a.name}: ${tile} does not belong in this part (order ${minOrder} or higher, inside ${order}/${a.part.ix}/${a.part.iy})`);
    }
  } else if (t.z >= minOrder && b.split.has(a.face)) {
    throw new Error(`${a.name}: ${tile} belongs in a part: this face has parts, so order ${minOrder} and higher are read from them`);
  }
}

/** Archives opened by number, at most `max` at a time: a bundle may have more parts than a process may open files. */
export class ArchivePool {
  private opened = new Map<number, PmtilesFile>();
  constructor(private paths: string[], private max: number) {}

  async get(i: number): Promise<PmtilesFile> {
    let f = this.opened.get(i);
    if (f) this.opened.delete(i);
    else {
      if (this.opened.size >= Math.max(1, this.max)) {
        const [k, old] = this.opened.entries().next().value!;
        this.opened.delete(k);
        await old.close();
      }
      f = await PmtilesFile.open(this.paths[i]!);
    }
    this.opened.set(i, f);
    return f;
  }

  async close(): Promise<void> {
    for (const f of this.opened.values()) await f.close();
    this.opened.clear();
  }
}
