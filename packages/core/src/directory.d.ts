/** Same shape as a PMTiles v3 directory entry. runLength 0 means "offset/length point to a leaf directory". */
export interface Entry {
    tileId: number;
    offset: number;
    length: number;
    runLength: number;
}
/** PMTiles v3 appendix A.2 encoding (identical in equat). Input must be sorted by tileId. */
export declare function serializeDirectory(entries: Entry[]): Uint8Array;
export declare function deserializeDirectory(bytes: Uint8Array): Entry[];
export interface Directories {
    root: Uint8Array;
    leaves: Uint8Array;
    numLeaves: number;
}
/**
 * Build the (compressed) root directory and leaf directories.
 * If everything fits in `rootBudget` bytes, there are no leaves. Otherwise the leaf size grows until the root fits.
 */
export declare function buildDirectories(entries: Entry[], compress: (b: Uint8Array) => Uint8Array, rootBudget: number): Directories;
