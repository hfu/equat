import fs from "node:fs/promises";
import { bytesToHeader, tileIdToZxy } from "pmtiles";
import type { Header } from "pmtiles";
import { deserializeDirectory } from "@equat/core";
import type { Entry } from "@equat/core";
import { decompressSync } from "./util.js";

export interface FaceTile {
  z: number;
  x: number;
  y: number;
  offset: number;
  length: number;
}

/** A PMTiles v3 file read with fs, without decoding the tiles. */
export class PmtilesFile {
  header!: Header;
  private constructor(private fh: fs.FileHandle, public path: string) {}

  static async open(path: string): Promise<PmtilesFile> {
    const fh = await fs.open(path, "r");
    const f = new PmtilesFile(fh, path);
    const head = await f.read(0, 16384);
    const magic = new TextDecoder().decode(head.subarray(0, 7));
    if (magic !== "PMTiles") throw new Error(`${path}: not a PMTiles file`);
    f.header = bytesToHeader(head.buffer.slice(head.byteOffset, head.byteOffset + 127) as ArrayBuffer);
    if (f.header.specVersion !== 3) throw new Error(`${path}: PMTiles version ${f.header.specVersion} is not supported`);
    return f;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const buf = new Uint8Array(length);
    const { bytesRead } = await this.fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  }

  async metadata(): Promise<Record<string, any>> {
    const h = this.header;
    const raw = decompressSync(await this.read(h.jsonMetadataOffset, h.jsonMetadataLength), h.internalCompression);
    return JSON.parse(new TextDecoder().decode(raw));
  }

  async tileBytes(t: { offset: number; length: number }): Promise<Uint8Array> {
    return this.read(this.header.tileDataOffset + t.offset, t.length);
  }

  /** Addressed tiles (runs expanded) with their z/x/y, one directory at a time (memory does not grow with the file). */
  async *tiles(): AsyncGenerator<FaceTile> {
    const h = this.header;
    const self = this;
    async function* walk(entries: Entry[], depth: number): AsyncGenerator<FaceTile> {
      for (const e of entries) {
        if (e.runLength > 0) {
          for (let r = 0; r < e.runLength; r++) {
            const [z, x, y] = tileIdToZxy(e.tileId + r);
            yield { z, x, y, offset: e.offset, length: e.length };
          }
        } else {
          if (depth > 3) throw new Error("directories nested too deeply");
          const raw = decompressSync(await self.read(h.leafDirectoryOffset + e.offset, e.length), h.internalCompression);
          yield* walk(deserializeDirectory(raw), depth + 1);
        }
      }
    }
    const root = decompressSync(await this.read(h.rootDirectoryOffset, h.rootDirectoryLength), h.internalCompression);
    yield* walk(deserializeDirectory(root), 0);
  }

  close(): Promise<void> {
    return this.fh.close();
  }
}
