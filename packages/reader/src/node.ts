import type { RangeResponse, Source } from "pmtiles";

/** Random-access file source for Node. Kept in its own module so browser builds never import node:fs. */
export async function nodeFileSource(path: string): Promise<Source & { close(): Promise<void> }> {
  const fs: any = await import(/* @vite-ignore */ "node:" + "fs/promises");
  const fh = await fs.open(path, "r");
  return {
    getKey: () => path,
    async getBytes(offset: number, length: number): Promise<RangeResponse> {
      const buf = new Uint8Array(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return { data: buf.buffer.slice(0, bytesRead) as ArrayBuffer };
    },
    close: () => fh.close()
  };
}
