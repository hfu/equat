export declare const HEADER_LENGTH = 144;
export declare const ROOT_AREA = 16384;
export declare const VERSION = 1;
export declare const MAGIC: number[];
export interface EquatHeader {
    version: number;
    rootOffset: number;
    rootLength: number;
    metadataOffset: number;
    metadataLength: number;
    leafOffset: number;
    leafLength: number;
    dataOffset: number;
    dataLength: number;
    numAddressedTiles: number;
    numTileEntries: number;
    numTileContents: number;
    clustered: boolean;
    internalCompression: number;
    tileCompression: number;
    tileType: number;
    minOrder: number;
    maxOrder: number;
    minLon: number;
    minLat: number;
    maxLon: number;
    maxLat: number;
    centerOrder: number;
    centerLon: number;
    centerLat: number;
    /** bit f set = face f has tiles */
    faceMask: number;
    /** true if any of the 15 reserved bytes is not 0 */
    reservedNonZero: boolean;
}
export declare function writeHeader(h: Omit<EquatHeader, "version" | "reservedNonZero">): Uint8Array;
/** Throws on a wrong magic number or an unknown version. */
export declare function readHeader(bytes: Uint8Array): EquatHeader;
