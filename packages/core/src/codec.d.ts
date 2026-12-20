/** Decompress with the Web Streams API (browser and Node 18+). Brotli/zstd need Node's zlib. */
export declare function decompress(data: Uint8Array, compression: number): Promise<Uint8Array>;
