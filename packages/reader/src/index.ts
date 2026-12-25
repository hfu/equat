import { FetchSource, FileSource, findTile } from "pmtiles";
import type { Source } from "pmtiles";
import {
  HEADER_LENGTH, ROOT_AREA, readHeader, deserializeDirectory, decompress, faceIxIyToTileId, tileIdToFaceIxIy
} from "@equat/core";
import type { Entry, EquatHeader, TileCoord } from "@equat/core";

export type { Entry, EquatHeader, TileCoord };

/** EqualTiles index.json shape (SPEC section 7). Unknown keys are kept. */
export interface EqualTilesIndex {
  made?: string;
  lat?: string;
  ellipsoid?: string;
  source?: string;
  attribution?: string;
  layers?: string[];
  format?: string;
  minOrder?: number;
  maxOrder?: number;
  extent?: number;
  faces?: { face: number; file: string; tiles?: number; bytes?: number }[];
  [key: string]: unknown;
}

/** The latitude of every EqualTiles bundle (ET SPEC 2). Tiles on the geodetic latitude, made before 2026-12-08, are not EqualTiles. */
export const LATITUDE = "authalic";
/** Ellipsoids of ET SPEC section 2 and their body. Names are compared without case: published Moon bundles write "Moon". */
const BODY: Record<string, string> = { WGS84: "earth", GRS80: "earth", MOON: "moon", MERCURY: "mercury", VENUS: "venus", MARS: "mars" };
/** Values of `kind` in ET SPEC section 7. A missing `kind` is a vector bundle. */
export const KNOWN_KIND = new Set(["raster-dem", "raster", "surfels"]);
/** "earth", "moon", "mercury", "venus" or "mars"; undefined for a name that ET SPEC does not have. Missing means WGS84. */
export function bodyOf(ellipsoid: unknown): string | undefined {
  const name = String(ellipsoid ?? "WGS84").toUpperCase();
  return Object.hasOwn(BODY, name) ? BODY[name] : undefined;
}
/** Keys of the metadata that are not part of EqualTiles' index.json. */
const NOT_INDEX = new Set(["equaltiles", "vector_layers", "parts"]);
/** These came from the archives, not from the catalog, in files without `equaltiles.archive`. */
const OLD_NOT_INDEX = new Set(["name", "type", "description", "version"]);

export interface GetTileOptions {
  /** Return the tile after removing the tile compression. Default false: the stored bytes. */
  decompress?: boolean;
  signal?: AbortSignal;
}

export class EquatArchive {
  header!: EquatHeader;
  /** Non-fatal problems found while opening. A viewer should show them. */
  warnings: string[] = [];
  private head!: Uint8Array; // first bytes of the file
  private rootEntries!: Entry[];
  private metadata?: Record<string, any>;
  private leafCache = new Map<number, Promise<Entry[]>>();
  private leafCacheSizes = new Map<number, number>();
  private etag?: string;

  constructor(public source: Source) {}

  async init(): Promise<this> {
    const r = await this.source.getBytes(0, ROOT_AREA);
    this.etag = r.etag;
    this.head = new Uint8Array(r.data);
    this.header = readHeader(this.head);
    const h = this.header;
    if (h.reservedNonZero) this.warnings.push("reserved header bytes are not zero: this file may use features this reader does not know");
    this.rootEntries = deserializeDirectory(await decompress(await this.bytes(h.rootOffset, h.rootLength), h.internalCompression));
    const m: Record<string, any> = h.metadataLength
      ? JSON.parse(new TextDecoder().decode(await decompress(await this.bytes(h.metadataOffset, h.metadataLength), h.internalCompression)))
      : {};
    this.metadata = m;
    this.checkMetadata(m);
    return this;
  }

  private checkMetadata(m: Record<string, any>): void {
    if (!m.equaltiles) this.warnings.push("metadata has no `equaltiles` section");
    else if (m.equaltiles.tileY !== "up") this.warnings.push(`unknown tileY convention: ${m.equaltiles.tileY}`);
    if (m.lat !== LATITUDE) {
      this.warnings.push(`${m.lat === undefined ? "no `lat`" : `lat is "${m.lat}"`}, not "authalic": this is not an EqualTiles bundle, and its tiles are up to 0.128 degrees off`);
    }
    if (!this.body) this.warnings.push(`unknown ellipsoid "${m.ellipsoid}"`);
    if (m.kind !== undefined && !KNOWN_KIND.has(m.kind)) this.warnings.push(`unknown kind "${m.kind}": skip this bundle, do not guess what its tiles are`);
  }

  /** Release the file handle of a local file. Safe to call on other sources. */
  async close(): Promise<void> {
    await (this.source as { close?: () => Promise<void> }).close?.();
  }

  /** "authalic" for an EqualTiles bundle. Older files that do not say are "geodetic". */
  get latitude(): string {
    return this.metadata?.lat ?? "geodetic";
  }

  /** What the tiles hold: "vector" when the file does not say. */
  get kind(): string {
    return this.metadata?.kind ?? "vector";
  }

  /** "earth", "moon", "mercury", "venus" or "mars"; undefined for an ellipsoid that ET SPEC does not name. */
  get body(): string | undefined {
    return bodyOf(this.metadata?.ellipsoid);
  }

  /** False when `lat` is not "authalic", or `kind` or `ellipsoid` has a value this reader does not know: the tiles must not be drawn. */
  get usable(): boolean {
    return this.body !== undefined && this.latitude === LATITUDE && (this.kind === "vector" || KNOWN_KIND.has(this.kind));
  }

