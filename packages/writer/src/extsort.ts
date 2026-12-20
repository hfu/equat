/**
 * External sort of fixed-size records. Memory use is about `memory` bytes plus a small block per run,
 * however many records there are. Records are compared by their first `keySize` bytes (big-endian numbers sort right).
 */
import fs from "node:fs/promises";
import path from "node:path";

export const putU64 = (b: Uint8Array, o: number, n: number): void => {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  dv.setUint32(o, Math.floor(n / 4294967296));
  dv.setUint32(o + 4, n % 4294967296);
};
export const getU64 = (b: Uint8Array, o: number): number => {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return dv.getUint32(o) * 4294967296 + dv.getUint32(o + 4);
};

export interface SorterOptions {
  dir: string;
  recSize: number;
  keySize: number;
  /** bytes of memory for the in-memory chunk. Default 16 MiB */
  memory?: number;
}

let counter = 0;

export class ExternalSorter {
  private buf?: Buffer;
  private n = 0;
  private readonly cap: number;
  private runs: { path: string; count: number }[] = [];
  private readonly id = counter++;

  constructor(private o: SorterOptions) {
    this.cap = Math.max(2, Math.floor((o.memory ?? 16 << 20) / o.recSize));
  }

  async add(rec: Uint8Array): Promise<void> {
    const { recSize } = this.o;
    this.buf ??= Buffer.allocUnsafe(this.cap * recSize);
    this.buf.set(rec.subarray(0, recSize), this.n * recSize);
    if (++this.n === this.cap) await this.spill();
  }

  private sortedIndex(): Uint32Array {
    const { recSize, keySize } = this.o;
    const buf = this.buf!;
    const idx = new Uint32Array(this.n);
    for (let i = 0; i < idx.length; i++) idx[i] = i;
    idx.sort((a, b) => {
      const pa = a * recSize, pb = b * recSize;
      for (let k = 0; k < keySize; k++) {
        const d = buf[pa + k]! - buf[pb + k]!;
        if (d) return d;
      }
      return 0;
    });
    return idx;
  }

  private async spill(): Promise<void> {
    if (!this.n) return;
    const { recSize } = this.o;
    const idx = this.sortedIndex();
    const out = Buffer.allocUnsafe(this.n * recSize);
    for (let i = 0; i < idx.length; i++) this.buf!.copy(out, i * recSize, idx[i]! * recSize, (idx[i]! + 1) * recSize);
    const p = path.join(this.o.dir, `sort${this.id}-run${this.runs.length}.bin`);
    await fs.writeFile(p, out);
    this.runs.push({ path: p, count: this.n });
    this.n = 0;
  }

  /** Records in order. Each yielded view is valid until the next one is requested: copy it to keep it. */
  async *finish(): AsyncGenerator<Buffer> {
    const { recSize, keySize } = this.o;
    try {
      if (!this.runs.length) {
        if (!this.n) return;
        const idx = this.sortedIndex();
        for (let i = 0; i < idx.length; i++) yield this.buf!.subarray(idx[i]! * recSize, (idx[i]! + 1) * recSize);
        return;
      }
      await this.spill();
      this.buf = undefined; // free the chunk before merging
      const k = this.runs.length;
      const perRun = Math.max(32 << 10, Math.min(256 << 10, Math.floor((16 << 20) / k)));
      const recsPerBlock = Math.max(1, Math.floor(perRun / recSize));
      const readers = await Promise.all(this.runs.map(async (r) => ({
        fh: await fs.open(r.path, "r"), left: r.count, next: 0,
        block: Buffer.allocUnsafe(recsPerBlock * recSize), len: 0, i: 0
      })));
      type R = (typeof readers)[number];
      const fill = async (r: R): Promise<void> => {
        const want = Math.min(recsPerBlock, r.left);
        if (want > 0) await r.fh.read(r.block, 0, want * recSize, r.next * recSize);
        r.next += want; r.left -= want; r.len = want; r.i = 0;
      };
      const less = (a: R, b: R): boolean => {
        const pa = a.i * recSize, pb = b.i * recSize;
        for (let q = 0; q < keySize; q++) {
          const d = a.block[pa + q]! - b.block[pb + q]!;
          if (d) return d < 0;
        }
        return false;
      };
      try {
        for (const r of readers) await fill(r);
        const heap = readers.filter((r) => r.len > 0);
        const down = (i: number): void => {
          for (;;) {
            let m = i;
            const l = 2 * i + 1, rr = l + 1;
            if (l < heap.length && less(heap[l]!, heap[m]!)) m = l;
            if (rr < heap.length && less(heap[rr]!, heap[m]!)) m = rr;
            if (m === i) return;
            [heap[i], heap[m]] = [heap[m]!, heap[i]!];
            i = m;
          }
        };
        for (let i = (heap.length >> 1) - 1; i >= 0; i--) down(i);
        while (heap.length) {
          const top = heap[0]!;
          yield top.block.subarray(top.i * recSize, (top.i + 1) * recSize);
          if (++top.i === top.len) {
            await fill(top);
            if (!top.len) { const last = heap.pop()!; if (heap.length) { heap[0] = last; down(0); } continue; }
          }
          down(0);
        }
      } finally {
        await Promise.all(readers.map((r) => r.fh.close()));
      }
    } finally {
      await this.cleanup();
    }
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.runs.map((r) => fs.rm(r.path, { force: true })));
    this.runs = [];
    this.buf = undefined;
  }
}

/** Reads fixed-size records of a file in order (a view is valid until the next one is requested). */
export async function* readRecords(file: string, recSize: number, count: number): AsyncGenerator<Buffer> {
  const fh = await fs.open(file, "r");
  try {
    const per = Math.max(1, Math.floor((1 << 20) / recSize));
    const block = Buffer.allocUnsafe(per * recSize);
    for (let done = 0; done < count; ) {
      const want = Math.min(per, count - done);
      const { bytesRead } = await fh.read(block, 0, want * recSize, done * recSize);
      if (bytesRead !== want * recSize) throw new Error(`${file}: short read`);
      for (let i = 0; i < want; i++) yield block.subarray(i * recSize, (i + 1) * recSize);
      done += want;
    }
  } finally {
    await fh.close();
  }
}

/** Buffered sequential writer that knows its position and can be read back through the file handle. */
export class BufWriter {
  /** bytes accepted so far (including those still buffered) */
  pos = 0;
  private flushed = 0;
  private n = 0;
  private buf = Buffer.allocUnsafe(1 << 20);
  constructor(public fh: fs.FileHandle) {}

  async write(b: Uint8Array): Promise<void> {
    if (b.length > this.buf.length - this.n) {
      await this.flush();
      if (b.length >= this.buf.length) {
        await this.fh.write(b, 0, b.length, this.flushed);
        this.flushed += b.length;
        this.pos += b.length;
        return;
      }
    }
    this.buf.set(b, this.n);
    this.n += b.length;
    this.pos += b.length;
  }

  async flush(): Promise<void> {
    if (!this.n) return;
    await this.fh.write(this.buf, 0, this.n, this.flushed);
    this.flushed += this.n;
    this.n = 0;
  }

  /** Read bytes already accepted, whether flushed or not. */
  async read(offset: number, length: number): Promise<Uint8Array> {
    const out = Buffer.allocUnsafe(length);
    const fromFile = Math.max(0, Math.min(length, this.flushed - offset));
    if (fromFile > 0) await this.fh.read(out, 0, fromFile, offset);
    if (fromFile < length) this.buf.copy(out, fromFile, offset + fromFile - this.flushed, offset + length - this.flushed);
    return out;
  }
}
