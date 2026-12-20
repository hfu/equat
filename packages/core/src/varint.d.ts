/** LEB128 varint writer for non-negative integers up to 2^53 (reading uses pmtiles' readVarint). */
export declare class ByteWriter {
    private buf;
    length: number;
    private ensure;
    varint(n: number): void;
    bytes(): Uint8Array;
}