  private async bytes(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (this.head && offset + length <= this.head.length) return this.head.subarray(offset, offset + length);
    const r = await this.source.getBytes(offset, length, signal, this.etag);
    if (r.data.byteLength < length) throw new Error("equat: unexpected end of file");
    return new Uint8Array(r.data);
  }

  getMetadata(): Record<string, any> {
    return this.metadata ?? {};
  }

  /** The EqualTiles index.json shape for this file. `faces` comes from the stored reference values, or from the face mask. */
  getIndex(): EqualTilesIndex {
    const idx: EqualTilesIndex = {};
    const m = this.getMetadata(), old = !m.equaltiles?.archive;
    for (const [k, v] of Object.entries(m)) if (!NOT_INDEX.has(k) && !(old && OLD_NOT_INDEX.has(k))) idx[k] = v;
    if (!Array.isArray(idx.faces)) {
      idx.faces = [];
      for (let f = 0; f < 12; f++) if (this.header.faceMask & (1 << f)) idx.faces.push({ face: f, file: `face${f}.pmtiles` });
    }
    // files that `bake` made before 2026-12-25 have no `file`
    idx.faces = idx.faces.map((f) => (f.file ? f : { ...f, file: `face${f.face}.pmtiles` }));
    return idx;
  }

  private readLeaf(entry: Entry, signal?: AbortSignal): Promise<Entry[]> {
    return this.bytes(this.header.leafOffset + entry.offset, entry.length, signal)
      .then((b) => decompress(b, this.header.internalCompression))
      .then(deserializeDirectory);
  }

  /** Cached leaf directory. The cache holds at most about 100,000 entries (a tile lookup needs a few leaves). */
  private leaf(entry: Entry, signal?: AbortSignal): Promise<Entry[]> {
    let p = this.leafCache.get(entry.offset);
    if (!p) {
      p = this.readLeaf(entry, signal);
      p.catch(() => this.leafCache.delete(entry.offset));
      this.leafCache.set(entry.offset, p);
      this.leafCacheSizes.set(entry.offset, 0);
      void p.then((es) => {
        this.leafCacheSizes.set(entry.offset, es.length);
        let total = 0;
        for (const n of this.leafCacheSizes.values()) total += n;
        for (const key of this.leafCache.keys()) {
          if (total <= 100_000 || this.leafCache.size <= 1) break;
          if (key === entry.offset) continue;
          total -= this.leafCacheSizes.get(key) ?? 0;
          this.leafCache.delete(key);
          this.leafCacheSizes.delete(key);
        }
      }, () => {});
    }
    return p;
  }

  private async findEntry(tileId: number, signal?: AbortSignal): Promise<Entry | undefined> {
    let entries = this.rootEntries;
    for (let depth = 0; depth < 4; depth++) {
      const e = findTile(entries, tileId);
      if (!e) return undefined;
      if (e.runLength > 0) return e;
      entries = await this.leaf(e, signal);
    }
    throw new Error("equat: directories are nested too deeply");
  }

  /** Stored bytes of a tile, or undefined if the file has no such tile. */
  async getTile(face: number, order: number, ix: number, iy: number, opts: GetTileOptions = {}): Promise<Uint8Array | undefined> {
    if (!(this.header.faceMask & (1 << face))) return undefined;
    if (order < this.header.minOrder || order > this.header.maxOrder) return undefined;
    return this.getTileById(faceIxIyToTileId(face, order, ix, iy), opts);
  }

  async getTileById(tileId: number, opts: GetTileOptions = {}): Promise<Uint8Array | undefined> {
    const e = await this.findEntry(tileId, opts.signal);
    if (!e) return undefined;
    const data = await this.bytes(this.header.dataOffset + e.offset, e.length, opts.signal);
    return opts.decompress ? decompress(data, this.header.tileCompression) : data;
  }

  /** Every tile entry (runs are not expanded), in TileID order. Walks all leaf directories. */
  async *entries(): AsyncGenerator<Entry> {
    for (const e of this.rootEntries) {
      if (e.runLength > 0) yield e;
      else for (const l of await this.readLeaf(e)) yield l; // not cached: a walk over all leaves must not fill memory
    }
  }

  /** Every addressed tile with its coordinates; runs are expanded. */
  async *tiles(): AsyncGenerator<TileCoord & { tileId: number; offset: number; length: number }> {
    for await (const e of this.entries()) {
      for (let r = 0; r < e.runLength; r++) {
        yield { ...tileIdToFaceIxIy(e.tileId + r), tileId: e.tileId + r, offset: e.offset, length: e.length };
      }
    }
  }
}

/**
 * HTTP source for an .equat file. Chromium queues concurrent Range requests to one URL behind its HTTP cache
 * (seconds on a first view), so it is told not to use that cache there. pmtiles does this on Windows only.
 */
export function httpSource(url: string): FetchSource {
  const source = new FetchSource(url);
  const ua: string = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ?? "";
  if (/Chrome|Chromium|Edg|OPR/.test(ua)) source.chromeWindowsNoCache = true; // the name is pmtiles'; it means `cache: "no-store"`
  return source;
}

export type OpenInput = string | URL | Blob | Source;

/** Open an .equat file from an http(s) URL, a local path (Node), a File/Blob, or a pmtiles Source. */
export async function open(input: OpenInput): Promise<EquatArchive> {
  let source: Source;
  if (typeof input === "string" || input instanceof URL) {
    const s = String(input);
    if (/^https?:\/\//i.test(s)) source = httpSource(s);
    else source = await (await import("./node.js")).nodeFileSource(s.replace(/^file:\/\//, ""));
  } else if (typeof Blob !== "undefined" && input instanceof Blob) {
    source = new FileSource(input as File);
  } else {
    source = input as Source;
  }
  return new EquatArchive(source).init();
}
