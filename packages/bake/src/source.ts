/**
 * Where the Web Mercator source tiles come from: a PMTiles file or URL, or a z/x/y URL template.
 * `get` returns the decompressed tile, or null when the tile is missing or empty.
 */
import { closeSync, openSync, readSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { Compression, FetchSource, PMTiles, TileType } from "pmtiles";
import type { Source } from "pmtiles";

export type SourceFormat = "mvt" | "mlt";

export interface TileSource {
  format: SourceFormat | undefined;
  describe: string;
  /** zoom range the source says it has (PMTiles); a template source does not say */
  minZoom?: number;
  maxZoom?: number;
  get(z: number, x: number, y: number): Promise<Uint8Array | null>;
  close(): Promise<void>;
}

const UA = "equat-bake (experimental; +https://github.com/hfu/equat)";

function maybeGunzip(b: Uint8Array): Uint8Array {
  return b.length > 2 && b[0] === 0x1f && b[1] === 0x8b ? new Uint8Array(gunzipSync(b)) : b;
}

export async function openSource(spec: string, format?: SourceFormat): Promise<TileSource> {
  if (spec.includes("{z}")) {
    return {
      format, describe: spec,
      async get(z, x, y) {
        const url = spec.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
        let last: unknown;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const res = await fetch(url, { headers: { "User-Agent": UA } });
            if (res.status === 404 || res.status === 204) return null;
            if (!res.ok) throw new Error(`${url} -> ${res.status}`);
            const b = new Uint8Array(await res.arrayBuffer());
            return b.length ? maybeGunzip(b) : null;
          } catch (err) {
            last = err;
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          }
        }
        throw last;
      },
      async close() {}
    };
  }
  let src: Source;
  let close = async () => {};
  if (/^https?:\/\//.test(spec)) src = new FetchSource(spec);
  else {
    // Read without the thread pool, here and in bake.ts: a country has millions of tiles, and on macOS the threads of the
    // pool can stop waking up after some millions of waits (libuv issue 5280). bake has nothing else to do meanwhile.
    const fd = openSync(path.resolve(spec), "r");
    src = {
      getKey: () => spec,
      async getBytes(offset: number, length: number) {
        const buf = new Uint8Array(length);
        const bytesRead = readSync(fd, buf, 0, length, offset);
        return { data: buf.buffer.slice(0, bytesRead) as ArrayBuffer };
      }
    };
    close = async () => closeSync(fd);
  }
  const pm = new PMTiles(src, undefined, async (buf, compression) => {
    if (compression === Compression.None || compression === Compression.Unknown) return buf;
    if (compression !== Compression.Gzip) throw new Error(`${spec}: compression ${compression} is not supported`);
    const b = gunzipSync(new Uint8Array(buf));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  });
  const h = await pm.getHeader();
  const fmt: SourceFormat | undefined = h.tileType === TileType.Mvt ? "mvt" : h.tileType === TileType.Mlt ? "mlt" : undefined;
  if (!fmt && !format) throw new Error(`${spec}: tile type ${h.tileType} is not MVT or MLT; pass --source-format`);
  return {
    format: format ?? fmt, describe: spec, minZoom: h.minZoom, maxZoom: h.maxZoom,
    async get(z, x, y) {
      // not "empty": a zoom the source does not have would silently leave a whole order out
      if (z < h.minZoom || z > h.maxZoom) throw new Error(`${spec} has zoom ${h.minZoom}..${h.maxZoom}, not ${z}`);
      const t = await pm.getZxy(z, x, y);
      return t && t.data.byteLength ? new Uint8Array(t.data) : null;
    },
    close
  };
}

/** Fetches with a fixed number of requests in flight, remembers empty answers, can keep tiles on disk. */
export class TileFetcher {
  private empty = new Set<string>();
  private mem = new Map<string, Uint8Array>();
  stats = { requests: 0, cacheHits: 0, empty: 0, bytes: 0 };

  constructor(private src: TileSource, private concurrency = 6, private cacheDir?: string) {}

  private async one(z: number, x: number, y: number): Promise<Uint8Array | null> {
    const key = `${z}/${x}/${y}`;
    if (this.empty.has(key)) { this.stats.cacheHits++; return null; }
    const hit = this.mem.get(key);
    if (hit) { this.stats.cacheHits++; return hit; }
    let file: string | undefined, emptyFile: string | undefined;
    if (this.cacheDir) {
      file = path.join(this.cacheDir, `${z}-${x}-${y}.tile`);
      emptyFile = path.join(this.cacheDir, `${z}-${x}-${y}.empty`);
      if (await fs.stat(emptyFile).then(() => true, () => false)) { this.empty.add(key); this.stats.cacheHits++; return null; }
      const b = await fs.readFile(file).catch(() => null);
      if (b) { this.stats.cacheHits++; const u = new Uint8Array(b); this.mem.set(key, u); return u; }
    }
    this.stats.requests++;
    const t = await this.src.get(z, x, y);
    if (!t) {
      this.empty.add(key);
      this.stats.empty++;
      if (emptyFile) await fs.writeFile(emptyFile, "");
      return null;
    }
    this.stats.bytes += t.length;
    this.mem.set(key, t);
    if (file) await fs.writeFile(file, t);
    return t;
  }

  /** Tiles that exist, as a map "z/x/y" -> bytes. */
  async many(list: [number, number, number][]): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    let i = 0;
    const worker = async () => {
      while (i < list.length) {
        const [z, x, y] = list[i++]!;
        const t = await this.one(z, x, y);
        if (t) out.set(`${z}/${x}/${y}`, t);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, Math.max(1, list.length)) }, worker));
    return out;
  }

  /** Forget the bytes (the empty marks stay). */
  /**
   * Forget the tiles of a finished chunk, the missing ones too: a country has tens of millions of tiles without
   * data, more than a Set can hold. Asking again for one near a chunk edge is cheap.
   */
  release(): void { this.mem.clear(); this.empty.clear(); }
}
