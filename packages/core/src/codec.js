import { Compression } from "pmtiles";
/** Decompress with the Web Streams API (browser and Node 18+). Brotli/zstd need Node's zlib. */
export async function decompress(data, compression) {
    if (compression === Compression.None || compression === Compression.Unknown)
        return data;
    if (compression === Compression.Gzip) {
        const ds = new DecompressionStream("gzip");
        const out = new Response(new Blob([data]).stream().pipeThrough(ds));
        return new Uint8Array(await out.arrayBuffer());
    }
    const name = compression === Compression.Brotli ? "brotliDecompress" : compression === Compression.Zstd ? "zstdDecompress" : "";
    if (!name)
        throw new Error(`unknown compression ${compression}`);
    const mod = await import(/* @vite-ignore */ "node:" + "zlib").catch(() => null);
    const fn = mod?.[name];
    if (!fn)
        throw new Error(`compression ${Compression[compression]} is not supported in this environment`);
    return new Promise((resolve, reject) => fn(data, (e, r) => (e ? reject(e) : resolve(new Uint8Array(r)))));
}
//# sourceMappingURL=codec.js.map