import { createHash } from "node:crypto";
import zlib from "node:zlib";
import { Compression } from "pmtiles";

export const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

export function compressSync(data: Uint8Array, c: number): Uint8Array {
  if (c === Compression.None) return data;
  if (c === Compression.Gzip) {
    const out = zlib.gzipSync(data, { level: 9, mtime: 0 } as any);
    // Normalize the gzip header OS byte (byte 9) to 255 (unknown).
    // Node's bundled zlib writes a platform-dependent value there
    // (3 on Linux, 19 on macOS), which made pack output differ by
    // platform in exactly those bytes. See dwg7/mix#94.
    if (out.length > 9) out[9] = 255;
    return out;
  }
  if (c === Compression.Brotli) return zlib.brotliCompressSync(data);
  throw new Error(`cannot write compression ${c}`);
}

export function decompressSync(data: Uint8Array, c: number): Uint8Array {
  if (c === Compression.None || c === Compression.Unknown) return data;
  if (c === Compression.Gzip) return zlib.gunzipSync(data);
  if (c === Compression.Brotli) return zlib.brotliDecompressSync(data);
  if (c === Compression.Zstd && (zlib as any).zstdDecompressSync) return (zlib as any).zstdDecompressSync(data);
  throw new Error(`cannot read compression ${c}`);
}

export function compressionFromName(s: string): number {
  const v = { none: Compression.None, gzip: Compression.Gzip, brotli: Compression.Brotli }[s];
  if (v === undefined) throw new Error(`unknown compression "${s}" (none, gzip, brotli)`);
  return v;
}

/** TSV manifest line format: face order ix iy sha256 bytes */
export interface ManifestRow {
  face: number;
  order: number;
  ix: number;
  iy: number;
  sha256: string;
  bytes: number;
}
export const rowKey = (r: { face: number; order: number; ix: number; iy: number }): string => `${r.face}/${r.order}/${r.ix}/${r.iy}`;
export const rowToLine = (r: ManifestRow): string => [r.face, r.order, r.ix, r.iy, r.sha256, r.bytes].join("\t");
export function parseManifestLine(l: string): ManifestRow | undefined {
  if (!l || l.startsWith("#")) return undefined;
  const [face, order, ix, iy, h, bytes] = l.split("\t");
  return { face: +face!, order: +order!, ix: +ix!, iy: +iy!, sha256: h!, bytes: +bytes! };
}
export const parseManifest = (text: string): ManifestRow[] => text.split("\n").map(parseManifestLine).filter((r): r is ManifestRow => !!r);
